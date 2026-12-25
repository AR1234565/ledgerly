// Correct a pot balance outside normal deposits/spending. Both directions are
// recorded as an adjustment movement with a required note — balances are never
// hand-edited and history is always kept.
import { useState } from 'react';
import { fmtCurrency, getBaseCurrency, todayISO } from '../../../shared/format';
import { potBalance } from '../../../shared/savings';
import type { SavingsAdjustInput, SavingsMovement, SavingsPot } from '../../../shared/types';
import { Button, Field, InlineError, Input, Modal, SegmentedControl, Select } from '../ui';

const DIRECTION_OPTIONS: { value: 'add' | 'remove'; label: string }[] = [
  { value: 'add', label: 'Add to balance' },
  { value: 'remove', label: 'Remove from balance' },
];

export function SavingsAdjustModal({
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
  onSubmit: (input: SavingsAdjustInput) => Promise<void>;
}) {
  const base = getBaseCurrency();
  const [potId, setPotId] = useState(
    defaultPotId && pots.some((p) => p.id === defaultPotId) ? defaultPotId : (pots[0]?.id ?? ''),
  );
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedPot = pots.find((p) => p.id === potId) ?? null;
  const balance = selectedPot ? potBalance(selectedPot.id, movements) : 0;

  async function handleSubmit() {
    const amountNum = Number(amount);
    if (!selectedPot) return setError('Choose a savings pot.');
    if (!amount.trim() || !Number.isFinite(amountNum) || amountNum <= 0) {
      return setError(`Enter an amount greater than ${base} 0.`);
    }
    const rounded = Math.round(amountNum * 100) / 100;
    if (direction === 'remove' && rounded > Math.round(balance * 100) / 100) {
      return setError(`Only ${fmtCurrency(balance)} is available in “${selectedPot.name}”.`);
    }
    if (!date) return setError('Choose a date.');
    if (!note.trim()) return setError('Add a note explaining this adjustment.');

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        potId: selectedPot.id,
        date,
        delta: direction === 'add' ? rounded : -rounded,
        note: note.trim(),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not adjust the pot balance. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Adjust pot balance"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving}>
            Save adjustment
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Use this to correct a balance (for example, to fix a mistake or record interest). It adds
          an adjustment entry with your note and never replaces history.
        </p>

        <Field label="Savings pot">
          <Select value={potId} onChange={(e) => setPotId(e.target.value)}>
            {pots.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {fmtCurrency(potBalance(p.id, movements))}
              </option>
            ))}
          </Select>
        </Field>

        <div>
          <p className="mb-1.5 text-sm font-medium">Direction</p>
          <SegmentedControl
            ariaLabel="Adjustment direction"
            options={DIRECTION_OPTIONS}
            value={direction}
            onChange={setDirection}
          />
          {selectedPot && (
            <p className="mt-1.5 text-xs text-muted">
              Current balance: {fmtCurrency(balance)}
              {direction === 'remove' ? ' — it can’t go below zero.' : ''}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={`Amount (${base})`}>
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

        <Field label="Note (required)">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Correcting a deposit typo"
            maxLength={300}
          />
        </Field>

        <InlineError message={error} />
      </div>
    </Modal>
  );
}
