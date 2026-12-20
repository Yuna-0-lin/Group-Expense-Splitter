// OpenAPI 3.1 description of the HTTP API. Served at /api/openapi.json and rendered at /api/docs.

import { CATEGORY_IDS } from "../shared/categories.ts";
import { TRANSFER_METHOD_IDS } from "../shared/transfer.ts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object, example?: unknown) => ({
  content: { "application/json": { schema, ...(example === undefined ? {} : { example }) } },
});
const error = (description: string) => ({ description, ...json(ref("Error")) });

const groupId = { name: "groupId", in: "path", required: true, schema: { type: "string" }, example: "a9a18Djkd35X" };
const memberId = { name: "memberId", in: "path", required: true, schema: { type: "integer" } };
const expenseId = { name: "expenseId", in: "path", required: true, schema: { type: "integer" } };

const decimal = (description: string, example: string) => ({
  type: "string",
  pattern: "^\\d{1,8}$",
  description,
  example,
});

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Split — group expense splitter API",
    version: "1.0.0",
    description: [
      "All money is New Taiwan dollars (NT$), which have no decimals. Responses carry **integers in minor units**",
      "(`amountCents`, NT$1 = 100; always a multiple of 100). Money in requests is a **whole-dollar string**",
      "(`\"100\"`, `\"1250\"`; decimals are rejected); JSON numbers are rejected so floating point never",
      "touches money. Balances and the settle-up plan are always computed on the server.",
      "",
      "Errors: `400` invalid input (with per-field `details` for shape errors), `404` unknown group/expense/member,",
      "`409` conflict (stale `version`, duplicate name, member still in use),",
      "`413` body over 100 KB.",
    ].join("\n"),
  },
  servers: [{ url: "/" }],
  tags: [
    { name: "Groups" },
    { name: "Members" },
    { name: "Expenses" },
    { name: "Shared cash box", description: "公積金: a running balance of cash in and out, separate from per-person balances" },
    { name: "Live updates" },
  ],
  paths: {
    "/api/groups": {
      post: {
        tags: ["Groups"],
        summary: "Create a group with its initial members",
        requestBody: { required: true, ...json(ref("CreateGroupInput"), { name: "Lisbon trip", members: ["Ann", "Bob", "Cat"] }) },
        responses: {
          201: { description: "Created", ...json(ref("GroupSnapshot")) },
          400: error("Invalid name, no members, more than 50 members, or duplicate names (case/Unicode-insensitive)"),
        },
      },
    },
    "/api/groups/{groupId}": {
      get: {
        tags: ["Groups"],
        summary: "Everything the UI needs: members, expenses, balances, and the settle-up plan",
        parameters: [groupId],
        responses: {
          200: { description: "OK", ...json(ref("GroupSnapshot")) },
          404: error("Group not found"),
        },
      },
    },
    "/api/groups/{groupId}/members": {
      post: {
        tags: ["Members"],
        summary: "Add a member",
        parameters: [groupId],
        requestBody: { required: true, ...json(ref("AddMemberInput"), { name: "Dan", emoji: "🐶" }) },
        responses: {
          201: { description: "Added", ...json(ref("GroupSnapshot")) },
          400: error("Invalid name"),
          404: error("Group not found"),
          409: error("Name already used by an active member, or the group already has 50 members"),
        },
      },
    },
    "/api/groups/{groupId}/members/{memberId}": {
      patch: {
        tags: ["Members"],
        summary: "Change a member's profile picture and/or transfer info",
        description:
          "Send `emoji` (exactly one emoji) and/or `transferMethods` (up to 8 entries of method + account for others to copy; the list replaces the old one). `emoji: null` or an empty list clears a field.",
        parameters: [groupId, memberId],
        requestBody: { required: true, ...json(ref("UpdateMemberInput"), { emoji: "🐱", transferMethods: [{ method: "bank", detail: "822 1234567890" }, { method: "linepay", detail: "0912345678" }] }) },
        responses: {
          200: { description: "Updated", ...json(ref("GroupSnapshot")) },
          400: error("`emoji` is not exactly one emoji, an unknown `method`, an empty or too long `detail`, too many entries, or neither field was sent"),
          404: error("Group or active member not found"),
        },
      },
      delete: {
        tags: ["Members"],
        summary: "Remove (archive) a member",
        description: "Members are archived, not deleted, so history still resolves their name. Blocked while they are in an active expense.",
        parameters: [groupId, memberId],
        responses: {
          200: { description: "Archived", ...json(ref("GroupSnapshot")) },
          404: error("Group or active member not found"),
          409: error("Member is the payer or in the split of an active expense"),
        },
      },
    },
    "/api/groups/{groupId}/expenses": {
      post: {
        tags: ["Expenses"],
        summary: "Log an expense",
        parameters: [groupId],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: ref("ExpenseInput"),
              examples: {
                equal: {
                  summary: "NT$100 split equally three ways",
                  value: { description: "Dinner", amount: "100", paidBy: 1, split: { mode: "equal", memberIds: [1, 2, 3] } },
                },
                exact: {
                  summary: "Exact amounts (must add up to the total)",
                  value: {
                    description: "Groceries",
                    amount: "50",
                    paidBy: 1,
                    split: {
                      mode: "exact",
                      shares: [
                        { memberId: 1, amount: "20" },
                        { memberId: 2, amount: "20" },
                        { memberId: 3, amount: "10" },
                      ],
                    },
                  },
                },
                percent: {
                  summary: "Percentages (must add up to 100)",
                  value: {
                    description: "Taxi",
                    amount: "101",
                    paidBy: 3,
                    split: {
                      mode: "percent",
                      shares: [
                        { memberId: 1, percent: "50" },
                        { memberId: 2, percent: "25" },
                        { memberId: 3, percent: "25" },
                      ],
                    },
                  },
                },
                shares: {
                  summary: "Shares (a couple counts as 2): NT$101 at 2:1:1",
                  value: {
                    description: "Cabin",
                    amount: "101",
                    paidBy: 1,
                    split: {
                      mode: "shares",
                      shares: [
                        { memberId: 1, weight: 2 },
                        { memberId: 2, weight: 1 },
                        { memberId: 3, weight: 1 },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: "Created", ...json(ref("Expense")) },
          400: error("Bad amount, shares that don't add up, or payer/participant not an active member of this group"),
          404: error("Group not found"),
        },
      },
    },
    "/api/groups/{groupId}/expenses/{expenseId}": {
      put: {
        tags: ["Expenses"],
        summary: "Edit an expense (optimistic concurrency)",
        description: "Send the `version` you loaded. Splits are replaced and a revision is appended in one transaction.",
        parameters: [groupId, expenseId],
        requestBody: { required: true, ...json(ref("UpdateExpenseInput")) },
        responses: {
          200: { description: "Updated; `version` incremented", ...json(ref("Expense")) },
          400: error("Invalid input"),
          404: error("Group or expense not found (or already deleted)"),
          409: {
            description: "Someone else changed the expense; `details.current` is the latest version",
            ...json(ref("Error")),
          },
        },
      },
      delete: {
        tags: ["Expenses"],
        summary: "Delete an expense (soft delete with a revision)",
        parameters: [
          groupId,
          expenseId,
          { name: "version", in: "query", required: true, schema: { type: "integer", minimum: 1 } },
        ],
        responses: {
          204: { description: "Deleted" },
          400: error("Missing version"),
          404: error("Group or expense not found"),
          409: error("Stale version"),
        },
      },
    },
    "/api/groups/{groupId}/expenses/{expenseId}/history": {
      get: {
        tags: ["Expenses"],
        summary: "All revisions of an expense, oldest first (including deleted expenses)",
        parameters: [groupId, expenseId],
        responses: {
          200: { description: "OK", ...json({ type: "array", items: ref("ExpenseRevision") }) },
          404: error("Expense not found in this group"),
        },
      },
    },
    "/api/groups/{groupId}/pool/entries": {
      post: {
        tags: ["Shared cash box"],
        summary: "Record money going into or out of the shared cash box (公積金)",
        description:
          "Not attributed to any member and never part of balances or settle-up: it only moves `pool.balanceCents`. " +
          "A balance below zero is allowed (more was spent than put in).",
        parameters: [groupId],
        requestBody: { required: true, ...json(ref("PoolEntryInput"), { kind: "out", amount: "380", note: "路邊攤" }) },
        responses: {
          201: { description: "Recorded", ...json(ref("PoolEntry")) },
          400: error("Invalid kind, amount (whole NT$ > 0) or note (max 120 characters)"),
          404: error("Group not found"),
        },
      },
    },
    "/api/groups/{groupId}/pool/entries/{entryId}": {
      delete: {
        tags: ["Shared cash box"],
        summary: "Delete a cash box entry (soft delete)",
        parameters: [groupId, { name: "entryId", in: "path", required: true, schema: { type: "integer" } }],
        responses: { 204: { description: "Deleted" }, 404: error("Group or active entry not found") },
      },
    },
    "/api/groups/{groupId}/events": {
      get: {
        tags: ["Live updates"],
        summary: "Server-Sent Events stream",
        description: "Emits `event: change` whenever the group changes; clients refetch the snapshot. Not usable from Swagger UI.",
        parameters: [groupId],
        responses: {
          200: { description: "Event stream", content: { "text/event-stream": { schema: { type: "string" } } } },
          404: error("Group not found"),
        },
      },
    },
  },
  components: {
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" }, details: {} },
        example: { error: "各人金額合計 NT$40，但這筆支出為 NT$50（相差 NT$10）" },
      },
      CreateGroupInput: {
        type: "object",
        required: ["name", "members"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 60 },
          members: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              oneOf: [{ type: "string", minLength: 1, maxLength: 40 }, ref("AddMemberInput")],
              description: "A name, or `{ name, emoji? }`",
            },
          },
        },
      },
      AddMemberInput: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 40 },
          emoji: { type: ["string", "null"], description: "Profile picture: exactly one emoji", example: "🐶" },
        },
      },
      TransferMethod: {
        type: "object",
        required: ["method", "detail"],
        properties: {
          method: { enum: [...TRANSFER_METHOD_IDS], description: "bank = 銀行轉帳, linepay = LINE Pay, jkopay = 街口支付, taiwanpay = 台灣Pay, easywallet = 悠遊付, pxpay = 全支付, pipay = Pi 拍錢包, paypal = PayPal, other = 其他" },
          detail: { type: "string", minLength: 1, maxLength: 100, description: "Account to copy, e.g. \"822 1234567890\" or a phone number", example: "822 1234567890" },
        },
      },
      UpdateMemberInput: {
        type: "object",
        description: "At least one field is required.",
        properties: {
          emoji: { type: ["string", "null"], description: "Exactly one emoji, or null to clear", example: "🐱" },
          transferMethods: { type: "array", maxItems: 8, items: ref("TransferMethod"), description: "Replaces the member's list; [] clears it" },
        },
      },
      ExpenseInput: {
        type: "object",
        required: ["description", "amount", "paidBy", "split"],
        properties: {
          description: { type: "string", minLength: 1, maxLength: 120, description: "Display text. The UI sends the category label" },
          category: { enum: [...CATEGORY_IDS], description: "food, snack, drink, lodging, transport, ticket, shopping, gift, fun, medical, other. Optional; an edit that omits it clears it (PUT replaces the whole expense)" },
          amount: decimal("Whole NT$, > 0, max 10,000,000", "100"),
          paidBy: { type: "integer", description: "Active member id; need not be in the split" },
          split: {
            oneOf: [ref("EqualSplit"), ref("ExactSplit"), ref("PercentSplit"), ref("SharesSplit")],
            discriminator: {
              propertyName: "mode",
              mapping: {
                equal: "#/components/schemas/EqualSplit",
                exact: "#/components/schemas/ExactSplit",
                percent: "#/components/schemas/PercentSplit",
                shares: "#/components/schemas/SharesSplit",
              },
            },
          },
        },
      },
      UpdateExpenseInput: {
        allOf: [
          ref("ExpenseInput"),
          { type: "object", required: ["version"], properties: { version: { type: "integer", minimum: 1 } } },
        ],
      },
      EqualSplit: {
        type: "object",
        required: ["mode", "memberIds"],
        description: "Leftover dollars go to the largest remainders, ties by list order: NT$100 / 3 = 34, 33, 33.",
        properties: {
          mode: { const: "equal" },
          memberIds: { type: "array", minItems: 1, maxItems: 50, uniqueItems: true, items: { type: "integer" } },
        },
      },
      ExactSplit: {
        type: "object",
        required: ["mode", "shares"],
        description: "Shares must add up to exactly the amount.",
        properties: {
          mode: { const: "exact" },
          shares: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              required: ["memberId", "amount"],
              properties: { memberId: { type: "integer" }, amount: decimal("Share, whole NT$", "20") },
            },
          },
        },
      },
      PercentSplit: {
        type: "object",
        required: ["mode", "shares"],
        description: "Percentages (max 2 decimals) must add up to exactly 100. Whole dollars are allocated by largest remainder.",
        properties: {
          mode: { const: "percent" },
          shares: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              required: ["memberId", "percent"],
              properties: {
                memberId: { type: "integer" },
                percent: { type: "string", pattern: "^(?=\\.?\\d)\\d{0,3}(\\.\\d{0,2})?$", example: "33.33" },
              },
            },
          },
        },
      },
      SharesSplit: {
        type: "object",
        required: ["mode", "shares"],
        description:
          "Whole-number weights from 1 to 100; each member owes amount × weight / total weight, whole dollars by largest remainder: " +
          "NT$101 at 2:1:1 = 51, 25, 25.",
        properties: {
          mode: { const: "shares" },
          shares: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              required: ["memberId", "weight"],
              properties: {
                memberId: { type: "integer" },
                weight: { type: "integer", minimum: 1, maximum: 100, example: 2 },
              },
            },
          },
        },
      },
      PoolEntryInput: {
        type: "object",
        required: ["kind", "amount"],
        properties: {
          kind: { enum: ["in", "out"], description: "in = money put into the box, out = money spent from it" },
          amount: decimal("Whole NT$, > 0", "380"),
          note: { type: "string", maxLength: 120, description: "What it was for; optional", example: "路邊攤" },
        },
      },
      PoolEntry: {
        type: "object",
        required: ["id", "kind", "amountCents", "note", "createdAt"],
        properties: {
          id: { type: "integer" },
          kind: { enum: ["in", "out"] },
          amountCents: { type: "integer" },
          note: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      Pool: {
        type: "object",
        description: "The shared cash box (公積金). Separate from the per-person ledger: it never affects balances or settle-up.",
        required: ["inCents", "outCents", "balanceCents", "entries", "refunds"],
        properties: {
          inCents: { type: "integer", description: "Total put in" },
          outCents: { type: "integer", description: "Total spent" },
          balanceCents: { type: "integer", description: "in - out; negative when more was spent than put in" },
          entries: { type: "array", items: ref("PoolEntry"), description: "Active entries, newest first" },
          refunds: {
            type: "array",
            description:
              "What the balance means at the end: split equally among active members in whole NT$ (leftover dollars to the earliest members). Positive = money to hand back, negative = each owes a top-up. Empty when the balance is zero.",
            items: {
              type: "object",
              required: ["memberId", "amountCents"],
              properties: { memberId: { type: "integer" }, amountCents: { type: "integer" } },
            },
          },
        },
      },
      Member: {
        type: "object",
        required: ["id", "name", "emoji", "transferMethods", "archived"],
        properties: {
          id: { type: "integer" },
          name: { type: "string" },
          emoji: { type: ["string", "null"], description: "Profile picture (one emoji) or null" },
          transferMethods: { type: "array", items: ref("TransferMethod"), description: "How to pay this member; empty when not set" },
          archived: { type: "boolean" },
        },
      },
      ExpenseShare: {
        type: "object",
        required: ["memberId", "input", "amountCents"],
        properties: {
          memberId: { type: "integer" },
          input: {
            type: ["integer", "null"],
            description:
              "What was entered: cents (exact), basis points where 1% = 100 (percent), weight (shares), null (equal)",
          },
          amountCents: { type: "integer", description: "Resolved share" },
        },
      },
      Expense: {
        type: "object",
        required: ["id", "description", "amountCents", "paidBy", "splitMode", "isPayment", "version", "createdAt", "updatedAt", "shares"],
        properties: {
          id: { type: "integer" },
          description: { type: "string" },
          category: { type: ["string", "null"], enum: [...CATEGORY_IDS, null], description: "Null for expenses entered before categories existed, and for old payments" },
          amountCents: { type: "integer" },
          paidBy: { type: "integer" },
          splitMode: { enum: ["equal", "exact", "percent", "shares"] },
          isPayment: { type: "boolean", description: "True only for payments recorded by an earlier version (the Paid button was removed). They still count toward balances" },
          version: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          shares: { type: "array", items: ref("ExpenseShare") },
        },
      },
      Balance: {
        type: "object",
        required: ["memberId", "paidCents", "owedCents", "netCents"],
        properties: {
          memberId: { type: "integer" },
          paidCents: { type: "integer" },
          owedCents: { type: "integer" },
          netCents: { type: "integer", description: "paid − owed; positive = gets money back. Sums to 0 across the group." },
        },
      },
      Transfer: {
        type: "object",
        required: ["from", "to", "amountCents"],
        properties: {
          from: { type: "integer", description: "Member who pays" },
          to: { type: "integer", description: "Member who receives" },
          amountCents: { type: "integer", minimum: 1 },
        },
      },
      GroupSnapshot: {
        type: "object",
        required: ["id", "name", "createdAt", "members", "pool", "expenses", "balances", "settlements"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          members: { type: "array", items: ref("Member"), description: "Includes archived members" },
          pool: ref("Pool"),
          expenses: { type: "array", items: ref("Expense"), description: "Active expenses, newest first" },
          balances: { type: "array", items: ref("Balance") },
          settlements: {
            type: "array",
            items: ref("Transfer"),
            description: "Minimum number of payments that clears all balances",
          },
        },
      },
      ExpenseRevision: {
        type: "object",
        required: ["version", "action", "createdAt", "snapshot"],
        properties: {
          version: { type: "integer" },
          action: { enum: ["create", "update", "delete"] },
          createdAt: { type: "string", format: "date-time" },
          snapshot: { description: "The expense as of this version (without version/timestamps)" },
        },
      },
    },
  },
} as const;
