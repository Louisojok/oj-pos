# Testing documentation — OJ Electronics POS

## 1. Automated tests

The project uses Vitest. Server tests boot a fresh in-memory PGlite database, apply the real migration, seed the real data and call the Express app through Supertest. No mock business logic is used.

Run all suites:

```bash
npm test
```

Run one suite:

```bash
npx vitest run server/tests/finance.test.ts
npx vitest run shared/calc.test.ts
```

Type-check both sides and build:

```bash
npm run typecheck
npm run build
```

### Current result (30 December 2026)

```
Test Files  7 passed (7)
     Tests  62 passed (62)
```

| Suite | Tests | What it covers |
| --- | --- | --- |
| `shared/calc.test.ts` | 7 | Cart totals without tax, tax-inclusive and tax-exclusive tax, discount cap, rounding, payment status, date helpers |
| `server/tests/api.test.ts` | 23 | Login, wrong password, inactive account, owner-only user management, role permission changes (owner-only permissions cannot be granted), demo staff, audit log, category/subcategory/custom field operations, product create/update/archive, product price permission, duplicate IDs, sync pull filtering, settings validation, report access |
| `server/tests/finance.test.ts` | 11 | Purchases, weighted average cost, supplier balances and payments, purchase returns, cash sales and split payments, credit request and owner-only approval, credit limit override rules, credit repayments, inventory adjustments, stocktake, negative stock refusal, expenses and reversal, cash sessions, reconciliation and approval |
| `server/tests/reports.test.ts` | 6 | Dashboard figures and report totals against known transactions; profit, expense, inventory valuation, low-stock, credit, cashbook, reconciliation, employee sales; audit trail owner-only; date range handling |
| `server/tests/backup-sync.test.ts` | 11 | Backup creation and verification (owner only), encryption/decryption, cloud-copy configuration errors, restore from list and from upload, corrupted upload rejected without data change, delete, sync idempotency (duplicate operation applied once), device registry, pull filtering |
| `server/tests/refunds.test.ts` | 3 | Cash sale refund (permission check, reason required, stock return, refund cashbook entry, audit log, second refund refused), credit sale refund (unpaid debt cancelled with status `cancelled`, customer balance reduced, only money received is paid back, refunded sale excluded from revenue), fully unpaid credit sale refund (no payment method, no cashbook entry, debt cancelled) |
| `server/tests/migrations.test.ts` | 1 | Upgrade from migrations 001–002 to 003: an old refunded credit sale (`paid`, balance 0, sale `reversed`) becomes `cancelled`; a genuinely paid credit sale stays `paid`; an open credit sale stays `approved`; migration is recorded once and a second run applies nothing |

Note: tests set their own owner/manager/attendant credentials (`owner@test.local` etc.) and use `SEED_DEMO_STAFF=true`, so they do not depend on the demo accounts of a running local server.

## 2. What to test when you change code

| Change | Minimum check |
| --- | --- |
| Shared calculations or a new operation | `npx vitest run shared/calc.test.ts` and the related server suite; add an assertion to the suite for new rules |
| Server handler, permission or schema | `npx tsc -p tsconfig.server.json --noEmit` and the matching `server/tests/*.test.ts` suite |
| Frontend page, action or component | `npx tsc -p tsconfig.json --noEmit`; then `npm run build` for bundle errors |
| Backup, sync or auth code | `npx vitest run server/tests/backup-sync.test.ts server/tests/api.test.ts` |
| Anything before release | `npm test` and `npm run build` |

## 3. Checks done for this build

