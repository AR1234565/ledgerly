// Savings feature: pure balance / leftover / net-worth math (shared/savings.ts)
// and the worker's boundary validators (worker/savings.ts). D1-backed writes are
// covered by the production smoke; these tests pin every calculation and rule
// the UI and server both rely on.
import { describe, expect, it } from 'vitest';
import {
  activeSavingsPots,
  monthFromKey,
  monthKeyOf,
  monthlySavingsSummary,
  netWorthBreakdown,
  periodSavingsSummary,
  potBalance,
  potMonthFlows,
  roundMoney,
  savingsLinkByTransaction,
  savingsMonthRange,
  savingsTotals,
  sortSavingsMovements,
} from '../shared/savings';
import type { SavingsMovement, SavingsPot, Transaction } from '../shared/types';
import {
  parseIsoDateField,
  parseNonNegativeMoney,
  parseOptionalIsoDate,
  parseOptionalNote,
  parseOptionalTarget,
  parsePotKind,
  parsePotName,
  parsePositiveMoney,
  parseSignedDelta,
} from '../worker/savings';

function pot(overrides: Partial<SavingsPot> & { id: string }): SavingsPot {
  return {
    name: overrides.id,
    kind: 'permanent',
    target: null,
    targetDate: null,
    note: null,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function movement(
  overrides: Partial<SavingsMovement> & { id: string; potId: string; amount: number },
): SavingsMovement {
  return {
    date: '2026-12-01',
    kind: 'deposit',
    note: '',
    transactionId: null,
    transferGroupId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function tx(
  overrides: Partial<Transaction> & { id: string; amount: number; type: Transaction['type'] },
): Transaction {
  return {
    date: '2026-12-05',
    merchant: overrides.id,
    category: 'General',
    account: 'Cash',
    tags: [],
    receipt: false,
    source: 'manual',
    fingerprint: overrides.id,
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

describe('roundMoney / potBalance', () => {
  it('rounds to 2 decimals', () => {
    expect(roundMoney(10.005)).toBe(10.01);
    expect(roundMoney(-0.004)).toBe(-0);
    expect(roundMoney(1.2349)).toBe(1.23);
  });

  it('sums only the pot’s signed movements in integer cents', () => {
    const movements = [
      movement({ id: 'm1', potId: 'a', amount: 1000, kind: 'opening' }),
      movement({ id: 'm2', potId: 'a', amount: 250.5, kind: 'deposit' }),
      movement({ id: 'm3', potId: 'a', amount: -50.25, kind: 'withdrawal', transactionId: 't1' }),
      movement({ id: 'm4', potId: 'b', amount: 999, kind: 'deposit' }),
    ];
    expect(potBalance('a', movements)).toBe(1200.25);
    expect(potBalance('b', movements)).toBe(999);
    expect(potBalance('missing', movements)).toBe(0);
  });

  it('avoids floating-point drift (0.1 + 0.2)', () => {
    const movements = [
      movement({ id: 'm1', potId: 'a', amount: 0.1 }),
      movement({ id: 'm2', potId: 'a', amount: 0.2 }),
    ];
    expect(potBalance('a', movements)).toBe(0.3);
  });
});

describe('activeSavingsPots / savingsTotals', () => {
  const pots = [
    pot({ id: 'p1', kind: 'permanent' }),
    pot({ id: 'p2', kind: 'monthly' }),
    pot({ id: 'p3', kind: 'permanent', archived: true }),
  ];
  const movements = [
    movement({ id: 'm1', potId: 'p1', amount: 500, kind: 'deposit' }),
    movement({ id: 'm2', potId: 'p2', amount: 200, kind: 'deposit' }),
    movement({ id: 'm3', potId: 'p3', amount: 100, kind: 'deposit' }),
    movement({ id: 'm4', potId: 'p3', amount: -100, kind: 'transfer_out' }),
  ];

  it('activeSavingsPots excludes archived pots but keeps order', () => {
    expect(activeSavingsPots(pots).map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('totals every pot, split by kind (an archived emptied pot nets to zero)', () => {
    expect(savingsTotals(pots, movements)).toEqual({ total: 700, permanent: 500, monthly: 200 });
  });

  it('empty inputs produce zeros', () => {
    expect(savingsTotals([], [])).toEqual({ total: 0, permanent: 0, monthly: 0 });
  });
});

describe('monthly leftover math', () => {
  const pots = [pot({ id: 'perm' }), pot({ id: 'monthly', kind: 'monthly' })];
  const transactions = [
    tx({ id: 'inc1', amount: 150000, type: 'income', date: '2026-12-01' }),
    tx({ id: 'inc2', amount: 50000, type: 'income', date: '2026-12-10' }),
    tx({ id: 'rent', amount: 80000, type: 'expense', date: '2026-12-02' }),
    tx({ id: 'food', amount: 40000, type: 'expense', date: '2026-12-12' }),
    // Savings-funded expense: linked to the withdrawal below.
    tx({ id: 'medical', amount: 10000, type: 'expense', date: '2026-12-15' }),
    // Outside the month — must be ignored.
    tx({ id: 'nov-income', amount: 999999, type: 'income', date: '2026-11-30' }),
    tx({ id: 'jan-expense', amount: 5, type: 'expense', date: '2027-01-01' }),
  ];
  const movements = [
    movement({ id: 'open', potId: 'perm', amount: 30000, kind: 'opening', date: '2026-12-01' }),
    movement({ id: 'tfr-out', potId: 'perm', amount: -5000, kind: 'transfer_out', date: '2026-12-05', transferGroupId: 'g1' }),
    movement({ id: 'tfr-in', potId: 'monthly', amount: 5000, kind: 'transfer_in', date: '2026-12-05', transferGroupId: 'g1' }),
    movement({ id: 'moved', potId: 'monthly', amount: 50000, kind: 'deposit', date: '2026-12-20' }),
    movement({
      id: 'spend',
      potId: 'monthly',
      amount: -10000,
      kind: 'withdrawal',
      date: '2026-12-15',
      transactionId: 'medical',
    }),
    movement({ id: 'adj', potId: 'perm', amount: 2500, kind: 'adjustment', date: '2026-12-21', note: 'interest' }),
  ];

  it('matches the agreed worked example', () => {
    const summary = monthlySavingsSummary(new Date(2026, 11, 15), transactions, movements);
    expect(summary).toEqual({
      income: 200000,
      regularSpent: 120000,
      savingsSpent: 10000,
      leftover: 80000,
      movedToSavings: 50000,
      stillToSave: 30000,
      leftToSave: 30000,
      netSaved: 40000, // +50,000 deposit − 10,000 withdrawal
    });
  });

  it('openings, transfers and adjustments never count as moved-to-savings leftover', () => {
    const summary = monthlySavingsSummary(new Date(2026, 11, 1), transactions, movements);
    expect(summary.movedToSavings).toBe(50000);
    expect(summary.stillToSave).toBe(30000);
    expect(summary.netSaved).toBe(40000);
  });

  it('clamps stillToSave at zero and reports negative leftover honestly', () => {
    const summary = periodSavingsSummary(
      '2026-12-01',
      '2026-12-31',
      [tx({ id: 'i', amount: 100, type: 'income' }), tx({ id: 'e', amount: 150, type: 'expense' })],
      [movement({ id: 'm', potId: 'monthly', amount: 10, kind: 'deposit' })],
    );
    expect(summary.leftover).toBe(-50);
    expect(summary.movedToSavings).toBe(10);
    expect(summary.stillToSave).toBe(0);
    expect(summary.leftToSave).toBe(-60);
  });

  it('null range bounds mean all time', () => {
    const summary = periodSavingsSummary(null, null, transactions, movements);
    expect(summary.income).toBe(200000 + 999999);
    expect(summary.regularSpent).toBe(120000 + 5);
  });

  it('multiple deposits in the month accumulate in movedToSavings', () => {
    const summary = periodSavingsSummary(
      '2026-12-01',
      '2026-12-31',
      [tx({ id: 'i', amount: 1000, type: 'income' })],
      [
        movement({ id: 'a', potId: 'monthly', amount: 300, kind: 'deposit' }),
        movement({ id: 'b', potId: 'perm', amount: 700, kind: 'deposit' }),
      ],
    );
    expect(summary.movedToSavings).toBe(1000);
    expect(summary.stillToSave).toBe(0);
  });

  it('a linked expense is excluded from regularSpent for a bounded month', () => {
    const summary = periodSavingsSummary('2026-12-01', '2026-12-31', transactions, movements);
    expect(summary.savingsSpent).toBe(10000);
    expect(summary.regularSpent).toBe(120000);
  });
});

describe('month helpers', () => {
  it('month range is first through last calendar day', () => {
    expect(savingsMonthRange(new Date(2026, 1, 10))).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(savingsMonthRange(new Date(2028, 1, 10))).toEqual({ start: '2028-02-01', end: '2028-02-29' });
    expect(savingsMonthRange(new Date(2026, 11, 31))).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('monthKeyOf / monthFromKey round-trip and reject malformed keys', () => {
    const d = new Date(2026, 11, 25);
    expect(monthKeyOf(d)).toBe('2026-12');
    const parsed = monthFromKey('2026-12');
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(1);
    for (const bad of ['', '2026-13', '2026-00', '2026-1', 'not-a-month']) {
      expect(monthFromKey(bad)).toBeNull();
    }
  });

  it('potMonthFlows reports positive ins, negative outs and net for one pot within the month', () => {
    const movements = [
      movement({ id: 'm1', potId: 'p', amount: 500, kind: 'deposit', date: '2026-12-02' }),
      movement({ id: 'm2', potId: 'p', amount: -200, kind: 'withdrawal', date: '2026-12-03' }),
      movement({ id: 'm3', potId: 'p', amount: 50, kind: 'deposit', date: '2026-11-30' }),
      movement({ id: 'm4', potId: 'other', amount: 999, kind: 'deposit', date: '2026-12-03' }),
    ];
    expect(potMonthFlows('p', new Date(2026, 11, 15), movements)).toEqual({ in: 500, out: -200, net: 300 });
    expect(potMonthFlows('p', new Date(2026, 10, 15), movements)).toEqual({ in: 50, out: 0, net: 50 });
  });
});

describe('links / sorting / net worth breakdown', () => {
  const movements = [
    movement({ id: 'old', potId: 'p', amount: 1, kind: 'deposit', date: '2026-12-01', createdAt: '2026-12-01T01:00:00Z' }),
    movement({ id: 'new', potId: 'p', amount: 2, kind: 'deposit', date: '2026-12-02', createdAt: '2026-12-02T01:00:00Z' }),
    movement({ id: 'same-day-late', potId: 'p', amount: 3, kind: 'deposit', date: '2026-12-02', createdAt: '2026-12-02T02:00:00Z' }),
    movement({ id: 'withdrawal', potId: 'p', amount: -4, kind: 'withdrawal', date: '2026-12-03', transactionId: 'tx-1' }),
  ];

  it('savingsLinkByTransaction maps only linked withdrawals', () => {
    const map = savingsLinkByTransaction(movements);
    expect([...map.keys()]).toEqual(['tx-1']);
    expect(map.get('tx-1')?.amount).toBe(-4);
  });

  it('sortSavingsMovements orders by date desc then createdAt desc', () => {
    expect(sortSavingsMovements(movements).map((m) => m.id)).toEqual([
      'withdrawal',
      'same-day-late',
      'new',
      'old',
    ]);
  });

  it('netWorthBreakdown adds savings to manual net worth, split permanent/monthly', () => {
    const pots = [
      pot({ id: 'perm', kind: 'permanent' }),
      pot({ id: 'monthly', kind: 'monthly' }),
    ];
    const mov = [
      movement({ id: 'a', potId: 'perm', amount: 5000 }),
      movement({ id: 'b', potId: 'monthly', amount: 2000 }),
      movement({ id: 'c', potId: 'perm', amount: -500 }),
    ];
    expect(netWorthBreakdown(100000, 30000, pots, mov)).toEqual({
      otherNetWorth: 70000,
      savings: 6500,
      permanent: 4500,
      monthly: 2000,
      netWorth: 76500,
    });
  });

  it('netWorthBreakdown works when manual net worth is unconfigured zeros', () => {
    const pots = [pot({ id: 'p' })];
    const mov = [movement({ id: 'a', potId: 'p', amount: 250 })];
    expect(netWorthBreakdown(0, 0, pots, mov)).toEqual({
      otherNetWorth: 0,
      savings: 250,
      permanent: 250,
      monthly: 0,
      netWorth: 250,
    });
  });

  it('netWorthBreakdown can be negative from liabilities', () => {
    const res = netWorthBreakdown(1000, 1500, [], []);
    expect(res.otherNetWorth).toBe(-500);
    expect(res.netWorth).toBe(-500);
  });
});

describe('worker/savings validators', () => {
  it('parsePotKind accepts only permanent | monthly', () => {
    expect(parsePotKind('permanent')).toBe('permanent');
    expect(parsePotKind('monthly')).toBe('monthly');
    for (const bad of ['Permanent', '', null, 1, 'goal']) {
      expect(() => parsePotKind(bad)).toThrowError(/permanent or monthly/);
    }
  });

  it('parsePotName trims, rejects blank and enforces 80 chars', () => {
    expect(parsePotName('  Hajj fund  ')).toBe('Hajj fund');
    for (const bad of ['', '   ', null, 42]) {
      expect(() => parsePotName(bad)).toThrowError(/Enter a name/);
    }
    expect(() => parsePotName('x'.repeat(81))).toThrowError(/80 characters/);
    expect(parsePotName('x'.repeat(80))).toHaveLength(80);
  });

  it('parsePositiveMoney rounds to cents and rejects zero/negative/non-numeric', () => {
    expect(parsePositiveMoney(100.126, 'amount')).toBe(100.13);
    expect(parsePositiveMoney(' 50.5 ', 'amount')).toBe(50.5);
    for (const bad of [0, -1, NaN, Infinity, '', 'abc', null, undefined]) {
      expect(() => parsePositiveMoney(bad, 'amount')).toThrowError(/greater than 0/);
    }
    expect(() => parsePositiveMoney(0.001, 'amount')).toThrowError(/at least 0.01/);
  });

  it('parseNonNegativeMoney allows zero but not negatives', () => {
    expect(parseNonNegativeMoney(0, 'openingBalance')).toBe(0);
    expect(parseNonNegativeMoney('12.345', 'openingBalance')).toBe(12.35);
    for (const bad of [-0.01, NaN, '', 'x', null]) {
      expect(() => parseNonNegativeMoney(bad, 'openingBalance')).toThrowError(/0 or more/);
    }
  });

  it('parseSignedDelta accepts ± and rejects values rounding to zero', () => {
    expect(parseSignedDelta(-25.5, 'delta')).toBe(-25.5);
    expect(parseSignedDelta('12.5', 'delta')).toBe(12.5);
    for (const bad of [0, '0', 0.001, -0.001, NaN, '', null]) {
      expect(() => parseSignedDelta(bad, 'delta')).toThrowError(/must be a number|must not be 0/);
    }
  });

  it('parseIsoDateField / parseOptionalIsoDate validate real calendar dates', () => {
    expect(parseIsoDateField('2026-12-25', 'date')).toBe('2026-12-25');
    expect(() => parseIsoDateField('2026-02-30', 'date')).toThrowError(/YYYY-MM-DD/);
    expect(parseOptionalIsoDate('', 'targetDate')).toBeNull();
    expect(parseOptionalIsoDate(null, 'targetDate')).toBeNull();
    expect(parseOptionalIsoDate('2027-01-01', 'targetDate')).toBe('2027-01-01');
    expect(() => parseOptionalIsoDate('nope', 'targetDate')).toThrowError(/YYYY-MM-DD/);
  });

  it('parseOptionalTarget treats blank as null and rejects non-positive numbers', () => {
    expect(parseOptionalTarget('', 'target')).toBeNull();
    expect(parseOptionalTarget(null, 'target')).toBeNull();
    expect(parseOptionalTarget(5000, 'target')).toBe(5000);
    expect(() => parseOptionalTarget(0, 'target')).toThrowError(/greater than 0/);
    expect(() => parseOptionalTarget(-5, 'target')).toThrowError(/greater than 0/);
  });

  it('parseOptionalNote trims, defaults blank, requires text and clips length', () => {
    expect(parseOptionalNote(undefined, 'note')).toBe('');
    expect(parseOptionalNote(null, 'note')).toBe('');
    expect(parseOptionalNote('  hello  ', 'note')).toBe('hello');
    expect(parseOptionalNote('x'.repeat(400), 'note').length).toBe(300);
    expect(() => parseOptionalNote(123, 'note')).toThrowError(/must be text/);
  });
});
