// Spend from a savings pot: creates a normal expense transaction linked to the
// pot and deducts the amount from that pot. Spending from a Permanent pot is
// allowed but requires an explicit warning + confirmation first.
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { fmtCurrency, getBaseCurrency, todayISO } from '../../../shared/format';
import { potBalance } from '../../../shared/savings';
import type { SavingsMovement, SavingsPot, SavingsSpendInput } from '../../../shared/types';
import { useStore } from '../../store';
import { CreatableSelect, isCreateSentinel } from '../manage/CreatableSelect';
import { Button, Field, InlineError, Input, Modal, Select } from '../ui';

const TEXTAREA_CLASS =
  'w-full min-h-20 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:outline-2 focus:outline-accent';

export function SavingsSpendModal({
  pots,
  movements,
  categories,
  accounts,
  defaultPotId,
  onClose,
  onSubmit,
}: {
  pots: SavingsPot[];
  movements: SavingsMovement[];
  categories: string[];
  accounts: string[];
  defaultPotId?: string;
  onClose: () => void;
  onSubmit: (input: SavingsSpendInput) => Promise<void>;
}) {
  const base = getBaseCurrency();
  const [potId, setPotId] = useState(
    defaultPotId && pots.some((p) => p.id === defaultPotId) ? defaultPotId : (pots[0]?.id ?? ''),
  );
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState(categories[0] ?? '');
  const [account, setAccount] = useState(accounts[0] ?? '');
  const [note, setNote] = useState('');
  const [confirmedPermanent, setConfirmedPermanent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedPot = pots.find((p) => p.id === potId) ?? null;
  const selectedBalance = selectedPot ? potBalance(selectedPot.id, movements) : 0;
  const isPermanent = selectedPot?.kind === 'permanent';

  function changePot(nextId: string) {
    setPotId(nextId);
    setConfirmedPermanent(false); // confirmation applies to the pot it was given for
  }

  async function handleSubmit() {
    const amountNum = Number(amount);
    if (!selectedPot) return setError('Choose a savings pot.');
    if (!merchant.trim()) return setError('Enter a merchant.');
    if (!amount.trim() || !Number.isFinite(amountNum) || amountNum <= 0) {
      return setError(`Enter an amount greater than ${base} 0.`);
    }
    const rounded = Math.round(amountNum * 100) / 100;
    if (rounded > Math.round(selectedBalance * 100) / 100) {
      return setError(
        `Only ${fmtCurrency(selectedBalance)} is available in “${selectedPot.name}”.`,
      );
    }
    if (!date) return setError('Choose a date.');
    if (isCreateSentinel(category) || !category) {
      return setError('Choose a category — or create one with ＋ New category….');
    }
    if (isCreateSentinel(account) || !account) {
      return setError('Choose an account — or create one with ＋ New account….');
    }
    if (isPermanent && !confirmedPermanent) {
      return setError('Confirm that you understand this will reduce your Permanent savings.');
    }

    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        potId: selectedPot.id,
        date,
        amount: rounded,
        merchant: merchant.trim(),
        category,
        account,
        tags: [],
        receipt: false,
        note: note.trim() || undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record the savings expense. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Spend from savings"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant={isPermanent ? 'danger' : 'primary'}
            onClick={() => void handleSubmit()}
            loading={saving}
            disabled={isPermanent && !confirmedPermanent}
          >
            {isPermanent ? 'Spend from permanent savings' : 'Spend from savings'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Pay from savings pot">
          <Select value={potId} onChange={(e) => changePot(e.target.value)}>
            {pots.map((p) => (
              <option key={p.id} value={p.id}>
                {p.kind === 'permanent' ? 'Permanent' : 'Monthly'} · {p.name} —{' '}
                {fmtCurrency(potBalance(p.id, movements))}
              </option>
            ))}
          </Select>
        </Field>

        {selectedPot && (
          <p className="text-xs text-muted">
            Available in {selectedPot.name}:{' '}
            <span className="font-medium text-ink">{fmtCurrency(selectedBalance)}</span>
          </p>
        )}

        {isPermanent && (
          <div className="rounded-xl border border-caution/40 bg-caution-soft p-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
              <div className="min-w-0 space-y-2">
                <p className="text-sm font-medium text-ink">
                  This spends from your Permanent savings.
                </p>
                <p className="text-xs text-muted">
                  Permanent savings is meant for long-term goals. Spending from it reduces the pot
                  balance immediately and creates an expense transaction.
                </p>
                <label className="flex min-h-11 items-start gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={confirmedPermanent}
                    onChange={(e) => setConfirmedPermanent(e.target.checked)}
                    className="mt-0.5 size-5 shrink-0 rounded border-border accent-accent"
                  />
                  <span>I understand — spend from Permanent savings.</span>
                </label>
              </div>
            </div>
          </div>
        )}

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

        <Field label="Merchant">
          <Input
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            placeholder="e.g. Hospital bill"
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Category">
            <CreatableSelect
              ariaLabel="Category"
              value={category}
              onChange={setCategory}
              options={categories}
              createLabel="＋ New category…"
              onCreate={async (name) => {
                const fresh = useStore.getState().settings.categories;
                await useStore.getState().updatePreferences({ categories: [...fresh, name] });
              }}
            />
          </Field>
          <Field label="Account">
            <CreatableSelect
              ariaLabel="Account"
              value={account}
              onChange={setAccount}
              options={accounts}
              createLabel="＋ New account…"
              onCreate={async (name) => {
                const fresh = useStore.getState().settings.accounts;
                await useStore.getState().updatePreferences({ accounts: [...fresh, name] });
              }}
            />
          </Field>
        </div>

        <Field label="Note (optional)">
          <textarea
            className={TEXTAREA_CLASS}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What was this for?"
            rows={2}
            maxLength={300}
          />
        </Field>

        <InlineError message={error} />
      </div>
    </Modal>
  );
}
