-- 0041: Dashboard KPI counts were timing out (authenticated statement_timeout = 8s).
-- edi845_exceptions is ~5M rows; the old RPC sequential-scanned every open row on each
-- 60s poll, PostgREST returned 500, and the next poll retried. This rollup keeps exact
-- pricing / roster / quieted counts by received hour so the RPC reads a few thousand rows.
-- Open rows stay counted after the 845 to-date, matching the workbench.
-- p_today is kept so existing callers do not break.
-- Idempotent. Safe to re-run. Run in the Supabase SQL Editor.

create index if not exists edi845_exceptions_count_cover_idx
  on public.edi845_exceptions (received_at)
  include (resolved_at, category, is_quieted, severity, reason_code, fuzzy_match);

create table if not exists public.edi845_exception_count_hourly (
  hour     timestamptz primary key,
  pricing  bigint not null default 0,
  roster   bigint not null default 0,
  quieted  bigint not null default 0
);

alter table public.edi845_exception_count_hourly enable row level security;

drop policy if exists exception_count_hourly_read on public.edi845_exception_count_hourly;
create policy exception_count_hourly_read
  on public.edi845_exception_count_hourly
  for select to authenticated
  using (public.has_role('viewer'));

revoke all on public.edi845_exception_count_hourly from public, anon;
grant select on public.edi845_exception_count_hourly to authenticated;
grant all on public.edi845_exception_count_hourly to service_role;

create or replace function public.edi845_exception_count_bucket(
  p_resolved_at timestamptz,
  p_category text,
  p_quieted boolean,
  p_severity text,
  p_reason text,
  p_fuzzy boolean,
  out pricing integer,
  out roster integer,
  out quieted integer
)
language sql
immutable
as $$
  select
    case
      when p_resolved_at is null and p_category = 'PRICING_845' and not coalesce(p_quieted, false) then 1
      else 0
    end,
    case
      when p_resolved_at is null
       and p_category = 'ROSTERING_845'
       and not coalesce(p_quieted, false)
       and not (
         p_severity = 'LOW'
         and p_reason in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
         and coalesce(p_fuzzy, false) = false
       ) then 1
      else 0
    end,
    case
      when p_resolved_at is null and (
        coalesce(p_quieted, false)
        or (
          p_category = 'ROSTERING_845'
          and not coalesce(p_quieted, false)
          and p_severity = 'LOW'
          and p_reason in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
          and coalesce(p_fuzzy, false) = false
        )
      ) then 1
      else 0
    end;
$$;

