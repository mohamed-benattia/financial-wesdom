CREATE TABLE "account_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"currency" text NOT NULL,
	"balance" numeric,
	"equity" numeric,
	"credit" numeric,
	"unrealized" numeric,
	"market_value" numeric,
	"margin" numeric,
	"free_margin" numeric,
	"withdrawable" numeric,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"import_batch_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"institution_id" uuid,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"currency" text NOT NULL,
	"reporting_class" text NOT NULL,
	"valuation_mode" text NOT NULL,
	"cost_method" text DEFAULT 'AVERAGE_COST' NOT NULL,
	"include_in_net_worth" boolean DEFAULT true NOT NULL,
	"is_trading" boolean DEFAULT false NOT NULL,
	"has_credit" boolean DEFAULT false NOT NULL,
	"purpose" text,
	"account_number_masked" text,
	"opened_on" date,
	"archived_at" timestamp with time zone,
	"color" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_type_chk" CHECK (type IN ('BANK', 'CASH_SAVINGS', 'EMPLOYEE_SAVINGS', 'RETIREMENT', 'PEA', 'SECURITIES', 'CRYPTO_EXCHANGE', 'CRYPTO_WALLET', 'CFD_BROKER', 'STOCK_BROKER', 'CASH', 'REAL_ESTATE', 'OTHER_ASSET', 'LIABILITY')),
	CONSTRAINT "accounts_class_chk" CHECK (reporting_class IN ('LIQUIDITY', 'SAVINGS', 'LONG_TERM', 'TRADING', 'OTHER')),
	CONSTRAINT "accounts_valuation_chk" CHECK (valuation_mode IN ('LEDGER', 'HOLDINGS', 'SNAPSHOT')),
	CONSTRAINT "accounts_cost_method_chk" CHECK (cost_method IN ('AVERAGE_COST', 'FIFO')),
	CONSTRAINT "accounts_currency_chk" CHECK (currency ~ '^[A-Z0-9]{2,10}$')
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"asset_class" text NOT NULL,
	"currency" text NOT NULL,
	"isin" text,
	"coingecko_id" text,
	"exchange" text,
	"price_source" text DEFAULT 'MANUAL' NOT NULL,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_class_chk" CHECK (asset_class IN ('STOCK', 'ETF', 'FUND', 'CRYPTO', 'BOND', 'CASH_EQUIVALENT', 'COMMODITY', 'REAL_ESTATE', 'OTHER'))
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text DEFAULT 'OTHER' NOT NULL,
	"storage_key" text NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"context" jsonb
);
--> statement-breakpoint
CREATE TABLE "budget_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"category_id" uuid,
	"account_id" uuid,
	"planned" numeric NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"import_batch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_kind_chk" CHECK (kind IN ('INCOME','EXPENSE','SAVINGS','TRANSFER_IN')),
	CONSTRAINT "budget_month_chk" CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "budget_ref_chk" CHECK ((kind IN ('INCOME','EXPENSE') AND category_id IS NOT NULL AND account_id IS NULL) OR (kind IN ('SAVINGS','TRANSFER_IN') AND account_id IS NOT NULL AND category_id IS NULL))
);
--> statement-breakpoint
CREATE TABLE "budget_manual_actuals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"kind" text NOT NULL,
	"category_id" uuid,
	"account_id" uuid,
	"amount" numeric NOT NULL,
	"note" text,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"import_batch_id" uuid,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_manual_actuals_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"nature" text NOT NULL,
	"system_key" text,
	"color" text,
	"icon" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_system_key_unique" UNIQUE("system_key"),
	CONSTRAINT "categories_nature_chk" CHECK (nature IN ('INCOME', 'EXPENSE', 'EMPLOYER_CONTRIBUTION', 'TAX', 'OPENING', 'EXTERNAL_TRANSFER', 'INVESTMENT_INCOME', 'INVESTMENT_COST', 'TRADING_PNL', 'TRADING_COMMISSION', 'TRADING_SWAP', 'FX', 'BONUS', 'ADJUSTMENT'))
);
--> statement-breakpoint
CREATE TABLE "fills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position_id" uuid NOT NULL,
	"side" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"volume" numeric NOT NULL,
	"price" numeric NOT NULL,
	"pnl" numeric,
	"commission" numeric,
	"swap" numeric,
	"broker_deal_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fills_side_chk" CHECK (side IN ('OPEN','CLOSE')),
	CONSTRAINT "fills_volume_chk" CHECK (volume > 0)
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"date" date NOT NULL,
	"base" text NOT NULL,
	"quote" text NOT NULL,
	"rate" numeric NOT NULL,
	"source" text DEFAULT 'ECB' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rates_positive_chk" CHECK (rate > 0)
);
--> statement-breakpoint
CREATE TABLE "goal_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"goal_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"value" numeric NOT NULL,
	CONSTRAINT "alloc_mode_chk" CHECK (mode IN ('PERCENT','AMOUNT')),
	CONSTRAINT "alloc_value_chk" CHECK (value >= 0 AND (mode <> 'PERCENT' OR value <= 100))
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"target_amount" numeric,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"target_date" date,
	"priority" integer DEFAULT 3 NOT NULL,
	"monthly_target" numeric,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"manual_amount" numeric,
	"notes" text,
	"color" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goals_status_chk" CHECK (status IN ('ACTIVE','ACHIEVED','ARCHIVED'))
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"filename" text NOT NULL,
	"file_sha256" text NOT NULL,
	"status" text DEFAULT 'PREVIEWED' NOT NULL,
	"summary" jsonb,
	"issues" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_at" timestamp with time zone,
	"rolled_back_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "import_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_profiles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "institutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'OTHER' NOT NULL,
	"website" text,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"symbol" text NOT NULL,
	"name" text,
	"asset_class" text DEFAULT 'OTHER' NOT NULL,
	"quote_currency" text NOT NULL,
	"contract_size" numeric,
	"tick_size" numeric,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instruments_symbol_unique" UNIQUE("symbol")
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"account_id" uuid,
	"kind" text DEFAULT 'DAILY' NOT NULL,
	"title" text,
	"body" text,
	"mood" smallint,
	"discipline" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"success" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monthly_reviews" (
	"month" text PRIMARY KEY NOT NULL,
	"went_well" text,
	"over_budget" text,
	"why" text,
	"next_actions" text,
	"trading_review" text,
	"mood" smallint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idea_id" uuid,
	"account_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"broker_ticket" text,
	"stop_loss" numeric,
	"take_profit" numeric,
	"close_reason" text,
	"notes" text,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"import_batch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "positions_direction_chk" CHECK (direction IN ('BUY','SELL')),
	CONSTRAINT "positions_close_reason_chk" CHECK (close_reason IS NULL OR close_reason IN ('TP','SL','MANUAL','STOP_OUT','OTHER'))
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"asset_id" uuid NOT NULL,
	"date" date NOT NULL,
	"price" numeric NOT NULL,
	"currency" text NOT NULL,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prices_positive_chk" CHECK (price >= 0)
);
--> statement-breakpoint
CREATE TABLE "recurring_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric NOT NULL,
	"currency" text NOT NULL,
	"account_id" uuid NOT NULL,
	"category_id" uuid,
	"to_account_id" uuid,
	"frequency" text NOT NULL,
	"interval" integer DEFAULT 1 NOT NULL,
	"day_of_month" smallint,
	"month_of_year" smallint,
	"weekday" smallint,
	"start_date" date NOT NULL,
	"end_date" date,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recurring_skips" (
	"rule_id" uuid NOT NULL,
	"occurrence_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_skips_rule_id_occurrence_date_pk" PRIMARY KEY("rule_id","occurrence_date")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pending_totp" boolean DEFAULT false NOT NULL,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "strategies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "strategies_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'BEHAVIOR' NOT NULL,
	"color" text,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "trade_idea_tags" (
	"idea_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "trade_idea_tags_idea_id_tag_id_pk" PRIMARY KEY("idea_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "trade_ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"instrument_id" uuid,
	"direction" text,
	"bias" text,
	"planned_entry" numeric,
	"planned_stop" numeric,
	"planned_target" numeric,
	"planned_risk" numeric,
	"planned_risk_pct" numeric,
	"signal_source" text,
	"signal_provider" text,
	"strategy_id" uuid,
	"session" text,
	"thesis" text,
	"review" text,
	"followed_plan" boolean,
	"execution_rating" smallint,
	"emotions" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ideas_direction_chk" CHECK (direction IS NULL OR direction IN ('BUY','SELL')),
	CONSTRAINT "ideas_bias_chk" CHECK (bias IS NULL OR bias IN ('LONG','SHORT','NEUTRAL')),
	CONSTRAINT "ideas_signal_chk" CHECK (signal_source IS NULL OR signal_source IN ('SIGNAL','SELF')),
	CONSTRAINT "ideas_rating_chk" CHECK (execution_rating IS NULL OR execution_rating BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE TABLE "transaction_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid,
	"category_id" uuid,
	"currency" text NOT NULL,
	"amount" numeric NOT NULL,
	"amount_base" numeric,
	"asset_id" uuid,
	"quantity" numeric,
	"cost_basis" numeric,
	"fee_amount" numeric,
	"adjustment_class" text,
	"memo" text,
	CONSTRAINT "lines_kind_chk" CHECK (kind IN ('CASH', 'CREDIT', 'ASSET', 'CATEGORY')),
	CONSTRAINT "lines_category_xor_account_chk" CHECK ((kind = 'CATEGORY') = (category_id IS NOT NULL) AND (kind <> 'CATEGORY') = (account_id IS NOT NULL)),
	CONSTRAINT "lines_asset_chk" CHECK ((kind = 'ASSET') = (asset_id IS NOT NULL AND quantity IS NOT NULL)),
	CONSTRAINT "lines_quantity_nonzero_chk" CHECK (quantity IS NULL OR quantity <> 0),
	CONSTRAINT "lines_adjustment_chk" CHECK (adjustment_class IS NULL OR adjustment_class IN ('PERFORMANCE','EXTERNAL','THIRD_PARTY','UNEXPLAINED'))
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"type" text NOT NULL,
	"description" text,
	"payee" text,
	"notes" text,
	"status" text DEFAULT 'CLEARED' NOT NULL,
	"source" text DEFAULT 'MANUAL' NOT NULL,
	"import_batch_id" uuid,
	"dedupe_key" text,
	"external_ref" text,
	"fill_id" uuid,
	"recurring_rule_id" uuid,
	"occurrence_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "transactions_type_chk" CHECK (type IN ('OPENING_BALANCE', 'INCOME', 'EXPENSE', 'REFUND', 'TRANSFER', 'DEPOSIT', 'WITHDRAWAL', 'BONUS_CREDIT', 'BONUS_REMOVAL', 'BONUS_CONVERSION', 'TRADE_PNL', 'COMMISSION', 'SWAP', 'BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'TAX', 'FX_EXCHANGE', 'EMPLOYER_CONTRIBUTION', 'ASSET_TRANSFER', 'SPLIT', 'REWARD', 'ADJUSTMENT')),
	CONSTRAINT "transactions_status_chk" CHECK (status IN ('CLEARED', 'PENDING'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"password_hash" text NOT NULL,
	"totp_secret_enc" text,
	"totp_enabled" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_institution_id_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."institutions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_manual_actuals" ADD CONSTRAINT "budget_manual_actuals_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_manual_actuals" ADD CONSTRAINT "budget_manual_actuals_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_manual_actuals" ADD CONSTRAINT "budget_manual_actuals_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_allocations" ADD CONSTRAINT "goal_allocations_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_allocations" ADD CONSTRAINT "goal_allocations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_parent_id_goals_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."goals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_idea_id_trade_ideas_id_fk" FOREIGN KEY ("idea_id") REFERENCES "public"."trade_ideas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_to_account_id_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_skips" ADD CONSTRAINT "recurring_skips_rule_id_recurring_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."recurring_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_idea_tags" ADD CONSTRAINT "trade_idea_tags_idea_id_trade_ideas_id_fk" FOREIGN KEY ("idea_id") REFERENCES "public"."trade_ideas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_idea_tags" ADD CONSTRAINT "trade_idea_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_ideas" ADD CONSTRAINT "trade_ideas_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_ideas" ADD CONSTRAINT "trade_ideas_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_ideas" ADD CONSTRAINT "trade_ideas_strategy_id_strategies_id_fk" FOREIGN KEY ("strategy_id") REFERENCES "public"."strategies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_lines" ADD CONSTRAINT "transaction_lines_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_lines" ADD CONSTRAINT "transaction_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_lines" ADD CONSTRAINT "transaction_lines_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_lines" ADD CONSTRAINT "transaction_lines_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "snapshots_account_at_idx" ON "account_snapshots" USING btree ("account_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_name_active_uq" ON "accounts" USING btree (lower("name")) WHERE archived_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "assets_symbol_ccy_uq" ON "assets" USING btree ("symbol","currency");--> statement-breakpoint
CREATE INDEX "attachments_owner_idx" ON "attachments" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "audit_entity_idx" ON "audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "audit_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "budget_cat_uq" ON "budget_lines" USING btree ("month","kind","category_id") WHERE category_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_acc_uq" ON "budget_lines" USING btree ("month","kind","account_id") WHERE account_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "manual_actuals_month_idx" ON "budget_manual_actuals" USING btree ("month");--> statement-breakpoint
CREATE INDEX "categories_parent_idx" ON "categories" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fills_deal_uq" ON "fills" USING btree ("position_id","broker_deal_id") WHERE broker_deal_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "fills_position_idx" ON "fills" USING btree ("position_id");--> statement-breakpoint
CREATE INDEX "fills_at_idx" ON "fills" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "fx_rates_uq" ON "fx_rates" USING btree ("date","base","quote","source");--> statement-breakpoint
CREATE UNIQUE INDEX "alloc_goal_account_uq" ON "goal_allocations" USING btree ("goal_id","account_id");--> statement-breakpoint
CREATE INDEX "journal_date_idx" ON "journal_entries" USING btree ("date");--> statement-breakpoint
CREATE INDEX "login_attempts_key_at_idx" ON "login_attempts" USING btree ("key","at");--> statement-breakpoint
CREATE UNIQUE INDEX "positions_ticket_uq" ON "positions" USING btree ("account_id","broker_ticket") WHERE broker_ticket IS NOT NULL AND deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX "positions_idea_idx" ON "positions" USING btree ("idea_id");--> statement-breakpoint
CREATE INDEX "positions_account_idx" ON "positions" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "prices_asset_date_source_uq" ON "prices" USING btree ("asset_id","date","source");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ideas_account_idx" ON "trade_ideas" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lines_tx_lineno_uq" ON "transaction_lines" USING btree ("transaction_id","line_no");--> statement-breakpoint
CREATE INDEX "lines_account_idx" ON "transaction_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "lines_category_idx" ON "transaction_lines" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "lines_asset_idx" ON "transaction_lines" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "transactions_occurred_idx" ON "transactions" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_dedupe_uq" ON "transactions" USING btree ("dedupe_key") WHERE dedupe_key IS NOT NULL AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_fill_uq" ON "transactions" USING btree ("fill_id") WHERE fill_id IS NOT NULL AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_occurrence_uq" ON "transactions" USING btree ("recurring_rule_id","occurrence_date") WHERE recurring_rule_id IS NOT NULL AND deleted_at IS NULL;