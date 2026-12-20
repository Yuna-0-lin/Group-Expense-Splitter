import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Expense, ExpenseRevision, GroupSnapshot, PoolEntry } from "../shared/types.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";

let server: Server;
let base: string;
let tmp: string;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "splitter-"));
  server = createApp(openDb(join(tmp, "test.db"))).listen(0);
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : undefined };
}

async function newGroup(...names: string[]) {
  const { status, data } = await call<GroupSnapshot>("POST", "/groups", { name: "Trip", members: names });
  expect(status).toBe(201);
  const ids = Object.fromEntries(data.members.map((m) => [m.name, m.id])) as Record<string, number>;
  return { gid: data.id, ids };
}

const net = (g: GroupSnapshot, id: number) => g.balances.find((b) => b.memberId === id)!.netCents;

describe("expense categories", () => {
  const base = (ids: Record<string, number>, extra: object = {}) => ({
    description: "餐飲",
    amount: "100",
    paidBy: ids.Ann,
    split: { mode: "equal", memberIds: [ids.Ann] },
    ...extra,
  });

  it("stores the category, returns it, and keeps it in the revision history", async () => {
    const { gid, ids } = await newGroup("Ann");
    const { status, data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, base(ids, { category: "drink" }));
    expect(status).toBe(201);
    expect(e.category).toBe("drink");
    const { data: history } = await call<ExpenseRevision[]>("GET", `/groups/${gid}/expenses/${e.id}/history`);
    expect(history[0]!.snapshot.category).toBe("drink");
    expect((await call<GroupSnapshot>("GET", `/groups/${gid}`)).data.expenses[0]!.category).toBe("drink");
  });

  it("is null when omitted, and an edit replaces it like any other field", async () => {
    const { gid, ids } = await newGroup("Ann");
    const { data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, base(ids));
    expect(e.category).toBeNull();
    const put = (extra: object) => call<Expense>("PUT", `/groups/${gid}/expenses/${e.id}`, { ...base(ids, extra), version: e.version });
    const withCategory = await put({ category: "gift" });
    expect(withCategory.data.category).toBe("gift");
    const cleared = await call<Expense>("PUT", `/groups/${gid}/expenses/${e.id}`, { ...base(ids), version: 2 });
    expect(cleared.data.category).toBeNull();
  });

  it.each([["bitcoin"], [""], [5]])("rejects category %j", async (category) => {
    const { gid, ids } = await newGroup("Ann");
    expect((await call("POST", `/groups/${gid}/expenses`, base(ids, { category }))).status).toBe(400);
  });
});

