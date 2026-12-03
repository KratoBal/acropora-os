import {
  compactNumber,
  customerIds,
  looksLikeProforma,
  looksLikeTaxNumber,
  readInvoiceText,
  withKnownNumber,
  withLabelledTotal,
  withSellerName,
  type InvoiceTextReading,
  type KnownInvoiceNumber,
} from "./invoice-text.js";
import { readUploadText } from "./upload-text.js";

/**
 * EGY MÁR TÁROLT DOKUMENTUM ÁLTALÁNOS OLVASÁSA ÚJRA, A MAI SZABÁLYOKKAL
 * (acrobot 26153, FleetCor: öt tárolt PDF az ügyfél-azonosítót kapta
 * számlaszámnak).
 *
 * MIÉRT KÜLÖN ÚT: a begyűjtés újraértékelése (`invoice-collection:reread`) a
 * már tárolt tartalmat DUPLICATE-nek látja, és nem olvassa újra; a tárolt
 * olvasat így a szabály javítása után is a régi marad.
 *
 * CSAK A `textReading` VÁLTOZIK, és csak a megnevezett dokumentumokon. A
 * szállítói illesztő olvasatát (`importResult`) nem bántja: az a dokumentum nem
 * az általános olvasón ment át. A banki hivatkozás és a kártyás fizetés a régi
 * olvasatból megmarad: azokat a begyűjtés a bank adataiból számolta, nem a
 * szövegből. A régi bruttó, pénznem és szállítónév is megmarad (a Számlázz.hu
 * továbbítás forrásból hozza); ahol nincs, a címkés végösszeg kerül a helyére
 * (kártya 37b8643d).
 *
 * Ha az új olvasás nem talál számot, a régi szám marad, KIVÉVE ha az a
 * szövegben ügyfél-azonosítóként áll, vagy adószám: az soha nem számlaszám.
 * Egy adószám banki hivatkozásnak sem marad meg (acrobot 26158, UNAS).
 *
 * A KÉZI FELTÖLTÉS a feltöltés saját láncán megy át (`readUploadText`, acrobot
 * 34581), ha a hívó megadja a párosított terhelés közleményét: így a banki
 * hivatkozás a SAJÁT terhelésből jön, ahogy 2026-10-21 óta a feltöltésnél is.
 * A CLI mindig megadja, tehát ott MINDEN kiválasztás (`--ids`, `--number`,
 * `--unread-uploads`, `--failed-uploads`) alatt minden feltöltés így olvasódik;
 * párosított terhelés nélkül üres listával. Egy meglévő banki hivatkozás ott is
 * megmarad, de ha a friss olvasaté más, a jelentés kiírja mind a kettőt, és a
 * száraz futás átnézője dönt (barracuda, #1787).
 *
 * A FAJTA (`kind`) EGY IRÁNYBAN VÁLTOZHAT: számlából díjbekérő, ha a szöveg
 * díjbekérőnek mondja magát (ugyanaz a `looksLikeProforma`, amivel a begyűjtés
 * tárol). Visszafelé soha, és a kézi feltöltésé soha: annak fajtáját ember adta.
 */

export interface StoredTextDocument {
  id: string;
  fileName: string;
  subject: string | null;
  content: Uint8Array;
  textReading: unknown;
  importResult: unknown;
  kind: string | null;
  origin: string;
}

export interface StoredTextSelector {
  ids: readonly string[];
  /** a tárolt (hibás) számlaszám, amire a dokumentumokat keressük */
  number: string | null;
  /**
   * a kézi feltöltések, amiket sem a szállítói minta, sem az általános olvasó
   * nem olvasott (a feltöltés 2026-10-05-ig csak a mintán ment át)
   */
  unreadUploads?: true;
  /**
   * a kézi feltöltések, amiket a szállítói minta nem ismert fel (FAILED), akkor
   * is, ha az általános olvasó már olvasta őket: a 2026-10-21-i lánc (saját
   * terhelés közleménye) előtt tárolt olvasat pótlása; `since`: ettől a naptól
   */
  failedUploads?: { since: Date | null };
  /**
   * a Javasolt számlák lista (SUGGESTED, UNASSIGNED) dokumentumai, amelyeknek az olvasatában nincs bruttó
   * (t-20261202-osszeg-nem-olvashato, acrobot 64747): egy javított összeg-olvasó után EGY parancs, azonosító-lista nélkül
   * (a Coolify parancssora 255 karakteres, 45 azonosító nem fér bele)
   */
  pendingWithoutAmount?: true;
  /**
   * a Javasolt számlák lista MINDEN dokumentuma (SUGGESTED, UNASSIGNED): egy új olvasott mező (az eladó neve,
   * t-20261202-javasolt-67-atnezes) a gyűjtés 150 napos ablakán kívüli soroknak is egy paranccsal
   */
  pending?: true;
}

