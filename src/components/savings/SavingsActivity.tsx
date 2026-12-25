// Savings movement history: newest first, with an undo action on every entry.
// Undo is backed by a confirmation dialog in the page because some undo kinds
// also remove a linked expense or the other side of a transfer.
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpRight,
  Flag,
  History,
  RotateCcw,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { fmtCurrency, fmtDate } from '../../../shared/format';
import type { SavingsMovement, SavingsPot, Transaction } from '../../../shared/types';
import { EmptyState } from '../ui';

function movementLabel(
  m: SavingsMovement,
  potName: string,
  counterparts: SavingsMovement[],
  potNames: Map<string, string>,
): string {
  switch (m.kind) {
    case 'opening':
      return 'Opening balance';
    case 'deposit':
      return 'Moved to savings';
    case 'withdrawal':
      return 'Spent from savings';
    case 'transfer_out': {
      const to = counterparts.find((c) => c.amount > 0);
      return `Transfer to ${to ? (potNames.get(to.potId) ?? 'savings pot') : 'another pot'}`;
    }
    case 'transfer_in': {
      const from = counterparts.find((c) => c.amount < 0);
      return `Transfer from ${from ? (potNames.get(from.potId) ?? 'savings pot') : 'another pot'}`;
    }
    case 'adjustment':
      return m.amount >= 0 ? 'Balance adjustment (added)' : 'Balance adjustment (removed)';
    default:
      return `${m.kind} · ${potName}`;
  }
}

function iconFor(kind: SavingsMovement['kind']): { Icon: LucideIcon; tone: string } {
  switch (kind) {
    case 'opening':
      return { Icon: Flag, tone: 'bg-accent-soft text-accent' };
    case 'deposit':
      return { Icon: ArrowDownToLine, tone: 'bg-positive-soft text-positive' };
    case 'withdrawal':
      return { Icon: ArrowUpRight, tone: 'bg-caution-soft text-caution' };
    case 'transfer_in':
    case 'transfer_out':
      return { Icon: ArrowLeftRight, tone: 'bg-info-soft text-info' };
    default:
      return { Icon: SlidersHorizontal, tone: 'bg-canvas text-muted' };
  }
}

export function SavingsActivity({
  movements,
  pots,
  transactions,
  onUndo,
}: {
  movements: SavingsMovement[];
  pots: SavingsPot[];
  transactions: Transaction[];
  onUndo: (movement: SavingsMovement) => void;
}) {
  if (movements.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="No savings activity yet"
        body="Opening balances, money moved to savings, transfers and spending from pots will appear here."
        compact
      />
    );
  }

  const potNames = new Map(pots.map((p) => [p.id, p.name]));
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const byTransferGroup = new Map<string, SavingsMovement[]>();
  for (const m of movements) {
    if (!m.transferGroupId) continue;
    const list = byTransferGroup.get(m.transferGroupId) ?? [];
    list.push(m);
    byTransferGroup.set(m.transferGroupId, list);
  }

  return (
    <ul className="divide-y divide-border">
      {movements.map((m) => {
        const potName = potNames.get(m.potId) ?? 'Savings pot';
        const counterparts = m.transferGroupId
          ? (byTransferGroup.get(m.transferGroupId) ?? []).filter((x) => x.id !== m.id)
          : [];
        const label = movementLabel(m, potName, counterparts, potNames);
        const tx = m.transactionId ? txById.get(m.transactionId) : undefined;
        const { Icon, tone } = iconFor(m.kind);
        const positive = m.amount > 0;
        const detail = [tx?.merchant, m.note].filter((s) => s && s.trim() !== '').join(' · ');

        return (
          <li key={m.id} className="flex items-start justify-between gap-3 px-5 py-3">
            <div className="flex min-w-0 items-start gap-3">
              <span
                className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg ${tone}`}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{label}</p>
                <p className="mt-0.5 break-words text-xs text-muted">
                  {fmtDate(m.date)} · {potName}
                </p>
                {detail && <p className="mt-0.5 break-words text-xs text-muted">{detail}</p>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className={`whitespace-nowrap text-sm font-semibold tabular-nums ${
                  positive ? 'text-positive' : 'text-ink'
                }`}
              >
                {positive ? '+' : '−'}
                {fmtCurrency(Math.abs(m.amount))}
              </span>
              <button
                type="button"
                aria-label={`Undo ${label.toLowerCase()} for ${potName}`}
                title="Undo this entry"
                onClick={() => onUndo(m)}
                className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-canvas hover:text-ink"
              >
                <RotateCcw className="size-4" aria-hidden />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