describe("shared cash box (公積金)", () => {
  const entry = (gid: string, body: object) => call<PoolEntry>("POST", `/groups/${gid}/pool/entries`, body);
  const pool = async (gid: string) => (await call<GroupSnapshot>("GET", `/groups/${gid}`)).data.pool;

  it("starts empty", async () => {
    const { gid } = await newGroup("Ann");
    expect(await pool(gid)).toEqual({ inCents: 0, outCents: 0, balanceCents: 0, entries: [], refunds: [] });
  });

  it("tracks the remaining balance as money goes in and out, newest entry first", async () => {
    const { gid } = await newGroup("Ann", "Bob");
    expect((await entry(gid, { kind: "in", amount: "2000", note: "每人 1000" })).status).toBe(201);
    expect((await entry(gid, { kind: "out", amount: "380", note: "路邊攤" })).status).toBe(201);
    expect((await entry(gid, { kind: "out", amount: "120" })).status).toBe(201);
    const p = await pool(gid);
    expect(p).toMatchObject({ inCents: 200000, outCents: 50000, balanceCents: 150000 });
    expect(p.entries.map((e) => [e.kind, e.amountCents, e.note])).toEqual([
      ["out", 12000, ""],
      ["out", 38000, "路邊攤"],
      ["in", 200000, "每人 1000"],
    ]);
  });

  it("goes negative instead of refusing when more was spent than put in", async () => {
    const { gid } = await newGroup("Ann");
    await entry(gid, { kind: "in", amount: "100" });
    expect((await entry(gid, { kind: "out", amount: "250" })).status).toBe(201);
    expect((await pool(gid)).balanceCents).toBe(-15000);
  });

  it("never touches per-person balances or the settle-up plan", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    await entry(gid, { kind: "in", amount: "2000" });
    await entry(gid, { kind: "out", amount: "500", note: "夜市" });
    const g = (await call<GroupSnapshot>("GET", `/groups/${gid}`)).data;
    expect(g.balances.map((b) => b.netCents)).toEqual([0, 0]);
    expect(g.settlements).toEqual([]);
    expect(g.expenses).toEqual([]);
    expect(Object.keys(ids)).toEqual(["Ann", "Bob"]);
  });

  it("deleting an entry restores the balance, and a second delete is 404", async () => {
    const { gid } = await newGroup("Ann");
    await entry(gid, { kind: "in", amount: "1000" });
    const { data: spent } = await entry(gid, { kind: "out", amount: "300" });
    expect((await pool(gid)).balanceCents).toBe(70000);
    expect((await call("DELETE", `/groups/${gid}/pool/entries/${spent.id}`)).status).toBe(204);
    const p = await pool(gid);
    expect(p).toMatchObject({ balanceCents: 100000, outCents: 0 });
    expect(p.entries).toHaveLength(1);
    expect((await call("DELETE", `/groups/${gid}/pool/entries/${spent.id}`)).status).toBe(404);
  });

  it("cannot delete another group's entry", async () => {
    const a = await newGroup("Ann");
    const b = await newGroup("Bob");
    const { data: e } = await entry(a.gid, { kind: "in", amount: "100" });
    expect((await call("DELETE", `/groups/${b.gid}/pool/entries/${e.id}`)).status).toBe(404);
    expect((await pool(a.gid)).balanceCents).toBe(10000);
  });

  it.each([
    [{ kind: "in", amount: "0" }],
    [{ kind: "in", amount: "10.5" }],
    [{ kind: "in", amount: "-5" }],
    [{ kind: "in", amount: 100 }],
    [{ kind: "transfer", amount: "100" }],
    [{ amount: "100" }],
    [{ kind: "in", amount: "100", note: "x".repeat(121) }],
  ])("rejects %j", async (body) => {
    const { gid } = await newGroup("Ann");
    expect((await entry(gid, body)).status).toBe(400);
    expect((await pool(gid)).entries).toEqual([]);
  });

  it("splits the leftover equally among active members, extra dollars to the earliest", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob", "Cat");
    await entry(gid, { kind: "in", amount: "3000" });
    await entry(gid, { kind: "out", amount: "380" });
    const { refunds } = await pool(gid);
    expect(refunds).toEqual([
      { memberId: ids.Ann, amountCents: 87400 },
      { memberId: ids.Bob, amountCents: 87300 },
      { memberId: ids.Cat, amountCents: 87300 },
    ]);
    expect(refunds.reduce((a, r) => a + r.amountCents, 0)).toBe(262000);
  });

  it("turns an overspent box into equal top-ups (negative amounts)", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    await entry(gid, { kind: "in", amount: "100" });
    await entry(gid, { kind: "out", amount: "300" });
    expect((await pool(gid)).refunds).toEqual([
      { memberId: ids.Ann, amountCents: -10000 },
      { memberId: ids.Bob, amountCents: -10000 },
    ]);
  });

  it("leaves a removed member out of the refund", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    await entry(gid, { kind: "in", amount: "1000" });
    await call("DELETE", `/groups/${gid}/members/${ids.Bob}`);
    expect((await pool(gid)).refunds).toEqual([{ memberId: ids.Ann, amountCents: 100000 }]);
  });

  it("is per group", async () => {
    const a = await newGroup("Ann");
    const b = await newGroup("Bob");
    await entry(a.gid, { kind: "in", amount: "100" });
    expect((await pool(b.gid)).balanceCents).toBe(0);
  });
});

