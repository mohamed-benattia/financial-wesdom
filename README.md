# Financial Command Center

A private web application for one person's complete financial picture: bank and savings accounts,
long-term investments, active (CFD) trading, budget, goals and net worth — with the accounting
done properly. Manual entry and file imports are first-class; nothing connects to a bank or a
broker automatically.

> Status and roadmap: [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) · Deployment runbook: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

---

## What it does

| Module | Highlights |
|---|---|
| **Dashboard** | Net worth (broker bonus excluded and disclosed), cash / savings / investments / trading, income, expenses, savings rate, unrealised and realised results, net-worth history against "savings & transfers only", a bridge explaining what changed net worth, allocation, goals, data-quality notes. Periods: this month, 3 months, year to date, 12 months, all time. |
| **Accounts** | Unlimited accounts of any type (bank, Livret, PEA, CTO, PEG/PERCOL, crypto, CFD broker, cash, liabilities), several per institution, archive, opening balances, statements and reconciliation. Trading accounts separate deposited capital, bonus credit, realised and unrealised results, equity and withdrawable money. |
| **Transactions** | Double-entry ledger behind a simple quick-add (`N`): income, expense, refund, transfer, external in/out, bonus credit/removal/conversion, commission, swap, interest, dividend, fee, employer contribution, adjustment (with a required "what is this difference?"). Filters, edit with optimistic locking, soft delete and restore, audit log. |
| **Trading** | Journal of trade ideas grouping executions, partial closes, commissions and swaps, stop/target, plan and review, tags, strategies. Statistics (win rate, profit factor, expectancy, R-multiples), behavioural analytics, calendar (green/red days), capital evolution with TWR / XIRR explained. Broker CSV import (MetaTrader and generic formats). |
| **Investments** | Assets, buy / sell / existing positions / unit transfers / rewards / splits, PMP (default) or FIFO lots, PRU, realised vs unrealised, dividends and fees, statement-valued plans (PEG/PERCOL), prices entered manually or fetched on request (CoinGecko for crypto, ECB for FX). |
| **Budget** | Monthly plan lines (income, savings, expenses, capital moved in), planned vs actual from transactions, monthly figures for the months before tracking started, recurring items forecast (counted only once confirmed), monthly review notes. |
| **Goals** | Unlimited goals and sub-goals funded by shares of real accounts (percent or fixed amount). An account can never be earmarked beyond 100 % — no double counting. Pace from real net contributions, required monthly amount, projected completion, on-track status. |
| **Reports** | Month / quarter / year: net-worth bridge, income and expenses by category, budget variance, trading and investment summaries, account values, monthly observations, data issues. Exports: CSV summary, CSV transactions, Excel workbook, print / PDF. |
| **Import** | Budget workbook (`.xlsx`) with a preview, issues report, mapping, idempotent re-import and rollback; broker trade history (`.csv`) with column mapping, broker time zone, duplicate detection and rollback. |

## Accounting rules the code enforces

These are structural (database constraints + engine), not conventions:

1. Deposits are never profits and withdrawals are never losses (scope-relative flow classification).
2. Transfers between your own accounts never change net worth.
3. Broker bonuses are tracked as a separate credit balance — never deposits, never your money, never in performance.
4. Open and closed positions are separate; realised and unrealised results are never mixed.
5. Commissions, swaps and fees are always accounted for.
6. Buying an asset moves cash into the asset (not an expense); selling is not income — only the realised gain is.
7. Every transaction balances (deferred constraint trigger); multi-currency entries carry their executed rate; historical FX is used for history.
8. Valuations are derived from facts on read (no stored figures that can drift), and never counted twice.
9. Every amount uses exact decimal arithmetic (`decimal.js`, 40 significant digits); floats never touch money.
10. Missing or stale data is flagged (`ESTIMATED` / `STALE` / `MISSING`) and shown in the UI — never silently replaced by a guess or a zero.

## Architecture

```
packages/engine   @fcc/engine — pure TypeScript financial engine (no I/O): ledger validation, balances,
                  flows, lots (PMP/FIFO), valuation, net worth, performance (Modified Dietz, TWR, XIRR),
                  trading units & statistics, budget, goals. 183 tests incl. property tests.
apps/web          @fcc/web — Next.js 16 (App Router, server actions), React 19, Tailwind 4, Radix, Recharts.
  src/server/db         Drizzle schema + SQL migrations (drizzle/), PGlite (dev/tests) or PostgreSQL (prod)
  src/server/auth       owner auth: scrypt, DB sessions, TOTP (encrypted at rest), throttling, setup token
  src/server/services   writes: validation (zod) → engine factories → one DB transaction → audit log
  src/server/queries    reads: load facts → engine → JSON-safe DTOs (decimals as strings)
  src/server/importers  workbook (.xlsx) and broker trades (.csv) importers
  src/server/exports    CSV / Excel report exports
  src/app, src/components  pages and UI
```

