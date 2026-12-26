-- THE LONG DESCRIPTION OF THE PRODUCTS THE UNAS SYNC NEVER CAME BACK TO (card 388088ee).
--
-- "Product"."descriptionLong" was born on 2026-09-04 (#490) and only the sync fills it, and only for a product that CHANGED in the
-- old shop. Measured on the live database on 2026-12-26: 245 products have the text in the mirror ("UnasProductSnapshot") and an
-- empty field of their own. The new shop's page is built from the product's own field, so that text is missing there. After the
-- catalogue take-over the mirror no longer feeds the product, so this has to run before it.
--
-- ONLY AN EMPTY FIELD IS FILLED, nothing is overwritten. The set can only shrink until this runs: the sync writes the mirror and the
-- product's field in one transaction, so a product whose text changes meanwhile has a filled field and is not touched here.
-- The mirror is not modified, and nothing goes towards UNAS (the only outgoing call is setStock, fed by stock movements).
--
-- All 245 texts were checked before writing this (links, pictures, prices, and the sizes and model names against the product's own name
-- and short description; the suspicious ones read in full). WHAT DOES NOT COME ACROSS:
--   * the 16 products listed below, by id, each with its reason (the id is the live database's);
--   * a text without any word in it (3 products: empty markup);
--   * pictures loaded from someone else's server (14 products; manufacturers, another shop, the old platform). The five pictures the
--     projection serves from our own copies (medusa-description-images.ts) stay. YouTube frames stay: the shop asks before loading;
--   * the sentence that quotes a price per coral head (5 products): a price in a text is never updated;
--   * the pack size on two sea salts (it says 20 kg in a box on the 25 kg one and on the bag), and one broken link (its text stays).
--
-- "updatedAt" moves so that the shop projection picks the products up. It is written in UTC, as Prisma does.
WITH "cleaned" AS (
  SELECT
    s."productId",
    regexp_replace(
      regexp_replace(
        regexp_replace(
          CASE
            WHEN s."productId" IN (
              'cms0qh65p08sfli06mkoaog4o', -- Fauna Marin Professional Sea Salt 25 kg
              'cms0qh0vt03dgli06i2vde5ww' -- Fauna Marin Professional Sea Salt, bag
            )
            THEN replace(s."descriptionLong", '<p>Kiszerelés: 20 kg kartondobozban - víz és páraálló</p>', '')
            ELSE s."descriptionLong"
          END,
          '<img\M(?![^>]*\ssrc="https?://shop\.unas\.hu/shop_ordered/47679/pic/(?:catalog-07\.jpeg|catalog-08\.jpeg|maxspect-rsx_2\.jpeg|maxspect\.png|r5-highlight-1\.jpeg)")[^>]*\ssrc="(?:https?:)?//[^>]*>',
          '', 'gi'
        ),
        'Fragjeink \d+ ?Ft/fej-es áron elérhetőek\.\s*(?:<br\s*/?>\s*)*',
        '', 'g'
      ),
      '<a href="FLIPPER DEEP SEE MAX[^>]*>([^<]*)</a>',
      '\1', 'g'
    ) AS "text"
  FROM "UnasProductSnapshot" s
  WHERE s."descriptionLong" IS NOT NULL
    AND s."productId" NOT IN (
      -- the text is laid out with the manufacturer's icons and links, and says nothing without them
      'cms0qh80x0aodli06wim3z645', -- ATI Nutrition N 500ml
      'cms0qh81b0aopli06ti521rfq', -- ATI Nutrition P 500ml
      'cms0qh81y0apdli06xfs77jm0', -- ATI Nutrition C 500ml
      'cms0qh81o0ap1li069brdp6p4', -- ATI Nutrition C 2000ml
      -- the text contradicts the product's own name or its short description
      'cms0qgy0700rqli06wwirqhvc', -- drain grate 25 mm: "30 mm"
      'cms0qh7xo0akzli067820ve35', -- drain grate 32 mm: "30 mm"
      'cms0qh26t04kzli06t4mz1wjj', -- drain grate 50 mm: "40 mm"
      'cms0qh7nq0ab0li06n42yz1ot', -- Aquili Bacterium Plus, 20 capsules: "12 capsules"
      'cms0qh7sm0afkli06k1w5jipj', -- Grotech Coral Fix Classic: the text of the 5 minute Quick Fix
      'cms0qhda80fijli06goi9dvrq', -- Maxspect RSX 50 W: "RSX 100W"
      'cms0qhfbf0hjpli06mvslnkjj', -- Mag-Float Large: 20 mm glass, the short one says 16 mm
      -- the short description already says the same, almost word for word
      'cms0qgzff01zkli065z6bq7sn', -- Modern Reef Reef Elixir 60 ml
      'cms0qgzf001z8li060j0vrxcz', -- Modern Reef Reef Elixir 120 ml
      'cms0qh6n309bali062gp61t3o', -- Mag-Float Small
      'cms0qhfae0hipli06jigm0w1l', -- Mag-Float Mini
      'cms0qgz9c01trli06v4c5pudw' -- Polyplab Reef Primer 180 g
    )
)
UPDATE "Product" p
SET
  "descriptionLong" = c."text",
  "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "cleaned" c
WHERE p."id" = c."productId"
  AND coalesce(p."descriptionLong", '') !~ '\S'
  -- the same question the projection asks (descriptionTextContent): is there a word left without the markup?
  AND regexp_replace(replace(regexp_replace(c."text", '<[^>]+>', '', 'g'), chr(160), ''), '&nbsp;|\s', '', 'g') <> '';
