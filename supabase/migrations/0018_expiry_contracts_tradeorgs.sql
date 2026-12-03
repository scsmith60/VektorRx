-- 0018: Extend contract_expiry_summary to include physical unique contracts (CONTRACTS)
-- and 7xxxxx trade orgs (TRADE_ORG) alongside PRICING and ROSTER.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0010).

do $$
declare
  con text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.contract_expiry_summary'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%kind%';
  if con is not null then
    execute format('alter table public.contract_expiry_summary drop constraint %I', con);
  end if;
end $$;

alter table public.contract_expiry_summary
  add constraint contract_expiry_summary_kind_check
  check (kind in ('PRICING', 'ROSTER', 'CONTRACTS', 'TRADE_ORG'));