describe("member transfer methods", () => {
  const bank = { method: "bank", detail: "822 1234567890" };
  const line = { method: "linepay", detail: "0912345678" };

  it("replaces the whole list, keeps order, and clears with []", async () => {
    const { data: g } = await call<GroupSnapshot>("POST", "/groups", { name: "T", members: [{ name: "Ann", emoji: "🐶" }] });
    expect(g.members[0]!.transferMethods).toEqual([]);
    const ann = g.members[0]!.id;
    const set = await call<GroupSnapshot>("PATCH", `/groups/${g.id}/members/${ann}`, { transferMethods: [bank, line] });
    expect(set.status).toBe(200);
    expect(set.data.members[0]).toMatchObject({ transferMethods: [bank, line], emoji: "🐶" });
    const picture = await call<GroupSnapshot>("PATCH", `/groups/${g.id}/members/${ann}`, { emoji: "🐱" });
    expect(picture.data.members[0]).toMatchObject({ transferMethods: [bank, line], emoji: "🐱" });
    const replaced = await call<GroupSnapshot>("PATCH", `/groups/${g.id}/members/${ann}`, { transferMethods: [line] });
    expect(replaced.data.members[0]!.transferMethods).toEqual([line]);
    const cleared = await call<GroupSnapshot>("PATCH", `/groups/${g.id}/members/${ann}`, { transferMethods: [] });
    expect(cleared.data.members[0]!.transferMethods).toEqual([]);
  });

  it("trims the account", async () => {
    const { gid, ids } = await newGroup("Ann");
    const r = await call<GroupSnapshot>("PATCH", `/groups/${gid}/members/${ids.Ann}`, { transferMethods: [{ method: "bank", detail: "  822 1  " }] });
    expect(r.data.members[0]!.transferMethods).toEqual([{ method: "bank", detail: "822 1" }]);
  });

  it.each([
    [{}],
    [{ transferMethods: [{ method: "bitcoin", detail: "x" }] }],
    [{ transferMethods: [{ method: "bank", detail: "  " }] }],
    [{ transferMethods: [{ method: "bank", detail: "x".repeat(101) }] }],
    [{ transferMethods: Array.from({ length: 9 }, () => ({ method: "bank", detail: "x" })) }],
    [{ transferMethods: "822" }],
  ])("rejects %j", async (body) => {
    const { gid, ids } = await newGroup("Ann");
    expect((await call("PATCH", `/groups/${gid}/members/${ids.Ann}`, body)).status).toBe(400);
  });
});

describe("member profile pictures", () => {
  it("stores an emoji from create, add and patch, and clears it with null", async () => {
    const { data: g } = await call<GroupSnapshot>("POST", "/groups", { name: "T", members: [{ name: "Ann", emoji: "🐶" }, "Bob"] });
    expect(g.members.map((m) => m.emoji)).toEqual(["🐶", null]);
    const gid = g.id;
    const added = await call<GroupSnapshot>("POST", `/groups/${gid}/members`, { name: "Cat", emoji: "👨‍👩‍👧" });
    expect(added.data.members[2]!.emoji).toBe("👨‍👩‍👧");
    const bob = g.members[1]!.id;
    const patched = await call<GroupSnapshot>("PATCH", `/groups/${gid}/members/${bob}`, { emoji: "🇹🇼" });
    expect(patched.data.members[1]!.emoji).toBe("🇹🇼");
    const cleared = await call<GroupSnapshot>("PATCH", `/groups/${gid}/members/${bob}`, { emoji: null });
    expect(cleared.data.members[1]!.emoji).toBeNull();
  });

  it.each([["A"], ["🐶🐱"], [""], ["1"], ["🐶 "]])("rejects %j as a profile picture", async (emoji) => {
    const { gid, ids } = await newGroup("Ann");
    expect((await call("PATCH", `/groups/${gid}/members/${ids.Ann}`, { emoji })).status).toBe(400);
    expect((await call("POST", `/groups/${gid}/members`, { name: "Bob", emoji })).status).toBe(400);
  });

  it("does not let one group change another group's member", async () => {
    const a = await newGroup("Ann");
    const b = await newGroup("Bob");
    expect((await call("PATCH", `/groups/${b.gid}/members/${a.ids.Ann}`, { emoji: "🐶" })).status).toBe(404);
  });
});

describe("groups", () => {
  it("creates and fetches a group", async () => {
    const { gid } = await newGroup("Ann", "Bob");
    const { status, data } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    expect(status).toBe(200);
    expect(data.members.map((m) => m.name)).toEqual(["Ann", "Bob"]);
    expect(data.settlements).toEqual([]);
  });

  it.each([
    [{ name: "", members: ["A"] }],
    [{ name: "x", members: [] }],
    [{ name: "x", members: ["A", "a"] }],
    [{ name: "x" }],
  ])("rejects %j", async (body) => {
    expect((await call("POST", "/groups", body)).status).toBe(400);
  });

  it("rejects malformed JSON and unknown groups", async () => {
    expect((await call("POST", "/groups", "{nope")).status).toBe(400);
    expect((await call("GET", "/groups/missing")).status).toBe(404);
  });
});

