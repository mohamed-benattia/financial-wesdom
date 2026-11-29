-- Ledger integrity rules enforced by the database itself (defence in depth: the
-- services already validate with the engine, but no code path can bypass these).

-- 1) Double entry: every transaction must balance when the database transaction commits.
--    Single-currency entries: Σ amount = 0. Multi-currency entries: every line carries
--    amount_base and Σ amount_base = 0 (the executed exchange rate is implied by the legs).
CREATE OR REPLACE FUNCTION fcc_check_transaction_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  tid uuid;
  n_lines integer;
  n_currencies integer;
  total numeric;
  total_base numeric;
  missing_base integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    tid := OLD.transaction_id;
  ELSE
    tid := NEW.transaction_id;
  END IF;

  SELECT count(*), count(DISTINCT currency), coalesce(sum(amount), 0), coalesce(sum(amount_base), 0),
         count(*) FILTER (WHERE amount_base IS NULL)
    INTO n_lines, n_currencies, total, total_base, missing_base
    FROM transaction_lines
   WHERE transaction_id = tid;

  IF n_lines = 0 THEN
    RETURN NULL; -- the whole transaction was removed
  END IF;

  IF n_currencies = 1 THEN
    IF total <> 0 THEN
      RAISE EXCEPTION 'Ledger transaction % does not balance (sum = %)', tid, total
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF missing_base > 0 THEN
      RAISE EXCEPTION 'Multi-currency ledger transaction % has % line(s) without a base amount', tid, missing_base
        USING ERRCODE = 'check_violation';
    END IF;
    IF total_base <> 0 THEN
      RAISE EXCEPTION 'Ledger transaction % does not balance in base currency (sum = %)', tid, total_base
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER transaction_lines_balance
  AFTER INSERT OR UPDATE OR DELETE ON transaction_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION fcc_check_transaction_balance();
--> statement-breakpoint

-- 2) The audit trail is append-only.
CREATE OR REPLACE FUNCTION fcc_audit_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% is not allowed)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION fcc_audit_append_only();
--> statement-breakpoint

-- 3) A category's nature decides how history is interpreted (income vs performance vs
--    flow). Changing it once lines reference the category would silently rewrite history.
CREATE OR REPLACE FUNCTION fcc_category_nature_locked() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nature IS DISTINCT FROM OLD.nature
     AND EXISTS (SELECT 1 FROM transaction_lines WHERE category_id = OLD.id) THEN
    RAISE EXCEPTION 'Category % is used by ledger lines: its nature cannot change (create a new category instead)', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER categories_nature_locked
  BEFORE UPDATE OF nature ON categories
  FOR EACH ROW EXECUTE FUNCTION fcc_category_nature_locked();
