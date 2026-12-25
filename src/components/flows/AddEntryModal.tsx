// Global "Add entry" modal (spec §7.3). Amount/merchant always start blank;
// date defaults to today but stays editable. Validates before saving, then
// persists the transaction (and the receipt file, if any) through the store.
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { fmtCurrency, fmtDate, getBaseCurrency, todayISO } from '../../../shared/format';
import { nextCadenceDate, normalizeMerchant } from '../../../shared/detection';
import { activeSavingsPots, potBalance } from '../../../shared/savings';
import { MAX_FILE_BYTES, type Cadence, type RecurringItem, type TxType } from '../../../shared/types';
import { useStore } from '../../store';
import { CreatableSelect, isCreateSentinel } from '../manage/CreatableSelect';
import { Button, Field, InlineError, Input, Modal, Select, SegmentedControl, TagPill } from '../ui';

const TYPE_OPTIONS: { value: TxType; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
];

const CADENCE_OPTIONS: { value: Cadence; label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Biweekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'annual', label: 'Annual' },
];

export function AddEntryModal({ onClose }: { onClose: () => void }) {
  const settings = useStore((s) => s.settings);
  const usdView = useStore((s) => s.usdView);
  const base = getBaseCurrency();
  const allTags = useStore((s) => s.tags);
  const savingsPots = useStore((s) => s.savingsPots);
  const savingsMovements = useStore((s) => s.savingsMovements);
  const addTransactions = useStore((s) => s.addTransactions);
  const savingsSpend = useStore((s) => s.savingsSpend);
  const uploadDocuments = useStore((s) => s.uploadDocuments);
  const toast = useStore((s) => s.toast);
  const activePots = activeSavingsPots(savingsPots);

  const [type, setType] = useState<TxType>('expense');
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [date, setDate] = useState(todayISO());
  const [category, setCategory] = useState(settings.categories[0] ?? '');
  const [account, setAccount] = useState(settings.accounts[0] ?? '');
  const [tags, setTags] = useState<string[]>([]);
  const [newTag, setNewTag] = useState('');
  const [paidFromPotId, setPaidFromPotId] = useState('');
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurringCadence, setRecurringCadence] = useState<Cadence>('monthly');
  const [hasReceipt, setHasReceipt] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedPot =
    type === 'expense' && paidFromPotId
      ? activePots.find((p) => p.id === paidFromPotId) ?? null
      : null;
  // The create-in-place field briefly parks the sentinel in form state; for
  // validation it must read as "nothing selected yet".
  const realCategory = isCreateSentinel(category) ? '' : category;
  const realAccount = isCreateSentinel(account) ? '' : account;
  // Recurring collection applies to plain account expenses only — a
  // savings-funded withdrawal has its own flow on the Savings page.
  const canBeRecurring = type === 'expense' && !paidFromPotId;

  function toggleTag(name: string) {
    setTags((prev) => (prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]));
  }

  function addNewTag() {
    const name = newTag.trim();
    if (!name) return;
    if (!tags.some((t) => t.toLowerCase() === name.toLowerCase())) setTags((prev) => [...prev, name]);
    setNewTag('');
  }

  async function handleSave() {
    const amountNum = Number(amount);
    if (!merchant.trim()) return setError(type === 'income' ? 'Enter a source.' : 'Enter a merchant.');
    if (!Number.isFinite(amountNum) || amountNum <= 0) return setError('Enter an amount greater than 0.');
    if (!date) return setError('Choose a date.');
    if (!realCategory) return setError('Choose a category — or create one with ＋ New category….');
    if (!realAccount) return setError('Choose an account — or create one with ＋ New account….');
    if (hasReceipt && !file) return setError('Choose a file to attach, or uncheck the receipt option.');
    // Pre-check before the transaction is saved — an oversized receipt must
    // never leave a saved transaction behind a failed upload (spec §8.3/§20).
    if (hasReceipt && file && file.size > MAX_FILE_BYTES) {
      return setError(`That file is over the 20 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
    }

    if (type === 'expense' && paidFromPotId) {
      if (!selectedPot) {
        return setError('Choose an active savings pot, or switch back to a regular account.');
      }
      const available = potBalance(selectedPot.id, savingsMovements);
      if (Math.round(amountNum * 100) / 100 > Math.round(available * 100) / 100) {
        return setError(
          `Only ${fmtCurrency(available)} is available in “${selectedPot.name}”.`,
        );
      }
      if (selectedPot.kind === 'permanent' && !confirmPermanent) {
        return setError('Confirm that you understand this will reduce your Permanent savings.');
      }
    }

    setSaving(true);
    setError(null);
    try {
      if (selectedPot) {
        await savingsSpend({
          potId: selectedPot.id,
          date,
          amount: Math.round(amountNum * 100) / 100,
          merchant: merchant.trim(),
          category,
          account,
          tags,
          receipt: hasReceipt && !!file,
        });
        if (hasReceipt && file) {
          await uploadDocuments([file]);
        }
        toast('success', `Expense added from “${selectedPot.name}”.`);
        onClose();
        return;
      }

      const res = await addTransactions([
        {
          date,
          merchant: merchant.trim(),
          amount: amountNum,
          type,
          category,
          account,
          tags,
          receipt: hasReceipt && !!file,
          source: 'manual',
        },
      ]);
      if (res.inserted === 0) {
        // Nothing was actually saved (e.g. a duplicate fingerprint) — keep the
        // modal open and say so instead of claiming success (spec §8.3/§20).
        setError(
          res.duplicates > 0
            ? 'This looks like a duplicate of a transaction you already have.'
            : (res.errors[0] ?? 'Could not save the transaction.'),
        );
        return;
      }
      if (hasReceipt && file) {
        await uploadDocuments([file]);
      }
      toast('success', 'Transaction added.');
      if (isRecurring && type === 'expense') {
        await addRecurringFromEntry();
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the transaction.');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Collect this payment into the Recurring tab when the user checked the
   * "recurring" box. Runs AFTER the transaction is safely saved — a failure
   * here (e.g. an offline settings write) must never lose the payment, so it
   * degrades to an error toast. Duplicate names never create duplicate items.
   */
  async function addRecurringFromEntry() {
    const name = merchant.trim();
    const amountNum = Number(amount);
    const nextDate = nextCadenceDate(date, recurringCadence, Number(date.slice(8, 10)));
    const fresh = useStore.getState().settings.recurring;
    if (
      fresh.some((r) => normalizeMerchant(r.name) === normalizeMerchant(name))
    ) {
      toast('error', `“${name}” is already in Recurring payments — nothing new added.`);
      return;
    }
    try {
      const item: RecurringItem = {
        id: crypto.randomUUID(),
        name,
        category: realCategory,
        amount: Math.round(amountNum * 100) / 100,
        cadence: recurringCadence,
        nextDate,
        account: realAccount,
        active: true,
      };
      await useStore.getState().updatePreferences({ recurring: [...fresh, item] });
      toast('success', `Added to Recurring — next due ${fmtDate(nextDate)}.`);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not add it to Recurring payments.');
    }
  }

  const unselectedExisting = allTags.map((t) => t.name).filter((name) => !tags.includes(name));

  return (
    <Modal
      title="Add entry"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSave()} loading={saving}>
            Save entry
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <InlineError message={error} />

        <SegmentedControl
          ariaLabel="Entry type"
          options={TYPE_OPTIONS}
          value={type}
          onChange={(next) => {
            setType(next);
            if (next !== 'expense') {
              setPaidFromPotId('');
              setConfirmPermanent(false);
              setIsRecurring(false);
            }
          }}
        />

        <div className="grid grid-cols-2 gap-3">
          <Field
            label={`Amount (${base})`}
            hint={usdView ? `Enter in ${base} — USD view only changes how amounts are displayed.` : `Entered and saved in ${base}.`}
          >
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>

        <Field label={type === 'income' ? 'Source' : 'Merchant'}>
          <Input
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            placeholder={type === 'income' ? 'e.g. Salary — Anwar, or Client payment' : 'e.g. Coffee shop'}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <CreatableSelect
              ariaLabel="Category"
              value={category}
              onChange={setCategory}
              options={settings.categories}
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
              options={settings.accounts}
              createLabel="＋ New account…"
              onCreate={async (name) => {
                const fresh = useStore.getState().settings.accounts;
                await useStore.getState().updatePreferences({ accounts: [...fresh, name] });
              }}
            />
          </Field>
        </div>

        {canBeRecurring && (
          <div className="rounded-xl border border-border bg-canvas p-4">
            <label className="flex min-h-11 items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={isRecurring}
                onChange={(e) => setIsRecurring(e.target.checked)}
                className="size-5 shrink-0 rounded border-border accent-accent"
              />
              <span>
                This is a recurring payment
                <span className="block text-xs text-muted">
                  Rent, school fee, maid salary… Collect it in the Recurring tab — next month
                  it's one tap to record.
                </span>
              </span>
            </label>
            {isRecurring && (
              <div className="mt-3 max-w-56">
                <Field label="Repeats">
                  <Select
                    value={recurringCadence}
                    onChange={(e) => setRecurringCadence(e.target.value as Cadence)}
                  >
                    {CADENCE_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}
          </div>
        )}

        {type === 'expense' && activePots.length > 0 && (
          <div className="space-y-3">
            <Field
              label="Paid from savings (optional)"
              hint="Choose a pot to record this expense as a withdrawal from that pot. The pot balance drops immediately; it still counts as spending."
            >
              <Select
                value={paidFromPotId}
                onChange={(e) => {
                  setPaidFromPotId(e.target.value);
                  setConfirmPermanent(false);
                  if (e.target.value) setIsRecurring(false);
                }}
              >
                <option value="">Regular account (not savings)</option>
                {activePots.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.kind === 'permanent' ? 'Permanent' : 'Monthly'} · {p.name} —{' '}
                    {fmtCurrency(potBalance(p.id, savingsMovements))}
                  </option>
                ))}
              </Select>
            </Field>
            {selectedPot?.kind === 'permanent' && (
              <div className="rounded-xl border border-caution/40 bg-caution-soft p-4">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
                  <div className="min-w-0 space-y-2">
                    <p className="text-sm font-medium text-ink">
                      This spends from your Permanent savings.
                    </p>
                    <p className="text-xs text-muted">
                      The pot balance will drop immediately when you save this entry.
                    </p>
                    <label className="flex min-h-11 items-start gap-2.5 text-sm">
                      <input
                        type="checkbox"
                        checked={confirmPermanent}
                        onChange={(e) => setConfirmPermanent(e.target.checked)}
                        className="mt-0.5 size-5 shrink-0 rounded border-border accent-accent"
                      />
                      <span>I understand — spend from Permanent savings.</span>
                    </label>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div>
          <p className="mb-1.5 text-sm font-medium">Tags</p>
          {tags.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <TagPill key={t} label={t} onRemove={() => toggleTag(t)} />
              ))}
            </div>
          )}
          {unselectedExisting.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {unselectedExisting.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => toggleTag(t)}
                  className="rounded-full border border-border px-2.5 py-1 text-xs font-medium text-muted hover:border-accent hover:text-accent"
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addNewTag();
                }
              }}
              placeholder="Add a new tag"
              maxLength={40}
            />
            <Button variant="ghost" onClick={addNewTag} disabled={!newTag.trim()}>
              Add
            </Button>
          </div>
        </div>

        <label className="flex min-h-11 items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={hasReceipt}
            onChange={(e) => {
              setHasReceipt(e.target.checked);
              if (!e.target.checked) setFile(null);
            }}
            className="size-5 shrink-0 rounded border-border accent-accent"
          />
          I have a receipt to attach
        </label>
        {hasReceipt && (
          <Field label="Receipt file" hint="Images, PDFs, or scans up to 20 MB.">
            <input
              type="file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              accept="image/*,.pdf"
              className="block w-full text-sm text-muted file:mr-3 file:h-9 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:text-sm file:font-medium file:text-accent"
            />
          </Field>
        )}
      </div>
    </Modal>
  );
}
