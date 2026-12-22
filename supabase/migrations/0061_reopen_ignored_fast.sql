-- 0061: Rescan "ignored-contract reopen" timed out (statement timeout).
-- reopen_ignored_contracts_for_keys probed every IGNORED contract's full exception history
-- (resolved rows included) through the plain contract_number index. A partial index over only
-- open lines quieted by a contract ignore keeps both the reopen and the unquiet to a small set.
-- Idempotent. Safe to re-run. Run in the Supabase SQL Editor.

create index if not exists edi845_exceptions_open_contract_ignored_idx
  on public.edi845_exceptions (contract_number)
  include (manufacturer, ndc, hin, dea_number)
  where resolved_at is null
    and is_quieted
    and quiet_reason like 'Contract ignored:%';

create or replace function public.reopen_ignored_contracts_for_keys(p_ndcs text[], p_hins text[], p_deas text[])
returns table (contract_number text, manufacturer text)
language plpgsql security definer set search_path = public as $$
declare
  v_ndcs text[] := array(select replace(x, '-', '') from unnest(coalesce(p_ndcs, '{}'::text[])) as x);
  v_hins text[] := coalesce(p_hins, '{}'::text[]);
  v_deas text[] := coalesce(p_deas, '{}'::text[]);
begin
  return query
  with ignored as (
    select u.contract_number, u.manufacturer, u.ignore_category
      from public.unloaded_contracts u
     where u.staging_status = 'IGNORED'
       and u.ignore_category in ('PRODUCT', 'CUSTOMER')
  ),
  hits as (
    select distinct i.contract_number, i.manufacturer, i.ignore_category
      from ignored i
      join public.edi845_exceptions e
        on e.contract_number = i.contract_number
       and e.resolved_at is null
       and e.is_quieted
       and e.quiet_reason like 'Contract ignored:%'
       and lower(btrim(e.manufacturer)) = lower(btrim(i.manufacturer))
     where (i.ignore_category = 'PRODUCT' and replace(coalesce(e.ndc, ''), '-', '') = any(v_ndcs))
        or (i.ignore_category = 'CUSTOMER' and (e.hin = any(v_hins) or e.dea_number = any(v_deas)))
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
