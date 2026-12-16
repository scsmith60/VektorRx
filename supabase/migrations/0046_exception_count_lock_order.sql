-- 0046: Resolving exceptions deadlocked the refresh.
-- The per-row count trigger took an advisory lock per received-at hour in whatever
-- order the update happened to visit the rows. Two parallel resolve batches then
-- locked the same hours in opposite orders (40P01) and the sync aborted.
-- Statement triggers lock every touched hour in sorted order, then apply the net
-- delta once. Same-hour writes still queue; they no longer cycle.

create or replace function public.edi845_exception_count_write_hour(
  p_hour timestamptz,
  p_pricing integer,
  p_roster integer,
  p_quieted integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_hour is null then
    return;
  end if;
  if coalesce(p_pricing, 0) = 0 and coalesce(p_roster, 0) = 0 and coalesce(p_quieted, 0) = 0 then
    return;
  end if;
  -- Callers must invoke this in hour order. One lock key per hour, always low to high.
  perform pg_advisory_xact_lock(871441, hashtext(p_hour::text));
  insert into public.edi845_exception_count_hourly as c (hour, pricing, roster, quieted)
  values (p_hour, p_pricing, p_roster, p_quieted)
  on conflict (hour) do update
    set pricing = c.pricing + excluded.pricing,
        roster = c.roster + excluded.roster,
        quieted = c.quieted + excluded.quieted;
end;
$$;

revoke all on function public.edi845_exception_count_write_hour(timestamptz, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.edi845_exception_count_write_hour(timestamptz, integer, integer, integer) to service_role;

create or replace function public.edi845_exception_count_stmt_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in
    select
      date_trunc('hour', n.received_at) as hour,
      coalesce(sum(b.pricing), 0)::integer as pricing,
      coalesce(sum(b.roster), 0)::integer as roster,
      coalesce(sum(b.quieted), 0)::integer as quieted
    from new_rows n
    cross join lateral public.edi845_exception_count_bucket(
      n.resolved_at, n.category, n.is_quieted, n.severity, n.reason_code, n.fuzzy_match
    ) as b
    where n.received_at is not null
    group by 1
    order by 1
  loop
    perform public.edi845_exception_count_write_hour(r.hour, r.pricing, r.roster, r.quieted);
  end loop;
  return null;
end;
$$;

create or replace function public.edi845_exception_count_stmt_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in
    select
      date_trunc('hour', o.received_at) as hour,
      coalesce(sum(-b.pricing), 0)::integer as pricing,
      coalesce(sum(-b.roster), 0)::integer as roster,
      coalesce(sum(-b.quieted), 0)::integer as quieted
    from old_rows o
    cross join lateral public.edi845_exception_count_bucket(
      o.resolved_at, o.category, o.is_quieted, o.severity, o.reason_code, o.fuzzy_match
    ) as b
    where o.received_at is not null
    group by 1
    order by 1
  loop
    perform public.edi845_exception_count_write_hour(r.hour, r.pricing, r.roster, r.quieted);
  end loop;
  return null;
end;
$$;

create or replace function public.edi845_exception_count_stmt_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
begin
  for r in
    select hour,
           coalesce(sum(pricing), 0)::integer as pricing,
           coalesce(sum(roster), 0)::integer as roster,
           coalesce(sum(quieted), 0)::integer as quieted
    from (
      select
        date_trunc('hour', n.received_at) as hour,
        b.pricing,
        b.roster,
        b.quieted
      from new_rows n
      cross join lateral public.edi845_exception_count_bucket(
        n.resolved_at, n.category, n.is_quieted, n.severity, n.reason_code, n.fuzzy_match
      ) as b
      where n.received_at is not null
      union all
      select
        date_trunc('hour', o.received_at),
        -b.pricing,
        -b.roster,
        -b.quieted
      from old_rows o
      cross join lateral public.edi845_exception_count_bucket(
        o.resolved_at, o.category, o.is_quieted, o.severity, o.reason_code, o.fuzzy_match
      ) as b
      where o.received_at is not null
    ) d
    group by hour
    order by hour
  loop
    perform public.edi845_exception_count_write_hour(r.hour, r.pricing, r.roster, r.quieted);
  end loop;
  return null;
end;
$$;

revoke all on function public.edi845_exception_count_stmt_insert() from public, anon, authenticated;
revoke all on function public.edi845_exception_count_stmt_delete() from public, anon, authenticated;
revoke all on function public.edi845_exception_count_stmt_update() from public, anon, authenticated;

-- Drop the per-row trigger first so a statement cannot be counted twice.
drop trigger if exists edi845_exception_count_maintain on public.edi845_exceptions;
drop trigger if exists edi845_exception_count_stmt_insert on public.edi845_exceptions;
drop trigger if exists edi845_exception_count_stmt_delete on public.edi845_exceptions;
drop trigger if exists edi845_exception_count_stmt_update on public.edi845_exceptions;

create trigger edi845_exception_count_stmt_insert
  after insert on public.edi845_exceptions
  referencing new table as new_rows
  for each statement
  execute function public.edi845_exception_count_stmt_insert();

create trigger edi845_exception_count_stmt_delete
  after delete on public.edi845_exceptions
  referencing old table as old_rows
  for each statement
  execute function public.edi845_exception_count_stmt_delete();

create trigger edi845_exception_count_stmt_update
  after update on public.edi845_exceptions
  referencing old table as old_rows new table as new_rows
  for each statement
  execute function public.edi845_exception_count_stmt_update();
