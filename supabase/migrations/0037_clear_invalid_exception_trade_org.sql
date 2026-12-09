-- 0037: Trade org on exceptions is SAP/Vistex 7xxxxx only.
-- Clear COT / industry prose (and any other non-7 value) that landed from MIRA staging fallbacks.

update public.edi845_exceptions
set trade_org = null
where trade_org is not null
  and trade_org !~ '^0*7[0-9]{3,}$';
