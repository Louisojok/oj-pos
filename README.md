# OJ Electronics POS

Offline-first point of sale and business management for **OJ Electronic and Phone Accessories**, Alero Town Board, Nwoya District, Uganda. Prices are in UGX.

The app has three parts that run as one service:

- **Web app (PWA)** — React 18, TypeScript, Tailwind CSS, Vite, installable on Android/desktop, works offline after the first load.
- **API server** — Node.js, Express, TypeScript, Zod, with an embedded PostgreSQL engine (PGlite) for local use or any PostgreSQL server through `DATABASE_URL`.
- **Local data + sync** — IndexedDB (Dexie) holds a full local copy of the shop data and an outbox of pending changes. Changes sync automatically and are idempotent.

## What the app does

| Area | What is included |
| --- | --- |
| POS | Barcode/SKU search, cart, cash / mobile money / bank tenders, quick cash note buttons, held sales (park a cart and resume it later), keyboard shortcuts (F2 scan, F9 complete sale), discounts and price overrides (permission), receipt printing (80 mm thermal or A4) and PDF receipts |
| Refunds | Full refund of a completed sale (permission `sales.refund`): items return to stock, any unpaid credit is cancelled and the money the customer paid is paid back through the cashbook. The sale stays on record as **Refunded** and the audit log keeps the reason |
| Credit sales | Every credit sale is a **request** that the owner must approve or reject. Attendants cannot approve credit. Debt repayments, statements, due dates and owner-only override of the credit limit |
| Products | Categories, subcategories, custom product fields, images, units, SKU/barcode, Excel import/export, archive/restore |
| Inventory | Stock balances, weighted-average cost, stock adjustments (damage, loss, customer return, correction), stocktakes, movement history, low-stock alerts |
| Purchases | Suppliers, purchase receipts (stock + supplier balance update), purchase returns, supplier payments |
| Expenses | Record, edit and reverse operating expenses; posts to the cashbook |
| Cashbook | Open/close cash session, per-channel cashbook (cash, mobile money, bank), cash reconciliation with variance and owner approval |
| Reports | 19 reports with CSV, Excel and PDF export; owner-only audit trail |
| Staff and security | Owner / Manager / Shop Attendant roles, 36 configurable permissions, owner-only accounts, settings, backups, credit decisions, audit logs |
| Look and feel | Blue brand theme, collapsible sidebar (icon rail on desktop), Ctrl+K / Cmd+K command palette to jump to pages, products, customers and receipts, loading skeletons, reduced-motion support, mobile drawer |
| Backups | Encrypted (AES-256-GCM) logical backups, verify, download, restore, upload-restore, optional S3-compatible storage (Cloudflare R2, Backblaze B2, AWS S3, MinIO), scheduled backups |
| Offline | Local sales, customers, stock, purchases, expenses, cashbook, receipts and history work without internet. Visible sync states, Sync Center for failed/conflicting changes |

## Quick start (local)

Requirements: Node.js 20 or newer (tested on Node 24), npm 10 or newer.

```bash
npm install
cp .env.example .env      # optional for local dev; defaults work
npm run dev               # API on http://localhost:4000, web app on http://localhost:3000
```

Open <http://localhost:3000>. On first start the server creates the embedded database in `./data/pg`, applies the migrations, creates the owner account, 14 product categories, 9 expense categories and default shop settings.

### First-run accounts

| Role | Email | Password | Notes |
| --- | --- | --- | --- |
| Owner | `owner@ojelectronics.ug` | `ChangeMe123!` | Full access. Created from `OWNER_*` env values |
| Manager | `manager@ojelectronics.ug` | `Manager123!` | Demo account, only when `SEED_DEMO_STAFF=true` (default outside production) |
| Shop Attendant | `attendant@ojelectronics.ug` | `Attendant123!` | Demo account, only when `SEED_DEMO_STAFF=true` |

**Change the owner password before real use.** Set `SEED_DEMO_STAFF=false` in production to skip the demo staff.

To start with a clean local database, stop the server and delete `./data/pg`.

### Production build (one process)

```bash
npm run build
NODE_ENV=production BACKUP_ENCRYPTION_KEY="<long random secret>" npm start
```

This serves the built app and the API on `PORT` (default `3000`). In production, set `BACKUP_ENCRYPTION_KEY` and either `DATABASE_URL` (PostgreSQL) or a persistent `PGLITE_DIR`. See [DEPLOYMENT.md](DEPLOYMENT.md).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | API (port 4000) and Vite dev server (port 3000) together |
| `npm run dev:api` / `npm run dev:web` | Start only the API or only the web dev server |
| `npm run build` | Type-check client and server, then build `dist/` with the PWA service worker |
| `npm start` | Run the production server (serves `dist/` and API) |
| `npm run typecheck` | Type-check client and server without building |
| `npm test` | Run all Vitest suites |
| `npm run icons` | Regenerate `public/favicon.svg` and PWA icons from `scripts/generate-icons.mjs` |

## Environment variables

