# Deployment guide — OJ Electronics POS

The app builds to one Node.js service: Express serves the API under `/api` and the built PWA in `dist/`. You need one Node host and one PostgreSQL database. Local backups can live on disk, and copies can go to any S3-compatible bucket (for example Cloudflare R2).

> **Status:** live at <https://oj-electronics-pos.onrender.com> (Render Web Service, Free plan, Frankfurt) with Neon PostgreSQL (project `oj-pos`, branch `production`, Frankfurt). Source: <https://github.com/Louisojok/oj-pos> (public, branch `main`). The Render key, GitHub token and Neon key are stored only in Freebuff project secrets; no keys are in this repo. The service was created through the Render API: region Frankfurt, Docker, health check `/api/health`, `DATABASE_URL` set from Neon, migrations 001–003 applied and the owner account seeded on first start. Note: the Render Free plan sleeps after about 15 minutes without traffic, so the first page load can take about one minute. Cloud backup copies (R2/S3) are not configured yet, and `BACKUP_DIR` on Render is ephemeral. The steps below remain the manual path.

## Recommended free starting stack

| Piece | Free option | Why |
| --- | --- | --- |
| App + API | **Render** Web Service (Docker, Free plan) | Runs one container from this repo, HTTPS included, blueprint included (`render.yaml`) |
| Database | **Neon** PostgreSQL (Free plan) | Managed PostgreSQL, works with `DATABASE_URL`; survives redeploys |
| Backup copies | **Cloudflare R2** (free tier) | S3-compatible object storage for encrypted backup copies |

Alternatives that also work: Railway, Fly.io, Koyeb, or any VPS/server with Node 20+ and Docker. On a paid plan you can switch to a paid Render instance, a larger Neon plan, AWS S3, Backblaze B2 or MinIO without code changes. For a small single-shop setup, a mini PC in the shop with `PGLITE_DIR` on its disk and `BACKUP_DIR` copied to a USB drive or R2 also works, but it has no free public URL.

> Render's free Web Service sleeps after idle time and has an ephemeral disk. That is why a **managed database is required** in production: do not rely on `PGLITE_DIR` or `BACKUP_DIR` on a free host. Backups stored only in `BACKUP_DIR` disappear when the service restarts or redeploys unless you also enable cloud backup copies.

## 1. Create the PostgreSQL database (Neon)

1. Sign up at <https://neon.com> and create a project in the region nearest to Uganda (for example Frankfurt or another EU region).
2. Copy the connection string. It looks like `postgresql://user:password@host/dbname?sslmode=require`.
3. Keep it secret. Put it in the host's environment variables as `DATABASE_URL`. The app applies `server/migrations/001_initial.sql` automatically on start and seeds the owner, roles, branch, categories and default settings on first start.

## 2. Deploy the app on Render

### Option A — Blueprint

1. Push this project to a GitHub/GitLab repository you control.
2. In Render choose **New → Blueprint**, pick the repository. Render reads `render.yaml`.
3. Fill the secret values Render asks for:
   - `DATABASE_URL` — the Neon connection string.
   - `OWNER_EMAIL`, `OWNER_PASSWORD`, `OWNER_NAME` — the real owner login; use a strong password.
   - `BACKUP_ENCRYPTION_KEY` — Render generates a random value; keep it visible in your password manager (you need it to restore backups).
4. Deploy. Health check path is `/api/health`.

### Option B — Manual Web Service

1. **New → Web Service**, connect the repository, choose **Docker** as the runtime. Render uses the included `Dockerfile`.
2. Set these environment variables:

| Key | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon connection string |
| `OWNER_EMAIL` | Real owner email |
| `OWNER_PASSWORD` | Strong owner password |
| `OWNER_NAME` | Owner display name (for example `OJ Owner`) |
| `SEED_DEMO_STAFF` | `false` |
| `BACKUP_ENCRYPTION_KEY` | Long random secret (32+ characters). Save it safely |
| `BACKUP_SCHEDULE` | `daily` (can also be set later in Settings → Backups) |
| `BACKUP_HOUR` | `22` (server local time) |
| `S3_*` variables | Optional, see section 4 |

3. Leave `PORT` unset (Render injects it; the Dockerfile defaults to `3000`). `SERVE_STATIC` defaults to `true` in production.
4. Set the health check path to `/api/health`.
5. Deploy, then open the `https://<service>.onrender.com` URL and sign in with the owner account.

> Sessions survive restarts because they are stored in the database. Pending offline changes on staff devices stay on the device and sync when the service is awake again.

### Build and start commands (non-Docker hosts)

Build: `npm ci && npm run build`
Start: `NODE_ENV=production npm start`
Health check: `GET /api/health` → `{"ok":true,"database":"postgres",...}`

The service must run Node 20 or newer. `npm start` uses `tsx` (a production dependency) to run the TypeScript server.

## 3. First login and hardening

