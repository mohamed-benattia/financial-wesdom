# Development Plan — Financial Command Center (FCC)

> Living document. Updated at the end of every milestone.
> Last update: 2026-11-14 — M0–M9 delivered. Remaining gaps are listed in §13 (attachments, price CSV import, saved broker CSV profiles).

---

## 0. Status board

| # | Milestone | Status | Definition of done |
|---|-----------|--------|--------------------|
| M0 | Discovery & architecture (this document) | ✅ Done | Workbook analysed, model designed, risks + roadmap written |
| M1 | Financial engine (`packages/engine`) | ✅ Done | 181 tests (incl. property tests) · independent adversarial review: 25 defects found and fixed, each pinned by a regression test |
| M2 | Persistence, services & auth | ✅ Done | Drizzle schema (32 tables) + SQL migrations, deferred double-entry trigger, append-only audit log, owner auth (scrypt, DB sessions, TOTP + replay protection, throttling), 27 integration tests on real Postgres (PGlite) |
| M3 | App shell, accounts, transactions, transfers, quick-add | ✅ Done | Accounts (create/edit/archive, opening balances, statements & reconciliation), transactions (filters, edit with optimistic locking, delete/restore), quick-add (N), settings (preferences, password, TOTP, categories, tags). E2E smoke test through Chrome |
| M4 | Trading module | ✅ Done (CSV import → M6) | Journal (ideas, positions, partial closes, tags, plan & review), fills post linked ledger entries, capital evolution, stats, behaviour analytics, calendar; verified in E2E with zero console warnings |
| M5 | Long-term investments | ✅ Done (price CSV import → §13) | Assets, buy/sell/existing position/unit transfer/reward/split, dividends & fees, PMP & FIFO lots, PRU, statement-valued plans, manual prices, CoinGecko & ECB on request; integration test + E2E (PRU 400 → price 450 → +100 unrealised) |
| M6 | Budget, recurring, imports | ✅ Done | Monthly plans, planned vs actual, monthly figures before tracking, recurring forecast + confirmation, monthly review; workbook import (preview, issues, mapping, idempotent, rollback) tested on the real file; broker trades CSV import (mapping, broker time zone, dedupe, rollback) — 5 tests + E2E |
| M7 | Goals | ✅ Done | Goals & sub-goals funded by account shares, Σ ≤ 100 % per account enforced at write time, pace from real contributions, projections, status; 4 integration tests + E2E (over-allocation refused) |
| M8 | Dashboard, reports, exports | ✅ Done | Dashboard (net worth, KPIs, history vs savings-only line, change bridge, cash flow, allocation, goals, data issues); reports month/quarter/year; CSV summary, CSV transactions, Excel, print/PDF; 5 tests + E2E (figures reconcile to the cent) |
| M9 | Deployment & operations | ✅ Done (restore drill is yours: §13) | `docs/DEPLOYMENT.md` (Vercel + Neon, Docker Compose + Caddy), Dockerfile (standalone, non-root, tests in build), CI workflow, encrypted backup workflow & scripts, restore script, migrate/seed CLIs, owner access-recovery CLI (tested) |

A feature is **done** only when its calculations are covered by tests and the workflow has been exercised end-to-end — not when its screen exists.

---

## 1. Workbook analysis — `Budget_Objectifs_Sep2026_Jun2027.xlsx`

The original file is preserved untouched at the repository root (git-ignored because it contains personal data — see §8).
File metadata: created 2026-10-03, last saved 2026-11-01 → every "current amount" in it is **as of ≤ 2026-11-01 and unverified**.

### 1.1 Structure (14 sheets)

| Sheet | Role | Content |
|---|---|---|
| `OBJECTIFS` | 10-month dashboard | Monthly savings targets per vehicle (Livret A 500, PEG 500, PEA 200, Trading 100 = 1,300 €/month), 10-month totals, "planned vs actual" per month, one bar chart |
| `Sep-26` … `Juin-27` (10 sheets) | Monthly plan vs actual | **REVENUS** (Salaire, Airbnb, Autres revenus) · **OBJECTIFS MENSUELS** (Livret A, PEG, PEA, Trading) · **DÉPENSES** (7–8 categories) · **RESTE DU MOIS** = income − savings − expenses · **BILAN / NOTES** (4 review prompts) · `REPT("█")` progress bars |
| `Dépenses` | Recurring cost breakdown | Charges: électricité 25, gaz 50, internet 25, compte bancaire 7.40, assurance habitation 5.50 (= 112.90 vs 120 budgeted). Abonnements: Apple 0.99, PSN 6, salle de sport 0, Football Pantin 40 |
| `OBJECTIFS LONG TERME` | Goals + per-vehicle targets | Goals: Apport immobilier (target **0**, 2029-01), Mariage (25,000; current 11,300; 2028-06), Bague (5,000; 750; 2027-04; 700 €/month). "Supports": PEG 11,600 → 14,500 (2027-01), Livret A 750 → 2,300, Trading Spot 5,000 → 5,000, Trading daily 0 → 0, PERCOL 780 → 2,500, Avoir 500 → 0 |
| `Marriage` | Wedding sub-budget | Mariage 22,000 (current 11,600; deadline "31/9/2027"), Bague + alliances 5,000 (1,220), Honeymoon 3,000, Extras 3,000 → total 33,000, current 12,820 |

