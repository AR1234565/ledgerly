// Subscription auto-add: the pure planning core (shared/subscriptionAutodetect)
// plus the AI verdict parser. These pin every promise the feature makes to the
// user — first-payment registry adds, high-confidence-only repetition adds,
// never income, never a confirmed/dismissed merchant, and the 3-per-call cap.
// The D1/AI plumbing is best-effort by contract and covered by the smoke test.
import { describe, expect, it } from 'vitest';
import {
  findRegistryEntry,
  normalizeRegistryName,
  parseClassificationVerdict,
  planAutoSubscriptions,
  subscriptionFromTx,
  AUTO_ADD_CAP,
  AUTO_DETECTED_NOTE,
} from '../shared/subscriptionAutodetect';
import { normalizeMerchant, patternKey } from '../shared/detection';
import { defaultSettings, type Settings, type Transaction } from '../shared/types';

function settings(overrides: Partial<Settings> = {}): Settings {
  return { ...defaultSettings(), ...overrides };
}

function tx(
  overrides: Partial<Transaction> & { id: string; merchant: string },
): Transaction {
  return {
    date: '2026-12-25',
    amount: 2500,
    type: 'expense',
    category: 'Subscriptions',
    account: 'Main Checking',
    tags: [],
    receipt: false,
    source: 'manual',
    fingerprint: overrides.id,
    createdAt: `2026-12-25T0${overrides.id.length % 10}:00:00.000Z`,
    ...overrides,
  };
}

const REGISTRY = [
  { name: 'netflix', cadence: 'monthly' as const },
  { name: 'openai', cadence: 'monthly' as const },
  { name: 'namecheap', cadence: 'annual' as const },
  { name: 'amazon prime', cadence: 'monthly' as const },
];

describe('registry matching', () => {
  it('matches whole words, case-insensitively, with optional plural', () => {
    expect(findRegistryEntry('netflix', REGISTRY)?.name).toBe('netflix');
    expect(findRegistryEntry('Netflix', REGISTRY)?.name).toBe('netflix');
    expect(findRegistryEntry('NETFLIX.COM 855-221-4849', REGISTRY)?.name).toBe('netflix');
    expect(findRegistryEntry('netflixs', REGISTRY)?.name).toBe('netflix');
  });

  it('never matches inside unrelated words', () => {
    expect(findRegistryEntry('netflicks diner', REGISTRY)).toBeNull();
    expect(findRegistryEntry('openair ventures', REGISTRY)).toBeNull();
    expect(findRegistryEntry('mynamecheapo', REGISTRY)).toBeNull();
  });

  it('matches multi-word entries as substrings', () => {
    expect(findRegistryEntry('amazon prime video', REGISTRY)?.name).toBe('amazon prime');
  });

  it('normalizes registry names like merchants', () => {
    expect(normalizeRegistryName('Netflix.com #123456')).toBe('netflix com');
    // And that normalized form still word-boundary matches the registry.
    expect(findRegistryEntry('netflix com', REGISTRY)?.name).toBe('netflix');
  });
});

describe('subscriptionFromTx', () => {
  it('builds a monthly item with the next date one month out', () => {
    const item = subscriptionFromTx(tx({ id: 'a', merchant: 'Netflix', date: '2026-01-31' }), 'monthly');
    expect(item.name).toBe('Netflix');
    expect(item.amount).toBe(2500);
    expect(item.cadence).toBe('monthly');
    // Jan 31 -> Feb 28 (clamped), calendar-aware like the engine.
    expect(item.nextDate).toBe('2026-02-28');
    expect(item.account).toBe('Main Checking');
    expect(item.active).toBe(true);
    expect(item.note).toBe(AUTO_DETECTED_NOTE);
  });

  it('builds an annual item one year out', () => {
    const item = subscriptionFromTx(tx({ id: 'a', merchant: 'Namecheap', date: '2026-12-25' }), 'annual');
    expect(item.nextDate).toBe('2027-12-25');
  });
});

