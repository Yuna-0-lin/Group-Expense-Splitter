# Split — group expense splitter

A small full-stack app for friends splitting trip costs. Create a group, add members, log expenses
(split equally, by exact amounts, by percentages, or by shares), and see balances plus a "settle up" plan with
the fewest possible payments. Changes appear live in every open browser.

## Demo

Left: phone-sized browser (Ann). Right: a different browser (Bob). Bottom: the server.

### Create a group and share the link
![Creating a group with Ann, Bob and Cat and opening the link in a second browser](demo/gif/demo-expense-splitter-create_a_group_and_share.gif)
### Add an expense: split equally
![$100 split three ways into 33.34, 33.33 and 33.33 (screenshot from before the NT$ switch)](demo/gif/demo-expense-splitter-add_expense-split_equally.gif)
### Add an expense: split by exact amounts
![Exact amounts that must add up to the total](demo/gif/demo-expense-splitter-add_expense-split_by_amount.gif)
### Add an expense: split by percentage
![Percentage split with cent rounding](demo/gif/demo-expense-splitter-add_expense-split_percent.gif)
### Delete an expense
![Deleting an expense updates balances in both browsers](demo/gif/demo-expense-splitter-delete_expenses.gif)
### Conflicting edits (optimistic concurrency control)
![Two browsers edit the same expense; the second save is rejected with a conflict](demo/gif/demo-expense-splitter-optimistic_concurrency_control.gif)
### Add a member
![Adding a member after the group was created](demo/gif/demo-expense-splitter-add_new_member.gif)
### Remove a member
![Removing a member, blocked while they are in an expense](demo/gif/demo-expense-splitter-delete_member.gif)
### Settle up
![Recording settle-up payments until everyone is square (from before the Paid button was removed)](demo/gif/demo-expense-splitter-settle_the_expenses.gif)
### Data persistence
![Restarting the server keeps all data](demo/gif/demo-data_persistence.gif)

## Run it

Requires **Node.js ≥ 22.13** (uses the built-in `node:sqlite`, so there is nothing native to compile
and no database server to install).

```bash
git clone https://github.com/Jimmy-0/Group-Expense-Splitter.git
cd Group-Expense-Splitter
npm install
npm start            # builds the UI, serves UI + API on http://localhost:3000
```

Data lives in `data/app.db` (override with `DB_PATH=...`, port with `PORT=...`).

Other scripts:

```bash
npm run dev          # API with reload on :3000 + Vite dev server on :5173 (proxies /api)
npm test             # money logic + API integration tests (vitest)
npm run typecheck
```

Open the app on your phone using your machine's LAN IP (`npm run dev` binds Vite to all interfaces).
Over plain `http://<LAN-IP>` the browser hides the share/clipboard APIs, so "Share" shows the link to
copy instead.

### API docs (Swagger)

With the server running (`npm start` or `npm run dev`), open **http://localhost:3000/api/docs**.
The raw OpenAPI 3.1 spec is at http://localhost:3000/api/openapi.json, so you can import it into
Postman or Insomnia or generate a client from it.

To try a full flow in the browser:

1. **Groups → `POST /api/groups` → Try it out → Execute.** The example creates "Lisbon trip" with
   Ann, Bob and Cat. Copy `id` and the member `id`s from the response.
2. **Expenses → `POST /api/groups/{groupId}/expenses`.** Paste the group id, then pick an example from
   the *Examples* dropdown (`equal`, `exact`, `percent`). The examples use member ids 1, 2 and 3,
   which only match the first group in a fresh database; otherwise replace them with the ids from
   step 1.
3. **Groups → `GET /api/groups/{groupId}`** shows balances and the settle-up plan, computed by the
   server.
4. To edit or delete, pass the expense's current `version`. A stale version returns `409`.

Try bad input too: `"amount": "1.5"` or percentages that don't add up to 100 return `400` with a
readable message. `GET /api/groups/{groupId}/events` is a Server-Sent Events stream. It is
documented in the spec, but Swagger UI can't display it; use
`curl -N http://localhost:3000/api/groups/<id>/events` instead.

## Stack

TypeScript end to end: Express 5 + zod on the server, SQLite via `node:sqlite`, React 19 + Vite on
the client. One language means the request/response types (`shared/types.ts`) and the money code
(`shared/money.ts`) are literally the same files on both sides.

```
shared/money.ts     pure money logic: parsing, rounding, splits, balances, settle-up
shared/types.ts     API types
shared/names.ts     member-name normalization (uniqueness key)
server/db.ts        schema, migration, transaction helper
server/app.ts       HTTP API, validation, SSE change feed
server/openapi.ts   OpenAPI 3.1 spec served to Swagger UI
server/index.ts     entry point; also serves the built UI
server/*.test.ts    unit tests (money) and HTTP integration tests (API)
web/src/            React UI
```

## Design decisions

### Money

