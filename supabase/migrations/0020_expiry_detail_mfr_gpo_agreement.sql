-- 0020: Add GPO + Agreement Name to expiry drill-down detail (manufacturer already exists).
-- Manufacturer comes from PrimaryPartnerSupplierName; Agreement Name from ExternalAggrementDescription.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0019).

alter table public.contract_expiry_details add column if not exists gpo_name text;
alter table public.contract_expiry_details add column if not exists agreement_name text;
