import { describe, expect, it } from 'vitest';
import {
  buildCutSuggestions,
  cutKey,
  hiddenCutStatus,
} from '../src/components/cutCosts/cutCostsMath';
import { defaultSettings, type Settings, type Transaction } from '../shared/types';

// Local-time "now" matches budgetMath's calendar-month window.
const NOW = new Date(2026, 11, 25); // Dec 25, 2026

function tx(partial: Partial<Transaction> & Pick<Transaction, 'date' | 'merchant' | 'category' | 'amount'>): Transaction {
  return {
    id: partial.id ?? crypto.randomUUID(),
    date: partial.date,
    merchant: partial.merchant,
    category: partial.category,
    amount: partial.amount,
    type: partial.type ?? 'expense',
    account: partial.account ?? 'Main Checking',
    tags: partial.tags ?? [],
    receipt: false,
    source: 'manual',
    fingerprint: 'fp',
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

function settings(patch: Partial<Settings> = {}): Settings {
  return { ...defaultSettings(), ...patch };
}

describe('buildCutSuggestions — over-budget categories', () => {
  it('flags an active budget whose current-month spend exceeds its limit', () => {
    const list = buildCutSuggestions(
      [tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 15000 })],
      settings({ budgets: [{ id: 'b1', category: 'Groceries', limit: 10000, active: true }] }),
      NOW,
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: 'budget:groceries:2026-12',
      kind: 'over-budget',
      title: 'Groceries',
      current: 15000,
      compare: 10000,
      monthlySaving: 5000,
    });
  });

  it('ignores inactive budgets and categories within budget', () => {
    const txs = [tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 9000 })];
    expect(
      buildCutSuggestions(
        txs,
        settings({ budgets: [{ id: 'b1', category: 'Groceries', limit: 10000, active: true }] }),
        NOW,
      ),
    ).toHaveLength(0);
    expect(
      buildCutSuggestions(
        [tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 15000 })],
        settings({ budgets: [{ id: 'b1', category: 'Groceries', limit: 10000, active: false }] }),
        NOW,
      ),
    ).toHaveLength(0);
  });
});

describe('buildCutSuggestions — rising categories', () => {
  it('flags a category up more than 20% on its previous 3-month average', () => {
    const list = buildCutSuggestions(
      [
        tx({ date: '2026-10-05', merchant: 'Store', category: 'Groceries', amount: 10000 }),
        tx({ date: '2026-11-05', merchant: 'Store', category: 'Groceries', amount: 10000 }),
        tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 20000 }),
      ],
      settings(),
      NOW,
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: 'rising:groceries:2026-12',
      kind: 'rising',
      monthlySaving: 10000,
    });
    expect(list[0].compare).toBe(10000);
  });

  it('requires spending in at least two of the previous three months', () => {
    const list = buildCutSuggestions(
      [
        tx({ date: '2026-11-05', merchant: 'Store', category: 'Travel', amount: 5000 }),
        tx({ date: '2026-12-10', merchant: 'Store', category: 'Travel', amount: 20000 }),
      ],
      settings(),
      NOW,
    );
    expect(list.filter((s) => s.kind === 'rising')).toHaveLength(0);
  });

  it('does not double-count a category already listed as over budget', () => {
    const list = buildCutSuggestions(
      [
        tx({ date: '2026-10-05', merchant: 'Store', category: 'Groceries', amount: 10000 }),
        tx({ date: '2026-11-05', merchant: 'Store', category: 'Groceries', amount: 10000 }),
        tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 20000 }),
      ],
      settings({ budgets: [{ id: 'b1', category: 'Groceries', limit: 15000, active: true }] }),
      NOW,
    );
    expect(list.map((s) => s.kind)).toEqual(['over-budget']);
  });

  it('ignores income transactions', () => {
    const list = buildCutSuggestions(
      [
        tx({ date: '2026-10-05', merchant: 'Client', category: 'Income', amount: 100000, type: 'income' }),
        tx({ date: '2026-11-05', merchant: 'Client', category: 'Income', amount: 100000, type: 'income' }),
        tx({ date: '2026-12-10', merchant: 'Client', category: 'Income', amount: 300000, type: 'income' }),
      ],
      settings(),
      NOW,
    );
    expect(list).toHaveLength(0);
  });
});

