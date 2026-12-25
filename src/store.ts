import { create } from 'zustand';
import { api, type BriefingPreview } from './api';
import {
  DEFAULT_USD_PKR_RATE,
  getBaseCurrency,
  setActiveCurrency,
  setUsdRate as applyUsdRate,
  setUsdView as applyUsdDisplay,
} from '../shared/format';
import { normalizeMerchant, patternKey } from '../shared/detection';
import { sortSavingsMovements } from '../shared/savings';
import {
  defaultSettings,
  type BatchInsertResult,
  type DocumentMeta,
  type ExtractionResult,
  type InboxEmail,
  type MerchantAnswerInput,
  type MerchantQuestion,
  type PatchTxInput,
  type Period,
  type PreferencesUpdate,
  type Rule,
  type RuleSuggestion,
  type SavingsAdjustInput,
  type SavingsDepositInput,
  type SavingsMovement,
  type SavingsMovementDeleteResult,
  type SavingsPot,
  type SavingsPotCreateResult,
  type SavingsPotInput,
  type SavingsPotPatch,
  type SavingsSpendInput,
  type SavingsSpendResult,
  type SavingsTransferInput,
  type Settings,
  type StatementConfirmInput,
  type Subscription,
  type StatementExtraction,
  type StatementPreflight,
  type StatementJobStatus,
  type Tag,
  type Transaction,
  type TxInput,
  type UploadResult,
} from '../shared/types';

export type ModalKind = 'add-entry' | 'import' | 'drive-sync' | null;

export interface Toast {
  id: number;
  kind: 'success' | 'error';
  message: string;
  /** Optional inline action (e.g. "Undo" on an auto-added subscription). */
  action?: { label: string; run: () => void };
}

// ---------------------------------------------------------------------------
// Display-only USD view. Everything is stored in PKR (settings.currency); the
// PKR / USD header switch only changes how amounts are formatted. The mode,
// last live rate and optional manual override are per-browser preferences, so
// they live in localStorage rather than the shared D1 ledger.
// ---------------------------------------------------------------------------

const USD_STORAGE_KEY = 'ledgerly.usd-display.v1';
export const USD_RATE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

interface StoredUsdPrefs {
  view: boolean;
  manualRate: number | null;
  cachedRate: number | null;
  cachedAt: string | null;
}

function storedRate(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function loadStoredUsd(): StoredUsdPrefs {
  const empty: StoredUsdPrefs = { view: false, manualRate: null, cachedRate: null, cachedAt: null };
  if (typeof localStorage === 'undefined') return empty;
  try {
    const raw = localStorage.getItem(USD_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<StoredUsdPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      view: parsed.view === true,
      manualRate: storedRate(parsed.manualRate),
      cachedRate: storedRate(parsed.cachedRate),
      cachedAt: typeof parsed.cachedAt === 'string' ? parsed.cachedAt : null,
    };
  } catch {
    return empty;
  }
}

function saveStoredUsd(prefs: StoredUsdPrefs): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(USD_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage full/blocked — the in-memory preference still works */
  }
}

const initialUsd = loadStoredUsd();

/** Effective PKR-per-USD rate: manual override → live/cached → built-in fallback. */
export function effectiveUsdRate(
  manualRate: number | null,
  cachedRate: number | null,
): number {
  return manualRate ?? cachedRate ?? DEFAULT_USD_PKR_RATE;
}

export type UsdRateSource = 'manual' | 'live' | 'fallback';

const initialUsdRate = effectiveUsdRate(initialUsd.manualRate, initialUsd.cachedRate);
applyUsdRate(initialUsdRate);
applyUsdDisplay(initialUsd.view, initialUsdRate);

/** Persist the per-browser USD display preferences and keep format helpers in sync. */
function syncUsdDisplay(
  fields: Pick<AppStore, 'usdView' | 'manualUsdRate' | 'cachedUsdRate'>,
  cachedAt: string | null,
): void {
  const rate = effectiveUsdRate(fields.manualUsdRate, fields.cachedUsdRate);
  applyUsdRate(rate);
  applyUsdDisplay(fields.usdView, rate);
  saveStoredUsd({
    view: fields.usdView,
    manualRate: fields.manualUsdRate,
    cachedRate: fields.cachedUsdRate,
    cachedAt,
  });
}

