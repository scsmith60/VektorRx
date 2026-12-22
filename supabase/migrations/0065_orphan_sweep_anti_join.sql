-- 0065: Faster release_orphaned_ignore_quiets.
-- 0063 checked NOT EXISTS against unloaded_contracts for each candidate row. Most quieted rows belong to contracts
-- that are still IGNORED, so each batch walked many rows before it found 500 orphans and timed out.
-- This version materializes the (small) IGNORED set once and anti-joins against it, so the database makes one pass.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor.

create or replace function public.release_orphaned_ignore_quiets(p_limit integer default 500)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
begin
  with ignored as materialized (
    select contract_number, lower(btrim(manufacturer)) as mfr
      from public.unloaded_contracts
     where staging_status = 'IGNORED'
  ),
  picked as (
    select e.ctid
      from public.edi845_exceptions e
      left join ignored i
        on i.contract_number = e.contract_number
       and i.mfr = lower(btrim(e.manufacturer))
     where e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and i.contract_number is null
     limit greatest(1, least(coalesce(p_limit, 500), 2000))
  )
  update public.edi845_exceptions e
     set is_quieted = false
    from picked
   where e.ctid = picked.ctid;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.release_orphaned_ignore_quiets(integer) from public, anon, authenticated;
grant execute on function public.release_orphaned_ignore_quiets(integer) to service_role;
