// A Select with a "＋ New…" option: choosing it swaps to a small text field
// so a category/account can be created as part of saving an entry — no
// Settings trip. The parent owns persistence: `onCreate` adds the name to
// the right settings list (reading fresh state), then the component reports
// the name back through `onChange` so the form uses it immediately.
import { useState } from 'react';
import { Button, Input, InlineError, Select } from '../ui';

/** Sentinel value the parent's form state briefly holds while the create
 * field is open. Parents must treat it as "no selection" in their save
 * validation — `isCreateSentinel(v)` is the one-liner guard. */
export const CREATE_SENTINEL = '__create__';

export function isCreateSentinel(value: string): boolean {
  return value === CREATE_SENTINEL;
}

export function CreatableSelect({
  value,
  onChange,
  options,
  createLabel,
  onCreate,
  ariaLabel,
  emptyOptionLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  options: string[];
  /** Option label for the create affordance, e.g. "＋ New category…". */
  createLabel: string;
  /** Persists the new name (parent's job). Resolves on success, throws on failure. */
  onCreate: (name: string) => Promise<void>;
  ariaLabel?: string;
  /** Optional label for an explicit empty value (e.g. "No account"). */
  emptyOptionLabel?: string;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate() {
    const name = draft.trim();
    if (!name) return setError('Enter a name.');
    if (options.some((o) => o.toLowerCase() === name.toLowerCase())) {
      // Already exists — just select it instead of creating a duplicate.
      onChange(name);
      setDraft('');
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(name);
      onChange(name);
      setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (value === CREATE_SENTINEL) {
    return (
      <div className="space-y-2">
        <Input
          value={draft}
          disabled={busy}
          autoFocus
          aria-label={`${createLabel} name`}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleCreate();
            }
          }}
          placeholder="Name"
        />
        <div className="flex gap-2">
          <Button size="sm" onClick={() => void handleCreate()} loading={busy} disabled={!draft.trim()}>
            Create
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              onChange('');
              setDraft('');
              setError(null);
            }}
          >
            Cancel
          </Button>
        </div>
        <InlineError message={error} />
      </div>
    );
  }

  return (
    <Select
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value === CREATE_SENTINEL ? CREATE_SENTINEL : e.target.value)}
    >
      {emptyOptionLabel !== undefined && (
        <option value="">{emptyOptionLabel}</option>
      )}
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
      <option value={CREATE_SENTINEL}>{createLabel}</option>
    </Select>
  );
}
