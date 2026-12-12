import { Router, type Request, type Response } from 'express';
import type { z } from 'zod';

import { requireResourceScope, sendError } from '../../middleware/resource-auth.js';
import {
  type DocumentObservationStore,
  observationBatchSchema,
  observationCallerOf,
  observationInputSchema,
  postgresDocumentObservations,
} from '../../search/document-observations.js';

/**
 * `/v1/documents/observations` — the link cards imported posts arrived with,
 * pushed by the Oxy app that imported them, which keeps only the id.
 *
 * Mounted inside the credentialed search platform (after `authenticateResource`
 * and the request-rate ceiling), under `clarity:index`, which an Oxy
 * first-party application passes without a scope. Every read and delete is the
 * caller's own: another application's id answers as if it did not exist.
 * Nothing here reads or writes a crawled document (search/document-observations.ts).
 *
 * - `POST /` `{ url, title?, description?, imageUrl?, source, subject }` →
 *   `201 { id }`, or `200 { id }` when the caller already observed that URL on
 *   that subject (the same id, its card updated).
 * - `POST /batch` `{ ids }` (≤ 50) → `{ data: Observation[] }`, the found ones.
 * - `GET /:id` → the observation, or `404 observation_not_found`.
 * - `DELETE /:id` → `204`, whether or not it was there (post deletion and
 *   account erasure retry safely).
 */
export function documentObservationsRouter(
  store: DocumentObservationStore = postgresDocumentObservations,
): Router {
  const router = Router();
  router.use(requireResourceScope('clarity:index'));

  router.post('/', async (req, res) => {
    const input = parse(observationInputSchema, req, res);
    const principal = req.resourcePrincipal;
    if (!input || !principal) return;
    const { id, created } = await store.observe(observationCallerOf(principal), input);
    res.status(created ? 201 : 200).json({ id });
  });

  router.post('/batch', async (req, res) => {
    const input = parse(observationBatchSchema, req, res);
    const principal = req.resourcePrincipal;
    if (!input || !principal) return;
    res.json({ data: await store.get(observationCallerOf(principal), input.ids) });
  });

  router.get('/:id', async (req, res) => {
    const principal = req.resourcePrincipal;
    if (!principal) return;
    const [observation] = await store.get(observationCallerOf(principal), [String(req.params.id)]);
    if (!observation) {
      sendError(res, 404, 'observation_not_found', 'Observation not found', req);
      return;
    }
    res.json(observation);
  });

  router.delete('/:id', async (req, res) => {
    const principal = req.resourcePrincipal;
    if (!principal) return;
    await store.delete(observationCallerOf(principal), String(req.params.id));
    res.status(204).end();
  });

  return router;
}

function parse<T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined {
  const result = schema.safeParse(req.body);
  if (result.success) return result.data;
  sendError(res, 400, 'invalid_request', 'Request validation failed', req, {
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  });
  return undefined;
}
