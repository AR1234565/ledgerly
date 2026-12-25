// Savings page: monthly leftover panel, Permanent/Monthly pot cards with
// derived balances, movement history, and all pot/spend/transfer actions.
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Coins,
  PiggyBank,
  Plus,
  Vault,
  type LucideIcon,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import {
  fmtCurrency,
  todayISO,
} from '../../shared/format';
import {
  activeSavingsPots,
  monthFromKey,
  monthKeyOf,
  monthlySavingsSummary,
  potBalance,
  savingsMonthRange,
  savingsTotals,
  type SavingsPeriodSummary,
} from '../../shared/savings';
import type {
  SavingsAdjustInput,
  SavingsDepositInput,
  SavingsMovement,
  SavingsPot,
  SavingsPotInput,
  SavingsPotKind,
  SavingsPotPatch,
  SavingsSpendInput,
  SavingsTransferInput,
} from '../../shared/types';
import { ConfirmDialog } from '../components/manage/ConfirmDialog';
import { MoveLeftoverModal } from '../components/savings/MoveLeftoverModal';
import { SavingsActivity } from '../components/savings/SavingsActivity';
import { SavingsAdjustModal } from '../components/savings/SavingsAdjustModal';
import { SavingsDepositModal } from '../components/savings/SavingsDepositModal';
import { SavingsPotCard } from '../components/savings/SavingsPotCard';
import { SavingsPotModal } from '../components/savings/SavingsPotModal';
import { SavingsSpendModal } from '../components/savings/SavingsSpendModal';
import { SavingsTransferModal } from '../components/savings/SavingsTransferModal';
import { Button, Card, EmptyState } from '../components/ui';
import { useStore } from '../store';

type SavingsModal =
  | { kind: 'create-pot'; potKind?: SavingsPotKind }
  | { kind: 'edit-pot'; pot: SavingsPot }
  | { kind: 'deposit'; potId?: string }
  | { kind: 'spend'; potId?: string }
  | { kind: 'transfer'; fromPotId?: string }
  | { kind: 'adjust'; potId?: string }
  | { kind: 'move-leftover' }
  | { kind: 'archive'; pot: SavingsPot }
  | { kind: 'delete-pot'; pot: SavingsPot }
  | { kind: 'undo'; movement: SavingsMovement }
  | null;

