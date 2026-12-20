import { randomBytes } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import swaggerUi from "swagger-ui-express";
import { z } from "zod";
import { computeBalances, MoneyError, parseCents, resolveSplit, settleUp } from "../shared/money.ts";
import type { Expense, ExpenseRevision, ExpenseShare, GroupSnapshot, Member, Pool, PoolEntry, SplitMode } from "../shared/types.ts";
import { CATEGORY_IDS, type CategoryId } from "../shared/categories.ts";
import { isSingleEmoji, memberNameKey } from "../shared/names.ts";
import { MAX_TRANSFER_DETAIL, MAX_TRANSFER_METHODS, TRANSFER_METHOD_IDS } from "../shared/transfer.ts";
import { type Db, transaction } from "./db.ts";
import { openapi } from "./openapi.ts";

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

// ---------- validation ----------

const name = (max: number) => z.string().trim().min(1, "不可為空白").max(max);
const id = z.number().int().positive();
const decimal = z.string().max(20);

/** Members per group. Matches the split-size limit so an equal split can always include everyone. */
export const MAX_MEMBERS = 50;

const emoji = z.string().refine(isSingleEmoji, "頭像必須是單一個 emoji");
const memberInput = z.object({ name: name(40), emoji: emoji.nullish() });

// A member is `{ name, emoji? }`; a bare string is shorthand for a member without a picture.
const createGroupBody = z.object({
  name: name(60),
  members: z
    .array(z.union([name(40).transform((n) => ({ name: n, emoji: null })), memberInput]))
    .min(1, "至少要加入一位成員")
    .max(MAX_MEMBERS),
});

const addMemberBody = memberInput;
const poolEntryBody = z.object({ kind: z.enum(["in", "out"]), amount: decimal, note: z.string().trim().max(120).default("") });
const transferMethod = z.object({ method: z.enum(TRANSFER_METHOD_IDS), detail: name(MAX_TRANSFER_DETAIL) });

// Either field may be sent; emoji null or an empty transferMethods list clears it.
const updateMemberBody = z
  .object({ emoji: emoji.nullable().optional(), transferMethods: z.array(transferMethod).max(MAX_TRANSFER_METHODS).optional() })
  .refine((b) => b.emoji !== undefined || b.transferMethods !== undefined, "至少要提供 emoji 或 transferMethods");

const expenseBody = z.object({
  description: name(120),
  category: z.enum(CATEGORY_IDS).optional(),
  amount: decimal,
  paidBy: id,
  split: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("equal"), memberIds: z.array(id).max(MAX_MEMBERS) }),
    z.object({ mode: z.literal("exact"), shares: z.array(z.object({ memberId: id, amount: decimal })).max(MAX_MEMBERS) }),
    z.object({
      mode: z.literal("percent"),
      shares: z.array(z.object({ memberId: id, percent: decimal })).max(MAX_MEMBERS),
    }),
    // Range (1..MAX_SHARE_WEIGHT) is checked by resolveSplit so the UI preview gets the same message.
    z.object({ mode: z.literal("shares"), shares: z.array(z.object({ memberId: id, weight: z.number().int() })).max(MAX_MEMBERS) }),
  ]),
});

const updateExpenseBody = expenseBody.extend({ version: z.number().int().positive() });

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      "請求內容無效",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}

// ---------- row types ----------

interface MemberRow {
  id: number;
  name: string;
  emoji: string | null;
  transfer_methods: string | null;
  archived_at: string | null;
}
interface PoolEntryRow {
  id: number;
  kind: PoolEntry["kind"];
  amount_cents: number;
  note: string;
  created_at: string;
}
interface ExpenseRow {
  id: number;
  description: string;
  category: CategoryId | null;
  amount_cents: number;
  paid_by: number;
  split_mode: SplitMode;
  is_payment: number;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
interface SplitRow {
  expense_id: number;
  member_id: number;
  input_value: number | null;
  amount_cents: number;
}

// ---------- live updates ----------

/** Per-group Server-Sent Events fan-out. In-process only (see README). */
export class ChangeFeed {
  private subscribers = new Map<string, Set<Response>>();

