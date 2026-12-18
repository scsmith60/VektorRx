-- 0051: Reactivate on Contracts Not Loaded releases the lines that Ignore quieted.
-- Only lines quieted for the contract ignore ("Contract ignored: …") come back; lines quieted
-- by a person or a quiet rule for another reason stay quiet. Chunked like 0025 to stay under the timeout.

create or replace function public.unquiet_reactivated_contract_exceptions(
  p_contract text,
  p_manufacturer text
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
begin
  if not public.has_role('analyst') then
    raise exception 'Insufficient permissions' using errcode = '42501';
  end if;

  with batch as (
    select ctid
      from public.edi845_exceptions
     where contract_number = p_contract
       and resolved_at is null
       and is_quieted
       and quiet_reason like 'Contract ignored:%'
       and (p_manufacturer is null or lower(btrim(manufacturer)) = lower(btrim(p_manufacturer)))
     limit 1000
  )
  update public.edi845_exceptions e
     set is_quieted = false
    from batch
   where e.ctid = batch.ctid;

  get diagnostics n = row_count;
  return n;
end $$;

grant execute on function public.unquiet_reactivated_contract_exceptions(text, text) to authenticated;
