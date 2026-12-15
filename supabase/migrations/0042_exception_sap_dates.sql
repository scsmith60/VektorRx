-- Store the SAP dates beside the incoming 845 / Mira dates so the workbench can show
-- whether effective, expiration, or both differ, and what is loaded versus what arrived.
-- Existing rows stay blank until the next agent sync writes the SAP side.

alter table public.edi845_exceptions
  add column if not exists sap_effective date,
  add column if not exists sap_expiration date,
  add column if not exists date_scope text;

comment on column public.edi845_exceptions.sap_effective is
  'SAP / Vistex effective date compared with effective_date. Contract, customer, or product scope is in date_scope.';
comment on column public.edi845_exceptions.sap_expiration is
  'SAP / Vistex expiration date compared with expiration_date.';
comment on column public.edi845_exceptions.date_scope is
  'contract | customer | product. Which date pair this exception compared.';
