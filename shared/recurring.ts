// Recurring "bills mode" helpers — pure, shared by the UI and unit tests.
//
// A confirmed recurring item (rent, school fee, maid salary…) is a fixed-amount
// commitment the user created explicitly (the Add-entry checkbox or the
// Mark-as-recurring button on a transaction). These functions answer the two
// questions the Recurring page's paid-vs-pending tracker asks:
//   1. Is THIS period's payment already in the ledger? (matching is merchant
//      + amount-tolerance + date-window — deterministic, no guessing)
//   2. What is the next due date after a payment lands? (same calendar math
//      the detection engine uses, via nextCadenceDate)
import { nextCadenceDate, normalizeMerchant } from './detection';
import type { Cadence, RecurringItem, Transaction } from './types';

/** How far a real payment may drift from the saved amount and still count as
 * "this bill was paid" — fixed obligations shouldn't drift, but a rounding or
 * small fee difference must not make a paid bill look outstanding. A real
 * increase (school fee raise) stays outside the tolerance on purpose: it
 * should surface as due, so the user adjusts the amount via Mark as paid. */
export const PAID_AMOUNT_TOLERANCE = 0.1; // ±10%

export type RecurringItemStatus =
  | { state: 'paid'; date: string; amount: number }
  | { state: 'expected' }
  | { state: 'overdue' };

function dayOf(isoDate: string): number {
  return Number(isoDate.slice(8, 10));
}

/**
 * The date one cadence period BEFORE `dateIso`, mirroring the engine's
 * forward stepping (weekly/biweekly are plain day steps; monthly/quarterly/
 * annual subtract months with end-of-month clamping from the date's own day).
 * UTC-only math — dates are bare calendar days, same convention as
 * shared/detection.ts.
 */
export function previousCadenceDate(dateIso: string, cadence: Cadence): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (cadence === 'weekly' || cadence === 'biweekly') {
    const days = cadence === 'weekly' ? 7 : 14;
    const t = new Date(Date.UTC(y, m - 1, d) - days * 86_400_000);
    return t.toISOString().slice(0, 10);
  }
  const months = cadence === 'monthly' ? 1 : cadence === 'quarterly' ? 3 : 12;
  let targetYear = y;
  let targetMonth = m - 1 - months; // 0-based target month index
  while (targetMonth < 0) {
    targetMonth += 12;
    targetYear -= 1;
  }
  const daysInTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, daysInTarget);
  return new Date(Date.UTC(targetYear, targetMonth, clampedDay)).toISOString().slice(0, 10);
}

/** True when a real transaction's amount counts as paying this item. */
export function amountMatchesPaid(txAmount: number, expected: number): boolean {
  if (expected <= 0) return false;
  return Math.abs(txAmount - expected) <= Math.max(0.01, expected * PAID_AMOUNT_TOLERANCE);
}

/**
 * Paid-vs-pending status for one recurring item against the full ledger.
 *
 * The "current period" window starts one cadence period before the item's
 * nextDate and ends today: any matching expense inside it means this bill is
 * paid (whether the user added it via Mark as paid or a plain Add entry —
 * the tracker recognizes both). Unpaid past nextDate = overdue.
 */
export function recurringItemStatus(
  item: RecurringItem,
  transactions: readonly Transaction[],
  todayIso: string,
): RecurringItemStatus {
  if (!item.active) return { state: 'expected' };
  const normalized = normalizeMerchant(item.name);
  const windowStart = previousCadenceDate(item.nextDate, item.cadence);

  let paid: { date: string; amount: number } | null = null;
  for (const tx of transactions) {
    if (tx.type !== 'expense') continue;
    if (tx.date < windowStart || tx.date > todayIso) continue;
    if (normalizeMerchant(tx.merchant) !== normalized) continue;
    if (!amountMatchesPaid(tx.amount, item.amount)) continue;
    if (!paid || tx.date > paid.date) paid = { date: tx.date, amount: tx.amount };
  }
  if (paid) return { state: 'paid', date: paid.date, amount: paid.amount };
  return todayIso > item.nextDate ? { state: 'overdue' } : { state: 'expected' };
}

/** Roll an item's nextDate forward one period (calendar-aware, same math as
 * the detection engine — the day-of-month anchor is the current nextDate). */
export function advanceRecurringItem(item: RecurringItem): RecurringItem {
  return { ...item, nextDate: nextCadenceDate(item.nextDate, item.cadence, dayOf(item.nextDate)) };
}

/**
 * The next due date for a payment that last landed on `lastPaidDate`,
 * observed from `todayIso`: advance by the cadence until it is not before
 * today. Marking an old transaction as recurring must not produce a next
 * date that is already in the past.
 */
export function nextDateFromLastPaid(
  lastPaidDate: string,
  cadence: Cadence,
  todayIso: string,
): string {
  let next = nextCadenceDate(lastPaidDate, cadence, dayOf(lastPaidDate));
  let guard = 0;
  while (next < todayIso && guard < 1000) {
    next = nextCadenceDate(next, cadence, dayOf(next));
    guard++;
  }
  return next;
}
