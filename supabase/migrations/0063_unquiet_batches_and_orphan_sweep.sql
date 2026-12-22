-- 0063: Release "Contract ignored:" quiets in small batches so a big contract can't hit the statement timeout.
-- Old function (0052) un-quieted every line for a contract in ONE call; a contract with many lines timed out
-- and left its lines quieted after the contract had already reopened.
-- Adds:
--   * unquiet_ignored_contract_exceptions_batch(contract, manufacturer, limit) - one small batch per call.
--   * release_orphaned_ignore_quiets(limit) - releases any "Contract ignored:" quiet whose contract is no longer
--     IGNORED (self-heals rows left behind by a failed release). Uses the 0061 partial index.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor after 0061.

create or replace function public.unquiet_ignored_contract_exceptions_batch(
  p_contract text,
  p_manufacturer text,
  p_limit integer default 500
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
begin
  with picked as (
    select ctid
      from public.edi845_exceptions
     where contract_number = p_contract
       and resolved_at is null
       and is_quieted
       and quiet_reason like 'Contract ignored:%'
       and (p_manufacturer is null or lower(btrim(manufacturer)) = lower(btrim(p_manufacturer)))
     limit greatest(1, least(coalesce(p_limit, 500), 2000))
  )
  update public.edi845_exceptions e
     set is_quieted = false
    from picked
   where e.ctid = picked.ctid;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.unquiet_ignored_contract_exceptions_batch(text, text, integer) from public, anon, authenticated;
grant execute on function public.unquiet_ignored_contract_exceptions_batch(text, text, integer) to service_role;

create or replace function public.release_orphaned_ignore_quiets(p_limit integer default 500)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
begin
  with picked as (
    select e.ctid
      from public.edi845_exceptions e
     where e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and not exists (
         select 1
           from public.unloaded_contracts u
          where u.staging_status = 'IGNORED'
            and u.contract_number = e.contract_number
            and lower(btrim(u.manufacturer)) = lower(btrim(e.manufacturer))
       )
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
