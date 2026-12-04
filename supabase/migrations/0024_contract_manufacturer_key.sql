-- 0024: Contracts Not Loaded keyed by manufacturer + contract number.
-- The same contract number can exist under different manufacturers; the old key (contract_number alone)
-- merged them into one row (line counts combined, one staging decision for both).
--   * unloaded_contracts PK becomes (manufacturer, contract_number).
--   * unloaded_contract_audit gains manufacturer so history stays per manufacturer.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0023).

do $$
declare
  con text;
begin
  select c.conname into con
    from pg_constraint c
   where c.conrelid = 'public.unloaded_contracts'::regclass
     and c.contype = 'p';
  if con is not null then
    execute format('alter table public.unloaded_contracts drop constraint %I', con);
  end if;
end $$;

alter table public.unloaded_contracts
  add constraint unloaded_contracts_pkey primary key (manufacturer, contract_number);

alter table public.unloaded_contract_audit add column if not exists manufacturer text;
create index if not exists unloaded_contract_audit_mfr_idx
  on public.unloaded_contract_audit (manufacturer, contract_number, at desc);

-- Same guard as 0023, but the audit insert now records the manufacturer.
create or replace function public.unloaded_contracts_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  stage_cols text[] := array['staging_status','staged_by','staged_at','ignore_reason','staging_reason','ignored_line_count'];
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
      new.ignore_reason := v_reason;
      new.staging_reason := v_reason;
      if old.staging_status is distinct from 'IGNORED' then
        new.ignored_line_count := old.line_count;
      else
        new.ignored_line_count := coalesce(old.ignored_line_count, old.line_count);
      end if;
    elsif new.staging_status in ('ON_HOLD', 'INFO_REQUESTED') then
      if v_reason is null then
        raise exception 'A reason is required for this staging action' using errcode = '23514';
      end if;
      new.staging_reason := v_reason;
      new.ignore_reason := null;
      new.ignored_line_count := null;
    elsif new.staging_status = 'NOT_STAGED' and old.staging_status in ('ON_HOLD', 'INFO_REQUESTED', 'IGNORED') then
      if v_reason is null then
        raise exception 'A reason is required to reactivate a contract' using errcode = '23514';
      end if;
      new.staging_reason := null;
      new.ignore_reason := null;
      new.ignored_line_count := null;
    else
      new.staging_reason := null;
      new.ignore_reason := null;
      new.ignored_line_count := null;
    end if;

    if new.staging_status is distinct from old.staging_status
       or new.staging_reason is distinct from old.staging_reason
       or new.ignore_reason is distinct from old.ignore_reason then
      new.staged_by := actor_email;
      new.staged_at := now();
      v_action := case
        when new.staging_status = 'STAGED' then 'STAGE_FOR_LOAD'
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
         case when new.staging_status = 'STAGED' then null else v_reason end);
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
