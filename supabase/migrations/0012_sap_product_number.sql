-- 0012: Keep the SAP chargeback contract product number on pricing exceptions.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0011).
--
-- The agent populates this from cb.ProductNumber (vw_ChargeBackAggrementsProducts) when the contract
-- row exists; null otherwise. Require this BEFORE restarting the agent with the updated vektorrx.mts,
-- because the agent will start sending the column on every upsert.

alter table public.edi845_exceptions add column if not exists sap_product_number text;