create or replace function public.edi845_exception_count_apply(
  p_received_at timestamptz,
  p_pricing integer,
  p_roster integer,
  p_quieted integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour timestamptz;
begin
  if p_received_at is null then
    return;
  end if;
  if coalesce(p_pricing, 0) = 0 and coalesce(p_roster, 0) = 0 and coalesce(p_quieted, 0) = 0 then
    return;
  end if;
  v_hour := date_trunc('hour', p_received_at);
  perform pg_advisory_xact_lock(871441, hashtext(v_hour::text));
  insert into public.edi845_exception_count_hourly as c (hour, pricing, roster, quieted)
  values (v_hour, p_pricing, p_roster, p_quieted)
  on conflict (hour) do update
    set pricing = c.pricing + excluded.pricing,
        roster = c.roster + excluded.roster,
        quieted = c.quieted + excluded.quieted;
end;
$$;

create or replace function public.edi845_exception_count_maintain()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_b record;
  new_b record;
begin
  if tg_op = 'DELETE' then
    select * into old_b from public.edi845_exception_count_bucket(
      old.resolved_at, old.category, old.is_quieted, old.severity, old.reason_code, old.fuzzy_match
    );
    perform public.edi845_exception_count_apply(old.received_at, -old_b.pricing, -old_b.roster, -old_b.quieted);
    return old;
  end if;

  if tg_op = 'UPDATE' then
    select * into old_b from public.edi845_exception_count_bucket(
      old.resolved_at, old.category, old.is_quieted, old.severity, old.reason_code, old.fuzzy_match
    );
    perform public.edi845_exception_count_apply(old.received_at, -old_b.pricing, -old_b.roster, -old_b.quieted);
  end if;

  select * into new_b from public.edi845_exception_count_bucket(
    new.resolved_at, new.category, new.is_quieted, new.severity, new.reason_code, new.fuzzy_match
  );
  perform public.edi845_exception_count_apply(new.received_at, new_b.pricing, new_b.roster, new_b.quieted);
  return new;
end;
$$;

drop trigger if exists edi845_exception_count_maintain on public.edi845_exceptions;
create trigger edi845_exception_count_maintain
  after insert or update or delete on public.edi845_exceptions
  for each row execute function public.edi845_exception_count_maintain();

create or replace function public.vektorrx_rebuild_exception_counts(p_from timestamptz, p_to timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '110s'
as $$
declare
  v_hours integer := 0;
begin
  -- Replace hour totals in [p_from, p_to). Callers walk the table in slices so the
  -- SQL editor / API timeout is never asked to recount all 5M rows at once.
  delete from public.edi845_exception_count_hourly
  where hour >= date_trunc('hour', p_from)
    and hour < date_trunc('hour', p_to);

  insert into public.edi845_exception_count_hourly (hour, pricing, roster, quieted)
  select
    date_trunc('hour', e.received_at),
    count(*) filter (where b.pricing = 1),
    count(*) filter (where b.roster = 1),
    count(*) filter (where b.quieted = 1)
  from public.edi845_exceptions e
  cross join lateral public.edi845_exception_count_bucket(
    e.resolved_at, e.category, e.is_quieted, e.severity, e.reason_code, e.fuzzy_match
  ) as b
  where e.received_at >= p_from
    and e.received_at < p_to
  group by 1;

  get diagnostics v_hours = row_count;
  return v_hours;
end;
$$;

revoke all on function public.vektorrx_rebuild_exception_counts(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.vektorrx_rebuild_exception_counts(timestamptz, timestamptz) to service_role;

create table if not exists public.edi845_exception_count_slices (
  slice_start timestamptz primary key,
  slice_end timestamptz not null,
  rebuilt_at timestamptz not null default now()
);

create or replace function public.vektorrx_rebuild_exception_count_slice(p_from timestamptz, p_to timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '50s'
as $$
declare
  v_hours integer := 0;
begin
  if p_to <= p_from or p_to - p_from > interval '10 minutes' then
    raise exception 'slice must be > 0 and at most 10 minutes';
  end if;
  if exists (select 1 from public.edi845_exception_count_slices where slice_start = p_from) then
    return 0;
  end if;

  insert into public.edi845_exception_count_hourly as c (hour, pricing, roster, quieted)
  select
    date_trunc('hour', e.received_at),
    count(*) filter (where b.pricing = 1),
    count(*) filter (where b.roster = 1),
    count(*) filter (where b.quieted = 1)
  from public.edi845_exceptions e
  cross join lateral public.edi845_exception_count_bucket(
    e.resolved_at, e.category, e.is_quieted, e.severity, e.reason_code, e.fuzzy_match
  ) as b
  where e.received_at >= p_from
    and e.received_at < p_to
  group by 1
  on conflict (hour) do update
    set pricing = c.pricing + excluded.pricing,
        roster = c.roster + excluded.roster,
        quieted = c.quieted + excluded.quieted;

  get diagnostics v_hours = row_count;
  insert into public.edi845_exception_count_slices (slice_start, slice_end)
  values (p_from, p_to);
  return v_hours;
end;
$$;

revoke all on function public.vektorrx_rebuild_exception_count_slice(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.vektorrx_rebuild_exception_count_slice(timestamptz, timestamptz) to service_role;

create or replace function public.vektorrx_exception_counts(p_since timestamptz, p_today date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.has_role('viewer') then
      jsonb_build_object('pricing', 0, 'roster', 0, 'quieted', 0)
    else (
      select jsonb_build_object(
        'pricing', coalesce(sum(pricing), 0),
        'roster', coalesce(sum(roster), 0),
        'quieted', coalesce(sum(quieted), 0)
      )
      from public.edi845_exception_count_hourly
      where hour >= date_trunc('hour', p_since)
    )
  end;
$$;

revoke all on function public.vektorrx_exception_counts(timestamptz, date) from public, anon;
grant execute on function public.vektorrx_exception_counts(timestamptz, date) to authenticated;

comment on function public.vektorrx_exception_counts(timestamptz, date) is
  'Exact open exception KPIs from edi845_exception_count_hourly. p_today is unused and kept for callers.';
