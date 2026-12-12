import { createHash } from 'node:crypto';
import { uuidv7 } from '@oxy.so/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { getDb } from '../db/index.js';
import { documentObservations } from '../db/schema/index.js';
import type { ClarityResourcePrincipal } from '../middleware/resource-auth.js';
import { applicationLedgerKey } from './quotas.js';
import { canonicalizePublicUrl, MAX_URL_LENGTH } from './query-primitives.js';

/**
 * Document observations: what an imported post SAID about a link it carries
 * (an ActivityPub `Link.preview`, a Bluesky `app.bsky.embed.external` card),
 * pushed by the Oxy app that imported the post so the app keeps only an id.
 *
 * THE INVARIANT: an observation is the remote author's description of a link,
 * not Clarity's reading of the page. It is read only by its id, by the caller
 * that wrote it, and it never replaces, seeds or feeds the crawled document for
 * its URL (`clarity_search_documents`, `clarity_search_document_urls`, the
 * resolver, search). Keyed by URL, one server could rewrite the card of that
 * link in every other post that carries it. This module is the only one that
 * touches `clarity_document_observations`, and it touches nothing else;
 * `__tests__/document-observations.test.ts` holds both sides of that.
 */

export const MAX_OBSERVATION_TITLE_LENGTH = 300;
export const MAX_OBSERVATION_DESCRIPTION_LENGTH = 1_000;
export const MAX_OBSERVATION_SUBJECT_LENGTH = MAX_URL_LENGTH;
/** Ids one batch read may name, as many as `POST /v1/resolve` takes URLs. */
export const MAX_OBSERVATION_BATCH = 50;
export const OBSERVATION_SOURCES = ['activitypub', 'atproto'] as const;
export type ObservationSource = (typeof OBSERVATION_SOURCES)[number];

const publicUrl = z
  .string()
  .trim()
  .max(MAX_URL_LENGTH)
  .refine((value) => {
    try {
      canonicalizePublicUrl(value);
      return true;
    } catch {
      return false;
    }
  }, 'Only public HTTP(S) URLs are supported');

/** Card text: whitespace trimmed, an empty string the same as none. */
const cardText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : undefined));

export const observationInputSchema = z
  .object({
    url: publicUrl,
    title: cardText(MAX_OBSERVATION_TITLE_LENGTH),
    description: cardText(MAX_OBSERVATION_DESCRIPTION_LENGTH),
    imageUrl: publicUrl.optional(),
    source: z.enum(OBSERVATION_SOURCES),
    subject: z.string().trim().min(1).max(MAX_OBSERVATION_SUBJECT_LENGTH),
  })
  .refine((input) => input.title || input.description, {
    message: 'A title or a description is required',
    path: ['title'],
  });

export type ObservationInput = z.infer<typeof observationInputSchema>;

export const observationBatchSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(MAX_OBSERVATION_BATCH),
});

/** Who wrote an observation: the account and application of the credential. */
export interface ObservationCaller {
  ownerAccountId: string;
  applicationId: string;
}

export function observationCallerOf(principal: ClarityResourcePrincipal): ObservationCaller {
  return {
    ownerAccountId: principal.accountId,
    applicationId: applicationLedgerKey(principal),
  };
}

/** An observation as the API answers it. */
export interface PublicObservation {
  id: string;
  url: string;
  title?: string;
  description?: string;
  /**
   * The image address the SOURCE declared. Clarity neither fetched nor
   * proxies it, so a reader must not hotlink it (that would send every
   * viewer's request to a host the remote author chose).
   */
  sourceImageUrl?: string;
  source: ObservationSource;
  subject: string;
  observedAt: string;
}

export interface DocumentObservationStore {
  /** Upsert per (caller, subject, canonical URL): a retried ingest keeps its id. */
  observe(
    caller: ObservationCaller,
    input: ObservationInput,
  ): Promise<{ id: string; created: boolean }>;
  /** The caller's own observations among `ids`, once each, in the order asked. */
  get(caller: ObservationCaller, ids: readonly string[]): Promise<PublicObservation[]>;
  /** Removes the caller's observation; whether one was there. */
  delete(caller: ObservationCaller, id: string): Promise<boolean>;
}

/**
 * The idempotency key of an observation: a digest of its subject and canonical
 * URL, so the unique btree entry stays bounded however long the two are.
 */
export function observationKey(subject: string, canonicalUrl: string): string {
  return createHash('sha256')
    .update(JSON.stringify([subject, canonicalUrl]))
    .digest('hex');
}

type ObservationRow = typeof documentObservations.$inferSelect;

export function publicObservation(row: ObservationRow): PublicObservation {
  return {
    id: row.id,
    url: row.url,
    ...(row.title ? { title: row.title } : {}),
    ...(row.description ? { description: row.description } : {}),
    ...(row.imageUrl ? { sourceImageUrl: row.imageUrl } : {}),
    source: row.source as ObservationSource,
    subject: row.subject,
    observedAt: row.updatedAt.toISOString(),
  };
}

function ownedBy(caller: ObservationCaller) {
  return and(
    eq(documentObservations.ownerAccountId, caller.ownerAccountId),
    eq(documentObservations.applicationId, caller.applicationId),
  );
}

export const postgresDocumentObservations: DocumentObservationStore = {
  async observe(caller, input) {
    const canonicalUrl = canonicalizePublicUrl(input.url);
    const card = {
      url: input.url,
      source: input.source,
      title: input.title ?? null,
      description: input.description ?? null,
      imageUrl: input.imageUrl ?? null,
    };
    const [row] = await getDb()
      .insert(documentObservations)
      .values({
        id: uuidv7(),
        ...caller,
        subject: input.subject,
        canonicalUrl,
        observationKey: observationKey(input.subject, canonicalUrl),
        ...card,
      })
      // The post's server may edit its own card (an `Update`); it stays this
      // post's, under the same id.
      .onConflictDoUpdate({
        target: [
          documentObservations.ownerAccountId,
          documentObservations.applicationId,
          documentObservations.observationKey,
        ],
        set: { ...card, updatedAt: new Date() },
      })
      .returning({ id: documentObservations.id, created: sql<boolean>`(xmax = 0)` });
    return { id: row.id, created: row.created };
  },

  async get(caller, ids) {
    const unique = [...new Set(ids)];
    const rows = await getDb()
      .select()
      .from(documentObservations)
      .where(and(ownedBy(caller), inArray(documentObservations.id, unique)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return unique.flatMap((id) => {
      const row = byId.get(id);
      return row ? [publicObservation(row)] : [];
    });
  },

  async delete(caller, id) {
    const removed = await getDb()
      .delete(documentObservations)
      .where(and(ownedBy(caller), eq(documentObservations.id, id)))
      .returning({ id: documentObservations.id });
    return removed.length > 0;
  },
};
