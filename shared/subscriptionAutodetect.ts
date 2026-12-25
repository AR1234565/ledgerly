// Pure planning core for subscription auto-add. Runs entirely on data the
// caller passes in — no D1, no AI, no clock reads beyond what detectPatterns
// already takes — so both the worker and the unit tests exercise the exact
// same decisions.
//
// Tiers, first match wins per merchant:
//   1. Known-registry hit  → auto-add immediately, even on a FIRST payment,
//      using the registry entry's default cadence (the user curates this list
//      in Settings; it ships seeded from DEFAULT_SUBSCRIPTION_REGISTRY).
//   2. Repetition engine  → a shared/detection.ts pattern with
//      kind === 'subscription' AND confidence === 'high' is auto-added;
//      'likely' ones stay Keep/Ignore suggestion cards, exactly as today.
//   3. AI candidates      → merchants nothing decided on are handed back to
//      the worker, which may classify them with the configured AI provider
//      (verdicts are cached per merchant — worker/subscriptionAuto.ts).
//
// Guards everywhere: never income, never a merchant already confirmed in
// subscriptions OR recurring (normalized-name match), never a pattern key the
// user dismissed, and at most AUTO_ADD_CAP additions per insert call.
import {
  detectPatterns,
  nextCadenceDate,
  normalizeMerchant,
  patternKey,
} from './detection';
import type {
  Cadence,
  DetectedPattern,
  Settings,
  Subscription,
  Transaction,
} from './types';

/** Max subscriptions one insert call may auto-add — a bulk import must not
 * spawn a wall of additions. */
export const AUTO_ADD_CAP = 3;

/** Display note stamped on every auto-added item (shown as a chip in the UI). */
export const AUTO_DETECTED_NOTE = 'Auto-detected';

/**
 * One merchant the tiers above could not decide on — the worker may run the
 * AI classifier on it. `tx` is that merchant's most recent expense.
 */
export interface AiCandidate {
  normalized: string;
  tx: Transaction;
}

