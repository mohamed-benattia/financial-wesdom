# Deployment & operations runbook

Two supported ways to run the Financial Command Center in production:

| | **A. Render + Neon (free, recommended)** | **B. Docker Compose on your own server** |
|---|---|---|
| You maintain | nothing (managed) | OS updates, Docker, TLS proxy, disk |
| Database | Neon PostgreSQL, EU region, point-in-time restore | PostgreSQL 17 container with a volume |
| Cost to start | free tiers (service sleeps when idle) | a small VPS (~5 €/month) |
| Backups | nightly encrypted dump by GitHub Actions + Neon history | same script, run by cron on the host |

Both use the same code, the same migrations and the same environment variables.

---

## 0. Before you start (once)

1. **Generate the application secrets** (keep them in your password manager):
   ```bash
   pnpm --silent --filter @fcc/web secrets
   # APP_ENCRYPTION_KEY=…   (encrypts two-factor secrets at rest)
   # SETUP_TOKEN=…          (required once, to create the owner account)
   ```
2. **Create the backup key pair** with [age](https://age-encryption.org):
   ```bash
   age-keygen -o fcc-backup-key.txt     # prints "Public key: age1…"
   ```
   The **public** key (`age1…`) is what servers use to encrypt backups. The **private** key file
   decrypts them: store it offline (password manager attachment + a USB key). Without it, backups
   cannot be read — by anyone, including you.

---

## A. Render + Neon

### A.1 Database (Neon)
1. Create a Neon project in an **EU region** (e.g. Frankfurt), PostgreSQL 17, database `fcc`.
2. Copy two connection strings from the dashboard:
   - the **pooled** one (host contains `-pooler`) → used by the app;
   - the **direct** one → used for migrations and backups.
   Both must include `sslmode=require`.
3. Apply the schema from your machine:
   ```bash
   DATABASE_URL='postgres://…direct…?sslmode=require' pnpm --filter @fcc/web db:migrate
   # ✓ Database up to date (postgres, migrations from …/apps/web/drizzle)
   ```

### A.2 Application (Render, free web service)
Vercel is not reachable from every network (it is blocked on some corporate networks), so the app runs
on **Render** instead. The repository contains `render.yaml`, a Blueprint that defines the service.
1. Push the repository to GitHub (see the visibility note in section E) and in Render choose
   **New → Blueprint**, select the repository and keep the `render.yaml` defaults
   (Node 24, Frankfurt, free plan, build `pnpm --filter @fcc/web build`, start `pnpm --filter @fcc/web start`,
   health check `/api/health`).
2. Render asks for the secrets marked `sync: false`. Enter:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Neon **pooled** connection string (with `sslmode=require`) |
   | `APP_ENCRYPTION_KEY` | from step 0 |
   | `SETUP_TOKEN` | from step 0 |

   `DATABASE_POOL_MAX=3`, `SESSION_TTL_DAYS=14` and `NODE_ENV=production` are already set by the Blueprint.
   Leave `AUTO_MIGRATE` unset: migrations are applied explicitly with `db:migrate` (step A.1.3).
3. Deploy. Render gives the service an `https://<name>.onrender.com` address; check
   `https://<name>.onrender.com/api/health` → `{"status":"ok"}`, then open `/setup`, enter the setup token
   and create the owner account.
4. In **Settings → Security**, enable two-factor authentication.

**Free-plan limits:** the service sleeps after about 15 minutes without traffic, so the first request after
a pause takes a few seconds to wake it. It is a free tier; check Render's current limits before relying on it
for anything critical.

### A.3 Releasing updates
1. If the release adds files under `apps/web/drizzle/`, run `db:migrate` against Neon first (step A.1.3).
   Migrations only add or alter structures; they are applied in order and recorded, so running the
   command twice is harmless.
2. Merge to `main` → Render redeploys automatically (auto-deploy is on by default for Blueprints).
   CI (`.github/workflows/ci.yml`) type-checks, runs all tests and builds on every push and pull request.

---

## B. Docker Compose (self-hosted)

### B.1 Install
```bash
git clone <your private repo> fcc && cd fcc
cp .env.example .env
# edit .env: POSTGRES_PASSWORD (long random), APP_ENCRYPTION_KEY, SETUP_TOKEN
docker compose up -d --build
docker compose logs -f app        # wait for "Ready"
```
The image runs the engine test suite during the build (a failing financial test fails the build),
runs as a non-root user, and applies migrations at start (`AUTO_MIGRATE=true`, single instance).
The app listens on `127.0.0.1:3000` only.

### B.2 HTTPS with Caddy
Install Caddy on the host and point a DNS record at the server, then `/etc/caddy/Caddyfile`:
```
finance.example.com {
    reverse_proxy 127.0.0.1:3000
    encode zstd gzip
}
```
`sudo systemctl reload caddy` — certificates are obtained and renewed automatically. Open only ports
80 and 443 in the firewall (`ufw allow 80,443/tcp`), keep SSH key-only.

Then open `https://finance.example.com/setup`, create the owner with the setup token, and enable
two-factor authentication.

### B.3 Updates
```bash
git pull && docker compose up -d --build
```

---

## C. Backups

A logical dump (`pg_dump`, custom format) is encrypted with your **age public key** before it touches
any disk. Only ciphertext is ever stored by GitHub or the server.

### C.1 Nightly backups with GitHub Actions (option A)
1. In Neon, create a read-only role for backups:
   ```sql
   CREATE ROLE fcc_backup LOGIN PASSWORD '<long random>';
   GRANT CONNECT ON DATABASE fcc TO fcc_backup;
   GRANT USAGE ON SCHEMA public, drizzle TO fcc_backup;
   GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO fcc_backup;
   GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fcc_backup;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO fcc_backup;
   ```
2. In the GitHub repository: **Settings → Secrets and variables → Actions**
   - secret `DATABASE_URL` = direct connection string of `fcc_backup`
   - secret `BACKUP_AGE_RECIPIENT` = your `age1…` public key
   - variable `BACKUPS_ENABLED` = `true`
3. `.github/workflows/backup.yml` runs every night (and on demand from the Actions tab). Each run
   keeps one encrypted file as a workflow artifact for **90 days**. Download it from the run page.

Neon's point-in-time restore is a second, independent safety net (retention depends on your plan).

### C.2 Backups on your own server (option B)
```bash
# /etc/cron.d/fcc-backup — every night at 02:17, keep 35 days
17 2 * * * fcc cd /home/fcc/fcc && docker compose exec -T db pg_dump -U fcc -Fc --no-owner fcc | age -r age1… > /home/fcc/backups/fcc-$(date -u +\%Y\%m\%dT\%H\%M\%SZ).dump.age && find /home/fcc/backups -name 'fcc-*.dump.age' -mtime +35 -delete
```
Copy the backup folder off the server regularly (e.g. `rclone` to any storage — it only holds ciphertext).

For a database reachable from your machine you can also use the script directly:
```bash
DATABASE_URL=postgres://… BACKUP_AGE_RECIPIENT=age1… scripts/backup.sh backups/
```

### C.3 Restore drill (do it now, then every quarter)
A backup you have never restored is a hope, not a backup.
```bash
createdb fcc_restore                                   # or create an empty Neon branch/database
TARGET_DATABASE_URL=postgres://…/fcc_restore AGE_IDENTITY=~/fcc-backup-key.txt \
  scripts/restore.sh fcc-20261115T021700Z.dump.age
# ✓ restored into target database — "N transactions, M accounts"
cd apps/web && DATABASE_URL=postgres://…/fcc_restore pnpm dev
```
Sign in and compare the dashboard net worth and a few account balances with production. Note the
date of the drill in `DEVELOPMENT_PLAN.md`.

---

## D. Operations

| Task | How |
|---|---|
| Health check | `GET /api/health` → `{"status":"ok"}` (checks the database; exposes no data) |
| Forgotten password / lost 2FA device | From a machine with database access: `read -s P && printf '%s' "$P" \| DATABASE_URL=… OWNER_EMAIL=you@… pnpm --silent --filter @fcc/web owner:reset` — replaces the password, disables two-factor, signs out all sessions, writes an audit entry. Then re-enable two-factor. |
| Rotate `SETUP_TOKEN` | Any time (it only works while no owner exists). |
| Rotate `APP_ENCRYPTION_KEY` | Disable two-factor in Settings → change the key → redeploy → enable two-factor again (the stored secret is encrypted with the old key). |
| Rotate the database password | Change it in Neon / `.env`, update `DATABASE_URL`, redeploy. |
| Sign out every device | Settings → Security → "Sign out on all devices". |
| Audit trail | Every financial change is in the append-only `audit_log` table (who, when, before/after). |

## E. Security checklist

- [ ] Repository is **private**; no `.env`, workbook, statement or export is committed (`git status` before every commit).
- [ ] `APP_ENCRYPTION_KEY`, `SETUP_TOKEN`, database URLs only in the host's secret store / `.env` on the server.
- [ ] Owner account created, two-factor enabled, password ≥ 12 characters and unique.
- [ ] HTTPS only (Render provides TLS; HSTS is sent by the app).
- [ ] Backups enabled, private key stored offline, **restore drill done**.
- [ ] Database not reachable from the internet except through the provider's TLS endpoint (Neon) or not at all (Docker: no published port).
