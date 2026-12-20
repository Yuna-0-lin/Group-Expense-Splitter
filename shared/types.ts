import type { CategoryId } from "./categories.ts";
import type { TransferMethod } from "./transfer.ts";

// Types shared by the API (server) and the UI (web). All money is integer cents.

export type SplitMode = "equal" | "exact" | "percent" | "shares";

export interface Member {
  id: number;
  name: string;
  /** Profile picture: a single emoji, or null when none was chosen (the UI shows a default). */
  emoji: string | null;
  /** How others can pay this member (bank account, LINE Pay...), in display order. Empty when not set. */
  transferMethods: TransferMethod[];
  archived: boolean;
}

/** One line in the shared cash box (公積金): money put in, or money spent from it. Not attributed to anyone. */
export interface PoolEntry {
  id: number;
  kind: "in" | "out";
  amountCents: number;
  /** What it was for, e.g. "路邊攤" or "每人 1000". May be empty. */
  note: string;
  createdAt: string;
}

/**
 * The shared cash box (公積金): a running balance of what went in and out, kept apart from the per-person
 * ledger. It never affects balances or settle-up.
 */
export interface Pool {
  inCents: number;
  outCents: number;
  /** in - out. Negative means more was spent than was put in. */
  balanceCents: number;
  /** Active entries, newest first. */
  entries: PoolEntry[];
  /**
   * What the remaining balance means at the end: split equally among active members in whole NT$, leftover
   * dollars to the earliest members. Positive = money to hand back, negative = each owes a top-up (the box
   * was overspent). Empty when the balance is zero.
   */
  refunds: { memberId: number; amountCents: number }[];
}

export interface ExpenseShare {
  memberId: number;
  /** Raw user input: cents for "exact", basis points (1% = 100) for "percent", share weight for "shares", null for "equal". */
  input: number | null;
  /** Resolved amount this member owes for the expense. */
  amountCents: number;
}

export interface Expense {
  id: number;
  /** Display text. For a categorised expense it is the category label; older expenses keep their own text. */
  description: string;
  /** Null for expenses entered before categories existed, and for old payments. */
  category: CategoryId | null;
  amountCents: number;
  paidBy: number;
  splitMode: SplitMode;
  /** True only for payments recorded by an earlier version of the app (the feature was removed). They still count toward balances. */
  isPayment: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  shares: ExpenseShare[];
}

export interface Balance {
  memberId: number;
  paidCents: number;
  owedCents: number;
  /** paid - owed. Positive: the group owes this member. Negative: member owes the group. */
  netCents: number;
}

export interface Transfer {
  from: number;
  to: number;
  amountCents: number;
}

/** Request body for POST /pool/entries. */
export interface PoolEntryInput {
  kind: "in" | "out";
  /** Whole NT$ string, e.g. "1000". */
  amount: string;
  note?: string;
}

export interface GroupSnapshot {
  id: string;
  name: string;
  createdAt: string;
  members: Member[];
  pool: Pool;
  expenses: Expense[];
  balances: Balance[];
  settlements: Transfer[];
}

export interface ExpenseRevision {
  version: number;
  action: "create" | "update" | "delete";
  createdAt: string;
  snapshot: Omit<Expense, "version" | "createdAt" | "updatedAt">;
}

/** Request body for creating/updating an expense. Amounts are decimal strings, e.g. "100.00". */
export interface ExpenseInput {
  description: string;
  /** Optional; omitted clears it. The UI sets `description` to the category label. */
  category?: CategoryId;
  amount: string;
  paidBy: number;
  split:
    | { mode: "equal"; memberIds: number[] }
    | { mode: "exact"; shares: { memberId: number; amount: string }[] }
    | { mode: "percent"; shares: { memberId: number; percent: string }[] }
    | { mode: "shares"; shares: { memberId: number; weight: number }[] };
}

export interface ApiError {
  error: string;
  details?: unknown;
}
