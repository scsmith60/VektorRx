-- 0083: Orphan ignore-quiet sweep was timing out.
-- release_orphaned_ignore_quiets walked every open "Contract ignored:" quiet looking for
-- rows whose contract is no longer IGNORED. About 475k such rows are still legitimately
-- quieted, and only a few hundred are orphans, so the LIMIT never filled and the scan
-- ran past the API statement timeout. The rescan then skipped the sweep and left those
-- lines quieted.
-- This version skip-scans the quieted contract numbers, checks only those contracts,
-- and releases the orphan rows. statement_timeout matches the other rescan RPCs.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor.

create or replace function public.release_orphaned_ignore_quiets(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '30s'
as $$
declare
  n integer := 0;
  lim integer := greatest(1, least(coalesce(p_limit, 500), 2000));
begin
  with recursive quiet_contract as (
    select min(e.contract_number) as contract_number
      from public.edi845_exceptions e
     where e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
    union all
    select (
      select min(e.contract_number)
        from public.edi845_exceptions e
       where e.resolved_at is null
         and e.is_quieted
         and e.quiet_reason like 'Contract ignored:%'
         and e.contract_number > quiet_contract.contract_number
    )
      from quiet_contract
     where quiet_contract.contract_number is not null
  ),
  pairs as (
    select c.contract_number, m.mfr
      from quiet_contract c
      join lateral (
        select distinct lower(btrim(e.manufacturer)) as mfr
          from public.edi845_exceptions e
         where e.contract_number = c.contract_number
           and e.resolved_at is null
           and e.is_quieted
           and e.quiet_reason like 'Contract ignored:%'
      ) m on true
     where c.contract_number is not null
  ),
  orphans as (
    select p.contract_number, p.mfr
      from pairs p
     where not exists (
       select 1
         from public.unloaded_contracts u
        where u.staging_status = 'IGNORED'
          and u.contract_number = p.contract_number
          and lower(btrim(u.manufacturer)) = p.mfr
     )
  ),
  picked as (
    select e.ctid
      from public.edi845_exceptions e
      join orphans o
        on o.contract_number = e.contract_number
       and o.mfr = lower(btrim(e.manufacturer))
     where e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
     limit lim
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
