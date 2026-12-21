-- 0056: Exact open (non-quieted) exception counts grouped by reason_code for workbench chips.
-- Without this, the workbench reason chips (e.g. UNMATCHED_HIN, CUSTOMER_NOT_ON_CONTRACT)
-- only count the 200 rows currently loaded on the page instead of the full queue total.
-- Partial index covers only open, non-quieted rows (~20k rows vs ~5M total) so the RPC
-- runs as a fast index-only scan.
-- Idempotent. Safe to re-run. Run in the Supabase SQL Editor.

create index if not exists edi845_exceptions_open_unquieted_reason_idx
  on public.edi845_exceptions (category, received_at, reason_code)
  include (severity, fuzzy_match)
  where resolved_at is null and not is_quieted;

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
            and not (
              category = 'ROSTERING_845'
              and severity = 'LOW'
              and reason_code in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
              and coalesce(fuzzy_match, false) = false
            )
          group by reason_code
        ) t
      ),
      '{}'::jsonb
    )
  end;
$$;

revoke all on function public.vektorrx_reason_counts(text, timestamptz) from public, anon;
grant execute on function public.vektorrx_reason_counts(text, timestamptz) to authenticated;
