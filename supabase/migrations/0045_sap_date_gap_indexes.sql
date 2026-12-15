-- 0045: The agent fills blank SAP dates on open price / roster date rows before each
-- sync. Those reads were scanning the 30-day open index (~760k rows) and timing out
-- (~26s), which aborted the whole refresh. Partial indexes keep the gap pages small.

create index if not exists edi845_exceptions_roster_date_gap_idx
  on public.edi845_exceptions (received_at, id)
  where resolved_at is null
    and sap_effective is null
    and sap_expiration is null
    and reason_code in ('ROSTER_CONTRACT_DATES', 'ROSTER_DATE_CONFLICT');

create index if not exists edi845_exceptions_price_date_gap_idx
  on public.edi845_exceptions (received_at, id)
  where resolved_at is null
    and sap_effective is null
    and sap_expiration is null
    and category = 'PRICING_845'
    and sap_price is not null;

analyze public.edi845_exceptions;
