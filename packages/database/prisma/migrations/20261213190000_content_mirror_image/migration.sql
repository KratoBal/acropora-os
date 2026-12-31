-- The Friss a boltbol row (os-friss-a-boltbol): a mirrored post's image in the OS's own store, and the key of its source.
ALTER TABLE "ContentItem" ADD COLUMN "mirrorImageId" TEXT,
ADD COLUMN "mirrorImageSource" TEXT;