Money is computed in one place — the engine. The web app only loads facts, calls the engine and
formats results.

## Local development

Requirements: **Node 24** (`.nvmrc`) and **pnpm 10**. No database server needed — development uses
PGlite (PostgreSQL compiled to WebAssembly) stored in `apps/web/.data/`.

```bash
nvm use                      # Node 24
corepack enable              # provides the pinned pnpm version
pnpm install
pnpm --silent --filter @fcc/web secrets >> apps/web/.env.local   # appends APP_ENCRYPTION_KEY + SETUP_TOKEN
pnpm dev                     # http://localhost:3000 — first visit opens the owner setup
```

The project `.npmrc` pins the public npm registry so the lockfile never depends on a corporate mirror.

### Useful commands

| Command | What it does |
|---|---|
| `pnpm dev` | Next.js dev server (PGlite database in `apps/web/.data/pglite`, migrated automatically) |
| `pnpm test` | Engine + web test suites (web tests run against a real in-memory PostgreSQL) |
| `pnpm typecheck` | TypeScript in strict mode, all packages |
| `pnpm --filter @fcc/web db:generate` | Generate a SQL migration after changing `schema.ts` |
| `pnpm --filter @fcc/web db:migrate` | Apply migrations to `DATABASE_URL` (used by deployments) |
| `pnpm --filter @fcc/web db:seed` | Add the editable starter categories/tags/instruments if missing |
| `pnpm --filter @fcc/web e2e` | End-to-end smoke test in Chrome (see below) |

### End-to-end test

Run it against a **throwaway** database — it performs the first-run setup:

```bash
cd apps/web
DATABASE_URL=pglite://.data/e2e-$(date +%s) pnpm dev --port 3100   # terminal 1
pnpm e2e                                                            # terminal 2 (uses your installed Chrome)
```

It creates accounts, transfers, a bonus, a trade with partial closes, an ETF purchase, a budget line,
goals (including a refused over-allocation), checks the dashboard and report figures, downloads a CSV
export and imports a broker CSV twice (no duplicates). Screenshots go to `apps/web/e2e/screenshots`.

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | prod | `postgres://…` (Neon, Supabase, self-hosted ≥ 15) or `pglite://<dir>` for local use |
| `APP_ENCRYPTION_KEY` | yes | 32 random bytes (base64) — encrypts two-factor secrets at rest |
| `SETUP_TOKEN` | prod | One-time token required to create the owner account on a fresh deployment |
| `SESSION_TTL_DAYS` | no | Sign-in duration (default 14) |
| `DATABASE_POOL_MAX` | no | Connections per server instance (default 5) |
| `AUTO_MIGRATE` | no | `true` = apply migrations at start-up (single-instance deployments) |
| `MIGRATIONS_DIR` | no | Defaults to `./drizzle` |

See [`.env.example`](.env.example). Secrets are never committed (`.env*` is git-ignored) and never
baked into images.

## Security

- Every page, server action and download checks the session on the server (the proxy only redirects).
- Passwords hashed with scrypt; sessions stored server-side with hashed tokens in HttpOnly, SameSite cookies;
  optional TOTP two-factor with replay protection; login throttling; setup protected by a token in production.
- Strict Content-Security-Policy with per-request nonces, HSTS, frame denial, no MIME sniffing.
- Append-only audit log of every financial change; financial records are soft-deleted.
- Online sources (CoinGecko, ECB) are only called when you click their button, and receive no personal data.
- CSV exports neutralise spreadsheet formulas; uploaded files are parsed in memory and not stored.
- Personal files (`*.xlsx`, `*.csv`) are git-ignored; the original budget workbook stays untouched at the repository root.

## Data import

- **Budget workbook** — Import → "Budget workbook". The analysis lists what was found and every
  inconsistency (wrong totals, invalid dates, conflicting goal definitions, …). You map categories
  and accounts; plans and monthly figures are imported, workbook balances are *not* (enter your real
  opening balances instead). Re-importing the same file updates instead of duplicating; any import
  can be rolled back.
- **Broker trades** — Import → "Broker trade history (CSV)". Choose the account and the time zone of
  the file (MetaTrader servers usually run on UTC+2/+3). Balance/credit lines are reported, not
  imported: record deposits, withdrawals and bonuses as transfers or bonus entries.

## Deployment

Recommended: **Render (free web service) + Neon PostgreSQL (EU)** with encrypted nightly backups by GitHub Actions.
Alternative: **Docker Compose** on your own server (PostgreSQL + app + Caddy for HTTPS).
Step-by-step instructions, backups, restore drill and upgrades: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
