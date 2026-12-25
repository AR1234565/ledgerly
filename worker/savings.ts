// Savings pots + their movement ledger. A pot's balance is never stored — it
// is always the sum of its movements. Every write validates the resulting
// balance server-side (including a conditional INSERT for withdrawals and
// transfers) so two phones can never overdraw the same pot.
import { roundMoney } from '../shared/savings';
import type {
  SavingsMovement,
  SavingsMovementKind,
  SavingsPot,
  SavingsPotKind,
  SavingsSpendResult,
  Transaction,
} from '../shared/types';
import { insertTransactions, existingFingerprints, validateTxInput } from './transactions';
import { ApiFail, clip, isIsoDate, isRecord } from './util';

// ---------------------------------------------------------------------------
// Row shapes + mappers
// ---------------------------------------------------------------------------

interface PotRow {
  id: string;
  name: string;
  kind: string;
  target: number | null;
  targetDate: string | null;
  note: string | null;
  archived: number;
  createdAt: string;
  updatedAt: string;
}

interface MovementRow {
  id: string;
  potId: string;
  date: string;
  amount: number;
  kind: string;
  note: string;
  transactionId: string | null;
  transferGroupId: string | null;
  createdAt: string;
}

function rowToPot(row: PotRow): SavingsPot {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === 'permanent' ? 'permanent' : 'monthly',
    target: typeof row.target === 'number' ? row.target : null,
    targetDate: row.targetDate ?? null,
    note: row.note ?? null,
    archived: row.archived === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowToMovement(row: MovementRow): SavingsMovement {
  return {
    id: row.id,
    potId: row.potId,
    date: row.date,
    amount: row.amount,
    kind: row.kind as SavingsMovementKind,
    note: row.note ?? '',
    transactionId: row.transactionId ?? null,
    transferGroupId: row.transferGroupId ?? null,
    createdAt: row.createdAt,
  };
}

const POT_COLUMNS = 'id, name, kind, target, targetDate, note, archived, createdAt, updatedAt';
const MOVEMENT_COLUMNS =
  'id, potId, date, amount, kind, note, transactionId, transferGroupId, createdAt';

export async function readSavingsPots(db: D1Database): Promise<SavingsPot[]> {
  const { results } = await db
    .prepare(`SELECT ${POT_COLUMNS} FROM savings_pots ORDER BY createdAt ASC, id ASC`)
    .all<PotRow>();
  return (results ?? []).map(rowToPot);
}

export async function readSavingsMovements(db: D1Database): Promise<SavingsMovement[]> {
  const { results } = await db
    .prepare(
      `SELECT ${MOVEMENT_COLUMNS} FROM savings_movements ORDER BY date DESC, createdAt DESC`,
    )
    .all<MovementRow>();
  return (results ?? []).map(rowToMovement);
}

async function readPotRow(db: D1Database, id: string): Promise<PotRow | null> {
  return db
    .prepare(`SELECT ${POT_COLUMNS} FROM savings_pots WHERE id = ?`)
    .bind(id)
    .first<PotRow>();
}

async function readMovementRow(db: D1Database, id: string): Promise<MovementRow | null> {
  return db
    .prepare(`SELECT ${MOVEMENT_COLUMNS} FROM savings_movements WHERE id = ?`)
    .bind(id)
    .first<MovementRow>();
}

async function readBalance(db: D1Database, potId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS balance FROM savings_movements WHERE potId = ?')
    .bind(potId)
    .first<{ balance: number }>();
  return roundMoney(Number(row?.balance ?? 0));
}

async function assertUniquePotName(
  db: D1Database,
  name: string,
  excludeId: string | null,
): Promise<void> {
  const row = excludeId
    ? await db
        .prepare('SELECT id FROM savings_pots WHERE lower(name) = lower(?) AND id != ?')
        .bind(name, excludeId)
        .first<{ id: string }>()
    : await db
        .prepare('SELECT id FROM savings_pots WHERE lower(name) = lower(?)')
        .bind(name)
        .first<{ id: string }>();
  if (row) throw new ApiFail(400, `A savings pot named "${name}" already exists.`);
}

async function requirePot(db: D1Database, rawId: unknown): Promise<PotRow> {
  const potId = requiredId(rawId, 'potId');
  const pot = await readPotRow(db, potId);
  if (!pot) throw new ApiFail(404, 'That savings pot no longer exists.');
  return pot;
}

function assertActive(pot: PotRow): void {
  if (pot.archived === 1) {
    throw new ApiFail(400, `"${pot.name}" is archived. Restore it first.`);
  }
}

// ---------------------------------------------------------------------------
// Pure validators (exported for tests)
// ---------------------------------------------------------------------------

function requiredId(raw: unknown, label: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new ApiFail(400, `${label} is required.`);
  return value;
}

export function parsePotKind(raw: unknown): SavingsPotKind {
  if (raw === 'permanent' || raw === 'monthly') return raw;
  throw new ApiFail(400, 'kind must be permanent or monthly.');
}

export function parsePotName(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new ApiFail(400, 'Enter a name for the savings pot.');
  if (value.length > 80) throw new ApiFail(400, 'Pot name must be 80 characters or fewer.');
  return value;
}

export function parsePositiveMoney(raw: unknown, label: string): number {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n) || n <= 0) {
    throw new ApiFail(400, `${label} must be a number greater than 0.`);
  }
  const rounded = roundMoney(n);
  if (rounded <= 0) throw new ApiFail(400, `${label} must be at least 0.01.`);
  return rounded;
}

