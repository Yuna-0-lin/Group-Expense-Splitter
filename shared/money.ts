// Pure money logic. Every amount is an integer in minor units (1 NT$ = UNIT); floats never touch money.
// New Taiwan dollars have no decimals, so every amount the API accepts is a whole number of dollars.
// Storage keeps the x100 scale so databases created before the NT$ switch stay valid.

import type { Balance, ExpenseShare, Transfer } from "./types.ts";

export class MoneyError extends Error {}

/** Minor units per NT$ 1. */
export const UNIT = 100;
/** Largest single amount accepted: NT$10,000,000. Keeps every product below 2^53. */
export const MAX_CENTS = 10_000_000 * UNIT;
export const FULL_PERCENT_BP = 10_000; // 100.00% in basis points
/** Largest weight in a "shares" split. Keeps total * weight far below 2^53. */
export const MAX_SHARE_WEIGHT = 100;

const AMOUNT_RE = /^\d{1,8}$/;
const PERCENT_RE = /^(?=\.?\d)(\d{0,3})(?:\.(\d{0,2}))?$/;

/** "125" -> 12500. Rejects decimals, negatives, exponents, separators, and anything non-numeric. */
export function parseCents(raw: string, field = "金額"): number {
  if (!AMOUNT_RE.test(raw.trim())) throw new MoneyError(`${field}必須是整數（新台幣沒有小數），目前為「${raw}」`);
  const cents = Number(raw.trim()) * UNIT;
  if (cents > MAX_CENTS) throw new MoneyError(`${field}超過上限 ${formatCents(MAX_CENTS)}`);
  return cents;
}

/**
 * Normalize an amount typed on a phone into the strict API format: "NT$ 1,234" -> "1234".
 * Decimals are left alone so the API can reject them. The API itself stays strict; this only runs in the UI.
 */
export function normalizeAmountInput(raw: string): string {
  return raw.replace(/NT/gi, "").replace(/[\s$,]/g, "");
}

/**
 * Normalize a percentage typed on a phone: "33,33 %" -> "33.33" (comma as decimal mark), "1,0" -> "1.0".
 */
export function normalizeDecimalInput(raw: string): string {
  const v = raw.replace(/[\s$%]/g, "");
  if (v.includes(".")) return v.replaceAll(",", "");
  if (/^\d*,\d{1,2}$/.test(v)) return v.replace(",", ".");
  return v.replaceAll(",", "");
}

/** "33.33" -> 3333 basis points. */
export function parseBasisPoints(raw: string, field = "百分比"): number {
  const m = PERCENT_RE.exec(raw.trim());
  if (!m) throw new MoneyError(`${field}必須是最多兩位小數的數字，目前為「${raw}」`);
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bp > FULL_PERCENT_BP) throw new MoneyError(`${field}不可超過 100%`);
  return bp;
}

/** 12500 -> "125": the inverse of parseCents, used to pre-fill inputs. */
export function centsToDecimal(cents: number): string {
  return String(Math.round(cents / UNIT));
}