export interface AutoAddPlan {
  /** Ready-to-persist subscriptions (tiers 1–2), capped at AUTO_ADD_CAP. */
  autoAdd: Subscription[];
  /** Undecided merchants for the AI tier, in first-seen order. */
  aiCandidates: AiCandidate[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalize a registry entry's name the same way merchants are normalized. */
export function normalizeRegistryName(name: string): string {
  return normalizeMerchant(name);
}

/**
 * Find the registry entry a normalized merchant name matches, or null.
 * Single-word entries match whole words (optional plural 's'); multi-word
 * entries match as substrings. First entry in registry order wins.
 */
export function findRegistryEntry(
  normalized: string,
  registry: readonly { name: string; cadence: Cadence }[],
): { name: string; cadence: Cadence } | null {
  const entries = registry.map((e) => ({
    name: normalizeRegistryName(e.name),
    cadence: e.cadence,
  }));
  const multiWord = entries.filter((e) => e.name.includes(' '));
  const lower = normalized;
  for (const e of entries) {
    if (e.name.includes(' ')) continue;
    const re = new RegExp(`\\b${escapeRegex(e.name)}s?\\b`, 'i');
    if (re.test(lower)) return e;
  }
  for (const e of multiWord) {
    if (lower.includes(e.name)) return e;
  }
  return null;
}

/** Build a subscription from a confirmed detection pattern. Pure. */
export function subscriptionFromPattern(pattern: DetectedPattern): Subscription {
  return {
    id: crypto.randomUUID(),
    name: pattern.merchant,
    category: pattern.category,
    amount: pattern.averageAmount,
    cadence: pattern.cadence,
    nextDate: pattern.nextDate,
    account: undefined,
    active: true,
    note: AUTO_DETECTED_NOTE,
  };
}

/**
 * Build a subscription from a merchant's most recent expense + a decided
 * cadence (registry entry or AI verdict). The next date is that expense's
 * date advanced one cadence period with the engine's own calendar math, so
 * "renewal" dates behave identically to engine-detected patterns.
 */
export function subscriptionFromTx(tx: Transaction, cadence: Cadence): Subscription {
  const anchorDay = Number(tx.date.slice(8, 10));
  return {
    id: crypto.randomUUID(),
    name: tx.merchant,
    category: tx.category,
    amount: Math.round(tx.amount * 100) / 100,
    cadence,
    nextDate: nextCadenceDate(tx.date, cadence, anchorDay),
    account: tx.account,
    active: true,
    note: AUTO_DETECTED_NOTE,
  };
}

/** Normalized names of every confirmed subscription/recurring item. */
function confirmedNames(settings: Settings): Set<string> {
  const out = new Set<string>();
  for (const item of [...settings.subscriptions, ...settings.recurring]) {
    const normalized = normalizeMerchant(item.name);
    if (normalized) out.add(normalized);
  }
  return out;
}

/**
 * Plan the auto-adds for the merchants of a just-inserted batch. `transactions`
 * is the FULL ledger (the repetition engine needs the history); the caller is
 * responsible for passing the real ledger, not just the new rows.
 * `affectedNormalized` are the normalized names of the inserted EXPENSE rows,
 * deduped, in insertion order.
 */
export function planAutoSubscriptions(
  transactions: readonly Transaction[],
  settings: Settings,
  affectedNormalized: readonly string[],
  now: Date = new Date(),
): AutoAddPlan {
  const autoAdd: Subscription[] = [];
  const aiCandidates: AiCandidate[] = [];

  if (settings.subscriptionAutoDetect !== true) {
    return { autoAdd, aiCandidates };
  }

  // Most recent expense per affected merchant — the anchor for registry/AI
  // items (display merchant, amount, category, account, next-date base).
  const affected = new Set(affectedNormalized);
  const latestExpense = new Map<string, Transaction>();
  for (const tx of transactions) {
    if (tx.type !== 'expense') continue;
    const normalized = normalizeMerchant(tx.merchant);
    if (!normalized || !affected.has(normalized)) continue;
    const current = latestExpense.get(normalized);
    if (
      !current ||
      tx.date > current.date ||
      (tx.date === current.date && tx.createdAt > current.createdAt)
    ) {
      latestExpense.set(normalized, tx);
    }
  }

  // Tier 2 index: high-confidence subscription patterns by normalized name.
  const highConfidence = new Map<string, DetectedPattern>();
  for (const p of detectPatterns([...transactions], now)) {
    if (p.kind !== 'subscription' || p.confidence !== 'high') continue;
    highConfidence.set(p.normalized, p);
  }

  const confirmed = confirmedNames(settings);
  const dismissed = new Set(settings.dismissedPatterns);
  const registry = settings.subscriptionRegistry ?? [];

  for (const normalized of affectedNormalized) {
    const tx = latestExpense.get(normalized);
    if (!tx) continue; // income-only merchant — never a subscription
    if (confirmed.has(normalized)) continue;

    if (autoAdd.length >= AUTO_ADD_CAP) {
      // Cap reached: don't even queue AI work this call.
      continue;
    }

    // Tier 2 first — a real observed rhythm outranks a static registry guess.
    const pattern = highConfidence.get(normalized);
    if (pattern && !dismissed.has(pattern.key)) {
      autoAdd.push(subscriptionFromPattern(pattern));
      continue;
    }

    // Tier 1 — known merchant, fires on the very first payment.
    const entry = findRegistryEntry(normalized, registry);
    if (entry && !dismissed.has(patternKey(normalized, entry.cadence))) {
      autoAdd.push(subscriptionFromTx(tx, entry.cadence));
      continue;
    }

    // A merchant the user has dismissed at ANY cadence is settled: Undo on an
    // auto-add (or Ignore on a suggestion) must not let the AI tier walk the
    // same merchant back in under a different cadence.
    const dismissedAnyCadence = [...dismissed].some((k) => k.startsWith(`${normalized}|`));
    if (dismissedAnyCadence) continue;

    aiCandidates.push({ normalized, tx });
  }

  return { autoAdd, aiCandidates };
}

/** The strict verdict shape the AI tier must produce. */
export interface ClassificationVerdict {
  isSubscription: boolean;
  /** Null when isSubscription is false or the model could not name a cadence. */
  cadence: Cadence | null;
}

const CADENCES: readonly Cadence[] = ['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'];

/**
 * Parse a model's classification JSON. Strict on purpose: anything that is
 * not exactly the expected shape is a null verdict, which the worker treats
 * as "not a subscription" — AI never gets the benefit of the doubt, it only
 * ever adds signal when it is unambiguous.
 */
export function parseClassificationVerdict(raw: unknown): ClassificationVerdict | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.isSubscription !== 'boolean') return null;
  if (obj.isSubscription === false) {
    return { isSubscription: false, cadence: null };
  }
  const cadence = typeof obj.cadence === 'string' ? (obj.cadence as Cadence) : null;
  if (!cadence || !CADENCES.includes(cadence)) return null;
  return { isSubscription: true, cadence };
}
