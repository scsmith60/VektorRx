-- 0073: TradeOrg-verified roster date conflicts.
-- A ROSTER_DATE_CONFLICT line is quieted ("TO effective date verified") while BOTH of these hold:
--   * the incoming expiration is SHORTER than the customer's current SAP expiration (expiration_date < sap_expiration)
--   * the incoming expiration is still in the future                               (expiration_date > today)
-- TradeOrg dates are NOT part of the test (a TradeOrg can be active while the customer is not).
-- It stays quiet until the incoming expiration date, then resolves (see vektorrx.mts).
-- It re-evaluates when SAP's current expiration or the incoming dates change.
-- A new EDI / MIRA transmission with different dates still creates a new row.
-- Run this file FIRST (adds the column the agent writes). Then run 0073b after the agent has refreshed rows.
-- Safe to re-run.

-- 1) One definition of "TO verified", shared by insert and update.
create or replace function public.tradeorg_quiet_eligible(e public.edi845_exceptions)
returns boolean
language sql
stable
as $$
  select e.reason_code = 'ROSTER_DATE_CONFLICT'
     and e.category = 'ROSTERING_845'
     and e.sap_expiration is not null
     and e.expiration_date is not null
     and e.expiration_date < e.sap_expiration
     and e.expiration_date > current_date;
$$;

-- 3) Guard: insert-time quiet, plus re-evaluation on update when the dates move.
create or replace function public.exceptions_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  is_client   boolean := auth.uid() is not null;     -- false for service_role / direct SQL
  quiet_cols  text[] := array['is_quieted','quiet_reason','quieted_by','quieted_at','quiet_expires_at','quiet_rule_id'];
  matched     public.quiet_rules%rowtype;
  rule_name   text;
  ignored     public.unloaded_contracts%rowtype;
  to_reason   constant text := 'TO effective date verified';
