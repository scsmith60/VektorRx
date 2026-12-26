-- 0072: Auto-quiet ROSTER_DATE_CONFLICT when SAP's TradeOrg window (>= 2099) covers the incoming dates.
-- Sets quiet_expires_at = incoming expiration_date so if the manufacturer does not extend by that date,
-- the timed quiet lapses and the line automatically returns to the active queue.

create or replace function public.exceptions_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  is_client   boolean := auth.uid() is not null;     -- false for service_role / direct SQL
  quiet_cols  text[] := array['is_quieted','quiet_reason','quieted_by','quieted_at','quiet_expires_at','quiet_rule_id'];
  matched     public.quiet_rules%rowtype;
  rule_name   text;
  ignored     public.unloaded_contracts%rowtype;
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

    -- TradeOrg window (>= 2099) covers the incoming roster dates: quiet until incoming expiration_date.
    -- If no extension arrives by expiration_date, the timed quiet lapses and the line returns to the active queue.
    if not new.is_quieted
       and new.reason_code = 'ROSTER_DATE_CONFLICT'
       and new.category = 'ROSTERING_845'
       and new.trade_org is not null
       and new.effective_date is not null
       and new.expiration_date is not null
       and new.sap_effective is not null
       and new.sap_expiration is not null
       and new.sap_expiration >= date '2099-01-01'
       and new.sap_effective <= new.effective_date
       and new.expiration_date <= new.sap_expiration
       and new.expiration_date > current_date
    then
      new.is_quieted       := true;
      new.quiet_reason     := 'TO effective date verified';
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

-- Backfill: quiet currently open ROSTER_DATE_CONFLICT rows covered by a >= 2099 TradeOrg window.
update public.edi845_exceptions e
set is_quieted = true,
    quiet_reason = 'TO effective date verified',
    quieted_by = 'system',
    quieted_at = now(),
    quiet_expires_at = (e.expiration_date::timestamp at time zone 'UTC')
where e.resolved_at is null
  and not e.is_quieted
  and e.reason_code = 'ROSTER_DATE_CONFLICT'
  and e.category = 'ROSTERING_845'
  and e.trade_org is not null
  and e.effective_date is not null
  and e.expiration_date is not null
  and e.sap_effective is not null
  and e.sap_expiration is not null
  and e.sap_expiration >= date '2099-01-01'
  and e.sap_effective <= e.effective_date
  and e.expiration_date <= e.sap_expiration
  and e.expiration_date > current_date;
