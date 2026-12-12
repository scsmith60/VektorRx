-- 0039: Persist 340B ID on EDI/MIRA roster exceptions (workbench column next to DEA/HIN).

alter table public.edi845_exceptions
  add column if not exists id_340b text;

comment on column public.edi845_exceptions.id_340b is
  'Party 340B ID (PI / Mira id_340b). Matched to dim_Customer.[340Bid].';

-- Quiet-rule evaluator: allow filtering on id_340b (same ops as 0028).
create or replace function public.rule_conditions_match(p_conditions jsonb, p_line public.edi845_exceptions)
returns boolean language plpgsql immutable set search_path = public as $$
declare
  elem   jsonb;
  f      text;
  o      text;
  v      text;
  actual text;
  ok     boolean;
begin
  for elem in select * from jsonb_array_elements(coalesce(p_conditions, '[]'::jsonb)) loop
    f := elem ->> 'field';
    o := elem ->> 'op';
    if f not in ('contract_number', 'manufacturer', 'gpo', 'ndc', 'item_description',
                'customer_name', 'customer_account', 'dea_number', 'hin', 'id_340b',
                'reason_code', 'category', 'severity', 'uom', 'batch_id') then
      return false;
    end if;
    v := coalesce(elem ->> 'value', '');
    actual := case f
      when 'contract_number'  then p_line.contract_number
      when 'manufacturer'     then p_line.manufacturer
      when 'gpo'              then p_line.gpo
      when 'ndc'              then p_line.ndc
      when 'item_description' then p_line.item_description
      when 'customer_name'    then p_line.customer_name
      when 'customer_account' then p_line.customer_account
      when 'dea_number'       then p_line.dea_number
      when 'hin'              then p_line.hin
      when 'id_340b'          then p_line.id_340b
      when 'reason_code'      then p_line.reason_code
      when 'category'         then p_line.category
      when 'severity'         then p_line.severity
      when 'uom'              then p_line.uom
      when 'batch_id'         then p_line.batch_id
      else ''
    end;
    actual := coalesce(actual, '');
    if f = 'ndc' then
      actual := replace(actual, '-', '');
      v := replace(v, '-', '');
    end if;
    ok := case o
      when 'eq'           then lower(actual) = lower(v)
      when 'ne'           then lower(actual) <> lower(v)
      when 'contains'     then position(lower(v) in lower(actual)) > 0
      when 'not_contains' then position(lower(v) in lower(actual)) = 0
      when 'starts_with'  then starts_with(lower(actual), lower(v))
      when 'ends_with'    then lower(right(actual, length(v))) = lower(v)
      when 'is_empty'     then btrim(actual) = ''
      when 'not_empty'    then btrim(actual) <> ''
      else false
    end;
    if not ok then return false; end if;
  end loop;
  return true;
end $$;
