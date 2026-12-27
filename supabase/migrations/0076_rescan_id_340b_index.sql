-- 0076: Index for rescan's read of edi845_exceptions by id_340b.
-- The rescan reads BOTH open and resolved rows (.in('id_340b', part) without resolved_at is null),
-- so edi845_exceptions_open_340b_idx cannot be used. Without this index the lookup seq-scans
-- edi845_exceptions and hits the statement timeout. Same pattern as 0064 for hin / dea_number.
-- Run this statement by itself in the VektorRx Supabase SQL Editor.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_id_340b_idx
  on public.edi845_exceptions (id_340b)
  where id_340b is not null;
