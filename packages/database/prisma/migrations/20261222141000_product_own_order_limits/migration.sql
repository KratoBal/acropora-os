-- THE OS'S OWN ORDER LIMITS (acrobot 77810, card 53e6be68): the minimum order quantity and the step, written only by the OS, never by the UNAS
-- sync. The Medusa projection reads them first, field by field, and falls back to the UNAS mirror only when empty. Additive: no data is touched
-- (every product stays as it was, following the mirror), a rollback is dropping the two columns.
ALTER TABLE "Product"
  ADD COLUMN "ownMinimumOrderQuantity" DECIMAL(19,6),
  ADD COLUMN "ownOrderQuantityStep" DECIMAL(19,6);
