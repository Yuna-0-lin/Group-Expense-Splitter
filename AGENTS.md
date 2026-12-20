# AGENTS.md

Guidance for AI coding agents working in this repo. Human-facing docs live in `README.md`, with a Traditional Chinese translation in `README.zh-TW.md`.

## Run

Requires Node.js >= 22.13 (built-in `node:sqlite`; no database server, nothing native to compile).

```bash
./start.sh                         # Docker: build and start, prints the URL (stop: ./start.sh stop)
npm install
npm start                          # build UI + serve UI and API on http://localhost:3000
DB_PATH=/tmp/scratch.db npm start  # use a throwaway DB; never touch the user's data/app.db
npm run dev                        # API :3000 with reload + Vite :5173 (proxies /api)
```

- App: http://localhost:3000
- API docs (Swagger UI): http://localhost:3000/api/docs
- OpenAPI spec: http://localhost:3000/api/openapi.json

## Verify before finishing

```bash
npm run typecheck
npm test            # vitest: money unit tests + HTTP integration tests, must all pass
```

For UI changes, also run the app and exercise the flow in two different browsers. Live sync and
conflict handling only show up with two clients.

## Map

```
shared/money.ts     pure money logic: parsing, rounding, splits, balances, settle-up (used by server and UI)
shared/types.ts     API request/response types
shared/names.ts     member-name uniqueness key
server/app.ts       Express routes, zod validation, SSE change feed
server/db.ts        SQLite schema, in-place migrations, transaction helper
server/openapi.ts   OpenAPI 3.1 spec served at /api/docs
server/index.ts     entry point; serves web/dist in production
server/*.test.ts    tests
web/src/            React UI
```

## Invariants (do not break)

- **Money is integers in minor units, in whole NT$.** Currency is NT$ (no decimals). Requests carry
  whole-dollar strings (`"100"`); stored values keep the x100 scale (`UNIT`), so every new amount is
  a multiple of 100. Never parse money with floats or accept JSON numbers for amounts.
- **Splits always sum exactly to the total**, using the largest remainder method (`allocate()` via
  `allocateWhole()`). `NT$100 / 3` must stay `3400, 3300, 3300`.
- **The server is authoritative.** Balances and settle-up are computed server-side. The UI may
  reuse `shared/money.ts` only for previews.
- **Expense writes are transactional and versioned.** Updates and deletes require the current
  `version` (otherwise 409), replace splits, and append to `expense_revisions`. Deletes are soft.
- **The shared cash box (公積金) is separate from the per-person ledger** (`pool_entries`). It must never affect balances or the transfer plan, and entries are not attributed to members. `pool.refunds` (equal split of the leftover) is computed server-side and is informational.
- **Members are archived, never hard-deleted.** Names are unique per group by `name_key`.
- **The app only shows the settle-up plan; it does not record payments.** Transfers happen in the
  user's bank app. Old `is_payment` rows may still exist in databases and must keep counting toward balances.
- **Schema changes need a migration** in `server/db.ts`, because existing `data/app.db` files must
  keep working.
- **API changes must update `server/openapi.ts`** and the API table in `README.md` and `README.zh-TW.md`.

## Conventions

- TypeScript strict mode, ESM, `.ts` import extensions.
- Errors: throw `HttpError(status, message)` in routes; 400 validation, 404 missing, 409 conflict.
- Tests cover behavior (rounding, boundaries, conflicts, validation), not implementation details.
