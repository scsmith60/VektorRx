-- 0013: Fast agent diff + ever-flagged counts RPCs for the VPN sync agent.
-- Uses plpgsql IF/ELSE so Postgres sees pure `id > $1 AND id < $2` bounds (NO `OR` predicates that
-- break B-tree index seeks and cause full-table scans / statement timeouts on deep shards).
-- Pairs with 0014_agent_id_index.sql covering index for pure Index-Only Scans (~10-20ms per page).
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

create or replace function public.vektorrx_agent_existing_page(
  p_since    timestamptz,
  p_after_id text default null,
  p_lo_id    text default null,
  p_hi_id    text default null,
  p_limit    integer default 2000
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '30s'
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 2000), 10000));
  v_lo    text    := coalesce(p_lo_id, '');
  v_hi    text    := coalesce(p_hi_id, 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
  v_res   jsonb;
begin
  if p_after_id is not null then
    with page as (
      select id, resolved_at, received_at, expiration_date
      from public.edi845_exceptions
      where source_agent = 'vortex'
        and id > p_after_id
        and id < v_hi
        and received_at >= p_since
      order by id asc
      limit v_limit
    )
    select jsonb_build_object(
      'count',   (select count(*) from page),
      'next_id', (select max(id) from page),
      'rows',    coalesce(
                   (
                     select array_agg(
                       id || '|' ||
                       case when resolved_at is not null then '1' else '0' end || '|' ||
                       (extract(epoch from received_at) * 1000)::bigint::text || '|' ||
                       coalesce(to_char(expiration_date, 'YYYY-MM-DD'), '')
                       order by id asc
                     )
                     from page
                   ),
                   array[]::text[]
                 )
    ) into v_res;
  else
    with page as (
      select id, resolved_at, received_at, expiration_date
      from public.edi845_exceptions
      where source_agent = 'vortex'
        and id >= v_lo
        and id < v_hi
        and received_at >= p_since
      order by id asc
      limit v_limit
    )
    select jsonb_build_object(
      'count',   (select count(*) from page),
      'next_id', (select max(id) from page),
      'rows',    coalesce(
                   (
                     select array_agg(
                       id || '|' ||
                       case when resolved_at is not null then '1' else '0' end || '|' ||
                       (extract(epoch from received_at) * 1000)::bigint::text || '|' ||
                       coalesce(to_char(expiration_date, 'YYYY-MM-DD'), '')
                       order by id asc
                     )
                     from page
                   ),
                   array[]::text[]
                 )
    ) into v_res;
  end if;

  return v_res;
end;
$$;

create or replace function public.vektorrx_agent_ever_counts(
  p_since timestamptz,
  p_tz    text default 'America/Chicago'
)
returns table (
  day          text,
  manufacturer text,
  kind         text,
  flagged      integer
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '60s'
as $$
  select
    to_char(received_at at time zone coalesce(nullif(p_tz, ''), 'America/Chicago'), 'YYYY-MM-DD') as day,
    manufacturer,
    case when category = 'ROSTERING_845' then 'ROSTER' else 'PRICING' end as kind,
    count(distinct line_key)::integer as flagged
  from public.edi845_exceptions
  where source_agent = 'vortex'
    and received_at >= p_since
    and line_key is not null
  group by 1, 2, 3;
$$;

revoke all on function public.vektorrx_agent_existing_page(timestamptz, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.vektorrx_agent_existing_page(timestamptz, text, text, text, integer) to service_role;

revoke all on function public.vektorrx_agent_ever_counts(timestamptz, text) from public, anon, authenticated;
grant execute on function public.vektorrx_agent_ever_counts(timestamptz, text) to service_role;