describe("expenses and balances", () => {
  it("NT$100 split three ways balances in whole dollars", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob", "Cat");
    const { status } = await call("POST", `/groups/${gid}/expenses`, {
      description: "Dinner",
      amount: "100",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann, ids.Bob, ids.Cat] },
    });
    expect(status).toBe(201);
    const { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    expect(g.expenses[0]!.shares.map((s) => s.amountCents)).toEqual([3400, 3300, 3300]);
    expect([net(g, ids.Ann!), net(g, ids.Bob!), net(g, ids.Cat!)]).toEqual([6600, -3300, -3300]);
    expect(g.settlements).toEqual([
      { from: ids.Bob, to: ids.Ann, amountCents: 3300 },
      { from: ids.Cat, to: ids.Ann, amountCents: 3300 },
    ]);
  });

  it("handles exact and percent splits across several expenses", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob", "Cat");
    await call("POST", `/groups/${gid}/expenses`, {
      description: "Hotel",
      amount: "300",
      paidBy: ids.Bob,
      split: {
        mode: "exact",
        shares: [
          { memberId: ids.Ann, amount: "150" },
          { memberId: ids.Bob, amount: "100" },
          { memberId: ids.Cat, amount: "50" },
        ],
      },
    });
    await call("POST", `/groups/${gid}/expenses`, {
      description: "Car",
      amount: "101",
      paidBy: ids.Cat,
      split: {
        mode: "percent",
        shares: [
          { memberId: ids.Ann, percent: "50" },
          { memberId: ids.Bob, percent: "25" },
          { memberId: ids.Cat, percent: "25" },
        ],
      },
    });
    const { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    // Car NT$101 at 50/25/25 -> 50.5/25.25/25.25 -> 51/25/25 (Ann has the largest remainder).
    expect([net(g, ids.Ann!), net(g, ids.Bob!), net(g, ids.Cat!)]).toEqual([-15000 - 5100, 20000 - 2500, -5000 + 10100 - 2500]);
    expect(g.balances.reduce((a, b) => a + b.netCents, 0)).toBe(0);
  });

  it("splits by share weights and keeps the weights as input", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob", "Cat");
    const { status, data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, {
      description: "Cabin",
      amount: "101",
      paidBy: ids.Ann,
      split: {
        mode: "shares",
        shares: [
          { memberId: ids.Ann, weight: 2 },
          { memberId: ids.Bob, weight: 1 },
          { memberId: ids.Cat, weight: 1 },
        ],
      },
    });
    expect(status).toBe(201);
    expect(e.splitMode).toBe("shares");
    // NT$101 at 2:1:1 -> 50.5/25.25/25.25 -> 51/25/25.
    expect(e.shares.map((s) => [s.input, s.amountCents])).toEqual([
      [2, 5100],
      [1, 2500],
      [1, 2500],
    ]);
    const { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    expect([net(g, ids.Ann!), net(g, ids.Bob!), net(g, ids.Cat!)]).toEqual([5000, -2500, -2500]);
  });

  it.each([
    ["negative amount", { amount: "-5" }],
    ["decimal amount", { amount: "1.5" }],
    ["amount over the cap", { amount: "10000001" }],
    ["zero", { amount: "0" }],
    ["number instead of string", { amount: 10 }],
    ["exact shares off by a dollar", { split: { mode: "exact", shares: [{ memberId: 0, amount: "9" }] } }],
    ["decimal exact share", { split: { mode: "exact", shares: [{ memberId: 0, amount: "10.5" }] } }],
    ["percent not 100", { split: { mode: "percent", shares: [{ memberId: 0, percent: "99" }] } }],
    ["unknown split mode", { split: { mode: "weights", memberIds: [] } }],
    ["zero share weight", { split: { mode: "shares", shares: [{ memberId: 0, weight: 0 }] } }],
    ["fractional share weight", { split: { mode: "shares", shares: [{ memberId: 0, weight: 1.5 }] } }],
    ["share weight as string", { split: { mode: "shares", shares: [{ memberId: 0, weight: "2" }] } }],
    ["empty equal split", { split: { mode: "equal", memberIds: [] } }],
    ["empty description", { description: "  " }],
  ])("rejects %s", async (_label, override) => {
    const { gid, ids } = await newGroup("Ann");
    const body = {
      description: "x",
      amount: "10",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann] },
      ...override,
    };
    // Patch placeholder memberId 0 with the real id.
    const json = JSON.stringify(body).replaceAll('"memberId":0', `"memberId":${ids.Ann}`);
    const { status, data } = await call("POST", `/groups/${gid}/expenses`, json);
    expect(status).toBe(400);
    expect(typeof data.error).toBe("string");
  });

  it("rejects members from another group", async () => {
    const a = await newGroup("Ann");
    const b = await newGroup("Zed");
    const { status } = await call("POST", `/groups/${a.gid}/expenses`, {
      description: "x",
      amount: "10",
      paidBy: b.ids.Zed,
      split: { mode: "equal", memberIds: [a.ids.Ann] },
    });
    expect(status).toBe(400);
  });
});

