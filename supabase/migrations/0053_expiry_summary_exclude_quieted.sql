-- 0053: Exclude quieted contracts from the Expiring / Expired tile counts.
-- Queries only the quieted contract numbers in contract_expiry_details (typically a handful),
-- so it stays fast and reflects Quiet / Unquiet clicks immediately without waiting for the next sync.

create index if not exists contract_expiry_details_contract_idx
  on public.contract_expiry_details (contract_number);

create or replace function public.vektorrx_expiry_summary()
returns table (
  kind       text,
  bucket     integer,
  contracts  integer,
  lines      integer,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with quieted_counts as (
    select
      d.kind,
      d.bucket,
      count(distinct d.contract_number)::integer as q_contracts,
      count(*)::integer as q_lines
    from public.contract_expiry_details d
    join public.contract_expiry_quieted q
      on q.contract_number = d.contract_number
    group by d.kind, d.bucket
  )
  select
    s.kind,
    s.bucket,
    greatest(0, s.contracts - coalesce(qc.q_contracts, 0))::integer as contracts,
    greatest(0, s.lines - coalesce(qc.q_lines, 0))::integer as lines,
    s.updated_at
  from public.contract_expiry_summary s
  left join quieted_counts qc
    on qc.kind = s.kind and qc.bucket = s.bucket
  where public.has_role('viewer');
$$;

revoke all on function public.vektorrx_expiry_summary() from public, anon;
grant execute on function public.vektorrx_expiry_summary() to authenticated;