- **Whole NT$, stored as integers.** The currency is New Taiwan dollars, which have no decimals.
  Amounts travel as whole-dollar strings (`"100"`) and are parsed with a regex; JSON numbers are
  rejected for money. Decimals are rejected, must be > 0, capped at NT$10M so every intermediate
  product stays exact. Stored and returned values (`amountCents`) keep the x100 minor-unit scale
  (NT$1 = 100) so databases created before the NT$ switch stay valid, but every new amount is a
  multiple of 100. The API is strict (no `NT$`, no thousands separators); the UI normalizes what
  people type on phones first (`NT$1,234` → `1234`).
- **Rounding = largest remainder method.** Each person gets the floor of their exact share in
  whole dollars; the leftover dollars go to the largest fractional remainders, ties broken by member
  order. Shares always add up to the total exactly. `NT$100 / 3` → `34, 33, 33`. Percent splits use
  the same code (`NT$101` at 50/25/25 → `51, 25, 25`), and so do share splits (weights 1–100, so a
  couple can count as 2: `NT$101` at 2:1:1 → `51, 25, 25`).
- **Exact splits must add up to the total, percentages to exactly 100%.** The error says by how
  much it's off. I chose to reject rather than silently adjust, because silently moving money is
  the kind of bug people notice on a shared bill.
- **Balances** are `paid − owed` per member and always sum to zero.
- **Settle-up is truly minimal**, not just greedy. With *k* people holding non-zero balances, the
  optimum is *k − p* payments where *p* is the max number of disjoint zero-sum subgroups. A bitmask
  DP finds *p* (O(2ᵏ·k)); each subgroup is then settled greedily. The tests check this against an
  independent brute-force oracle and include a case where plain greedy needs 6 payments and the
  optimum is 5. Above 18 people it falls back to greedy (still ≤ n−1 payments), since the exact
  problem is NP-hard.
- The client imports the same `shared/money.ts` to show a live per-person preview while typing, but
  the **server is authoritative**: it recomputes everything and stores the resolved cents.

### API

Interactive docs are at **http://localhost:3000/api/docs** (see [API docs (Swagger)](#api-docs-swagger)).

| Method | Path | |
| --- | --- | --- |
| `POST` | `/api/groups` | `{ name, members: (string \| { name, emoji? })[] }` |
| `GET` | `/api/groups/:id` | members, expenses, balances, settlements (all computed server-side) |
| `POST` | `/api/groups/:id/members` | `{ name, emoji? }` (`emoji`: exactly one emoji, the profile picture) |
| `PATCH` | `/api/groups/:id/members/:memberId` | `{ emoji?, transferMethods? }`: profile picture and/or how to pay this member, up to 8 `{ method, detail }` entries (`bank`, `linepay`, `jkopay`, `taiwanpay`, `easywallet`, `pxpay`, `pipay`, `paypal`, `other`) that replace the old list; `emoji: null` or `[]` clears |
| `POST` | `/api/groups/:id/pool/entries` | `{ kind: "in" \| "out", amount, note? }`: record whole NT$ going into or out of the shared cash box (公積金); not tied to any member |
| `DELETE` | `/api/groups/:id/pool/entries/:entryId` | soft-deletes an entry |
| `DELETE` | `/api/groups/:id/members/:memberId` | archives; 409 if used in an active expense |
| `POST` | `/api/groups/:id/expenses` | `{ description, category?, amount, paidBy, split }`: `category` is one of `food snack drink lodging transport ticket shopping gift fun medical other`; the UI picks it with emoji buttons and sends the label as `description` |
| `PUT` | `/api/groups/:id/expenses/:expenseId` | same body + `version` |
| `DELETE` | `/api/groups/:id/expenses/:expenseId?version=n` | soft delete |
| `GET` | `/api/groups/:id/expenses/:expenseId/history` | every revision |
| `GET` | `/api/groups/:id/events` | Server-Sent Events: `change` whenever the group changes |

`split` is one of `{ mode: "equal", memberIds }`, `{ mode: "exact", shares: [{ memberId, amount }] }`,
`{ mode: "percent", shares: [{ memberId, percent }] }`, `{ mode: "shares", shares: [{ memberId, weight }] }`
(`weight` is a whole number from 1 to 100).

Validation: zod for shape (400 with per-field details), then money rules (400 with a readable
message), then group membership (payer and every share must be an active member of *this* group;
the error names the person, e.g. when someone was removed while a form was open).
404 for unknown groups/expenses, 409 for conflicts, 413 for oversized bodies.

### Data model

```
groups(id, name, created_at)
members(id, group_id, name, name_key, emoji, transfer_methods, archived_at)      unique active name_key per group
pool_entries(id, group_id, kind, amount_cents, note, created_at, deleted_at)   shared cash box (公積金)
expenses(id, group_id, description, category, amount_cents, paid_by, split_mode, is_payment,
         version, created_at, updated_at, deleted_at)
expense_splits(expense_id, member_id, input_value, amount_cents)
expense_revisions(expense_id, version, action, snapshot, created_at)   append-only
```

- `expense_splits` stores both what the user typed (`input_value`: cents, basis points, or share
  weight) and the resolved `amount_cents`. Balances only read resolved cents; the edit form round-trips the input.