/** Every settings payload flows through here so display formatting follows settings.currency. */
function applySettings(s: Settings): Settings {
  setActiveCurrency(s.currency);
  return s;
}

/** Canonical ordering everywhere: newest first. Matches the server's ORDER BY. */
export function sortTransactions(txs: Transaction[]): Transaction[] {
  return [...txs].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );
}

interface AppStore {
  loaded: boolean;
  loadError: string | null;
  transactions: Transaction[];
  tags: Tag[];
  rules: Rule[];
  settings: Settings;
  documents: DocumentMeta[];
  extractions: ExtractionResult[];
  statements: StatementExtraction[];
  ruleSuggestions: RuleSuggestion[];
  merchantQuestions: MerchantQuestion[];
  inboxEmails: InboxEmail[];
  /** Savings pots (permanent + monthly, including archived). */
  savingsPots: SavingsPot[];
  /** Savings movement ledger, newest first. */
  savingsMovements: SavingsMovement[];
  activeModal: ModalKind;
  toasts: Toast[];
  /** Build id the server last reported (version-skew detection, shared/version.ts);
   * null = unknown (older server, or nothing fetched yet) — never guess a
   * mismatch. Set from every /api/state response (load + refreshQuiet), so a
   * rollback to this tab's own build honestly clears any banner. */
  serverBuildId: string | null;

  /** Display-only USD switch (base currency stays PKR; stored amounts untouched). */
  usdView: boolean;
  /** User-entered PKR-per-USD override, or null when using the live rate. */
  manualUsdRate: number | null;
  /** Last live/cached PKR-per-USD rate, or null before the first successful fetch. */
  cachedUsdRate: number | null;
  /** When cachedUsdRate was fetched (ISO timestamp), or null. */
  usdRateUpdatedAt: string | null;
  usdRateRefreshing: boolean;

  load(): Promise<void>;
  toast(kind: Toast['kind'], message: string, action?: Toast['action']): void;
  dismissToast(id: number): void;
  openModal(m: Exclude<ModalKind, null>): void;
  closeModal(): void;

