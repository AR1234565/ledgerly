// Pure savings math shared by the client UI and unit tests. Stored amounts are
// always in the base currency (PKR for this household); USD conversion happens
// only at display time via shared/format.ts.
import { toISODate } from './format';
import type { SavingsMovement, SavingsPot, Transaction } from './types';

/** Round a money number to 2 decimal places. */
export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function cents(n: number): number {
  return Math.round(n * 100);
}

/** A pot's current balance = the sum of every signed movement on it. */
export function potBalance(potId: string, movements: readonly SavingsMovement[]): number {
  let total = 0;
  for (const m of movements) {
    if (m.potId === potId) total += cents(m.amount);
  }
  return total / 100;
}

/** Active (non-archived) pots in creation order. */
export function activeSavingsPots(pots: readonly SavingsPot[]): SavingsPot[] {
  return pots.filter((p) => !p.archived);
}

/** Totals across every pot, split by pot kind. */
export function savingsTotals(
  pots: readonly SavingsPot[],
  movements: readonly SavingsMovement[],
): { total: number; permanent: number; monthly: number } {
  const byPot = new Map<string, number>();
  for (const m of movements) byPot.set(m.potId, (byPot.get(m.potId) ?? 0) + cents(m.amount));
  let total = 0;
  let permanent = 0;
  let monthly = 0;
  for (const pot of pots) {
    const balance = byPot.get(pot.id) ?? 0;
    total += balance;
    if (pot.kind === 'permanent') permanent += balance;
    else monthly += balance;
  }
  return { total: total / 100, permanent: permanent / 100, monthly: monthly / 100 };
}

/** Calendar month bounds containing `monthDate` (local time; YYYY-MM-DD). */
export function savingsMonthRange(monthDate: Date): { start: string; end: string } {
  const y = monthDate.getFullYear();
  const m = monthDate.getMonth();
  return {
    start: toISODate(new Date(y, m, 1)),
    end: toISODate(new Date(y, m + 1, 0)),
  };
}

/** Parse an <input type="month"> value ("YYYY-MM") to the first day, or null. */
export function monthFromKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return new Date(year, month - 1, 1);
}

/** "YYYY-MM" key for a local date. */
export function monthKeyOf(date: Date): string {
  return toISODate(date).slice(0, 7);
}

export interface SavingsPeriodSummary {
  /** Income transactions dated inside the range. */
  income: number;
  /** Expenses paid from regular accounts (not funded from a savings pot). */
  regularSpent: number;
  /** Expenses funded from a savings pot (shown in Spending, not cash spending). */
  savingsSpent: number;
  /** Income minus regular-account spending. */
  leftover: number;
  /** Deposits moved into savings inside the range (opening balances excluded). */
  movedToSavings: number;
  /** leftover − movedToSavings, clamped at 0 for the "still to save" prompt. */
  stillToSave: number;
  /** income − regularSpent − movedToSavings (may be negative). */
  leftToSave: number;
  /** Deposits plus withdrawals (withdrawals negative) inside the range. */
  netSaved: number;
}

function inRange(date: string, start: string | null, end: string | null): boolean {
  if (start !== null && date < start) return false;
  if (end !== null && date > end) return false;
  return true;
}

/** Month/period rollup used by the Savings page and Dashboard. */
export function periodSavingsSummary(
  start: string | null,
  end: string | null,
  transactions: readonly Transaction[],
  movements: readonly SavingsMovement[],
): SavingsPeriodSummary {
  const savingsLinked = new Set<string>();
  for (const m of movements) {
    if (m.transactionId) savingsLinked.add(m.transactionId);
  }

  let income = 0;
  let regularSpent = 0;
  let savingsSpent = 0;
  for (const t of transactions) {
    if (!inRange(t.date, start, end)) continue;
    const amount = cents(t.amount);
    if (t.type === 'income') income += amount;
    else if (savingsLinked.has(t.id)) savingsSpent += amount;
    else regularSpent += amount;
  }

  let moved = 0;
  let netSaved = 0;
  for (const m of movements) {
    if (!inRange(m.date, start, end)) continue;
    const amount = cents(m.amount);
    if (m.kind === 'deposit') {
      moved += amount;
      netSaved += amount;
    } else if (m.kind === 'withdrawal') {
      netSaved += amount;
    }
  }

  const leftoverCents = income - regularSpent;
  const leftCents = leftoverCents - moved;
  return {
    income: income / 100,
    regularSpent: regularSpent / 100,
    savingsSpent: savingsSpent / 100,
    leftover: leftoverCents / 100,
    movedToSavings: moved / 100,
    stillToSave: Math.max(0, leftCents) / 100,
    leftToSave: leftCents / 100,
    netSaved: netSaved / 100,
  };
}

/** Summary for a single calendar month. */
export function monthlySavingsSummary(
  monthDate: Date,
  transactions: readonly Transaction[],
  movements: readonly SavingsMovement[],
): SavingsPeriodSummary {
  const { start, end } = savingsMonthRange(monthDate);
  return periodSavingsSummary(start, end, transactions, movements);
}

/** Per-pot flows inside a calendar month: positive ins and negative outs. */
export function potMonthFlows(
  potId: string,
  monthDate: Date,
  movements: readonly SavingsMovement[],
): { in: number; out: number; net: number } {
  const { start, end } = savingsMonthRange(monthDate);
  let inflow = 0;
  let outflow = 0;
  for (const m of movements) {
    if (m.potId !== potId || m.date < start || m.date > end) continue;
    const amount = cents(m.amount);
    if (amount > 0) inflow += amount;
    else outflow += amount;
  }
  return { in: inflow / 100, out: outflow / 100, net: (inflow + outflow) / 100 };
}

/** Map of expense transaction id → its linked savings movement. */
export function savingsLinkByTransaction(
  movements: readonly SavingsMovement[],
): Map<string, SavingsMovement> {
  const map = new Map<string, SavingsMovement>();
  for (const m of movements) {
    if (m.transactionId) map.set(m.transactionId, m);
  }
  return map;
}

/** Newest first: date desc, then createdAt desc. */
export function sortSavingsMovements(movements: readonly SavingsMovement[]): SavingsMovement[] {
  return [...movements].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );
}

/** "Dual" net worth split: other (manual) net worth + savings pots = net worth. */
export function netWorthBreakdown(
  assetsTotal: number,
  liabilitiesTotal: number,
  pots: readonly SavingsPot[],
  movements: readonly SavingsMovement[],
): {
  otherNetWorth: number;
  savings: number;
  permanent: number;
  monthly: number;
  netWorth: number;
} {
  const totals = savingsTotals(pots, movements);
  const otherCents = cents(assetsTotal) - cents(liabilitiesTotal);
  const savingsCents = cents(totals.total);
  return {
    otherNetWorth: otherCents / 100,
    savings: totals.total,
    permanent: totals.permanent,
    monthly: totals.monthly,
    netWorth: (otherCents + savingsCents) / 100,
  };
}