- `npx tsc -p tsconfig.json --noEmit` — pass.
- `npx tsc -p tsconfig.server.json --noEmit` — pass.
- `npm run build` — pass; Vite built the client and generated `dist/sw.js`, `dist/manifest.webmanifest` (16 precache entries).
- `npx vitest run` — 7 files, 62 tests, all pass (after the 30 Dec 2026 review and migration-check passes; see `PROGRESS.md`).
- Browser check (29 Dec 2026) of the production build at 1440 px desktop and 412 px mobile: sign-in, open cash session, POS sale, refund from Sales & Receipts (status Refunded, stock restored, refund `-10,000` cashbook entry and server status `reversed` confirmed through the API), hold and resume a sale, quick cash buttons, command palette (Ctrl+K list, Enter navigation) and collapsed sidebar rail (76 px). No page errors.
- Existing local database upgraded by `002_refunds.sql` on start (then reset to a fresh PGlite folder for the browser check, because two PGlite processes must not use one folder).
- Review pass (30 Dec 2026): fresh production database applied `001_initial.sql`, `002_refunds.sql` and `003_refund_followup.sql`; owner sign-in; command palette opened from the search button, query “cash” listed only Cashbook, Enter opened `/cashbook`, Escape closed the palette after focus moved to a result; Sales & Receipts showed the Refunded tab. Full state check: cash refund dialog (method list, Refund UGX 5,000, Refunded row); fully unpaid credit refund dialog (no method list, Refund and cancel credit, “No money paid back” row); Credit page **Cancelled** row under All credit sales and absent from Fully paid; Customers statement **Refunded** badge; POS hold/resume reset the typed UGX 10,000 payment back to UGX 5,000 with Paid in full. Found and fixed: Credit page React error #310 (`useMemo` below the snapshot guard) and the unpaid-credit refund subtitle. See `PROGRESS.md`.
- Dev stack smoke: API on 4000 with a fresh PGlite folder; Vite on 3000. All 30 page/component/lib modules transformed and served with HTTP 200 through Vite, as did `favicon.svg`, the PWA icons and the manifest. (Vite must allow the preview hostname: start it with `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<preview-hostname>`.)
- Scripted API flow through the Vite proxy (`/api`):
  - owner creates a product with opening stock and a customer with a UGX 500,000 limit;
  - attendant completes a UGX 6,000 cash sale;
  - attendant sale with a UGX 200 discount is refused with `FORBIDDEN` (`sales.discount`);
  - attendant customer create with a credit limit is refused with `FORBIDDEN` (`credit.approve`);
  - attendant credit request is accepted and stays `pending_credit`, and the owner's pulled snapshot shows the pending approval;
  - attendant tries to approve it: refused "Only the business owner can approve or reject a credit sale";
  - owner approves: sale becomes `completed`, payment status `credit`, credit status `approved`, balance UGX 3,000, stock drops from 10 to 7 (2 sold for cash + 1 on credit);
  - attendant snapshot contains only their own approvals (1), no audit logs; `/api/reports/daily_sales` is 403 for the attendant;
  - owner daily sales report and audit trail load (HTTP 200).
- Production smoke: `NODE_ENV=production PORT=3100 ... npm start`-style run with a fresh PGlite folder; `/`, `/manifest.webmanifest`, `/sw.js`, `/cashbook` (SPA fallback) and `/api/health` returned 200.
- Device-use changes (29 Dec 2026): build and tests rerun after the print, PWA manifest and sync fixes listed in `DEVICE_CHECKLIST.md` section 8. Production build checked for: manifest `id`, 16 unique precache entries (no duplicates), `sw.js` navigation fallback and `/api/` network-only route, `apple-touch-icon.png` link, and security headers on the built app.

## 4. Not tested in this environment

For the real-device checks (PWA install on Android and Windows, offline sales and reconnect sync, 80 mm thermal and A4 printing), follow [DEVICE_CHECKLIST.md](DEVICE_CHECKLIST.md). It has the exact steps, the print-dialog settings and a sign-off table.

These items still need a real check by the shop or developer:

1. **Browser UI walk-through.** The cloud browser was unavailable here, so pages were not clicked in a real browser. Check sign-in, POS, receipt modal, credit approval flow, cash close, reports, employees and backups at least once on desktop and once on an Android phone.
2. **Real printers.** Thermal 80 mm and A4 printing, margins and paper cut, plus receipt PDF output in a PDF viewer.
3. **PWA installation and offline operation on real devices.** Install on Android Chrome and Windows Edge, turn off Wi-Fi, sell, print, reconnect and check Sync Center.
4. **Multiple real devices syncing at the same time**, including a deliberate conflict (same product edited on two devices, or stock sold below zero on two devices).
5. **Excel template import/export** opened in Microsoft Excel or LibreOffice, and product/report PDF exports.
6. **PostgreSQL server (not PGlite).** Start with `DATABASE_URL` pointing to a real PostgreSQL instance, confirm migration and a smoke flow.
7. **Encrypted backup round trip with cloud storage** (Cloudflare R2) using real credentials.
8. **Docker image build and Render blueprint deployment** (Docker was not available here; the build was verified only with local Node).

