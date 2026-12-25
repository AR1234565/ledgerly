// One active savings pot card: derived balance, optional target progress, and
// the actions that create movements (add, spend, transfer, adjust).
import { Archive, Pencil, Trash2 } from 'lucide-react';
import { fmtCurrency, fmtDate } from '../../../shared/format';
import type { SavingsPot } from '../../../shared/types';
import { Button, Card, ProgressBar } from '../ui';

export function SavingsPotCard({
  pot,
  balance,
  movementCount,
  canTransfer,
  onAddMoney,
  onSpend,
  onTransfer,
  onAdjust,
  onEdit,
  onArchive,
  onDelete,
}: {
  pot: SavingsPot;
  balance: number;
  movementCount: number;
  canTransfer: boolean;
  onAddMoney: () => void;
  onSpend: () => void;
  onTransfer: () => void;
  onAdjust: () => void;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const isPermanent = pot.kind === 'permanent';
  const hasTarget = pot.target !== null && pot.target > 0;
  const reached = hasTarget ? balance >= (pot.target ?? 0) : false;
  const pct = hasTarget ? (balance / (pot.target ?? 1)) * 100 : 0;
  const remaining = hasTarget ? Math.max(0, (pot.target ?? 0) - balance) : 0;
  const empty = Math.round(balance * 100) <= 0;

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span
            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
              isPermanent ? 'bg-accent-soft text-accent' : 'bg-info-soft text-info'
            }`}
          >
            {isPermanent ? 'Permanent' : 'Monthly'}
          </span>
          <h3 className="mt-2 break-words text-base font-semibold">{pot.name}</h3>
          {pot.note && <p className="mt-0.5 break-words text-xs text-muted">{pot.note}</p>}
        </div>
        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            aria-label={`Edit ${pot.name}`}
            title="Edit pot"
            onClick={onEdit}
            className="flex size-9 items-center justify-center rounded-lg text-muted hover:bg-canvas hover:text-ink"
          >
            <Pencil className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Archive ${pot.name}`}
            title="Archive pot (move the full balance out first)"
            onClick={onArchive}
            className={`flex size-9 items-center justify-center rounded-lg hover:bg-canvas hover:text-ink ${
              empty ? 'text-muted' : 'text-muted/70'
            }`}
          >
            <Archive className="size-4" aria-hidden />
          </button>
          {movementCount === 0 && (
            <button
              type="button"
              aria-label={`Delete ${pot.name}`}
              title="Delete unused pot"
              onClick={onDelete}
              className="flex size-9 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="mt-4">
        <p className="text-xs text-muted">Balance</p>
        <p className="mt-0.5 break-words text-2xl font-semibold tabular-nums">
          {fmtCurrency(balance)}
        </p>
      </div>

      {hasTarget && (
        <div className="mt-3">
          <ProgressBar pct={pct} tone={reached ? 'positive' : 'accent'} />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className={reached ? 'font-medium text-positive' : 'text-muted'}>
              {reached ? 'Target reached' : `${fmtCurrency(remaining)} to go`}
            </span>
            <span className="text-muted">Target {fmtCurrency(pot.target ?? 0)}</span>
          </div>
        </div>
      )}

      {pot.targetDate && (
        <p className="mt-2 text-xs text-muted">Target date: {fmtDate(pot.targetDate)}</p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-3">
        <Button
          size="sm"
          variant="subtle"
          onClick={onAddMoney}
          aria-label={`Add money to ${pot.name}`}
        >
          Add money
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onSpend}
          disabled={empty}
          title={empty ? 'No balance to spend from this pot' : undefined}
          aria-label={`Spend from ${pot.name}`}
        >
          Spend
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onTransfer}
          disabled={!canTransfer || empty}
          title={
            !canTransfer
              ? 'Create a second active pot to transfer between pots'
              : empty
                ? 'No balance to transfer'
                : undefined
          }
          aria-label={`Transfer from ${pot.name}`}
        >
          Transfer
        </Button>
        <Button size="sm" variant="ghost" onClick={onAdjust} aria-label={`Adjust ${pot.name}`}>
          Adjust
        </Button>
      </div>
    </Card>
  );
}
