import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Bun runs this suite too: a plain object, no `vi.hoisted`.
const mocks = {
  findActiveSubscriptions: vi.fn(),
  getPlans: vi.fn(),
  getPlanFeatures: vi.fn(),
  hasClarityPlusFromLedger: vi.fn(),
};

vi.mock('../../db/subscription-repository.js', () => ({
  findActiveSubscriptions: mocks.findActiveSubscriptions,
}));
vi.mock('../product-catalogue.js', () => ({
  getPlans: mocks.getPlans,
  getPlanFeatures: mocks.getPlanFeatures,
}));
vi.mock('../oxy-product-access.js', () => ({
  hasClarityPlusFromLedger: mocks.hasClarityPlusFromLedger,
}));

// Imported after the mocks exist: the factories above close over `mocks`.
let CLARITY_PLUS_FEATURES: readonly string[];
let CLARITY_PLUS_PLAN_ID: string;
let getUserEntitlements: typeof import('../plan-access.js').getUserEntitlements;
let invalidateEntitlementsCache: typeof import('../plan-access.js').invalidateEntitlementsCache;

beforeAll(async () => {
  ({
    CLARITY_PLUS_FEATURES,
    CLARITY_PLUS_PLAN_ID,
    getUserEntitlements,
    invalidateEntitlementsCache,
  } = await import('../plan-access.js'));
});

const USER = 'user-1';

beforeEach(() => {
  vi.clearAllMocks();
  invalidateEntitlementsCache(USER);
  mocks.findActiveSubscriptions.mockResolvedValue([]);
  mocks.getPlans.mockResolvedValue([]);
  mocks.getPlanFeatures.mockResolvedValue([]);
  mocks.hasClarityPlusFromLedger.mockResolvedValue(false);
});

function stripeSubscriber() {
  mocks.findActiveSubscriptions.mockResolvedValue([{ planId: 'clarity-plus-stripe' }]);
  mocks.getPlans.mockResolvedValue([{ planId: 'clarity-plus-stripe', sortOrder: 5 }]);
  mocks.getPlanFeatures.mockResolvedValue([
    { planId: 'clarity-plus-stripe', featureId: 'deep-research', enabled: true },
  ]);
}

describe('getUserEntitlements', () => {
  it('gives nothing to a person with neither source', async () => {
    expect(await getUserEntitlements(USER)).toEqual({ features: {}, planId: 'free' });
  });

  it('unlocks deep research and the high and xhigh levels when the Oxy ledger grants Clarity Plus', async () => {
    mocks.hasClarityPlusFromLedger.mockResolvedValue(true);
    const result = await getUserEntitlements(USER);
    expect(result.planId).toBe(CLARITY_PLUS_PLAN_ID);
    expect(result.features).toEqual({
      'deep-research': true,
      'power-level-high': true,
      'power-level-xhigh': true,
    });
    expect([...CLARITY_PLUS_FEATURES].sort()).toEqual(Object.keys(result.features).sort());
    // Costly levels stay with the Stripe source.
    expect(result.features['power-level-pro']).toBeUndefined();
    expect(result.features['power-level-ultra']).toBeUndefined();
    expect(mocks.hasClarityPlusFromLedger).toHaveBeenCalledWith(USER);
  });

  it('keeps an existing Stripe subscriber entitled when the ledger grants nothing', async () => {
    stripeSubscriber();
    const result = await getUserEntitlements(USER);
    expect(result).toEqual({
      features: { 'deep-research': true },
      planId: 'clarity-plus-stripe',
    });
  });

  it('is entitled if either source grants: the two are unioned, the own plan label kept', async () => {
    stripeSubscriber();
    mocks.hasClarityPlusFromLedger.mockResolvedValue(true);
    const result = await getUserEntitlements(USER);
    expect(result.planId).toBe('clarity-plus-stripe');
    for (const feature of CLARITY_PLUS_FEATURES) expect(result.features[feature]).toBe(true);
  });

  it('keeps pro and ultra for the Stripe source: a Stripe plan listing them still grants them', async () => {
    mocks.findActiveSubscriptions.mockResolvedValue([{ planId: 'clarity-max-stripe' }]);
    mocks.getPlans.mockResolvedValue([{ planId: 'clarity-max-stripe', sortOrder: 9 }]);
    mocks.getPlanFeatures.mockResolvedValue([
      { planId: 'clarity-max-stripe', featureId: 'power-level-pro', enabled: true },
      { planId: 'clarity-max-stripe', featureId: 'power-level-ultra', enabled: true },
    ]);
    mocks.hasClarityPlusFromLedger.mockResolvedValue(true);
    const result = await getUserEntitlements(USER);
    expect(result.features['power-level-pro']).toBe(true);
    expect(result.features['power-level-ultra']).toBe(true);
    expect(result.features['power-level-xhigh']).toBe(true);
  });

  it('fails closed when the ledger denies and there is no subscription', async () => {
    mocks.hasClarityPlusFromLedger.mockResolvedValue(false);
    const result = await getUserEntitlements(USER);
    expect(result.features).toEqual({});
  });

  it('applies a ledger change on the next call even while the Stripe side is cached', async () => {
    stripeSubscriber();
    await getUserEntitlements(USER);
    mocks.hasClarityPlusFromLedger.mockResolvedValue(true);
    const granted = await getUserEntitlements(USER);
    expect(granted.features['power-level-xhigh']).toBe(true);
    mocks.hasClarityPlusFromLedger.mockResolvedValue(false);
    const revoked = await getUserEntitlements(USER);
    expect(revoked.features['power-level-xhigh']).toBeUndefined();
    expect(mocks.findActiveSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('does not let one account’s ledger answer leak to another', async () => {
    mocks.hasClarityPlusFromLedger.mockImplementation(async (id: string) => id === USER);
    expect((await getUserEntitlements(USER)).features['deep-research']).toBe(true);
    expect((await getUserEntitlements('user-2')).features['deep-research']).toBeUndefined();
  });
});