Do not call the system production-ready until items 1–8 have been tried at least once in the target environment.

## 5. Manual smoke checklist

Use a fresh local database (`rm -rf data/pg`, `npm run dev`).

**Accounts and permissions**
- [ ] Owner, manager and attendant can sign in with the seeded credentials.
- [ ] Attendant menu does not show Dashboard, Reports, Expenses, Employees, Settings or Backups; opening `/employees` directly shows "You do not have access".
- [ ] Owner changes a permission for the attendant role; the attendant signs in again and the menu changes.
- [ ] Owner adds an employee; the new employee must change the password at first sign-in.
- [ ] Owner deactivates an employee; that employee is signed out and cannot sign in.
- [ ] Owner resets an employee password; old sessions stop working.

**POS and inventory**
- [ ] Attendant opens a cash session, sells two items with split cash + mobile money, sees the receipt modal, prints to A4 PDF, downloads PDF.
- [ ] Stock counts drop by the sold quantities and Stock movements shows the sale.
- [ ] Cashbook shows the sale entries under the correct channels and session.
- [ ] A sale with more than available stock is blocked (with negative stock off).
- [ ] Discount works for the manager (has `sales.discount`) and is blocked for the attendant.
- [ ] Price override works for the owner and is blocked for the manager (no `sales.price_override` by default).

**Credit**
- [ ] Attendant submits a credit request with the customer selected. Sale shows "Awaiting approval". Stock unchanged.
- [ ] Owner sees the request in Credit → Credit approvals and approves it. Stock drops, debt appears, cashbook shows no cash for the credit part.
- [ ] Owner rejects another request. Sale shows "Rejected"; stock and debt unchanged.
- [ ] Attendant records a repayment (if given `credit.repay`) or owner records one; balance drops, cashbook increases.
- [ ] A credit request above the limit warns the owner; the owner must explicitly override to approve.
- [ ] Credit limit field is hidden/blocked for non-owners.

**Purchases and expenses**
- [ ] Owner records a purchase with partial payment; stock increases, average cost updates, supplier balance equals the unpaid part, cashbook shows the payment.
- [ ] Purchase return reduces stock and supplier balance.
- [ ] Supplier payment reduces the balance and posts to cashbook.
- [ ] Expense with a receipt picture is saved; edit changes the amount and cashbook; reverse restores profit and posts an opposite entry.
- [ ] Supplier, purchase and expense pages are hidden from the attendant and blocked by the API.

**Cashbook**
- [ ] Withdrawal and deposit entries appear in the cashbook and change expected cash.
- [ ] Closing a session with a difference shows the shortage/surplus. If approval is needed, owner approves it in Credit → Cash reconciliations and the adjustment appears in the cashbook.

**Offline and sync**
- [ ] With the app loaded, switch the browser to offline (DevTools → Network → Offline, or turn off device data).
- [ ] Status changes to OFFLINE. Complete a sale, add a customer, adjust stock, record an expense. Each shows PENDING and stays after a page reload.
- [ ] Go back online. Status shows SYNCING then ONLINE. Pending count reaches zero, the server has the sale, and a second device sees it after sync.
- [ ] Stop the API or block `/api`; sell offline; on reconnect everything syncs without duplicates.
- [ ] Create a conflict (sell the last unit on two offline devices, or edit a product price on another device and try to sell at the old price). The losing change appears in Sync Center with a clear message; Retry/Force/Discard behave as described.

**Reports, audit, backups**
- [ ] Each of the 19 reports loads for a date range that includes the test data; CSV, Excel and PDF export download.
- [ ] Attendant gets 403 for reports and cannot open `/audit`.
- [ ] Audit Trail shows sign-ins, price edits, credit decisions, settings changes, backups.
- [ ] Settings changes save and appear on new receipts.
- [ ] Backups: create, verify, download, delete, restore with `RESTORE` confirmation, and upload-restore. Wrong confirm text is rejected. Restore on a test copy first.
- [ ] Scheduled backup runs at the set hour while the server is running and retention removes old files.

## 6. Resetting test data

- Local PGlite: stop the server, delete `data/pg`, start again. The seed runs on the empty database.
- Tests never touch `data/pg`; they use `fs.mkdtemp` backup folders and in-memory databases.
- For a backup/restore test, use a separate `PGLITE_DIR` and `BACKUP_DIR` so the working shop data is not affected.
