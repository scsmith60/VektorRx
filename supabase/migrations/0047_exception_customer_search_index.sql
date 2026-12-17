-- 0047: Exception bench search matches a customer account prefix as well as a contract.
-- The range scan needs an index; otherwise the OR falls back to a scan of every open row.

create index if not exists edi845_exceptions_open_customer_idx
  on public.edi845_exceptions (customer_account)
  where resolved_at is null
    and customer_account is not null;
