// Display-only USD/PKR exchange rate. The browser never calls the third-party
// rate feed directly: this worker proxies one public, keyless endpoint and
// returns only the PKR rate (no account or ledger data is sent anywhere).
import { ApiFail } from './util';

export const EXCHANGE_RATE_URL = 'https://open.er-api.com/v6/latest/USD';

export interface ExchangeRatePayload {
  base: 'USD';
  quote: 'PKR';
  /** PKR per 1 USD. */
  rate: number;
  /** When the rate provider last updated its rates, ISO timestamp when known. */
  updatedAt: string | null;
  fetchedAt: string;
  source: 'open.er-api.com';
}

interface ProviderShape {
  result?: unknown;
  rates?: Record<string, unknown>;
  time_last_update_unix?: unknown;
  time_last_update_utc?: unknown;
}

/** Parse and validate the provider body. Pure — exported for tests. */
export function parseUsdPkrRate(data: unknown): { rate: number; updatedAt: string | null } | null {
  if (typeof data !== 'object' || data === null) return null;
  const body = data as ProviderShape;
  if (body.result !== 'success') return null;
  const raw = body.rates?.PKR;
  const rate = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(rate) || rate <= 0) return null;

  let updatedAt: string | null = null;
  if (typeof body.time_last_update_unix === 'number' && Number.isFinite(body.time_last_update_unix)) {
    const d = new Date(body.time_last_update_unix * 1000);
    if (!Number.isNaN(d.getTime())) updatedAt = d.toISOString();
  }
  if (updatedAt === null && typeof body.time_last_update_utc === 'string') {
    const d = new Date(body.time_last_update_utc);
    if (!Number.isNaN(d.getTime())) updatedAt = d.toISOString();
  }
  return { rate, updatedAt };
}

/** Fetch the live USD→PKR rate. Throws ApiFail(502) on any upstream problem. */
export async function fetchUsdPkrRate(fetcher: typeof fetch = fetch): Promise<ExchangeRatePayload> {
  let res: Response;
  try {
    res = await fetcher(EXCHANGE_RATE_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new ApiFail(502, 'Could not reach the exchange-rate service. Try again or set a manual rate.');
  }
  if (!res.ok) {
    throw new ApiFail(502, 'The exchange-rate service returned an error. Try again or set a manual rate.');
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new ApiFail(502, 'The exchange-rate service returned an invalid response.');
  }
  const parsed = parseUsdPkrRate(data);
  if (!parsed) {
    throw new ApiFail(502, 'The exchange-rate service did not return a usable USD/PKR rate.');
  }
  return {
    base: 'USD',
    quote: 'PKR',
    rate: parsed.rate,
    updatedAt: parsed.updatedAt,
    fetchedAt: new Date().toISOString(),
    source: 'open.er-api.com',
  };
}
