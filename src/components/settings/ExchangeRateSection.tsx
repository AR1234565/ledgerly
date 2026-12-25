// Settings card for the display-only PKR / USD switch: shows the live/cached
// rate, lets the user refresh it, and supports an optional manual USD/PKR
// override. Nothing here changes stored amounts — every ledger value stays in
// the base currency (PKR).
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DEFAULT_USD_PKR_RATE } from '../../../shared/format';
import { effectiveUsdRate, useStore } from '../../store';
import { Button, Card, Field, InlineError, Input } from '../ui';

export function ExchangeRateSection() {
  const baseCurrency = useStore((s) => s.settings.currency);
  const usdView = useStore((s) => s.usdView);
  const manualUsdRate = useStore((s) => s.manualUsdRate);
  const cachedUsdRate = useStore((s) => s.cachedUsdRate);
  const rateUpdatedAt = useStore((s) => s.usdRateUpdatedAt);
  const refreshing = useStore((s) => s.usdRateRefreshing);
  const refreshUsdRate = useStore((s) => s.refreshUsdRate);
  const setManualUsdRate = useStore((s) => s.setManualUsdRate);
  const toast = useStore((s) => s.toast);

  const [draft, setDraft] = useState(manualUsdRate !== null ? String(manualUsdRate) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(manualUsdRate !== null ? String(manualUsdRate) : '');
  }, [manualUsdRate]);

  if (baseCurrency !== 'PKR') return null;

  const rate = effectiveUsdRate(manualUsdRate, cachedUsdRate);
  const source = manualUsdRate !== null ? 'manual' : cachedUsdRate !== null ? 'live' : 'fallback';
  const updatedLabel = rateUpdatedAt ? new Date(rateUpdatedAt).toLocaleString() : null;

  async function handleSaveOverride() {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError('Enter a USD/PKR rate greater than 0.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setManualUsdRate(Math.round(parsed * 10000) / 10000);
      toast('success', 'Manual USD/PKR rate saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the manual rate.');
    } finally {
      setBusy(false);
    }
  }

  async function handleClearOverride() {
    setBusy(true);
    setError(null);
    try {
      await setManualUsdRate(null);
      toast('success', 'Manual rate cleared — using the live rate.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not clear the manual rate.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRefresh() {
    setError(null);
    const ok = await refreshUsdRate(true);
    if (ok) toast('success', 'Live USD/PKR rate refreshed.');
    else toast('error', 'Could not refresh the live rate — the saved/cached rate is still in use.');
  }

  return (
    <Card title="USD display & exchange rate">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <RefreshCw className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted">
            Everything is stored in PKR. The PKR / USD switch in the header is display-only: it
            divides amounts by the USD/PKR rate when formatting, and switching back to PKR shows the
            original values. The live rate comes from open.er-api.com and is cached in this browser
            for up to 6 hours.
          </p>
          <div className="mt-3 rounded-xl border border-border bg-canvas px-4 py-3 text-sm">
            <p className="font-semibold">
              1 USD = PKR {rate.toFixed(2)}
              <span className="ml-2 rounded-full bg-surface px-2 py-0.5 text-xs font-medium text-muted">
                {source === 'manual' ? 'Manual override' : source === 'live' ? 'Live / cached' : 'Built-in fallback'}
              </span>
            </p>
            <p className="mt-1 text-xs text-muted">
              Displaying in {usdView ? 'USD' : 'PKR'}.
              {source === 'fallback'
                ? ` Using the built-in fallback PKR ${DEFAULT_USD_PKR_RATE.toFixed(2)} until a live rate is fetched.`
                : updatedLabel
                  ? ` Last fetched ${updatedLabel}.`
                  : ''}
            </p>
          </div>

          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="w-48">
              <Field label="Manual rate (PKR per 1 USD)">
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  placeholder={String(DEFAULT_USD_PKR_RATE)}
                  value={draft}
                  disabled={busy}
                  onChange={(e) => setDraft(e.target.value)}
                />
              </Field>
            </div>
            <Button size="sm" onClick={() => void handleSaveOverride()} loading={busy} disabled={!draft.trim()}>
              Save override
            </Button>
            {manualUsdRate !== null && (
              <Button size="sm" variant="ghost" onClick={() => void handleClearOverride()} disabled={busy}>
                Use live rate
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void handleRefresh()} loading={refreshing} disabled={busy}>
              Refresh live rate
            </Button>
          </div>
          <InlineError message={error} />
        </div>
      </div>
    </Card>
  );
}
