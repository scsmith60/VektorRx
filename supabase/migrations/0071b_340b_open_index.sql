-- 0071b (run 2 of 3): index for the 340B lookup. Run this statement by itself.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_open_340b_idx
  on public.edi845_exceptions (id_340b)
  where resolved_at is null and reason_code = 'UNMATCHED_340B_ID';