begin
  if tg_op = 'INSERT' then
    -- Re-sent line (upsert will become an UPDATE): do nothing here, keep existing quiet state and audit trail.
    if exists (select 1 from public.edi845_exceptions x where x.id = new.id) then
      return new;
    end if;

    -- Auto-quiet new lines that match an enabled quiet rule (recurring non-actionable noise).
    if not new.is_quieted then
      select * into matched from public.quiet_rules r
      where r.enabled
        and (r.reason_code  is null or r.reason_code  = new.reason_code)
        and (r.category     is null or r.category     = new.category)
        and (r.manufacturer is null or lower(r.manufacturer) = lower(new.manufacturer))
        and (r.ndc          is null or replace(r.ndc,'-','') = replace(coalesce(new.ndc,''),'-',''))
        and public.rule_conditions_match(r.conditions, new)
      order by r.created_at
      limit 1;
      if found then
        new.is_quieted       := true;
        new.quiet_reason     := matched.reason;
        new.quiet_rule_id    := matched.id;
        new.quieted_by       := 'Rule: ' || matched.name;
        new.quieted_at       := now();
        new.quiet_expires_at := case when matched.expires_in_days is null then null else now() + make_interval(days => matched.expires_in_days) end;
        insert into public.exception_audit (exception_id, action, reason, actor)
        values (new.id, 'RULE_QUIET', new.quiet_reason, new.quieted_by);
      end if;
    end if;

    if not new.is_quieted and public.tradeorg_quiet_eligible(new) then
      new.is_quieted       := true;
      new.quiet_reason     := to_reason;
      new.quieted_by       := 'system';
      new.quieted_at       := now();
      new.quiet_expires_at := (new.expiration_date::timestamp at time zone 'UTC');
      insert into public.exception_audit (exception_id, action, reason, actor)
      values (new.id, 'QUIET', new.quiet_reason, new.quieted_by);
    end if;

    -- Contract is ignored on Contracts Not Loaded: stay quiet until SAP loads it or someone reactivates it.
    if not new.is_quieted and new.contract_number is not null then
      select * into ignored from public.unloaded_contracts u
      where u.staging_status = 'IGNORED'
        and u.contract_number = new.contract_number
        and lower(btrim(u.manufacturer)) = lower(btrim(coalesce(new.manufacturer, '')))
      limit 1;
      if found then
        new.is_quieted   := true;
        new.quiet_reason := 'Contract ignored: ' || coalesce(nullif(btrim(ignored.ignore_reason), ''), 'ignored');
        new.quieted_by   := coalesce(ignored.staged_by, 'system');
        new.quieted_at   := now();
        insert into public.exception_audit (exception_id, action, reason, actor)
        values (new.id, 'QUIET', new.quiet_reason, new.quieted_by);
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  if is_client then
    if (to_jsonb(new) - quiet_cols) is distinct from (to_jsonb(old) - quiet_cols) then
      raise exception 'Only quiet fields may be modified on EDI 845 exception lines' using errcode = '42501';
    end if;
  end if;

  -- TO-verified quiets follow the dates: re-evaluate when SAP's line end, the TradeOrg end, or the incoming dates change.
  -- Only rows this rule owns (auto TO quiet) or open rows are touched; manual quiets are never changed here.
  if new.resolved_at is null
     and (old.quiet_reason = to_reason or not old.is_quieted)
     and (new.sap_expiration, new.sap_trade_org_expiration, new.expiration_date, new.trade_org)
         is distinct from (old.sap_expiration, old.sap_trade_org_expiration, old.expiration_date, old.trade_org)
  then
    if public.tradeorg_quiet_eligible(new) then
      new.is_quieted       := true;
      new.quiet_reason     := to_reason;
      new.quiet_rule_id    := null;
      new.quiet_expires_at := (new.expiration_date::timestamp at time zone 'UTC');
    elsif old.is_quieted and old.quiet_reason = to_reason then
      new.is_quieted := false;   -- falls into the unquiet branch below and writes the audit row
    end if;
  end if;

  if new.is_quieted then
    if coalesce(btrim(new.quiet_reason), '') = '' then
      raise exception 'A quiet reason is required' using errcode = '23514';
    end if;
    if not old.is_quieted or new.quiet_reason is distinct from old.quiet_reason or new.quiet_rule_id is distinct from old.quiet_rule_id then
      if new.quiet_rule_id is not null then
        select name into rule_name from public.quiet_rules where id = new.quiet_rule_id;
        new.quieted_by := 'Rule: ' || coalesce(rule_name, 'unknown');
      elsif is_client then
        new.quieted_by := actor_email;
      end if;
      if is_client or new.quieted_at is null then new.quieted_at := now(); end if;
      insert into public.exception_audit (exception_id, action, reason, actor, actor_id)
      values (new.id, case when new.quiet_rule_id is not null then 'RULE_QUIET' else 'QUIET' end, new.quiet_reason, new.quieted_by, auth.uid());
    else
      -- Unchanged quiet: keep the original audit stamp.
      new.quieted_by := old.quieted_by;
      new.quieted_at := old.quieted_at;
    end if;
  elsif old.is_quieted then
    new.quiet_reason := null; new.quieted_by := null; new.quieted_at := null;
    new.quiet_expires_at := null; new.quiet_rule_id := null;
    insert into public.exception_audit (exception_id, action, reason, actor, actor_id)
    values (new.id, 'UNQUIET', old.quiet_reason, case when is_client then actor_email else 'system' end, auth.uid());
  end if;
  return new;
end $$;

-- 4) Undo 0072's wrong-basis quiets (it tested the customer's SAP end, not the TradeOrg / current line end).
--    They return to the active queue; 0073b re-quiets only the ones that pass the rule above.
update public.edi845_exceptions
set is_quieted = false,
    quiet_reason = null,
    quieted_by = null,
    quieted_at = null,
    quiet_expires_at = null,
    quiet_rule_id = null
where quiet_reason = 'TO effective date verified'
  and resolved_at is null;