### 1.2 Data actually present

| Month | Status | Income (actual) | Savings (actual) | Expenses (actual) | Remaining |
|---|---|---|---|---|---|
| Sep-26 | Plan only — every actual cell is 0 (= **not recorded**, not zero) | — | — | — | — |
| Oct-26 | Complete | 3,850 (salary 2,550 + Airbnb 1,300) | 1,920 (Livret A 1,220 + PEG 700) | 1,902 | 28 |
| Nov-26 | Partial (salary only) | 2,550 | — | — | — |
| Dec-26 → Jun-27 | Plan only (template: income 3,000, savings 1,300, expenses 1,305) | — | — | — | — |

Oct-26 expense actuals: Loyer 805 · Charges 120 · Courses 360 · Sorties/loisirs 45 · Transport 100 · Sport 65 · Abonnements 7 · Autres 400 (detail: vol Tunis 236, cagnotte Aymen 20, action Airbnb 65, téléphone TCL 70).

### 1.3 Inconsistencies and errors detected

| # | Location | Problem | Consequence | Handling in FCC |
|---|---|---|---|---|
| W1 | `OBJECTIFS!E6:N9` | References `'<month>'!F11:F14` (income **"% réalisé" ratios**) instead of savings actuals `D17:D20` | "Total réel" Livret A = 1.56 € (Oct Airbnb ratio 155.5 %) instead of 1,220 €; PEG = 0 instead of 700; overall progress 0.03 % instead of ~15 % | Savings actuals are computed from account flows, never from cell references |
| W2 | `OBJECTIFS!O6:O9` | "Total prévu" = monthly target × 10 (13,000) while month sheets hold different plans (Σ 13,636) | Two contradictory "planned" figures | One source of truth: per-month plan lines |
| W3 | `OBJECTIFS!D6:D9` | "État actuel" = 0 everywhere while `OBJECTIFS LONG TERME` says PEG 11,600, Livret A 750 | Contradictory balances | Balances are computed from the ledger / snapshots |
| W4 | `Oct-26!A12` | **Trading listed as income** (planned 200) | A trading withdrawal would be counted as income | Withdrawals are transfers; trading profit is performance |
| W5 | `Oct-26!A32` | "Autres" detail sums to 391 € but 400 € recorded | 9 € unexplained | Import flags the gap; sub-items imported as notes |
| W6 | Month sheets | "Écart" = actual − plan in Sep/Nov, plan − actual for Oct expenses | Signs mean different things per month | One convention, labelled ("over/under budget") |
| W7 | Sep-26, Nov-26 | "Not entered" is stored as 0 | Nov "remaining" shows 2,550 €; Sep looks like a zero-income month | Missing ≠ zero: absent actuals display "—" and are flagged |
| W8 | `Nov-26` plan | Income 3,350 − savings 1,700 − expenses 1,692 = **−42 €** | Plan is over-allocated | Budget shows unallocated/over-allocated amount explicitly |
| W9 | Category labels | "Restaurants / loisirs" vs "Sorties / loisirs"; template has both "Autres dépenses" and "Autres"; "Charges"/"Sport" missing from template; "Autres revenus" vs "Trading" | Category history not comparable | Normalised categories + import synonyms |
| W10 | Goals | Two wedding definitions: 25,000 / current 11,300 / 2028-06-01 vs 22,000 / current 11,600 / "31/9/2027" (+ sub-goals); ring 750 vs 1,220 | Unknown which is canonical | Import shows both; **you choose** |
| W11 | `Marriage!E6` | "31/9/2027" is text and an invalid date (September has 30 days) → `#VALUE!` | Months remaining unknown | Flagged; deadline left empty until you set it |
| W12 | `Marriage!H7:J8` | Progress / pace are **hard-coded stale numbers** (57 % shown, real 24.4 %; 435 €/month shown, real 756 €/month); `MAX(x)` without floor | Misleading status | Always computed |
| W13 | Goals vs accounts | Wedding current 11,600 = PEG balance 11,600; ring 750 = Livret A balance 750 | **Double counting** if goals and balances are summed | Goals are *allocations* of account values (Σ allocations per account ≤ 100 %) |
| W14 | `OBJECTIFS LONG TERME!B6` | House down-payment target = 0 | Goal can't be tracked | Imported without target, flagged (your brief mentions 20,000 — not assumed) |
| W15 | "Supports" table | Mixes account balances and account targets; "Avoir" (500 €) undefined | Ambiguity | Account candidates created only on confirmation, balances not assumed |
| W16 | Goal sheets | "Months remaining" uses `TODAY()` | History not reproducible | Projections computed for an explicit "as of" date |
| W17 | PERCOL | Holds 780 € with a 700 €/month target but absent from monthly plan | Plan incomplete | Proposed as a savings line, flagged |
| W18 | `Oct-26` "action Airbnb 65 €" | Airbnb operating cost mixed into "Autres" | Airbnb profitability unknown | Category "Airbnb – costs" so Airbnb net income is visible |

### 1.4 Migration strategy

