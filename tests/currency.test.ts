// Display currency formatting (shared/format.ts). setActiveCurrency only
// changes formatting — never stored values — so these tests exercise the
// module-level formatter swap directly (spec: sprint-2 currency setting).
import { afterEach, describe, expect, it } from 'vitest';
import {
  convertFromBase,
  DEFAULT_USD_PKR_RATE,
  fmtBaseCurrency,
  fmtCompactCurrency,
  fmtCurrency,
  fmtSigned,
  getActiveCurrency,
  getUsdPkrRate,
  isUsdViewActive,
  setActiveCurrency,
  setUsdRate,
  setUsdView,
} from '../shared/format';

// activeCurrency and USD display state are module-level singletons — reset
// them after every test so one test's choice can never leak into the next.
afterEach(() => {
  setActiveCurrency('USD');
  setUsdView(false);
  setUsdRate(DEFAULT_USD_PKR_RATE);
});

describe('setActiveCurrency / fmtCurrency / fmtSigned', () => {
  it('changes the symbol used by fmtCurrency', () => {
    expect(fmtCurrency(12.34)).toBe('$12.34');
    setActiveCurrency('EUR');
    expect(getActiveCurrency()).toBe('EUR');
    expect(fmtCurrency(12.34)).toBe('€12.34');
  });

  it('changes the symbol used by fmtSigned while keeping the sign', () => {
    setActiveCurrency('EUR');
    expect(fmtSigned(12.34, 'income')).toBe('+€12.34');
    expect(fmtSigned(12.34, 'expense')).toBe('-€12.34');
  });

  it('ignores an unknown currency code', () => {
    setActiveCurrency('EUR');
    setActiveCurrency('NOPE');
    expect(getActiveCurrency()).toBe('EUR');
  });

  it('switches back to a previously active currency', () => {
    setActiveCurrency('GBP');
    expect(fmtCurrency(5)).toBe('£5.00');
    setActiveCurrency('USD');
    expect(getActiveCurrency()).toBe('USD');
    expect(fmtCurrency(5)).toBe('$5.00');
  });
});

describe('PKR base with display-only USD view', () => {
  it('formats the base currency as PKR and remembers the rate', () => {
    setActiveCurrency('PKR');
    setUsdRate(276.54);
    expect(getActiveCurrency()).toBe('PKR');
    expect(getUsdPkrRate()).toBe(276.54);
    expect(fmtBaseCurrency(27654).replace(/\u00a0/g, ' ')).toBe('PKR 27,654.00');
  });

  it('converts every display amount at the cached rate while USD view is on', () => {
    setActiveCurrency('PKR');
    setUsdRate(276.54);
    setUsdView(true);
    expect(isUsdViewActive()).toBe(true);
    expect(getActiveCurrency()).toBe('USD');
    expect(convertFromBase(27654)).toBeCloseTo(100, 6);
    expect(fmtCurrency(27654)).toBe('$100.00');
    expect(fmtSigned(27654, 'income')).toBe('+$100.00');
    expect(fmtSigned(27654, 'expense')).toBe('-$100.00');
    expect(fmtCompactCurrency(276540)).toBe('$1K');
    // Input/validation amounts can stay in base currency regardless of view.
    expect(fmtBaseCurrency(27654).replace(/\u00a0/g, ' ')).toBe('PKR 27,654.00');
  });

  it('switching back to PKR restores the original amounts unchanged', () => {
    setActiveCurrency('PKR');
    setUsdRate(276.54);
    setUsdView(true);
    expect(fmtCurrency(27654)).toBe('$100.00');
    setUsdView(false);
    expect(getActiveCurrency()).toBe('PKR');
    expect(fmtCurrency(27654).replace(/\u00a0/g, ' ')).toBe('PKR 27,654.00');
  });

  it('updating the rate re-converts the current USD view immediately', () => {
    setActiveCurrency('PKR');
    setUsdRate(276.54);
    setUsdView(true);
    expect(fmtCurrency(27654)).toBe('$100.00');
    setUsdRate(250);
    expect(fmtCurrency(25000)).toBe('$100.00');
  });

  it('USD view is inert when the base currency is not PKR', () => {
    setActiveCurrency('EUR');
    setUsdRate(276.54);
    setUsdView(true);
    expect(isUsdViewActive()).toBe(false);
    expect(getActiveCurrency()).toBe('EUR');
    expect(fmtCurrency(12.34)).toBe('€12.34');
  });
});
