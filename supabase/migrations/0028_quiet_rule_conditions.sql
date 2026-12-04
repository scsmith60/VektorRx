-- 0028: general quiet-rule conditions (field + operator + value).
--
-- Rules used to match on only 4 fixed columns (reason_code, category, manufacturer, ndc) with
-- exact equality. This adds a JSONB `conditions` array so a rule can test ANY field visible in
-- the workbench (contract #, GPO, customer, DEA/HIN, severity, ...) with operators like
-- "contains" and "not equals" -- e.g. Contract # contains "Cardinal" AND Manufacturer != "JNJ".
--
-- All conditions on a rule are ANDed (same semantics as the old fixed fields). The old columns
-- are kept and still enforced AND-style, so rules created before this migration (or by the
-- one-click "also auto-quiet future" path) keep working. Existing rows are backfilled so the
-- trigger only needs the condition evaluator.

alter table public.quiet_rules
  add column if not exists conditions jsonb;

-- Backfill: express existing fixed-field rules as conditions too (keeps both shapes consistent).
-- Re-runnable: start from an empty array, then append the fixed-field equivalents, then dedupe.
update public.quiet_rules r
set conditions = '[]'::jsonb
  || case when r.reason_code is not null
       then jsonb_build_array(jsonb_build_object('field', 'reason_code', 'op', 'eq', 'value', r.reason_code))
       else '[]'::jsonb end
  || case when r.category is not null
       then jsonb_build_array(jsonb_build_object('field', 'category', 'op', 'eq', 'value', r.category))
       else '[]'::jsonb end
  || case when r.manufacturer is not null
       then jsonb_build_array(jsonb_build_object('field', 'manufacturer', 'op', 'eq', 'value', r.manufacturer))
       else '[]'::jsonb end
  || case when r.ndc is not null
       then jsonb_build_array(jsonb_build_object('field', 'ndc', 'op', 'eq', 'value', r.ndc))
       else '[]'::jsonb end
where r.reason_code is not null or r.category is not null or r.manufacturer is not null or r.ndc is not null;

-- Dedupe identical condition objects within each rule (keeps re-runs tidy).
update public.quiet_rules r
set conditions = (
  select coalesce(jsonb_agg(distinct elem), '[]'::jsonb)
  from jsonb_array_elements(r.conditions) as elem
)
where r.conditions is not null and jsonb_typeof(r.conditions) = 'array';

-- A rule needs at least one criterion in either shape.
alter table public.quiet_rules drop constraint if exists quiet_rules_has_criteria;
alter table public.quiet_rules
  add constraint quiet_rules_has_criteria check (
    (conditions is not null and jsonb_typeof(conditions) = 'array' and jsonb_array_length(conditions) > 0)
    or reason_code is not null or category is not null or manufacturer is not null or ndc is not null
  );

-- Condition evaluator. Text matching is case-insensitive; NDC comparisons ignore dashes on
-- both sides (matches the pre-0028 behavior). Unknown fields or operators fail closed.
create or replace function public.rule_conditions_match(p_conditions jsonb, p_line public.edi845_exceptions)
returns boolean language plpgsql immutable set search_path = public as $$
declare
  elem   jsonb;
  f      text;
  o      text;
  v      text;
  actual text;
  ok     boolean;
begin
  for elem in select * from jsonb_array_elements(coalesce(p_conditions, '[]'::jsonb)) loop
    f := elem ->> 'field';
    o := elem ->> 'op';
    -- Unknown fields fail closed.
    if f not in ('contract_number', 'manufacturer', 'gpo', 'ndc', 'item_description',
                'customer_name', 'customer_account', 'dea_number', 'hin',
                'reason_code', 'category', 'severity', 'uom', 'batch_id') then
      return false;
    end if;
    v := coalesce(elem ->> 'value', '');
    actual := case f
      when 'contract_number'  then p_line.contract_number
      when 'manufacturer'     then p_line.manufacturer
      when 'gpo'              then p_line.gpo
      when 'ndc'              then p_line.ndc
      when 'item_description' then p_line.item_description
      when 'customer_name'    then p_line.customer_name
      when 'customer_account' then p_line.customer_account
      when 'dea_number'       then p_line.dea_number
      when 'hin'              then p_line.hin
      when 'reason_code'      then p_line.reason_code
      when 'category'         then p_line.category
      when 'severity'         then p_line.severity
      when 'uom'              then p_line.uom
      when 'batch_id'         then p_line.batch_id
      else ''
    end;
    actual := coalesce(actual, '');
    if f = 'ndc' then
      actual := replace(actual, '-', '');
      v := replace(v, '-', '');
    end if;
    ok := case o
      when 'eq'           then lower(actual) = lower(v)
      when 'ne'           then lower(actual) <> lower(v)
      when 'contains'     then position(lower(v) in lower(actual)) > 0
      when 'not_contains' then position(lower(v) in lower(actual)) = 0
      when 'starts_with'  then starts_with(lower(actual), lower(v))
      when 'ends_with'    then lower(right(actual, length(v))) = lower(v)
      when 'is_empty'     then btrim(actual) = ''
      when 'not_empty'    then btrim(actual) <> ''
      else false
    end;
    if not ok then return false; end if;
  end loop;
  return true;
end $$;

-- Same guard as 0003, with the rule match replaced by the general evaluator (legacy fixed
-- fields stay ANDed so old and new rules both apply).
create or replace function public.exceptions_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  is_client   boolean := auth.uid() is not null;     -- false for service_role / direct SQL
  quiet_cols  text[] := array['is_quieted','quiet_reason','quieted_by','quieted_at','quiet_expires_at','quiet_rule_id'];
  matched     public.quiet_rules%rowtype;
  rule_name   text;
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

-- Back-apply a freshly created rule to existing active lines (new lines are handled by the
-- insert trigger). Returns how many lines were quieted.
create or replace function public.apply_quiet_rule(p_rule_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  r public.quiet_rules%rowtype;
  n integer := 0;
begin
  if not public.has_role('manager') then
    raise exception 'Only managers and admins can apply quiet rules' using errcode = '42501';
  end if;
  select * into r from public.quiet_rules where id = p_rule_id;
  if not found then return 0; end if;
  if not r.enabled then return 0; end if;

  update public.edi845_exceptions e
  set is_quieted       = true,
      quiet_reason     = r.reason,
      quiet_rule_id    = r.id,
      quiet_expires_at = case when r.expires_in_days is null then null else now() + make_interval(days => r.expires_in_days) end
  where not e.is_quieted
    and (r.reason_code  is null or r.reason_code  = e.reason_code)
    and (r.category     is null or r.category     = e.category)
    and (r.manufacturer is null or lower(r.manufacturer) = lower(e.manufacturer))
    and (r.ndc          is null or replace(r.ndc,'-','') = replace(coalesce(e.ndc,''),'-',''))
    and public.rule_conditions_match(r.conditions, e);

  get diagnostics n = row_count;
  return n;
end $$;

grant execute on function public.apply_quiet_rule(uuid) to authenticated;
