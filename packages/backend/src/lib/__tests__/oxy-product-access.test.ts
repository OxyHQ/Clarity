import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../clarity-service-auth.js', () => ({ clarityOxyServer: vi.fn() }));
vi.mock('../logger.js', () => ({
  log: { credits: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } },
}));

import { CLARITY_PLUS_LEDGER } from '../clarity-identity.js';
import {
  DENIED_TTL_MS,
  FAILED_TTL_MS,
  GRANTED_TTL_MS,
  grantsClarityPlus,
  createClarityPlusLookup,
  type LedgerReader,
} from '../oxy-product-access.js';

const ACCOUNT = '01a0646a-078f-7f53-848d-a0f82d9f7fa6';
const OTHER = '01a0648b-8d73-70ad-8e67-1c07ddc5eb6e';
const NOW = '2026-12-02T12:00:00.000Z';
const period = { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' };

/** A grant snapshot as Oxy's `service-grants` route answers it. */
function snapshot(
  opts: { accountId?: string; productId?: string; key?: string; grants?: boolean } = {},
) {
  const accountId = opts.accountId ?? ACCOUNT;
  const productId = opts.productId ?? CLARITY_PLUS_LEDGER.productId;
  const key = opts.key ?? CLARITY_PLUS_LEDGER.capabilityKey;
  const granted = opts.grants ?? true;
  return {
    schemaVersion: 1,
    access: {
      schemaVersion: 1,
      subjectAccountId: accountId,
      productId,
      evaluatedAt: NOW,
      capabilities: granted ? [{ key, grantIds: ['grant-1'] }] : [],
      quotas: [],
      conflicts: [],
    },
    grants: granted
      ? [
          {
            schemaVersion: 1,
            id: 'grant-1',
            sourceSegmentId: 'segment-1',
            beneficiaryAccountId: accountId,
            offerId: 'oxy_one_pro_monthly',
            offerVersion: 1,
            origin: 'bundle',
            benefit: { kind: 'capability', productId, key },
            period,
            revokedAt: null,
          },
        ]
      : [],
  };
}

beforeEach(() => {
  vi.useRealTimers();
});

/** A fresh lookup (and cache) over a stubbed ledger read. */
function lookupOver(read: LedgerReader) {
  return createClarityPlusLookup(read);
}

describe('grantsClarityPlus', () => {
  it('grants on the clarity:plus capability with a grant behind it', () => {
    expect(grantsClarityPlus(snapshot(), ACCOUNT)).toBe(true);
  });

  it('does not grant an empty snapshot', () => {
    expect(grantsClarityPlus(snapshot({ grants: false }), ACCOUNT)).toBe(false);
  });

  it('does not grant a different capability key', () => {
    expect(grantsClarityPlus(snapshot({ key: 'pro' }), ACCOUNT)).toBe(false);
  });

  it('refuses an answer about another account', () => {
    expect(() => grantsClarityPlus(snapshot({ accountId: OTHER }), ACCOUNT)).toThrow(/attribution/);
  });

  it('refuses an answer about another product', () => {
    expect(() => grantsClarityPlus(snapshot({ productId: 'mention' }), ACCOUNT)).toThrow();
  });

  it('refuses a malformed answer', () => {
    expect(() =>
      grantsClarityPlus({ access: { capabilities: [{ key: 'plus' }] } }, ACCOUNT),
    ).toThrow();
    expect(() => grantsClarityPlus(null, ACCOUNT)).toThrow();
  });
});

describe('hasClarityPlusFromLedger', () => {
  it('reads the ledger for the account it was asked about', async () => {
    const read = vi.fn().mockResolvedValue(snapshot());
    const hasClarityPlusFromLedger = lookupOver(read);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    expect(read).toHaveBeenCalledWith(ACCOUNT, expect.any(AbortSignal));
  });

  it('fails closed when the ledger cannot be read', async () => {
    const hasClarityPlusFromLedger = lookupOver(vi.fn().mockRejectedValue(new Error('503')));
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(false);
  });

  it('fails closed on an answer about someone else', async () => {
    const hasClarityPlusFromLedger = lookupOver(
      vi.fn().mockResolvedValue(snapshot({ accountId: OTHER })),
    );
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(false);
  });

  it('shares one read between concurrent callers', async () => {
    const read = vi.fn().mockResolvedValue(snapshot());
    const hasClarityPlusFromLedger = lookupOver(read);
    const answers = await Promise.all([
      hasClarityPlusFromLedger(ACCOUNT),
      hasClarityPlusFromLedger(ACCOUNT),
      hasClarityPlusFromLedger(ACCOUNT),
    ]);
    expect(answers).toEqual([true, true, true]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('keeps accounts apart', async () => {
    const read = vi.fn(async (accountId: string) =>
      snapshot({ accountId, grants: accountId === ACCOUNT }),
    );
    const hasClarityPlusFromLedger = lookupOver(read);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    expect(await hasClarityPlusFromLedger(OTHER)).toBe(false);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('serves a grant from cache, then re-reads it after its TTL so a revocation lands', async () => {
    vi.useFakeTimers();
    const read = vi
      .fn()
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(snapshot({ grants: false }));
    const hasClarityPlusFromLedger = lookupOver(read);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    vi.advanceTimersByTime(GRANTED_TTL_MS - 1);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('re-reads a denial sooner than a grant, so a new member is not kept waiting', async () => {
    vi.useFakeTimers();
    const read = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ grants: false }))
      .mockResolvedValueOnce(snapshot());
    const hasClarityPlusFromLedger = lookupOver(read);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(false);
    vi.advanceTimersByTime(DENIED_TTL_MS + 1);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
  });

  it('does not keep a failure for long, and never serves a stale grant over it', async () => {
    vi.useFakeTimers();
    const read = vi
      .fn()
      .mockResolvedValueOnce(snapshot())
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(snapshot());
    const hasClarityPlusFromLedger = lookupOver(read);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
    vi.advanceTimersByTime(GRANTED_TTL_MS + 1);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(false);
    vi.advanceTimersByTime(FAILED_TTL_MS + 1);
    expect(await hasClarityPlusFromLedger(ACCOUNT)).toBe(true);
  });
});