describe("edit, delete, history", () => {
  it("updates balances on edit and delete, keeps revisions, enforces versions", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    const create = {
      description: "Taxi",
      amount: "20",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann, ids.Bob] },
    };
    const { data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, create);
    expect(e.version).toBe(1);

    const { status: s1, data: e2 } = await call<Expense>("PUT", `/groups/${gid}/expenses/${e.id}`, {
      ...create,
      amount: "30",
      paidBy: ids.Bob,
      version: 1,
    });
    expect(s1).toBe(200);
    expect(e2.version).toBe(2);
    let { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    expect(net(g, ids.Ann!)).toBe(-1500);
    expect(net(g, ids.Bob!)).toBe(1500);

    // A second browser still holding version 1 must not overwrite the newer edit.
    const stale = await call("PUT", `/groups/${gid}/expenses/${e.id}`, { ...create, version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.data.details.current.version).toBe(2);
    expect((await call("DELETE", `/groups/${gid}/expenses/${e.id}?version=1`)).status).toBe(409);
    expect((await call("DELETE", `/groups/${gid}/expenses/${e.id}`)).status).toBe(400);

    expect((await call("DELETE", `/groups/${gid}/expenses/${e.id}?version=2`)).status).toBe(204);
    ({ data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`));
    expect(g.expenses).toEqual([]);
    expect(g.balances.every((b) => b.netCents === 0)).toBe(true);
    expect((await call("PUT", `/groups/${gid}/expenses/${e.id}`, { ...create, version: 3 })).status).toBe(404);

    const { data: history } = await call<ExpenseRevision[]>("GET", `/groups/${gid}/expenses/${e.id}/history`);
    expect(history.map((h) => [h.version, h.action, h.snapshot.amountCents])).toEqual([
      [1, "create", 2000],
      [2, "update", 3000],
      [3, "delete", 3000],
    ]);
  });

  it("a failed edit leaves the previous splits intact", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    const { data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, {
      description: "Taxi",
      amount: "20",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann, ids.Bob] },
    });
    const bad = await call("PUT", `/groups/${gid}/expenses/${e.id}`, {
      description: "Taxi",
      amount: "20",
      paidBy: ids.Ann,
      version: 1,
      split: { mode: "exact", shares: [{ memberId: ids.Ann, amount: "5" }] },
    });
    expect(bad.status).toBe(400);
    const { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    expect(g.expenses[0]!.version).toBe(1);
    expect(g.expenses[0]!.shares.map((s) => s.amountCents)).toEqual([1000, 1000]);
  });
});

describe("members", () => {
  it("adds members, blocks duplicates, archives only when unused", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    const { status, data } = await call<GroupSnapshot>("POST", `/groups/${gid}/members`, { name: "Cat" });
    expect(status).toBe(201);
    const cat = data.members.find((m) => m.name === "Cat")!.id;
    expect((await call("POST", `/groups/${gid}/members`, { name: "ann" })).status).toBe(409);

    const { data: e } = await call<Expense>("POST", `/groups/${gid}/expenses`, {
      description: "x",
      amount: "9",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Bob, cat] },
    });
    expect((await call("DELETE", `/groups/${gid}/members/${cat}`)).status).toBe(409);
    await call("DELETE", `/groups/${gid}/expenses/${e.id}?version=1`);
    const removed = await call<GroupSnapshot>("DELETE", `/groups/${gid}/members/${cat}`);
    expect(removed.status).toBe(200);
    expect(removed.data.members.find((m) => m.id === cat)!.archived).toBe(true);
    expect(removed.data.balances.some((b) => b.memberId === cat)).toBe(false);

    // Archived members cannot be used in new expenses, and their name is free again.
    const reuse = await call("POST", `/groups/${gid}/expenses`, {
      description: "x",
      amount: "9",
      paidBy: cat,
      split: { mode: "equal", memberIds: [ids.Ann] },
    });
    expect(reuse.status).toBe(400);
    expect((await call("POST", `/groups/${gid}/members`, { name: "Cat" })).status).toBe(201);
  });
});

describe("persistence and live updates", () => {
  it("survives reopening the database", async () => {
    const path = join(tmp, "persist.db");
    const app1 = createApp(openDb(path)).listen(0);
    await once(app1, "listening");
    const url1 = `http://127.0.0.1:${(app1.address() as AddressInfo).port}/api`;
    const created = (await (
      await fetch(`${url1}/groups`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Persist", members: ["Ann"] }),
      })
    ).json()) as GroupSnapshot;
    app1.close();

    const app2 = createApp(openDb(path)).listen(0);
    await once(app2, "listening");
    const res = await fetch(`http://127.0.0.1:${(app2.address() as AddressInfo).port}/api/groups/${created.id}`);
    expect(((await res.json()) as GroupSnapshot).name).toBe("Persist");
    app2.close();
  });

  it("pushes a change event to other subscribers", async () => {
    const { gid, ids } = await newGroup("Ann");
    const controller = new AbortController();
    const res = await fetch(`${base}/groups/${gid}/events`, { signal: controller.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // ": connected"

    await call("POST", `/groups/${gid}/expenses`, {
      description: "x",
      amount: "1",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann] },
    });
    const { value } = await reader.read();
    expect(decoder.decode(value)).toContain("event: change");
    controller.abort();
  });
});

