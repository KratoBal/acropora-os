import { runPricingCommand } from "./medusa-pricing.cli.js";
import { runProjectionCli } from "./medusa-projection.runner.js";

/** Skip the price run after the product projection (by hand, when only the product's data should go). */
export const PRODUCT_ONLY_FLAG = "--csak-termek";

type Out = { stdout(value: string): void; stderr(value: string): void };
type Runner = (args: string[], out: Out) => Promise<number>;

/**
 * THE MANUAL `medusa:project`: THE PRODUCT, THEN ITS PRICE, AS THE SCHEDULER DOES (card f368acfc, K11, barracuda 77287).
 *
 * The product projection marks the product projected (the link's `lastSyncedAt`), and the scheduler takes a product again only
 * when something changed after that. It never writes prices: the price and the sale price list go by the pricing projection. A
 * manual product-only run therefore left a removed own sale's price list in the shop and took the product off the scheduler's
 * queue (measured on the test shop 2026-12-21: the 2 990 sale stayed after the sale was removed, until a new sale event).
 *
 * So the command runs the pricing projection on the same arguments after the product projection, as one round of the scheduler
 * does. `--csak-termek` keeps the old product-only run; `--forget-link` (a link removal) has no price to send. The exit code is the
 * worse of the two.
 */
export async function runProjectCommand(
  args: string[],
  out: Out = {
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
  },
  runners: { projection: Runner; pricing: Runner } = {
    projection: (a, o) => runProjectionCli(a, o),
    pricing: (a, o) => runPricingCommand(a, o),
  },
): Promise<number> {
  const productOnly = args.includes(PRODUCT_ONLY_FLAG);
  const rest = args.filter((arg) => arg !== PRODUCT_ONLY_FLAG);
  const projection = await runners.projection(rest, out);
  if (productOnly || rest.includes("--forget-link")) {
    if (productOnly)
      out.stdout(
        "Az ár NEM ment ki (--csak-termek): egy akció-változás csak a medusa:pricing paranccsal vagy az ütemező következő körével jut a boltba.\n",
      );
    return projection;
  }
  out.stdout("Az ár-vetítés ugyanezekre a termékekre (medusa:pricing):\n");
  const pricing = await runners.pricing(rest, out);
  return Math.max(projection, pricing);
}
