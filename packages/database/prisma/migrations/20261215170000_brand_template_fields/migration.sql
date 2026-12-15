-- THE BRAND PAGE TEMPLATE'S FIELDS (card 15b5ad54; Picasso's plan, acrobot 73935/74073). All nullable except the tile switch (on by default), so every existing
-- brand stays valid and keeps its page as it is. Additive only: no data is touched, a rollback is dropping the columns.
ALTER TABLE "Brand"
  ADD COLUMN "accentColor" TEXT,
  ADD COLUMN "heroImageUrl" TEXT,
  ADD COLUMN "heroImageMobileUrl" TEXT,
  ADD COLUMN "tagline" TEXT,
  ADD COLUMN "facts" JSONB,
  ADD COLUMN "gallery" JSONB,
  ADD COLUMN "categoryImages" JSONB,
  ADD COLUMN "showTileSection" BOOLEAN NOT NULL DEFAULT true;
