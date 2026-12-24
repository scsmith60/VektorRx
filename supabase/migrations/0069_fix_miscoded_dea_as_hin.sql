-- One-time repair: manufacturers sometimes send a HIN coded as DEA (ELIGIBLEPARTYCODETYPE '11').
-- A US DEA number has at most 2 letters (2 letters + 7 digits), so an open UNMATCHED_DEA row whose
-- value has 3+ letters is really an unmatched HIN. Relabel those rows so the rescan looks them up
-- by HIN (vektorrx_open_unmatched_keys matches UNMATCHED_HIN rows on the hin column).

update public.edi845_exceptions
set hin = dea_number,
    dea_number = null,
    reason_code = 'UNMATCHED_HIN',
    reason_label = 'HIN not matched in SAP'
where resolved_at is null
  and source_agent = 'vortex'
  and reason_code = 'UNMATCHED_DEA'
  and hin is null
  and dea_number ~ '[A-Za-z].*[A-Za-z].*[A-Za-z]';