export function parseNonNegativeMoney(raw: unknown, label: string): number {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n) || n < 0) {
    throw new ApiFail(400, `${label} must be a number of 0 or more.`);
  }
  return roundMoney(n);
}

export function parseSignedDelta(raw: unknown, label: string): number {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  if (!Number.isFinite(n)) throw new ApiFail(400, `${label} must be a number.`);
  const rounded = roundMoney(n);
  if (rounded === 0) throw new ApiFail(400, `${label} must not be 0.`);
  return rounded;
}

export function parseIsoDateField(raw: unknown, label: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!isIsoDate(value)) throw new ApiFail(400, `${label} must be a YYYY-MM-DD date.`);
  return value;
}

export function parseOptionalIsoDate(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  return parseIsoDateField(raw, label);
}

export function parseOptionalTarget(raw: unknown, label: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  return parsePositiveMoney(raw, label);
}

export function parseOptionalNote(raw: unknown, label: string): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new ApiFail(400, `${label} must be text.`);
  return clip(raw.trim(), 300);
}

function parseNullableNote(raw: unknown, label: string): string | null {
  const note = parseOptionalNote(raw, label);
  return note || null;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Pots
// ---------------------------------------------------------------------------

export async function createSavingsPot(db: D1Database, body: unknown): Promise<{
  pot: SavingsPot;
  movements: SavingsMovement[];
}> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const name = parsePotName(body.name);
  const kind = parsePotKind(body.kind);
  const target = parseOptionalTarget(body.target, 'target');
  const targetDate = parseOptionalIsoDate(body.targetDate, 'targetDate');
  const note = parseNullableNote(body.note, 'note');
  const openingBalance =
    body.openingBalance === undefined || body.openingBalance === null || body.openingBalance === ''
      ? 0
      : parseNonNegativeMoney(body.openingBalance, 'openingBalance');
  const openingDate =
    openingBalance > 0
      ? body.openingDate === undefined || body.openingDate === null || body.openingDate === ''
        ? todayIso()
        : parseIsoDateField(body.openingDate, 'openingDate')
      : null;

  await assertUniquePotName(db, name, null);

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const pot: SavingsPot = {
    id,
    name,
    kind,
    target,
    targetDate,
    note,
    archived: false,
    createdAt: now,
    updatedAt: now,
  };

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO savings_pots (${POT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        pot.id,
        pot.name,
        pot.kind,
        pot.target,
        pot.targetDate,
        pot.note,
        0,
        pot.createdAt,
        pot.updatedAt,
      ),
  ];

  let opening: SavingsMovement | null = null;
  if (openingBalance > 0 && openingDate) {
    opening = {
      id: crypto.randomUUID(),
      potId: pot.id,
      date: openingDate,
      amount: openingBalance,
      kind: 'opening',
      note: 'Opening balance',
      transactionId: null,
      transferGroupId: null,
      createdAt: now,
    };
    statements.push(
      db
        .prepare(
          `INSERT INTO savings_movements (${MOVEMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          opening.id,
          opening.potId,
          opening.date,
          opening.amount,
          opening.kind,
          opening.note,
          opening.transactionId,
          opening.transferGroupId,
          opening.createdAt,
        ),
    );
  }

  await db.batch(statements);
  return { pot, movements: opening ? [opening] : [] };
}

export async function updateSavingsPot(
  db: D1Database,
  rawId: string,
  body: unknown,
): Promise<{ pot: SavingsPot }> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const existing = await readPotRow(db, rawId);
  if (!existing) throw new ApiFail(404, 'That savings pot no longer exists.');
  const current = rowToPot(existing);

  let next = { ...current };
  if ('name' in body) {
    next = { ...next, name: parsePotName(body.name) };
    await assertUniquePotName(db, next.name, current.id);
  }
  if ('kind' in body) next.kind = parsePotKind(body.kind);
  if ('target' in body) next.target = parseOptionalTarget(body.target, 'target');
  if ('targetDate' in body) {
    next.targetDate = parseOptionalIsoDate(body.targetDate, 'targetDate');
  }
  if ('note' in body) next.note = parseNullableNote(body.note, 'note');
  let archiving = false;
  if ('archived' in body) {
    if (typeof body.archived !== 'boolean') {
      throw new ApiFail(400, 'archived must be true or false.');
    }
    archiving = body.archived && !current.archived;
    if (archiving) {
      const balance = await readBalance(db, current.id);
      if (Math.round(balance * 100) !== 0) {
        throw new ApiFail(400, 'Move or spend the remaining balance before archiving this pot.');
      }
    }
    next.archived = body.archived;
  }
  next.updatedAt = new Date().toISOString();

  // A conditional UPDATE keeps the zero-balance rule true under concurrency:
  // a deposit landing between the check above and this write stops the archive.
  const result = archiving
    ? await db
        .prepare(
          `UPDATE savings_pots
           SET name = ?, kind = ?, target = ?, targetDate = ?, note = ?, archived = ?, updatedAt = ?
           WHERE id = ?
             AND ROUND((SELECT COALESCE(SUM(amount), 0) FROM savings_movements WHERE potId = ?), 2) = 0`,
        )
        .bind(
          next.name,
          next.kind,
          next.target,
          next.targetDate,
          next.note,
          1,
          next.updatedAt,
          current.id,
          current.id,
        )
        .run()
    : await db
        .prepare(
          `UPDATE savings_pots
           SET name = ?, kind = ?, target = ?, targetDate = ?, note = ?, archived = ?, updatedAt = ?
           WHERE id = ?`,
        )
        .bind(
          next.name,
          next.kind,
          next.target,
          next.targetDate,
          next.note,
          next.archived ? 1 : 0,
          next.updatedAt,
          current.id,
        )
        .run();
  if (archiving && result.meta.changes !== 1) {
    throw new ApiFail(400, 'Move or spend the remaining balance before archiving this pot.');
  }

  return { pot: next };
}

export async function deleteSavingsPot(db: D1Database, rawId: string): Promise<void> {
  const existing = await readPotRow(db, rawId);
  if (!existing) return; // idempotent
  const count = await db
    .prepare('SELECT COUNT(*) AS n FROM savings_movements WHERE potId = ?')
    .bind(rawId)
    .first<{ n: number }>();
  if (Number(count?.n ?? 0) > 0) {
    throw new ApiFail(
      409,
      'This pot has movement history and cannot be deleted. Archive it when the balance is zero instead.',
    );
  }
  await db.prepare('DELETE FROM savings_pots WHERE id = ?').bind(rawId).run();
}

// ---------------------------------------------------------------------------
// Movements
// ---------------------------------------------------------------------------

export async function addSavingsDeposit(
  db: D1Database,
  body: unknown,
): Promise<{ movement: SavingsMovement }> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const pot = await requirePot(db, body.potId);
  assertActive(pot);
  const date = parseIsoDateField(body.date, 'date');
  const amount = parsePositiveMoney(body.amount, 'amount');
  const note = parseOptionalNote(body.note, 'note');

  const movement: SavingsMovement = {
    id: crypto.randomUUID(),
    potId: pot.id,
    date,
    amount,
    kind: 'deposit',
    note,
    transactionId: null,
    transferGroupId: null,
    createdAt: new Date().toISOString(),
  };
  await db
    .prepare(
      `INSERT INTO savings_movements (${MOVEMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      movement.id,
      movement.potId,
      movement.date,
      movement.amount,
      movement.kind,
      movement.note,
      null,
      null,
      movement.createdAt,
    )
    .run();
  return { movement };
}

export async function spendFromSavings(
  db: D1Database,
  body: unknown,
  env?: Env,
): Promise<SavingsSpendResult> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const pot = await requirePot(db, body.potId);
  assertActive(pot);

  const validated = validateTxInput({
    date: body.date,
    merchant: body.merchant,
    amount: body.amount,
    type: 'expense',
    category: body.category,
    account: body.account,
    tags: body.tags ?? [],
    receipt: body.receipt === true,
    source: 'manual',
  });
  if (!validated.ok) throw new ApiFail(400, validated.error);
  const txInput = validated.value;
  const note = parseOptionalNote(body.note, 'note');

  // Fast pre-checks before touching the ledger (the conditional INSERT below
  // still guards against a concurrent withdrawal from the other phone).
  const existing = await existingFingerprints(db, [txInput.fingerprint]);
  if (existing.has(txInput.fingerprint)) {
    throw new ApiFail(409, 'This looks like a duplicate of a transaction you already have.');
  }
  const balance = await readBalance(db, pot.id);
  if (Math.round(balance * 100) < Math.round(txInput.amount * 100)) {
    throw new ApiFail(
      400,
      `Only ${balance.toFixed(2)} is available in "${pot.name}".`,
    );
  }

  const now = new Date().toISOString();
  const movementId = crypto.randomUUID();
  const inserted = await db
    .prepare(
      `INSERT INTO savings_movements (${MOVEMENT_COLUMNS})
       SELECT ?, ?, ?, ?, 'withdrawal', ?, NULL, NULL, ?
       WHERE ROUND((SELECT COALESCE(SUM(amount), 0) FROM savings_movements WHERE potId = ?), 2) >= ?`,
    )
    .bind(movementId, pot.id, txInput.date, -txInput.amount, note, now, pot.id, txInput.amount)
    .run();
  if (inserted.meta.changes !== 1) {
    const latest = await readBalance(db, pot.id);
    throw new ApiFail(400, `Only ${latest.toFixed(2)} is available in "${pot.name}".`);
  }

  let result;
  try {
    result = await insertTransactions(
      db,
      [
        {
          date: txInput.date,
          merchant: txInput.merchant,
          amount: txInput.amount,
          type: txInput.type,
          category: txInput.category,
          account: txInput.account,
          tags: txInput.tags,
          receipt: txInput.receipt,
          source: txInput.source,
        },
      ],
      {},
      { env },
    );
  } catch (err) {
    await db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(movementId).run();
    throw err;
  }

  const tx: Transaction | undefined = result.insertedRows[0];
  if (result.inserted !== 1 || !tx) {
    await db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(movementId).run();
    if (result.duplicates > 0) {
      throw new ApiFail(409, 'This looks like a duplicate of a transaction you already have.');
    }
    throw new ApiFail(400, result.errors[0] ?? 'Could not save the expense.');
  }

  try {
    await db
      .prepare('UPDATE savings_movements SET transactionId = ? WHERE id = ?')
      .bind(tx.id, movementId)
      .run();
  } catch (err) {
    await db.batch([
      db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(movementId),
      db.prepare('DELETE FROM transactions WHERE id = ?').bind(tx.id),
    ]);
    throw err;
  }

  const movement: SavingsMovement = {
    id: movementId,
    potId: pot.id,
    date: txInput.date,
    amount: -txInput.amount,
    kind: 'withdrawal',
    note,
    transactionId: tx.id,
    transferGroupId: null,
    createdAt: now,
  };
  return {
    movement,
    transaction: tx,
    ...(result.autoAdded && result.autoAdded.length > 0 ? { autoAdded: result.autoAdded } : {}),
  };
}

export async function transferSavings(
  db: D1Database,
  body: unknown,
): Promise<{ movements: SavingsMovement[] }> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const from = await requirePot(db, body.fromPotId);
  const to = await requirePot(db, body.toPotId);
  if (from.id === to.id) throw new ApiFail(400, 'Choose two different savings pots.');
  assertActive(from);
  assertActive(to);
  const date = parseIsoDateField(body.date, 'date');
  const amount = parsePositiveMoney(body.amount, 'amount');
  const note = parseOptionalNote(body.note, 'note');

  const balance = await readBalance(db, from.id);
  if (Math.round(balance * 100) < Math.round(amount * 100)) {
    throw new ApiFail(400, `Only ${balance.toFixed(2)} is available in "${from.name}".`);
  }

  const now = new Date().toISOString();
  const groupId = crypto.randomUUID();
  const out: SavingsMovement = {
    id: crypto.randomUUID(),
    potId: from.id,
    date,
    amount: -amount,
    kind: 'transfer_out',
    note,
    transactionId: null,
    transferGroupId: groupId,
    createdAt: now,
  };
  const inn: SavingsMovement = {
    id: crypto.randomUUID(),
    potId: to.id,
    date,
    amount,
    kind: 'transfer_in',
    note,
    transactionId: null,
    transferGroupId: groupId,
    createdAt: now,
  };

  const inserted = await db
    .prepare(
      `INSERT INTO savings_movements (${MOVEMENT_COLUMNS})
       SELECT ?, ?, ?, ?, 'transfer_out', ?, NULL, ?, ?
       WHERE ROUND((SELECT COALESCE(SUM(amount), 0) FROM savings_movements WHERE potId = ?), 2) >= ?`,
    )
    .bind(
      out.id,
      out.potId,
      out.date,
      out.amount,
      out.note,
      out.transferGroupId,
      out.createdAt,
      from.id,
      amount,
    )
    .run();
  if (inserted.meta.changes !== 1) {
    const latest = await readBalance(db, from.id);
    throw new ApiFail(400, `Only ${latest.toFixed(2)} is available in "${from.name}".`);
  }

  try {
    await db
      .prepare(
        `INSERT INTO savings_movements (${MOVEMENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        inn.id,
        inn.potId,
        inn.date,
        inn.amount,
        inn.kind,
        inn.note,
        inn.transactionId,
        inn.transferGroupId,
        inn.createdAt,
      )
      .run();
  } catch (err) {
    await db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(out.id).run();
    throw err;
  }

  return { movements: [out, inn] };
}

export async function adjustSavingsPot(
  db: D1Database,
  body: unknown,
): Promise<{ movement: SavingsMovement }> {
  if (!isRecord(body)) throw new ApiFail(400, 'Send a JSON object.');
  const pot = await requirePot(db, body.potId);
  assertActive(pot);
  const date = parseIsoDateField(body.date, 'date');
  const delta = parseSignedDelta(body.delta, 'delta');
  const note = parseOptionalNote(body.note, 'note');
  if (!note) throw new ApiFail(400, 'A note is required to adjust a pot balance.');

  const movement: SavingsMovement = {
    id: crypto.randomUUID(),
    potId: pot.id,
    date,
    amount: delta,
    kind: 'adjustment',
    note,
    transactionId: null,
    transferGroupId: null,
    createdAt: new Date().toISOString(),
  };
  const inserted = await db
    .prepare(
      `INSERT INTO savings_movements (${MOVEMENT_COLUMNS})
       SELECT ?, ?, ?, ?, 'adjustment', ?, NULL, NULL, ?
       WHERE ROUND((SELECT COALESCE(SUM(amount), 0) FROM savings_movements WHERE potId = ?) + ?, 2) >= 0`,
    )
    .bind(
      movement.id,
      movement.potId,
      movement.date,
      movement.amount,
      movement.note,
      movement.createdAt,
      pot.id,
      delta,
    )
    .run();
  if (inserted.meta.changes !== 1) {
    throw new ApiFail(400, 'That adjustment would make the pot balance negative.');
  }
  return { movement };
}

export async function deleteSavingsMovement(
  db: D1Database,
  id: string,
): Promise<{ ok: true; deletedTransactionIds: string[] }> {
  const movement = await readMovementRow(db, id);
  if (!movement) return { ok: true, deletedTransactionIds: [] };

  // A transfer is one logical action: undoing either side removes both.
  if (movement.transferGroupId) {
    const { results } = await db
      .prepare(`SELECT ${MOVEMENT_COLUMNS} FROM savings_movements WHERE transferGroupId = ?`)
      .bind(movement.transferGroupId)
      .all<MovementRow>();
    const group = results ?? [];
    for (const row of group) {
      if (row.amount > 0) {
        const balance = await readBalance(db, row.potId);
        if (Math.round(balance * 100) < Math.round(row.amount * 100)) {
          const pot = await readPotRow(db, row.potId);
          throw new ApiFail(
            400,
            `Undoing this transfer would make "${pot?.name ?? 'that pot'}" negative.`,
          );
        }
      }
    }
    // Conditional single-statement delete: if any destination pot no longer
    // holds enough to give back the transfer_in, nothing is deleted.
    const deleted = await db
      .prepare(
        `DELETE FROM savings_movements
         WHERE transferGroupId = ?
           AND NOT EXISTS (
             SELECT 1 FROM savings_movements g
             WHERE g.transferGroupId = ?
               AND g.amount > 0
               AND ROUND(
                 (SELECT COALESCE(SUM(m.amount), 0) FROM savings_movements m WHERE m.potId = g.potId),
                 2
               ) < g.amount
           )`,
      )
      .bind(movement.transferGroupId, movement.transferGroupId)
      .run();
    if (deleted.meta.changes === 0) {
      const pot = await db
        .prepare(
          `SELECT p.name AS name
           FROM savings_movements g
           JOIN savings_pots p ON p.id = g.potId
           WHERE g.transferGroupId = ? AND g.amount > 0
             AND ROUND(
               (SELECT COALESCE(SUM(m.amount), 0) FROM savings_movements m WHERE m.potId = g.potId),
               2
             ) < g.amount
           LIMIT 1`,
        )
        .bind(movement.transferGroupId)
        .first<{ name: string }>();
      throw new ApiFail(
        400,
        `Undoing this transfer would make "${pot?.name ?? 'a savings pot'}" negative.`,
      );
    }
    return { ok: true, deletedTransactionIds: [] };
  }

  // A withdrawal linked to an expense is undone as one action too: deleting
  // either the movement or the expense removes both and restores the pot.
  if (movement.transactionId) {
    await db.batch([
      db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(movement.id),
      db.prepare('DELETE FROM transactions WHERE id = ?').bind(movement.transactionId),
    ]);
    return { ok: true, deletedTransactionIds: [movement.transactionId] };
  }

  if (movement.amount > 0) {
    const balance = await readBalance(db, movement.potId);
    if (Math.round(balance * 100) < Math.round(movement.amount * 100)) {
      const pot = await readPotRow(db, movement.potId);
      throw new ApiFail(
        400,
        `"${pot?.name ?? 'That pot'}" doesn't have enough balance to undo this entry. Adjust the balance instead.`,
      );
    }
    // Conditional delete closes the two-phone race: if another undoes/spends
    // between the check above and this statement, the balance guard fails.
    const deleted = await db
      .prepare(
        `DELETE FROM savings_movements
         WHERE id = ?
           AND ROUND((SELECT COALESCE(SUM(amount), 0) FROM savings_movements WHERE potId = ?), 2) >= ?`,
      )
      .bind(movement.id, movement.potId, movement.amount)
      .run();
    if (deleted.meta.changes !== 1) {
      const pot = await readPotRow(db, movement.potId);
      throw new ApiFail(
        400,
        `"${pot?.name ?? 'That pot'}" doesn't have enough balance to undo this entry. Adjust the balance instead.`,
      );
    }
    return { ok: true, deletedTransactionIds: [] };
  }
  await db.prepare('DELETE FROM savings_movements WHERE id = ?').bind(movement.id).run();
  return { ok: true, deletedTransactionIds: [] };
}

/**
 * Deleting a transaction that was paid from savings must also remove its
 * linked withdrawal so the pot balance is restored atomically.
 */
export async function deleteTransactionWithSavingsLink(
  db: D1Database,
  transactionId: string,
): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM savings_movements WHERE transactionId = ?').bind(transactionId),
    db.prepare('DELETE FROM transactions WHERE id = ?').bind(transactionId),
  ]);
}
