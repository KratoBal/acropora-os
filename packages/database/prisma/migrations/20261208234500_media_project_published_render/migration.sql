-- MEDIATAR VIDEO PROJECTS, slice 3 (task mediatar-projektek-s3): the render marked as the published one, an Immich asset id. Additive: one
-- nullable column on a table that is a few hours old; no row is changed.
ALTER TABLE "MediaProject" ADD COLUMN "publishedRenderAssetId" TEXT;
