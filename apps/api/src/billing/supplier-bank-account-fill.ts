import type { SupplierAccountFillPlanResponse } from "@acropora/types";

/**
 * A HIÁNYZÓ SZÁLLÍTÓI BANKSZÁMLASZÁM KITÖLTÉSÉNEK DÖNTÉSE (acrobot 58553, kártya 4900497b; Lejáró számlák). TISZTA FÜGGVÉNY: az adatbázishoz nem nyúl, a betöltő (`...fill.loader.ts`)
 * adja a szállítónkénti bemenetet, a parancs (`...fill.cli.ts`) csak bekötés.
 *
 * SZABÁLY, SZÁLLÍTÓNKÉNT (nem soronként: a számlaszám a szállítóé):
 *   1. HA A SZÁLLÍTÓNAK MÁR VAN SZÁMLASZÁMA (bármelyik során, a szállító-törzsben vagy egy korábbi kitöltésben), NEM ÍR. Meglévő számlaszámot soha nem ír felül, és ha a szállító saját
 *      számlaszámai ellentmondanak egymásnak, azt sem oldja fel: az az ő adata, nem a miénk;
 *   2. különben a PDF-ből olvasott és a korábbi (NAV-számlához párosított) terhelés partner-számlaszámai EGYÜTT számítanak: pontosan EGY különböző (normalizált) számlaszám = ÍR (ugyanaz a szám
 *      több számláról vagy több forrásból is egynek számít); több különböző = ELLENTMOND, nem ír, kiírja a darabszámot; nulla = nincs adat;
 *   3. a forrás a PDF, ha a PDF is adta azt a számot, különben a terhelés;
 *   4. DE NEM ÍR, csak jelent (HOLD), ha a találat gyenge (barracuda, #2796 review; tartós írás, és a szám egy utalási jegyzékbe kerül):
 *      - NAME_KEY: a szállítót csak a NEVE azonosítja (nincs adószáma). Két különböző cég azonos névvel (vagy egy külföldi és egy hazai, a névben jogi forma nélkül) egy szállítónak
 *        számítana, és az egyik PDF-ének számlaszáma a másik sorait is kitöltené, ellentmondás nélkül (csak egy jelölt jön ki). Addig nem íródik, amíg nincs második, független
 *        jel (adószám a PDF-ben, vagy NAV-párosított terhelés): ma ilyen jelet a döntés nem kap, tehát a név-kulcsú szállító kézzel dönt;
 *      - SINGLE_DEBIT: a számlaszámot egyetlen banki terhelés adja, PDF nélkül. Ha egyszer rossz számlára utaltunk (és visszajött), az kitöltésként visszakerülne; a PDF ellentmondása
 *        ezt megfogná, PDF nélkül nem. Legalább KÉT különböző terhelés kell, vagy a PDF is egyezik.
 * A számlaszám minden jelöltje a `supplier-bank-account-text.ts` szabályait (alak, ellenőrző összeg, címke) és a banki terhelés ellenőrzését (`accountFromBankText`) kiállta.
 */
export type FillSource = "INVOICE_PDF" | "PAIRED_DEBIT";

/**
 * HONNAN JÖTT A JELÖLT (a száraz terv kiírja szállítónként): a számla PDF-je, KÉZI pár (a `BankTransactionMatch` tábla) vagy SZABÁLY-pár (a párosító motor eredménye). A `debit` listában a
 * hiányzó érték kézi párnak számít (a korábbi betöltő csak a kézi táblát olvasta).
 */
export type FillEvidenceVia = "PDF" | "MANUAL_PAIR" | "RULE_PAIR";

export interface FillEvidence {
  /** normalizált számlaszám */
  readonly account: string;
  /** a PDF-dokumentum vagy a banki terhelés azonosítója */
  readonly evidenceId: string;
  readonly via?: FillEvidenceVia;
}

export interface FillSupplierInput {
  readonly key: string;
  readonly name: string;
  readonly taxNumber: string | null;
  readonly euTaxNumber: string | null;
  /** a szállító MÁR meglévő számlaszámai (a soraiból, a törzsből, a korábbi kitöltésből), normalizálva; üres szöveg nem számít */
  readonly existing: readonly string[];
  /** a számlaszám nélküli sorok száma (a riporthoz) */
  readonly targetRows: number;
  readonly pdf: readonly FillEvidence[];
  readonly debit: readonly FillEvidence[];
}

