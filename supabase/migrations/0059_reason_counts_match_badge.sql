-- 0059: Workbench reason chips count every open, non-quieted line in the window (same as the tab badge).
-- 0056 hid LOW non-fuzzy UNMATCHED_HIN / UNMATCHED_DEA / UNMATCHED_PARTY_TYPE rows from the chips, so
-- "All" was ~600 lower than the tab badge. Those rows are included now.
-- Idempotent. Safe to re-run. Run in the Supabase SQL Editor after 0056.

create or replace function public.vektorrx_reason_counts(
  p_category text,
  p_since timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.has_role('viewer') then '{}'::jsonb
    else coalesce(
      (
        select jsonb_object_agg(reason_code, cnt)
        from (
          select reason_code, count(*)::bigint as cnt
          from public.edi845_exceptions
          where resolved_at is null
            and not is_quieted
            and category = p_category
            and received_at >= p_since
          group by reason_code
        ) t
      ),
      '{}'::jsonb
    )
  end;
$$;

revoke all on function public.vektorrx_reason_counts(text, timestamptz) from public, anon;
grant execute on function public.vektorrx_reason_counts(text, timestamptz) to authenticated;
