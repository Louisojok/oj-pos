# Technical documentation — OJ Electronics POS

## 1. Architecture

```
┌──────────────────────────── Device (browser / installed PWA) ───────────────────────────┐
│  React 18 + TypeScript + Tailwind + React Router + Recharts                             │
│  Pages read a local snapshot with useSnapshot()                                          │
│  Writes: actions.ts -> optimistic change to snapshot + outbox row (Dexie / IndexedDB)    │
│  syncEngine.ts: push outbox batches -> POST /api/sync/push                               │
│                 then pull filtered snapshot -> GET /api/sync/pull                        │
│  Service worker (vite-plugin-pwa / Workbox): caches app shell; /api is NetworkOnly       │
└───────────────────────────────────────────┬──────────────────────────────────────────────┘
                                            │ HTTPS / JSON (session token)
┌───────────────────────────────────────────▼──────────────────────────────────────────────┐
│  Node.js + Express 4 + TypeScript + Zod                                                  │
│  /api/auth        login, logout, me, change-password                                     │
│  /api/users       employees, roles, role permissions        (owner)                     │
│  /api/sync        push operations, pull snapshot, devices                                │
│  /api/reports     dashboard + 19 reports, exports built client-side                      │
│  /api/backups     encrypted backup, verify, download, restore, upload restore, delete    │
│  /api/health                                                                            │
│  operations/: 33 operation handlers run in a DB transaction with savepoints              │
│  reports.ts, backups.ts, sync.ts, auth.ts, seed.ts, settings.ts, audit.ts, middleware.ts │
└───────────────────────────────────────────┬──────────────────────────────────────────────┘
                                            │ SQL (one query API for both drivers)
┌───────────────────────────────────────────▼──────────────────────────────────────────────┐
│  PostgreSQL: managed server via DATABASE_URL (pg)  │  or embedded PGlite (local / dev)   │
│  server/migrations/001_initial.sql (applied on start, tracked in schema_migrations)       │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

Key idea: **every data change is an operation** with a client-generated UUID. The offline outbox and the server sync log (`sync_queue`) use the same operation ID. This gives offline-first behaviour, retries, and idempotent processing.

## 2. Folder structure

```
package.json, tsconfig.json, tsconfig.server.json, vite.config.ts, vitest.config.ts
index.html, tailwind.config.js, postcss.config.js, .env.example
Dockerfile, .dockerignore, render.yaml
shared/
  types.ts          shared domain and API types (snapshot, entities, sync, reports, settings)
  permissions.ts    35 permissions, owner-only set, default role permissions, role IDs
  schemas.ts        Zod schemas for every operation payload, auth and sync push
  calc.ts           money/tax/cart calculations, date helpers, labels, defaultAppSettings()
  calc.test.ts
src/
  main.tsx, App.tsx (routes + guards + error boundary), index.css
  lib/
    db.ts           Dexie database (cache, outbox, issues), LocalSnapshot, useSnapshot hooks, device ID, doc numbers
    authStore.ts    token + user in localStorage
    auth.tsx        AuthProvider/useAuth, permission helpers
    api.ts          fetch wrapper (token, timeout, ApiError)
    syncEngine.ts   push/pull loop, issue handling, retry/force
    syncContext.tsx SyncProvider/useSync (status, online, syncing, issues, syncNow)
    actions.ts      local-first action functions (optimistic snapshot updates + outbox)
    receipt.ts      receipt HTML (80 mm / A4), print iframe, PDF (jsPDF)
    files.ts        CSV/Excel/PDF report export, blob download, image helper
    productExcel.ts ExcelJS product template/import/export
  components/       ui.tsx (primitives), toast.tsx, Layout.tsx, ReceiptModal.tsx
  pages/            Login, Dashboard, POS, Sales, Products, Categories, Inventory, Customers,
                    Credit, Purchases, Suppliers, Expenses, Cashbook, Reports, Employees,
                    SyncCenter, Backups, Settings
