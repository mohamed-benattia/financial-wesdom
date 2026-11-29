/**
 * Database schema (PostgreSQL). See DEVELOPMENT_PLAN.md §3 and §5.
 *
 * Conventions
 *  - All money / quantities / prices / rates are unconstrained `numeric` (exact) and are
 *    read as strings, converted to Decimal by the engine. Never JS numbers.
 *  - Timestamps are `timestamptz`; calendar dates are `date` (read as 'YYYY-MM-DD').
 *  - Enumerations are `text` + CHECK constraints (easier to evolve than pg enums).
 *  - Financial records are soft-deleted (`deleted_at`) and every change is audited.
 *  - Single household: no tenant column; all data belongs to the owner(s) in `users`.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
const tsz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => numeric(name);
const inList = (column: string, values: readonly string[]) => sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);

export const ACCOUNT_TYPES = [
  'BANK',
  'CASH_SAVINGS',
  'EMPLOYEE_SAVINGS',
  'RETIREMENT',
  'PEA',
  'SECURITIES',
  'CRYPTO_EXCHANGE',
  'CRYPTO_WALLET',
  'CFD_BROKER',
  'STOCK_BROKER',
  'CASH',
  'REAL_ESTATE',
  'OTHER_ASSET',
  'LIABILITY',
] as const;
export const REPORTING_CLASSES = ['LIQUIDITY', 'SAVINGS', 'LONG_TERM', 'TRADING', 'OTHER'] as const;
export const VALUATION_MODES = ['LEDGER', 'HOLDINGS', 'SNAPSHOT'] as const;
export const COST_METHODS = ['AVERAGE_COST', 'FIFO'] as const;
export const NATURES = [
  'INCOME',
  'EXPENSE',
  'EMPLOYER_CONTRIBUTION',
  'TAX',
  'OPENING',
  'EXTERNAL_TRANSFER',
  'INVESTMENT_INCOME',
  'INVESTMENT_COST',
  'TRADING_PNL',
  'TRADING_COMMISSION',
  'TRADING_SWAP',
  'FX',
  'BONUS',
  'ADJUSTMENT',
] as const;
export const LINE_KINDS = ['CASH', 'CREDIT', 'ASSET', 'CATEGORY'] as const;
export const TX_TYPES = [
  'OPENING_BALANCE',
  'INCOME',
  'EXPENSE',
  'REFUND',
  'TRANSFER',
  'DEPOSIT',
  'WITHDRAWAL',
  'BONUS_CREDIT',
  'BONUS_REMOVAL',
  'BONUS_CONVERSION',
  'TRADE_PNL',
  'COMMISSION',
  'SWAP',
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'TAX',
  'FX_EXCHANGE',
  'EMPLOYER_CONTRIBUTION',
  'ASSET_TRANSFER',
  'SPLIT',
  'REWARD',
  'ADJUSTMENT',
] as const;
export const ADJUSTMENT_CLASSES = ['PERFORMANCE', 'EXTERNAL', 'THIRD_PARTY', 'UNEXPLAINED'] as const;
export const ASSET_CLASSES = ['STOCK', 'ETF', 'FUND', 'CRYPTO', 'BOND', 'CASH_EQUIVALENT', 'COMMODITY', 'REAL_ESTATE', 'OTHER'] as const;
export const SOURCES = ['MANUAL', 'IMPORT', 'RECURRING', 'SYSTEM'] as const;

export type AccountTypeValue = (typeof ACCOUNT_TYPES)[number];
export type NatureValue = (typeof NATURES)[number];

// ---------------------------------------------------------------------------
// Identity, security, audit
// ---------------------------------------------------------------------------

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name'),
  passwordHash: text('password_hash').notNull(),
  /** TOTP secret, AES-GCM encrypted with APP_ENCRYPTION_KEY. */
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: boolean('totp_enabled').notNull().default(false),
  /** Last accepted TOTP time-step: codes at or before it are rejected (replay protection). */
  totpLastCounter: integer('totp_last_counter'),
  lastLoginAt: tsz('last_login_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 (hex) of the session token; the token itself is only in the cookie. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: tsz('expires_at').notNull(),
    lastSeenAt: tsz('last_seen_at').notNull().defaultNow(),
    /** Second factor still pending (password ok, TOTP not yet verified). */
    pendingTotp: boolean('pending_totp').notNull().default(false),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    key: text('key').notNull(),
    at: tsz('at').notNull().defaultNow(),
    success: boolean('success').notNull(),
  },
  (t) => [index('login_attempts_key_at_idx').on(t.key, t.at)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: tsz('at').notNull().defaultNow(),
    userId: uuid('user_id'),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    action: text('action').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    context: jsonb('context'),
  },
  (t) => [index('audit_entity_idx').on(t.entity, t.entityId), index('audit_at_idx').on(t.at)],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export const institutions = pgTable('institutions', {
  id: id(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('OTHER'),
  website: text('website'),
  notes: text('notes'),
  archivedAt: tsz('archived_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    institutionId: uuid('institution_id').references(() => institutions.id),
    name: text('name').notNull(),
    type: text('type').notNull().$type<AccountTypeValue>(),
    currency: text('currency').notNull(),
    reportingClass: text('reporting_class').notNull().$type<(typeof REPORTING_CLASSES)[number]>(),
    valuationMode: text('valuation_mode').notNull().$type<(typeof VALUATION_MODES)[number]>(),
    costMethod: text('cost_method').notNull().default('AVERAGE_COST').$type<(typeof COST_METHODS)[number]>(),
    includeInNetWorth: boolean('include_in_net_worth').notNull().default(true),
    isTrading: boolean('is_trading').notNull().default(false),
    hasCredit: boolean('has_credit').notNull().default(false),
    purpose: text('purpose'),
    accountNumberMasked: text('account_number_masked'),
    openedOn: date('opened_on'),
    archivedAt: tsz('archived_at'),
    color: text('color'),
    sortOrder: integer('sort_order').notNull().default(0),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('accounts_type_chk', inList('type', ACCOUNT_TYPES)),
    check('accounts_class_chk', inList('reporting_class', REPORTING_CLASSES)),
    check('accounts_valuation_chk', inList('valuation_mode', VALUATION_MODES)),
    check('accounts_cost_method_chk', inList('cost_method', COST_METHODS)),
    check('accounts_currency_chk', sql`currency ~ '^[A-Z0-9]{2,10}$'`),
    uniqueIndex('accounts_name_active_uq').on(sql`lower(${t.name})`).where(sql`archived_at IS NULL`),
  ],
);

export const categories = pgTable(
  'categories',
  {
    id: id(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id),
    name: text('name').notNull(),
    nature: text('nature').notNull().$type<NatureValue>(),
    /** Stable key for system categories (OPENING, TRADING_PNL …). */
    systemKey: text('system_key').unique(),
    color: text('color'),
    icon: text('icon'),
    sortOrder: integer('sort_order').notNull().default(0),
    archivedAt: tsz('archived_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('categories_nature_chk', inList('nature', NATURES)), index('categories_parent_idx').on(t.parentId)],
);

export const assets = pgTable(
  'assets',
  {
    id: id(),
    symbol: text('symbol').notNull(),
    name: text('name').notNull(),
    assetClass: text('asset_class').notNull().$type<(typeof ASSET_CLASSES)[number]>(),
    /** Quote currency of prices. */
    currency: text('currency').notNull(),
    isin: text('isin'),
    coingeckoId: text('coingecko_id'),
    exchange: text('exchange'),
    priceSource: text('price_source').notNull().default('MANUAL'),
    notes: text('notes'),
    archivedAt: tsz('archived_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('assets_class_chk', inList('asset_class', ASSET_CLASSES)), uniqueIndex('assets_symbol_ccy_uq').on(t.symbol, t.currency)],
);

export const prices = pgTable(
  'prices',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    price: money('price').notNull(),
    currency: text('currency').notNull(),
    source: text('source').notNull().default('MANUAL'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('prices_asset_date_source_uq').on(t.assetId, t.date, t.source), check('prices_positive_chk', sql`price >= 0`)],
);

export const fxRates = pgTable(
  'fx_rates',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    date: date('date').notNull(),
    base: text('base').notNull(),
    quote: text('quote').notNull(),
    rate: money('rate').notNull(),
    source: text('source').notNull().default('ECB'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('fx_rates_uq').on(t.date, t.base, t.quote, t.source), check('fx_rates_positive_chk', sql`rate > 0`)],
);

// ---------------------------------------------------------------------------
// Imports (referenced by many tables)
// ---------------------------------------------------------------------------

export const importBatches = pgTable('import_batches', {
  id: id(),
  kind: text('kind').notNull(),
  filename: text('filename').notNull(),
  fileSha256: text('file_sha256').notNull(),
  status: text('status').notNull().default('PREVIEWED'),
  summary: jsonb('summary'),
  issues: jsonb('issues'),
  createdAt: createdAt(),
  committedAt: tsz('committed_at'),
  rolledBackAt: tsz('rolled_back_at'),
});

export const importProfiles = pgTable('import_profiles', {
  id: id(),
  name: text('name').notNull().unique(),
  kind: text('kind').notNull(),
  mapping: jsonb('mapping').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

export const transactions = pgTable(
  'transactions',
  {
    id: id(),
    occurredAt: tsz('occurred_at').notNull(),
    type: text('type').notNull().$type<(typeof TX_TYPES)[number]>(),
    description: text('description'),
    payee: text('payee'),
    notes: text('notes'),
    status: text('status').notNull().default('CLEARED'),
    source: text('source').notNull().default('MANUAL').$type<(typeof SOURCES)[number]>(),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    dedupeKey: text('dedupe_key'),
    externalRef: text('external_ref'),
    /** Set when generated from a trade fill (edit the fill, not this entry). */
    fillId: uuid('fill_id'),
    recurringRuleId: uuid('recurring_rule_id'),
    occurrenceDate: date('occurrence_date'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('transactions_type_chk', inList('type', TX_TYPES)),
    check('transactions_status_chk', inList('status', ['CLEARED', 'PENDING'])),
    index('transactions_occurred_idx').on(t.occurredAt),
    uniqueIndex('transactions_dedupe_uq').on(t.dedupeKey).where(sql`dedupe_key IS NOT NULL AND deleted_at IS NULL`),
    uniqueIndex('transactions_fill_uq').on(t.fillId).where(sql`fill_id IS NOT NULL AND deleted_at IS NULL`),
    uniqueIndex('transactions_occurrence_uq').on(t.recurringRuleId, t.occurrenceDate).where(sql`recurring_rule_id IS NOT NULL AND deleted_at IS NULL`),
  ],
);

export const transactionLines = pgTable(
  'transaction_lines',
  {
    id: id(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    lineNo: smallint('line_no').notNull(),
    kind: text('kind').notNull().$type<(typeof LINE_KINDS)[number]>(),
    accountId: uuid('account_id').references(() => accounts.id),
    categoryId: uuid('category_id').references(() => categories.id),
    currency: text('currency').notNull(),
    amount: money('amount').notNull(),
    amountBase: money('amount_base'),
    assetId: uuid('asset_id').references(() => assets.id),
    quantity: numeric('quantity'),
    costBasis: money('cost_basis'),
    feeAmount: money('fee_amount'),
    adjustmentClass: text('adjustment_class').$type<(typeof ADJUSTMENT_CLASSES)[number]>(),
    memo: text('memo'),
  },
  (t) => [
    check('lines_kind_chk', inList('kind', LINE_KINDS)),
    check('lines_category_xor_account_chk', sql`(kind = 'CATEGORY') = (category_id IS NOT NULL) AND (kind <> 'CATEGORY') = (account_id IS NOT NULL)`),
    check('lines_asset_chk', sql`(kind = 'ASSET') = (asset_id IS NOT NULL AND quantity IS NOT NULL)`),
    check('lines_quantity_nonzero_chk', sql`quantity IS NULL OR quantity <> 0`),
    check('lines_adjustment_chk', sql`adjustment_class IS NULL OR adjustment_class IN ('PERFORMANCE','EXTERNAL','THIRD_PARTY','UNEXPLAINED')`),
    uniqueIndex('lines_tx_lineno_uq').on(t.transactionId, t.lineNo),
    index('lines_account_idx').on(t.accountId),
    index('lines_category_idx').on(t.categoryId),
    index('lines_asset_idx').on(t.assetId),
  ],
);

export const accountSnapshots = pgTable(
  'account_snapshots',
  {
    id: id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    at: tsz('at').notNull(),
    currency: text('currency').notNull(),
    balance: money('balance'),
    equity: money('equity'),
    credit: money('credit'),
    unrealized: money('unrealized'),
    marketValue: money('market_value'),
    margin: money('margin'),
    freeMargin: money('free_margin'),
    withdrawable: money('withdrawable'),
    source: text('source').notNull().default('MANUAL'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    notes: text('notes'),
    createdAt: createdAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [index('snapshots_account_at_idx').on(t.accountId, t.at)],
);

// ---------------------------------------------------------------------------
// Trading sub-ledger
// ---------------------------------------------------------------------------

export const instruments = pgTable('instruments', {
  id: id(),
  symbol: text('symbol').notNull().unique(),
  name: text('name'),
  assetClass: text('asset_class').notNull().default('OTHER'),
  quoteCurrency: text('quote_currency').notNull(),
  /** Units per 1.0 lot (broker-specific; can be overridden per account later). */
  contractSize: money('contract_size'),
  tickSize: money('tick_size'),
  notes: text('notes'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const strategies = pgTable('strategies', {
  id: id(),
  name: text('name').notNull().unique(),
  description: text('description'),
  archivedAt: tsz('archived_at'),
  createdAt: createdAt(),
});

export const tags = pgTable('tags', {
  id: id(),
  name: text('name').notNull().unique(),
  kind: text('kind').notNull().default('BEHAVIOR'),
  color: text('color'),
  description: text('description'),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: createdAt(),
});

export const tradeIdeas = pgTable(
  'trade_ideas',
  {
    id: id(),
    accountId: uuid('account_id').references(() => accounts.id),
    instrumentId: uuid('instrument_id').references(() => instruments.id),
    direction: text('direction'),
    bias: text('bias'),
    plannedEntry: money('planned_entry'),
    plannedStop: money('planned_stop'),
    plannedTarget: money('planned_target'),
    plannedRisk: money('planned_risk'),
    plannedRiskPct: numeric('planned_risk_pct'),
    signalSource: text('signal_source'),
    signalProvider: text('signal_provider'),
    strategyId: uuid('strategy_id').references(() => strategies.id),
    session: text('session'),
    thesis: text('thesis'),
    review: text('review'),
    followedPlan: boolean('followed_plan'),
    executionRating: smallint('execution_rating'),
    emotions: text('emotions'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [
    check('ideas_direction_chk', sql`direction IS NULL OR direction IN ('BUY','SELL')`),
    check('ideas_bias_chk', sql`bias IS NULL OR bias IN ('LONG','SHORT','NEUTRAL')`),
    check('ideas_signal_chk', sql`signal_source IS NULL OR signal_source IN ('SIGNAL','SELF')`),
    check('ideas_rating_chk', sql`execution_rating IS NULL OR execution_rating BETWEEN 1 AND 5`),
    index('ideas_account_idx').on(t.accountId),
  ],
);

export const tradeIdeaTags = pgTable(
  'trade_idea_tags',
  {
    ideaId: uuid('idea_id')
      .notNull()
      .references(() => tradeIdeas.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.ideaId, t.tagId] })],
);

export const positions = pgTable(
  'positions',
  {
    id: id(),
    ideaId: uuid('idea_id').references(() => tradeIdeas.id),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    instrumentId: uuid('instrument_id')
      .notNull()
      .references(() => instruments.id),
    direction: text('direction').notNull(),
    brokerTicket: text('broker_ticket'),
    stopLoss: money('stop_loss'),
    takeProfit: money('take_profit'),
    closeReason: text('close_reason'),
    notes: text('notes'),
    source: text('source').notNull().default('MANUAL'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [
    check('positions_direction_chk', sql`direction IN ('BUY','SELL')`),
    check('positions_close_reason_chk', sql`close_reason IS NULL OR close_reason IN ('TP','SL','MANUAL','STOP_OUT','OTHER')`),
    uniqueIndex('positions_ticket_uq').on(t.accountId, t.brokerTicket).where(sql`broker_ticket IS NOT NULL AND deleted_at IS NULL`),
    index('positions_idea_idx').on(t.ideaId),
    index('positions_account_idx').on(t.accountId),
  ],
);

export const fills = pgTable(
  'fills',
  {
    id: id(),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id, { onDelete: 'cascade' }),
    side: text('side').notNull(),
    at: tsz('at').notNull(),
    volume: numeric('volume').notNull(),
    price: money('price').notNull(),
    pnl: money('pnl'),
    commission: money('commission'),
    swap: money('swap'),
    brokerDealId: text('broker_deal_id'),
    createdAt: createdAt(),
  },
  (t) => [
    check('fills_side_chk', sql`side IN ('OPEN','CLOSE')`),
    check('fills_volume_chk', sql`volume > 0`),
    uniqueIndex('fills_deal_uq').on(t.positionId, t.brokerDealId).where(sql`broker_deal_id IS NOT NULL`),
    index('fills_position_idx').on(t.positionId),
    index('fills_at_idx').on(t.at),
  ],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    date: date('date').notNull(),
    accountId: uuid('account_id').references(() => accounts.id),
    kind: text('kind').notNull().default('DAILY'),
    title: text('title'),
    body: text('body'),
    mood: smallint('mood'),
    discipline: smallint('discipline'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: tsz('deleted_at'),
  },
  (t) => [index('journal_date_idx').on(t.date)],
);

export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    ownerType: text('owner_type').notNull(),
    ownerId: uuid('owner_id').notNull(),
    kind: text('kind').notNull().default('OTHER'),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('attachments_owner_idx').on(t.ownerType, t.ownerId)],
);

// ---------------------------------------------------------------------------
// Budget, recurring, goals
// ---------------------------------------------------------------------------

export const budgetLines = pgTable(
  'budget_lines',
  {
    id: id(),
    /** 'YYYY-MM' */
    month: text('month').notNull(),
    kind: text('kind').notNull(),
    label: text('label').notNull(),
    categoryId: uuid('category_id').references(() => categories.id),
    accountId: uuid('account_id').references(() => accounts.id),
    planned: money('planned').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    notes: text('notes'),
    source: text('source').notNull().default('MANUAL'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('budget_kind_chk', sql`kind IN ('INCOME','EXPENSE','SAVINGS','TRANSFER_IN')`),
    check('budget_month_chk', sql`month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check('budget_ref_chk', sql`(kind IN ('INCOME','EXPENSE') AND category_id IS NOT NULL AND account_id IS NULL) OR (kind IN ('SAVINGS','TRANSFER_IN') AND account_id IS NOT NULL AND category_id IS NULL)`),
    uniqueIndex('budget_cat_uq').on(t.month, t.kind, t.categoryId).where(sql`category_id IS NOT NULL`),
    uniqueIndex('budget_acc_uq').on(t.month, t.kind, t.accountId).where(sql`account_id IS NOT NULL`),
  ],
);

export const budgetManualActuals = pgTable(
  'budget_manual_actuals',
  {
    id: id(),
    month: text('month').notNull(),
    kind: text('kind').notNull(),
    categoryId: uuid('category_id').references(() => categories.id),
    accountId: uuid('account_id').references(() => accounts.id),
    amount: money('amount').notNull(),
    note: text('note'),
    source: text('source').notNull().default('MANUAL'),
    importBatchId: uuid('import_batch_id').references(() => importBatches.id),
    dedupeKey: text('dedupe_key').unique(),
    createdAt: createdAt(),
  },
  (t) => [index('manual_actuals_month_idx').on(t.month)],
);

export const monthlyReviews = pgTable('monthly_reviews', {
  month: text('month').primaryKey(),
  wentWell: text('went_well'),
  overBudget: text('over_budget'),
  why: text('why'),
  nextActions: text('next_actions'),
  tradingReview: text('trading_review'),
  mood: smallint('mood'),
  updatedAt: updatedAt(),
});

export const recurringRules = pgTable('recurring_rules', {
  id: id(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  amount: money('amount').notNull(),
  currency: text('currency').notNull(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id),
  categoryId: uuid('category_id').references(() => categories.id),
  toAccountId: uuid('to_account_id').references(() => accounts.id),
  frequency: text('frequency').notNull(),
  interval: integer('interval').notNull().default(1),
  dayOfMonth: smallint('day_of_month'),
  monthOfYear: smallint('month_of_year'),
  weekday: smallint('weekday'),
  startDate: date('start_date').notNull(),
  endDate: date('end_date'),
  active: boolean('active').notNull().default(true),
  notes: text('notes'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const recurringSkips = pgTable(
  'recurring_skips',
  {
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => recurringRules.id, { onDelete: 'cascade' }),
    occurrenceDate: date('occurrence_date').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.occurrenceDate] })],
);

export const goals = pgTable(
  'goals',
  {
    id: id(),
    parentId: uuid('parent_id').references((): AnyPgColumn => goals.id),
    name: text('name').notNull(),
    targetAmount: money('target_amount'),
    currency: text('currency').notNull().default('EUR'),
    targetDate: date('target_date'),
    priority: integer('priority').notNull().default(3),
    monthlyTarget: money('monthly_target'),
    status: text('status').notNull().default('ACTIVE'),
    manualAmount: money('manual_amount'),
    notes: text('notes'),
    color: text('color'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check('goals_status_chk', sql`status IN ('ACTIVE','ACHIEVED','ARCHIVED')`)],
);

export const goalAllocations = pgTable(
  'goal_allocations',
  {
    id: id(),
    goalId: uuid('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id),
    mode: text('mode').notNull(),
    value: money('value').notNull(),
  },
  (t) => [
    check('alloc_mode_chk', sql`mode IN ('PERCENT','AMOUNT')`),
    check('alloc_value_chk', sql`value >= 0 AND (mode <> 'PERCENT' OR value <= 100)`),
    uniqueIndex('alloc_goal_account_uq').on(t.goalId, t.accountId),
  ],
);
