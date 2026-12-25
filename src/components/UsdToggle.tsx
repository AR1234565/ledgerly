// Header PKR / USD display switch. Everything is stored in PKR; USD is a
// display-only conversion at the cached/live (or manual) USD/PKR rate, so
// pressing PKR again restores every original amount.
import { effectiveUsdRate, useStore } from '../store';

export function UsdToggle() {
  const baseCurrency = useStore((s) => s.settings.currency);
  const usdView = useStore((s) => s.usdView);
  const manualUsdRate = useStore((s) => s.manualUsdRate);
  const cachedUsdRate = useStore((s) => s.cachedUsdRate);
  const setUsdView = useStore((s) => s.setUsdView);
  const refreshing = useStore((s) => s.usdRateRefreshing);

  // The switch is meaningful only for a PKR base; other bases keep plain formatting.
  if (baseCurrency !== 'PKR') return null;

  const rate = effectiveUsdRate(manualUsdRate, cachedUsdRate);
  const title = usdView
    ? `Showing USD for display only. 1 USD = PKR ${rate.toFixed(2)}. Click PKR to switch back.`
    : `Amounts are stored in PKR. Click USD to view everything in dollars (1 USD = PKR ${rate.toFixed(2)}).`;

  const buttonClass = (active: boolean) =>
    `inline-flex h-8 min-w-[42px] items-center justify-center rounded-lg px-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
      active ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'
    }`;

  return (
    <div
      role="group"
      aria-label="Display currency"
      title={title}
      className="flex h-10 shrink-0 items-center rounded-xl border border-border bg-canvas p-1"
    >
      <button
        type="button"
        aria-pressed={!usdView}
        onClick={() => setUsdView(false)}
        className={buttonClass(!usdView)}
      >
        PKR
      </button>
      <button
        type="button"
        aria-pressed={usdView}
        onClick={() => setUsdView(true)}
        className={buttonClass(usdView)}
        aria-busy={usdView && refreshing}
      >
        USD
      </button>
    </div>
  );
}