server/
  migrations/001_initial.sql
  src/
    index.ts        startup (db, migrations, seed, HTTP, backup scheduler, graceful shutdown)
    app.ts          Express app, security headers, CORS, rate limits, routes, static serving, errors
    config.ts       env config
    db.ts           Database interface over pg Pool or PGlite, transaction + savepoint helpers, migrations
    auth.ts         bcrypt password hashing, session tokens (hashed in DB), middleware, permission checks
    middleware.ts   security headers, CORS, rate limiter
    errors.ts       AppError / OpError factories (failure, conflict)
    audit.ts        writeAudit
    settings.ts     branches, settings read/write
    seed.ts         idempotent bootstrap (roles, permissions, branch, settings, owner, demo staff, categories)
    serialize.ts    numeric type normalization for money columns
    sync.ts         buildPullSnapshot (permission-filtered)
    reports.ts      getDashboard + getReport for 19 report types
    backups.ts      encrypted backup format, create/verify/restore, scheduler, S3 upload
    operations/     helpers.ts, index.ts (dispatch, idempotency, savepoints), master.ts, sales.ts,
                    credit.ts, purchases.ts, expenses.ts, cash.ts, settings.ts
    routes/         auth.ts, users.ts, sync.ts, reports.ts, backups.ts
  tests/            helpers.ts, api.test.ts, finance.test.ts, reports.test.ts, backup-sync.test.ts
