-- The category manager (card adf9ee85, task os-kategoria-kezelo): the text below the product list, the header-menu flag and the
-- homepage left-column flag on the Acropora store category tree. Additive; the defaults keep every existing row as it was shown.
ALTER TABLE "StoreCategory" ADD COLUMN "descriptionBottom" TEXT,
ADD COLUMN "showInMenu" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "showOnHomepage" BOOLEAN NOT NULL DEFAULT false;
