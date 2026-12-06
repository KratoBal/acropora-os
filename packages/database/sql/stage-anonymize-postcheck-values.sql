-- Stage anonymization post-check (task b7b-teszt-anonimizalas; runbook: docs/stage-anonymization.md, step 6).
-- One row per non-empty personal value: (table, column, row id, md5 of the normalised value). The SAME query runs on the database
-- from BEFORE the run and on the one AFTER it; the runbook joins the two answers by (table, column, id) and counts the rows whose
-- hash is the same. Every count must be 0. Only hashes leave the database, never a value; the hashes of low-entropy values (an
-- e-mail, a phone number) can still be guessed, so the file with the "before" answer is as sensitive as the real data.
-- Normalising: lower case, trimmed; a phone keeps its digits only.
SELECT t.tbl, t.col, t.id, md5(t.v) AS h
FROM (
  SELECT 'Customer' AS tbl, 'displayName' AS col, id::text AS id, lower(btrim("displayName")) AS v FROM "Customer"
  UNION ALL SELECT 'Customer', 'companyName', id::text, lower(btrim("companyName")) FROM "Customer"
  UNION ALL SELECT 'Customer', 'taxNumber', id::text, lower(btrim("taxNumber")) FROM "Customer"
  UNION ALL SELECT 'Customer', 'email', id::text, lower(btrim("email")) FROM "Customer"
  UNION ALL SELECT 'Customer', 'billingEmail', id::text, lower(btrim("billingEmail")) FROM "Customer"
  UNION ALL SELECT 'Customer', 'phone', id::text, regexp_replace("phone", '[^0-9]', '', 'g') FROM "Customer"
  UNION ALL SELECT 'SalesOrder', 'buyerName', id::text, lower(btrim("buyerName")) FROM "SalesOrder"
  UNION ALL SELECT 'SalesOrder', 'buyerEmail', id::text, lower(btrim("buyerEmail")) FROM "SalesOrder"
  UNION ALL SELECT 'SalesOrder', 'buyerAddress', id::text, lower(btrim("buyerAddress")) FROM "SalesOrder"
  UNION ALL SELECT 'SalesOrder', 'buyerTaxNumber', id::text, lower(btrim("buyerTaxNumber")) FROM "SalesOrder"
  UNION ALL SELECT 'CustomerAddress', 'name', id::text, lower(btrim("name")) FROM "CustomerAddress"
  UNION ALL SELECT 'CustomerAddress', 'line1', id::text, lower(btrim("line1")) FROM "CustomerAddress"
) t
WHERE t.v IS NOT NULL AND t.v <> ''
ORDER BY 1, 2, 3;
