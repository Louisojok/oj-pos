# Development progress record

Project: OJ Electronics Integrated POS and Business Management System
Location: Alero Town Board, Nwoya District, Uganda
Currency: UGX
Last updated: 29 December 2026

## Phase status

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Architecture and environment (Vite + React + TS + Tailwind, Express + TS, shared code, scripts) | Done |
| 2 | Database design and migration (`server/migrations/001_initial.sql`, 35 tables, indexes, constraints) | Done |
| 3 | Authentication, sessions, employees, roles, permissions, audit logs, owner-only controls | Done |
| 4 | Categories, subcategories, custom product fields, products, images, Excel import/export, archive/restore | Done |
| 5 | POS, cart, discounts, price overrides, split payments, receipt modal, printing (80 mm / A4), PDF | Done |
| 6 | Inventory ledger, weighted average cost, adjustments, stocktake, low-stock, purchases, supplier payments, purchase returns | Done |
| 7 | Customers, suppliers, balances, statements, history | Done |
| 8 | Credit sales requests, owner-only approval, limits and override, repayments, overdue visibility, credit reports | Done |
| 9 | Expenses (with receipt picture, edit, reverse) and cashbook (sessions, reconciliation, owner approval) | Done |
| 10 | Dashboard and 19 reports with date filters and CSV / Excel / PDF export | Done |
| 11 | Offline-first: IndexedDB snapshot + outbox, sync engine, idempotent server queue, conflicts and issues, Sync Center | Done |
| 12 | Receipts and invoices (HTML print, PDF, reprint, settings) | Done |
| 13 | Encrypted backups (create, verify, download, delete, restore, upload-restore, S3-compatible copies, scheduler) | Done |
| 14 | Tests, permissions hardening, build, security headers and rate limits | Done (see gaps) |
| 15 | Deployment files and documentation; actual hosting | Files and docs done; **deployment not done** (no accounts/keys) |

## Business upgrade (29 Dec 2026)

| Area | Change |
| --- | --- |
| Refunds | New offline-capable operation `sale.refund` (permission `sales.refund`, owner has it by default, manager default role too). Migration `002_refunds.sql`. Full refund: stock returns, unpaid credit is cancelled, money received is paid back via the cashbook, sale marked `reversed`/Refunded, audit log entry. Refund button and modal in **Sales & Receipts**; receipt shows a refund banner. |
| POS | Held sales (park and resume a cart, saved per employee on this device), quick cash note buttons with change preview, keyboard shortcuts F2 (scan) and F9 (complete sale). |
| Navigation and UI | Blue brand palette (icons regenerated), collapsible desktop sidebar with icon rail, **Ctrl+K / Cmd+K** command palette (pages, products, customers, receipts, actions), top-bar search, loading skeletons, reduced-motion support, 7/30-day sales chart, refunded sales excluded from dashboard figures. |
| Tests | New `server/tests/refunds.test.ts` (2 tests): cash refund and credit refund rules. Suite now 60 tests in 6 files. |

### Verification (29 Dec 2026, upgrade pass)

- `npm run typecheck`: pass. `npm run build`: pass (16 precache entries).
- `npx vitest run`: 60 passed in 6 files.
- Production server on the existing local database applied `002_refunds.sql` and served the app; then the local PGlite folder was reset for the browser check.
- Browser check of the production build (cloud browser, 1440 x 900 desktop and 412 px mobile): sign-in; open cash session; sell a product in the POS; receipt opens; refund from Sales & Receipts with reason; row shows **Refunded**, and the server pull confirmed `status: reversed`, `refund_amount: 10000`, stock back to 12 and cashbook `-10000`; hold and resume a held sale; quick cash buttons (Exact, 10,000, 20,000, 50,000); command palette opened and Enter navigation worked; sidebar collapsed to 76 px and expanded again. No page errors.
- Found and fixed during the browser check: a React hook-order error on the Sales page (the refund preview `useMemo` was below the snapshot guard and was moved above it).

