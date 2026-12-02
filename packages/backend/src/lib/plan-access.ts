/**
 * Plan access & entitlements helper.
 * Resolves which plan features a user has from their subscription(s): the
 * features Clarity's own product reads, and the ones the capability
 * catalogue's feature gates answer Alia with (`capabilities/catalog/features.ts`).
 *
 * Two sources, entitled if EITHER grants: the person's own Clarity (Stripe)
 * subscriptions, and Clarity Plus in Oxy's shared product-access ledger, which
 * an Oxy One plan grants (`lib/oxy-product-access.ts`). The ledger fails closed:
 * when it cannot be read it grants nothing, and the Stripe source still counts.
 * The Stripe side is cached per user (and cleared by its webhooks); the ledger
 * side keeps its own much shorter cache so a cancelled plan stops granting soon.
 */

import { findActiveSubscriptions } from '../db/subscription-repository.js';
import {
  DEEP_RESEARCH_PLAN_FEATURE,
  powerLevelPlanFeature,
} from '../capabilities/catalog/features.js';
import { hasClarityPlusFromLedger } from './oxy-product-access.js';
import { getPlans, getPlanFeatures } from './product-catalogue.js';

export interface Entitlements {
  features: Record<string, boolean | number>;
  planId: string | null;
}

/**
 * What a ledger grant of Clarity Plus (an Oxy One plan) unlocks. Deliberately
 * conservative: the costly `pro` and `ultra` power levels stay with Clarity's
 * own Stripe plans until a product decision says otherwise.
 */
export const CLARITY_PLUS_FEATURES: readonly string[] = Object.freeze([
  DEEP_RESEARCH_PLAN_FEATURE,
  powerLevelPlanFeature('high'),
  powerLevelPlanFeature('xhigh'),
]);
/** The label an Oxy One member has when no Clarity plan of their own ranks above it. */
export const CLARITY_PLUS_PLAN_ID = 'plus';

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const cache = new Map<string, { data: Entitlements; expires: number }>();

/** Own-subscription entitlements, the Stripe side; the ledger is layered on top. */
async function getSubscriptionEntitlements(userId: string): Promise<Entitlements> {
  const cached = cache.get(userId);
  if (cached && cached.expires > Date.now()) return cached.data;

  const subscriptions = await findActiveSubscriptions(userId);

  const planIds = subscriptions.map((s) => s.planId).filter(Boolean) as string[];
  if (planIds.length === 0) planIds.push('free');

  // Fetch all product plans and filter client-side during the storage port.
  const [allPlans, allPlanFeatures] = await Promise.all([
    getPlans(),
    Promise.all(planIds.map((id) => getPlanFeatures(id))).then((results) => results.flat()),
  ]);
  const plans = allPlans.filter((p) => planIds.includes(p.planId));
  const planFeatures = allPlanFeatures.filter((pf) => pf.enabled !== false);

  const features: Record<string, boolean | number> = {};
  for (const pf of planFeatures) {
    if (pf.limitValue != null) {
      features[pf.featureId] = Math.max((features[pf.featureId] as number) || 0, pf.limitValue);
    } else {
      features[pf.featureId] = true;
    }
  }

  const highestPlan = plans.reduce<{ planId: string; sortOrder: number }>(
    (highest, plan) =>
      plan.sortOrder > highest.sortOrder
        ? { planId: plan.planId, sortOrder: plan.sortOrder }
        : highest,
    { planId: 'free', sortOrder: -1 },
  ).planId;

  const result: Entitlements = {
    features,
    planId: highestPlan,
  };

  cache.set(userId, { data: result, expires: Date.now() + CACHE_TTL });
  return result;
}

/** Entitled if the person's own subscription OR the Oxy ledger grants it. */
export async function getUserEntitlements(userId: string): Promise<Entitlements> {
  const [own, ledgerPlus] = await Promise.all([
    getSubscriptionEntitlements(userId),
    hasClarityPlusFromLedger(userId),
  ]);
  if (!ledgerPlus) return own;
  const features: Record<string, boolean | number> = { ...own.features };
  for (const feature of CLARITY_PLUS_FEATURES) features[feature] = true;
  return {
    features,
    planId: own.planId && own.planId !== 'free' ? own.planId : CLARITY_PLUS_PLAN_ID,
  };
}

export function invalidateEntitlementsCache(userId: string): void {
  cache.delete(userId);
}
