-- 0058: Speed up vektorrx_open_unmatched_keys (rescan) so it doesn't time out on a multi-million-row table.
-- Previously it ran 3 full sequential scans of edi845_exceptions (replace(ndc,'-',''), hin, dea_number).
-- Partial indexes cover only open unmatched vortex rows, and = any(...) probes them directly.

create index if not exists edi845_exceptions_open_invalid_ndc_idx
  on public.edi845_exceptions ((replace(ndc, '-', '')))
  where resolved_at is null
    and source_agent = 'vortex'
    and reason_code = 'INVALID_NDC'
    and ndc is not null;

create index if not exists edi845_exceptions_open_unmatched_hin_idx
  on public.edi845_exceptions (hin)
  where resolved_at is null
    and source_agent = 'vortex'
    and reason_code in ('UNMATCHED_HIN', 'UNMATCHED_PARTY_TYPE')
    and hin is not null;

create index if not exists edi845_exceptions_open_unmatched_dea_idx
  on public.edi845_exceptions (dea_number)
  where resolved_at is null
    and source_agent = 'vortex'
    and reason_code in ('UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
    and dea_number is not null;

create or replace function public.vektorrx_open_unmatched_keys(p_ndcs text[], p_hins text[], p_deas text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'ndcs', coalesce((
      select jsonb_agg(distinct replace(e.ndc, '-', ''))
      from public.edi845_exceptions e
      where e.resolved_at is null
        and e.source_agent = 'vortex'
        and e.reason_code = 'INVALID_NDC'
        and e.ndc is not null
        and replace(e.ndc, '-', '') = any(p_ndcs)
    ), '[]'::jsonb),
    'hins', coalesce((
      select jsonb_agg(distinct e.hin)
      from public.edi845_exceptions e
      where e.resolved_at is null
        and e.source_agent = 'vortex'
        and e.reason_code in ('UNMATCHED_HIN', 'UNMATCHED_PARTY_TYPE')
        and e.hin is not null
        and e.hin = any(p_hins)
    ), '[]'::jsonb),
    'deas', coalesce((
      select jsonb_agg(distinct e.dea_number)
      from public.edi845_exceptions e
      where e.resolved_at is null
        and e.source_agent = 'vortex'
        and e.reason_code in ('UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
        and e.dea_number is not null
        and e.dea_number = any(p_deas)
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.vektorrx_open_unmatched_keys(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.vektorrx_open_unmatched_keys(text[], text[], text[]) to service_role;
