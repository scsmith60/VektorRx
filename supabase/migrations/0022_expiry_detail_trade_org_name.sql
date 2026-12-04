-- 0022: Store the trade org name on expiry drill-down detail (Trade orgs 7xxxxx tile).
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0021).

alter table public.contract_expiry_details add column if not exists trade_org_name text;