describe('planAutoSubscriptions', () => {
  it('is a no-op when the master switch is off', () => {
    const plan = planAutoSubscriptions(
      [tx({ id: 'a', merchant: 'Netflix' })],
      settings({ subscriptionAutoDetect: false, subscriptionRegistry: REGISTRY }),
      ['netflix'],
    );
    expect(plan.autoAdd).toEqual([]);
    expect(plan.aiCandidates).toEqual([]);
  });

  it('adds a registry merchant on its very FIRST payment', () => {
    const plan = planAutoSubscriptions(
      [tx({ id: 'a', merchant: 'Netflix' })],
      settings({ subscriptionRegistry: REGISTRY }),
      ['netflix'],
    );
    expect(plan.autoAdd).toHaveLength(1);
    expect(plan.autoAdd[0].name).toBe('Netflix');
    expect(plan.autoAdd[0].cadence).toBe('monthly');
    expect(plan.aiCandidates).toEqual([]);
  });

  it('skips a merchant already confirmed as a subscription or recurring item', () => {
    const existing = {
      id: 'sub-1',
      name: 'Netflix',
      category: 'Subscriptions',
      amount: 2500,
      cadence: 'monthly' as const,
      nextDate: '2027-01-25',
      active: true,
    };
    const plan = planAutoSubscriptions(
      [tx({ id: 'a', merchant: 'Netflix' })],
      settings({ subscriptionRegistry: REGISTRY, subscriptions: [existing] }),
      ['netflix'],
    );
    expect(plan.autoAdd).toEqual([]);
    // Confirmed means decided — not even an AI candidate.
    expect(plan.aiCandidates).toEqual([]);

    const plan2 = planAutoSubscriptions(
      [tx({ id: 'a', merchant: 'Netflix' })],
      settings({ subscriptionRegistry: REGISTRY, recurring: [existing] }),
      ['netflix'],
    );
    expect(plan2.autoAdd).toEqual([]);
  });

  it('respects a dismissal: no re-add, no AI candidate for the registry tier', () => {
    const key = patternKey('netflix', 'monthly');
    const plan = planAutoSubscriptions(
      [tx({ id: 'a', merchant: 'Netflix' })],
      settings({ subscriptionRegistry: REGISTRY, dismissedPatterns: [key] }),
      ['netflix'],
    );
    expect(plan.autoAdd).toEqual([]);
    // Undecided by registry because it was dismissed — still hand to AI? No:
    // dismissal is a user decision, the merchant is settled.
    expect(plan.aiCandidates).toEqual([]);
  });

  it('auto-adds a high-confidence repetition pattern', () => {
    const rows = [
      tx({ id: 'a', merchant: 'Corner Gym', date: '2026-09-05', amount: 3000, category: 'Health' }),
      tx({ id: 'b', merchant: 'Corner Gym', date: '2026-10-05', amount: 3000, category: 'Health' }),
      tx({ id: 'c', merchant: 'Corner Gym', date: '2026-11-05', amount: 3000, category: 'Health' }),
      tx({ id: 'd', merchant: 'Corner Gym', date: '2026-12-05', amount: 3000, category: 'Health' }),
    ];
    // 'gym' is an engine subscription hint; 4 stable monthly occurrences →
    // kind 'subscription', confidence 'high'.
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), ['corner gym']);
    expect(plan.autoAdd).toHaveLength(1);
    expect(plan.autoAdd[0].name).toBe('Corner Gym');
    expect(plan.autoAdd[0].cadence).toBe('monthly');
    expect(plan.autoAdd[0].note).toBe(AUTO_DETECTED_NOTE);
  });

  it('leaves a LIKELY pattern as an AI candidate, never an auto-add', () => {
    // Only two occurrences — the engine can classify the interval but cannot
    // reach 'high' confidence (needs >=3 occurrences, <=12% variation).
    const rows = [
      tx({ id: 'a', merchant: 'Corner Gym', date: '2026-11-05', amount: 3000 }),
      tx({ id: 'b', merchant: 'Corner Gym', date: '2026-12-05', amount: 3000 }),
    ];
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), ['corner gym']);
    expect(plan.autoAdd).toEqual([]);
    expect(plan.aiCandidates.map((c) => c.normalized)).toEqual(['corner gym']);
  });

  it('never treats income as a subscription', () => {
    const rows = [
      tx({ id: 'a', merchant: 'Patreon Payout', type: 'income', amount: 500 }),
    ];
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), [
      normalizeMerchant('Patreon Payout'),
    ]);
    expect(plan.autoAdd).toEqual([]);
    expect(plan.aiCandidates).toEqual([]);
  });

  it('caps auto-adds per call', () => {
    const rows: Transaction[] = [];
    const affected: string[] = [];
    for (let i = 0; i < 6; i++) {
      const merchant = `netflix ${i}`;
      affected.push(normalizeMerchant(merchant));
      rows.push(tx({ id: `t${i}`, merchant, amount: 1000 + i }));
    }
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), affected);
    expect(plan.autoAdd).toHaveLength(AUTO_ADD_CAP);
  });

  it('repetition outranks the registry when both apply', () => {
    // Netflix charged 4 stable times, AND in the registry: the observed
    // pattern (real amounts, engine next-date) must win over the static guess.
    const rows = [
      tx({ id: 'a', merchant: 'Netflix', date: '2026-09-05', amount: 2500 }),
      tx({ id: 'b', merchant: 'Netflix', date: '2026-10-05', amount: 2500 }),
      tx({ id: 'c', merchant: 'Netflix', date: '2026-11-05', amount: 2500 }),
      tx({ id: 'd', merchant: 'Netflix', date: '2026-12-05', amount: 2500 }),
    ];
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), ['netflix']);
    expect(plan.autoAdd).toHaveLength(1);
    // The engine's average is the same 2500 here; the tell is nextDate being
    // advanced from the LAST occurrence (2026-12-05 → 2027-01-05), not from a
    // single latest-registry anchor date.
    expect(plan.autoAdd[0].nextDate).toBe('2027-01-05');
  });

  it('passes undecided unknown merchants to the AI tier in first-seen order', () => {
    const rows = [
      tx({ id: 'a', merchant: 'Mystery SaaS Co', amount: 900 }),
      tx({ id: 'b', merchant: 'Other Unknown Ltd', amount: 400 }),
    ];
    const plan = planAutoSubscriptions(rows, settings({ subscriptionRegistry: REGISTRY }), [
      'mystery saas co',
      'other unknown ltd',
    ]);
    expect(plan.autoAdd).toEqual([]);
    expect(plan.aiCandidates.map((c) => c.normalized)).toEqual([
      'mystery saas co',
      'other unknown ltd',
    ]);
    expect(plan.aiCandidates[0].tx.merchant).toBe('Mystery SaaS Co');
  });
});