## Review pass (30 Dec 2026)

Fresh-eyes review of the upgrade. Changes:

| Area | Change |
| --- | --- |
| Refunds | A refunded credit sale now gets status `cancelled` with a backfill for earlier refunds (`003_refund_followup.sql`), so it no longer shows as **Paid** in Credit, Customers or statements. A fully unpaid credit refund needs no payment method, opens no cash session and writes no zero cashbook entry. Payment methods disabled in Settings no longer block refunds. The customer row is locked before the credit sale row (same order as debt repayments). Removed the unused `idx_sales_refunded_at` index. **Sales & Receipts** has a **Refunded** tab; paid and credit columns are empty on refunded rows. |
| Command palette and navigation | `src/lib/navigation.ts` is now the only page list. The sidebar, page title and palette read it with the same permission rule (any listed permission opens the page). Removed the duplicate New sale and Open cashbook palette actions, and the palette now closes with Escape from any element inside it. |
| Held sales and shortcuts | Holding or resuming a sale resets the payment rows, so an amount typed for the previous cart is not reused. F2 and F9 are ignored while a POS dialog is open. Held-sale data read from browser storage is shape-checked. |
| Theme and cleanup | Removed the unused `accent` colour scale, unused `shimmer` keyframe and the stale `orange` badge tone (Required badge is now blue). |
| Tests | `server/tests/refunds.test.ts` now has 3 tests, including a fully unpaid credit refund. New `server/tests/migrations.test.ts` covers the 002 → 003 upgrade path. Suite: 62 tests in 7 files. |

Checks for this pass: `npm run typecheck` pass; `npm run build` pass (16 precache entries); `npx vitest run` 62 passed in 7 files. The production build started on a fresh PGlite database and applied `001_initial.sql`, `002_refunds.sql` and `003_refund_followup.sql`. Browser check: owner sign-in; palette opened from the search button, query “cash” listed only Cashbook, Enter opened `/cashbook`, Escape closed the palette after focus moved to a result; Sales & Receipts showed the Refunded tab.

Browser state check (30 Dec 2026, seeded cash sale, fully unpaid credit sale and second product):

- Cash refund dialog showed the payment method list and **Refund UGX 5,000**. After the refund, the row showed **Refunded**, “UGX 5,000 paid back by Cash” and empty Paid and Credit columns.
- Fully unpaid credit refund dialog showed no payment method list, the “no money is paid back” message and **Refund and cancel credit**. The subtitle was changed to say the unpaid credit is cancelled. After the refund, the row showed **Refunded** and “No money paid back”.
- **Credit & Approvals**: the page first crashed with React error #310. Cause: a `useMemo` sat below the `if (!snapshot) return null;` guard. It is now a plain calculation. After the fix, **Debtors & credit sales** (filter **All credit sales**) showed **Cancelled**, credit UGX 30,000, paid UGX 0, balance UGX 0 and action **Refunded**. The **Fully paid** filter did not list it.
- **Customers** statement for the same customer showed the credit sale as **Refunded**, with no Paid label.
- **POS hold**: added Check Charger, typed UGX 10,000 cash (change UGX 5,000), held as “Check Hold”, then resumed. After Hold the payment amount was empty; after Resume it was UGX 5,000 with **Paid in full** (no change), and the held bar was empty.
- No page errors remained on Sales, Credit, Customers or POS after the fix.

Migration 003 upgrade check (30 Dec 2026): `server/tests/migrations.test.ts` builds an in-memory database with only `001_initial.sql` and `002_refunds.sql` applied, seeds it, and creates three credit sales: an old refunded one left as the 002 code did (sale `reversed`, credit sale `paid` with balance 0), a genuinely paid one and an open one. Running the remaining migrations applied only `003_refund_followup.sql`; the old refunded credit sale became `cancelled`, the fully paid sale stayed `paid`, the open sale stayed `approved`, and a second run applied nothing. The test passed on the first run.

