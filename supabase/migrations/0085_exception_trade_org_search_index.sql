-- 0085: Exception bench search matches a trade org prefix.
-- Digit searches use a range scan. Without this index the new OR falls back to a scan of the 30-day roster window.

create index if not exists edi845_exceptions_open_trade_org_idx
  on public.edi845_exceptions (trade_org)
  where resolved_at is null
    and trade_org is not null;

analyze public.edi845_exceptions;