export type FillVerdict =
  | {
      readonly state: "WRITE";
      readonly account: string;
      readonly source: FillSource;
      readonly evidenceIds: readonly string[];
    }
  | {
      /** egy jelölt van, de gyenge: a riport kimondja, az `--apply` NEM írja (`NAME_KEY`: csak név azonosítja a szállítót; `SINGLE_DEBIT`: egyetlen terhelés, PDF nélkül) */
      readonly state: "HOLD";
      /** `NOT_NAMED`: az `--only` kapcsoló nem nevezte meg a szállítót (acrobot 71049): a jelölt jó, de ezen a futáson nem íródik */
      readonly reason: "NAME_KEY" | "SINGLE_DEBIT" | "NOT_NAMED";
      readonly account: string;
      readonly source: FillSource;
      readonly evidenceIds: readonly string[];
    }
  | { readonly state: "HAS_ACCOUNT"; readonly distinct: number }
  | { readonly state: "CONFLICT"; readonly count: number }
  | { readonly state: "NONE" };

export function decideFill(input: FillSupplierInput): FillVerdict {
  const existing = new Set(input.existing.filter((account) => account !== ""));
  if (existing.size > 0)
    return { state: "HAS_ACCOUNT", distinct: existing.size };
  const distinct = new Set([
    ...input.pdf.map((e) => e.account),
    ...input.debit.map((e) => e.account),
  ]);
  if (distinct.size > 1) return { state: "CONFLICT", count: distinct.size };
  if (distinct.size === 0) return { state: "NONE" };
  const account = [...distinct][0]!;
  const fromPdf = input.pdf.filter((e) => e.account === account);
  const fromDebit = input.debit.filter((e) => e.account === account);
  const source: FillSource =
    fromPdf.length > 0 ? "INVOICE_PDF" : "PAIRED_DEBIT";
  const evidenceIds = [
    ...new Set([...fromPdf, ...fromDebit].map((e) => e.evidenceId)),
  ];
  const reason: "NAME_KEY" | "SINGLE_DEBIT" | null = input.key.startsWith(
    "name:",
  )
    ? "NAME_KEY"
    : fromPdf.length === 0 &&
        new Set(fromDebit.map((e) => e.evidenceId)).size < 2
      ? "SINGLE_DEBIT"
      : null;
  if (reason) return { state: "HOLD", reason, account, source, evidenceIds };
  return { state: "WRITE", account, source, evidenceIds };
}

export interface FillPlanRow {
  readonly supplier: FillSupplierInput;
  readonly verdict: FillVerdict;
}

export interface FillPlan {
  readonly rows: readonly FillPlanRow[];
  readonly write: number;
  /** egy gyenge jelölt van: jelentve, de nem írva */
  readonly hold: number;
  readonly hasAccount: number;
  readonly conflict: number;
  readonly none: number;
  /** a kitöltés után hány számlaszám nélküli sor kapna számlaszámot a listán */
  readonly rowsFilled: number;
}

export function planFills(suppliers: readonly FillSupplierInput[]): FillPlan {
  return planFromRows(
    suppliers.map((supplier) => ({
      supplier,
      verdict: decideFill(supplier),
    })),
  );
}

function planFromRows(rows: readonly FillPlanRow[]): FillPlan {
  const count = (state: FillVerdict["state"]) =>
    rows.filter((row) => row.verdict.state === state).length;
  return {
    rows,
    write: count("WRITE"),
    hold: count("HOLD"),
    hasAccount: count("HAS_ACCOUNT"),
    conflict: count("CONFLICT"),
    none: count("NONE"),
    rowsFilled: rows
      .filter((row) => row.verdict.state === "WRITE")
      .reduce((sum, row) => sum + row.supplier.targetRows, 0),
  };
}

/**
 * A PARANCSSOR, ISMERETLEN ARGUMENTUM NÉLKÜL (barracuda, #3458): az éles `--apply` kézzel begépelt paranccsal megy, és egy elírt kapcsoló (`--onyl`, `-only`, `--only=...` régi alakban) csendben
 * "nincs --only"-t jelentene, vagyis az `--apply` a TELJES tervet írná, a nem megnevezettel együtt. Ezért MINDEN argumentum ismert kell legyen, különben a hívó kilép, és semmi nem íródik.
 * Ismert: `--apply`, `--undo`, `--ids <érték>`, `--only <érték>` (az `--ids=érték` és `--only=érték` alak is), és a magányos `--` (a csomagkezelő átadó jele).
 * `--only` és `--ids` értéke nem kezdődhet kötőjellel (a következő kapcsoló az érték helyén hiányzó érték); `--apply` és `--undo` együtt nem áll; az `--only` az `--undo`-hoz nem tartozik.
 */
export interface FillArguments {
  apply: boolean;
  undo: boolean;
  ids: string[] | null;
  only: string[] | null;
  problems: string[];
}

