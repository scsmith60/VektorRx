-- 0052: Ignore has a TYPE, and the type decides what can bring an ignored contract back.
--   GPO / OTHER      -> stays ignored until SAP loads the contract, or someone clicks Reactivate.
--   PRODUCT          -> stays ignored until SAP carries one of its products (NDC), or SAP loads it, or Reactivate.
--   CUSTOMER         -> stays ignored until SAP has one of its customers (HIN / DEA), or SAP loads it, or Reactivate.
-- Reopened contracts go back to NOT_STAGED (audited as AUTO_REOPENED) and their ignore-quieted lines are released
-- by the VPN agent via unquiet_ignored_contract_exceptions_system().
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0051).

-- 1. The type column ----------------------------------------------------------------
alter table public.unloaded_contracts add column if not exists ignore_category text;

alter table public.unloaded_contracts drop constraint if exists unloaded_contracts_ignore_category_check;
alter table public.unloaded_contracts add constraint unloaded_contracts_ignore_category_check
  check (ignore_category is null or ignore_category in ('GPO', 'PRODUCT', 'CUSTOMER', 'OTHER'));

grant update (staging_status, staged_by, staged_at, ignore_reason, staging_reason, ignored_line_count, ignore_category)
  on public.unloaded_contracts to authenticated;

-- Existing ignores: map the standard quick reasons to their type. Anything else stays null, which behaves as GPO
-- (the strict rule). Review the list on Contracts Not Loaded > Ignored and re-ignore with the right type if needed.
update public.unloaded_contracts
   set ignore_category = case
     when ignore_reason ilike '%products not carried%' or ignore_reason ilike '%product not carried%' then 'PRODUCT'
     when ignore_reason ilike '%not our customer%' then 'CUSTOMER'
     else null
   end
 where staging_status = 'IGNORED'
   and ignore_category is null
   and (ignore_reason ilike '%products not carried%' or ignore_reason ilike '%product not carried%' or ignore_reason ilike '%not our customer%');

-- 2. Guard: the type is a staging field; it is required when a contract is ignored and cleared otherwise --
create or replace function public.unloaded_contracts_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  stage_cols text[] := array['staging_status','staged_by','staged_at','ignore_reason','staging_reason','ignored_line_count','ignore_category'];
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  v_reason text;
  v_action text;
begin
  if auth.uid() is not null then
    if (to_jsonb(new) - stage_cols) is distinct from (to_jsonb(old) - stage_cols) then
      raise exception 'Only staging fields may be modified on unloaded contracts' using errcode = '42501';
    end if;

    v_reason := nullif(btrim(coalesce(new.staging_reason, new.ignore_reason)), '');

    if new.staging_status = 'IGNORED' then
      if v_reason is null then
        raise exception 'An ignore reason is required' using errcode = '23514';
      end if;
      if new.ignore_category is not null and new.ignore_category not in ('GPO', 'PRODUCT', 'CUSTOMER', 'OTHER') then
        raise exception 'Unknown ignore type' using errcode = '23514';
      end if;
      new.ignore_reason := v_reason;
      new.staging_reason := v_reason;
      if old.staging_status is distinct from 'IGNORED' then
        if new.ignore_category is null then
          raise exception 'An ignore type is required' using errcode = '23514';
        end if;
        new.ignored_line_count := old.line_count;
      else
        new.ignore_category := coalesce(new.ignore_category, old.ignore_category);
        new.ignored_line_count := coalesce(old.ignored_line_count, old.line_count);
      end if;
    elsif new.staging_status in ('ON_HOLD', 'INFO_REQUESTED') then
      if v_reason is null then
        raise exception 'A reason is required for this staging action' using errcode = '23514';
      end if;
      new.staging_reason := v_reason;
      new.ignore_reason := null;
      new.ignore_category := null;
      new.ignored_line_count := null;
    elsif new.staging_status = 'NOT_STAGED' and old.staging_status in ('ON_HOLD', 'INFO_REQUESTED', 'IGNORED') then
      if v_reason is null then
        raise exception 'A reason is required to reactivate a contract' using errcode = '23514';
      end if;
      new.staging_reason := null;
      new.ignore_reason := null;
      new.ignore_category := null;
      new.ignored_line_count := null;
    else
      new.staging_reason := null;
      new.ignore_reason := null;
      new.ignore_category := null;
      new.ignored_line_count := null;
    end if;

    if new.staging_status is distinct from old.staging_status
       or new.staging_reason is distinct from old.staging_reason
       or new.ignore_reason is distinct from old.ignore_reason then
      new.staged_by := actor_email;
      new.staged_at := now();
      v_action := case
        when new.staging_status = 'STAGED' then 'STAGE_FOR_LOAD'
        when new.staging_status = 'NOT_STAGED' and old.staging_status = 'STAGED' then 'UNSTAGE'
        when new.staging_status = 'ON_HOLD' then 'HOLD'
        when new.staging_status = 'INFO_REQUESTED' then 'REQUEST_INFO'
        when new.staging_status = 'IGNORED' then 'IGNORE'
        when new.staging_status = 'NOT_STAGED' and old.staging_status in ('ON_HOLD', 'INFO_REQUESTED', 'IGNORED') then 'REACTIVATE'
        else new.staging_status
      end;
      insert into public.unloaded_contract_audit
        (contract_number, manufacturer, from_status, to_status, action, actor, actor_id, reason)
      values
        (new.contract_number, new.manufacturer, old.staging_status, new.staging_status, v_action,
         actor_email, auth.uid(),
         case when new.staging_status in ('STAGED', 'NOT_STAGED') then null else v_reason end);
    else
      new.staged_by := old.staged_by;
      new.staged_at := old.staged_at;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists unloaded_contracts_guard on public.unloaded_contracts;
