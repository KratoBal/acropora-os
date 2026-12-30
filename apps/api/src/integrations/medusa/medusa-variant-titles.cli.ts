import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  MedusaConfigurationError,
  type MedusaAdminClient,
} from "./medusa-admin.client.js";
import { MedusaConnectionError } from "./medusa-connection.types.js";
import { isOnlyDefaultOption } from "./medusa-default-variant.js";
import {
  describeCredentialFailure,
  medusaClientForProjection,
  storedCredentialProvider,
} from "./medusa-projection.credentials.js";

/**
 * THE DEFAULT VARIANTS' NAMES, BROUGHT IN STEP WITH THEIR PRODUCTS', ONCE (card d39c4bd0).
 *
 * The projector keeps them in step from now on, but a code change makes no product due, so the names that are already
 * stale would stay. Without `--apply` this only LISTS what it would rename and writes nothing. It changes variant names
 * only, never a product and never an order.
 */
export async function runVariantTitles(
  apply: boolean,
  client: Pick<
    MedusaAdminClient,
    "listProductVariantNames" | "updateVariantTitle"
  >,
  out: { stdout(value: string): void; stderr(value: string): void },
  pageSize = 100,
): Promise<number> {
  let offset = 0;
  let total = 0;
  const stale: {
    productId: string;
    variantId: string;
    from: string | null;
    to: string;
  }[] = [];
  for (;;) {
    const page = await client.listProductVariantNames(offset, pageSize);
    total = page.count;
    for (const product of page.products) {
      const [variant, ...more] = product.variants ?? [];
      if (!variant || more.length || !isOnlyDefaultOption(product.options))
        continue;
      if (variant.title !== product.title)
        stale.push({
          productId: product.id,
          variantId: variant.id,
          from: variant.title,
          to: product.title,
        });
    }
    offset += page.products.length;
    if (page.products.length === 0 || offset >= page.count) break;
  }
  for (const s of stale)
    out.stdout(`${s.productId}: "${s.from ?? ""}" -> "${s.to}"\n`);
  out.stdout(
    `${total} termék a boltban; átírandó változatnév: ${stale.length}\n`,
  );
  if (!apply) {
    out.stdout("Ez a futás semmit nem írt. Az átíráshoz: --apply\n");
    return 0;
  }
  let failed = 0;
  for (const s of stale) {
    try {
      await client.updateVariantTitle(s.productId, s.variantId, s.to);
    } catch (error) {
      failed += 1;
      out.stderr(
        `${s.productId}: HIBA: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  out.stdout(`átírva: ${stale.length - failed}, hiba: ${failed}\n`);
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const out = {
    stdout: (value: string) => void process.stdout.write(value),
    stderr: (value: string) => void process.stderr.write(value),
  };
  let code = 1;
  try {
    code = await runVariantTitles(
      process.argv.includes("--apply"),
      await medusaClientForProjection(storedCredentialProvider(), out),
      out,
    );
  } catch (error) {
    if (error instanceof MedusaConnectionError)
      out.stderr(`${describeCredentialFailure(error)}\n`);
    else if (error instanceof MedusaConfigurationError)
      out.stderr(`${error.message}\n`);
    else throw error;
  }
  await prisma.$disconnect();
  process.exit(code);
}
