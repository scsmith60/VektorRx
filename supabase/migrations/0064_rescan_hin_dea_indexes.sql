-- 0064: Indexes for rescan's readExistingByKey(hin / dea_number).
-- readExistingByKey queries BOTH open and resolved rows (.in('hin', part) / .in('dea_number', part)
-- without resolved_at is null), so a partial index with resolved_at is null cannot be used.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor (one statement at a time if needed).

create index if not exists edi845_exceptions_hin_idx
  on public.edi845_exceptions (hin)
  where hin is not null;

create index if not exists edi845_exceptions_dea_idx
  on public.edi845_exceptions (dea_number)
  where dea_number is not null;