- **Imported:** plan lines for all 10 months; Oct-26 and Nov-26 actuals as **monthly aggregate actuals** (a dedicated table — *not* fake dated transactions, which would corrupt account balances); normalised categories; recurring charges as *suggested* recurring rules; goals (both definitions shown for selection) with *suggested* account allocations; account candidates.
- **Never imported as data:** formulas, totals, progress bars, ratios, charts. Totals are used only to cross-check parsed values (any mismatch becomes an import issue).
- **Not assumed:** account balances. Workbook values are shown as "reference values (unverified, ≤ 2026-11-01)"; you confirm real opening balances at a chosen ledger start date.
- **Idempotent:** every imported row carries a deterministic key (`xlsx:<sheet>:<section>:<label>`) and the file's SHA-256; re-importing never duplicates. Each import is a batch that can be rolled back.

---

## 2. Requirements summary (condensed)

1. **One source of truth per fact** — a double-entry ledger for money, sub-ledgers for trades and holdings, everything else derived.
2. **Three financial activities never mixed in reporting:** cash & savings · long-term investments · active trading (+ "other").
3. **Performance is always cash-flow adjusted** and the metric is named and explained (net P&L, simple return on net invested capital, Modified Dietz, TWR, XIRR).
4. **Trading:** cash flows incl. bonus and fees, trade ideas grouping executions, partial closes, statistics, behavioural analytics, calendar, capital evolution with deposits / withdrawals / P&L / bonus separated.
5. **Investments:** multiple lots, PMP (French weighted average) and FIFO, partial sales, dividends, prices manual/CSV/API-optional.
6. **Budget:** dynamic categories, per-month plans, planned vs actual, recurring forecast confirmed manually, monthly review.
7. **Goals:** unlimited, hierarchical, funded by allocations of accounts, projections.
8. **Dashboard / reports / exports** with date and account filters.
9. **Non-functional:** decimal-safe, multi-currency with historical FX, explicit data-quality flags, audit trail, authentication, responsive, dark/light, fast entry, deployable without your Mac.

---

## 3. Accounting model (the core design)

### 3.1 Principles

1. **Store facts, derive figures.** Cash movements, quantities, prices, broker-reported P&L and snapshots are facts. Balances, cost basis, realised/unrealised P&L, returns and progress are *derived* by the pure engine. Editing an old transaction can never leave a stale derived number behind.
2. **Double-entry.** Every transaction is a set of lines that sums to zero. Money cannot appear or disappear; an internal transfer is two lines on two of your accounts, so total net worth cannot change (rule 3) — by construction, not by convention.
3. **Scope-relative flows.** Whether money is a "deposit" depends on *what you are measuring*. A bank → broker transfer is a contribution *for the broker account* and an internal move *for your net worth*. The engine computes flows for any scope (one account, all trading accounts, everything).
4. **Missing ≠ zero.** Every derived value carries a data-quality status (`OK` · `ESTIMATED` · `STALE` · `MISSING`) with reasons. Aggregates inherit the worst status of their inputs.
5. **Money is never a JS `number`.** `decimal.js` in the engine, PostgreSQL `numeric` in storage, conversion to `number` only at the charting edge.

### 3.2 Ledger

```
transaction (journal entry)          transaction_line (posting)
───────────────────────────          ─────────────────────────────────────────────
id, occurred_at (timestamptz)        transaction_id, line_no
type (semantic: EXPENSE, TRANSFER,   account_id  XOR  category_id
  DEPOSIT, BONUS_CREDIT, TRADE_PNL,  kind:  CASH   – account cash balance (per currency)
  BUY, SELL, DIVIDEND, …)                  CREDIT – broker bonus credit (not your money)
description, payee, notes                  ASSET  – holding: asset_id + quantity (signed),
status, source, import_batch_id                     amount = consideration exchanged
dedupe_key, trade_fill_id,                 CATEGORY – income / expense / P&L / bonus …
recurring_rule_id + occurrence_date  currency, amount (signed numeric)
deleted_at (soft delete), version    amount_base (only for multi-currency entries)
```

**Balancing rule** (enforced by the service layer *and* a deferred PostgreSQL constraint trigger):
single-currency entry → Σ `amount` = 0; multi-currency entry → every line has `amount_base` and Σ `amount_base` = 0. For a EUR→USD deposit the executed rate is implied by the two legs — no external rate needed.

**Category natures** decide how a counterpart is interpreted:

| Nature | Examples | For the scope being measured |
|---|---|---|
| `INCOME` | Salary, Airbnb revenue, other income | External flow (household income) |
| `EXPENSE` | Rent, groceries, Airbnb costs | External flow (consumption) |
| `EMPLOYER_CONTRIBUTION` | PEG abondement, intéressement | Household income; **contribution** for the account (never performance) |
| `OPENING` | Opening balances | External flow (starting capital) |
| `TAX` | Income tax, social charges | External flow (expense) |
| `INVESTMENT_INCOME` | Dividends, Livret A interest, staking | Performance |
| `INVESTMENT_COST` | Custody fees, account fees | Performance (negative) |
| `TRADING_PNL` | Realised P&L of closed trades | Trading performance |
| `TRADING_COST` | Commissions, swaps | Trading performance (negative, reported separately) |
| `FX` | Conversion spread / differences | Performance (FX result) |
| `BONUS` | Broker bonus credited / removed / converted | **Third-party flow** — excluded from your performance and from net worth |
| `ADJUSTMENT` | Reconciliation differences | Reported as "unexplained" unless you classify it |

