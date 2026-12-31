import "reflect-metadata";

import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import { MissingInvoicesRepository } from "../missing-invoices/missing-invoices.repository.js";
import { MissingInvoicesService } from "../missing-invoices/missing-invoices.service.js";
import { SupplierInvoiceImportService } from "../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { pdfTextLines } from "../purchasing/supplier-invoice-import/pdf-text-lines.js";
import {
  formatFillPlan,
  parseFillArguments,
  selectFillRows,
} from "./supplier-bank-account-fill.js";
import {
  planSupplierFills,
  writeFills,
} from "./supplier-bank-account-fill.loader.js";

/**
 * A HIÁNYZÓ SZÁLLÍTÓI BANKSZÁMLASZÁM KITÖLTÉSE (acrobot 58553, kártya 4900497b; task os-lejaro-bankszamla-potlas-20261120).
 *
 *   pnpm --filter @acropora/api billing:supplier-account-fill                     (száraz, az alap)
 *   pnpm --filter @acropora/api billing:supplier-account-fill -- --apply          (ír)
 *   pnpm --filter @acropora/api billing:supplier-account-fill -- --apply --only hu:12345678,hu:87654321   (csak a megnevezett szállítókra ír: kulcs vagy pontos név; hibás név, vagy nem WRITE ítéletű szállító: nem ír semmit)
 *   pnpm --filter @acropora/api billing:supplier-account-fill -- --undo --ids a,b (visszavon: törli a megnevezett kitöltéseket)
 *
 * ALAPBÓL SZÁRAZ. Az `--apply` CSAK a `SupplierBankAccountFill` táblába ír, szállítónként egy sort, és csak ha a szállítónak nincs számlaszáma (a soraiban, a szállító-törzsben, egy korábbi
 * kitöltésben) ÉS pontosan egy különböző jelölt van a számla PDF-jéből és a korábbi, NAV-számlához párosított terhelésekből együtt. Meglévő számlaszámot SOHA nem ír felül, a számla sorához
 * és a szállító-törzshöz nem nyúl; ellentmondó jelöltnél nem ír, kiírja. A kimenet CSAK darabszám, a számlaszám vége (négy jegy), a forrás és a szállító neve; az `--apply` kiírja a létrejött
 * sorok azonosítóit is (az `--undo --ids` ezeket törli). A lista még NEM használja a kitöltést.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const out = (text: string) => process.stdout.write(text);

  // MINDEN argumentum ismert kell legyen (barracuda, #3458): egy elírt kapcsoló ne jelentsen csendben "nincs --only"-t, mert az --apply ilyenkor a teljes tervet írná
  const args = parseFillArguments(argv);
  if (args.problems.length > 0) {
    process.stderr.write(
      `A parancssor nem értelmezhető, semmi nem íródott:\n${args.problems.map((problem) => `  ${problem}`).join("\n")}\n`,
    );
    return 2;
  }

  if (args.undo) {
    const ids = args.ids ?? [];
    if (ids.length === 0) {
      process.stderr.write("Az --undo-hoz add meg: --ids id1,id2\n");
      return 2;
    }
    const { count } = await prisma.supplierBankAccountFill.deleteMany({
      where: { id: { in: ids } },
    });
    out(`visszavonva: ${count} / ${ids.length} kitöltés\n`);
    return 0;
  }

  const apply = args.apply;
  // a szabállyal párosított terhelések a Hiányzó számlák párosító motorjából (csak olvas; a kézi pár a betöltőben a saját táblából jön)
  const missing = new MissingInvoicesService(
    new MissingInvoicesRepository(),
    new SupplierInvoiceImportService(),
  );
  const rulePaired = await missing.pairedSupplierDebits();
  const plan = await planSupplierFills(
    prisma,
    { lines: (content) => pdfTextLines(content) },
    rulePaired,
  );
  const only = args.only;
  let finalPlan = plan;
  if (only !== null) {
    // `--only a,b`: csak a megnevezett szállítókra ír (acrobot 71049); hibás név, vagy nem írandó szállító: semmi nem íródik
    const selection = selectFillRows(plan, only);
    out(formatFillPlan(selection.plan, apply));
    if (selection.problems.length > 0) {
      process.stderr.write(
        `Az --only nem teljesíthető, semmi nem íródott:\n${selection.problems.map((problem) => `  ${problem}`).join("\n")}\n`,
      );
      return 2;
    }
    finalPlan = selection.plan;
  } else out(formatFillPlan(plan, apply));
  if (!apply) return 0;
  const written = await writeFills(prisma, finalPlan);
  out(
    `\nírva: ${written.created} / ${finalPlan.write} kitöltés; azonosítók (visszavonáshoz): ${written.ids.join(",")}\n`,
  );
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause) => {
      process.stderr.write(`${String(cause)}\n`);
      process.exitCode = 2;
    })
    .finally(() => {
      void prisma.$disconnect();
    });
}
