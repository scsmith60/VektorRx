-- 0025: Cascade contract IGNORE -> quiet its open price & roster exception lines server-side.
--   * Runs atomically inside unloaded_contracts_guard() whenever a contract is marked IGNORED,
--     matching on trimmed contract_number + case-insensitive trimmed manufacturer (so minor
--     spacing/casing differences or client refresh races can never leave lines unquieted).
--   * Each quieted line still goes through exceptions_guard() and gets its own QUIET audit row
--     with the caller's email.
--   * Backfills any contracts ALREADY marked IGNORED so their open exception lines quiet now.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0024).

-- Partial index so contract-ignore cascade is an instant index seek even at 1M+ rows.
create index if not exists edi845_exceptions_open_contract_idx
  on public.edi845_exceptions (contract_number)
  where resolved_at is null and not is_quieted;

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

      -- Cascade: ignoring a contract atomically quiets its open price & roster exception lines.
      -- Keep e.contract_number bare (no btrim) so Postgres uses edi845_exceptions_contract_idx
      -- instead of scanning 600k+ rows.
      if new.staging_status = 'IGNORED' then
        perform set_config('statement_timeout', '60000', true);
        update public.edi845_exceptions e
           set is_quieted   = true,
               quiet_reason = 'Contract ignored: ' || v_reason
         where e.contract_number = new.contract_number
           and e.resolved_at is null
           and not e.is_quieted
           and lower(btrim(e.manufacturer)) = lower(btrim(new.manufacturer));
      end if;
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

-- Backfill: quiet open exception lines for contracts that are ALREADY marked IGNORED.
update public.edi845_exceptions e
   set is_quieted   = true,
       quiet_reason = 'Contract ignored: ' || coalesce(nullif(btrim(u.ignore_reason), ''), 'ignored'),
       quieted_by   = coalesce(nullif(btrim(u.staged_by), ''), 'system'),
       quieted_at   = coalesce(u.staged_at, now())
  from public.unloaded_contracts u
 where u.staging_status = 'IGNORED'
   and e.contract_number = u.contract_number
   and e.resolved_at is null
   and not e.is_quieted
   and lower(btrim(e.manufacturer)) = lower(btrim(u.manufacturer));