export interface StoredTextRereadDeps {
  documents(selector: StoredTextSelector): Promise<StoredTextDocument[]>;
  lines(content: Uint8Array): Promise<string[]>;
  navNumbers(supplierTaxBase: string): Promise<readonly string[]>;
  /**
   * Az összes ismert bejövő szám a szállító adószámával (acrobot 26885): ha a
   * szöveg nem ad szállítói adószámot, ezek közül keresünk. Elhagyható; akkor
   * minden úgy megy, mint eddig.
   */
  knownNumbers?(): Promise<readonly KnownInvoiceNumber[]>;
  /**
   * A dokumentumhoz párosított terhelés(ek) közleménye. Ha megvan, a kézi
   * feltöltés a feltöltés láncán olvasódik újra (`readUploadText`).
   */
  narratives?(documentId: string): Promise<readonly string[]>;
  save(
    id: string,
    reading: InvoiceTextReading,
    kind: string | null,
  ): Promise<void>;
}

type Brief = Pick<
  InvoiceTextReading,
  "invoiceNumber" | "numberFrom" | "supplierTaxNumber"
> & { kind: string | null };

export interface StoredTextRereadRow {
  id: string;
  fileName: string;
  /**
   * Nem írja (és miért): illesztő olvasta, olvashatatlan, vagy egy meglévő
   * számot ÜRESRE írna `--allow-clear` nélkül. `null`: írja, ha változott.
   */
  skipped: "ADAPTER_READ" | "UNREADABLE" | "WOULD_CLEAR" | null;
  before: Brief | null;
  after: Brief | null;
  /** a bruttó és a pénznem előtte és utána („-76096 HUF”), ha bármelyik van */
  amount?: { before: string | null; after: string | null };
  /** a banki hivatkozás előtte és utána, ha bármelyik van */
  reference?: { before: string | null; after: string | null };
  /** ha a friss olvasat banki hivatkozása eltér a megtartottól: mind a kettő */
  keptReference?: { kept: string | null; fresh: string | null };
  changed: boolean;
}

const amountOf = (
  reading: Partial<InvoiceTextReading> | null,
): string | null =>
  reading?.gross != null ? `${reading.gross} ${reading.currency ?? "?"}` : null;

const brief = (
  reading: Partial<InvoiceTextReading> | null,
  kind: string | null,
): Brief | null =>
  reading
    ? {
        invoiceNumber: reading.invoiceNumber ?? null,
        numberFrom: reading.numberFrom ?? null,
        supplierTaxNumber: reading.supplierTaxNumber ?? null,
        kind,
      }
    : null;

const taxBase = (tax: string): string =>
  tax.replace(/^HU/, "").replace(/\D/g, "").slice(0, 8);

