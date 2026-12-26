-- 0074: Trickle retention purge (18 months default, called by the VPN agent in small batches).
-- Physically deletes old edi845_exceptions (both vortex and mira, resolved and open), their exception_audit rows,
-- and old mira_processed_batches (plus their child lines).
-- Does NOT touch edi845_daily_stats, so Weekly / YTD / vs-PY highlights stay intact.

create or replace function public.vektorrx_retention_purge(
  p_cutoff timestamptz,
  p_limit  integer default 2000
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exc_ids   text[];
  v_exc_del   integer := 0;
  v_aud_del   integer := 0;
  v_mira_ids  uuid[];
  v_mira_del  integer := 0;
begin
  -- 1) Old exception rows + their audit trail (capped at p_limit per call so Disk IO stays flat).
  with doomed as (
    select id
    from public.edi845_exceptions
    where received_at < p_cutoff
    order by received_at asc
    limit greatest(1, least(p_limit, 5000))
  ),
  del as (
    delete from public.edi845_exceptions e
    using doomed d
    where e.id = d.id
    returning e.id
  )
  select array_agg(id), count(*) into v_exc_ids, v_exc_del from del;

  if v_exc_ids is not null and array_length(v_exc_ids, 1) > 0 then
    delete from public.exception_audit
    where exception_id = any(v_exc_ids);
    get diagnostics v_aud_del = row_count;
  end if;

  -- 2) Old MIRA processed archive batches + child lines.
  with doomed_b as (
    select id
    from public.mira_processed_batches
    where received_at < p_cutoff
    order by received_at asc
    limit greatest(1, least(p_limit, 500))
  )
  select array_agg(id) into v_mira_ids from doomed_b;

  if v_mira_ids is not null and array_length(v_mira_ids, 1) > 0 then
    delete from public.mira_processed_pricing_lines where batch_id = any(v_mira_ids);
    delete from public.mira_processed_roster_lines  where batch_id = any(v_mira_ids);
    delete from public.mira_processed_batches       where id = any(v_mira_ids);
    get diagnostics v_mira_del = row_count;
  end if;

  return jsonb_build_object(
    'exceptions_deleted', coalesce(v_exc_del, 0),
    'audit_deleted',      coalesce(v_aud_del, 0),
    'mira_batches_deleted', coalesce(v_mira_del, 0)
  );
end $$;

revoke all on function public.vektorrx_retention_purge(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.vektorrx_retention_purge(timestamptz, integer) to service_role;
