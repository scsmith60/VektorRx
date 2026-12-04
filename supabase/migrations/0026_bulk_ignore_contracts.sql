-- 0026: Bulk ignore a batch of contracts + quiet their open exception lines.
-- Fixes "cancelling statement due to statement timeout" when ignoring contracts one-by-one:
-- each single-row IGNORE ran the full unloaded_contracts_guard() cascade + the heavy
-- dashboard reload in the browser.
--
-- Usage: edit the list below, then Run once in the Supabase SQL Editor.
--   * Marks each (manufacturer, contract) IGNORED with the reason given.
--   * Atomically quiets all open price & roster exception lines for those contracts
--     (via the same inner update used by 0025's trigger cascade).
--   * Writes one unloaded_contract_audit row per contract (actor = your email).
--   * Idempotent: re-running only touches rows not already IGNORED.
-- Run in the Supabase Dashboard SQL Editor (after 0025).

create or replace function public.bulk_ignore_contracts(p_reason text)
returns table (contract_number text, manufacturer text, lines_quieted bigint)
language plpgsql security definer set search_path = public as $$
declare
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  r record;
  n bigint;
begin
  -- ??? = edit with the contracts to ignore (manufacturer must match unloaded_contracts.manufacturer)
  for r in
    select u.manufacturer as mfr, u.contract_number as cnum, u.line_count as lines
      from public.unloaded_contracts u
     where u.staging_status <> 'IGNORED'
       and u.contract_number = any(array['0001923101','0001923102','0001927101'])
  loop
    update public.unloaded_contracts
       set staging_status    = 'IGNORED',
           ignore_reason     = btrim(coalesce(nullif(p_reason, ''), 'Bulk ignored from SQL Editor')),
           staging_reason    = btrim(coalesce(nullif(p_reason, ''), 'Bulk ignored from SQL Editor')),
           ignored_line_count = r.lines,
           staged_by         = actor_email,
           staged_at         = now()
     where manufacturer = r.mfr and contract_number = r.cnum;
    -- The trigger above will also run its own cascade (parent-row update fires it);
    -- that is safe/idempotent, so no second UPDATE here is needed for the lines.
    insert into public.unloaded_contract_audit
      (contract_number, manufacturer, from_status, to_status, action, actor, actor_id, reason)
    values
      (r.cnum, r.mfr, 'NOT_STAGED', 'IGNORED', 'IGNORE', actor_email, auth.uid(),
       btrim(coalesce(nullif(p_reason, ''), 'Bulk ignored from SQL Editor')));
    -- Report how many lines were quieted by the cascade for this contract
    select count(*) into n
      from public.edi845_exceptions e
     where e.contract_number = r.cnum
       and lower(btrim(e.manufacturer)) = lower(btrim(r.mfr))
       and e.resolved_at is null
       and e.is_quieted;
    contract_number := r.cnum;
    manufacturer := r.mfr;
    lines_quieted := n;
    return next;
  end loop;
end $$;

select * from public.bulk_ignore_contracts('We don''t deal with this GPO');

-- Optional cleanup when you no longer need it:
-- drop function if exists public.bulk_ignore_contracts(text);