export function parseFillArguments(argv: readonly string[]): FillArguments {
  const result: FillArguments = {
    apply: false,
    undo: false,
    ids: null,
    only: null,
    problems: [],
  };
  const list = (value: string) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
  for (let at = 0; at < argv.length; at += 1) {
    const argument = argv[at]!;
    if (argument === "--") continue;
    if (argument === "--apply") {
      result.apply = true;
      continue;
    }
    if (argument === "--undo") {
      result.undo = true;
      continue;
    }
    const equals = argument.indexOf("=");
    const name = equals > 0 ? argument.slice(0, equals) : argument;
    if (name === "--only" || name === "--ids") {
      let value: string;
      if (equals > 0) value = argument.slice(equals + 1);
      else {
        const next = argv[at + 1];
        if (next === undefined || next.startsWith("-")) value = "";
        else {
          value = next;
          at += 1;
        }
      }
      const values = list(value);
      if (values.length === 0)
        result.problems.push(`A(z) ${name} után legalább egy érték kell.`);
      if (name === "--only") result.only = values;
      else result.ids = values;
      continue;
    }
    result.problems.push(`Ismeretlen argumentum: ${argument}`);
  }
  if (result.apply && result.undo)
    result.problems.push("Az --apply és az --undo együtt nem adható meg.");
  if (result.undo && result.only !== null)
    result.problems.push("Az --only az --undo-hoz nem tartozik.");
  if (!result.undo && result.ids !== null)
    result.problems.push("Az --ids csak az --undo-val adható meg.");
  return result;
}

/**
 * AZ `--only` KAPCSOLÓ (acrobot 71049, kártya 4900497b): CSAK a megnevezett szállítókra ír az `--apply`; a többi WRITE-jelölt `HOLD`/`NOT_NAMED` lesz (a terv kiírja, de nem íródik). A név a szállító
 * kulcsa (`hu:12345678`, a terv sorában kiírva) vagy pontos neve, kisbetűre egyeztetve. A KAPCSOLÓ NEM ENGED TÖBBET, MINT A TERV: egy megnevezett szállító, aki nincs a tervben, többértelmű
 * (két szállítóra illik), vagy nem WRITE ítéletű (van számlaszáma, ellentmond, nincs adat, gyenge jelölt), `problems`-be kerül, és a hívó semmit nem ír (a hibás név ne csendben maradjon ki).
 */
export function selectFillRows(
  plan: FillPlan,
  only: readonly string[],
): { plan: FillPlan; problems: string[] } {
  const named = only
    .map((token) => token.trim())
    .filter((token) => token !== "");
  const problems: string[] = [];
  if (named.length === 0)
    return { plan, problems: ["Az --only után legalább egy szállító kell."] };
  const picked = new Set<FillPlanRow>();
  for (const token of named) {
    const wanted = token.toLowerCase();
    const matches = plan.rows.filter(
      (row) =>
        row.supplier.key.toLowerCase() === wanted ||
        row.supplier.name.trim().toLowerCase() === wanted,
    );
    if (matches.length === 0) {
      problems.push(`nincs ilyen szállító a tervben: ${token}`);
      continue;
    }
    if (matches.length > 1) {
      problems.push(
        `több szállítóra illik: ${token} (használd a kulcsot: ${matches.map((row) => row.supplier.key).join(", ")})`,
      );
      continue;
    }
    const row = matches[0]!;
    if (row.verdict.state !== "WRITE") {
      problems.push(
        `${token}: nem írandó (${row.verdict.state}), ezért az --only nem írhatja`,
      );
      continue;
    }
    picked.add(row);
  }
  const rows = plan.rows.map((row): FillPlanRow => {
    const verdict = row.verdict;
    if (verdict.state !== "WRITE" || picked.has(row)) return row;
    return {
      supplier: row.supplier,
      verdict: {
        state: "HOLD",
        reason: "NOT_NAMED",
        account: verdict.account,
        source: verdict.source,
        evidenceIds: verdict.evidenceIds,
      },
    };
  });
  return { plan: planFromRows(rows), problems };
}

const last4 = (account: string) => account.slice(-4);

/**
 * A JELÖLT FORRÁSAI ÉS EGYÉRTELMŰSÉGE SZÁLLÍTÓNKÉNT (acrobot 70834): hány bizonyíték jött PDF-ből, kézi párból és szabály-párból, és hány KÜLÖNBÖZŐ számlaszámot adnak együtt. Csak darabszám,
 * számlaszám nem. A „már van számlaszáma” szállítónál nincs mit egyértelműsíteni, ott semmi nem íródik ki.
 */
