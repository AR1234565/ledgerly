import type { Period } from './types';

const pad = (n: number) => String(n).padStart(2, '0');

/** Local-timezone ISO date (YYYY-MM-DD). Never use toISOString for calendar dates. */
export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayISO(): string {
  return toISODate(new Date());
}

import { CURRENCY_CODES } from './currencies';

// All amounts are stored in the base currency (settings.currency, PKR for this
// household). The header's PKR / USD switch is a DISPLAY-ONLY conversion: when
// USD view is on and the base is PKR, fmtCurrency and fmtSigned convert the
// number at the cached USD/PKR rate and format with a dollar sign. Switching
// back shows the original PKR values; stored records never change.
//
// Module-level state keeps every existing fmtCurrency/fmtSigned call site
// working unchanged. Locale stays en-US so tests are environment-independent.
export const DEFAULT_USD_PKR_RATE = 276.54;

let baseCurrency = 'USD';
let displayCurrency = 'USD';
let usdViewEnabled = false;
let usdPkrRate: number | null = null;

function makeFormatter(code: string): Intl.NumberFormat {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: code,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

let currencyFormatter = makeFormatter(displayCurrency);

function rebuildFormatter(): void {
  displayCurrency =
    usdViewEnabled && baseCurrency === 'PKR' && usdPkrRate !== null && usdPkrRate > 0
      ? 'USD'
      : baseCurrency;
  currencyFormatter = makeFormatter(displayCurrency);
}

/** Sets the base (stored-data) currency. Never mutates stored amounts. */
export function setActiveCurrency(code: string): void {
  if (!CURRENCY_CODES.has(code) || code === baseCurrency) return;
  baseCurrency = code;
  rebuildFormatter();
}

/** Enables/disables the display-only USD view (effective only when base is PKR). */
export function setUsdView(enabled: boolean, rate: number | null = usdPkrRate): void {
  usdViewEnabled = enabled;
  if (rate !== null && Number.isFinite(rate) && rate > 0) usdPkrRate = rate;
  rebuildFormatter();
}

/** Updates the cached USD/PKR rate (PKR per 1 USD). */
export function setUsdRate(rate: number): void {
  if (!Number.isFinite(rate) || rate <= 0) return;
  usdPkrRate = rate;
  rebuildFormatter();
}

export function getBaseCurrency(): string {
  return baseCurrency;
}

/** True when the base is PKR and the user has switched the app into USD view. */
export function isUsdViewActive(): boolean {
  return usdViewEnabled && baseCurrency === 'PKR';
}

export function getUsdPkrRate(): number | null {
  return usdPkrRate;
}

/** The currency amounts are currently DISPLAYED in (base, or USD in USD view). */
export function getActiveCurrency(): string {
  return displayCurrency;
}

/** Converts a base-currency amount into the currently displayed currency. */
export function convertFromBase(amount: number): number {
  if (isUsdViewActive() && usdPkrRate !== null && usdPkrRate > 0) return amount / usdPkrRate;
  return amount;
}

export function fmtCurrency(n: number): string {
  return currencyFormatter.format(convertFromBase(n));
}

/** Formats in the base (stored-data) currency, ignoring the USD display switch. */
export function fmtBaseCurrency(n: number): string {
  return makeFormatter(baseCurrency).format(n);
}

/** "+$12.34" for income, "-$12.34" for expense (symbol follows the active currency). */
export function fmtSigned(amount: number, type: 'expense' | 'income'): string {
  return `${type === 'income' ? '+' : '-'}${currencyFormatter.format(Math.abs(convertFromBase(amount)))}`;
}

/** Compact chart-axis currency in the currently displayed currency, e.g. "$2K". */
export function fmtCompactCurrency(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: displayCurrency,
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(convertFromBase(n));
}

export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Inclusive date range for a period. `null` bounds mean unbounded —
 * 'all-time' is { start: null, end: null } (spec §6.1: no start-date cutoff).
 */
export function periodRange(
  period: Period,
  now: Date = new Date(),
): { start: string | null; end: string | null } {
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (period) {
    case 'all-time':
      return { start: null, end: null };
    case 'this-month':
      return { start: toISODate(new Date(y, m, 1)), end: null };
    case 'last-month':
      return { start: toISODate(new Date(y, m - 1, 1)), end: toISODate(new Date(y, m, 0)) };
    case 'last-3-months':
      return { start: toISODate(new Date(y, m - 3, now.getDate())), end: null };
    case 'last-6-months':
      return { start: toISODate(new Date(y, m - 6, now.getDate())), end: null };
    case 'this-year':
      return { start: toISODate(new Date(y, 0, 1)), end: null };
  }
}

export function inPeriod(dateISO: string, period: Period, now: Date = new Date()): boolean {
  const { start, end } = periodRange(period, now);
  if (start && dateISO < start) return false;
  if (end && dateISO > end) return false;
  return true;
}
