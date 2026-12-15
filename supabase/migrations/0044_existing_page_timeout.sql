-- 0044: The agent existing-row page walks the id index and drops rows outside the
-- lookback. One 2,000-row page took about 9s while idle and the function's 30s
-- statement timeout canceled the same read once the database was busy.
-- Keep the page query unchanged and give that read the same 120s budget as the
-- ever-flagged count.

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
set statement_timeout = '120s'
set plan_cache_mode = 'force_custom_plan'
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

revoke all on function public.vektorrx_agent_existing_page(timestamptz, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.vektorrx_agent_existing_page(timestamptz, text, text, text, integer) to service_role;
