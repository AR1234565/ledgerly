// Create/edit a savings pot. Opening balance + opening date are only offered
// on create — later balance changes go through movements (never hand-edited).
import { useState } from 'react';
import { getBaseCurrency, todayISO } from '../../../shared/format';
import type {
  SavingsPot,
  SavingsPotInput,
  SavingsPotKind,
  SavingsPotPatch,
} from '../../../shared/types';
import { Button, Field, InlineError, Input, Modal, SegmentedControl } from '../ui';

const TEXTAREA_CLASS =
  'w-full min-h-20 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:outline-2 focus:outline-accent';

const KIND_OPTIONS: { value: SavingsPotKind; label: string }[] = [
  { value: 'permanent', label: 'Permanent' },
  { value: 'monthly', label: 'Monthly' },
];

export function SavingsPotModal({
  initial,
  defaultKind,
  onClose,
  onCreate,
  onUpdate,
}: {
  initial?: SavingsPot;
  defaultKind?: SavingsPotKind;
  onClose: () => void;
  onCreate: (input: SavingsPotInput) => Promise<void>;
  onUpdate: (id: string, patch: SavingsPotPatch) => Promise<void>;
}) {
  const base = getBaseCurrency();
  const [name, setName] = useState(initial?.name ?? '');
  const [kind, setKind] = useState<SavingsPotKind>(initial?.kind ?? defaultKind ?? 'permanent');
  const [target, setTarget] = useState(initial?.target != null ? String(initial.target) : '');
  const [targetDate, setTargetDate] = useState(initial?.targetDate ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [openingBalance, setOpeningBalance] = useState('');
  const [openingDate, setOpeningDate] = useState(todayISO());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit() {
    const trimmedName = name.trim();
    if (!trimmedName) return setError('Enter a name for the savings pot.');
    if (trimmedName.length > 80) return setError('Pot name must be 80 characters or fewer.');

    let parsedTarget: number | null = null;
    if (target.trim() !== '') {
      parsedTarget = Number(target);
      if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) {
        return setError(`Enter a target amount greater than ${base} 0, or leave it blank.`);
      }
      parsedTarget = Math.round(parsedTarget * 100) / 100;
    }

    let parsedOpening = 0;
    if (!initial && openingBalance.trim() !== '') {
      parsedOpening = Number(openingBalance);
      if (!Number.isFinite(parsedOpening) || parsedOpening < 0) {
        return setError(`Enter an opening balance of ${base} 0 or more, or leave it blank.`);
      }
      parsedOpening = Math.round(parsedOpening * 100) / 100;
      if (parsedOpening > 0 && !openingDate) {
        return setError('Choose a date for the opening balance.');
      }
    }

    setSaving(true);
    setError(null);
    try {
      if (initial) {
        await onUpdate(initial.id, {
          name: trimmedName,
          kind,
          target: parsedTarget,
          targetDate: targetDate || null,
          note: note.trim() || null,
        });
      } else {
        await onCreate({
          name: trimmedName,
          kind,
          target: parsedTarget,
          targetDate: targetDate || null,
          note: note.trim() || null,
          openingBalance: parsedOpening > 0 ? parsedOpening : undefined,
          openingDate: parsedOpening > 0 ? openingDate : undefined,
        });
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the savings pot. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={initial ? 'Edit savings pot' : 'New savings pot'}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving}>
            {initial ? 'Save changes' : 'Create pot'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Pot name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === 'permanent' ? 'e.g. Emergency fund' : 'e.g. December savings'}
            maxLength={80}
          />
        </Field>

        <div>
          <p className="mb-1.5 text-sm font-medium">Pot type</p>
          <SegmentedControl
            ariaLabel="Savings pot type"
            options={KIND_OPTIONS}
            value={kind}
            onChange={setKind}
          />
          <p className="mt-1.5 text-xs text-muted">
            {kind === 'permanent'
              ? 'Permanent savings — long-term money you build up over time.'
              : 'Monthly savings — money set aside from a month’s leftover.'}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={`Target amount (${base}, optional)`} hint="Leave blank if there is no target.">
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="0.00"
            />
          </Field>
          <Field label="Target date (optional)">
            <Input
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
            />
          </Field>
        </div>

        <Field label="Note (optional)">
          <textarea
            className={TEXTAREA_CLASS}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What is this pot for?"
            rows={2}
            maxLength={300}
          />
        </Field>

        {!initial && (
          <div className="rounded-xl border border-border bg-canvas p-4">
            <p className="text-sm font-medium">Opening balance (optional)</p>
            <p className="mt-1 text-xs text-muted">
              Money already in this pot. It is recorded as its own opening entry — it never counts
              as spending or as this month’s moved leftover.
            </p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={`Opening amount (${base})`}>
                <Input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={openingBalance}
                  onChange={(e) => setOpeningBalance(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
              <Field label="Opening date">
                <Input
                  type="date"
                  value={openingDate}
                  onChange={(e) => setOpeningDate(e.target.value)}
                  disabled={!openingBalance.trim() || Number(openingBalance) <= 0}
                />
              </Field>
            </div>
          </div>
        )}

        <InlineError message={error} />
      </div>
    </Modal>
  );
}
