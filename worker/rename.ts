// Rename a category or account EVERYWHERE — the one operation the managed
// lists could never do client-side, because a label lives in five places:
// transactions (D1), budgets, recurring items, subscriptions (settings JSON),
// rules (D1 table) and category-correction learning rows. This endpoint
// rewrites all of them so "Grocerry" can become "Groceries" without a single
// dangling reference. Additive: no table shape changes, plain UPDATEs.
import type { PreferencesResult } from '../shared/types';
import { parseThen } from './rules';
import { readRules, readTags } from './queries';
import { buildPreferencesResult } from './preferences';
import { readSettings, writeSettings } from './settingsStore';
import { ApiFail, isRecord } from './util';

export interface RenameInput {
  type: 'category' | 'account';
  from: string;
  to: string;
}

/** Pure boundary validation — exported for tests. */
export function validateRename(raw: unknown): RenameInput {
  if (!isRecord(raw)) throw new ApiFail(400, 'Send a JSON object with type, from and to.');
  const type = raw.type;
  if (type !== 'category' && type !== 'account') {
    throw new ApiFail(400, 'type must be category or account.');
  }
  const from = typeof raw.from === 'string' ? raw.from.trim() : '';
  const to = typeof raw.to === 'string' ? raw.to.trim() : '';
  if (!from) throw new ApiFail(400, 'from is required.');
  if (!to) throw new ApiFail(400, 'to is required.');
  if (to.length > 60) throw new ApiFail(400, 'The new name must be 60 characters or fewer.');
  if (from === to) throw new ApiFail(400, 'The new name is the same as the old one.');
  return { type, from, to };
}

/**
 * Rebuild a rule's thenText with a renamed category, preserving its tags —
 * the round-trip goes through the REAL parser (parseThen), never string
 * surgery. Returns null when the rule does not target `from`.
 */
export function rewriteRuleThenText(thenText: string, from: string, to: string): string | null {
  const parsed = parseThen(thenText);
  if (parsed.category === null) return null;
  if (parsed.category.toLowerCase() !== from.toLowerCase()) return null;
  let next = `set category to ${to}`;
  for (const tag of parsed.tags) next += `, add tag ${tag}`;
  return next;
}

export async function renameLabel(db: D1Database, raw: unknown): Promise<PreferencesResult> {
  const { type, from, to } = validateRename(raw);
  const settings = await readSettings(db);

  const list = type === 'category' ? settings.categories : settings.accounts;
  if (!list.some((x) => x === from)) {
    throw new ApiFail(400, `"${from}" is not one of your ${type}s.`);
  }
  if (list.some((x) => x !== from && x.toLowerCase() === to.toLowerCase())) {
    throw new ApiFail(
      400,
      `A ${type} named "${to}" already exists. Renaming must not create a duplicate — remove one of them first.`,
    );
  }

  const column = type === 'category' ? 'category' : 'account';

  // 1) Transactions — the bulk of the history, one SQL statement.
  await db
    .prepare(`UPDATE transactions SET ${column} = ? WHERE ${column} = ?`)
    .bind(to, from)
    .run();

  // 2) Correction-learning rows follow the category they taught.
  if (type === 'category') {
    await db
      .prepare('UPDATE category_corrections SET category = ? WHERE category = ?')
      .bind(to, from)
      .run();
  }

  // 3) Rules — parse each thenText with the real parser, rewrite matches.
  const rules = await readRules(db);
  const statements = [];
  for (const rule of rules) {
    const nextText = rewriteRuleThenText(rule.thenText, from, to);
    if (nextText === null || nextText === rule.thenText) continue;
    statements.push(
      db.prepare('UPDATE rules SET thenText = ? WHERE id = ?').bind(nextText, rule.id),
    );
  }
  if (statements.length > 0) await db.batch(statements);

  // 4) Settings-carried references: the list itself, budgets (category),
  //    recurring + subscription items (category or account). Keys are only
  //    added when something actually references the old name — writeSettings
  //    writes every key it is given.
  const patch: Record<string, unknown> = {};
  if (type === 'category') {
    patch.categories = list.map((x) => (x === from ? to : x));
    if (settings.budgets.some((b) => b.category === from)) {
      patch.budgets = settings.budgets.map((b) =>
        b.category === from ? { ...b, category: to } : b,
      );
    }
  } else {
    patch.accounts = list.map((x) => (x === from ? to : x));
  }
  const field = type === 'category' ? 'category' : 'account';
  const itemsReferenced =
    settings.recurring.some((r) => (r as unknown as Record<string, string>)[field] === from) ||
    settings.subscriptions.some((s) => (s as unknown as Record<string, string>)[field] === from);
  if (itemsReferenced) {
    patch.recurring = settings.recurring.map((r) =>
      (r as unknown as Record<string, string>)[field] === from ? { ...r, [field]: to } : r,
    );
    patch.subscriptions = settings.subscriptions.map((s) =>
      (s as unknown as Record<string, string>)[field] === from ? { ...s, [field]: to } : s,
    );
  }
  await writeSettings(db, patch);

  const [freshSettings, tags, freshRules] = await Promise.all([
    readSettings(db),
    readTags(db),
    readRules(db),
  ]);
  return buildPreferencesResult(freshSettings, tags, freshRules);
}