**Scope rule (engine):** for a set of accounts *S*, the value change caused by a transaction is attributed to the **classes of its out-of-scope lines**: `flow = −Σ out-of-scope lines with a flow nature`, `performance = −Σ out-of-scope lines with a performance nature`. Lines inside *S* that offset each other (cash ↔ holding, transfer between two accounts of *S*) produce nothing. This single rule implements rules 1, 2, 3, 4, 8 and 9 for every scope.

### 3.3 Accounts, valuation and net worth

- `account`: institution, type (bank, cash savings, employee savings plan PEE/PEG, retirement PERCOL/PER, PEA, securities CTO, crypto exchange, crypto wallet, CFD broker, stock broker, cash, other asset, liability), currency, **reporting class** (`LIQUIDITY`, `SAVINGS`, `LONG_TERM`, `TRADING`, `OTHER`), purpose (e.g. "day trading", "experimental"), opened/archived dates, flags (`has_holdings`, `has_credit`, `is_trading`), valuation mode.
- **Initial balance is an `OPENING` transaction**, not a column — one source of truth, and the starting capital is correctly treated as a flow.
- **Valuation modes:** `LEDGER` (bank, Livret A: cash balance) · `HOLDINGS` (quantity × price × FX) · `SNAPSHOT` (PEG/PERCOL when you only know the statement total: last reported value, rolled forward with later flows and flagged `ESTIMATED`/`STALE`).
- **Trading equity** = balance + credit + unrealised. **Personal equity** = balance + unrealised (credit excluded). Net worth uses personal equity.
- **Net worth** = Σ personal values of accounts included in net worth − liabilities. Broker credit is shown separately, never in net worth.
- **Reconciliation:** `account_snapshot` stores broker/bank-reported balance, equity, credit, margin, withdrawable amount at a timestamp. The app compares computed vs reported and shows the difference; it never silently adjusts. You can book an `ADJUSTMENT`, explicitly classified.

### 3.4 Trading sub-ledger

```
trade_idea  (the decision)          position (broker order/position)      fill
──────────────────────────          ────────────────────────────────      ─────────────────────────
instrument, direction, bias         idea_id (nullable), account_id        position_id, side OPEN/CLOSE
planned entry / SL / TP / risk      broker_ticket, instrument, direction  at, volume, price
strategy, session, signal vs self   opened_at, volume, SL, TP             realised_pnl (broker, acct ccy)
tags, rating, followed_plan, notes  status OPEN / CLOSED                  commission, swap, deal_id
screenshots (before / after)        close_reason (TP / SL / manual …)
```

- Each closing fill posts one ledger entry (`TRADE_PNL` + `TRADING_COST` lines) generated by the service — the ledger stays the single source for balances, the trade tables hold the detail. Generated entries can't be edited directly; edit the fill.
- **Broker-reported P&L is authoritative.** When contract specs are known (`instrument`: contract size, tick size, quote currency) the engine recomputes P&L and flags discrepancies.
- **Analysis unit = decision** (`idea_id ?? position_id`): a scaled-in idea with three partial closes is *one* win or loss. Toggle to execution level.
- **Behaviour analytics** (pure engine functions): conditional performance after a win / after a loss / after *k* consecutive losses; trades-per-day buckets and overtrading cost; quick re-entry after a loss with increased size (revenge signal); early exit vs planned TP (R achieved vs R planned); losers held to full SL; actual vs planned risk; trades against initial bias; direction flips per day; P&L by tag, hour, weekday, session, signal source.
- **Day boundaries** use your timezone (Europe/Paris). Broker statements are often in *server time* (e.g. UTC+2/+3) — importers take the source timezone explicitly.

### 3.5 Investment sub-ledger and lots

- `ASSET` lines record quantity and consideration (facts). The engine replays them per (account, asset) to derive positions, cost basis and realised P&L.
- **Cost methods:** `AVERAGE_COST` (French *PMP*, default — the legal method for securities in France) and `FIFO`, selectable per account. Purchase fees are capitalised into cost; sale fees reduce proceeds. Selling the entire position removes exactly the remaining cost (no rounding residue). Overselling is flagged (missing history), never silently accepted.
- Splits, transfers between your own accounts (lots carry over with original cost and dates — **not** a sale), fees paid in kind (crypto network fees), dividends (cash or reinvested).
- **Prices:** `price(asset, date, source)`; manual first-class, CSV import, optional CoinGecko for crypto. **FX:** ECB reference rates (free), manual override. Lookup = latest on/before date; older than N days → `STALE`; none → `MISSING`.

### 3.6 Performance metrics (what each one means)

