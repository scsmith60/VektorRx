-- 0081: Put open Invalid NDC lines back under the system quiet rule.
-- New Invalid NDC lines are quieted on insert. A rescan was releasing that quiet even when the
-- line was still Invalid NDC, so those rows returned to the active queue.
-- Skip a line only when the latest audit action is a person restoring it.
-- Safe to re-run. Run in the VektorRx Supabase SQL Editor.

do $$
declare
  rid uuid;
  reason text;
  batch integer;
  total integer := 0;
begin
  select id, r.reason
    into rid, reason
  from public.quiet_rules r
  where r.created_by = 'system'
    and r.reason_code = 'INVALID_NDC'
    and r.enabled
  limit 1;

  if rid is null then
    raise notice '0081: no enabled system Invalid NDC quiet rule';
    return;
  end if;

  loop
    with picked as (
      select e.id
      from public.edi845_exceptions e
      where e.reason_code = 'INVALID_NDC'
        and e.category = 'PRICING_845'
        and e.resolved_at is null
        and not e.is_quieted
        and not exists (
          select 1
          from public.exception_audit a
          where a.exception_id = e.id
            and a.action = 'UNQUIET'
            and a.actor <> 'system'
            and a.at = (
              select max(a2.at)
              from public.exception_audit a2
              where a2.exception_id = e.id
            )
        )
      order by e.id
      limit 200
    )
    update public.edi845_exceptions e
    set is_quieted = true,
        quiet_reason = reason,
        quiet_rule_id = rid,
        quiet_expires_at = null
    from picked
    where e.id = picked.id;

    get diagnostics batch = row_count;
    total := total + batch;
    exit when batch = 0;
  end loop;

  raise notice '0081: quieted % open Invalid NDC line(s)', total;
end $$;