  subscribe(groupId: string, res: Response): void {
    let set = this.subscribers.get(groupId);
    if (!set) this.subscribers.set(groupId, (set = new Set()));
    set.add(res);
    res.on("close", () => {
      set.delete(res);
      if (set.size === 0) this.subscribers.delete(groupId);
    });
  }

  publish(groupId: string): void {
    for (const res of this.subscribers.get(groupId) ?? []) res.write(`event: change\ndata: ${Date.now()}\n\n`);
  }
}

// ---------- app ----------

export function createApp(db: Db, feed = new ChangeFeed()) {
  const now = () => new Date().toISOString();

  const requireGroup = (groupId: string) => {
    const row = db.prepare("SELECT id, name, created_at FROM groups WHERE id = ?").get(groupId) as
      | { id: string; name: string; created_at: string }
      | undefined;
    if (!row) throw new HttpError(404, "找不到此群組");
    return row;
  };

  const loadExpense = (groupId: string, expenseId: number): Expense => {
    const row = db
      .prepare("SELECT * FROM expenses WHERE id = ? AND group_id = ? AND deleted_at IS NULL")
      .get(expenseId, groupId) as ExpenseRow | undefined;
    if (!row) throw new HttpError(404, "找不到此支出");
    const splits = db
      .prepare("SELECT * FROM expense_splits WHERE expense_id = ? ORDER BY rowid")
      .all(expenseId) as unknown as SplitRow[];
    return toExpense(row, splits);
  };

  const poolSummary = (groupId: string, activeIds: number[]): Pool => {
    const rows = db
      .prepare("SELECT * FROM pool_entries WHERE group_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC")
      .all(groupId) as unknown as PoolEntryRow[];
    const entries = rows.map(toPoolEntry);
    const sum = (kind: PoolEntry["kind"]) => entries.filter((e) => e.kind === kind).reduce((a, e) => a + e.amountCents, 0);
    const inCents = sum("in");
    const outCents = sum("out");
    const balanceCents = inCents - outCents;
    const refunds =
      balanceCents === 0 || activeIds.length === 0
        ? []
        : resolveSplit(Math.abs(balanceCents), { mode: "equal", memberIds: activeIds }).map((s) => ({
            memberId: s.memberId,
            amountCents: Math.sign(balanceCents) * s.amountCents,
          }));
    return { inCents, outCents, balanceCents, entries, refunds };
  };

  const snapshot = (groupId: string): GroupSnapshot => {
    const group = requireGroup(groupId);
    const memberRows = db
      .prepare("SELECT id, name, emoji, transfer_methods, archived_at FROM members WHERE group_id = ? ORDER BY id")
      .all(groupId) as unknown as MemberRow[];
    const expenseRows = db
      .prepare("SELECT * FROM expenses WHERE group_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC")
      .all(groupId) as unknown as ExpenseRow[];
    const splitRows = db
      .prepare(
        `SELECT s.* FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
         WHERE e.group_id = ? AND e.deleted_at IS NULL ORDER BY s.rowid`,
      )
      .all(groupId) as unknown as SplitRow[];

    const splitsByExpense = new Map<number, SplitRow[]>();
    for (const s of splitRows) {
      const list = splitsByExpense.get(s.expense_id);
      if (list) list.push(s);
      else splitsByExpense.set(s.expense_id, [s]);
    }
    const expenses = expenseRows.map((r) => toExpense(r, splitsByExpense.get(r.id) ?? []));
    const members: Member[] = memberRows.map((m) => ({ id: m.id, name: m.name, emoji: m.emoji,
      transferMethods: m.transfer_methods ? JSON.parse(m.transfer_methods) : [],
      archived: m.archived_at !== null,
    }));
    const balances = computeBalances(
      members.filter((m) => !m.archived).map((m) => m.id),
      expenses,
    );
    return {
      id: group.id,
      name: group.name,
      createdAt: group.created_at,
      members,
      pool: poolSummary(groupId, members.filter((m) => !m.archived).map((m) => m.id)),
      expenses,
      balances,
      settlements: settleUp(balances),
    };
  };

  /** Validate an expense against the group and resolve it to per-member cents. */
  const resolveExpense = (groupId: string, body: z.infer<typeof expenseBody>) => {
    let amountCents: number;
    let shares: ExpenseShare[];
    try {
      amountCents = parseCents(body.amount);
      if (amountCents === 0) throw new MoneyError("金額必須大於零");
      shares = resolveSplit(amountCents, body.split);
    } catch (err) {
      if (err instanceof MoneyError) throw new HttpError(400, err.message);
      throw err;
    }
    const rows = db.prepare("SELECT id, name, emoji, transfer_methods, archived_at FROM members WHERE group_id = ?").all(groupId) as unknown as MemberRow[];
    const active = new Set(rows.filter((r) => r.archived_at === null).map((r) => r.id));
    // Name the person when we can: usually someone was removed while this form was open.
    const notActive = (memberId: number, role: string) => {
      const known = rows.find((r) => r.id === memberId);
      return new HttpError(
        400,
        known ? `${known.name}（${role}）已不是此群組的成員` : `${role}不是此群組的成員`,
      );
    };
    if (!active.has(body.paidBy)) throw notActive(body.paidBy, "付款人");
    const stranger = shares.find((s) => !active.has(s.memberId));
    if (stranger) throw notActive(stranger.memberId, "分攤對象");
    if (shares.every((s) => s.amountCents === 0)) throw new HttpError(400, "此分攤中沒有人需要付款");
    return { amountCents, shares };
  };

  const writeRevision = (expenseId: number, version: number, action: ExpenseRevision["action"], at: string) => {
    const current = db.prepare("SELECT * FROM expenses WHERE id = ?").get(expenseId) as unknown as ExpenseRow;
    const splits = db
      .prepare("SELECT * FROM expense_splits WHERE expense_id = ? ORDER BY rowid")
      .all(expenseId) as unknown as SplitRow[];
    const { version: _v, createdAt: _c, updatedAt: _u, ...snap } = toExpense(current, splits);
    db.prepare("INSERT INTO expense_revisions (expense_id, version, action, snapshot, created_at) VALUES (?, ?, ?, ?, ?)").run(
      expenseId,
      version,
      action,
      JSON.stringify(snap),
      at,
    );
  };

  const insertSplits = (expenseId: number, shares: ExpenseShare[]) => {
    const stmt = db.prepare(
      "INSERT INTO expense_splits (expense_id, member_id, input_value, amount_cents) VALUES (?, ?, ?, ?)",
    );
    for (const s of shares) stmt.run(expenseId, s.memberId, s.input, s.amountCents);
  };

  const insertExpense = (
    groupId: string,
    e: { description: string; category?: CategoryId; amountCents: number; paidBy: number; mode: SplitMode },
    shares: ExpenseShare[],
    at: string,
  ) => {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO expenses (group_id, description, category, amount_cents, paid_by, split_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(groupId, e.description, e.category ?? null, e.amountCents, e.paidBy, e.mode, at, at);
    const expenseId = Number(lastInsertRowid);
    insertSplits(expenseId, shares);
    writeRevision(expenseId, 1, "create", at);
    return expenseId;
  };

  const assertVersion = (groupId: string, expenseId: number, version: number) => {
    const current = loadExpense(groupId, expenseId);
    if (current.version !== version) {
      throw new HttpError(409, "此支出已被其他人修改，請重新載入後再試", { current });
    }
  };

  const app = express();
  app.use(express.json({ limit: "100kb" }));

  app.post("/api/groups", (req, res) => {
    const body = parse(createGroupBody, req.body);
    const keys = body.members.map((m) => memberNameKey(m.name));
    if (new Set(keys).size !== keys.length) throw new HttpError(400, "成員名稱不可重複");
    const groupId = randomBytes(9).toString("base64url");
    const at = now();
    transaction(db, () => {
      db.prepare("INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)").run(groupId, body.name, at);
      const stmt = db.prepare("INSERT INTO members (group_id, name, name_key, emoji, created_at) VALUES (?, ?, ?, ?, ?)");
      body.members.forEach((m, i) => stmt.run(groupId, m.name, keys[i]!, m.emoji ?? null, at));
    });
    res.status(201).json(snapshot(groupId));
  });

  app.get("/api/groups/:groupId", (req, res) => {
    res.json(snapshot(req.params.groupId));
  });

  app.get("/api/groups/:groupId/events", (req, res) => {
    requireGroup(req.params.groupId);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    feed.subscribe(req.params.groupId, res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => clearInterval(heartbeat));
  });

  app.post("/api/groups/:groupId/members", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const body = parse(addMemberBody, req.body);
    transaction(db, () => {
      const { n } = db
        .prepare("SELECT COUNT(*) AS n FROM members WHERE group_id = ? AND archived_at IS NULL")
        .get(groupId) as { n: number };
      if (n >= MAX_MEMBERS) throw new HttpError(409, `一個群組最多只能有 ${MAX_MEMBERS} 位成員`);
      try {
        db.prepare("INSERT INTO members (group_id, name, name_key, emoji, created_at) VALUES (?, ?, ?, ?, ?)").run(
          groupId,
          body.name,
          memberNameKey(body.name),
          body.emoji ?? null,
          now(),
        );
      } catch (err) {
        if (String(err).includes("UNIQUE")) throw new HttpError(409, `已有名為「${body.name}」的成員`);
        throw err;
      }
    });
    feed.publish(groupId);
    res.status(201).json(snapshot(groupId));
  });

  // Change a member's profile picture and/or transfer methods. Send null / an empty list to clear a field.
  app.patch("/api/groups/:groupId/members/:memberId", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const body = parse(updateMemberBody, req.body);
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (body.emoji !== undefined) {
      sets.push("emoji = ?");
      values.push(body.emoji);
    }
    if (body.transferMethods !== undefined) {
      sets.push("transfer_methods = ?");
      values.push(body.transferMethods.length > 0 ? JSON.stringify(body.transferMethods) : null);
    }
    const result = db
      .prepare(`UPDATE members SET ${sets.join(", ")} WHERE id = ? AND group_id = ? AND archived_at IS NULL`)
      .run(...values, Number(req.params.memberId), groupId);
    if (result.changes === 0) throw new HttpError(404, "找不到此成員");
    feed.publish(groupId);
    res.json(snapshot(groupId));
  });

