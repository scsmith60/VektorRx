-- 0077: Let uncarried reclassify page open pricing exceptions by id.
-- The agent reads 500 open PRICING_845 rows at a time:
--   category = PRICING_845
--   reason_code in (PRODUCT_NOT_ON_CONTRACT, PRICE_VARIANCE, PRODUCT_DATE_MISMATCH, PRICE_CONTRACT_DATES)
--   resolved_at is null
--   id > cursor
--   order by id
-- No existing index matches that filter. The resumed page bitmap-ANDs the primary key
-- (about 1.4 million ids past the cursor) with category, then heap-filters. That page
-- took 7.2s while idle, and the API statement timeout canceled it during sync.
-- This partial index holds only those open rows, ordered by id, so each page is a short range scan.
-- Run this statement by itself in the VektorRx Supabase SQL Editor.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_open_pricing_reclass_idx
  on public.edi845_exceptions (id)
  where resolved_at is null
    and category = 'PRICING_845'
    and reason_code in (
      'PRODUCT_NOT_ON_CONTRACT',
      'PRICE_VARIANCE',
      'PRODUCT_DATE_MISMATCH',
      'PRICE_CONTRACT_DATES'
    );
