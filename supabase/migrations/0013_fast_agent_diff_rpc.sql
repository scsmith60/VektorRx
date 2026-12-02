-- 0013: Fast agent diff + ever-flagged counts RPCs for the VPN sync agent.
-- Cuts incremental sync time from ~24 min to ~5 min by:
--   1. Returning 5,000 compact rows per RPC call (1 jsonb row → bypasses PostgREST's 1,000-row cap, 5x fewer round-trips,
--      ~5x smaller payload, and no line_key / manufacturer / category strings held in Node RAM).
--   2. Computing COUNT(DISTINCT line_key) per (day, manufacturer, kind) inside Postgres instead of downloading
--      637k+ line_key strings into Node Sets.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

create or replace function public.vektorrx_agent_existing_page(
  p_since    timestamptz,
  p_after_id text default null,
  p_lo_id    text default null,
  p_hi_id    text default null,
  p_limit    integer default 5000
)
returns jsonb
language sql
stable
security definer
set search_path = public
set statement_timeout = '30s'
as $$
  with page as (
    select
      id,
      resolved_at,
      received_at,
      expiration_date
    from public.edi845_exceptions
    where source_agent = 'vortex'
      and received_at >= p_since
      and (p_after_id is null or id > p_after_id)
      and (p_after_id is not null or p_lo_id is null or id >= p_lo_id)
      and (p_hi_id is null or id < p_hi_id)
    order by id asc
    limit greatest(1, least(coalesce(p_limit, 5000), 20000))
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
  );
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