## Verification record (29 Dec 2026)

- Client typecheck: pass.
- Server typecheck: pass.
- Production build (`npm run build`): pass; PWA service worker and manifest generated.
- Automated tests (`npm test`): 58 passed in 5 files.
- Dev servers: API 4000 and Vite 3000 start; login through the proxy works; all 30 frontend modules and PWA assets serve with HTTP 200.
- Scripted API flow through the dev proxy: owner setup, cash sale by attendant, permission refusals for discount and credit limit by attendant, credit request pending, attendant approval refused, owner approval completes sale and reduces stock, report access control, audit trail. All results matched expectations.
- Production server smoke with a fresh PGlite database: app, manifest, service worker, SPA fallback and `/api/health` returned 200.
- `render.yaml`, `Dockerfile`, `.dockerignore` created; Docker build not run here.

## Real-device readiness (29 Dec 2026)

- Added `DEVICE_CHECKLIST.md`: step-by-step checklist and sign-off table for PWA install on Windows and Android, offline sales and reconnect sync, 80 mm thermal and A4 printing.
- Printing fixes: off-screen print frame (not 0 x 0), waits for the logo image, frame kept until `afterprint` (up to 3 minutes) instead of 2 seconds, Android print window with fallback, thermal margins 2 mm with 72 mm content width, table rows kept together across pages.
- PWA fixes: manifest `id` and categories, duplicate precache entries removed, Apple touch icon link corrected, service worker navigation fallback excludes `/api/`.
- Offline fixes: persistent storage request after sign-in; only the signed-in employee's queued changes are pushed, and another employee's pending changes block sync with a clear message.
- Re-verified by type-check, production build and automated tests. Still **not** tried on real phones, computers or printers.

## Additions made during hardening

- Discounts need `sales.discount` on the server for both `sale.create` and `credit.request`.
- Credit limit can only be set or changed by the owner (`credit.approve`); the customer form and POS quick-add hide it for other roles.
- The local optimistic cashbook mirrors the server's automatic cash session for credit approvals, repayments, supplier payments and expenses, so expected cash stays correct offline.
- Custom product fields, product units and settings are validated on the server.
- Pull snapshots are filtered by permission (own sales, own cash, own approvals, no audit logs for non-owners).
- PWA icons and favicon generated from a vector mark (`npm run icons`).

## Known gaps / not done

- **Deployed** on Render (Free plan, Frankfurt) with Neon PostgreSQL (branch `production`, Frankfurt): <https://oj-electronics-pos.onrender.com>. Source repo: <https://github.com/Louisojok/oj-pos> (public, `main`; auto-deploy on push). Free plan sleeps when idle. Cloud backup copies (R2/S3) are not configured yet. Details in `DEPLOYMENT.md`.
- **UI not visually checked in a browser.** The cloud browser was unavailable during the build. Layouts, modals and flows need a click-through on desktop and Android.
- **Not tested on real hardware:** thermal/A4 printers, Android/Windows PWA install, offline multi-device use, Excel/PDF files opened in office apps. Follow `DEVICE_CHECKLIST.md` on the real devices to close this gap.
- **Not tested on a live PostgreSQL server** (only PGlite). The `pg` adapter is implemented and follows the same SQL.
- **Single branch only.** Schema and permission exist for branches, but there is no branch management screen or stock transfer workflow.
- **Category images** are not implemented; **notification emails/SMS** are not implemented.
- Docker image was not built in this environment.
- No git commit was made; the worktree contains the new project files.

## Default accounts for local evaluation (change before real use)

| Role | Email | Password |
| --- | --- | --- |
| Owner | `owner@ojelectronics.ug` | `ChangeMe123!` |
| Manager (demo) | `manager@ojelectronics.ug` | `Manager123!` |
| Shop Attendant (demo) | `attendant@ojelectronics.ug` | `Attendant123!` |

Demo staff are created only when `SEED_DEMO_STAFF` is true (default outside production).