describe('buildCutSuggestions — repeated charges', () => {
  it('lists confirmed active recurring items with their monthly equivalent', () => {
    const list = buildCutSuggestions(
      [],
      settings({
        recurring: [
          {
            id: 'r1',
            name: 'Netflix',
            category: 'Subscriptions',
            amount: 3000,
            cadence: 'quarterly',
            nextDate: '2027-01-15',
            active: true,
          },
        ],
      }),
      NOW,
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: 'recurring',
      title: 'Netflix',
      monthlySaving: 1000,
    });
    expect(list[0].subtitle).toContain('Quarterly');
    expect(list[0].subtitle).toContain('confirmed');
  });

  it('lists detected patterns and dedupes confirmed items + ignored patterns', () => {
    const txs = [
      tx({ date: '2026-10-15', merchant: 'Netflix', category: 'Subscriptions', amount: 1500 }),
      tx({ date: '2026-11-15', merchant: 'Netflix', category: 'Subscriptions', amount: 1500 }),
      tx({ date: '2026-12-15', merchant: 'Netflix', category: 'Subscriptions', amount: 1500 }),
    ];
    const detected = buildCutSuggestions(txs, settings(), NOW);
    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      id: 'recurring:netflix|monthly',
      kind: 'recurring',
      title: 'Netflix',
      monthlySaving: 1500,
    });
    expect(detected[0].subtitle).toContain('3 charges');

    // Ignored on the Recurring page -> absent here too.
    expect(buildCutSuggestions(txs, settings({ dismissedPatterns: ['netflix|monthly'] }), NOW)).toHaveLength(0);

    // Confirmed recurring item with the same key replaces the suggestion.
    const confirmed = buildCutSuggestions(
      txs,
      settings({
        recurring: [
          {
            id: 'r1',
            name: 'Netflix',
            category: 'Subscriptions',
            amount: 1500,
            cadence: 'monthly',
            nextDate: '2027-01-15',
            active: true,
          },
        ],
      }),
      NOW,
    );
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0].subtitle).toContain('confirmed');
  });

  it('skips inactive confirmed items', () => {
    const list = buildCutSuggestions(
      [],
      settings({
        subscriptions: [
          {
            id: 's1',
            name: 'Gym',
            category: 'Health',
            amount: 5000,
            cadence: 'monthly',
            nextDate: '2027-01-01',
            active: false,
          },
        ],
      }),
      NOW,
    );
    expect(list).toHaveLength(0);
  });

  it('sorts all suggestions by estimated monthly saving, largest first', () => {
    const list = buildCutSuggestions(
      [
        tx({ date: '2026-12-10', merchant: 'Store', category: 'Groceries', amount: 15000 }),
        tx({ date: '2026-12-12', merchant: 'Mall', category: 'Shopping', amount: 30000 }),
      ],
      settings({
        budgets: [
          { id: 'b1', category: 'Groceries', limit: 10000, active: true },
          { id: 'b2', category: 'Shopping', limit: 10000, active: true },
        ],
      }),
      NOW,
    );
    expect(list.map((s) => s.monthlySaving)).toEqual([20000, 5000]);
  });
});

describe('keep / silence dismissal keys', () => {
  const sample = {
    id: 'budget:groceries:2026-12',
    kind: 'over-budget' as const,
    title: 'Groceries',
    subtitle: '',
    current: 15000,
    compare: 10000,
    monthlySaving: 5000,
  };

  it('reports keep and silence independently and restores when both are removed', () => {
    expect(hiddenCutStatus([], sample)).toBeNull();
    expect(hiddenCutStatus([cutKey('keep', sample.id)], sample)).toBe('keep');
    expect(hiddenCutStatus([cutKey('silence', sample.id)], sample)).toBe('silence');
    expect(
      hiddenCutStatus([cutKey('keep', sample.id), cutKey('silence', sample.id)], sample),
    ).toBe('keep');
  });
});
