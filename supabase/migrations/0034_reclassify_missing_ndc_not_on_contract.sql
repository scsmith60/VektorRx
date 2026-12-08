-- 0034: clear false-positive PRODUCT_NOT_ON_CONTRACT rows for NDCs that are not
-- (or should not be treated as) carried in SAP product master.
--
-- Why: open exception rows are never rewritten on incremental sync, and a short
-- lookback (e.g. 14 days) never re-touches older stuck lines. Missing / non-carried
-- NDCs were incorrectly left as green HIGH "Product not on SAP contract".
--
-- Strategy: convert ALL open PRODUCT_NOT_ON_CONTRACT → quieted INVALID_NDC.
--   • Truly missing NDCs stay quieted (correct).
--   • Legitimate carried NDCs that really are not on contract come back on the
--     next fabric-sync / rescan once the agent has the carried-status allowlist
--     (status 10/15/20/30/35 only).
--
-- Safe to re-run.

do $$
declare
  rid uuid;
  n_resolved integer := 0;
  n_inserted integer := 0;
begin
  select id into rid
  from public.quiet_rules
  where created_by = 'system'
    and reason_code = 'INVALID_NDC'
    and name = 'Auto-quiet unknown NDCs (not in product master)'
  limit 1;

  with doomed as (
    select e.id, e.line_key, e.contract_number, e.manufacturer, e.gpo, e.batch_id,
           e.received_at, e.effective_date, e.expiration_date, e.ndc, e.item_description,
           e.edi_price, e.uom, e.sap_product_number, e.source_agent,
           e.fuzzy_match, e.fuzzy_match_reason, e.fuzzy_sap_name
    from public.edi845_exceptions e
    where e.resolved_at is null
      and e.category = 'PRICING_845'
      and e.reason_code = 'PRODUCT_NOT_ON_CONTRACT'
  ),
  resolved as (
    update public.edi845_exceptions e
    set resolved_at = now()
    from doomed d
    where e.id = d.id
    returning e.id
  ),
  -- One INVALID_NDC per line_key (fallback: old id).
  picked as (
    select distinct on (coalesce(nullif(btrim(d.line_key), ''), d.id))
      d.*
    from doomed d
    order by coalesce(nullif(btrim(d.line_key), ''), d.id)
  ),
  inserted as (
    insert into public.edi845_exceptions (
      id, line_key, category, reason_code, reason_label, severity,
      contract_number, manufacturer, gpo, batch_id, received_at,
      effective_date, expiration_date, ndc, item_description, edi_price,
      sap_price, uom, sap_product_number, source_agent,
      fuzzy_match, fuzzy_match_reason, fuzzy_sap_name,
      resolved_at, is_quieted, quiet_reason, quiet_rule_id, quieted_by, quieted_at
    )
    select
      'X' || substr(md5(coalesce(nullif(btrim(p.line_key), ''), p.id) || '|INVALID_NDC|reclass0034'), 1, 28),
      coalesce(nullif(btrim(p.line_key), ''), substr(md5(p.id), 1, 24)),
      'PRICING_845',
      'INVALID_NDC',
      'Invalid / unknown NDC',
      'LOW',
      p.contract_number,
      p.manufacturer,
      coalesce(p.gpo, ''),
      p.batch_id,
      p.received_at,
      p.effective_date,
      p.expiration_date,
      p.ndc,
      p.item_description,
      p.edi_price,
      null,
      p.uom,
      p.sap_product_number,
      case when p.source_agent in ('vortex', 'mira', 'traceplus', 'manual') then p.source_agent else 'vortex' end,
      coalesce(p.fuzzy_match, false),
      p.fuzzy_match_reason,
      p.fuzzy_sap_name,
      null,
      rid is not null,
      case when rid is not null
        then 'NDC not in SAP product master (or end-of-life) — waiting for material; rescan will reopen if actionable'
        else null end,
      rid,
      case when rid is not null then 'Rule: Auto-quiet unknown NDCs (not in product master)' else null end,
      case when rid is not null then now() else null end
    from picked p
    on conflict (id) do nothing
    returning id
  )
  select
    (select count(*)::int from resolved),
    (select count(*)::int from inserted)
  into n_resolved, n_inserted;

  raise notice '0034: resolved % PRODUCT_NOT_ON_CONTRACT row(s); inserted % quieted INVALID_NDC',
    n_resolved, n_inserted;
end $$;
