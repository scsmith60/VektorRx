-- 0066: Fix reopen_ignored_contracts_for_keys statement timeout (still timing out after 0061).
-- The agent passes only the newly matchable keys (tens to a few hundred), but 0061 still walked every open
-- line quieted by a contract ignore (very large after the ignored-line backfill) and tested each row.
-- This version starts from the keys: three small partial indexes over the ignore-quieted lines, keyed by
-- NDC / HIN / DEA, so each key is one index probe. Then the hits join the (small) IGNORED contract list.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor, one statement at a time if needed.

create index if not exists edi845_exceptions_ignored_quiet_ndc_idx
  on public.edi845_exceptions ((replace(ndc, '-', '')))
  include (contract_number, manufacturer)
  where resolved_at is null
    and is_quieted
    and quiet_reason like 'Contract ignored:%'
    and ndc is not null;

create index if not exists edi845_exceptions_ignored_quiet_hin_idx
  on public.edi845_exceptions (hin)
  include (contract_number, manufacturer)
  where resolved_at is null
    and is_quieted
    and quiet_reason like 'Contract ignored:%'
    and hin is not null;

create index if not exists edi845_exceptions_ignored_quiet_dea_idx
  on public.edi845_exceptions (dea_number)
  include (contract_number, manufacturer)
  where resolved_at is null
    and is_quieted
    and quiet_reason like 'Contract ignored:%'
    and dea_number is not null;

create or replace function public.reopen_ignored_contracts_for_keys(p_ndcs text[], p_hins text[], p_deas text[])
returns table (contract_number text, manufacturer text)
language plpgsql security definer set search_path = public as $$
declare
  v_ndcs text[] := array(select distinct replace(x, '-', '') from unnest(coalesce(p_ndcs, '{}'::text[])) as x where x <> '');
  v_hins text[] := array(select distinct x from unnest(coalesce(p_hins, '{}'::text[])) as x where x <> '');
  v_deas text[] := array(select distinct x from unnest(coalesce(p_deas, '{}'::text[])) as x where x <> '');
begin
  return query
  with ndc_hits as (
    select distinct e.contract_number, lower(btrim(e.manufacturer)) as mfr
      from public.edi845_exceptions e
     where replace(e.ndc, '-', '') = any(v_ndcs)
       and e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and e.ndc is not null
  ),
  cust_hits as (
    select distinct e.contract_number, lower(btrim(e.manufacturer)) as mfr
      from public.edi845_exceptions e
     where e.hin = any(v_hins)
       and e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and e.hin is not null
    union
    select distinct e.contract_number, lower(btrim(e.manufacturer)) as mfr
      from public.edi845_exceptions e
     where e.dea_number = any(v_deas)
       and e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and e.dea_number is not null
  ),
  hits as (
    select u.contract_number, u.manufacturer, u.ignore_category
      from public.unloaded_contracts u
     where u.staging_status = 'IGNORED'
       and (
             (u.ignore_category = 'PRODUCT'
              and exists (select 1 from ndc_hits n
                           where n.contract_number = u.contract_number
                             and n.mfr = lower(btrim(u.manufacturer))))
          or (u.ignore_category = 'CUSTOMER'
              and exists (select 1 from cust_hits c
                           where c.contract_number = u.contract_number
                             and c.mfr = lower(btrim(u.manufacturer))))
           )
  ),
  upd as (
    update public.unloaded_contracts c
       set staging_status = 'NOT_STAGED',
           staging_reason = null,
           ignore_reason = null,
           ignore_category = null,
           ignored_line_count = null,
           staged_by = 'system',
           staged_at = now()
      from hits h
     where c.contract_number = h.contract_number
       and lower(btrim(c.manufacturer)) = lower(btrim(h.manufacturer))
    returning c.contract_number as cn, c.manufacturer as mfr, h.ignore_category as cat
  ),
  aud as (
    insert into public.unloaded_contract_audit
      (contract_number, manufacturer, from_status, to_status, action, actor, reason)
    select cn, mfr, 'IGNORED', 'NOT_STAGED', 'AUTO_REOPENED', 'system',
           case when cat = 'PRODUCT'
             then 'Product now carried in SAP - reopened automatically'
             else 'Customer now in SAP - reopened automatically' end
      from upd
    returning 1
  )
  select u.cn, u.mfr from upd u;
end $$;

revoke all on function public.reopen_ignored_contracts_for_keys(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.reopen_ignored_contracts_for_keys(text[], text[], text[]) to service_role;