  app.delete("/api/groups/:groupId/members/:memberId", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const memberId = Number(req.params.memberId);
    const member = db
      .prepare("SELECT id FROM members WHERE id = ? AND group_id = ? AND archived_at IS NULL")
      .get(memberId, groupId);
    if (!member) throw new HttpError(404, "找不到此成員");
    const used = db
      .prepare(
        `SELECT 1 FROM expenses e WHERE e.group_id = ? AND e.deleted_at IS NULL
           AND (e.paid_by = ? OR EXISTS (SELECT 1 FROM expense_splits s WHERE s.expense_id = e.id AND s.member_id = ?))
         LIMIT 1`,
      )
      .get(groupId, memberId, memberId);
    if (used) throw new HttpError(409, "此成員仍在現有支出中，請先編輯或刪除那些支出");
    // Archive instead of delete so deleted expenses and revisions still resolve the name.
    db.prepare("UPDATE members SET archived_at = ? WHERE id = ?").run(now(), memberId);
    feed.publish(groupId);
    res.json(snapshot(groupId));
  });

  app.post("/api/groups/:groupId/expenses", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const body = parse(expenseBody, req.body);
    const { amountCents, shares } = resolveExpense(groupId, body);
    const at = now();
    const expenseId = transaction(db, () =>
      insertExpense(
        groupId,
        { description: body.description, category: body.category, amountCents, paidBy: body.paidBy, mode: body.split.mode },
        shares,
        at,
      ),
    );
    feed.publish(groupId);
    res.status(201).json(loadExpense(groupId, expenseId));
  });

  app.put("/api/groups/:groupId/expenses/:expenseId", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const expenseId = Number(req.params.expenseId);
    const body = parse(updateExpenseBody, req.body);
    const { amountCents, shares } = resolveExpense(groupId, body);
    const at = now();
    transaction(db, () => {
      assertVersion(groupId, expenseId, body.version);
      db.prepare(
        `UPDATE expenses SET description = ?, category = ?, amount_cents = ?, paid_by = ?, split_mode = ?,
           version = version + 1, updated_at = ? WHERE id = ?`,
      ).run(body.description, body.category ?? null, amountCents, body.paidBy, body.split.mode, at, expenseId);
      db.prepare("DELETE FROM expense_splits WHERE expense_id = ?").run(expenseId);
      insertSplits(expenseId, shares);
      writeRevision(expenseId, body.version + 1, "update", at);
    });
    feed.publish(groupId);
    res.json(loadExpense(groupId, expenseId));
  });

  app.delete("/api/groups/:groupId/expenses/:expenseId", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const expenseId = Number(req.params.expenseId);
    const version = Number(req.query.version);
    if (!Number.isInteger(version) || version < 1) throw new HttpError(400, "必須提供 version 查詢參數");
    const at = now();
    transaction(db, () => {
      assertVersion(groupId, expenseId, version);
      db.prepare("UPDATE expenses SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ?").run(
        at,
        at,
        expenseId,
      );
      writeRevision(expenseId, version + 1, "delete", at);
    });
    feed.publish(groupId);
    res.status(204).end();
  });

  // Shared cash box (公積金): plain money in/out entries, no members, no splits, no settle-up.
  app.post("/api/groups/:groupId/pool/entries", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const body = parse(poolEntryBody, req.body);
    let cents: number;
    try {
      cents = parseCents(body.amount);
    } catch (err) {
      if (err instanceof MoneyError) throw new HttpError(400, err.message);
      throw err;
    }
    if (cents === 0) throw new HttpError(400, "金額必須大於零");
    const { lastInsertRowid } = db
      .prepare("INSERT INTO pool_entries (group_id, kind, amount_cents, note, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(groupId, body.kind, cents, body.note, now());
    feed.publish(groupId);
    const entry = db.prepare("SELECT * FROM pool_entries WHERE id = ?").get(Number(lastInsertRowid)) as unknown as PoolEntryRow;
    res.status(201).json(toPoolEntry(entry));
  });

  // Soft delete, like expenses, so a mistaken entry can be removed without losing the audit row.
  app.delete("/api/groups/:groupId/pool/entries/:entryId", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const result = db
      .prepare("UPDATE pool_entries SET deleted_at = ? WHERE id = ? AND group_id = ? AND deleted_at IS NULL")
      .run(now(), Number(req.params.entryId), groupId);
    if (result.changes === 0) throw new HttpError(404, "找不到此公積金記錄");
    feed.publish(groupId);
    res.status(204).end();
  });

  app.get("/api/groups/:groupId/expenses/:expenseId/history", (req, res) => {
    const { groupId } = req.params;
    requireGroup(groupId);
    const rows = db
      .prepare(
        `SELECT r.version, r.action, r.snapshot, r.created_at FROM expense_revisions r
         JOIN expenses e ON e.id = r.expense_id WHERE r.expense_id = ? AND e.group_id = ? ORDER BY r.version`,
      )
      .all(Number(req.params.expenseId), groupId) as {
      version: number;
      action: ExpenseRevision["action"];
      snapshot: string;
      created_at: string;
    }[];
    if (rows.length === 0) throw new HttpError(404, "找不到此支出");
    const history: ExpenseRevision[] = rows.map((r) => ({
      version: r.version,
      action: r.action,
      createdAt: r.created_at,
      snapshot: JSON.parse(r.snapshot),
    }));
    res.json(history);
  });

  app.get("/api/openapi.json", (_req, res) => {
    res.json(openapi);
  });
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: "Split API" }));

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "not found")));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, details: err.details });
      return;
    }
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ error: "request body is not valid JSON" });
      return;
    }
    // body-parser errors (413 too large, 415 unsupported charset, ...) carry their own 4xx status.
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  });

  return app;
}

function toExpense(row: ExpenseRow, splits: SplitRow[]): Expense {
  return {
    id: row.id,
    description: row.description,
    category: row.category,
    amountCents: row.amount_cents,
    paidBy: row.paid_by,
    splitMode: row.split_mode,
    isPayment: row.is_payment === 1,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    shares: splits.map((s) => ({ memberId: s.member_id, input: s.input_value, amountCents: s.amount_cents })),
  };
}

function toPoolEntry(row: PoolEntryRow): PoolEntry {
  return { id: row.id, kind: row.kind, amountCents: row.amount_cents, note: row.note, createdAt: row.created_at };
}