create trigger unloaded_contracts_guard before update on public.unloaded_contracts
  for each row execute function public.unloaded_contracts_guard();

-- 3. Agent: reopen ignored PRODUCT / CUSTOMER contracts when SAP now has a matching NDC / customer --------------
-- Returns the contracts it reopened so the agent can release their lines. Service role only (no JWT).
create or replace function public.reopen_ignored_contracts_for_keys(p_ndcs text[], p_hins text[], p_deas text[])
returns table (contract_number text, manufacturer text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with ndc_keys as (
    select replace(x, '-', '') as k from unnest(coalesce(p_ndcs, '{}'::text[])) as x
  ),
  hits as (
    select distinct u.contract_number, u.manufacturer, u.ignore_category
      from public.unloaded_contracts u
     where u.staging_status = 'IGNORED'
       and u.ignore_category in ('PRODUCT', 'CUSTOMER')
       and exists (
         select 1
           from public.edi845_exceptions e
          where e.contract_number = u.contract_number
            and lower(btrim(e.manufacturer)) = lower(btrim(u.manufacturer))
            and e.resolved_at is null
            and e.is_quieted
            and e.quiet_reason like 'Contract ignored:%'
            and (
              (u.ignore_category = 'PRODUCT'
                and replace(coalesce(e.ndc, ''), '-', '') in (select k from ndc_keys))
              or (u.ignore_category = 'CUSTOMER'
                and (e.hin = any(coalesce(p_hins, '{}'::text[])) or e.dea_number = any(coalesce(p_deas, '{}'::text[]))))
            )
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

-- 4. Agent: release the lines an ignore quieted, for a contract that is no longer ignored (reopened or loaded) ----
-- Only "Contract ignored:" quiets are released; manual quiets and quiet rules are never touched.
create or replace function public.unquiet_ignored_contract_exceptions_system(p_contract text, p_manufacturer text)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  batch integer;
begin
  loop
    with picked as (
      select ctid
        from public.edi845_exceptions
       where contract_number = p_contract
         and resolved_at is null
         and is_quieted
         and quiet_reason like 'Contract ignored:%'
         and (p_manufacturer is null or lower(btrim(manufacturer)) = lower(btrim(p_manufacturer)))
       limit 1000
    )
    update public.edi845_exceptions e
       set is_quieted = false
      from picked
     where e.ctid = picked.ctid;
    get diagnostics batch = row_count;
    n := n + batch;
    exit when batch < 1000;
  end loop;
  return n;
end $$;

revoke all on function public.unquiet_ignored_contract_exceptions_system(text, text) from public, anon, authenticated;
grant execute on function public.unquiet_ignored_contract_exceptions_system(text, text) to service_role;
