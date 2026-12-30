-- Card 448a20e7: a reading that waits for a person may carry the day its mail arrived as the invoice's issue date ("PAIRING"). The reader does not
-- write that any more; the ones already stored are emptied here, so that nobody approves them unseen. Approved rows are not touched.
UPDATE "IncomingDocumentReading" AS r
SET "issueDate" = NULL,
    "sources" = r."sources" - 'issueDate',
    "warnings" = CASE WHEN jsonb_typeof(r."warnings") = 'array' THEN r."warnings" ELSE '[]'::jsonb END
      || to_jsonb('A számla kelte nem olvasható a PDF-ből (a levél ' || to_char(r."issueDate", 'YYYY-MM-DD') || ' napján érkezett, ez nem a kelt): írd be a számláról.'),
    "updatedAt" = CURRENT_TIMESTAMP
FROM "IncomingSupplierDocument" AS d
WHERE d."id" = r."documentId"
  AND r."state" = 'TO_REVIEW'
  AND r."sources"->>'issueDate' = 'PAIRING'
  AND r."issueDate" IN (d."receivedAt"::date, d."createdAt"::date);
