import type { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";

export const DRY_RUN_USAGE = `Hasznalat: pos-loyalty-unas-dry-run.cli.js --email <cim> --gross <brutto Ft>

A bolti pont UNAS-irasanak probafuttatasa EGY vevon (c6607f50): kiolvassa a vevo UNAS-egyenleget az e-mail-cim szerint, es kiirja,
mennyi pont jarna a brutto utan, es mit irna (elotte, utana). NEM IR SEMMIT, a kapcsoloktol fuggetlenul, es sort sem hoz letre.
A kimenetben szemelyes adat nincs: a cim nem, csak a UNAS vevo-azonosito es a szamok.
`;

/** A parancs törzse: a paraméterek, a próbafuttatás és a kimenet. Kilépés: 0 rendben, 1 a UNAS hibázott, 2 rossz paraméter. */
export async function runPosLoyaltyUnasDryRun(
  args: readonly string[],
  service: Pick<PosLoyaltyUnasService, "dryRun">,
  out: { stdout: (text: string) => void; stderr: (text: string) => void },
): Promise<number> {
  const value = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const email = value("--email")?.trim();
  const grossText = value("--gross")?.trim();
  const gross = grossText ? Number(grossText) : NaN;
  if (!email || !email.includes("@") || !Number.isFinite(gross) || gross <= 0) {
    out.stderr(DRY_RUN_USAGE);
    return 2;
  }
  try {
    const result = await service.dryRun({ email, basisGross: gross });
    out.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    out.stderr(
      `A UNAS olvasasa nem sikerult: ${typeof code === "string" ? code : error instanceof Error ? error.name : "ismeretlen"}\n`,
    );
    return 1;
  }
}
