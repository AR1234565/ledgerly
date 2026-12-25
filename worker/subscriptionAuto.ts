// Subscription auto-add, worker side: plan with the pure shared core, fill
// the AI tier (cached per merchant), and merge the winners into
// settings.subscriptions. Called from the single insert pipeline
// (worker/transactions.ts) so every entry path — manual, CSV, statements,
// email, Drive, spend-from-savings — gets identical treatment.
//
// Best-effort by contract: this module NEVER lets a failure bubble up to the
// insert that called it. A payment is saved first; auto-add runs after, and
// any error (AI, D1, anything) means "no auto-adds this time", not a failed
// save. The next insert retries naturally.
import Anthropic from '@anthropic-ai/sdk';
import { readableError } from './ai/anthropic';
import { runCustomChat, type ChatMessage } from './ai/custom';
import { parseModelJson } from './ai/normalize';
import { selectProvider } from './ai/providers';
import { readAiApiKey, readCustomApiKey, readSettings, writeSettings } from './settingsStore';
import { readTransactions } from './queries';
import {
  AUTO_ADD_CAP,
  parseClassificationVerdict,
  planAutoSubscriptions,
  subscriptionFromTx,
  type ClassificationVerdict,
} from '../shared/subscriptionAutodetect';
import { normalizeMerchant, patternKey } from '../shared/detection';
import type { Settings, Subscription, Transaction } from '../shared/types';

/** One cached classification row. */
interface ClassificationRow {
  merchant: string;
  isSubscription: number;
  cadence: string | null;
}

const CLASSIFY_SYSTEM_PROMPT =
  'You classify merchant names from personal bank transactions. A subscription is a service that charges the customer automatically on a repeating schedule: streaming, SaaS, hosting, cloud storage, memberships, gym, news paywalls. A one-off purchase (groceries, a restaurant, a single store purchase, a gift card, a taxi) is NOT a subscription, even if the store also sells subscriptions. When it is a subscription, also name the most likely billing cadence. Answer only with JSON.';

function classifyUserPrompt(merchant: string): string {
  return `Merchant name as it appears on the transaction: "${merchant}"`;
}

/** The strict JSON schema every provider is asked to honor. */
const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    isSubscription: { type: 'boolean' },
    cadence: {
      type: 'string',
      enum: ['weekly', 'biweekly', 'monthly', 'quarterly', 'annual', 'none'],
    },
  },
  required: ['isSubscription'],
  additionalProperties: false,
} as const;

const CLASSIFY_MAX_TOKENS = 400;

/**
 * Ask the configured AI provider to classify one merchant. Returns a parsed
 * verdict, or null for EVERY no-answer case: provider off, Sarvam (document-
 * only provider), missing configuration, a network/model failure, or model
 * output that does not survive the strict parse. Null means "undecided" —
 * never "definitely not a subscription" — so an AI hiccup can only ever
 * cause a missed auto-add, never a wrong one.
 */
export async function classifyMerchant(
  env: Env,
  settings: Settings,
  merchant: string,
): Promise<ClassificationVerdict | null> {
  let choice: { provider: string; model: string };
  try {
    choice = selectProvider(settings);
  } catch {
    return null; // off / not configured / custom missing its model id
  }
  if (choice.provider === 'sarvam') return null; // documents only — no text chat

  const messages: ChatMessage[] = [
    { role: 'system', content: CLASSIFY_SYSTEM_PROMPT },
    { role: 'user', content: classifyUserPrompt(merchant) },
  ];

  try {
    if (choice.provider === 'workers-ai') {
      if (!env.AI) return null;
      const ai = env.AI as unknown as {
        run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
      };
      const raw = await ai.run(choice.model, {
        messages,
        response_format: { type: 'json_schema', json_schema: { name: 'verdict', schema: VERDICT_SCHEMA } },
        max_tokens: CLASSIFY_MAX_TOKENS,
      });
      const response = (raw as { response?: unknown })?.response;
      const parsed =
        typeof response === 'string' ? parseModelJson(response) : (response ?? null);
      return parseClassificationVerdict(parsed);
    }

    if (choice.provider === 'anthropic') {
      const apiKey = await readAiApiKey(env.DB);
      if (!apiKey) return null;
      const client = new Anthropic({ apiKey, maxRetries: 1 });
      const message = await client.messages
        .stream({
          model: choice.model,
          max_tokens: CLASSIFY_MAX_TOKENS,
          output_config: {
            effort: 'low',
            format: { type: 'json_schema', schema: VERDICT_SCHEMA },
          },
          system: CLASSIFY_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: classifyUserPrompt(merchant) }],
        })
        .finalMessage();
      const text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      return parseClassificationVerdict(parseModelJson(text));
    }

    if (choice.provider === 'custom') {
      const apiKey = await readCustomApiKey(env.DB);
      const text = await runCustomChat({ baseUrl: settings.customBaseUrl, apiKey, model: choice.model }, messages);
      return parseClassificationVerdict(parseModelJson(text));
    }
  } catch (err) {
    void readableError(err); // normalize to readable, then drop it — best-effort
    return null;
  }
  return null;
}

