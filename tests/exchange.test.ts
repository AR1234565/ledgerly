import { describe, expect, it } from 'vitest';
import { fetchUsdPkrRate, parseUsdPkrRate, EXCHANGE_RATE_URL } from '../worker/exchange';
import { ApiFail } from '../worker/util';

const okBody = {
  result: 'success',
  base_code: 'USD',
  time_last_update_unix: 1798200000,
  rates: { PKR: 276.54, USD: 1, EUR: 0.92 },
};

describe('parseUsdPkrRate', () => {
  it('reads a valid provider body and its update timestamp', () => {
    const parsed = parseUsdPkrRate(okBody);
    expect(parsed).not.toBeNull();
    expect(parsed!.rate).toBe(276.54);
    expect(parsed!.updatedAt).toBe(new Date(1798200000 * 1000).toISOString());
  });

  it('accepts a numeric string rate', () => {
    expect(parseUsdPkrRate({ ...okBody, rates: { PKR: '276.5' } })?.rate).toBe(276.5);
  });

  it('falls back to the UTC text timestamp when unix is missing', () => {
    const parsed = parseUsdPkrRate({
      ...okBody,
      time_last_update_unix: undefined,
      time_last_update_utc: 'Sun, 25 Dec 2026 00:00:01 +0000',
    });
    expect(parsed?.updatedAt).toBe('2026-12-25T00:00:01.000Z');
  });

  it.each([
    ['null', null],
    ['missing result', { rates: { PKR: 276.5 } }],
    ['error result', { result: 'error', rates: { PKR: 276.5 } }],
    ['missing PKR', { result: 'success', rates: { EUR: 0.9 } }],
    ['zero rate', { result: 'success', rates: { PKR: 0 } }],
    ['negative rate', { result: 'success', rates: { PKR: -1 } }],
    ['non-numeric rate', { result: 'success', rates: { PKR: 'abc' } }],
  ])('rejects %s', (_label, body) => {
    expect(parseUsdPkrRate(body)).toBeNull();
  });
});

describe('fetchUsdPkrRate', () => {
  it('returns a validated payload from the public feed', async () => {
    const fetcher = (async (url: RequestInfo | URL) => {
      expect(String(url)).toBe(EXCHANGE_RATE_URL);
      return new Response(JSON.stringify(okBody), { status: 200 });
    }) as typeof fetch;
    const payload = await fetchUsdPkrRate(fetcher);
    expect(payload.base).toBe('USD');
    expect(payload.quote).toBe('PKR');
    expect(payload.rate).toBe(276.54);
    expect(payload.source).toBe('open.er-api.com');
    expect(typeof payload.fetchedAt).toBe('string');
  });

  it('throws ApiFail(502) when the upstream request fails', async () => {
    const fetcher = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    await expect(fetchUsdPkrRate(fetcher)).rejects.toMatchObject({ status: 502 });
  });

  it('throws ApiFail(502) on a non-OK response', async () => {
    const fetcher = (async () => new Response('nope', { status: 500 })) as typeof fetch;
    await expect(fetchUsdPkrRate(fetcher)).rejects.toMatchObject({ status: 502 });
  });

  it('throws ApiFail(502) on invalid JSON', async () => {
    const fetcher = (async () => new Response('not json', { status: 200 })) as typeof fetch;
    await expect(fetchUsdPkrRate(fetcher)).rejects.toBeInstanceOf(ApiFail);
  });

  it('throws ApiFail(502) when the body has no usable rate', async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ result: 'success', rates: {} }), { status: 200 })) as typeof fetch;
    await expect(fetchUsdPkrRate(fetcher)).rejects.toMatchObject({ status: 502 });
  });
});
