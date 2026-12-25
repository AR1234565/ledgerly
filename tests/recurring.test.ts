// Recurring bills-mode helpers (shared/recurring.ts) and the rename
// endpoint's pure pieces (worker/rename.ts). The paid-vs-pending matcher and
// the date math are the two things the Recurring page depends on for every
// status it shows — these pin both, plus every rename rule.
import { describe, expect, it } from 'vitest';
import {
  advanceRecurringItem,
  amountMatchesPaid,
  nextDateFromLastPaid,
  previousCadenceDate,
  recurringItemStatus,
} from '../shared/recurring';
import type { RecurringItem, Transaction } from '../shared/types';
import { rewriteRuleThenText, validateRename } from '../worker/rename';
import { ApiFail } from '../worker/util';

function item(overrides: Partial<RecurringItem> = {}): RecurringItem {
  return {
    id: 'r1',
    name: 'House Rent',
    category: 'Housing',
    amount: 40000,
    cadence: 'monthly',
    nextDate: '2027-01-05',
    account: 'Main Checking',
    active: true,
    ...overrides,
  };
}

function tx(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    date: '2026-12-05',
    merchant: 'House Rent',
    amount: 40000,
    type: 'expense',
    category: 'Housing',
    account: 'Main Checking',
    tags: [],
    receipt: false,
    source: 'manual',
    fingerprint: overrides.id,
    createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  };
}

describe('previousCadenceDate', () => {
  it('steps back by plain days for weekly/biweekly', () => {
    expect(previousCadenceDate('2026-12-25', 'weekly')).toBe('2026-12-18');
    expect(previousCadenceDate('2026-12-25', 'biweekly')).toBe('2026-12-11');
  });

  it('steps back calendar-aware for month-based cadences', () => {
    expect(previousCadenceDate('2027-03-31', 'monthly')).toBe('2027-02-28');
    expect(previousCadenceDate('2026-12-25', 'monthly')).toBe('2026-11-25');
    expect(previousCadenceDate('2027-01-05', 'quarterly')).toBe('2026-10-05');
    expect(previousCadenceDate('2027-06-30', 'annual')).toBe('2026-06-30');
  });
});

describe('amountMatchesPaid', () => {
  it('accepts small drift within ±10%', () => {
    expect(amountMatchesPaid(40000, 40000)).toBe(true);
    expect(amountMatchesPaid(41000, 40000)).toBe(true); // +2.5%
    expect(amountMatchesPaid(43999, 40000)).toBe(true); // just inside +10%
    expect(amountMatchesPaid(44100, 40000)).toBe(false); // a real increase
    expect(amountMatchesPaid(35500, 40000)).toBe(false);
  });
});

describe('recurringItemStatus', () => {
  it('marks paid when this period’s matching expense is in the ledger', () => {
    const status = recurringItemStatus(item({ nextDate: '2026-12-05' }), [tx({ id: 'a' })], '2026-12-25');
    expect(status).toEqual({ state: 'paid', date: '2026-12-05', amount: 40000 });
  });

  it('stays expected before the due date with no matching payment', () => {
    const status = recurringItemStatus(item(), [], '2026-12-25');
    expect(status).toEqual({ state: 'expected' });
  });

  it('goes overdue past the due date unpaid', () => {
    const status = recurringItemStatus(item(), [], '2027-01-10');
    expect(status).toEqual({ state: 'overdue' });
  });

  it('a payment from the PREVIOUS period never counts as this period’s', () => {
    // nextDate Jan 5 → window starts Dec 5; the Nov 5 rent is outside it.
    const old = tx({ id: 'old', date: '2026-11-05' });
    const status = recurringItemStatus(item(), [old], '2026-12-25');
    expect(status.state).toBe('expected'); // not due yet either
    const status2 = recurringItemStatus(item(), [old], '2027-01-10');
    expect(status2.state).toBe('overdue');
  });

  it('recognizes the payment even when the user paid early, before nextDate', () => {
    // Rent due Jan 5; the user added the payment early on Dec 28.
    const early = tx({ id: 'early', date: '2026-12-28' });
    const status = recurringItemStatus(item(), [early], '2026-12-28');
    expect(status).toEqual({ state: 'paid', date: '2026-12-28', amount: 40000 });
  });

  it('ignores income, other merchants and wild amount mismatches', () => {
    const rows = [
      tx({ id: 'inc', type: 'income' }),
      tx({ id: 'other', merchant: 'Other Shop' }),
      tx({ id: 'big', amount: 90000 }), // not within tolerance → not this bill
    ];
    const status = recurringItemStatus(item({ nextDate: '2026-12-05' }), rows, '2026-12-25');
    expect(status.state).toBe('overdue');
  });

  it('inactive items never show paid or overdue', () => {
    expect(recurringItemStatus(item({ active: false, nextDate: '2026-01-01' }), [], '2026-12-25')).toEqual({
      state: 'expected',
    });
  });

  it('a manually added payment with the checkbox marks the item paid immediately', () => {
    const paid = tx({ id: 'paid', date: '2026-12-05' });
    const status = recurringItemStatus(item({ nextDate: '2027-01-05' }), [paid], '2026-12-05');
    expect(status.state).toBe('paid');
  });
});

describe('date advancement', () => {
  it('advanceRecurringItem rolls one period, clamping month ends', () => {
    expect(advanceRecurringItem(item({ nextDate: '2027-01-31' })).nextDate).toBe('2027-02-28');
    expect(advanceRecurringItem(item()).nextDate).toBe('2027-02-05');
  });

  it('nextDateFromLastPaid never lands in the past', () => {
    // Paid Sep 5 2026, observed Dec 25 2026 → the next due date is Jan 5 2027.
    expect(nextDateFromLastPaid('2026-09-05', 'monthly', '2026-12-25')).toBe('2027-01-05');
    // Paid today → next period.
    expect(nextDateFromLastPaid('2026-12-25', 'monthly', '2026-12-25')).toBe('2027-01-25');
    // Annual payment from last year.
    expect(nextDateFromLastPaid('2025-12-25', 'annual', '2026-12-25')).toBe('2026-12-25');
  });
});

describe('rename validation + rule rewrite', () => {
  it('validates the payload shape', () => {
    expect(validateRename({ type: 'category', from: 'Grocerry', to: 'Groceries' })).toEqual({
      type: 'category',
      from: 'Grocerry',
      to: 'Groceries',
    });
    for (const bad of [
      {},
      { type: 'tag', from: 'a', to: 'b' },
      { type: 'category', from: ' ', to: 'b' },
      { type: 'category', from: 'a', to: '' },
      { type: 'category', from: 'a', to: 'a' },
      null,
    ]) {
      expect(() => validateRename(bad)).toThrowError(ApiFail);
    }
  });

  it('rewrites a rule’s category while preserving tags (real parser round-trip)', () => {
    expect(rewriteRuleThenText('set category to Grocerry', 'Grocerry', 'Groceries')).toBe(
      'set category to Groceries',
    );
    expect(rewriteRuleThenText('set category to Grocerry, add tag Food', 'Grocerry', 'Groceries')).toBe(
      'set category to Groceries, add tag Food',
    );
    expect(rewriteRuleThenText('set category to Dining', 'Grocerry', 'Groceries')).toBeNull();
    expect(rewriteRuleThenText('add tag Food', 'Grocerry', 'Groceries')).toBeNull();
  });
});