describe('parseClassificationVerdict', () => {
  it('accepts a subscription verdict with a real cadence', () => {
    expect(parseClassificationVerdict({ isSubscription: true, cadence: 'monthly' })).toEqual({
      isSubscription: true,
      cadence: 'monthly',
    });
  });

  it('accepts a plain not-a-subscription verdict', () => {
    expect(parseClassificationVerdict({ isSubscription: false })).toEqual({
      isSubscription: false,
      cadence: null,
    });
    // Even a bogus cadence alongside is fine when the answer is "no".
    expect(parseClassificationVerdict({ isSubscription: false, cadence: 'whenever' })).toEqual({
      isSubscription: false,
      cadence: null,
    });
  });

  it('rejects a subscription verdict with a missing or invented cadence', () => {
    expect(parseClassificationVerdict({ isSubscription: true })).toBeNull();
    expect(parseClassificationVerdict({ isSubscription: true, cadence: 'whenever' })).toBeNull();
    expect(parseClassificationVerdict({ isSubscription: true, cadence: null })).toBeNull();
  });

  it('rejects garbage of every shape', () => {
    for (const bad of [null, undefined, 'yes', 42, [], {}, { cadence: 'monthly' }, { isSubscription: 'true' }]) {
      expect(parseClassificationVerdict(bad)).toBeNull();
    }
  });
});