/** 12500 -> "NT$125". */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}NT$${Math.round(Math.abs(cents) / UNIT).toLocaleString("en-US")}`;
}

/** `allocate` in whole NT$ steps: every share is a multiple of UNIT, and shares still sum to `total`. */
function allocateWhole(total: number, weights: number[]): number[] {
  return allocate(total / UNIT, weights).map((n) => n * UNIT);
}

/**
 * Split `total` cents proportionally to integer `weights` (largest remainder method).
 * Result always sums to exactly `total`. Leftover cents go to the largest fractional
 * remainders; ties go to the earlier index, so results are deterministic.
 */
export function allocate(total: number, weights: number[]): number[] {
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) throw new MoneyError("總權重為零，無法分攤");
  const base = weights.map((w) => Math.floor((total * w) / weightSum));
  const remainders = weights.map((w, i) => ({ i, r: (total * w) % weightSum }));
  let leftover = total - base.reduce((a, b) => a + b, 0);
  remainders.sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of remainders) {
    if (leftover === 0) break;
    base[i]! += 1;
    leftover -= 1;
  }
  return base;
}

export type SplitInput =
  | { mode: "equal"; memberIds: number[] }
  | { mode: "exact"; shares: { memberId: number; amount: string }[] }
  | { mode: "percent"; shares: { memberId: number; percent: string }[] }
  | { mode: "shares"; shares: { memberId: number; weight: number }[] };

function assertUniqueMembers(ids: number[]): void {
  if (ids.length === 0) throw new MoneyError("分攤至少要包含一位成員");
  if (new Set(ids).size !== ids.length) throw new MoneyError("分攤名單中有重複的成員");
}

/** Turn a user split description into per-member cents that sum exactly to `totalCents`. */
export function resolveSplit(totalCents: number, split: SplitInput): ExpenseShare[] {
  switch (split.mode) {
    case "equal": {
      assertUniqueMembers(split.memberIds);
      const amounts = allocateWhole(totalCents, split.memberIds.map(() => 1));
      return split.memberIds.map((memberId, i) => ({ memberId, input: null, amountCents: amounts[i]! }));
    }
    case "exact": {
      assertUniqueMembers(split.shares.map((s) => s.memberId));
      const shares = split.shares.map((s) => {
        const cents = s.amount.trim() === "" ? 0 : parseCents(s.amount, "個人金額");
        return { memberId: s.memberId, input: cents, amountCents: cents };
      });
      const sum = shares.reduce((a, s) => a + s.amountCents, 0);
      if (sum !== totalCents) {
        throw new MoneyError(
          `各人金額合計 ${formatCents(sum)}，但這筆支出為 ${formatCents(totalCents)}（相差 ${formatCents(totalCents - sum)}）`,
        );
      }
      return shares;
    }
    case "percent": {
      assertUniqueMembers(split.shares.map((s) => s.memberId));
      const bps = split.shares.map((s) => (s.percent.trim() === "" ? 0 : parseBasisPoints(s.percent)));
      const sum = bps.reduce((a, b) => a + b, 0);
      if (sum !== FULL_PERCENT_BP) {
        throw new MoneyError(`百分比合計 ${(sum / 100).toFixed(2)}%，必須剛好是 100%`);
      }
      const amounts = allocateWhole(totalCents, bps);
      return split.shares.map((s, i) => ({ memberId: s.memberId, input: bps[i]!, amountCents: amounts[i]! }));
    }
    case "shares": {
      assertUniqueMembers(split.shares.map((s) => s.memberId));
      for (const s of split.shares) {
        if (!Number.isInteger(s.weight) || s.weight < 1 || s.weight > MAX_SHARE_WEIGHT) {
          throw new MoneyError(`份數必須是 1 到 ${MAX_SHARE_WEIGHT} 的整數`);
        }
      }
      const amounts = allocateWhole(totalCents, split.shares.map((s) => s.weight));
      return split.shares.map((s, i) => ({ memberId: s.memberId, input: s.weight, amountCents: amounts[i]! }));
    }
  }
}

export interface LedgerEntry {
  paidBy: number;
  amountCents: number;
  shares: { memberId: number; amountCents: number }[];
}

/** Net position per member. Output order follows `memberIds`; nets always sum to 0. */
export function computeBalances(memberIds: number[], entries: LedgerEntry[]): Balance[] {
  const map = new Map<number, Balance>();
  const get = (id: number) => {
    let b = map.get(id);
    if (!b) map.set(id, (b = { memberId: id, paidCents: 0, owedCents: 0, netCents: 0 }));
    return b;
  };
  memberIds.forEach(get);
  for (const e of entries) {
    get(e.paidBy).paidCents += e.amountCents;
    for (const s of e.shares) get(s.memberId).owedCents += s.amountCents;
  }
  for (const b of map.values()) b.netCents = b.paidCents - b.owedCents;
  return [...map.values()];
}

/** One line of a person's cash-flow record. */
export interface MemberLedgerLine {
  expenseId: number;
  description: string;
  createdAt: string;
  isPayment: boolean;
  /** What this member paid out on the entry. */
  paidCents: number;
  /** What this member owes for the entry. */
  owedCents: number;
  /** paid - owed: positive means the group owes them more after this entry. */
  deltaCents: number;
  /** Cumulative sum of deltas up to and including this entry; the last one equals their balance. */
  runningCents: number;
}

/** Every entry that touches `memberId`, oldest first, with a running balance. Entries that don't involve them are skipped. */
export function memberLedger(
  memberId: number,
  entries: (LedgerEntry & Pick<MemberLedgerLine, "description" | "createdAt" | "isPayment"> & { id: number })[],
): MemberLedgerLine[] {
  const ordered = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  let running = 0;
  const lines: MemberLedgerLine[] = [];
  for (const e of ordered) {
    const paidCents = e.paidBy === memberId ? e.amountCents : 0;
    const owedCents = e.shares.filter((s) => s.memberId === memberId).reduce((a, s) => a + s.amountCents, 0);
    if (paidCents === 0 && owedCents === 0) continue;
    const deltaCents = paidCents - owedCents;
    running += deltaCents;
    lines.push({ expenseId: e.id, description: e.description, createdAt: e.createdAt, isPayment: e.isPayment, paidCents, owedCents, deltaCents, runningCents: running });
  }
  return lines;
}

/** Above this many non-zero balances, fall back to greedy (still <= n-1 transfers). */
export const EXACT_SETTLE_LIMIT = 18;

/**
 * Minimum-transfer settlement.
 *
 * With k people holding non-zero balances, the optimum is k - p transfers, where p is the
 * maximum number of disjoint zero-sum groups the people can be partitioned into (each
 * group of size m settles internally with m-1 transfers). We find p with a bitmask DP
 * (O(2^k * k)), then settle each group greedily. Finding the true minimum is NP-hard,
 * so beyond EXACT_SETTLE_LIMIT people we settle everyone greedily.
 */
export function settleUp(balances: Pick<Balance, "memberId" | "netCents">[]): Transfer[] {
  const people = balances.filter((b) => b.netCents !== 0);
  const total = people.reduce((a, b) => a + b.netCents, 0);
  if (total !== 0) throw new Error(`餘額總和必須為零，目前為 ${total}`);
  if (people.length === 0) return [];
  if (people.length > EXACT_SETTLE_LIMIT) return greedySettle(people);

  const k = people.length;
  const full = (1 << k) - 1;
  const sum = new Float64Array(1 << k);
  const dp = new Int8Array(1 << k);
  for (let mask = 1; mask <= full; mask++) {
    const low = 31 - Math.clz32(mask & -mask);
    sum[mask] = sum[mask & (mask - 1)]! + people[low]!.netCents;
    let best = 0;
    for (let i = 0; i < k; i++) if (mask & (1 << i)) best = Math.max(best, dp[mask ^ (1 << i)]!);
    dp[mask] = best + (sum[mask] === 0 ? 1 : 0);
  }

  // Walk back from the full set along a chain of optimal predecessors. Zero-sum masks on
  // that chain cut the people into consecutive groups that each sum to zero.
  const groups: (typeof people)[] = [];
  let mask = full;
  let groupMask = full;
  while (mask) {
    const target = dp[mask]! - (sum[mask] === 0 ? 1 : 0);
    let next = -1;
    for (let i = 0; i < k; i++) {
      if (mask & (1 << i) && dp[mask ^ (1 << i)] === target) {
        next = mask ^ (1 << i);
        break;
      }
    }
    mask = next;
    if (sum[mask] === 0) {
      const g = groupMask ^ mask;
      groups.push(people.filter((_, i) => g & (1 << i)));
      groupMask = mask;
    }
  }
  return groups.flatMap(greedySettle);
}

/** Repeatedly pay the largest debtor to the largest creditor. Each step zeroes at least one person. */
function greedySettle(people: Pick<Balance, "memberId" | "netCents">[]): Transfer[] {
  const order = (a: { memberId: number; amt: number }, b: { memberId: number; amt: number }) =>
    b.amt - a.amt || a.memberId - b.memberId;
  const creditors = people.filter((p) => p.netCents > 0).map((p) => ({ memberId: p.memberId, amt: p.netCents }));
  const debtors = people.filter((p) => p.netCents < 0).map((p) => ({ memberId: p.memberId, amt: -p.netCents }));
  const out: Transfer[] = [];
  while (creditors.length && debtors.length) {
    creditors.sort(order);
    debtors.sort(order);
    const c = creditors[0]!;
    const d = debtors[0]!;
    const amt = Math.min(c.amt, d.amt);
    out.push({ from: d.memberId, to: c.memberId, amountCents: amt });
    c.amt -= amt;
    d.amt -= amt;
    if (c.amt === 0) creditors.shift();
    if (d.amt === 0) debtors.shift();
  }
  return out;
}
