import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { prisma } from "@acropora/database";

import {
  fromUnasBlocked,
  storeTreeFromUnas,
  type FromUnasReport,
} from "./store-category-from-unas.js";
import { exitIfUnasImportOff } from "../../imports/unas/unas-import-switch.js";

/**
 * THE STORE TREE FROM THE UNAS TREE, AS A LOAD FILE (category manager slice 4, card adf9ee85). It READS the database and WRITES A FILE:
 * no row changes here. The file goes to the existing loader, plan first, then `--apply`:
 *
 *     node dist/products/store-category/store-category-from-unas.cli.js <fajl.json>
 *     node dist/products/store-category/store-category-load.cli.js <fajl.json>            # plan, no write
 *     node dist/products/store-category/store-category-load.cli.js <fajl.json> --apply    # the write
 *
 * Incremental: only the UNAS categories without a mapping and the products without a store category go into the file (on the first
 * run: everything), see `store-category-from-unas.ts`. A slug conflict or a duplicate: the file is NOT written, exit 1.
 */
export interface FromUnasDb {
  category: {
    findMany(
      args: unknown,
    ): Promise<{ id: string; name: string; parentId: string | null }[]>;
  };
  productCategory: {
    findMany(args: unknown): Promise<
      {
        productId: string;
        categoryId: string;
        isPrimary: boolean;
        sortOrder: number | null;
      }[]
    >;
  };
  productVariant: {
    findMany(args: unknown): Promise<{ productId: string; sku: string }[]>;
  };
  unasCategoryMapping: {
    findMany(
      args: unknown,
    ): Promise<
      { unasCategoryId: string; storeCategory: { slug: string } | null }[]
    >;
  };
  storeCategory: { findMany(args: unknown): Promise<{ slug: string }[]> };
  storeCategoryProduct: {
    findMany(args: unknown): Promise<{ productId: string }[]>;
  };
}

export function describeFromUnas(report: FromUnasReport): string {
  const lines = [
    `UJ BOLTI KATEGORIA: ${report.newCategories}`,
    `UJ TERMEK-BESOROLAS: ${report.newProducts}`,
    `KIMARADT TERMEK: cikkszam nelkul ${report.productsWithoutSku}, minden UNAS-kategoriaja szandekosan leképezetlen ${report.productsWithoutStoreCategory}`,
    // barracuda 71725: a by-design gap, said by number, so a UNAS move that the shop does not follow is not a surprise
    `${report.keptWithNewUnasCategory} termek uj UNAS-kategoriat kapott, a bolti besorolasa nem valtozott (a bolti fa az OS-e; a kezeloben sorold at, ha kell)`,
  ];
  if (report.primaryShifted.length) {
    // barracuda 71725: the list to look at before the live run; every row, a long list is still the list
    lines.push(
      `ELSODLEGES ATCSUSZOTT (${report.primaryShifted.length} termek): a UNAS-elsodleges kategoria szandekosan leképezetlen, az elsodleges a kovetkezo lett:`,
    );
    for (const p of report.primaryShifted)
      lines.push(`  ${p.sku}: UNAS ${p.unasPrimaryId} -> ${p.storePrimary}`);
  }
  if (report.emptySlugs.length)
    lines.push(
      `SLUG NELKULI NEV (kimaradt): ${report.emptySlugs.map((n) => JSON.stringify(n)).join(", ")}`,
    );
  if (report.duplicateSlugs.length)
    lines.push(
      `UTKOZES: ket uj kategoria ugyanazt a slugot kapna: ${report.duplicateSlugs.join(", ")}`,
    );
  if (report.conflicts.length)
    lines.push(
      `UTKOZES: a slug mar egy masik bolti kategoriae: ${report.conflicts.map((c) => `${c.slug} (UNAS ${c.unasCategoryId})`).join(", ")}`,
    );
  return `${lines.join("\n")}\n`;
}

export async function main(
  args: string[],
  out: { stdout(value: string): void; stderr(value: string): void } = {
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
  },
  db: FromUnasDb = prisma as unknown as FromUnasDb,
  write: (path: string, content: string) => Promise<void> = (path, content) =>
    writeFile(path, content, "utf8"),
): Promise<number> {
  const [path, ...tobb] = args;
  if (!path || tobb.length > 0 || path.startsWith("--")) {
    out.stderr("Használat: store-category-from-unas <kimeneti-fajl.json>\n");
    return 1;
  }
  const [categories, links, variants, mappings, storeCategories, assigned] =
    await Promise.all([
      db.category.findMany({
        select: { id: true, name: true, parentId: true },
      }),
      db.productCategory.findMany({
        select: {
          productId: true,
          categoryId: true,
          isPrimary: true,
          sortOrder: true,
        },
      }),
      // the oldest variant's SKU per product: a stable choice the loader can find
      db.productVariant.findMany({
        select: { productId: true, sku: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      db.unasCategoryMapping.findMany({
        select: {
          unasCategoryId: true,
          storeCategory: { select: { slug: true } },
        },
      }),
      db.storeCategory.findMany({ select: { slug: true } }),
      db.storeCategoryProduct.findMany({
        select: { productId: true },
        distinct: ["productId"],
      }),
    ]);
  const skuByProduct = new Map<string, string>();
  for (const v of variants)
    if (v.sku && !skuByProduct.has(v.productId))
      skuByProduct.set(v.productId, v.sku);
  const { file, report } = storeTreeFromUnas({
    categories,
    links,
    skuByProduct,
    mapped: new Map(
      mappings.map((m) => [m.unasCategoryId, m.storeCategory?.slug ?? null]),
    ),
    existingSlugs: new Set(storeCategories.map((s) => s.slug)),
    productsWithStoreCategory: new Set(assigned.map((a) => a.productId)),
  });
  out.stdout(describeFromUnas(report));
  if (fromUnasBlocked(report)) {
    out.stderr(
      "A fajl NEM irodott ki: az utkozest elobb a kategoria-kezeloben kell feloldani (slug-csere vagy leképezés).\n",
    );
    return 1;
  }
  await write(path, `${JSON.stringify(file, null, 2)}\n`);
  out.stdout(
    `KIIRVA: ${path}. Kovetkezo lepes (terv, nem ir): store-category-load.cli.js ${path} ; utana ugyanez --apply-jal.\n`,
  );
  return 0;
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  exitIfUnasImportOff();
  main(process.argv.slice(2))
    .then(async (code) => {
      await prisma.$disconnect();
      process.exit(code);
    })
    .catch(async (error) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : "Ismeretlen hiba."}\n`,
      );
      await prisma.$disconnect();
      process.exit(1);
    });
}