  /** Optimistic with rollback + error toast on failure (spec §6.1.5). */
  setPeriod(p: Period): Promise<void>;
  /** Partial update; server merges only the provided groups. Throws ApiError for inline handling. */
  updatePreferences(update: PreferencesUpdate): Promise<void>;
  /** Rename a category/account everywhere — history included. Throws ApiError
   *  for inline handling (e.g. collision with an existing name). */
  renameLabel(type: 'category' | 'account', from: string, to: string): Promise<void>;
  /** Switch the whole app between PKR display and display-only USD. */
  setUsdView(enabled: boolean): void;
  toggleUsdView(): void;
  /** Fetch the live rate (skipped when fresh unless `force`). Returns success. */
  refreshUsdRate(force?: boolean): Promise<boolean>;
  /** Save or clear (null) the manual PKR-per-USD override. */
  setManualUsdRate(rate: number | null): Promise<void>;
  addTransactions(inputs: TxInput[]): Promise<BatchInsertResult>;
  patchTransaction(id: string, patch: PatchTxInput): Promise<void>;
  deleteTransaction(id: string): Promise<void>;
  createSavingsPot(input: SavingsPotInput): Promise<SavingsPotCreateResult>;
  updateSavingsPot(id: string, patch: SavingsPotPatch): Promise<SavingsPot>;
  deleteSavingsPot(id: string): Promise<void>;
  savingsDeposit(input: SavingsDepositInput): Promise<SavingsMovement>;
  savingsSpend(input: SavingsSpendInput): Promise<SavingsSpendResult>;
  savingsTransfer(input: SavingsTransferInput): Promise<SavingsMovement[]>;
  savingsAdjust(input: SavingsAdjustInput): Promise<SavingsMovement>;
  deleteSavingsMovement(id: string): Promise<SavingsMovementDeleteResult>;
  /** Toast about subscriptions the server auto-added from a just-saved
   * payment, with an Undo that removes them and dismisses their patterns. */
  notifyAutoAdded(items?: Subscription[]): void;
  uploadDocuments(files: File[]): Promise<UploadResult>;
  wipeAll(): Promise<void>;
  /** Run AI extraction on a document; throws ApiError for inline handling. */
  extractDocument(id: string): Promise<ExtractionResult>;
  /** Confirm a (possibly edited) extraction → creates the transaction. */
  confirmExtraction(id: string, input: TxInput): Promise<BatchInsertResult>;
  dismissExtraction(id: string): Promise<void>;
  /** Pages/batches/cost a statement read will involve; throws ApiError. */
  statementPreflight(id: string): Promise<StatementPreflight>;
  /** Read a PDF statement into proposed rows; inserts nothing. */
  extractStatement(id: string): Promise<StatementExtraction>;
  /** Store a statement result produced outside the plain extract call — the
   * browser-pages flow (sprint 16) finalizes server-side and hands the
   * settled job here for the same upsert extractStatement performs. */
  applyStatement(result: StatementExtraction): void;
  /** Import the user-selected (possibly edited) rows. */
  confirmStatementRows(id: string, input: StatementConfirmInput): Promise<BatchInsertResult>;
  dismissStatement(id: string): Promise<void>;
  /** Turn a learned suggestion into a rule; updates the rules list. */
  acceptRuleSuggestion(s: RuleSuggestion): Promise<void>;
  /** Suppress a suggestion permanently for this merchant/category pair. */
  dismissRuleSuggestion(s: RuleSuggestion): Promise<void>;
  /** Answer a "Getting to know you" question: updates rules, advances the
   * queue locally, then refreshes from the source of truth. */
  answerMerchantQuestion(
    q: MerchantQuestion,
    input: MerchantAnswerInput,
  ): Promise<{ rules: Rule[]; recategorized: number }>;
  /** Skip a question — suppressed permanently for this merchant. */
  dismissMerchantQuestion(q: MerchantQuestion): Promise<void>;
  /** Confirm a mail-in proposal → creates the transaction. */
  confirmInboxEmail(id: string, input: TxInput): Promise<BatchInsertResult>;
  dismissInboxEmail(id: string): Promise<void>;
  /** Compute today's briefing server-side; throws ApiError for inline handling. */
  previewBriefing(): Promise<BriefingPreview>;
  /** Deliver today's briefing over WhatsApp; refreshes lastBriefingSentAt. */
  sendBriefing(): Promise<{ ok: true; sentTo: string }>;
  /** Internal: background refresh that never clobbers UI on failure. */
  refreshQuiet(): Promise<void>;
}

/** Upsert an extraction row by documentId. */
function upsertExtraction(list: ExtractionResult[], next: ExtractionResult): ExtractionResult[] {
  const rest = list.filter((e) => e.documentId !== next.documentId);
  return [...rest, next];
}

const REVIEWABLE_STATEMENT_STATUSES: StatementJobStatus[] = ['pending', 'suggested', 'partial'];

/**
 * Merges a fresh /api/state statements payload against the current local
 * list. /api/state only carries rows for the newest 10 reviewable jobs — a
 * refreshQuiet fired while a job is mid-triage can legitimately return that
 * job as { status: 'suggested', rows: [], rowCount > 0 } once a newer job
 * pushes it out of that window. A naive replace would then prune every
 * in-progress draft in the review modal (edits destroyed, silently).
 *
 * When the server elides rows this way (reviewable status, empty rows, but
 * a real rowCount) AND the local copy still has rows for that document,
 * keep the local rows — the server didn't delete them, it just didn't
 * re-send them. Every other case takes the incoming payload as-is: a
 * settled status (confirmed/dismissed/failed) always wins, since that's how
 * post-confirm pruning actually removes rows from the review table; a
 * genuinely empty new job (rowCount 0) has nothing to preserve; and a
 * non-elided reviewable job (incoming actually has rows) is simply fresher.
 */
