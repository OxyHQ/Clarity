/**
 * Clarity Plus from Oxy's shared product-access ledger (oxy ADR 0033), where an
 * Oxy One plan grants it.
 *
 * Oxy's ledger is the entitlement source of truth for Oxy One; Peable only
 * collects the money. Clarity reads it the way Mention reads `mention:plus`:
 * its own attested service identity asks Oxy's `service-grants` route for the
 * product's grant snapshot, acting for the one account the verified request or
 * capability ticket names (oxy ADR 0066). The account is never taken from a
 * client; a label the client shows grants nothing.
 *
 * This is one of two sources. `plan-access.ts` ORs it with Clarity's own Stripe
 * subscriptions, so a subscriber who bought Plus directly keeps it, and an
 * Oxy One member needs no Stripe subscription.
 *
 * Fail closed: any failure to read, parse or attribute the answer is "the
 * ledger grants nothing". It can never grant by default, and a stale positive is
 * never served past its short TTL, so an ended Oxy One plan stops granting
 * within `GRANTED_TTL_MS`.
 */

import { subjectProductGrantSnapshotSchema } from '@oxy.so/contracts';

import { CLARITY_PLUS_LEDGER } from './clarity-identity.js';
import { clarityOxyServer } from './clarity-service-auth.js';
import { log } from './logger.js';

/** A grant is re-read this often; it bounds how long a revoked grant keeps working. */
export const GRANTED_TTL_MS = 60_000;
/** "Not granted" is re-read sooner, so a new Oxy One member is not made to wait. */
export const DENIED_TTL_MS = 15_000;
/** A failed read is retried soon, but not on every request while Oxy is down. */
export const FAILED_TTL_MS = 5_000;
/** One read must never hold a request for long: past this the ledger grants nothing. */
export const LEDGER_TIMEOUT_MS = 4_000;
const MAX_CACHED_ACCOUNTS = 10_000;

/** One ledger read for one account. */
export type LedgerReader = (accountId: string, signal: AbortSignal) => Promise<unknown>;

const readFromOxy: LedgerReader = (accountId, signal) => {
  const path = `/v1/products/${encodeURIComponent(CLARITY_PLUS_LEDGER.productId)}/access/${encodeURIComponent(accountId)}/service-grants`;
  return clarityOxyServer().actingFor({ accountId }).request<unknown>('GET', path, undefined, {
    cache: false,
    retry: false,
    timeout: LEDGER_TIMEOUT_MS,
    signal,
  });
};

/** Whether a ledger answer for this account carries the Clarity Plus capability. */
export function grantsClarityPlus(answer: unknown, accountId: string): boolean {
  const { access } = subjectProductGrantSnapshotSchema.parse(answer);
  if (access.subjectAccountId !== accountId || access.productId !== CLARITY_PLUS_LEDGER.productId) {
    throw new Error('Clarity Plus entitlement attribution differs');
  }
  return access.capabilities.some(
    ({ key, grantIds }) => key === CLARITY_PLUS_LEDGER.capabilityKey && grantIds.length > 0,
  );
}

/**
 * A ledger lookup that owns its cache and its in-flight reads. The reader is a
 * parameter, so a test builds its own lookup instead of resetting a shared one.
 */
export function createClarityPlusLookup(
  read: LedgerReader,
): (accountId: string) => Promise<boolean> {
  const cache = new Map<string, { granted: boolean; expires: number }>();
  const inFlight = new Map<string, Promise<boolean>>();

  function remember(accountId: string, granted: boolean, ttl: number): void {
    if (cache.size >= MAX_CACHED_ACCOUNTS) {
      const now = Date.now();
      for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key);
      if (cache.size >= MAX_CACHED_ACCOUNTS) cache.clear();
    }
    cache.set(accountId, { granted, expires: Date.now() + ttl });
  }

  async function load(accountId: string): Promise<boolean> {
    try {
      const signal = AbortSignal.timeout(LEDGER_TIMEOUT_MS);
      const granted = grantsClarityPlus(await read(accountId, signal), accountId);
      remember(accountId, granted, granted ? GRANTED_TTL_MS : DENIED_TTL_MS);
      return granted;
    } catch (err) {
      log.credits.warn({ err }, 'Oxy product-access read failed; the ledger grants nothing');
      remember(accountId, false, FAILED_TTL_MS);
      return false;
    }
  }

  return (accountId) => {
    const cached = cache.get(accountId);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.granted);
    const pending = inFlight.get(accountId);
    if (pending) return pending;
    const started = load(accountId).finally(() => inFlight.delete(accountId));
    inFlight.set(accountId, started);
    return started;
  };
}

/**
 * Whether the shared ledger grants this account Clarity Plus (an Oxy One plan
 * that includes it). Never throws and never grants on failure.
 */
export const hasClarityPlusFromLedger = createClarityPlusLookup(readFromOxy);
