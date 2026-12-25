// Add money to a savings pot (deposit). Deposits are movements, never
// spending transactions and never counted as expenses.
import { useState } from 'react';
import { fmtCurrency, getBaseCurrency, todayISO } from '../../../shared/format';
import { potBalance } from '../../../shared/savings';
import type { SavingsDepositInput, SavingsMovement, SavingsPot } from '../../../shared/types';
import { Button, Field, InlineError, Input, Modal, Select } from '../ui';

const TEXTAREA_CLASS =
  'w-full min-h-20 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:outline-2 focus:outline-accent';

export function SavingsDepositModal({
  pots,
  movements,
  defaultPotId,
  onClose,
  onSubmit,
}: {
  pots: SavingsPot[];
  movements: SavingsMovement[];
  defaultPotId?: string;
  onClose: () => void;
  onSubmit: (input: SavingsDepositInput) => Promise<void>;
}) {
  const base = getBaseCurrency();
  const [potId, setPotId] = useState(
    defaultPotId && pots.some((p) => p.id === defaultPotId) ? defaultPotId : (pots[0]?.id ?? ''),
  );
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit() {
    const amountNum = Number(amount);
    if (!potId) return setError('Choose a savings pot.');
    if (!amount.trim() || !Number.isFinite(amountNum) || amountNum <= 0) {
      return setError(`Enter an amount greater than ${base} 0.`);
    }
    if (!date) return setError('Choose a date.');

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        potId,
        date,
        amount: Math.round(amountNum * 100) / 100,
        note: note.trim() || undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add money to the pot. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Add money to savings"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving}>
            Add money
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Savings pot">
          <Select value={potId} onChange={(e) => setPotId(e.target.value)}>
            {pots.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {fmtCurrency(potBalance(p.id, movements))}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={`Amount (${base})`} hint={`Stored in ${base}; the USD view only changes how amounts are displayed.`}>
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Note (optional)">
          <textarea
            className={TEXTAREA_CLASS}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Bonus set aside"
            rows={2}
            maxLength={300}
          />
        </Field>
        <InlineError message={error} />
      </div>
    </Modal>
  );
}