describe("edge cases", () => {
  it("treats member names case-insensitively beyond ASCII, on every path", async () => {
    expect((await call("POST", "/groups", { name: "t", members: ["Émile", "émile"] })).status).toBe(400);
    const { gid } = await newGroup("Émile");
    expect((await call("POST", `/groups/${gid}/members`, { name: "émile" })).status).toBe(409);
    expect((await call("POST", `/groups/${gid}/members`, { name: "E\u0301MILE" })).status).toBe(409);
  });

  it("caps a group at 50 active members so an equal split can include everyone", async () => {
    const { gid } = await newGroup(...Array.from({ length: 49 }, (_, i) => `M${i}`));
    expect((await call("POST", `/groups/${gid}/members`, { name: "M49" })).status).toBe(201);
    const over = await call("POST", `/groups/${gid}/members`, { name: "M50" });
    expect(over.status).toBe(409);
    const { data: g } = await call<GroupSnapshot>("GET", `/groups/${gid}`);
    const all = g.members.map((m) => m.id);
    const { status } = await call("POST", `/groups/${gid}/expenses`, {
      description: "x",
      amount: "100",
      paidBy: all[0],
      split: { mode: "equal", memberIds: all },
    });
    expect(status).toBe(201);
  });

  it("answers an oversized body with 413, not 500", async () => {
    const { status, data } = await call("POST", "/groups", { name: "x".repeat(200_000), members: ["A"] });
    expect(status).toBe(413);
    expect(typeof data.error).toBe("string");
  });

  it("names a removed member when an open form submits them", async () => {
    const { gid, ids } = await newGroup("Ann", "Bob");
    await call("DELETE", `/groups/${gid}/members/${ids.Bob}`);
    const { status, data } = await call("POST", `/groups/${gid}/expenses`, {
      description: "x",
      amount: "10",
      paidBy: ids.Ann,
      split: { mode: "equal", memberIds: [ids.Ann, ids.Bob] },
    });
    expect(status).toBe(400);
    expect(data.error).toContain("Bob");
  });

  it("migrates a database created before name_key existed", () => {
    const path = join(tmp, "legacy.db");
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE members (id INTEGER PRIMARY KEY, group_id TEXT NOT NULL, name TEXT NOT NULL,
        created_at TEXT NOT NULL, archived_at TEXT);
      CREATE UNIQUE INDEX members_active_name ON members(group_id, name COLLATE NOCASE) WHERE archived_at IS NULL;
      INSERT INTO groups VALUES ('g', 'Old', 'now');
      INSERT INTO members (group_id, name, created_at) VALUES ('g', 'Émile', 'now');
    `);
    legacy.close();
    const db = openDb(path);
    expect(db.prepare("SELECT name_key FROM members").get()).toEqual({ name_key: "émile" });
    expect(() =>
      db.prepare("INSERT INTO members (group_id, name, name_key, created_at) VALUES ('g', 'ÉMILE', 'émile', 'now')").run(),
    ).toThrow(/UNIQUE/);
    db.close();
  });

  it("migrates a database created before the shares split mode without losing splits or history", async () => {
    const path = join(tmp, "pre-shares.db");
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE members (id INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL, name_key TEXT NOT NULL, created_at TEXT NOT NULL, archived_at TEXT);
      CREATE TABLE expenses (id INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        description TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        paid_by INTEGER NOT NULL REFERENCES members(id),
        split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'exact', 'percent')),
        is_payment INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE expense_splits (expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        member_id INTEGER NOT NULL REFERENCES members(id), input_value INTEGER,
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), PRIMARY KEY (expense_id, member_id));
      CREATE TABLE expense_revisions (expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, action TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY (expense_id, version));
      INSERT INTO groups VALUES ('g', 'Old', 'now');
      INSERT INTO members (id, group_id, name, name_key, created_at) VALUES (1, 'g', 'Ann', 'ann', 'now'), (2, 'g', 'Bob', 'bob', 'now');
      INSERT INTO expenses (id, group_id, description, amount_cents, paid_by, split_mode, created_at, updated_at)
        VALUES (1, 'g', 'Dinner', 1000, 1, 'equal', 'now', 'now');
      INSERT INTO expense_splits VALUES (1, 1, NULL, 500), (1, 2, NULL, 500);
      INSERT INTO expense_revisions VALUES (1, 1, 'create', '{}', 'now');
    `);
    legacy.close();

    const app = createApp(openDb(path)).listen(0);
    await once(app, "listening");
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/groups/g`;
    const g = (await (await fetch(url)).json()) as GroupSnapshot;
    expect(g.expenses[0]!.shares.map((s) => s.amountCents)).toEqual([500, 500]);
    expect(net(g, 2)).toBe(-500);
    const history = (await (await fetch(`${url}/expenses/1/history`)).json()) as ExpenseRevision[];
    expect(history).toHaveLength(1);
    const res = await fetch(`${url}/expenses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        description: "Taxi",
        amount: "3",
        paidBy: 2,
        split: { mode: "shares", shares: [{ memberId: 1, weight: 2 }, { memberId: 2, weight: 1 }] },
      }),
    });
    expect(res.status).toBe(201);
    app.close();
  });
});