/** Load cached verdicts for the given merchants (normalized names). */
async function readClassifications(
  db: D1Database,
  merchants: string[],
): Promise<Map<string, ClassificationVerdict>> {
  const out = new Map<string, ClassificationVerdict>();
  if (merchants.length === 0) return out;
  const placeholders = merchants.map(() => '?').join(', ');
  const { results } = await db
    .prepare(
      `SELECT merchant, isSubscription, cadence FROM merchant_classifications WHERE merchant IN (${placeholders})`,
    )
    .bind(...merchants)
    .all<ClassificationRow>();
  for (const row of results ?? []) {
    const verdict: ClassificationVerdict = {
      isSubscription: row.isSubscription === 1,
      cadence:
        row.isSubscription === 1 &&
        row.cadence &&
        ['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'].includes(row.cadence)
          ? (row.cadence as ClassificationVerdict['cadence'])
          : null,
    };
    out.set(row.merchant, verdict);
  }
  return out;
}

/** Persist one verdict so the merchant is never classified again. */
async function writeClassification(
  db: D1Database,
  merchant: string,
  verdict: ClassificationVerdict,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO merchant_classifications (merchant, isSubscription, cadence, source, createdAt)
       VALUES (?, ?, ?, 'ai', ?)`,
    )
    .bind(
      merchant,
      verdict.isSubscription ? 1 : 0,
      verdict.isSubscription ? verdict.cadence : null,
      new Date().toISOString(),
    )
    .run();
}

function confirmedNormalizedNames(settings: Settings): Set<string> {
  const out = new Set<string>();
  for (const item of [...settings.subscriptions, ...settings.recurring]) {
    const normalized = normalizeMerchant(item.name);
    if (normalized) out.add(normalized);
  }
  return out;
}

/**
 * The whole auto-add pipeline for one insert call. Pure planning happens in
 * shared/subscriptionAutodetect.ts; this adds the AI tier (with its D1
 * verdict cache) and the settings merge. Returns the items that were
 * persisted — the caller forwards them to the client for Undo toasts.
 */
export async function maybeAutoAddSubscriptions(
  env: Env,
  db: D1Database,
  inserted: readonly Transaction[],
): Promise<Subscription[]> {
  try {
    const expenses = inserted.filter((t) => t.type === 'expense');
    if (expenses.length === 0) return [];

    const settings = await readSettings(db);
    if (settings.subscriptionAutoDetect !== true) return [];

    // Affected merchants, deduped, in insertion order.
    const affected: string[] = [];
    for (const tx of expenses) {
      const normalized = normalizeMerchant(tx.merchant);
      if (normalized && !affected.includes(normalized)) affected.push(normalized);
    }
    if (affected.length === 0) return [];

    const transactions = await readTransactions(db);
    const plan = planAutoSubscriptions(transactions, settings, affected);
    const items: Subscription[] = [...plan.autoAdd];

    // AI tier — only for merchants nothing decided on, only when enabled.
    if (
      settings.subscriptionAiDetect === true &&
      items.length < AUTO_ADD_CAP &&
      plan.aiCandidates.length > 0
    ) {
      const cached = await readClassifications(db, plan.aiCandidates.map((c) => c.normalized));
      for (const candidate of plan.aiCandidates) {
        if (items.length >= AUTO_ADD_CAP) break;
        let verdict = cached.get(candidate.normalized) ?? null;
        if (!verdict) {
          verdict = await classifyMerchant(env, settings, candidate.tx.merchant);
          if (verdict) {
            await writeClassification(db, candidate.normalized, verdict);
          }
        }
        if (verdict?.isSubscription && verdict.cadence) {
          const key = patternKey(candidate.normalized, verdict.cadence);
          const confirmed = confirmedNormalizedNames(settings);
          if (!confirmed.has(candidate.normalized) && !settings.dismissedPatterns.includes(key)) {
            items.push(subscriptionFromTx(candidate.tx, verdict.cadence));
          }
        }
      }
    }

    if (items.length === 0) return [];

    // Re-read right before the write: another phone may have touched the
    // list since the plan ran. Re-dedupe against the fresh state so an
    // addition can never create a duplicate confirmed item.
    const fresh = await readSettings(db);
    const confirmed = confirmedNormalizedNames(fresh);
    const additions = items.filter((item) => {
      const normalized = normalizeMerchant(item.name);
      return normalized && !confirmed.has(normalized);
    });
    if (additions.length === 0) return [];

    await writeSettings(db, { subscriptions: [...fresh.subscriptions, ...additions] });
    return additions;
  } catch {
    return []; // best-effort: the insert that called us already succeeded
  }
}
