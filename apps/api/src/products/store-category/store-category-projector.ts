import { MedusaStoreCategoryLinkRepository } from "../../integrations/medusa/medusa-category-link.repository.js";
import {
  medusaClientForProjection,
  storedCredentialProvider,
} from "../../integrations/medusa/medusa-projection.cli.js";
import {
  MedusaStoreCategoryImportService,
  type StoreCategoryImportReport,
} from "../../integrations/medusa/medusa-store-category-import.service.js";
import { ourStoreCategoryTree } from "../../integrations/medusa/medusa-store-category.cli.js";
import type { StoreCategoryProjector } from "./store-category-projection.js";

/** The log line of one run: what was written, what was left for a person, and the storefront cache. */
export function describeStoreCategoryRun(
  report: StoreCategoryImportReport,
): string {
  const left =
    report.conflicts.length +
    report.handleTaken.length +
    report.blockedByConflict.length +
    report.outOfOrderAfter +
    report.switchedOffOrphans.length;
  return (
    `Kategóriafa a webshopba: létrehozva ${report.created + report.relinked}, ` +
    `leképezve ${report.linkedOnly}, átvéve ${report.adopted}, frissítve ${report.updates.length}, sorrend-írás ${report.reranked}, ` +
    `változatlan ${report.unchanged}; emberre vár ${left}; gyorsítótár: ${report.revalidate}`
  );
}

/** The run the command's `--apply` makes, with the stored shop credential, quietly; the trigger logs the line. */
export const storeCategoryProjector: StoreCategoryProjector = async () => {
  const client = await medusaClientForProjection(storedCredentialProvider(), {
    stdout: () => undefined,
    stderr: () => undefined,
  });
  const report = await new MedusaStoreCategoryImportService(
    new MedusaStoreCategoryLinkRepository(),
  ).run(client, await ourStoreCategoryTree(), new Date());
  return describeStoreCategoryRun(report);
};