1. Open the app over HTTPS. Log in as the owner with the `OWNER_*` values.
2. Change the owner password from the user menu (top-right → Change password).
3. Create real staff accounts under **Employees & Roles** with strong passwords; do not keep demo accounts in production (`SEED_DEMO_STAFF=false`).
4. Review **Settings** — business name, address, phone, receipt footer, receipt prefix and paper width, tax on/off, enabled payment methods, low-stock threshold, credit days, negative stock.
5. On each shop device (phone, tablet or laptop) open the URL, sign in, and use the browser's **Install app / Add to Home screen** to install the PWA. After the first load the app shell is cached and the shop data lives in IndexedDB, so selling continues when the network drops.

## 4. Encrypted backup copies to Cloudflare R2 (recommended)

Backups are encrypted with AES-256-GCM before they leave the server, using `BACKUP_ENCRYPTION_KEY`.

1. In the Cloudflare dashboard create an R2 bucket (for example `oj-pos-backups`) and an R2 API token with Object Read & Write for that bucket.
2. Set these variables on the host:

| Key | Value |
| --- | --- |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `S3_REGION` | `auto` |
| `S3_BUCKET` | `oj-pos-backups` |
| `S3_ACCESS_KEY_ID` | R2 access key ID |
| `S3_SECRET_ACCESS_KEY` | R2 secret access key |
| `S3_FORCE_PATH_STYLE` | `true` |

3. Restart the service. Sign in as owner, open **Backups**, and turn on **Cloud backup copies** (stored as `backup_cloud_enabled` in Settings → Backups). Create a test backup and confirm an object appears in the bucket.
4. In **Backups**, choose the schedule (`daily` or `weekly`) and hour, and keep **Create a backup before restoring** enabled. Automatic backups only run while the service process is awake.

**Key warning:** `BACKUP_ENCRYPTION_KEY` is required to restore. If you lose it, old backup files cannot be decrypted. If you change it, new backups use the new key, but keep the old key to restore older files. Never commit the key to the repository.

## 5. Updates and releases

1. Push changes to your repository; Render redeploys automatically (or redeploy manually).
2. The Docker build runs `npm ci`, then `npm run build`, then starts `npm start`.
3. On start the server re-runs migrations (new migration files must be added to `server/migrations/` and applied by the migration runner).
4. Staff devices receive the new app shell through the service worker (`autoUpdate`, `skipWaiting`) on the next load with internet. Pending outbox changes are kept in IndexedDB across updates.
5. Take a manual backup before major updates.

## 6. Restore from a backup

- **Same database:** owner opens **Backups**, selects an encrypted backup, clicks **Restore**, types `RESTORE` to confirm. The server restores atomically inside a transaction and keeps the backup record and the restoring owner session.
- **New or empty deployment (disaster recovery):** start the new service with the **same `BACKUP_ENCRYPTION_KEY`**, sign in as owner, open **Backups → Restore from uploaded file**, upload the backup file (`.ojbk`), type `RESTORE` to confirm.
- After a restore, staff devices should pull fresh data. If a device still holds old queued changes that conflict, resolve them in **Sync Center**: retry, force (conflicts only, when permitted) or discard.

## 7. Local / on-premises alternative

On a shop computer or mini PC with a static local network:

```bash
npm ci
npm run build
NODE_ENV=production \
  BACKUP_ENCRYPTION_KEY="<long random secret>" \
  PGLITE_DIR=/var/lib/oj-pos/pg \
  BACKUP_DIR=/var/lib/oj-pos/backups \
  BACKUP_SCHEDULE=daily \
  PORT=3000 npm start
```

Run it under a process manager (systemd, PM2, Docker with `--restart unless-stopped`), put HTTPS in front (Caddy, Nginx with a certificate, or Tailscale/Cloudflare Tunnel) because the PWA needs HTTPS for service worker and install (localhost is also allowed by browsers for testing), and copy `BACKUP_DIR` off the machine regularly (R2 or a USB drive). On the local network, phone browsers may need a valid HTTPS certificate to install the PWA.

## 8. Production checklist

- [ ] `NODE_ENV=production`
- [ ] `DATABASE_URL` points to a managed PostgreSQL database (or `PGLITE_DIR` is on persistent, backed-up storage)
- [ ] `BACKUP_ENCRYPTION_KEY` is set and stored in a password manager
- [ ] `OWNER_PASSWORD` is strong, owner password changed after first login
- [ ] `SEED_DEMO_STAFF=false`; demo users removed or deactivated
- [ ] `CORS_ORIGIN` set only if the web app is hosted on a different origin than the API
- [ ] HTTPS works and the PWA installs on a phone
- [ ] Cloud backup copies tested once (bucket shows a backup file)
- [ ] Restore tested once on a staging copy
- [ ] Staff trained on offline sync states and Sync Center
- [ ] Printer paper width (80 mm or A4) selected in Settings and a test receipt printed on the real printer

## 9. Docker without Render

```bash
docker build -t oj-pos .
docker run -d --name oj-pos -p 3000:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgresql://user:pass@host/db?sslmode=require" \
  -e OWNER_EMAIL="owner@example.com" \
  -e OWNER_PASSWORD="a-strong-password" \
  -e BACKUP_ENCRYPTION_KEY="a-long-random-secret" \
  oj-pos
```

For local-only use with embedded PGlite inside Docker, mount volumes for `/app/data` and `/app/backups` and leave `DATABASE_URL` empty.
