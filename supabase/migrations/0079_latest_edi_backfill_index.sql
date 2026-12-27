-- 0079: Let the latest-EDI backfill page open roster rows that a newer 845 may have replaced.
-- The agent reads 500 open roster rows at a time:
--   category = ROSTERING_845
--   reason_code in (ROSTER_DATE_CONFLICT, ROSTER_CONTRACT_DATES, CUSTOMER_NOT_ON_CONTRACT)
--   resolved_at is null
--   id > cursor
--   order by id
-- Paging that filter on the primary key scans the exception table and hits the API statement timeout.
-- This partial index holds only those open rows, ordered by id.
-- Run this statement by itself in the VektorRx Supabase SQL Editor.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_open_roster_latest_idx
  on public.edi845_exceptions (id)
  where resolved_at is null
    and category = 'ROSTERING_845'
    and reason_code in (
      'ROSTER_DATE_CONFLICT',
      'ROSTER_CONTRACT_DATES',
      'CUSTOMER_NOT_ON_CONTRACT'
    );