| Metric | Formula | Use it for |
|---|---|---|
| **Net P&L** | V_end − V_start − net flows | "How much did I actually make/lose?" |
| **Simple return on net invested capital** | Net P&L ÷ (V_start + contributions − withdrawals) | Intuitive, distorted by large withdrawals (flagged when denominator ≤ 0) |
| **Modified Dietz** | Net P&L ÷ (V_start + Σ wᵢ·Fᵢ) | Period return when intermediate valuations are missing |
| **TWR** (time-weighted) | Π(1 + rᵢ) − 1 over sub-periods between flows | Skill of the strategy, independent of deposit timing |
| **XIRR** (money-weighted) | r such that Σ CFᵢ/(1+r)^(tᵢ/365) = 0 | Your actual experience as an investor, incl. timing |
| **Drawdown** | On the TWR index (performance drawdown) and on cumulative net P&L (money drawdown) — **never on raw equity**, where a withdrawal looks like a loss | Risk |

Returns are annualised only for periods ≥ 1 year (GIPS convention). TWR requires a valuation at each flow; when one is missing (open positions without a snapshot, asset without a price) the result is marked `ESTIMATED` with the reason.

### 3.7 Budget, recurring, goals

- **Budget plan** per month: lines of kind `INCOME`, `EXPENSE`, `SAVINGS` (target account), `TRANSFER_IN` (e.g. a planned withdrawal from trading — shown, *not* counted as income). New months are created by copying a template or the previous month; every value is editable.
- **Actuals** are derived: income/expense = category lines of the month (incl. sub-categories; refunds reduce the expense); savings = net contributions into the target account (scope rule → a transfer between two savings accounts nets to zero overall). Pre-ledger history uses `budget_manual_actual` rows (the workbook import) and is labelled as such.
- **Remaining for the month** = income − savings − expenses (the workbook's "Reste du mois"), plus savings rate = (income − expenses) ÷ income.
- **Recurring rules** generate *forecast occurrences* on the fly; they become real transactions only when you confirm them (unique on rule + occurrence date → no double confirmation). Day 31 clamps to month end.
- **Goals:** hierarchy (e.g. Wedding → ring, honeymoon, extras), target, deadline, priority, monthly target, and **allocations** of accounts (percentage or fixed amount; Σ per account ≤ 100 %). Progress = allocated value; required monthly pace = remaining ÷ months left; projected completion from the actual net contribution pace of the last months (flows only, not market moves) or the monthly target if no history; on-track = projected ≤ deadline.

### 3.8 Audit, imports, attachments

- `audit_log`: entity, id, action, before/after JSON, user, timestamp — written in the same DB transaction as the change. Deletes are soft (`deleted_at`) for financial records.
- `import_batch`: kind, file name, file SHA-256, status (previewed / committed / rolled back), issues. Every imported row references its batch and has a deterministic `dedupe_key` (unique).
- Broker CSV imports use **column mapping** detected from the header (MetaTrader presets incl. its repeated Time/Price columns) and editable before import. *Saving a mapping per broker is not built yet (§13).*
- `attachment`: screenshots and statements stored privately (local disk in dev, S3-compatible bucket in prod), served only through an authenticated route. *Table exists; upload/serving not built yet (§13).*

---

## 4. Accounting edge cases → test catalogue

Each item becomes at least one engine test (M1) and, where relevant, an integration test (M2+).

1. **Your example:** deposits 500 + 300, withdrawal 100, realised profit 150 → equity 850; net external capital 700; net P&L **+150**; simple return 150 / 700 = **21.43 %**; reconciles with ledger.
2. Bank → broker transfer: net worth unchanged; broker sees a contribution; bank sees an outflow; neither income nor expense.
3. Bonus credited / removed: excluded from net worth and personal performance; equity with and without bonus reported.
4. Bonus converted to withdrawable cash: third-party flow, reported separately (not trading profit).
5. Losses larger than own funds while credit is active; negative-balance-protection reset (third-party adjustment).
6. Commissions and swaps: in trading performance, also reported separately.
7. Partial closes: one position, several closing fills, P&L per fill, position status.
8. Several positions in one idea: win/loss decided at idea level.
9. Break-even threshold (configurable).
10. Buy with fees (capitalised), partial sale under PMP and FIFO, full liquidation leaves exactly zero cost, oversell flagged.
11. Multiple buys at different prices → correct weighted average.
12. Sale proceeds are not income — only the realised gain is performance.
13. Dividends (cash and reinvested).
14. Stock split.
15. Crypto transfer exchange → wallet keeps lots; network fee paid in kind.
16. Multi-currency: EUR → USD deposit at executed rate; USD account reported in USD and EUR; missing FX flagged.
17. Employer contribution into PEG: household income, contribution for PEG performance.
18. Salary partially paid into PEG by payroll deduction.
19. Valuation-only account (PEG): snapshots + flows; stale valuation flagged.
20. Missing price → `MISSING`, not zero; old price → `STALE`.
21. Reconciliation difference flagged; classified adjustment.
22. Opening balance mid-history counts as starting capital, not performance.
23. TWR with flows, XIRR vs Excel reference values, Modified Dietz; no annualisation < 1 year.
24. Withdrawal does not create a drawdown; deposit does not hide one.
25. Goal allocations > 100 % rejected; transfer between two accounts funding the same goal leaves progress unchanged.
26. Recurring forecast not counted until confirmed; 31st clamps; confirm is idempotent.
27. Transfer between savings accounts: total monthly savings unchanged.
28. Trades around midnight Paris time; broker server-time import.
29. Refund reduces the expense category, not income.
30. Import idempotency (same file / same rows twice).
31. Soft-deleted transactions excluded everywhere; audit trail kept.
32. Rounding: totals from unrounded values; display rounding half-away-from-zero (Excel-compatible).

---

## 5. Database schema (PostgreSQL)

All monetary / quantity / price / rate columns are unconstrained `numeric` (exact). Timestamps are `timestamptz` (UTC); local-day bucketing uses the user's timezone. IDs are UUIDs.

| Area | Tables |
|---|---|
| Identity & security | `user`, `session`, `login_attempt`, `audit_log`, `setting` |
| Reference | `institution`, `currency`, `asset`, `instrument`, `price`, `fx_rate`, `category`, `tag` |
| Ledger | `account`, `transaction`, `transaction_line`, `account_snapshot` |
| Trading | `trade_idea`, `position`, `fill`, `trade_idea_tag`, `strategy`, `journal_entry` |
| Budget & goals | `budget_month`, `budget_line`, `budget_manual_actual`, `recurring_rule`, `goal`, `goal_allocation`, `monthly_review` |
| Imports & files | `import_batch`, `import_profile`, `attachment` |

Key constraints: `transaction_line` has exactly one of `account_id` / `category_id`; `ASSET` lines require `asset_id` + `quantity`; deferred balancing trigger per transaction; unique `transaction.dedupe_key`; unique (`recurring_rule_id`, `occurrence_date`); unique (`asset_id`, `date`, `source`) on prices; Σ allocation percentages per account ≤ 100 (service-level + check in engine). Full definitions live in `apps/web/src/server/db/schema.ts` and are generated into SQL migrations.

---

## 6. Architecture

```
┌──────────────────────────── apps/web (Next.js 16, App Router) ─────────────────────────────┐
│  UI (React 19 Server + Client Components, Tailwind 4, Radix, Recharts)                      │
│     │ forms → Server Actions            pages → server-side query functions                 │
│  ┌──▼──────────────────────────────┐   ┌─────────────────────────────────────────────────┐  │
│  │ services/ (use cases)           │   │ queries/ (read models)                           │  │
│  │  zod validation · requireUser() │   │  load facts → call engine → DTOs (decimals as    │  │
│  │  DB transaction · audit log     │   │  strings, data-quality flags attached)           │  │
│  └──┬──────────────────────────────┘   └───────────────┬─────────────────────────────────┘  │
│     │                 importers/ · market-data/ · storage/ · auth/                          │
│  ┌──▼──────────────────────────────────────────────────▼──────────────┐                     │
│  │ db/ Drizzle ORM — PGlite (dev/tests) | PostgreSQL via postgres.js │                     │
│  └────────────────────────────────────────────────────────────────────┘                     │
└───────────────────────────────────────────┬────────────────────────────────────────────────┘
                                            │ imports (pure functions, no I/O)
┌───────────────────────────────────────────▼────────────────────────────────────────────────┐
│ packages/engine — @fcc/engine: money · ledger · flows · lots · valuation · performance      │
│ (TWR, Dietz, XIRR, drawdown) · trading stats & behaviour · budget · recurring · goals       │
│ Only dependency: decimal.js. 100 % unit-testable without UI or database.                     │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Stack decisions**

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node 24 LTS | Node 20 reached end-of-life in April 2026; 24 is supported to 2028 and on Vercel |
| Framework | Next.js 16 + React 19 | Your preference; one deployable; Server Actions remove a hand-written API layer for forms |
| Language | TypeScript 5.9 (strict) | TS 7 (native) is not yet safe with Next/drizzle-kit tooling |
| DB | PostgreSQL; **PGlite** for local dev & tests | Exact `numeric`, constraints, triggers. PGlite = real Postgres in-process: no Docker needed, tests hit real SQL semantics |
| ORM | Drizzle | SQL-first, `numeric` returned as strings (decimal-safe), plain SQL migrations |
| Decimal | decimal.js | Arbitrary precision; money never touches floats |
| Auth | Built-in: scrypt password hashing, DB sessions (hashed tokens, HttpOnly cookies), optional TOTP, login throttling, one-time setup token | Single owner; small, auditable code with no third-party API drift; checks enforced in every action, not only in the proxy |
| UI | Tailwind 4, Radix primitives, lucide, next-themes, sonner, cmdk | Accessible, themeable, fast keyboard entry |
| Charts | Recharts | Composable React charts, enough for equity curves and allocations |
| Files | exceljs (xlsx in/out); small built-in CSV reader/writer | Reader: delimiter detection, quotes, BOM, decimal commas. Writer: RFC 4180 + UTF-8 BOM, spreadsheet-formula neutralisation. One dependency fewer (papaparse removed) |
| Tests | Vitest + fast-check (property tests) | Engine invariants checked on thousands of random cases |

---

## 7. Deployment options (summary — full runbook: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md))

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Vercel + Neon Postgres (EU)** + S3-compatible bucket for attachments + encrypted nightly `pg_dump` via GitHub Actions | Zero servers to maintain, Mac not needed, Neon point-in-time restore window, EU region, Git-push deploys | Cold start after DB idle (~1 s); free-tier limits | **Recommended** |
| Vercel + Supabase | Integrated storage | Free projects pause after inactivity; backups need paid plan; we don't need its auth | Viable |
| Cloudflare (Workers + D1) | Excellent edge & Access | D1 is SQLite (no exact `numeric`); Next.js needs an adapter | Not for the ledger |
| VPS (Hetzner/OVH) + Docker Compose + Caddy | Cheap, EU, full control | You maintain OS, TLS, backups | Documented alternative (Dockerfile provided) |

---

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Data-entry fatigue kills daily use | Quick-add (⌘K), smart defaults, recurring confirmations, CSV profiles |
| Broker formats & server time zones vary | Mapping profiles, explicit source timezone, dedupe by broker ticket |
| Prices/FX unavailable | Manual-first, ECB free FX, explicit `STALE`/`MISSING` |
| Wrong numbers erode trust | Engine is the only place money is computed; invariants property-tested; reconciliation screens |
| Sensitive data exposure | Server-side auth on every action, optional TOTP, setup token, CSP, private attachments, encrypted backups, workbook git-ignored |
| Free-tier/vendor changes | Portable Postgres, Docker alternative, provider-independent `pg_dump` backups |
| Workbook layout changes | Parser locates sections by header text, validates against totals, preview before commit |
| Corporate machine specifics | Project `.npmrc` pins the public npm registry (lockfile never references the corporate mirror); Node 24 via `.nvmrc` |
| Scope size | Milestones; correctness of the engine is never traded for UI speed |

---

## 9. Decisions log

| Date | Decision | Rationale |
|---|---|---|
| 2026-11-14 | Double-entry ledger with category *natures* + scope-relative flow rule | Satisfies all non-negotiable rules structurally for any reporting scope |
| 2026-11-14 | Derive cost basis / realised P&L on read (no stored derived numbers) | Edits to history can't desynchronise figures; replay is cheap at personal scale |
| 2026-11-14 | Default cost method PMP (weighted average), FIFO optional | French rule for securities; you asked for average purchase price |
| 2026-11-14 | Bonus credit tracked as a separate `CREDIT` balance (MT4/MT5 model) | Keeps bonus out of own money, performance and net worth |
| 2026-11-14 | Drawdown on TWR index and on cumulative P&L, not raw equity | Withdrawals must not look like losses |
| 2026-11-14 | Workbook actuals imported as monthly aggregates, not synthetic transactions | Synthetic dated transactions would corrupt account balances |
| 2026-11-14 | Own minimal auth instead of an auth framework | Single owner; fully auditable; no API drift |
| 2026-11-14 | Monorepo: `packages/engine` + `apps/web` | Engine isolation enforced by package boundary |
| 2026-11-14 | Goal funding capacity (Σ % per account ≤ 100 across live goals) checked **at write time**, also when a goal is restored from the archive | Double counting is impossible rather than merely flagged; archiving releases the money |
| 2026-11-14 | Goal pace = average net external contributions over the last 6 complete months; months before an account's first activity are excluded; histories needing a missing FX rate are excluded and flagged | Unknown ≠ zero; a pace must never be invented |
| 2026-11-14 | Dashboard & reports work on whole calendar months; history points are valued with the prices and rates known on each date | Comparable periods; no hindsight valuation |
| 2026-11-14 | Monthly figures (workbook) are used only for months before the ledger start date — never in net worth | Historical context only; no double counting with transactions |
| 2026-11-14 | CSV exports keep exact decimals (dot separator); Excel exports write numbers rounded for display | Excel stores binary floats; exact values stay in the app and the CSV |
| 2026-11-14 | Broker CSV: one row = one round trip (open + close fill); balance/credit/deposit rows are reported, never imported; dedupe by ticket, else by instrument + side + open time + volume + price | Deposits can never become profits; re-import is safe |
| 2026-11-14 | Access recovery by a CLI that needs database access, not by e-mail | No outbound mail to secure; whoever can run it already controls the database |
| 2026-11-14 | Dev server: `logging.browserToTerminal` off | It caused an infinite reload loop (see §12) |

## 10. Open questions for you (non-blocking — sensible defaults are in place)

1. **Wedding plan:** which definition is current (25,000 by 2028-06 or 22,000 + sub-goals = 33,000), and the real wedding date (the sheet says 31/9/2027, which doesn't exist)?
2. **House down-payment target:** workbook says 0, your brief says 20,000 — which? And should the Tunisia goal (25–30k) be created?
3. **PEG contributions:** payroll deduction or bank transfer? Any employer match (abondement)? (Both are supported; it decides how you enter them.)
4. **Brokers:** names, account currencies (EUR/USD), platform (MT4/MT5/cTrader…) and statement time zone — to build import presets.
5. **"Avoir" (500 €)** — what is it?
6. **Ledger start date:** from which date do you want transaction-level tracking (proposed: 2026-11-01) with confirmed opening balances?
7. **Hosting:** OK with Vercel + Neon (EU, free tiers to start)?

## 11. Independent engine review (2026-11-14)

A separate reviewer probed the engine adversarially with executable repros. All findings were fixed and
each one is pinned by a test in `packages/engine/test/review-regressions.test.ts`.

| Severity | Finding | Fix |
|---|---|---|
| High | Broker snapshot without `balance`/`credit` treated the missing fields as 0 → deposits/bonus counted as profit | Missing fields come from the ledger at the snapshot time, flagged ESTIMATED |
| High | Transactions at the same instant ordered by id → a same-day buy/sell replayed as an oversell, phantom holdings valued OK | Same-instant phase ordering (opening → acquisitions/cash → transfers → disposals); position problems propagate to market value |
| High | Missing FX/price silently became 0 (account value, trading capital, net-worth decomposition, budget) | Strict account totals (MISSING if a material part is missing), unconvertible amounts excluded and flagged, executed rates (`amountBase`) used when known |
| Medium | Opening balances counted as monthly savings | OPENING excluded from savings flows |
| Medium | Unplanned income/expense sub-categories merged | Grouped by (top-level category, side) |
| Medium | Snapshot-mode accounts ignored units bought/opened | Book value includes asset consideration |
| Medium | Splits / fee-in-kind transfers left repeating-decimal residue → false oversells | Exact rescaling with remainder on the last lot + 1e-24 quantity dust tolerance |
| Medium | Transferred lots took the transfer line's currency | Lots keep the source cost currency; mixing is flagged |
| Medium | Accounts archived later vanished from historical net worth | Excluded only when archived at or before the valuation date |
| Medium | Trade whose gross P&L exactly offset commission lost its account attribution | Zero cash "anchor" line kept on trade results |
| Low (×15) | Stale floating P&L not flagged, goal status on unknown value, over-allocation pace double counting, archived goals holding allocations, cyclic categories hang, invalid recurring inputs, digit-grouping parse, DST ambiguity, … | All fixed and tested |

Also found while fixing: two places produced a `MISSING` status alongside a non-null value (invariant: value is null **iff** MISSING) — both fixed.

**Known limitation (documented, not a bug):** an FX-conversion fee booked as a separate category line on a
cross-account transfer is attributed to both accounts' individual performance. Book conversion costs inside
the account that performs the conversion (the default `transfer` factory implies the executed rate and creates no such line).

## 12. UI verification findings (2026-11-14)

Rendering the pages in a real browser (E2E smoke test + screenshots) caught bugs that unit tests could not:

| Finding | Fix |
|---|---|
| Running balance on a trading account included broker credit | Running balance uses cash lines only; bonus rows are shown neutral with a "bonus" marker |
| Same-minute deposit + result gave TWR 0 % (result ordered before the deposit) | Same-instant ordering follows business order: opening → inflows → results/costs → unit transfers → outflows (engine regression test added) |
| Charts emitted duplicate React keys when all points share a minute | Padded degenerate time domains and explicit distinct ticks |

| Investment dialog silently dropped a typed PRU containing a thousands separator ("1.234,56") | Client forms use the server's decimal parser; an unreadable PRU is reported instead of ignored |
| Trade form treated an unreadable closed volume as 0 | Shown as "?" (unknown), never as zero |
| Goal funding rows misaligned; "Needed per month" was 0 when only sub-goals had deadlines | Layout fixed; sub-goal deadlines count when the parent has none (test added) |
| Report showed trade statistics (+23,90) next to a ledger result (−18,60) without explanation | The difference (summary results, unlinked fees) is now stated explicitly |
| Broker CSV preview showed "NaN" for balance rows | Amounts parsed with the import's decimal setting; non-trades show "—" |
| Dev server reloaded pages in a loop after a production build (browser-log file writes re-triggered Turbopack) | Browser-log forwarding disabled in `next.config.ts` |

Run it yourself: start a dev server on a throwaway database, then `pnpm --filter @fcc/web e2e` (see README). Last full run: 13 steps, 0 browser errors.

## 13. Milestone report — M5 to M9 (2026-11-14)

**Implemented & verified**
- Investments, budget, imports, goals, dashboard, reports and exports as listed in the status board.
- Production build verified: standalone server boots on a fresh database, migrates it, serves the CSP and security headers, redirects anonymous users (including report downloads) to sign-in.
- Tests: engine 183; web 14 files / 56 tests against real PostgreSQL (PGlite), including goals, dashboard, reports & exports, broker import and the access-recovery CLI; E2E smoke test, 13 steps.

**Not built yet (in priority order)**
1. **Attachments** — trade screenshots and statement PDFs (table exists; needs upload, private storage, authenticated download).
2. **Price CSV import** for funds/ETFs (manual entry, CoinGecko and ECB work today).
3. **Saved broker CSV mappings** per broker (mapping is detected each time and editable).
4. **Automatic broker/bank connections** — deliberately not built; only if you decide so.

**Needs you**
- The open questions in §10 (wedding plan, house target, PEG contributions, brokers and their statement time zone, "Avoir", ledger start date, hosting choice).
- Deployment: create Neon + Vercel (or a VPS), the age backup key, and perform the first restore drill (docs/DEPLOYMENT.md §C.3).
- Enter your real opening balances: nothing from the workbook is assumed to be a current balance.
