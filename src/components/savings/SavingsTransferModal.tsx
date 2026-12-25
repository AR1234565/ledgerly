// Move money between two savings pots. Both sides are written as one logical
// transfer so undoing either side removes both.
import { useState } from 'react';
import { fmtCurrency, getBaseCurrency, todayISO } from '../../../shared/format';
import { potBalance } from '../../../shared/savings';
import type { SavingsMovement, SavingsPot, SavingsTransferInput } from '../../../shared/types';
import { Button, Field, InlineError, Input, Modal, Select } from '../ui';

const TEXTAREA_CLASS =
  'w-full min-h-20 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:outline-2 focus:outline-accent';

export function SavingsTransferModal({
  pots,
  movements,
  defaultFromPotId,
  onClose,
  onSubmit,
}: {
  pots: SavingsPot[];
  movements: SavingsMovement[];
  defaultFromPotId?: string;
  onClose: () => void;
  onSubmit: (input: SavingsTransferInput) => Promise<void>;
}) {
  const base = getBaseCurrency();
  const initialFrom =
    defaultFromPotId && pots.some((p) => p.id === defaultFromPotId)
      ? defaultFromPotId
      : (pots[0]?.id ?? '');
  const [fromPotId, setFromPotId] = useState(initialFrom);
  const [toPotId, setToPotId] = useState(() => pots.find((p) => p.id !== initialFrom)?.id ?? '');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const fromPod = pots.find((p) => p.id === fromPotId) ?? null;
  const toPod = pots.find((p) => p.id === toPotId) ?? null;
  const fromBalance = fromPod ? potBalance(fromPod.id, movements) : 0;

  async function handleSubmit() {
    const amountNum = Number(amount);
    if (!fromPod || !toPod) return setError('Choose both pots.');
    if (fromPod.id === toPod.id) return setError('Choose two different savings pots.');
    if (!amount.trim() || !Number.isFinite(amountNum) || amountNum <= 0) {
      return setError(`Enter an amount greater than ${base} 0.`);
    }
    const rounded = Math.round(amountNum * 100) / 100;
    if (rounded > Math.round(fromBalance * 100) / 100) {
      return setError(`Only ${fmtCurrency(fromBalance)} is available in “${fromPod.name}”.`);
    }
    if (!date) return setError('Choose a date.');

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        fromPotId: fromPod.id,
        toPotId: toPod.id,
        date,
        amount: rounded,
        note: note.trim() || undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not transfer the money. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Transfer between pots"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving}>
            Transfer
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="From pot" hint={fromPod ? `Available: ${fmtCurrency(fromBalance)}` : undefined}>
          <Select value={fromPotId} onChange={(e) => setFromPotId(e.target.value)}>
            {pots.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {fmtCurrency(potBalance(p.id, movements))}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="To pot">
          <Select value={toPotId} onChange={(e) => setToPotId(e.target.value)}>
            {pots.map((p) => (
              <option key={p.id} value={p.id} disabled={p.id === fromPotId}>
                {p.name} — {fmtCurrency(potBalance(p.id, movements))}
              </option>
            ))}
          </Select>
        </Field>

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

        <Field label="Note (optional)">
          <textarea
            className={TEXTAREA_CLASS}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Move monthly leftover into long-term savings"
            rows={2}
            maxLength={300}
          />
        </Field>

        <InlineError message={error} />
      </div>
    </Modal>
  );
}
