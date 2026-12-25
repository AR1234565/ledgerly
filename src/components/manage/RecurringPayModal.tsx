// "Mark as paid" quick confirm for a recurring payment (bills mode): the
// saved amount, merchant, account and today's date arrive pre-filled — one
// tap records the expense — but the amount and date stay editable for the
// month the school fee went up. Saving creates a NORMAL expense transaction
// (so it lands in Spending/budgets like any payment) and rolls the item's
// next date forward one period.
import { useState } from 'react';
import { fmtBaseCurrency, getBaseCurrency, todayISO } from '../../../shared/format';
import type { RecurringItem } from '../../../shared/types';
import { Button, Field, InlineError, Input, Modal, Select } from '../ui';

export function RecurringPayModal({
  item,
  categories,
  accounts,
  onClose,
  onPaid,
}: {
  item: RecurringItem;
  categories: string[];
  accounts: string[];
  onClose: () => void;
  /** Creates the expense (the parent also advances the item's next date
   * and, when the amount changed, updates the saved amount). */
  onPaid: (input: {
    date: string;
    amount: number;
    category: string;
    account: string;
  }) => Promise<void>;
}) {
  const [amount, setAmount] = useState(String(item.amount));
  const [date, setDate] = useState(todayISO());
  const [category, setCategory] = useState(
    categories.some((c) => c === item.category) ? item.category : (categories[0] ?? item.category),
  );
  const [account, setAccount] = useState(
    accounts.some((a) => a === item.account) ? (item.account as string) : (accounts[0] ?? ''),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit() {
    const parsed = Number(amount);
    if (!amount.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      return setError(`Enter an amount greater than ${fmtBaseCurrency(0)}.`);
    }
    if (!date) return setError('Choose the payment date.');
    if (!category) return setError('Choose a category.');
    if (!account) return setError('Choose an account.');
    setSaving(true);
    setError(null);
    try {
      await onPaid({
        date,
        amount: Math.round(parsed * 100) / 100,
        category,
        account,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record the payment. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Mark “${item.name}” as paid`}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} loading={saving}>
            Record payment
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Records a normal expense for this period (it counts in Spending like any payment) and
          moves the next due date forward.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${getBaseCurrency()})`} hint="Edit it if the amount changed.">
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Account">
            <Select value={account} onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <InlineError message={error} />
      </div>
    </Modal>
  );
}
