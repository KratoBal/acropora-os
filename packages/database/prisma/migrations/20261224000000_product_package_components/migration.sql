-- Package composition becomes OS data (card 808dbbbe): until now it lived only in the UNAS mirror, which freezes
-- when the import goes off.
ALTER TABLE "Product" ADD COLUMN "isPackage" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ProductPackageComponent" (
    "id" TEXT NOT NULL,
    "packageProductId" TEXT NOT NULL,
    "componentVariantId" TEXT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductPackageComponent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProductPackageComponent_packageProductId_componentVariantId_key" ON "ProductPackageComponent"("packageProductId", "componentVariantId");

CREATE INDEX "ProductPackageComponent_componentVariantId_idx" ON "ProductPackageComponent"("componentVariantId");

ALTER TABLE "ProductPackageComponent" ADD CONSTRAINT "ProductPackageComponent_packageProductId_fkey" FOREIGN KEY ("packageProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductPackageComponent" ADD CONSTRAINT "ProductPackageComponent_componentVariantId_fkey" FOREIGN KEY ("componentVariantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A zero quantity would divide the shop's package number by zero.
ALTER TABLE "ProductPackageComponent" ADD CONSTRAINT "ProductPackageComponent_quantity_positive" CHECK ("quantity" > 0);

-- Backfill from the mirror, with the rows the code reads today (`parseUnasPackageComponents`: a row with a blank SKU or a
-- non-positive quantity is ignored).
UPDATE "Product" p
SET "isPackage" = true
FROM "UnasProductSnapshot" s
WHERE s."productId" = p."id" AND s."isPackageProduct";

-- ALL OR NOTHING per package: if any remaining SKU names no variant, the package gets no rows and stays unresolvable,
-- as it is today. A partial list would deduct only part of the package.
WITH listed AS (
    SELECT s."productId" AS product_id,
           btrim(c.value ->> 'sku') AS sku,
           CASE WHEN (c.value ->> 'qty') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' THEN (c.value ->> 'qty')::numeric END AS quantity,
           c.ordinality AS position
    FROM "UnasProductSnapshot" s
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s."packageComponents") = 'array' THEN s."packageComponents" ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS c(value, ordinality)
    WHERE s."isPackageProduct" AND jsonb_typeof(c.value -> 'sku') = 'string'
),
matched AS (
    SELECT listed.product_id, listed.quantity, listed.position, v."id" AS variant_id
    FROM listed
    LEFT JOIN "ProductVariant" v ON v."sku" = listed.sku
    WHERE listed.sku <> '' AND listed.quantity > 0
)
INSERT INTO "ProductPackageComponent" ("id", "packageProductId", "componentVariantId", "quantity", "position", "updatedAt")
SELECT gen_random_uuid()::text, product_id, variant_id, sum(quantity), min(position)::integer, CURRENT_TIMESTAMP
FROM matched
WHERE product_id NOT IN (SELECT product_id FROM matched WHERE variant_id IS NULL)
GROUP BY product_id, variant_id;
