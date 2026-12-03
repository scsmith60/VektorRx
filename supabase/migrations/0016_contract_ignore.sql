-- 0016: Ignore / reactivate workflow for "Contracts Not Loaded".
-- Adds IGNORED staging status, ignore_reason, and ignored_line_count on public.unloaded_contracts.
--   * Analysts/managers can mark a contract IGNORED with a required reason (e.g. "We don't deal with this GPO").
--   * The VPN agent's refreshUnloadedContracts upsert omits staging_status/ignore_reason/ignored_line_count,
--     so ignored contracts stay suppressed automatically across syncs.
--   * If new EDI 845 lines arrive later (line_count > ignored_line_count), the UI flags "New lines since ignored"
--     so the team can re-check or reactivate with one click.
--   * If the contract is later loaded in SAP, the agent's stale delete removes it from unloaded_contracts.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

alter table public.unloaded_contracts add column if not exists ignore_reason text;
alter table public.unloaded_contracts add column if not exists ignored_line_count integer;

-- Replace the staging_status check constraint to allow IGNORED.
do $$
declare
  con text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.unloaded_contracts'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%staging_status%';
  if con is not null then
    execute format('alter table public.unloaded_contracts drop constraint %I', con);
  end if;
end $$;

alter table public.unloaded_contracts
  add constraint unloaded_contracts_staging_status_check
  check (staging_status in ('NOT_STAGED','STAGED','ON_HOLD','INFO_REQUESTED','IGNORED'));

-- Update trigger so authenticated users can also set ignore_reason (required when IGNORED)
-- while staged_by / staged_at / ignored_line_count remain stamped server-side.
create or replace function public.unloaded_contracts_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  stage_cols text[] := array['staging_status','staged_by','staged_at','ignore_reason','ignored_line_count'];
begin
  if auth.uid() is not null then
    if (to_jsonb(new) - stage_cols) is distinct from (to_jsonb(old) - stage_cols) then
      raise exception 'Only staging fields may be modified on unloaded contracts' using errcode = '42501';
    end if;

    if new.staging_status = 'IGNORED' then
      if coalesce(btrim(new.ignore_reason), '') = '' then
        raise exception 'An ignore reason is required' using errcode = '23514';
      end if;
      new.ignore_reason := btrim(new.ignore_reason);
      if old.staging_status is distinct from 'IGNORED' then
        new.ignored_line_count := old.line_count;
      else
        new.ignored_line_count := coalesce(old.ignored_line_count, old.line_count);
      end if;
    else
      new.ignore_reason := null;
      new.ignored_line_count := null;
    end if;

    if new.staging_status is distinct from old.staging_status
       or new.ignore_reason is distinct from old.ignore_reason then
      new.staged_by := coalesce(auth.jwt() ->> 'email', 'unknown');
      new.staged_at := now();
    else
      new.staged_by := old.staged_by;
      new.staged_at := old.staged_at;
    end if;
  end if;
  return new;
end $$;
