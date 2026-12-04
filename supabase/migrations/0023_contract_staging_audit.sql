-- 0023: Full audit trail + required reasons for Contracts Not Loaded staging actions.
--   * Adds staging_reason (current reason for ON_HOLD / INFO_REQUESTED / IGNORED).
--   * Creates unloaded_contract_audit: one immutable row per staging change (who, when, from -> to, reason).
--     Written server-side by the guard trigger from the caller's JWT — clients cannot spoof actor or skip it.
--   * Stage (STAGED) still needs no reason, but IS audited. Hold, request-info, ignore and reactivate
--     require a reason; for reactivate the reason is captured into the audit row then cleared from the contract row.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0022).

alter table public.unloaded_contracts add column if not exists staging_reason text;

create table if not exists public.unloaded_contract_audit (
  id             bigint generated always as identity primary key,
  contract_number text not null,
  from_status    text,
  to_status      text not null,
  action         text not null,
  actor          text not null,
  actor_id       uuid,
  reason         text,
  at             timestamptz not null default now()
);
create index if not exists unloaded_contract_audit_contract_idx
  on public.unloaded_contract_audit (contract_number, at desc);
create index if not exists unloaded_contract_audit_at_idx
  on public.unloaded_contract_audit (at desc);

alter table public.unloaded_contract_audit enable row level security;

drop policy if exists unloaded_contract_audit_read on public.unloaded_contract_audit;
create policy unloaded_contract_audit_read on public.unloaded_contract_audit
  for select to authenticated using (public.has_role('analyst'));

grant select on public.unloaded_contract_audit to authenticated;
grant update (staging_status, staged_by, staged_at, ignore_reason, staging_reason, ignored_line_count)
  on public.unloaded_contracts to authenticated;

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
      -- Reactivate: reason is captured into the audit row below, then cleared from the contract row.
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
        (contract_number, from_status, to_status, action, actor, actor_id, reason)
      values
        (new.contract_number, old.staging_status, new.staging_status, v_action,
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