- **Edits keep history consistent:** an edit replaces the splits and appends a revision snapshot in
  one transaction; a delete is a soft delete plus a `delete` revision. Nothing is ever overwritten
  without a trace, and a failed edit leaves the previous splits untouched.
- **Optimistic concurrency:** every write must send the `version` it was based on. If two people
  edit the same expense, the second gets a 409 instead of silently overwriting the first.
- **Members are archived, never deleted**, and only when they are not in any active expense, so old
  revisions still resolve names and balances can never reference a missing person.
- **Member names are unique per group regardless of case or Unicode form** (`Émile` = `émile`).
  SQLite's `NOCASE` only folds ASCII, so the app stores `name_key` (NFKC + lowercase) and indexes
  that. Older databases are migrated in place on startup.
- **Adding a split mode rebuilds `expenses`** on older databases, because SQLite cannot alter a
  `CHECK` constraint. Foreign keys are switched off during the rebuild; otherwise dropping the old
  table would cascade-delete every split and revision.
- **The shared cash box (公積金) is deliberately outside the ledger.** Groups usually keep it as real
  cash in a purse, so there is nothing to settle afterwards and nobody to blame for a street-food
  order that cannot be split fairly. It is just a table of money-in and money-out lines
  (`pool_entries`) and a running balance, which may go negative. Entries are not attributed to
  members, never touch balances or settle-up, and are soft-deleted like expenses. At the end the
  server turns the balance into `pool.refunds`: split equally among active members in whole NT$
  (leftover dollars to the earliest). Positive = hand back, negative = everyone tops up. The UI shows
  it inside 結算; it is informational and is not netted into the transfer plan, because the box has no
  record of who put in what.
- **At most 50 active members per group**, the same as the split-size limit, so an equal split can
  always include everyone.
- **The app stops at the conclusion.** Settle-up is a read-only plan ("Bob pays Ann NT$33"); people
  then transfer in their bank or payment app, so there is no "Paid" button and no payments table.
  Older databases may still hold payments recorded by an earlier version (`is_payment = 1`); they keep
  counting toward balances, show up in the expense list in italics, and can be edited or deleted.

### Frontend

- Mobile first. "Add expense" is a large fixed button; the sheet opens with the amount field focused
  and the numeric keypad (`inputmode="numeric"`), payer pre-selected from "I am" (remembered per
  device), split defaulting to *everyone equally*. Typical entry: amount, tap a category button (🍜 餐飲 is preselected), tap Save.
- 結算 leads with the viewer's own lines ("I am" decides who that is): 💸 who you pay (with their copyable
  transfer info), 👶 還錢 (who pays you), and 🐓 your share of the cash box leftover, plus a one-line total. Everyone
  else's lines are folded away. 我的轉帳資訊 is an accordion that stays open until you save something, then folds
  away; there is no separate list of everyone's info, because it appears in 結算 next to the person you pay. 每人收支總覽 (the old 餘額) is the explanation behind it: net = paid − owed.
- Live sync: each visible page holds an `EventSource`; on `change` it refetches the group snapshot.
  Hidden tabs close their stream and refetch when they become visible again, because browsers allow
  only ~6 HTTP/1.1 connections per host and background streams would starve the foreground tab.
  After any failed action (e.g. a 409) the page also refetches, since a failure usually means the
  view is stale. `EventSource` reconnects by itself after a server restart.

## Tradeoffs and limitations

- **No authentication.** Access is by unguessable group link (72 random bits). Fine for friends on a
  trip; not for anything sensitive.
- **Single currency** per group, no currency symbol choice.
- **SSE fan-out is in-process.** Running several server instances would need Redis pub/sub (or
  Postgres `LISTEN/NOTIFY`) behind `ChangeFeed`.
- **SQLite** is the right size here (one file, transactional, survives restarts). Moving to Postgres
  would mostly mean swapping `db.ts`.
- Leftover cents in equal splits always go to the earliest members in the list, so across many
  expenses the same person can absorb a few extra cents. Rotating the remainder would be fairer.
- `node:sqlite` still prints an "experimental" warning on startup in some Node versions; it's
  harmless.

## What I'd do next

- Rotate or randomize leftover cents across expenses so nobody always pays the extra cent.
- Multi-currency with a per-expense exchange rate captured at entry time.
- Show who changed what (needs lightweight identity: the "I am" choice could be sent with writes).
- Undo for deletes (the revision table already has everything needed).
- Playwright end-to-end tests for the UI flows I verified manually.
- Itemized receipts (split individual line items) and receipt photos.

## How I worked with the AI assistant

I used omp AI agent harness tool for cost optimization concern throughout this project. I made the design decisions up front (integer cents, largest-remainder rounding, server-authoritative math, versioned soft-deleted expenses with a
revision log, SSE for live updates) and reviewed them before any code was written; the assistant then spawn sub agents with predefined prompt to do the tasks including implementation, wrote the tests, and end to end verifications.