// Move this month's leftover into savings. The remaining "still to save"
// amount is pre-filled, the user chooses the pot (or splits it across pots),
// and each allocation becomes a normal deposit movement.
import { useState } from 'react';
import { fmtCurrency, getBaseCurrency } from '../../../shared/format';
import { potBalance, roundMoney } from '../../../shared/savings';
import type { SavingsMovement, SavingsPot } from '../../../shared/types';
import { Button, InlineError, Input, Modal } from '../ui';

export function MoveLeftoverModal({
  pots,
  movements,
  stillToSave,
  monthLabel,
  onClose,
  onMove,
}: {
  pots: SavingsPot[];
  movements: SavingsMovement[];
  stillToSave: number;
  monthLabel: string;
  onClose: () => void;
  onMove: (allocations: { potId: string; amount: number }[]) => Promise<void>;
}) {
  const base = getBaseCurrency();
  // Monthly pots first so leftover naturally lands in this month's pot, while
  // Permanent pots remain available for splitting or long-term saving.
  const ordered = [...pots].sort((a, b) =>
    a.kind === b.kind ? 0 : a.kind === 'monthly' ? -1 : 1,
  );
  const [amounts, setAmounts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const p of ordered) initial[p.id] = '';
    const first = ordered[0];
    if (first && stillToSave > 0) initial[first.id] = String(roundMoney(stillToSave));
    return initial;
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  let allocated = 0;
  let invalid = false;
  for (const pot of ordered) {
    const raw = (amounts[pot.id] ?? '').trim();
    if (raw === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) {
      invalid = true;
      continue;
    }
    allocated += Math.round(n * 100);
  }
  const allocatedValue = allocated / 100;
  const remaining = roundMoney(stillToSave - allocatedValue);
  const over = remaining < -0.004;

  async function handleSubmit() {
    if (invalid) return setError('Amounts must be numbers of 0 or more.');
    if (allocatedValue <= 0) return setError('Enter an amount to move to savings.');
    if (over) {
      return setError(
        `You can move at most ${fmtCurrency(stillToSave)} — that’s what is still to save. Use Add money on a pot for other cash.`,
      );
    }
    const allocations = ordered
      .map((p) => ({ potId: p.id, amount: roundMoney(Number(amounts[p.id] || 0)) }))
      .filter((a) => a.amount > 0);
    setSaving(true);
    setError(null);
    try {
      await onMove(allocations);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not move the money to savings. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const disabled = saving || invalid || allocatedValue <= 0 || over;

  return (
    <Modal
      title="Move to savings"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving} disabled={disabled}>
            Move to savings
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-canvas p-4">
          <p className="text-xs font-medium text-muted">Still to save · {monthLabel}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{fmtCurrency(stillToSave)}</p>
          <p className="mt-1 text-xs text-muted">
            Pre-filled below. You can lower an amount, leave a pot blank, or split across pots.
          </p>
        </div>

        <div className="space-y-3">
          {ordered.map((pot) => (
            <label
              key={pot.id}
              className="flex flex-col gap-2 rounded-xl border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{pot.name}</span>
                <span className="block text-xs text-muted">
                  {pot.kind === 'permanent' ? 'Permanent' : 'Monthly'} · balance{' '}
                  {fmtCurrency(potBalance(pot.id, movements))}
                </span>
              </span>
              <span className="flex items-center gap-2 sm:w-48">
                <span className="text-xs text-muted">{base}</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  aria-label={`Amount to ${pot.name}`}
                  value={amounts[pot.id] ?? ''}
                  onChange={(e) =>
                    setAmounts((prev) => ({ ...prev, [pot.id]: e.target.value }))
                  }
                  placeholder="0.00"
                />
              </span>
            </label>
          ))}
        </div>

        <div className="space-y-1 rounded-xl border border-border bg-canvas p-4 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Moving now</span>
            <span className="font-semibold tabular-nums">{fmtCurrency(allocatedValue)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Remaining after this</span>
            <span
              className={`font-semibold tabular-nums ${over ? 'text-danger' : remaining === 0 ? 'text-positive' : 'text-ink'}`}
            >
              {over
                ? `${fmtCurrency(Math.abs(remaining))} over`
                : fmtCurrency(Math.max(0, remaining))}
            </span>
          </div>
        </div>

        <InlineError message={error} />
      </div>
    </Modal>
  );
}
