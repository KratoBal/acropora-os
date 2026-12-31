-- Product.stockTracked: whether the product's sale moves stock (the OS "New product" form, acrobot 70958).
-- Additive, default true: every product that exists today stays stock-tracked, nothing is rewritten.
ALTER TABLE "Product" ADD COLUMN "stockTracked" BOOLEAN NOT NULL DEFAULT true;