describe("payments recorded by an earlier version", () => {
  // The "Paid" button and POST /settlements were removed; payments already in a database must keep counting.
  it("still count toward balances, show as payments, and can be deleted", async () => {
    const path = join(tmp, "payments.db");
    const db = openDb(path);
    db.exec(`
      INSERT INTO groups VALUES ('g', 'Old', 'now');
      INSERT INTO members (id, group_id, name, name_key, created_at) VALUES (1, 'g', 'Ann', 'ann', 'now'), (2, 'g', 'Bob', 'bob', 'now');
      INSERT INTO expenses (id, group_id, description, amount_cents, paid_by, split_mode, is_payment, created_at, updated_at)
        VALUES (1, 'g', 'Dinner', 2000, 1, 'equal', 0, '2026-01-01', '2026-01-01'),
               (2, 'g', 'Bob 付款給 Ann', 1000, 2, 'exact', 1, '2026-01-02', '2026-01-02');
      INSERT INTO expense_splits VALUES (1, 1, NULL, 1000), (1, 2, NULL, 1000), (2, 1, 1000, 1000);
    `);
    const app = createApp(db).listen(0);
    await once(app, "listening");
    const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/groups/g`;
    const g = (await (await fetch(url)).json()) as GroupSnapshot;
    expect(g.expenses.find((e) => e.isPayment)?.description).toBe("Bob 付款給 Ann");
    expect(g.settlements).toEqual([]);
    const del = await fetch(`${url}/expenses/2?version=1`, { method: "DELETE" });
    expect(del.status).toBe(204);
    const after = (await (await fetch(url)).json()) as GroupSnapshot;
    expect(after.settlements).toEqual([{ from: 2, to: 1, amountCents: 1000 }]);
    app.close();
  });
});
