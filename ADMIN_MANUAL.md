# Administrator manual — OJ Electronics POS

This manual is for the business owner (and anyone the owner trusts with administration). It covers staff accounts, roles and permissions, business settings, backups, security and recovery.

## 1. First setup checklist

1. Sign in as owner with the `OWNER_EMAIL` / `OWNER_PASSWORD` values set on the server (defaults: `owner@ojelectronics.ug` / `ChangeMe123!`).
2. Change the owner password: account menu (top-right) → **Change password**.
3. Open **Settings** and fill in the real business details, receipt footer, receipt prefix and paper width, tax settings and payment methods.
4. Open **Employees & Roles** and replace the demo accounts with real staff accounts. In production the server does not create demo staff when `SEED_DEMO_STAFF=false`.
5. Create real categories and products (manually or by Excel import).
6. Open **Backups**, confirm cloud backup copies are enabled if `S3_*` variables are set, create a backup, verify it, and download one copy to a safe place.
7. Test restoring a backup on a test database before you depend on it.
8. Install the app on each shop device and train staff with the User Manual.

## 2. Employees and roles

Open **Employees & Roles** (needs internet; owner only). There are two tabs.

### Employees
- **Add employee:** name, email, phone, role, and a first password of at least 8 characters. Share the first password privately. The employee must change it after the first sign-in.
- **Edit employee:** change name, phone, role or active status. Deactivating an employee signs them out on all devices and blocks sign-in. Old sales and records keep their name.
- **Reset password:** choose the employee → **Reset password** → enter and confirm a new password (8+ characters). Their other sessions are signed out and they must change the password at next sign-in.
- **Your own password:** use the account menu → **Change password** (needs your current password). Other sessions of your account are signed out.

### Roles & permissions
- Three system roles exist: **Owner**, **Manager**, **Shop Attendant**. The owner role always has every permission and cannot be reduced.
- The owner can tick or untick permissions for Manager and Shop Attendant, then save. Changes apply to new sign-ins and on the next server check. A role must keep at least the permissions its staff need to work.
- Some permissions are **owner-only** and cannot be given to other roles:
  - `credit.approve` — approve or reject credit sales, override credit limits, set a customer's credit limit
  - `cashbook.approve` — approve cash reconciliation variances
  - `fields.manage` — define custom product fields
  - `audit.view` — view the audit trail
  - `users.manage`, `roles.manage` — manage employees and roles
  - `settings.manage` — change system settings
  - `branches.manage` — manage branches
  - `backups.manage` — create, download, restore and delete backups

### Default permissions

| Permission | Manager | Shop Attendant |
| --- | --- | --- |
| dashboard.view | Yes | – |
| sales.process, sales.view | Yes | Yes |
| sales.view_all | Yes | – (sees own sales) |
| sales.discount | Yes | – |
| sales.price_override | – | – |
| products.view | Yes | Yes |
| products.manage | Yes | – |
| prices.change | – | – |
| categories.manage | Yes | – |
| inventory.view | Yes | Yes |
| inventory.manage | Yes | – |
| customers.view, customers.manage | Yes | Yes |
| credit.request | Yes | Yes |
| credit.repay | Yes | – |
| suppliers.view | Yes | – |
| purchases.view, purchases.manage | Yes | – |
| expenses.view, expenses.manage | Yes | – |
| cash.session | Yes | Yes |
| cashbook.view, cashbook.manage | Yes | – |
| reports.view | Yes | – |

Owner-only permissions are never given to the manager or attendant by default.

### Rules the server always enforces

The server checks permissions for every operation, even when a button is hidden or a request is changed:

- **Credit sales:** every new credit sale is a request. Only the owner (`credit.approve`) can approve or reject it. An attendant cannot approve their own request or change a credit decision.
- **Credit limits:** only the owner can create or change a customer's credit limit above zero.
- **Discounts:** a sale with a discount needs `sales.discount`.
- **Price changes:** changing prices on existing products needs `prices.change` (or owner). Overriding a unit price during a sale needs `sales.price_override` (or owner).
- **Reports:** `reports.view` is needed for business reports; `audit.view` (owner only) for the audit trail.
- **Sale visibility:** without `sales.view_all`, a user sees only their own sales. Their offline data copy contains only their sales, their own cash sessions, their own approvals and no audit logs.
- **Data filtering:** the offline snapshot sent to a device leaves out sections the user cannot view (suppliers, purchases, expenses, full cashbook, audit logs).

## 3. System settings

Open **Settings** (owner only, `settings.manage`). It has five tabs.

### Business profile
- Business name (default `OJ ELECTRONIC AND PHONE ACCESSORIES`)
- Address (default `ALERO TOWN BOARD, NWOYA DISTRICT`)
- Phone, email, tax number
- Logo (upload a small image; shown on receipts if enabled)

### Receipt & tax
- Receipt footer message
- Show tax on receipt, show logo on receipt
- Paper width: 80 mm (thermal) or A4
- Receipt number prefix (default `OJ`; receipts look like `OJ-000001`)
- Tax enabled / disabled, tax rate (default 18%), tax inclusive or exclusive. Tax disabled by default. When enabled, tax is calculated on each sale line by the shared money logic.

### Payments & credit
- Enable or disable cash, mobile money and bank payments. Disabled methods are refused on the server.
- Default credit days (default 14) used for the due date of credit sales.
- Allow negative stock (default off). Leave it off unless you have a clear reason.

