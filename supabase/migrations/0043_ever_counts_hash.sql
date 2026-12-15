-- 0043: The agent refresh was failing because ever-flagged counts sorted every
-- line in the lookback window and hit the statement timeout. Hash grouping returns
-- the same distinct line counts. The function is plpgsql with a custom plan so the
-- lookback start is known when the query is planned; a generic plan was scanning
-- far past that window and still timing out.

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
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '120s'
set plan_cache_mode = 'force_custom_plan'
as $$
begin
  return query
  select
    s.day,
    s.manufacturer,
    s.kind,
    count(*)::integer as flagged
  from (
    select
      to_char(e.received_at at time zone coalesce(nullif(p_tz, ''), 'America/Chicago'), 'YYYY-MM-DD') as day,
      e.manufacturer,
      case when e.category = 'ROSTERING_845' then 'ROSTER' else 'PRICING' end as kind,
      e.line_key
    from public.edi845_exceptions e
    where e.source_agent = 'vortex'
      and e.received_at >= p_since
      and e.line_key is not null
    group by 1, 2, 3, 4
  ) s
  group by 1, 2, 3;
end;
$$;

revoke all on function public.vektorrx_agent_ever_counts(timestamptz, text) from public, anon, authenticated;
grant execute on function public.vektorrx_agent_ever_counts(timestamptz, text) to service_role;
