// Reusable "add by name / remove with confirmation" list — Settings §16.2 uses
// three of these (categories, tags, accounts) with identical rules: trim,
// case-insensitive duplicate prevention, optional guard against removing the
// last item, removal never touches historical transaction labels.
//
// Optional bills-mode upgrades: `usage` shows a per-item transaction count and
// sorts most-used first (so you can see what's safe to remove), and `onRename`
// adds a pencil per chip that renames EVERYWHERE — history included — through
// the server's atomic rename (see POST /api/rename).
//
// Add, remove and rename all rewrite the same list, so two of them in flight
// together would race (whichever response lands last silently reverts the
// other). The caller (Settings.tsx) reads fresh state at dispatch time to
// build each payload; this component additionally disables every mutation
// control here while `busy` is true, so the write paths can never overlap.
import { Pencil, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Button, Field, InlineError, Input } from '../ui';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from '../ui';

export function ManagedListSection({
  title,
  itemLabel,
  items,
  onAdd,
  onRemove,
  blockRemove,
  usage,
  onRename,
}: {
  title: string;
  itemLabel: string;
  items: string[];
  onAdd: (name: string) => Promise<void>;
  onRemove: (name: string) => Promise<void>;
  /** Return a reason string to block removal (e.g. "last category"), or null to allow it. */
  blockRemove?: (name: string) => string | null;
  /** Transaction count per item — shown on the chip and used to sort
   *  most-used first. Omit for lists with no usage concept (tags). */
  usage?: (name: string) => number;
  /** Provide to enable rename-everywhere on this list (categories/accounts). */
  onRename?: (from: string, to: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [renameFrom, setRenameFrom] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const busy = adding || removing || renaming;

  const shown = usage
    ? [...items].sort((a, b) => usage(b) - usage(a) || a.localeCompare(b))
    : items;

  async function handleAdd() {
    const trimmed = draft.trim();
    if (!trimmed) {
      setAddError(`Enter a ${itemLabel} name.`);
      return;
    }
    if (items.some((i) => i.toLowerCase() === trimmed.toLowerCase())) {
      setAddError(`"${trimmed}" already exists.`);
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await onAdd(trimmed);
      setDraft('');
    } catch (e) {
      setAddError(e instanceof Error ? e.message : `Could not add that ${itemLabel}.`);
    } finally {
      setAdding(false);
    }
  }

  async function confirmRemove() {
    if (!pendingRemove) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await onRemove(pendingRemove);
      setPendingRemove(null);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : `Could not remove that ${itemLabel}.`);
    } finally {
      setRemoving(false);
    }
  }

  function openRename(name: string) {
    setRenameFrom(name);
    setRenameTo(name);
    setRenameError(null);
  }

  async function confirmRename() {
    if (!renameFrom) return;
    const to = renameTo.trim();
    if (!to) return setRenameError('Enter a new name.');
    if (to === renameFrom) {
      setRenameFrom(null);
      return;
    }
    setRenaming(true);
    setRenameError(null);
    try {
      await onRename!(renameFrom, to);
      setRenameFrom(null);
    } catch (e) {
      setRenameError(e instanceof Error ? e.message : 'Could not rename. Try again.');
    } finally {
      setRenaming(false);
    }
  }

  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-3 flex flex-wrap gap-2">
        {shown.length === 0 && <p className="text-sm text-muted">None yet.</p>}
        {shown.map((item) => {
          const blocked = blockRemove?.(item) ?? null;
          const count = usage?.(item);
          return (
            <span
              key={item}
              title={blocked ?? undefined}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-canvas py-1.5 pl-3 pr-1.5 text-sm"
            >
              {item}
              {usage && (
                <span className="text-xs text-muted" title={`${count} transaction${count === 1 ? '' : 's'} use this ${itemLabel}`}>
                  · {count}
                </span>
              )}
              {onRename && (
                <button
                  type="button"
                  aria-label={`Rename ${item}`}
                  title="Rename everywhere, history included"
                  disabled={busy}
                  onClick={() => openRename(item)}
                  className="-m-1 flex size-9 items-center justify-center rounded-full p-2 text-muted hover:bg-accent-soft hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Pencil className="size-3.5" aria-hidden />
                </button>
              )}
              <button
                type="button"
                aria-label={blocked ? `Cannot remove ${item}: ${blocked}` : `Remove ${item}`}
                disabled={!!blocked || busy}
                onClick={() => setPendingRemove(item)}
                // Padding + negative margin grows the tap target to ~44px
                // without growing the chip's visual footprint.
                className="-m-2.5 flex size-11 items-center justify-center rounded-full p-2.5 text-muted hover:bg-danger-soft hover:text-danger disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </span>
          );
        })}
      </div>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void handleAdd();
        }}
      >
        <Field label={`Add a ${itemLabel}`}>
          <Input
            value={draft}
            disabled={busy}
            onChange={(e) => {
              setDraft(e.target.value);
              if (addError) setAddError(null);
            }}
            placeholder={`New ${itemLabel} name`}
            aria-label={`New ${itemLabel} name`}
          />
        </Field>
        <div className="flex items-end">
          <Button type="submit" variant="ghost" loading={adding} disabled={busy} aria-label={`Add ${itemLabel}`}>
            <Plus className="size-4" aria-hidden />
            Add
          </Button>
        </div>
      </form>
      <InlineError message={addError} />

      {pendingRemove && (
        <ConfirmDialog
          title={`Remove "${pendingRemove}"?`}
          message={
            <p>
              This removes it from future {itemLabel} pickers. Historical transactions keep their
              existing label — nothing already saved changes.
            </p>
          }
          confirmLabel="Remove"
          busy={busy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            setPendingRemove(null);
            setRemoveError(null);
          }}
        />
      )}

      {renameFrom && (
        <Modal
          title={`Rename "${renameFrom}"?`}
          onClose={() => {
            if (!renaming) setRenameFrom(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRenameFrom(null)} disabled={renaming}>
                Cancel
              </Button>
              <Button onClick={() => void confirmRename()} loading={renaming}>
                Rename everywhere
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Renames the {itemLabel} and every transaction that uses it — budgets, rules and
              recurring items follow along. Historical records stay consistent; nothing is
              relabeled by hand.
            </p>
            <Field label={`New ${itemLabel} name`}>
              <Input
                value={renameTo}
                disabled={renaming}
                autoFocus
                onChange={(e) => {
                  setRenameTo(e.target.value);
                  if (renameError) setRenameError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void confirmRename();
                  }
                }}
              />
            </Field>
            <InlineError message={renameError} />
          </div>
        </Modal>
      )}
    </div>
  );
}
