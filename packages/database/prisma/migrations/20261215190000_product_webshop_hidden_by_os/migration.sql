-- THE OS'S OWN "HIDE FROM THE WEB SHOP" OVERRIDE (task os-webshop-kategoria-felulir, acrobot 74679). `webshopSellable` of a UNAS-owned product is recomputed from UNAS after every sync, so a manual
-- value there does not last; this column is written only by the OS, never by the sync or the recompute. Additive: no data is touched (every product stays as it was), a rollback is dropping the column.
ALTER TABLE "Product"
  ADD COLUMN "webshopHiddenByOs" BOOLEAN NOT NULL DEFAULT false;
