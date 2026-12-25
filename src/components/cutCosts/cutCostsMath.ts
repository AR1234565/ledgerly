// Deterministic "ways to cut" list for the household: over-budget categories,
// categories rising above their recent 3-month average, and repeated charges
// (confirmed recurring items/subscriptions + detected patterns). Pure and
// dependency-free from React so it is cheap to unit test.
import {
  detectPatterns,
  monthlyEquivalent,
  normalizeMerchant,
  patternKey,
} from '../../../shared/detection';
import type { Cadence, DetectedPattern, Settings, Transaction } from '../../../shared/types';
import { computeBudgetSpent } from '../manage/budgetMath';
import { CADENCE_LABELS } from '../manage/commitmentTotals';

export type CutKind = 'over-budget' | 'rising' | 'recurring';
export type CutStatus = 'keep' | 'silence';

export interface CutSuggestion {
  /** Stable base id (also used to derive the keep/silence dismissal keys). */
  id: string;
  kind: CutKind;
  title: string;
  subtitle: string;
  /** The current value being compared (spent this month / average charge). */
  current: number;
  /** The benchmark (budget limit / 3-month average), or null when not applicable. */
  compare: number | null;
  /** Estimated monthly saving if this is acted on. */
  monthlySaving: number;
  cadence?: Cadence;
}

export const CUT_KIND_LABELS: Record<CutKind, string> = {
  'over-budget': 'Over budget',
  rising: 'Rising category',
  recurring: 'Repeated charge',
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** YYYY-MM for the calendar month containing `d` (browser/local timezone). */
export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function normCategory(c: string): string {
  return c.trim().toLowerCase();
}

function suggestionFromPattern(p: DetectedPattern, source: 'detected' | 'confirmed'): CutSuggestion {
  return {
    id: `recurring:${p.key}`,
    kind: 'recurring',
    title: p.merchant,
    subtitle: `${p.category} · ${CADENCE_LABELS[p.cadence]} · ${
      source === 'confirmed' ? 'confirmed' : `${p.occurrences} charge${p.occurrences === 1 ? '' : 's'}`
    }`,
    current: p.averageAmount,
    compare: null,
    monthlySaving: round2(p.monthlyEquivalent),
    cadence: p.cadence,
  };
}

/** Builds the active cut list, sorted by estimated monthly saving (desc). */
export function buildCutSuggestions(
  transactions: Transaction[],
  settings: Settings,
  now: Date = new Date(),
): CutSuggestion[] {
  const out: CutSuggestion[] = [];
  const curMonth = monthKey(now);
  const budgetedOver = new Set<string>();

  // 1. Over-budget categories for the current calendar month.
  for (const b of settings.budgets) {
    if (!b.active) continue;
    const spent = computeBudgetSpent(transactions, b.category, now);
    const limit = b.limit;
    const overBy = round2(spent - Math.max(0, limit));
    if (limit > 0 ? spent > limit : spent > 0) {
      const cat = normCategory(b.category);
      budgetedOver.add(cat);
      out.push({
        id: `budget:${cat}:${curMonth}`,
        kind: 'over-budget',
        title: b.category,
        subtitle: limit > 0 ? 'Spent this month vs monthly budget' : 'Spent with no positive budget limit',
        current: spent,
        compare: limit,
        monthlySaving: overBy,
      });
    }
  }

  // 2. Rising categories: current month vs average of the previous 3 full months.
  // Only categories with spending in at least 2 of those 3 months qualify, so a
  // one-off purchase last month does not manufacture a false "rising" signal.
  const prevMonths: string[] = [];
  for (let offset = 1; offset <= 3; offset++) {
    prevMonths.push(monthKey(new Date(now.getFullYear(), now.getMonth() - offset, 1)));
  }
  const labels = new Map<string, string>();
  const prevTotals = new Map<string, number[]>();
  const currentTotals = new Map<string, number>();

  for (const t of transactions) {
    if (t.type !== 'expense') continue;
    const cat = normCategory(t.category);
    if (!cat) continue;
    const mk = t.date.slice(0, 7);
    if (mk === curMonth) {
      currentTotals.set(cat, (currentTotals.get(cat) ?? 0) + t.amount);
      if (!labels.has(cat)) labels.set(cat, t.category.trim());
      continue;
    }
    const idx = prevMonths.indexOf(mk);
    if (idx === -1) continue;
    const arr = prevTotals.get(cat) ?? [0, 0, 0];
    arr[idx] += t.amount;
    prevTotals.set(cat, arr);
    if (!labels.has(cat)) labels.set(cat, t.category.trim());
  }

  for (const [cat, current] of currentTotals) {
    if (budgetedOver.has(cat)) continue; // already listed as over budget — avoid double counting
    const arr = prevTotals.get(cat);
    if (!arr) continue;
    const activeMonths = arr.filter((v) => v > 0).length;
    if (activeMonths < 2) continue;
    // Average across the months that actually had spending (>= 2), so a
    // category that simply started two months ago is not flagged as "rising"
    // just because the oldest month in the window is empty.
    const avg = arr.reduce((a, b) => a + b, 0) / activeMonths;
    if (avg <= 0) continue;
    const excess = round2(current - avg);
    if (current <= avg * 1.2 || excess <= 0) continue;
    out.push({
      id: `rising:${cat}:${curMonth}`,
      kind: 'rising',
      title: labels.get(cat) ?? cat,
      subtitle: 'This month vs previous 3-month average',
      current: round2(current),
      compare: round2(avg),
      monthlySaving: excess,
    });
  }

  // 3. Repeated charges: confirmed active recurring/subscriptions + detected
  // patterns the user hasn't already ignored on the Recurring/Subscriptions page.
  const confirmedKeys = new Set<string>();
  const confirmed: { item: (typeof settings.recurring)[number] }[] = [];
  for (const item of [...settings.recurring, ...settings.subscriptions]) {
    if (!item.active) continue;
    const key = patternKey(normalizeMerchant(item.name), item.cadence);
    if (confirmedKeys.has(key)) continue;
    confirmedKeys.add(key);
    confirmed.push({ item });
  }
  for (const { item } of confirmed) {
    out.push(
      suggestionFromPattern(
        {
          key: patternKey(normalizeMerchant(item.name), item.cadence),
          merchant: item.name,
          normalized: normalizeMerchant(item.name),
          kind: 'recurring',
          cadence: item.cadence,
          occurrences: 0,
          confidence: 'high',
          averageAmount: round2(item.amount),
          monthlyEquivalent: round2(monthlyEquivalent(item.amount, item.cadence)),
          nextDate: item.nextDate,
          lastDate: '',
          category: item.category,
        },
        'confirmed',
      ),
    );
  }
  for (const p of detectPatterns(transactions, now)) {
    if (settings.dismissedPatterns.includes(p.key)) continue;
    if (confirmedKeys.has(p.key)) continue;
    out.push(suggestionFromPattern(p, 'detected'));
  }

  return out.sort(
    (a, b) => b.monthlySaving - a.monthlySaving || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
}

export function cutKey(status: CutStatus, id: string): string {
  return `cut:${status}:${id}`;
}

export function hiddenCutStatus(dismissed: string[], s: CutSuggestion): CutStatus | null {
  if (dismissed.includes(cutKey('keep', s.id))) return 'keep';
  if (dismissed.includes(cutKey('silence', s.id))) return 'silence';
  return null;
}