public/             favicon.svg, icons/*.png
scripts/            generate-icons.mjs
```

## 3. Database schema

Three migrations: `server/migrations/001_initial.sql`, `002_refunds.sql` (refund columns on `sales`, the `refund` cashbook type) and `003_refund_followup.sql` (the `cancelled` status for refunded credit sales, with a backfill for earlier refunds, and removal of the unused `idx_sales_refunded_at` index). Money columns use `NUMERIC(14,2)`; IDs are UUIDs except `devices.id` (TEXT, client-generated). Timestamps use `TIMESTAMPTZ`. `schema_migrations` records applied files.

**PGlite is single-process.** Never run two servers (for example `npm run dev` and `npm start`) on the same `PGLITE_DIR` at the same time. Stop one server before you start another that uses the same folder.

| Group | Tables |
| --- | --- |
| Access | `branches`, `roles`, `permissions`, `role_permissions`, `users`, `user_roles`, `sessions`, `devices` |
| Configuration | `system_settings`, `backups` |
| Catalogue | `categories`, `subcategories`, `product_field_definitions`, `products`, `product_custom_fields`, `product_images` |
| Stock | `inventory` (per product + branch: quantity, avg_cost), `stock_movements` (auditable ledger) |
| Customers | `customers` (credit_limit, outstanding_balance) |
| Sales | `sales`, `sale_items`, `payments` |
| Credit | `credit_sales`, `credit_payments`, `approvals` (type `credit_sale` or `cash_reconciliation`) |
| Purchases | `suppliers`, `purchases`, `purchase_items`, `supplier_payments` |
| Expenses | `expense_categories`, `expenses` |
| Cash | `cash_sessions`, `cashbook`, `cash_reconciliations` |
| Audit and sync | `audit_logs`, `sync_queue` |

Important columns:
- `sales`: `status` (`completed`, `pending_credit`, `rejected`, `reversed`), `payment_status` (`paid`, `partial_credit`, `credit`), `subtotal`, `discount`, `tax_amount`, `total`, `amount_paid`, `credit_amount`, `pending_payments` (JSONB up-front tenders for credit requests), `credit_approved_by`, `due_date`, `sale_item.unit_cost` (cost at sale time).
- `stock_movements`: `movement_type` (sale, purchase, purchase_return, adjustment, stocktake, sale_reversal, opening), `quantity` (+/-), `unit_cost`, `reference_type`, `reference_id`, `user_id`, `device_id`.
- `cashbook`: `session_id`, `entry_type` (opening, sale, credit_repayment, expense, expense_reversal, supplier_payment, withdrawal, deposit, adjustment, closing), `channel` (cash, mobile_money, bank), signed `amount`, `reference_type/id`.
- `approvals`: `type`, `reference_id`, `status` (pending/approved/rejected), `requested_by`, `decided_by`, `details` JSONB.
- `sync_queue`: operation `id` primary key, device, user, type, payload, status, result, error, code, timestamps, attempts.
- `sessions`: hashed token, user, expiry, last seen. `users.password_hash` is bcrypt.

Foreign keys and unique constraints protect documents (for example unique receipt numbers, unique sale+credit link, unique product per branch in inventory). Indexes cover dates, statuses, customers, products and references used by reports. Stock quantity is derived from the ledger and kept in `inventory` inside the same transaction.

## 4. Financial rules

- All money is rounded with `round2` using UGX values (no minor units).
- Cart totals live in `shared/calc.ts` (`calculateTotals`): subtotal, discount capped at subtotal, tax (inclusive or exclusive) if enabled, total. The POS preview, optimistic local sale and server sale use the same function.
- **Weighted-average cost:** purchases update `inventory.avg_cost = (old_qty * old_cost + new_qty * unit_cost) / (old_qty + new_qty)`. Sale lines store the cost at sale time, so historical gross profit does not change when prices change later.
- **Sale:** in one transaction, create sale + items + payments, add cashbook entries for each tender to the cashier's open session (auto-opened when a session is missing), reduce stock with sale movements, update customer balance only for credit, and audit.
- **Credit sale:** `credit.request` creates the sale as `pending_credit`, a pending `credit_sales` row and a pending approval. Stock and customer debt do not change yet. `credit.decide` (owner only) either rejects the sale (status `rejected`) or completes it: marks sale `completed`, sets `payment_status`, posts up-front payments and cashbook, takes stock, adds the credit sale balance to the customer, audits. Credit limit: the owner may override with `override_limit`.
- **Repayment:** `credit.repay` reduces the credit sale balance and customer balance, records a `credit_payments` row, and adds a cashbook entry in the receiving user's open session.
- **Cash sessions:** opening balance is an `opening` cashbook entry. Closing compares `opening + sum(cash entries)` (expected) with counted cash. A variance needing approval creates a pending `cash_reconciliation` approval; approval applies the adjustment entry. Only one open session per user is allowed. Credit sales never create cash entries.
- **Expenses:** cash expenses post to the open session; edit adjusts via delta; reverse adds an opposite cashbook entry and marks the expense reversed. Net cash expense = expense minus reversals.
- **Purchases / returns / supplier payments:** update stock, weighted cost, supplier balance and cashbook in one transaction.
- **Stock:** negative stock is refused unless `settings.allow_negative_stock` is true. Stocktakes post the difference as a `stocktake` movement.

## 5. Permissions and authentication

- Login returns an opaque random token (stored hashed in `sessions` with expiry, default 30 days) and the user with role permissions. `Authorization: Bearer <token>` is required for all other API calls. Logout deletes the session. Password change keeps the current session and removes the user's other sessions. User deactivation or password reset ends all their sessions.
- `authMiddleware` loads the user, role and permission keys from the database on every request. `requirePerm(...)` on routes and `requirePerm`/`requireOwner` inside operation handlers enforce permissions. Hiding a button in React is only a convenience.
- The 35 permissions and defaults are in `shared/permissions.ts`. Owner-only permissions are rejected if assigned to another role and are also checked explicitly in operations (for example `creditDecide` requires owner role).
- Sensitive operation checks: `saleCreate` and `creditRequest` require `sales.discount` when discount > 0; customer create/update require `credit.approve` (owner) when a credit limit is set or changed; product price changes require `prices.change`; price override needs `sales.price_override`.
- Pull snapshots are filtered in `server/src/sync.ts`: sales only own unless `sales.view_all`; cash sessions/cashbook own unless `cashbook.view`/`cashbook.manage`; approvals own unless `credit.approve`/`cashbook.approve`; sections without the matching view permission are empty arrays; audit logs only for `audit.view`.
- Rate limits: 900 requests/minute/IP on `/api`; login 20 attempts per 15 minutes per IP+email. `helmet`-style headers are set in `middleware.ts`; CORS is restricted to `CORS_ORIGIN`.
- Every mutating operation and sensitive route writes an `audit_logs` row (user, action, entity, details, IP where available).

## 6. Sync engine

**Local storage (Dexie `oj-pos` database, `src/lib/db.ts`)**
- `cache` table: one row `snapshot` holding the full `LocalSnapshot` (entities, settings, server time, cached_at) and a last-sync timestamp.
- `outbox` table: queued operations `{id, type, payload, created_at, client_seq, base_version, force, ...}`.
- `issues` table: failed or conflicting operations with code, error message, server record and failed time.

**Writing offline (`src/lib/actions.ts`)**
`queueOperation(type, payload, optimistic)` runs in one Dexie transaction: loads the snapshot, applies the optimistic change, stores the snapshot, and adds the outbox row. The UI updates at once. Local validation gives fast feedback; the server validates again.
Every operation row has a UUID (`id`), and the push adds `device_id` (persistent per-browser UUID), `user_id`, `type`, `created_at` and the payload.

**Push (`POST /api/sync/push`)**
Body: `{device: {id, name, platform}, operations: [...]}`. Up to 40 operations per batch. The server processes each operation in order, each in its own transaction:
1. Look up `sync_queue.id` with `FOR UPDATE`. If it exists with status `processed`, return the stored result with `duplicate: true` (idempotency: a retried batch never applies twice).
2. Validate the payload with the Zod schema in `shared/schemas.ts`.
3. Run the handler inside a nested savepoint. Any error rolls back only that handler's work.
4. Upsert `sync_queue` with status `processed`, `failed` or `conflict`, result, error and code. Business changes and the queue record commit together.
Results: `{id, status, result?, code?, error?, server_record?}`.

**Conflicts:** handlers throw `conflict(code, message, details)` (for example `INSUFFICIENT_STOCK`, `PRICE_CHANGED`, `VERSION_CONFLICT` when `base_version` is stale). The server returns `status: 'conflict'` with `server_record`; nothing from that operation is applied. A client can resend a conflict with `force: true`; the handler checks the user's permission before accepting (for example a forced stale sale price still needs `sales.price_override`).

**Pull (`GET /api/sync/pull`)**
Returns the permission-filtered snapshot for the signed-in user. After all queued operations are pushed (or if the outbox is empty), the client pulls and replaces the cached snapshot. If a new local change arrived during the pull, the response is discarded and another loop runs, so optimistic state is never overwritten by an older pull. The loop is bounded (15 passes, 30 push batches per pass).

**Issues:** any result that is not `processed` moves from `outbox` to `issues`. In Sync Center the user can Retry (moves back to outbox), Force (conflicts only; adds `force: true`) or Discard. The outbox row is removed only after the server returns a result, never before.

**Status model:** `online` (navigator.onLine and no pending/error work), `offline`, `syncing`, `pending` (outbox rows waiting), `error` (issues present). Sync runs on an interval (default 20 s, from settings), on `online` events and after each queued change (debounced), and on sign-in.

## 7. Operations

All 33 operation types in `OPERATION_HANDLERS` (`server/src/operations/index.ts`):

- Categories/subcategories/custom fields: `category.create`, `category.update`, `category.delete`, `subcategory.create`, `subcategory.update`, `subcategory.delete`, `field.create`, `field.update`, `field.delete`
- Products: `product.create`, `product.update`, `product.archive`, `product.restore`
- Stock: `stock.adjust`, `stock.stocktake`
- Customers/suppliers: `customer.create`, `customer.update`, `supplier.create`, `supplier.update`
- Sales and credit: `sale.create`, `sale.refund`, `credit.request`, `credit.decide`, `credit.repay`
  - `sale.refund` (permission `sales.refund`) fully reverses a completed sale: items go back to stock as `customer_return` movements; an approved credit sale becomes `cancelled` with balance 0 and the customer's `outstanding_balance` drops by that balance; the money actually received (`total - remaining credit balance`) is paid out as one negative `refund` cashbook entry in the refunding user's session; the sale becomes `reversed` with `refund_amount`, `refund_method`, `refund_reason`, `refunded_at`, `refunded_by`. If nothing was paid yet, no payment method is needed and no cashbook entry is made (`refund_method` is null). A second refund returns the conflict `ALREADY_REFUNDED`. The customer row is locked before the credit sale row, in the same order as debt repayments.
- Purchases: `purchase.create`, `purchase.return`, `supplier.payment`
- Expenses: `expense.create`, `expense.update`, `expense.reverse`
- Cash: `cash.open`, `cash.close`, `cash.entry`, `cash.approve`
- Settings: `settings.update`

Delete operations check that the category/field is not in use before removing it (otherwise they fail with a clear error; deactivate or archive instead). Products are archived, not deleted.

## 8. Reports and exports

`server/src/reports.ts` holds `getDashboard` and `getReport(type, from, to)`. All figures come from SQL over stored records using transaction-time prices and costs; reports never use current product price to value old sales. `GET /api/dashboard` and `GET /api/reports/:type?from=YYYY-MM-DD&to=YYYY-MM-DD` return `ReportResult`:
`{type, title, from, to, columns: [{key, label, align, format}], rows, totals?, summary?}`.
The client renders tables and summary cards and exports CSV, Excel (ExcelJS) and PDF (jsPDF + autotable) in the browser. Report access is per type (`REPORT_ACCESS`); `audit_trail` is owner-only. Reports need internet; the Dashboard page computes its cards locally from the snapshot instead.

Report types: `daily_sales`, `weekly_sales`, `monthly_sales`, `annual_sales`, `gross_profit`, `net_profit`, `expense_analysis`, `inventory_valuation`, `stock_movement`, `low_stock`, `purchase_history`, `customer_credit`, `customer_repayments`, `supplier_balances`, `cashbook`, `cash_reconciliation`, `payment_reconciliation`, `employee_sales`, `audit_trail`.

## 9. Receipts and printing

`src/lib/receipt.ts` builds a `ReceiptDoc` from the sale, items, payments, settings, cashier and customer. `receiptHtml` renders inline CSS for two paper sizes: 80 mm thermal (narrow layout) and A4 (invoice-style). Printing uses a hidden iframe with `srcDoc` and calls print on that iframe (no popup blocker). PDF uses jsPDF with the same data. Printing depends on the device's browser print dialog and printer driver.

## 10. Backups

`server/src/backups.ts`:
- Format: JSON snapshot of `BACKUP_TABLES` with counts → gzip → AES-256-GCM. File = magic `OJBK1`, version, salt (16 B), IV (12 B), auth tag, ciphertext. Key = scrypt(`BACKUP_ENCRYPTION_KEY`, salt).
- `createBackup` writes to `BACKUP_DIR`, then reads back and verifies before marking the record verified. A cloud copy is uploaded to S3 when `settings.backup_cloud_enabled` and `S3_*` are set.
- Restore (file record or uploaded file) validates the format, decrypts, verifies structure, disables triggers via a single transaction (truncate + inserts in FK order), keeps `backups` and the restoring session, and writes an audit row. Uploads use multer in memory with a size limit; failures leave data untouched.
- Scheduler: checks hourly in-process. Schedule comes from the stored `backup_schedule` setting; `BACKUP_SCHEDULE` env is a fallback. `BACKUP_RETENTION_DAYS` removes older verified files.

## 11. Frontend structure

- **Routing:** `src/App.tsx` defines `/login` and a protected layout with all pages. `RequireAuth` redirects to login; `RequirePerm` shows an access-denied page; `HomeRoute` sends users without `dashboard.view` to `/pos`. `/reports` and `/audit` both use the Reports page (audit-only when the user lacks `reports.view`). An error boundary catches render errors.
- **Providers:** `ToastProvider` → `AuthProvider` → `SyncProvider` → `BrowserRouter`.
- **Navigation:** `src/lib/navigation.ts` is the single list of pages, icons and permissions. The sidebar, the page title and the command palette all read it, so they cannot drift apart.
- **Layout:** dark sidebar filtered by permission (collapsible to a 76 px icon rail on desktop, drawer on mobile), top bar with sync status pill and search button, account menu (change password, sign out with a warning if the outbox is not empty). It gates on the first snapshot load (`FirstSyncGate`) with skeleton cards.
- **Command palette:** `components/CommandPalette.tsx` opens with Ctrl+K / Cmd+K or the top-bar search. It lists pages, one Sync now action, and (when you type at least one letter) matching products, customers and receipts. Escape closes it from any element inside it.
- **UI kit:** `components/ui.tsx` provides Card, Button, Input, Select, Modal, Badge, Tabs, Toggle, StatCard, EmptyState, Money, Spinner, table helpers, etc. Tailwind uses a small custom theme (`ink`, `brand`, `mint`).
- **PWA:** `vite-plugin-pwa` with `autoUpdate`, manifest icons `public/icons/icon-192.png`, `icon-512.png`, `maskable-512.png` and `favicon.svg`. Workbox precaches the built shell and uses `NetworkOnly` for `/api/`. Icons are generated by `npm run icons` (sharp).

## 12. Running and configuration

- Dev: `npm run dev` (tsx watch for API on 4000, Vite on 3000 with `/api` proxy to 127.0.0.1:4000).
- Build: `npm run build` = client typecheck + server typecheck + `vite build`.
- Production: `NODE_ENV=production npm start` runs `tsx server/src/index.ts`, serves `dist/` (SPA fallback), port from `PORT` (default 3000). It refuses to mark backups valid in production when the default backup key is in use.
- Database selection: `DATABASE_URL` → `pg` Pool with optional TLS (`PGSSL`); otherwise PGlite in `PGLITE_DIR` (embedded single-connection PostgreSQL, file-backed). Both use the same `Database` interface in `server/src/db.ts`. PGlite is intended for local/dev/single-server use, not multiple app instances.
- Env variables are listed in `.env.example` and the README.

## 13. Known limits and future work

- Single default branch in the UI. Schema includes `branch_id` on inventory, sales, cash sessions and branches, but no branch switcher or stock transfer screen.
- Category images and standalone stock transfer operations are not implemented.
- Reports and audit trail are online-only; the dashboard is local.
- Product images and expense receipt pictures are stored as data URLs inside the JSON snapshot and operation payloads; keep them small. Product image validation limits size. Very large images increase sync payload size.
- No email/SMS notifications (overdue credit, backup failure). Overdue credit is visible in the app and reports; backup failures are visible in the Backups page and audit trail.
- Production has not been load-tested. PGlite handles one process; use managed PostgreSQL with a single app instance (or add a shared session/rate-limit store) if you scale beyond one instance.
- Live PostgreSQL (not PGlite) has not been exercised in this environment; the `pg` adapter and SQL are standard PostgreSQL.
