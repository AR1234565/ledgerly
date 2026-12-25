// Settings section for subscription auto-add: the master toggle, the AI
// classifier toggle, and the editable known-subscription registry. Writes use
// the same discipline as the Recurring/Subscriptions pages — full-list
// replacement with a FRESH read at dispatch time (useStore.getState()), so
// two changes in flight cannot silently drop each other.
import { Plus, Radar, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Cadence, Settings, SubscriptionRegistryEntry } from '../../../shared/types';
import { useStore } from '../../store';
import { Button, Card, InlineError } from '../ui';
import { Toggle } from './Toggle';

const CADENCE_OPTIONS: { value: Cadence; label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Biweekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'annual', label: 'Annual' },
];

function cadenceLabel(cadence: Cadence): string {
  return CADENCE_OPTIONS.find((o) => o.value === cadence)?.label ?? cadence;
}

export function SubscriptionAutoSection({ settings }: { settings: Settings }) {
  const updatePreferences = useStore((s) => s.updatePreferences);
  const toast = useStore((s) => s.toast);
  const aiProvider = settings.aiProvider;

  const [newName, setNewName] = useState('');
  const [newCadence, setNewCadence] = useState<Cadence>('monthly');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registry = settings.subscriptionRegistry;
  const aiReady = aiProvider !== 'off' && aiProvider !== 'sarvam';

  async function persistRegistry(next: SubscriptionRegistryEntry[]) {
    setBusy(true);
    setError(null);
    try {
      await updatePreferences({ subscriptionRegistry: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleMaster(next: boolean) {
    try {
      await updatePreferences({ subscriptionAutoDetect: next });
      toast(
        'success',
        next
          ? 'Subscription auto-add is on. Detected subscriptions are added with an Undo toast.'
          : 'Subscription auto-add is off. Suggestions stay on the Subscriptions page.',
      );
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not save.');
    }
  }

  async function handleToggleAi(next: boolean) {
    try {
      await updatePreferences({ subscriptionAiDetect: next });
      toast(
        'success',
        next
          ? 'AI merchant classification is on. Each unknown merchant is asked about once, then remembered.'
          : 'AI merchant classification is off. Only the pattern engine and your registry auto-add.',
      );
    } catch (e) {
      toast('error', e instanceof Error ? e.message : 'Could not save.');
    }
  }

  async function handleAdd() {
    const name = newName.trim();
    if (!name) return setError('Enter a merchant name to add.');
    if (name.length > 80) return setError('Merchant name must be 80 characters or fewer.');
    if (registry.some((e) => e.name.toLowerCase() === name.toLowerCase())) {
      return setError('That merchant is already in the registry.');
    }
    await persistRegistry([...registry, { name, cadence: newCadence }]);
    setNewName('');
    setNewCadence('monthly');
  }

  async function handleRemove(entry: SubscriptionRegistryEntry) {
    await persistRegistry(registry.filter((e) => e !== entry));
  }

  return (
    <Card title="Auto-detected subscriptions">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Radar className="size-5" aria-hidden />
        </span>
        <p className="text-sm text-muted">
          When a payment looks like a subscription — it matches this registry, or it repeats on a
          stable schedule — Ledgerly adds it to Subscriptions automatically and shows an Undo toast.
          Lower-confidence patterns stay as suggestions on the Subscriptions page.
        </p>
      </div>

      <div className="mt-4 divide-y divide-border rounded-xl border border-border">
        <div className="flex items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">Auto-add subscriptions</p>
            <p className="mt-0.5 text-xs text-muted">
              Registry matches and high-confidence repeating payments are added for you.
            </p>
          </div>
          <Toggle
            checked={settings.subscriptionAutoDetect}
            onChange={(next) => void handleToggleMaster(next)}
            label="Auto-add subscriptions"
          />
        </div>
        <div className="flex items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">Use AI for unknown merchants</p>
            <p className="mt-0.5 text-xs text-muted">
              {aiReady
                ? 'Your AI provider classifies merchants it has never seen, once each, and remembers the answer.'
                : 'Needs an AI provider (Settings → AI). Without one, only the registry and repeating payments auto-add.'}
            </p>
          </div>
          <Toggle
            checked={settings.subscriptionAiDetect}
            onChange={(next) => void handleToggleAi(next)}
            label="Use AI for unknown merchants"
          />
        </div>
      </div>

      <div className="mt-4">
        <p className="text-sm font-medium">Known subscriptions</p>
        <p className="mt-0.5 text-xs text-muted">
          A first-time payment matching a name below is added immediately with that cadence. Remove
          entries that misfire for your spending.
        </p>
      </div>

      {registry.length > 0 ? (
        <ul className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {registry.map((entry) => (
            <li key={entry.name} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{entry.name}</p>
                <p className="text-xs text-muted">{cadenceLabel(entry.cadence)}</p>
              </div>
              <button
                type="button"
                aria-label={`Remove ${entry.name} from the registry`}
                onClick={() => void handleRemove(entry)}
                disabled={busy}
                className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-danger-soft hover:text-danger disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted">
          The registry is empty — add the merchants you want caught on their first payment.
        </p>
      )}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleAdd();
            }
          }}
          placeholder="Merchant name, e.g. Netflix"
          maxLength={80}
          aria-label="Merchant name to add to the registry"
          className="h-11 flex-1 rounded-xl border border-border bg-surface px-3 text-sm text-ink placeholder:text-muted focus:outline-2 focus:outline-accent"
        />
        <select
          value={newCadence}
          onChange={(e) => setNewCadence(e.target.value as Cadence)}
          aria-label="Default cadence for the new registry entry"
          className="h-11 rounded-xl border border-border bg-surface px-3 text-sm text-ink focus:outline-2 focus:outline-accent"
        >
          {CADENCE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Button onClick={() => void handleAdd()} disabled={busy || !newName.trim()}>
          <Plus className="size-4" aria-hidden />
          Add
        </Button>
      </div>

      <InlineError message={error} />
    </Card>
  );
}