export function mergeStatements(
  local: StatementExtraction[],
  incoming: StatementExtraction[],
): StatementExtraction[] {
  return incoming.map((next) => {
    const elided =
      REVIEWABLE_STATEMENT_STATUSES.includes(next.status) && next.rows.length === 0 && next.rowCount > 0;
    if (!elided) return next;
    const prevLocal = local.find((s) => s.documentId === next.documentId);
    return prevLocal && prevLocal.rows.length > 0 ? { ...next, rows: prevLocal.rows } : next;
  });
}

let toastSeq = 1;

export const useStore = create<AppStore>((set, get) => ({
  loaded: false,
  loadError: null,
  transactions: [],
  tags: [],
  rules: [],
  settings: defaultSettings(),
  documents: [],
  extractions: [],
  statements: [],
  ruleSuggestions: [],
  merchantQuestions: [],
  inboxEmails: [],
  savingsPots: [],
  savingsMovements: [],
  activeModal: null,
  toasts: [],
  serverBuildId: null,
  usdView: initialUsd.view,
  manualUsdRate: initialUsd.manualRate,
  cachedUsdRate: initialUsd.cachedRate,
  usdRateUpdatedAt: initialUsd.cachedAt,
  usdRateRefreshing: false,

  async load() {
    set({ loadError: null });
    try {
      const s = await api.getState();
      set((st) => ({
        loaded: true,
        transactions: sortTransactions(s.transactions),
        tags: s.tags,
        rules: s.rules,
        settings: applySettings(s.settings),
        documents: s.documents,
        extractions: s.extractions ?? [],
        statements: mergeStatements(st.statements, s.statements ?? []),
        ruleSuggestions: s.ruleSuggestions ?? [],
        merchantQuestions: s.merchantQuestions ?? [],
        inboxEmails: s.inboxEmails ?? [],
        savingsPots: s.savingsPots ?? [],
        savingsMovements: sortSavingsMovements(s.savingsMovements ?? []),
        serverBuildId: s.buildId ?? null,
      }));
    } catch (e) {
      set({ loadError: e instanceof Error ? e.message : 'Failed to load your data.' });
    }
  },

  toast(kind, message, action) {
    const id = toastSeq++;
    set((st) => ({ toasts: [...st.toasts, { id, kind, message, action }] }));
    // An actionable toast needs time to be acted on; a plain notice stays short.
    setTimeout(() => get().dismissToast(id), action ? 9000 : 5000);
  },

  dismissToast(id) {
    set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) }));
  },

  openModal(m) {
    set({ activeModal: m });
  },

  closeModal() {
    set({ activeModal: null });
  },

  async setPeriod(p) {
    const prev = get().settings.selectedPeriod;
    if (p === prev) return;
    set((st) => ({ settings: { ...st.settings, selectedPeriod: p } }));
    try {
      const res = await api.putPreferences({ selectedPeriod: p });
      set({ settings: applySettings(res.settings) });
    } catch (e) {
      set((st) => ({ settings: { ...st.settings, selectedPeriod: prev } }));
      get().toast('error', e instanceof Error ? e.message : 'Could not save the period.');
    }
  },

  async updatePreferences(update) {
    const res = await api.putPreferences(update);
    set({ settings: applySettings(res.settings), tags: res.tags, rules: res.rules });
  },

  async renameLabel(type, from, to) {
    const res = await api.renameLabel(type, from, to);
    // The server already rewrote every transaction row; mirror it locally so
    // the lists, filters and rows update before the next refreshQuiet lands.
    set((st) => ({
      settings: applySettings(res.settings),
      tags: res.tags,
      rules: res.rules,
      transactions: st.transactions.map((t) =>
        (type === 'category' ? t.category : t.account) === from
          ? type === 'category'
            ? { ...t, category: to }
            : { ...t, account: to }
          : t,
      ),
    }));
    void get().refreshQuiet();
  },

  setUsdView(enabled) {
    if (enabled && getBaseCurrency() !== 'PKR') {
      get().toast('error', 'USD view is available when the base currency is PKR.');
      return;
    }
    const st = get();
    const next = {
      usdView: enabled,
      manualUsdRate: st.manualUsdRate,
      cachedUsdRate: st.cachedUsdRate,
    };
    syncUsdDisplay(next, st.usdRateUpdatedAt);
    set({ usdView: enabled });
    if (enabled) void get().refreshUsdRate();
  },

  toggleUsdView() {
    get().setUsdView(!get().usdView);
  },

  async refreshUsdRate(force = false) {
    const st = get();
    if (st.usdRateRefreshing) return false;
    const updatedAtMs = st.usdRateUpdatedAt ? Date.parse(st.usdRateUpdatedAt) : NaN;
    const fresh =
      st.cachedUsdRate !== null &&
      Number.isFinite(updatedAtMs) &&
      Date.now() - updatedAtMs < USD_RATE_MAX_AGE_MS;
    if (!force && fresh) return true;

    set({ usdRateRefreshing: true });
    try {
      const res = await api.getExchangeRate();
      if (!Number.isFinite(res.rate) || res.rate <= 0) throw new Error('Invalid exchange rate');
      const cur = get();
      const next = {
        usdView: cur.usdView,
        manualUsdRate: cur.manualUsdRate,
        cachedUsdRate: res.rate,
      };
      syncUsdDisplay(next, res.fetchedAt);
      set({ cachedUsdRate: res.rate, usdRateUpdatedAt: res.fetchedAt, usdRateRefreshing: false });
      return true;
    } catch {
      set({ usdRateRefreshing: false });
      return false;
    }
  },

  async setManualUsdRate(rate) {
    if (rate !== null && (!Number.isFinite(rate) || rate <= 0)) {
      throw new Error('Enter a USD/PKR rate greater than 0.');
    }
    const st = get();
    const next = {
      usdView: st.usdView,
      manualUsdRate: rate,
      cachedUsdRate: st.cachedUsdRate,
    };
    syncUsdDisplay(next, st.usdRateUpdatedAt);
    set({ manualUsdRate: rate });
    // Clearing the override should immediately re-fetch a live rate.
    if (rate === null) await get().refreshUsdRate(true);
  },

  async addTransactions(inputs) {
    const res = await api.addTransactions(inputs);
    if (res.insertedRows.length > 0) {
      set((st) => ({
        transactions: sortTransactions([...st.transactions, ...res.insertedRows]),
      }));
      // New tags may have been registered server-side (e.g. from an entry form)
      void get().refreshQuiet();
    }
    get().notifyAutoAdded(res.autoAdded);
    return res;
  },

  async patchTransaction(id, patch) {
    const row = await api.patchTransaction(id, patch);
    set((st) => ({
      transactions: st.transactions.map((t) => (t.id === id ? row : t)),
    }));
  },

  async deleteTransaction(id) {
    await api.deleteTransaction(id);
    set((st) => ({
      transactions: st.transactions.filter((t) => t.id !== id),
      // A savings-funded expense's withdrawal is removed atomically server-side;
      // mirror that locally so the pot balance updates immediately.
      savingsMovements: st.savingsMovements.filter((m) => m.transactionId !== id),
    }));
  },

  async createSavingsPot(input) {
    const res = await api.createSavingsPot(input);
    set((st) => ({
      savingsPots: [...st.savingsPots.filter((p) => p.id !== res.pot.id), res.pot],
      savingsMovements: sortSavingsMovements([
        ...st.savingsMovements.filter((m) => !res.movements.some((x) => x.id === m.id)),
        ...res.movements,
      ]),
    }));
    void get().refreshQuiet();
    return res;
  },

  async updateSavingsPot(id, patch) {
    const { pot } = await api.updateSavingsPot(id, patch);
    set((st) => ({
      savingsPots: st.savingsPots.map((p) => (p.id === id ? pot : p)),
    }));
    void get().refreshQuiet();
    return pot;
  },

  async deleteSavingsPot(id) {
    await api.deleteSavingsPot(id);
    set((st) => ({
      savingsPots: st.savingsPots.filter((p) => p.id !== id),
      savingsMovements: st.savingsMovements.filter((m) => m.potId !== id),
    }));
    void get().refreshQuiet();
  },

  async savingsDeposit(input) {
    const { movement } = await api.savingsDeposit(input);
    set((st) => ({
      savingsMovements: sortSavingsMovements([...st.savingsMovements, movement]),
    }));
    // Await the sync so a split "Move to savings" loop never has overlapping
    // refreshes where an earlier response can overwrite a later deposit.
    await get().refreshQuiet();
    return movement;
  },

  async savingsSpend(input) {
    const res = await api.savingsSpend(input);
    set((st) => ({
      transactions: sortTransactions([...st.transactions, res.transaction]),
      savingsMovements: sortSavingsMovements([...st.savingsMovements, res.movement]),
    }));
    void get().refreshQuiet();
    get().notifyAutoAdded(res.autoAdded);
    return res;
  },

  async savingsTransfer(input) {
    const { movements } = await api.savingsTransfer(input);
    set((st) => ({
      savingsMovements: sortSavingsMovements([...st.savingsMovements, ...movements]),
    }));
    void get().refreshQuiet();
    return movements;
  },

  async savingsAdjust(input) {
    const { movement } = await api.savingsAdjust(input);
    set((st) => ({
      savingsMovements: sortSavingsMovements([...st.savingsMovements, movement]),
    }));
    void get().refreshQuiet();
    return movement;
  },

  async deleteSavingsMovement(id) {
    const target = get().savingsMovements.find((m) => m.id === id);
    const res = await api.deleteSavingsMovement(id);
    set((st) => ({
      savingsMovements: st.savingsMovements.filter((m) => {
        if (m.id === id) return false;
        if (target?.transferGroupId && m.transferGroupId === target.transferGroupId) return false;
        if (target?.transactionId && m.transactionId === target.transactionId) return false;
        return !res.deletedTransactionIds.includes(m.transactionId ?? '');
      }),
      transactions: st.transactions.filter((t) => !res.deletedTransactionIds.includes(t.id)),
    }));
    void get().refreshQuiet();
    return res;
  },

  notifyAutoAdded(items) {
    if (!items || items.length === 0) return;
    const names = items.map((i) => `“${i.name}”`);
    const message =
      items.length === 1
        ? `Added ${names[0]} to Subscriptions automatically.`
        : `Added ${items.length} subscriptions automatically: ${names.join(', ')}.`;
    const added = items;
    get().toast('success', message, {
      label: 'Undo',
      run: () => {
        void (async () => {
          // Read fresh at dispatch time (same race discipline as the
          // Recurring/Subscriptions pages): the server merge and any other
          // phone's write both happened before this click.
          const fresh = useStore.getState().settings;
          const ids = new Set(added.map((i) => i.id));
          const keys = added.map((i) => patternKey(normalizeMerchant(i.name), i.cadence));
          try {
            await useStore.getState().updatePreferences({
              subscriptions: fresh.subscriptions.filter((s) => !ids.has(s.id)),
              dismissedPatterns: [...fresh.dismissedPatterns, ...keys],
            });
            useStore.getState().toast('success', 'Removed. That subscription won’t be auto-added again.');
          } catch (e) {
            useStore
              .getState()
              .toast('error', e instanceof Error ? e.message : 'Could not undo. Remove it on the Subscriptions page.');
          }
        })();
      },
    });
  },

  async uploadDocuments(files) {
    const res = await api.uploadDocuments(files);
    // Uploads can create transactions (CSV) and documents; refresh from source of truth.
    await get().load();
    return res;
  },

  async wipeAll() {
    await api.wipeAll();
    await get().load();
  },

  async extractDocument(id) {
    const result = await api.extractDocument(id);
    set((st) => ({ extractions: upsertExtraction(st.extractions, result) }));
    return result;
  },

  async confirmExtraction(id, input) {
    const res = await api.confirmExtraction(id, input);
    if (res.insertedRows.length > 0) {
      set((st) => ({
        transactions: sortTransactions([...st.transactions, ...res.insertedRows]),
      }));
    }
    // Server updates the extraction row + document status; pull fresh state.
    void get().refreshQuiet();
    return res;
  },

  async dismissExtraction(id) {
    await api.dismissExtraction(id);
    set((st) => ({
      extractions: st.extractions.map((e) =>
        e.documentId === id ? { ...e, status: 'dismissed' as const } : e,
      ),
    }));
  },

  async statementPreflight(id) {
    return api.statementPreflight(id);
  },

  async extractStatement(id) {
    const result = await api.extractStatement(id);
    set((st) => ({
      statements: [...st.statements.filter((x) => x.documentId !== id), result],
    }));
    return result;
  },

  applyStatement(result) {
    set((st) => ({
      statements: [
        ...st.statements.filter((x) => x.documentId !== result.documentId),
        result,
      ],
    }));
  },

  async confirmStatementRows(id, input) {
    const res = await api.confirmStatementRows(id, input);
    if (res.insertedRows.length > 0) {
      set((st) => ({
        transactions: sortTransactions([...st.transactions, ...res.insertedRows]),
      }));
    }
    // Server flips row + job status; pull fresh state rather than guessing it.
    void get().refreshQuiet();
    return res;
  },

  async dismissStatement(id) {
    await api.dismissStatement(id);
    set((st) => ({
      statements: st.statements.map((x) =>
        x.documentId === id ? { ...x, status: 'dismissed' as const } : x,
      ),
    }));
  },

  async refreshQuiet() {
    try {
      const s = await api.getState();
      set((st) => ({
        transactions: sortTransactions(s.transactions),
        tags: s.tags,
        rules: s.rules,
        settings: applySettings(s.settings),
        documents: s.documents,
        extractions: s.extractions ?? [],
        statements: mergeStatements(st.statements, s.statements ?? []),
        ruleSuggestions: s.ruleSuggestions ?? [],
        merchantQuestions: s.merchantQuestions ?? [],
        inboxEmails: s.inboxEmails ?? [],
        savingsPots: s.savingsPots ?? [],
        savingsMovements: sortSavingsMovements(s.savingsMovements ?? []),
        serverBuildId: s.buildId ?? null,
      }));
    } catch {
      /* keep current state */
    }
  },

  async acceptRuleSuggestion(sug) {
    const res = await api.acceptRuleSuggestion({ merchant: sug.merchant, category: sug.category });
    set((st) => ({
      rules: res.rules,
      ruleSuggestions: st.ruleSuggestions.filter((x) => x.id !== sug.id),
    }));
  },

  async dismissRuleSuggestion(sug) {
    await api.dismissRuleSuggestion({ merchant: sug.merchant, category: sug.category });
    set((st) => ({
      ruleSuggestions: st.ruleSuggestions.filter((x) => x.id !== sug.id),
    }));
  },

  async answerMerchantQuestion(q, input) {
    const res = await api.answerMerchantQuestion(input);
    // Advance the queue immediately (the next question appears); the refresh
    // reconciles rules, recategorized rows and any newly eligible question.
    set((st) => ({
      rules: res.rules,
      merchantQuestions: st.merchantQuestions.filter((x) => x.id !== q.id),
    }));
    void get().refreshQuiet();
    return res;
  },

  async dismissMerchantQuestion(q) {
    await api.dismissMerchantQuestion({ merchant: q.merchant });
    set((st) => ({
      merchantQuestions: st.merchantQuestions.filter((x) => x.id !== q.id),
    }));
  },

  async confirmInboxEmail(id, input) {
    const res = await api.confirmInboxEmail(id, input);
    if (res.insertedRows.length > 0) {
      set((st) => ({
        transactions: sortTransactions([...st.transactions, ...res.insertedRows]),
      }));
    }
    // Server flips the inbox item's status; pull fresh state rather than guessing.
    void get().refreshQuiet();
    return res;
  },

  async dismissInboxEmail(id) {
    await api.dismissInboxEmail(id);
    set((st) => ({
      inboxEmails: st.inboxEmails.map((e) =>
        e.id === id ? { ...e, status: 'dismissed' as const } : e,
      ),
    }));
  },

  async previewBriefing() {
    return api.previewBriefing();
  },

  async sendBriefing() {
    const res = await api.sendBriefing();
    // Server stamps lastBriefingSentAt; pull it rather than guessing it.
    void get().refreshQuiet();
    return res;
  },
}));
