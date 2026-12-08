-- The links an erasure request must still revoke (task os-mediatar-eltunt-kepek, PR 3c). Additive.
ALTER TABLE "MediaErasureRequest" ADD COLUMN "linksPending" TEXT[] DEFAULT ARRAY[]::TEXT[];
