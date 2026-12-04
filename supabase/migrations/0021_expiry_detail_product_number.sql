-- 0021: Keep the SAP product number (trimmed) alongside ProductName in expiry drill-down detail.
-- Price lines need NDC + Product # + ProductName; ProductName comes from dw.vw_etl_dim_Product.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0020).

alter table public.contract_expiry_details add column if not exists product_number text;
