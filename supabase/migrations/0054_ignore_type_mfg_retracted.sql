-- 0054: Add 'MFG_RETRACTED' ignore type on unloaded_contracts.
-- Used when a manufacturer says "disregard / do not load this send", so the contract is
-- parked now but automatically reopens back to NOT_STAGED if a new 845 or MIRA send arrives.

alter table public.unloaded_contracts drop constraint if exists unloaded_contracts_ignore_category_check;
alter table public.unloaded_contracts add constraint unloaded_contracts_ignore_category_check
  check (ignore_category is null or ignore_category in ('GPO', 'PRODUCT', 'CUSTOMER', 'MFG_RETRACTED', 'OTHER'));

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
      if new.ignore_category is not null and new.ignore_category not in ('GPO', 'PRODUCT', 'CUSTOMER', 'MFG_RETRACTED', 'OTHER') then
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