export async function rereadStoredText(
  deps: StoredTextRereadDeps,
  selector: StoredTextSelector,
  apply: boolean,
  /**
   * Egy meglévő számot üresre írhat-e. Alapból NEM (acrobot 26157): a FleetCor
   * számla-áttekintésének `BANK:HU00008659` olvasata a száraz körben üresre
   * váltott volna. Ott ez helyes (az ügyfél-azonosító nem szám), de egy szám
   * eltűnése nem történhet csendben: a sor `WOULD_CLEAR`, és csak kifejezett
   * engedéllyel íródik.
   */
  allowClear = false,
): Promise<StoredTextRereadRow[]> {
  const rows: StoredTextRereadRow[] = [];
  let known: Promise<readonly KnownInvoiceNumber[]> | null = null;
  for (const document of await deps.documents(selector)) {
    const old = (
      document.textReading && typeof document.textReading === "object"
        ? document.textReading
        : null
    ) as Partial<InvoiceTextReading> | null;
    const base = {
      id: document.id,
      fileName: document.fileName,
      before: brief(old, document.kind),
    };
    if (document.importResult !== null) {
      rows.push({
        ...base,
        skipped: "ADAPTER_READ",
        after: null,
        changed: false,
      });
      continue;
    }
    let lines: string[];
    try {
      lines = await deps.lines(document.content);
    } catch {
      rows.push({
        ...base,
        skipped: "UNREADABLE",
        after: null,
        changed: false,
      });
      continue;
    }
    const hints = { fileName: document.fileName, subject: document.subject };
    const knownOnce = () =>
      (known ??= deps.knownNumbers?.() ?? Promise.resolve([]));
    let fresh: InvoiceTextReading;
    const uploadChain = document.origin === "UPLOAD" && !!deps.narratives;
    if (uploadChain && deps.narratives) {
      // a feltöltés saját lánca, a párosított terhelés közleményével
      fresh = await readUploadText(
        lines,
        hints,
        await deps.narratives(document.id),
        {
          navNumbers: (base) => deps.navNumbers(base),
          knownNumbers: knownOnce,
        },
      );
    } else {
      const supplier = readInvoiceText(lines, hints).supplierTaxNumber;
      const navNumbers = supplier
        ? await deps.navNumbers(taxBase(supplier))
        : [];
      const read = readInvoiceText(lines, {
        ...hints,
        navNumbers: () => navNumbers,
      });
      // ugyanaz a szabály, mint a begyűjtésnél (`withKnownNumber`)
      fresh =
        read.supplierTaxNumber || !deps.knownNumbers
          ? read
          : withKnownNumber(read, lines, await knownOnce(), hints);
    }
    const oldNumber = old?.invoiceNumber ?? null;
    const keepOld =
      fresh.invoiceNumber === null &&
      oldNumber !== null &&
      !looksLikeTaxNumber(oldNumber) &&
      !customerIds(lines).has(compactNumber(oldNumber));
    const oldName = old?.supplierName;
    const kept: InvoiceTextReading = {
      ...fresh,
      ...(keepOld
        ? { invoiceNumber: oldNumber, numberFrom: old?.numberFrom ?? null }
        : {}),
      ...(old?.bankReference && !looksLikeTaxNumber(old.bankReference)
        ? { bankReference: old.bankReference }
        : {}),
      ...(old?.cardPayment ? { cardPayment: old.cardPayment } : {}),
      ...(old?.gross != null
        ? { gross: old.gross, currency: old.currency ?? null }
        : {}),
      ...(oldName ? { supplierName: oldName } : {}),
    };
    const next = withSellerName(withLabelledTotal(kept, lines), lines);
    const amount = { before: amountOf(old), after: amountOf(next) };
    const kind =
      document.kind === "INVOICE" &&
      document.origin !== "UPLOAD" &&
      looksLikeProforma(lines.join("\n"))
        ? "PROFORMA"
        : document.kind;
    const changed =
      JSON.stringify(brief(old, document.kind)) !==
        JSON.stringify(brief(next, kind)) ||
      (old?.bankReference ?? null) !== (next.bankReference ?? null) ||
      amount.before !== amount.after;
    const reference = {
      before: old?.bankReference ?? null,
      after: next.bankReference ?? null,
    };
    const keptReference = {
      kept: reference.after,
      fresh: fresh.bankReference ?? null,
    };
    const shown = {
      ...(amount.before || amount.after ? { amount } : {}),
      ...(reference.before !== reference.after ? { reference } : {}),
      // csak a feltöltés láncán: a begyűjtés hivatkozása nem a szövegből jön,
      // ott a friss olvasatban sosincs, és minden sor zajt adna
      ...(uploadChain &&
      keptReference.fresh !== null &&
      keptReference.fresh !== keptReference.kept
        ? { keptReference }
        : {}),
    };
    const clears = oldNumber !== null && next.invoiceNumber === null;
    if (clears && !allowClear) {
      rows.push({
        ...base,
        skipped: "WOULD_CLEAR",
        after: brief(next, kind),
        ...shown,
        changed,
      });
      continue;
    }
    if (apply && changed) await deps.save(document.id, next, kind);
    rows.push({
      ...base,
      skipped: null,
      after: brief(next, kind),
      ...shown,
      changed,
    });
  }
  return rows;
}

/** A kimenet: soronként egy dokumentum, régi -> új. */
export function rereadReport(
  rows: readonly StoredTextRereadRow[],
  apply: boolean,
): string {
  const show = (b: Brief | null) =>
    b
      ? `${b.numberFrom ?? "-"}:${b.invoiceNumber ?? "-"} (${b.supplierTaxNumber ?? "-"}) [${b.kind ?? "-"}]`
      : "-";
  const changed = rows.filter((row) => row.changed && !row.skipped).length;
  return [
    `${apply ? "átírva" : "átírná"}: ${changed} / ${rows.length} dokumentum\n`,
    ...rows.map(
      (row) =>
        `  ${row.id}\t${row.fileName}\t${
          row.skipped === "WOULD_CLEAR"
            ? `kihagyva (a számot üresre írná, csak --allow-clear-rel): ${show(row.before)} -> ${show(row.after)}`
            : row.skipped
              ? `kihagyva (${row.skipped})`
              : `${show(row.before)} -> ${show(row.after)}${
                  row.amount && row.amount.before !== row.amount.after
                    ? ` | bruttó ${row.amount.before ?? "-"} -> ${row.amount.after ?? "-"}`
                    : ""
                }${
                  row.reference
                    ? ` | banki hivatkozás ${row.reference.before ?? "-"} -> ${row.reference.after ?? "-"}`
                    : ""
                }${
                  row.keptReference
                    ? ` | banki hivatkozás megtartva ${row.keptReference.kept ?? "-"}, friss ${row.keptReference.fresh ?? "-"}`
                    : ""
                }${row.changed ? "" : "  (változatlan)"}`
        }\n`,
    ),
  ].join("");
}