### Stock & system
- Low-stock default threshold (default 5) used when a product has no level of its own.
- Product units list (Piece, Box, Pack, Set, Metre, Kilogram, Litre, Pair — editable).
- Sync interval in seconds (default 20).

### Backup schedule
- Schedule: off, daily or weekly; hour of day (server time, default 22); retention days (default 30); cloud backup copies on/off. See section 5.

Settings changes are saved to the local copy immediately and sync to the server. The server validates every value.

## 4. Audit trail

Open **Reports → Audit Trail** or go to `/audit` (owner only). It records important actions with user, time, action, entity and details: sign-ins (including failures), staff changes, password resets, role changes, product and price changes, sales, credit requests and decisions, repayments, purchases, expenses, cash sessions, reconciliations, settings changes, backup creation/restore and sync conflicts.

Use it to answer questions such as "who changed this price?", "who approved this credit?" or "when was the last backup?".

## 5. Backups and restore

Open **Backups** (owner only, `backups.manage`; needs internet).

### What a backup contains
A logical snapshot of all business tables: branches, roles and permissions, users (password hashes, not plain passwords), products, categories, custom fields, images, inventory, customers, suppliers, sales, items, payments, credit sales and repayments, purchases, items, supplier payments, expenses, expense categories, cashbook, cash sessions, reconciliations, approvals and audit logs. Temporary tables (sessions, sync queue) are excluded. The backup is compressed and encrypted with AES-256-GCM using a key derived from `BACKUP_ENCRYPTION_KEY`. In production, backups are refused if the default development key is still in use.

### Creating and verifying
- **Create backup now:** makes an encrypted file, stores it in `BACKUP_DIR`, and if cloud copies are enabled, uploads it to the S3-compatible bucket. A backup is shown as verified only after the file is read back and checked. The backup record stores size, checksum, table counts and storage location.
- **Verify:** downloads and decrypts the stored backup and checks its checksum and contents.
- **Download:** saves the `.ojbk` file to your computer. Keep a copy off the server.
- **Delete:** removes the backup record and file. If it has a cloud copy, that copy is removed too. Deleted backups cannot be restored.
- **Scheduled backups:** run while the server is awake, at the chosen hour. Old backups beyond the retention days are removed automatically. Failures appear in the Backups page (last run status/message) and the audit trail.

### Restoring
- **From the list:** **Restore** on a backup → type `RESTORE` to confirm. The server restores all tables inside one database transaction, so a failed restore changes nothing. The backup record itself and the restoring owner's session are kept.
- **From an uploaded file:** **Restore from uploaded file** → choose the `.ojbk` file → type `RESTORE`. The file must have been made with the same `BACKUP_ENCRYPTION_KEY`. Corrupted or wrong-key files are rejected without changing data.

After a restore:
1. Tell staff to reload the app and let it sync.
2. On each device, open **Sync Center**. Old queued changes from before the restore may conflict with restored data. Retry, force (if allowed) or discard each issue after checking.
3. Create a fresh backup after checking the restored data.

### Rules
- Store `BACKUP_ENCRYPTION_KEY` in a password manager, separate from the server. If you lose it, old backup files cannot be restored.
- Changing the key makes new backups with the new key; keep old keys for old files.
- Do not rely only on `BACKUP_DIR` on a free or ephemeral host. Enable cloud copies to Cloudflare R2 (or S3/B2) and/or download copies regularly.
- A backup test is not complete until a restore has been tried on a separate test deployment.

## 6. Devices

Each browser or installed app gets a device ID, and the server records its name, platform and last user. Devices are used in the sync log and audit trail to trace which device sent a change. A lost or stolen device can be handled by deactivating the employee's account and resetting the password; the employee's session is ended and they cannot sync more changes.

## 7. Security guidance

- Use HTTPS in production. The PWA and passwords need it.
- Set strong, unique passwords for the owner and all staff. Use the first-password + forced change flow for new staff.
- Keep `SEED_DEMO_STAFF=false` in production.
- Do not share the owner account. Create separate owner-approved accounts; give only the permissions each person needs.
- Keep the server and dependencies updated from a tested build.
- Keep the database private: allow connections only from the app host. Put `DATABASE_URL` and other secrets only in the host's environment variables, never in the repository.
- The server applies rate limits (general API traffic and stricter login limits), hashes passwords with bcrypt, stores hashed session tokens, validates all input with Zod, uses parameterised SQL and returns safe error messages.
- Backups are encrypted at rest by the app before upload. The bucket should still be private.
- Review the audit trail after any suspected problem.

## 8. Branches and expansion

The system starts with one default branch, **Alero Main Shop** (`Alero Town Board, Nwoya District`). All stock and cash sessions belong to this branch. The database and permissions already include branch fields so that more branches can be added in a future release. There is no branch management screen in this version; do not promise staff a branch switcher.

To handle growth now: add categories and custom fields, add employees, and use the Reports and audit trail. For a second shop, run a separate database until branch management is added, or contact the developer for the extension.

## 9. Current limits to know

- Reports, audit trail, employee management and backups need internet. Everything else works offline.
- Category images, stock transfers between branches, and per-backup failure emails are not included in this version. Backup failures are shown in the Backups page and the audit trail.
- Credit approval is done by the owner account, not by a separate manager role. If the owner is away, they must sign in on a device and approve; the decision can be queued offline.
