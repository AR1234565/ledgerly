// "Ways to cut" page: a deterministic, explainable list of possible monthly
// savings — over-budget categories, categories rising above their recent
// 3-month average, and repeated charges. Each item can be kept (the household
// accepts the cost) or silenced; both are reversible from the hidden list.
import { AlertTriangle, Check, EyeOff, Repeat, RotateCcw, Scissors, TrendingUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fmtCurrency } from '../../shared/format';
import {
  buildCutSuggestions,
  CUT_KIND_LABELS,
  cutKey,
  hiddenCutStatus,
  type CutKind,
  type CutStatus,
  type CutSuggestion,
} from '../components/cutCosts/cutCostsMath';
import { Stat } from '../components/manage/Stat';
import { Button, Card, EmptyState } from '../components/ui';
import { useStore } from '../store';

const KIND_ICON: Record<CutKind, typeof Scissors> = {
  'over-budget': AlertTriangle,
  rising: TrendingUp,
  recurring: Repeat,
};

const KIND_ORDER: CutKind[] = ['over-budget', 'rising', 'recurring'];

const KIND_SECTION_TITLE: Record<CutKind, string> = {
  'over-budget': 'Over-budget categories',
  rising: 'Rising categories',
  recurring: 'Repeated charges',
};

function cutDetail(s: CutSuggestion): string {
  if (s.kind === 'over-budget') {
    return s.compare !== null && s.compare > 0
      ? `${fmtCurrency(s.current)} spent vs ${fmtCurrency(s.compare)} budget`
      : `${fmtCurrency(s.current)} spent`;
  }
  if (s.kind === 'rising') {
    return `${fmtCurrency(s.current)} this month vs ${fmtCurrency(s.compare ?? 0)} average`;
  }
  return `${fmtCurrency(s.current)} average charge`;
}

export default function CutCosts() {
  const transactions = useStore((s) => s.transactions);
  const settings = useStore((s) => s.settings);
  const updatePreferences = useStore((s) => s.updatePreferences);
  const toast = useStore((s) => s.toast);
  const [busyId, setBusyId] = useState<string | null>(null);

  const suggestions = useMemo(
    () => buildCutSuggestions(transactions, settings, new Date()),
    [transactions, settings],
  );

  const dismissed = settings.dismissedPatterns;
  const active = suggestions.filter((s) => hiddenCutStatus(dismissed, s) === null);
  const hidden = suggestions
    .map((s) => ({ s, status: hiddenCutStatus(dismissed, s) }))
    .filter((x): x is { s: CutSuggestion; status: CutStatus } => x.status !== null);

  const potentialMonthly = active.reduce((sum, s) => sum + s.monthlySaving, 0);
  const anyBusy = busyId !== null;

  async function hide(s: CutSuggestion, status: CutStatus) {
    setBusyId(`${status}:${s.id}`);
    try {
      const fresh = useStore.getState().settings.dismissedPatterns;
      const key = cutKey(status, s.id);
      const next = fresh.includes(key) ? fresh : [...fresh, key];
      await updatePreferences({ dismissedPatterns: next });
      toast('success', status === 'keep' ? `Kept "${s.title}".` : `Silenced "${s.title}".`);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not save that choice.');
    } finally {
      setBusyId(null);
    }
  }

  async function restore(s: CutSuggestion) {
    setBusyId(`restore:${s.id}`);
    try {
      const fresh = useStore.getState().settings.dismissedPatterns;
      const next = fresh.filter((k) => k !== cutKey('keep', s.id) && k !== cutKey('silence', s.id));
      await updatePreferences({ dismissedPatterns: next });
      toast('success', `"${s.title}" restored to the cut list.`);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not restore that item.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
            <Scissors className="size-5" aria-hidden />
          </span>
          <div>
            <p className="text-sm font-semibold">Ways to cut household spending</p>
            <p className="mt-0.5 text-sm text-muted">
              Built only from your own transactions and budgets. Figures are estimates, not
              instructions — keep a cost if it is worth it, or silence it to hide it.
            </p>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat
          label="Potential monthly saving"
          value={fmtCurrency(potentialMonthly)}
          sub={`${active.length} active suggestion${active.length === 1 ? '' : 's'}`}
        />
        <Stat label="Annualized" value={fmtCurrency(potentialMonthly * 12)} sub="If every item is acted on" />
        <Stat
          label="Repeated charges"
          value={String(active.filter((s) => s.kind === 'recurring').length)}
          sub="Recurring items and detected patterns"
        />
      </div>

      {active.length === 0 ? (
        <Card>
          <EmptyState
            icon={Scissors}
            title="Nothing to cut right now"
            body={
              suggestions.length > 0
                ? 'All current suggestions have been kept or silenced. Restore any of them below.'
                : 'Add spending and budgets, and Ledgerly will list over-budget categories, rising categories, and repeated charges here automatically.'
            }
          />
        </Card>
      ) : (
        KIND_ORDER.map((kind) => {
          const items = active.filter((s) => s.kind === kind);
          if (items.length === 0) return null;
          return (
            <Card key={kind} title={KIND_SECTION_TITLE[kind]}>
              <ul className="divide-y divide-border">
                {items.map((s) => {
                  const Icon = KIND_ICON[s.kind];
                  return (
                    <li key={s.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-caution-soft text-caution">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{s.title}</p>
                        <p className="mt-0.5 text-xs text-muted">{s.subtitle}</p>
                        <p className="mt-0.5 text-xs text-muted">
                          {cutDetail(s)}
                        </p>
                      </div>
                      <div className="text-left sm:text-right">
                        <p className="text-xs text-muted">Est. monthly saving</p>
                        <p className="text-sm font-semibold tabular-nums">{fmtCurrency(s.monthlySaving)}</p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={anyBusy}
                          onClick={() => void hide(s, 'keep')}
                          title="Keep this cost and remove it from the cut list"
                        >
                          <Check className="size-4" aria-hidden />
                          Keep
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={anyBusy}
                          onClick={() => void hide(s, 'silence')}
                          title="Stop showing this suggestion"
                        >
                          <EyeOff className="size-4" aria-hidden />
                          Silence
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })
      )}

      {hidden.length > 0 && (
        <Card title="Kept & silenced">
          <ul className="divide-y divide-border">
            {hidden.map(({ s, status }) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{s.title}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {CUT_KIND_LABELS[s.kind]} · {status === 'keep' ? 'Kept' : 'Silenced'} ·{' '}
                    {fmtCurrency(s.monthlySaving)}/mo
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={anyBusy}
                  onClick={() => void restore(s)}
                >
                  <RotateCcw className="size-4" aria-hidden />
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