function evidenceCounts(supplier: FillSupplierInput) {
  const rule = supplier.debit.filter((e) => e.via === "RULE_PAIR").length;
  return {
    pdf: supplier.pdf.length,
    manualPair: supplier.debit.length - rule,
    rulePair: rule,
    distinctAccounts: new Set([
      ...supplier.pdf.map((e) => e.account),
      ...supplier.debit.map((e) => e.account),
    ]).size,
  };
}

function evidenceNote(
  supplier: FillSupplierInput,
  verdict: FillVerdict,
): string {
  if (verdict.state === "HAS_ACCOUNT") return "";
  const { pdf, manualPair, rulePair, distinctAccounts } =
    evidenceCounts(supplier);
  if (pdf + rulePair + manualPair === 0) return " | források: nincs";
  return ` | források: PDF ${pdf}, kézi pár ${manualPair}, szabály-pár ${rulePair}; ${distinctAccounts === 1 ? "egyértelmű (1 számlaszám)" : `NEM egyértelmű (${distinctAccounts} különböző számlaszám)`}`;
}

/**
 * A SZÁRAZ TERV JSON-BAN (a csak olvasó végponthoz, acrobot 70877): ugyanaz az ítélet és ugyanaz a forrás-számlálás, mint a szöveges riportban. A számlaszámból csak az utolsó négy jegy, a bizonyítékok
 * azonosítói és a PDF-ek szövege nem kerül ki.
 */
export function fillPlanReport(
  plan: FillPlan,
): SupplierAccountFillPlanResponse {
  return {
    suppliers: plan.rows.length,
    write: plan.write,
    hold: plan.hold,
    hasAccount: plan.hasAccount,
    conflict: plan.conflict,
    none: plan.none,
    rowsFilled: plan.rowsFilled,
    rows: plan.rows.map(({ supplier, verdict }) => {
      const kind = supplier.key.split(":")[0];
      const candidate =
        verdict.state === "WRITE" || verdict.state === "HOLD" ? verdict : null;
      return {
        supplierName: supplier.name,
        keyKind: kind === "hu" || kind === "eu" ? kind : "name",
        targetRows: supplier.targetRows,
        state: verdict.state,
        holdReason: verdict.state === "HOLD" ? verdict.reason : null,
        supplierKey: supplier.key,
        candidateSource: candidate ? candidate.source : null,
        candidateLast4: candidate ? last4(candidate.account) : null,
        existingDistinct:
          verdict.state === "HAS_ACCOUNT" ? verdict.distinct : null,
        conflictDistinct: verdict.state === "CONFLICT" ? verdict.count : null,
        evidence: evidenceCounts(supplier),
      };
    }),
  };
}

/** A riport: a számlaszámból csak a vége, a szállító neve és a kulcs fajtája szerepel. */
export function formatFillPlan(plan: FillPlan, applied: boolean): string {
  const out = [
    `${applied ? "ÉLES" : "SZÁRAZ"} szállítói bankszámlaszám kitöltés${applied ? "" : " (semmi nem íródott)"}`,
    `szállító: ${plan.rows.length}; ír: ${plan.write} (ennyi szállítónál ${plan.rowsFilled} számlaszám nélküli sor kapna számlaszámot); tartva, kézzel (gyenge jelölt, NEM ír): ${plan.hold}; már van számlaszáma: ${plan.hasAccount}; ellentmond: ${plan.conflict}; nincs adat: ${plan.none}`,
    "",
  ];
  for (const { supplier, verdict } of plan.rows) {
    const text =
      verdict.state === "WRITE"
        ? `ÍR ...${last4(verdict.account)} ${verdict.source} (bizonyíték: ${verdict.evidenceIds.length})`
        : verdict.state === "HOLD"
          ? verdict.reason === "NOT_NAMED"
            ? `ÍRNA ...${last4(verdict.account)} ${verdict.source} (NOT_NAMED: az --only nem nevezte meg, az --apply ezt NEM írja)`
            : `ÍRNA ...${last4(verdict.account)} ${verdict.source} (${verdict.reason}, kézzel: az --apply NEM írja)`
          : verdict.state === "HAS_ACCOUNT"
            ? `MÁR VAN (${verdict.distinct} különböző)`
            : verdict.state === "CONFLICT"
              ? `ELLENTMOND (${verdict.count} jelölt), nem ír`
              : "NINCS ADAT";
    out.push(
      `${supplier.name} | ${supplier.key.split(":")[0]} | sor=${supplier.targetRows} | ${text}${evidenceNote(supplier, verdict)} | kulcs: ${supplier.key}`,
    );
  }
  return `${out.join("\n")}\n`;
}