export default function Savings() {
  const transactions = useStore((s) => s.transactions);
  const pots = useStore((s) => s.savingsPots);
  const movements = useStore((s) => s.savingsMovements);
  const settings = useStore((s) => s.settings);
  const createSavingsPot = useStore((s) => s.createSavingsPot);
  const updateSavingsPot = useStore((s) => s.updateSavingsPot);
  const deleteSavingsPot = useStore((s) => s.deleteSavingsPot);
  const savingsDeposit = useStore((s) => s.savingsDeposit);
  const savingsSpend = useStore((s) => s.savingsSpend);
  const savingsTransfer = useStore((s) => s.savingsTransfer);
  const savingsAdjust = useStore((s) => s.savingsAdjust);
  const deleteSavingsMovement = useStore((s) => s.deleteSavingsMovement);
  const toast = useStore((s) => s.toast);

  const now = useMemo(() => new Date(), []);
  const currentMonthKey = useMemo(() => monthKeyOf(now), [now]);
  const [monthKey, setMonthKey] = useState(currentMonthKey);
  const monthDate = useMemo(
    () => monthFromKey(monthKey) ?? new Date(now.getFullYear(), now.getMonth(), 1),
    [monthKey, now],
  );
  const monthLabel = monthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const [modal, setModal] = useState<SavingsModal>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const summary = useMemo(
    () => monthlySavingsSummary(monthDate, transactions, movements),
    [monthDate, transactions, movements],
  );
  const totals = useMemo(() => savingsTotals(pots, movements), [pots, movements]);
  const activePots = useMemo(() => activeSavingsPots(pots), [pots]);
  const archivedPots = useMemo(() => pots.filter((p) => p.archived), [pots]);
  const permanentPots = activePots.filter((p) => p.kind === 'permanent');
  const monthlyPots = activePots.filter((p) => p.kind === 'monthly');

  const balanceByPot = useMemo(() => {
    const map = new Map<string, number>();
    for (const pot of pots) map.set(pot.id, potBalance(pot.id, movements));
    return map;
  }, [pots, movements]);

  const movementCountByPot = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of movements) map.set(m.potId, (map.get(m.potId) ?? 0) + 1);
    return map;
  }, [movements]);

  const potById = useMemo(() => new Map(pots.map((p) => [p.id, p])), [pots]);
  const canTransfer = activePots.length >= 2;

  function shiftMonth(delta: number) {
    const next = new Date(monthDate.getFullYear(), monthDate.getMonth() + delta, 1);
    const key = monthKeyOf(next);
    if (key > currentMonthKey) return; // no future months
    setMonthKey(key);
  }

  function openConfirm(next: Extract<SavingsModal, { kind: 'archive' | 'delete-pot' | 'undo' }>) {
    setConfirmError(null);
    setModal(next);
  }

  // -------------------------------------------------------------------------
  // Mutation handlers (modals show inline errors; these throw through)
  // -------------------------------------------------------------------------

  async function handleCreatePot(input: SavingsPotInput) {
    const res = await createSavingsPot(input);
    toast('success', `Savings pot “${res.pot.name}” created.`);
  }

  async function handleUpdatePot(id: string, patch: SavingsPotPatch) {
    await updateSavingsPot(id, patch);
    toast('success', 'Savings pot updated.');
  }

  async function handleDeposit(input: SavingsDepositInput) {
    const pot = useStore.getState().savingsPots.find((p) => p.id === input.potId);
    await savingsDeposit(input);
    toast(
      'success',
      `Added ${fmtCurrency(input.amount)} to ${pot ? `“${pot.name}”` : 'savings'}.`,
    );
  }

  async function handleSpend(input: SavingsSpendInput) {
    const pot = useStore.getState().savingsPots.find((p) => p.id === input.potId);
    await savingsSpend(input);
    toast(
      'success',
      `Spent ${fmtCurrency(input.amount)} from ${pot ? `“${pot.name}”` : 'savings'}.`,
    );
  }

  async function handleTransfer(input: SavingsTransferInput) {
    const all = useStore.getState().savingsPots;
    const from = all.find((p) => p.id === input.fromPotId);
    const to = all.find((p) => p.id === input.toPotId);
    await savingsTransfer(input);
    toast(
      'success',
      `Transferred ${fmtCurrency(input.amount)} from “${from?.name ?? 'pot'}” to “${to?.name ?? 'pot'}”.`,
    );
  }

  async function handleAdjust(input: SavingsAdjustInput) {
    await savingsAdjust(input);
    toast('success', 'Pot balance adjusted.');
  }

  async function handleMoveLeftover(allocations: { potId: string; amount: number }[]) {
    const { end } = savingsMonthRange(monthDate);
    // Deposit inside the selected month: today for the current month, or the
    // last day of a past month so its leftover metrics update in that month.
    const depositDate = monthKey === currentMonthKey ? todayISO() : end;
    const note = `Leftover from ${monthLabel}`;
    let moved = 0;
    for (const a of allocations) {
      await savingsDeposit({ potId: a.potId, date: depositDate, amount: a.amount, note });
      moved += a.amount;
    }
    toast('success', `Moved ${fmtCurrency(Math.round(moved * 100) / 100)} to savings.`);
  }

  async function handleRestore(pot: SavingsPot) {
    try {
      await updateSavingsPot(pot.id, { archived: false });
      toast('success', `Savings pot “${pot.name}” restored.`);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not restore the pot.');
    }
  }

  function requestArchive(pot: SavingsPot) {
    const balance = balanceByPot.get(pot.id) ?? 0;
    if (Math.round(balance * 100) > 0) {
      toast('error', 'Move or spend the remaining balance before archiving this pot.');
      return;
    }
    openConfirm({ kind: 'archive', pot });
  }

  async function handleConfirm() {
    if (!modal) return;
    const m = modal;
    if (m.kind !== 'archive' && m.kind !== 'delete-pot' && m.kind !== 'undo') return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      if (m.kind === 'archive') {
        await updateSavingsPot(m.pot.id, { archived: true });
        toast('success', `Savings pot “${m.pot.name}” archived.`);
      } else if (m.kind === 'delete-pot') {
        await deleteSavingsPot(m.pot.id);
        toast('success', `Savings pot “${m.pot.name}” deleted.`);
      } else {
        const res = await deleteSavingsMovement(m.movement.id);
        toast(
          'success',
          res.deletedTransactionIds.length > 0
            ? 'Expense deleted and the pot balance restored.'
            : 'Savings entry undone.',
        );
      }
      setModal(null);
    } catch (e) {
      setConfirmError(e instanceof Error ? e.message : 'Could not complete that action. Try again.');
    } finally {
      setConfirmBusy(false);
    }
  }

  // -------------------------------------------------------------------------
  // Confirm dialog copy for archive / delete / undo
  // -------------------------------------------------------------------------

  const confirmDialog = (() => {
    if (!modal) return null;
    if (modal.kind === 'archive') {
      return {
        title: 'Archive savings pot?',
        confirmLabel: 'Archive',
        tone: 'primary' as const,
        message: (
          <p>
            Archive <span className="font-medium text-ink">{modal.pot.name}</span>? Its balance is
            zero and you can restore it anytime from Archived pots.
          </p>
        ),
      };
    }
    if (modal.kind === 'delete-pot') {
      return {
        title: 'Delete savings pot?',
        confirmLabel: 'Delete',
        tone: 'danger' as const,
        message: (
          <p>
            Delete <span className="font-medium text-ink">{modal.pot.name}</span>? This permanently
            removes the unused pot and can’t be undone.
          </p>
        ),
      };
    }
    if (modal.kind === 'undo') return undoCopy(modal.movement, potById, movements, transactions);
    return null;
  })();

  const noPots = activePots.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Savings overview</h2>
          <p className="text-sm text-muted">
            Set money aside in pots and spend from them when needed.
          </p>
        </div>
        <Button onClick={() => setModal({ kind: 'create-pot' })} className="sm:w-auto">
          <Plus className="size-4" aria-hidden />
          New pot
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <SavingsStatCard
          icon={Vault}
          tone="accent"
          label="Total savings"
          value={fmtCurrency(totals.total)}
          sub={`Across ${activePots.length} active pot${activePots.length === 1 ? '' : 's'}`}
        />
        <SavingsStatCard
          icon={PiggyBank}
          tone="positive"
          label="Permanent savings"
          value={fmtCurrency(totals.permanent)}
          sub={`${permanentPots.length} permanent pot${permanentPots.length === 1 ? '' : 's'}`}
        />
        <SavingsStatCard
          icon={Coins}
          tone="info"
          label="Monthly savings"
          value={fmtCurrency(totals.monthly)}
          sub={`${monthlyPots.length} monthly pot${monthlyPots.length === 1 ? '' : 's'}`}
        />
      </div>

      <Card title="Monthly leftover">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted">
            Income minus spending from regular accounts for the selected month.
          </p>
          <div className="flex shrink-0 items-center gap-1 self-start sm:self-auto">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => shiftMonth(-1)}
              className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:text-ink"
            >
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <span className="min-w-[9rem] text-center text-sm font-medium">{monthLabel}</span>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => shiftMonth(1)}
              disabled={monthKey >= currentMonthKey}
              className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          <LeftoverMetric label="Income" value={fmtCurrency(summary.income)} tone="positive" />
          <LeftoverMetric
            label="Spent from regular accounts"
            value={fmtCurrency(summary.regularSpent)}
          />
          <LeftoverMetric
            label="Leftover"
            value={fmtCurrency(summary.leftover)}
            tone={summary.leftover >= 0 ? 'positive' : 'danger'}
            hint="Income − regular spending"
          />
          <LeftoverMetric
            label="Already moved to savings"
            value={fmtCurrency(summary.movedToSavings)}
            hint="Deposits this month"
          />
          <LeftoverMetric
            label="Still to save"
            value={fmtCurrency(summary.stillToSave)}
            tone="accent"
            hint="Leftover − moved"
          />
        </div>

        {summary.savingsSpent > 0 && (
          <p className="mt-3 flex items-start gap-2 text-xs text-muted">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-caution" aria-hidden />
            <span>
              Also {fmtCurrency(summary.savingsSpent)} spent directly from savings pots — that is in
              Spending, not in regular spending or leftover.
            </span>
          </p>
        )}

        <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted">{leftoverFootnote(summary)}</p>
          <Button
            onClick={() => setModal({ kind: 'move-leftover' })}
            disabled={summary.stillToSave <= 0 || noPots}
            title={
              noPots
                ? 'Create a savings pot first'
                : summary.stillToSave <= 0
                  ? 'Nothing left to move to savings for this month'
                  : undefined
            }
          >
            Move to savings
          </Button>
        </div>
      </Card>

      {noPots ? (
        <Card>
          <EmptyState
            icon={PiggyBank}
            title="No savings pots yet"
            body="Create a Permanent pot for long-term savings and a Monthly pot for leftover money you set aside each month."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => setModal({ kind: 'create-pot', potKind: 'permanent' })}>
                  Create Permanent savings
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setModal({ kind: 'create-pot', potKind: 'monthly' })}
                >
                  Create Monthly savings
                </Button>
              </div>
            }
          />
        </Card>
      ) : (
        <div className="space-y-6">
          <PotGroup
            title="Permanent savings"
            subtitle="Long-term money you build up over time."
            total={totals.permanent}
            pots={permanentPots}
            emptyPrompt="Create a permanent pot"
            emptyPromptKind="permanent"
            onEmptyPrompt={() => setModal({ kind: 'create-pot', potKind: 'permanent' })}
            balanceByPot={balanceByPot}
            movementCountByPot={movementCountByPot}
            canTransfer={canTransfer}
            onAddMoney={(potId) => setModal({ kind: 'deposit', potId })}
            onSpend={(potId) => setModal({ kind: 'spend', potId })}
            onTransfer={(potId) => setModal({ kind: 'transfer', fromPotId: potId })}
            onAdjust={(potId) => setModal({ kind: 'adjust', potId })}
            onEdit={(pot) => setModal({ kind: 'edit-pot', pot })}
            onArchive={requestArchive}
            onDelete={(pot) => openConfirm({ kind: 'delete-pot', pot })}
          />
          <PotGroup
            title="Monthly savings"
            subtitle="Money set aside from a month’s leftover."
            total={totals.monthly}
            pots={monthlyPots}
            emptyPrompt="Create a monthly pot"
            emptyPromptKind="monthly"
            onEmptyPrompt={() => setModal({ kind: 'create-pot', potKind: 'monthly' })}
            balanceByPot={balanceByPot}
            movementCountByPot={movementCountByPot}
            canTransfer={canTransfer}
            onAddMoney={(potId) => setModal({ kind: 'deposit', potId })}
            onSpend={(potId) => setModal({ kind: 'spend', potId })}
            onTransfer={(potId) => setModal({ kind: 'transfer', fromPotId: potId })}
            onAdjust={(potId) => setModal({ kind: 'adjust', potId })}
            onEdit={(pot) => setModal({ kind: 'edit-pot', pot })}
            onArchive={requestArchive}
            onDelete={(pot) => openConfirm({ kind: 'delete-pot', pot })}
          />
        </div>
      )}

      {archivedPots.length > 0 && (
        <Card title="Archived pots" padded={false}>
          <ul className="divide-y divide-border">
            {archivedPots.map((pot) => (
              <li
                key={pot.id}
                className="flex flex-col gap-3 px-5 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{pot.name}</p>
                  <p className="text-xs text-muted">
                    {pot.kind === 'permanent' ? 'Permanent' : 'Monthly'} ·{' '}
                    {fmtCurrency(balanceByPot.get(pot.id) ?? 0)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => void handleRestore(pot)}>
                    Restore
                  </Button>
                  {(movementCountByPot.get(pot.id) ?? 0) === 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openConfirm({ kind: 'delete-pot', pot })}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Activity" padded={false}>
        <SavingsActivity
          movements={movements}
          pots={pots}
          transactions={transactions}
          onUndo={(movement) => openConfirm({ kind: 'undo', movement })}
        />
      </Card>

      {/* ------------------------------------------------------------------ */}
      {/* Modals                                                             */}
      {/* ------------------------------------------------------------------ */}

      {modal?.kind === 'create-pot' && (
        <SavingsPotModal
          defaultKind={modal.potKind}
          onClose={() => setModal(null)}
          onCreate={handleCreatePot}
          onUpdate={handleUpdatePot}
        />
      )}
      {modal?.kind === 'edit-pot' && (
        <SavingsPotModal
          initial={modal.pot}
          onClose={() => setModal(null)}
          onCreate={handleCreatePot}
          onUpdate={handleUpdatePot}
        />
      )}
      {modal?.kind === 'deposit' && (
        <SavingsDepositModal
          pots={activePots}
          movements={movements}
          defaultPotId={modal.potId}
          onClose={() => setModal(null)}
          onSubmit={handleDeposit}
        />
      )}
      {modal?.kind === 'spend' && (
        <SavingsSpendModal
          pots={activePots}
          movements={movements}
          categories={settings.categories}
          accounts={settings.accounts}
          defaultPotId={modal.potId}
          onClose={() => setModal(null)}
          onSubmit={handleSpend}
        />
      )}
      {modal?.kind === 'transfer' && (
        <SavingsTransferModal
          pots={activePots}
          movements={movements}
          defaultFromPotId={modal.fromPotId}
          onClose={() => setModal(null)}
          onSubmit={handleTransfer}
        />
      )}
      {modal?.kind === 'adjust' && (
        <SavingsAdjustModal
          pots={activePots}
          movements={movements}
          defaultPotId={modal.potId}
          onClose={() => setModal(null)}
          onSubmit={handleAdjust}
        />
      )}
      {modal?.kind === 'move-leftover' && (
        <MoveLeftoverModal
          pots={activePots}
          movements={movements}
          stillToSave={summary.stillToSave}
          monthLabel={monthLabel}
          onClose={() => setModal(null)}
          onMove={handleMoveLeftover}
        />
      )}

      {confirmDialog && (
        <ConfirmDialog
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          tone={confirmDialog.tone}
          busy={confirmBusy}
          error={confirmError}
          onConfirm={() => void handleConfirm()}
          onCancel={() => {
            if (confirmBusy) return;
            setModal(null);
            setConfirmError(null);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Local pieces
// ---------------------------------------------------------------------------

function leftoverFootnote(s: SavingsPeriodSummary): string {
  if (s.leftToSave < 0 && s.movedToSavings > 0) {
    return `${fmtCurrency(s.movedToSavings)} moved to savings — ${fmtCurrency(Math.abs(s.leftToSave))} more than this month’s leftover.`;
  }
  if (s.leftover < 0) {
    return `Spending was ${fmtCurrency(Math.abs(s.leftover))} more than income this month, so there is no leftover to move.`;
  }
  if (s.stillToSave > 0) {
    return `${fmtCurrency(s.leftover)} leftover − ${fmtCurrency(s.movedToSavings)} moved to savings = ${fmtCurrency(s.stillToSave)} still to save.`;
  }
  if (s.movedToSavings > 0) {
    return 'All of this month’s leftover has been moved to savings.';
  }
  return 'No leftover to move for this month.';
}

function undoCopy(
  movement: SavingsMovement,
  potById: Map<string, SavingsPot>,
  movements: SavingsMovement[],
  transactions: { id: string; merchant: string }[],
): { title: string; confirmLabel: string; tone: 'danger'; message: ReactNode } {
  const potName = potById.get(movement.potId)?.name ?? 'that pot';
  const amount = fmtCurrency(Math.abs(movement.amount));

  if (movement.transferGroupId) {
    const group = movements.filter((m) => m.transferGroupId === movement.transferGroupId);
    const fromSide = group.find((m) => m.amount < 0) ?? (movement.amount < 0 ? movement : null);
    const toSide = group.find((m) => m.amount > 0) ?? (movement.amount > 0 ? movement : null);
    const fromName = fromSide ? (potById.get(fromSide.potId)?.name ?? 'savings pot') : 'savings pot';
    const toName = toSide ? (potById.get(toSide.potId)?.name ?? 'savings pot') : 'savings pot';
    return {
      title: 'Undo transfer?',
      confirmLabel: 'Undo transfer',
      tone: 'danger',
      message: (
        <p>
          Undo this transfer of <span className="font-medium text-ink">{amount}</span> from{' '}
          <span className="font-medium text-ink">{fromName}</span> to{' '}
          <span className="font-medium text-ink">{toName}</span>? Both sides of the transfer will be
          removed.
        </p>
      ),
    };
  }

  if (movement.transactionId) {
    const tx = transactions.find((t) => t.id === movement.transactionId);
    return {
      title: 'Undo savings expense?',
      confirmLabel: 'Undo expense',
      tone: 'danger',
      message: (
        <p>
          Undo this expense of <span className="font-medium text-ink">{amount}</span>
          {tx ? ` (${tx.merchant})` : ''}? The linked expense transaction will also be deleted and{' '}
          {amount} returns to <span className="font-medium text-ink">{potName}</span>.
        </p>
      ),
    };
  }

  if (movement.amount > 0) {
    return {
      title: 'Undo savings entry?',
      confirmLabel: 'Undo entry',
      tone: 'danger',
      message: (
        <p>
          Undo this {movement.kind === 'opening' ? 'opening balance' : 'entry'} of{' '}
          <span className="font-medium text-ink">{amount}</span>? {amount} will be removed from{' '}
          <span className="font-medium text-ink">{potName}</span>. This only works if the pot still
          has enough balance.
        </p>
      ),
    };
  }

  return {
    title: 'Undo adjustment?',
    confirmLabel: 'Undo adjustment',
    tone: 'danger',
    message: (
      <p>
        Undo this negative adjustment of <span className="font-medium text-ink">{amount}</span>?{' '}
        {amount} will be added back to <span className="font-medium text-ink">{potName}</span>.
      </p>
    ),
  };
}

function savingsKindLabel(kind: SavingsPotKind): string {
  return kind === 'permanent' ? 'permanent' : 'monthly';
}

function PotGroup({
  title,
  subtitle,
  total,
  pots,
  emptyPrompt,
  emptyPromptKind,
  onEmptyPrompt,
  balanceByPot,
  movementCountByPot,
  canTransfer,
  onAddMoney,
  onSpend,
  onTransfer,
  onAdjust,
  onEdit,
  onArchive,
  onDelete,
}: {
  title: string;
  subtitle: string;
  total: number;
  pots: SavingsPot[];
  emptyPrompt: string;
  emptyPromptKind: SavingsPotKind;
  onEmptyPrompt: () => void;
  balanceByPot: Map<string, number>;
  movementCountByPot: Map<string, number>;
  canTransfer: boolean;
  onAddMoney: (potId: string) => void;
  onSpend: (potId: string) => void;
  onTransfer: (potId: string) => void;
  onAdjust: (potId: string) => void;
  onEdit: (pot: SavingsPot) => void;
  onArchive: (pot: SavingsPot) => void;
  onDelete: (pot: SavingsPot) => void;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">{title}</h3>
          <p className="text-xs text-muted">{subtitle}</p>
        </div>
        <p className="text-sm font-semibold tabular-nums">{fmtCurrency(total)}</p>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {pots.map((pot) => (
          <SavingsPotCard
            key={pot.id}
            pot={pot}
            balance={balanceByPot.get(pot.id) ?? 0}
            movementCount={movementCountByPot.get(pot.id) ?? 0}
            canTransfer={canTransfer}
            onAddMoney={() => onAddMoney(pot.id)}
            onSpend={() => onSpend(pot.id)}
            onTransfer={() => onTransfer(pot.id)}
            onAdjust={() => onAdjust(pot.id)}
            onEdit={() => onEdit(pot)}
            onArchive={() => onArchive(pot)}
            onDelete={() => onDelete(pot)}
          />
        ))}
        {pots.length === 0 && (
          <button
            type="button"
            onClick={onEmptyPrompt}
            className="flex min-h-[128px] flex-col items-center justify-center gap-2 rounded-card border border-dashed border-border bg-surface/60 p-5 text-sm font-medium text-muted transition-colors hover:border-accent hover:text-accent"
            aria-label={`Create a ${savingsKindLabel(emptyPromptKind)} savings pot`}
          >
            <Plus className="size-5" aria-hidden />
            {emptyPrompt}
          </button>
        )}
      </div>
    </section>
  );
}

function SavingsStatCard({
  icon: Icon,
  tone,
  label,
  value,
  sub,
}: {
  icon: LucideIcon;
  tone: 'accent' | 'info' | 'positive';
  label: string;
  value: string;
  sub: string;
}) {
  const toneClass = {
    accent: 'bg-accent-soft text-accent',
    info: 'bg-info-soft text-info',
    positive: 'bg-positive-soft text-positive',
  }[tone];
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted">{label}</p>
          <p className="mt-1 break-words text-2xl font-semibold tabular-nums">{value}</p>
        </div>
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${toneClass}`}>
          <Icon className="size-5" aria-hidden />
        </span>
      </div>
      <div className="mt-4 border-t border-border pt-3">
        <p className="text-xs text-muted">{sub}</p>
      </div>
    </Card>
  );
}

function LeftoverMetric({
  label,
  value,
  tone = 'ink',
  hint,
}: {
  label: string;
  value: string;
  tone?: 'ink' | 'positive' | 'danger' | 'accent';
  hint?: string;
}) {
  const toneClass = {
    ink: 'text-ink',
    positive: 'text-positive',
    danger: 'text-danger',
    accent: 'text-accent',
  }[tone];
  return (
    <div className="rounded-xl border border-border bg-canvas px-4 py-3">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={`mt-1 break-words text-lg font-semibold tabular-nums ${toneClass}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}