Copy `.env.example` to `.env` and edit. Main variables:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4000` dev / `3000` production | API / production server port |
| `NODE_ENV` | `development` | `production` enables static serving, disables demo staff by default, requires a backup key for backups |
| `DATABASE_URL` | empty | PostgreSQL connection string. If set, PGlite is not used |
| `PGLITE_DIR` | `./data/pg` | Folder for the embedded PostgreSQL database when `DATABASE_URL` is empty |
| `PGSSL` | `true` in production, else `false` | TLS for PostgreSQL connections |
| `CORS_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated browser origins allowed to call the API |
| `OWNER_EMAIL`, `OWNER_PASSWORD`, `OWNER_NAME` | see `.env.example` | First-run owner account |
| `SEED_DEMO_STAFF` | `true` outside production | Create/keep the demo manager and attendant accounts |
| `MANAGER_*`, `ATTENDANT_*` | see `.env.example` | Demo staff credentials |
| `SESSION_DAYS` | `30` | Login session lifetime in days |
| `BACKUP_ENCRYPTION_KEY` | dev key | Secret used to encrypt backups. **Must be set in production**; keep it safe, old backups need the same key |
| `BACKUP_DIR` | `./backups` | Local backup folder |
| `BACKUP_SCHEDULE` | `off` | Fallback schedule (`off`, `daily`, `weekly`) when the stored setting is empty. Set the schedule in the app under Settings → Backups |
| `BACKUP_HOUR` | `22` | Hour of day for scheduled backups (server local time) |
| `BACKUP_RETENTION_DAYS` | `30` | Automatic cleanup of old backups |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | empty | Optional S3-compatible storage for backup copies. Cloud uploads are enabled in Settings → Backups |
| `SERVE_STATIC` | `true` in production | Serve `dist/` from the API server |

## Documentation

- [USER_MANUAL.md](USER_MANUAL.md) — day-to-day use for the owner, manager and shop attendant.
- [ADMIN_MANUAL.md](ADMIN_MANUAL.md) — staff accounts, roles and permissions, settings, backups, security.
- [TECHNICAL.md](TECHNICAL.md) — architecture, data model, sync engine, API, operations, build.
- [TESTING.md](TESTING.md) — automated test suites, manual smoke checklist, known gaps.
- [DEVICE_CHECKLIST.md](DEVICE_CHECKLIST.md) — step-by-step real-device checklist: PWA install on Android and Windows, offline sales and reconnect sync, 80 mm thermal and A4 printing.
- [DEPLOYMENT.md](DEPLOYMENT.md) — free hosting (Render + Neon + Cloudflare R2), Docker, production checklist.

## Project layout

```
src/                 React app (pages, components, lib: IndexedDB, sync engine, actions, receipts, exports)
server/              Express API, operations, routes, reports, backups, migrations, tests
shared/              Types, permissions, validation schemas, money/tax calculations shared by app and server
public/              PWA icons and favicon
scripts/             Icon generator
data/, backups/      Local runtime data (git-ignored)
dist/                Production build output (git-ignored)
```

## Screenshots

Taken during the browser check on 29 December 2026 (see `docs/screenshots/`):

- [POS on desktop](docs/screenshots/pos-desktop.png) — cart, quick cash buttons and shortcut hints
- [Refund dialog](docs/screenshots/refund-modal.png) — amount to pay back, method and reason
- [Sales after a refund](docs/screenshots/sales-refunded.png) — the row shows **Refunded** with the reason
- [Dashboard on a phone](docs/screenshots/dashboard-mobile.png) and [command palette](docs/screenshots/command-palette-mobile.png)

## What was verified for this build

Checked on 29 December 2026 in the development sandbox:

- `npx tsc -p tsconfig.json --noEmit` and `npx tsc -p tsconfig.server.json --noEmit` pass.
- `npm run build` passes (Vite build + PWA service worker, 20 precache entries).
- `npm test` passes: 62 tests in 7 files (API, finance, reports, backups/sync, refunds, migrations, calculations).
- Browser check of the production build (29 Dec 2026): sign-in, open cash session, sell a product in the POS, refund it from Sales & Receipts (server confirmed stock restored, refund cashbook entry and status `reversed`), hold and resume a sale, quick cash buttons, command palette navigation and the collapsed sidebar rail. No page errors were seen.
- Dev API + Vite start; login works through the Vite proxy; all page modules compile and serve through Vite.
- A scripted API flow through the dev proxy passed: owner creates product and customer, attendant makes a cash sale, attendant discount is refused (`sales.discount`), attendant credit-limit change is refused (`credit.approve`), attendant credit request stays pending, attendant cannot approve it, owner approval completes the sale and reduces stock, reports and audit trail load, attendant is denied reports.
- The production server (`NODE_ENV=production npm start`) starts with a fresh PGlite database, serves the app, manifest, service worker, SPA routes and `/api/health`.

Not verified here:

- The UI was **not** clicked through in a real browser or on a phone (the cloud browser was not available in this session). Screen layouts, buttons and print output still need a visual check.
- Printing on a real 80 mm thermal printer or A4 printer, and installation as a PWA on Android/Windows/iOS, were not tested. Use [DEVICE_CHECKLIST.md](DEVICE_CHECKLIST.md) for these checks on real devices.
- No live PostgreSQL server was tested; tests and smoke runs used the embedded PGlite engine. The `pg` driver path follows the same SQL and migration files.
- Excel import/export and PDF export were type-checked and built, but no file was opened in Excel or a PDF viewer.
- The app is live at <https://oj-electronics-pos.onrender.com> (Render Free plan + Neon PostgreSQL, Frankfurt). `/api/health`, owner login and the dashboard were checked in a real browser on 30 Dec 2026. Not yet checked on a real phone, on the shop Wi-Fi, or after a long idle period (the Free plan sleeps when idle).
