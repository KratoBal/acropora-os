import {
  buyerTaxNumberProblem,
  computeBillingDocumentAmounts,
  getDocumentCapabilities,
  szamlazzDocumentTotals,
  szamlazzLineAmounts,
  szamlazzUnitNetFromGross,
  type BillingAmountsResult,
  type BillingProductPrice,
  type BillingDocumentCustomer,
  type BillingDocumentDetail,
  type BillingDocumentDraftInput,
  type BillingDocumentType,
  type BillingSourceType,
  type InvoiceFormat,
} from "@acropora/types";

/**
 * A SZÁMLÁZÁSI SZERKESZTŐ ÁLLAPOTA, TISZTA FÜGGVÉNYEKKEL (Számlázás v0.1).
 *
 * Egy szerkesztő, négy bizonylattípus (brief 6. pont): a típus nem új oldalt
 * nyit, hanem a képesség-tábla (`getDocumentCapabilities`) szerint mást mutat.
 *
 * === A TÍPUSVÁLTÁS NEM TÖRÖL (brief 23. pont) ===
 *
 * A partner, a tételek, a forrás és a megjegyzés közös, tehát maradnak. Ami
 * egy típusnál nem értelmezett (a szállítólevél fizetési mezői, a díjbekérő
 * formátuma), az ELREJTŐDIK, de az értéke az állapotban megmarad: a szerverre
 * nem megy el, és visszaváltáskor visszajön. Így semmi nem vész el csendben,
 * és nincs mit megerősíttetni; a felület egy mondatban megmondja, mi rejtőzött el.
 */
export interface EditorLine {
  /** Helyi kulcs a listához; a tárolt sor azonosítója az `id`. */
  key: string;
  id?: string;
  productId: string | null;
  /**
   * A TERMÉK VÁLTOZATA (kártya 705768fc): több változatú terméknél ez mondja
   * meg, melyik készlete csökken a kiállításkor. Egyváltozatú terméknél és
   * egyedi tételnél üres.
   */
  variantId?: string | null;
  /**
   * A beszerzési szerződés tétele, amiből a sor jött (feladat d510): a szerződés
   * ebből tudja, mennyi van számlázva. Nem látszik, a sorral együtt utazik.
   */
  contractItemId?: string | null;
  /**
   * A termék aktív változatai, ha egynél több van (a termék adataiból töltődik);
   * csak a felületé, nem megy el. `undefined`: még nincs betöltve.
   */
  variantOptions?: { id: string; label: string }[];
  /** A termék-sor alcíme (cikkszám); egyedi tételnél `null`. */
  productLabel: string | null;
  description: string;
  quantity: string;
  unit: string;
  unitNet: string;
  vatRatePercent: string;
  discountPercent: string;
  comment: string;
  /**
   * A BEÍRT BRUTTÓ, ha a sort bruttóból töltötték ki (Balázs a stage-en,
   * 2026-09-30). Csak bevitel: a mentés a belőle számolt `unitNet`-et küldi.
   * A mennyiség, a nettó egységár vagy a kulcs szerkesztése törli, onnantól a
   * bruttó megint a nettóból következik.
   */
  grossInput?: string;
  /**
   * MIÉRT NEM TÖLTŐDÖTT KI A TERMÉK ÁRA (`billingProductPrice` indoka). Csak a
   * felületnek szól; az egységár kézi kitöltése eltünteti.
   */
  priceNote?: string;
}

export interface EditorState {
  /** A vázlat azonosítója. Új vázlatnál a kliens adja (idempotens létrehozás). */
  id: string;
  /** A legutóbbi mentés időbélyege; `null`, amíg a vázlat nincs elmentve. */
  savedUpdatedAt: string | null;
  documentType: BillingDocumentType;
  /**
   * A VÁLASZTOTT formátum. Ahol a típusnak nincs formátuma, ez nem megy el,
   * de megmarad (lásd `effectiveFormat`).
   */
  preferredFormat: InvoiceFormat;
  customer: BillingDocumentCustomer | null;
  fulfillmentDate: string;
  dueDate: string;
  /**
   * A HATÁRIDŐT KÉZZEL ÁTÍRTÁK (vagy egy tárolt vázlatból jött): a vevő
   * választása ilyenkor nem írja felül (`withCustomer`).
   */
  dueDateTouched: boolean;
  paymentMethod: string;
  currency: string;
  language: string;
  reference: string;
  note: string;
  sourceType: BillingSourceType | null;
  sourceId: string | null;
  lines: EditorLine[];
}

/*
  A SZÁMLA FIZETÉSI MÓDJAI (a Számlázz.hu ezt a szöveget írja ki, `fizmod`).
  Az „Utánvét” Luca kérése (2026-10-14): a webshop utánvétes számlája már ezzel a
  szöveggel megy (`invoicePaymentMethodOf`), és a kifizetettség-osztályozó
  „Nincs fizetve”-nek veszi, amíg a fizetés meg nem jön (`outgoingMissingPayments`).
*/
export const PAYMENT_METHODS = [
  "Átutalás",
  "Készpénz",
  "Bankkártya",
  "Utánvét",
] as const;
export const CURRENCIES = ["HUF", "EUR"] as const;
export const LANGUAGES = [
  { value: "hu", label: "Magyar" },
  { value: "en", label: "Angol" },
  { value: "de", label: "Német" },
] as const;

/** A fizetési határidő alapértéke: a teljesítés után nyolc nappal (Figma). */
const DEFAULT_PAYMENT_DAYS = 8;

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

let keyCounter = 0;
export function newLineKey(): string {
  keyCounter += 1;
  return `line-${keyCounter}`;
}

export function emptyLine(
  overrides: Partial<Omit<EditorLine, "key">> = {},
): EditorLine {
  return {
    key: newLineKey(),
    productId: null,
    productLabel: null,
    description: "",
    quantity: "1",
    unit: "db",
    unitNet: "",
    vatRatePercent: "27",
    discountPercent: "",
    comment: "",
    ...overrides,
  };
}

export function newEditorState(input: {
  id: string;
  today: string;
  documentType?: BillingDocumentType;
  sourceType?: BillingSourceType | null;
  sourceId?: string | null;
}): EditorState {
  return {
    id: input.id,
    savedUpdatedAt: null,
    documentType: input.documentType ?? "INVOICE",
    preferredFormat: "ELECTRONIC",
    customer: null,
    fulfillmentDate: input.today,
    dueDate: addDays(input.today, DEFAULT_PAYMENT_DAYS),
    dueDateTouched: false,
    paymentMethod: PAYMENT_METHODS[0],
    currency: "HUF",
    language: "hu",
    // a till sale's id says nothing to a person: its number becomes the reference when it loads (`withPosSale`)
    reference:
      input.sourceType === "POS_TRANSACTION" ? "" : (input.sourceId ?? ""),
    note: "",
    sourceType: input.sourceType ?? null,
    sourceId: input.sourceId ?? null,
    lines: [],
  };
}

/**
 * A VEVŐ VÁLASZTÁSA A FIZETÉSI FELTÉTELLEL (Balázs, 2026-10-06 08:27 UTC; a
 * vevő `paymentDueDays`-e, a Partnerek oldalon állítva: van, aki 8, van, aki
 * 30 nap alatt fizet). A határidő a teljesítés napja és a vevő fizetési
 * napjai, ha nincs neki, a nyolc nap alapérték. Kézzel átírt (vagy tárolt
 * vázlatból jött) határidőt nem ír felül, és teljesítési nap nélkül sem számol.
 */
export function withCustomer(
  state: EditorState,
  customer: BillingDocumentCustomer,
  paymentDueDays: number | null,
): EditorState {
  if (state.dueDateTouched || !state.fulfillmentDate)
    return { ...state, customer };
  return {
    ...state,
    customer,
    dueDate: addDays(
      state.fulfillmentDate,
      paymentDueDays ?? DEFAULT_PAYMENT_DAYS,
    ),
  };
}

/** A ténylegesen érvényes formátum: `null`, ahol a típusnak nincs formátuma. */
export function effectiveFormat(state: EditorState): InvoiceFormat | null {
  const { formats, defaultFormat } = getDocumentCapabilities(
    state.documentType,
  );
  if (formats.length === 0) return null;
  return formats.includes(state.preferredFormat)
    ? state.preferredFormat
    : defaultFormat;
}

/**
 * MIT REJT EL A TÍPUS, ami ki volt töltve. A felület ezt mondja ki a választó
 * alatt; üres lista esetén nincs mit mondani.
 */
export function hiddenFilledFields(state: EditorState): string[] {
  const { showsPaymentFields } = getDocumentCapabilities(state.documentType);
  if (showsPaymentFields) return [];
  return [
    ...(state.dueDate ? ["fizetési határidő"] : []),
    ...(state.paymentMethod ? ["fizetési mód"] : []),
  ];
}

/** A tárolt vázlatból a szerkesztő állapota. */
export function fromDetail(detail: BillingDocumentDetail): EditorState {
  const discounts = new Map(
    detail.lines
      .filter((line) => line.kind === "DISCOUNT" && line.parentLineId)
      .map((line) => [line.parentLineId!, line]),
  );
  return {
    id: detail.id,
    savedUpdatedAt: detail.updatedAt,
    documentType: detail.documentType,
    preferredFormat: detail.invoiceFormat ?? "ELECTRONIC",
    customer: detail.customer,
    fulfillmentDate: detail.fulfillmentDate ?? "",
    dueDate: detail.dueDate ?? "",
    // a tárolt határidő döntés volt: egy másik vevő választása nem írja át csendben
    dueDateTouched: !!detail.dueDate,
    paymentMethod: detail.paymentMethod ?? "",
    currency: detail.currency,
    language: detail.language,
    reference: detail.reference ?? "",
    note: detail.note ?? "",
    sourceType: detail.sourceType,
    sourceId: detail.sourceId,
    lines: detail.lines
      .filter((line) => line.kind === "ITEM")
      .map((line) => ({
        key: newLineKey(),
        id: line.id,
        productId: line.productId,
        variantId: line.variantId ?? null,
        contractItemId: line.contractItemId ?? null,
        productLabel: null,
        description: line.description,
        quantity: trimDecimal(line.quantity),
        unit: line.unit ?? "",
        unitNet: trimDecimal(line.unitNet),
        vatRatePercent: trimDecimal(line.vatRatePercent),
        discountPercent: trimDecimal(
          line.discountPercent ?? discounts.get(line.id)?.discountPercent ?? "",
        ),
        comment: line.comment ?? "",
      })),
  };
}

/**
 * A termék aktív változatai a választóhoz: csak ha egynél több van, mert
 * egyetlen változatnál nincs mit választani (a kiállítás azt mozgatja).
 */
export function variantOptionsOf(
  variants: readonly {
    id: string;
    sku: string;
    name: string | null;
    isActive: boolean;
  }[],
): { id: string; label: string }[] {
  const active = variants.filter((variant) => variant.isActive);
  return active.length > 1
    ? active.map((variant) => ({
        id: variant.id,
        label: variant.name ? `${variant.sku} · ${variant.name}` : variant.sku,
      }))
    : [];
}

/** "12.500000" -> "12.5", "0.0000" -> "0": a mező ne a tárolás skáláját mutassa. */
export function trimDecimal(value: string): string {
  if (!value.includes(".")) return value;
  const trimmed = value.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

const blank = (value: string) => (value.trim() === "" ? null : value.trim());

/**
 * A MENTÉS TÖRZSE. A rejtett mezők NEM mennek el (a szerver is eldobná őket,
 * de a felület ne küldjön értelmetlen mezőt, brief 5. pont). Összeg nincs
 * benne: a szerver számol.
 */
export function toDraftInput(
  state: EditorState,
  mode: "create" | "update",
): BillingDocumentDraftInput {
  const { showsPaymentFields } = getDocumentCapabilities(state.documentType);
  return {
    ...(mode === "create"
      ? { id: state.id }
      : { expectedUpdatedAt: state.savedUpdatedAt ?? undefined }),
    documentType: state.documentType,
    invoiceFormat: effectiveFormat(state),
    customerId: state.customer?.id ?? "",
    fulfillmentDate: blank(state.fulfillmentDate),
    dueDate: showsPaymentFields ? blank(state.dueDate) : null,
    paymentMethod: showsPaymentFields ? paymentMethodShown(state) : null,
    currency: state.currency,
    language: state.language,
    reference: blank(state.reference),
    note: blank(state.note),
    sourceType: state.sourceType,
    sourceId: state.sourceId,
    lines: state.lines.map((line) => ({
      ...(line.id ? { id: line.id } : {}),
      productId: line.productId,
      variantId: line.productId ? (line.variantId ?? null) : null,
      contractItemId: line.contractItemId ?? null,
      description: line.description.trim(),
      quantity: line.quantity.trim(),
      unit: blank(line.unit),
      unitNet: line.unitNet.trim(),
      vatRatePercent: line.vatRatePercent.trim(),
      discountPercent: blank(line.discountPercent),
      comment: blank(line.comment),
    })),
  };
}

/**
 * A FIZETÉSI MÓD, AMIT A VÁLASZTÓ MUTAT, ÉS AMIT A MENTÉS KÜLD (Luca díjbekérője, 2026-11-16).
 *
 * A választónak négy valódi opciója van és üres nincs: üres állapot mellett a böngésző az ELSŐT (`Átutalás`) mutatja, az állapot
 * viszont üres marad, és a mentés `null`-t küld. Az ajánlatból, projekt-átadáskor készült díjbekérő szándékosan `null` fizetési
 * móddal indul (`quote-proforma.ts`), tehát a kezelő azt látta, hogy `Átutalás`, a kiállításnál mégis hiányzott. Itt egy helyen
 * dől el: ami a választón látszik, az megy. Ami a listán kívüli, tárolt szöveg, azt változatlanul visszaküldjük.
 */
export function paymentMethodShown(state: EditorState): string {
  return blank(state.paymentMethod) ?? PAYMENT_METHODS[0];
}

/**
 * AZ ÉLŐ SZÁMÍTÁS, a szerverével azonos függvénnyel. Egy még üres egységár
 * nem hiba, hanem kitöltetlen sor: nullával számol, hogy az összesítő ne
 * tűnjön el gépelés közben; a mentés a szerveren úgyis a valódi értéket méri.
 */
export function liveAmounts(state: EditorState): BillingAmountsResult {
  return computeBillingDocumentAmounts(
    state.lines.map((line) => ({
      quantity: line.quantity.trim() || "0",
      unitNet: line.unitNet.trim() || "0",
      vatRatePercent: line.vatRatePercent.trim() || "0",
      discountPercent: blank(line.discountPercent),
    })),
  );
}

export interface PreviewAmounts {
  netAmount: string;
  vatAmount: string;
  grossAmount: string;
}

export interface BillingPreview {
  /** Soronként, a szerkesztő sorrendjében; a kedvezmény a tétele mellett. */
  lines: { item: PreviewAmounts; discount: PreviewAmounts | null }[];
  totals: PreviewAmounts;
  byVatRate: (PreviewAmounts & { vatRatePercent: string })[];
  /** Azok a sorok (a szerkesztő sorszáma, 0-tól), amik 0 Ft-ra kerekülnek. */
  zeroForintLines: number[];
}

/**
 * AZ ÖSSZEG, AHOGY A SZÁMLÁN ÁLLNI FOG (#1275, nautilus mérése a Számlázz.hu
 * tesztfiókján, 14 válasz). A sor a Számlázz.hu soronkénti szabályával
 * (`szamlazzLineAmounts`), a bizonylat összege a forint-kerekítésével
 * (`szamlazzDocumentTotals`): tételenként kerekített bruttó és ÁFA, a nettó a
 * kettő különbsége. A kiállítás ugyanezzel számol, tehát a felület pontosan
 * azt a bruttót mutatja, amit a számla kiír.
 *
 * A KEDVEZMÉNY-SOR ugyanúgy megy, mint a kiállításnál: mennyiség 1, egységára
 * a tétel alatti negatív nettó (`computeBillingDocumentAmounts`).
 *
 * `null`: valamelyik szám nem érvényes (a hibát a szerver mentéskor megnevezi).
 */
export function billingPreview(state: EditorState): BillingPreview | null {
  const base = liveAmounts(state);
  if (!base.ok) return null;
  const number = (value: string, fallback: string) =>
    (value.trim() || fallback).replace(",", ".");
  const flat: {
    lineIndex: number;
    rate: string;
    amounts: PreviewAmounts;
  }[] = [];
  const lines: BillingPreview["lines"] = [];
  for (const [index, line] of state.lines.entries()) {
    const rate = number(line.vatRatePercent, "0");
    const item = szamlazzLineAmounts({
      quantity: number(line.quantity, "0"),
      unitNet: number(line.unitNet, "0"),
      vatRatePercent: rate,
      currency: state.currency,
    });
    if (!item.ok) return null;
    const computedDiscount = base.amounts.lines[index]!.discount;
    let discount: PreviewAmounts | null = null;
    if (computedDiscount) {
      const result = szamlazzLineAmounts({
        quantity: "1",
        unitNet: computedDiscount.netAmount,
        vatRatePercent: rate,
        currency: state.currency,
      });
      if (!result.ok) return null;
      discount = result;
    }
    lines.push({ item, discount });
    flat.push({ lineIndex: index, rate, amounts: item });
    if (discount) flat.push({ lineIndex: index, rate, amounts: discount });
  }

  const totals = szamlazzDocumentTotals(
    flat.map((entry) => entry.amounts),
    state.currency,
  );
  const rates = [...new Set(flat.map((entry) => entry.rate))].sort(
    (a, b) => Number(a) - Number(b),
  );
  return {
    lines,
    totals,
    // KULCSONKÉNT UGYANAZ A FÜGGVÉNY: a soronkénti kerekítés miatt a kulcsok
    // összege pontosan a végösszeg.
    byVatRate: rates.map((rate) => ({
      vatRatePercent: rate,
      ...szamlazzDocumentTotals(
        flat.filter((entry) => entry.rate === rate).map((e) => e.amounts),
        state.currency,
      ),
    })),
    zeroForintLines: [
      ...new Set(
        totals.zeroForintLines.map((position) => flat[position]!.lineIndex),
      ),
    ],
  };
}

/**
 * ADÓSZÁM NÉLKÜL CSAK A KIFEJEZETTEN MAGÁNSZEMÉLYNEK VAN SZÁMLA (kártya aaf4f09d;
 * Balázs, 2026-11-04). Ugyanaz a szabály, mint a szerveren (`buyerTaxNumberProblem`):
 * a felület a kiállítás gombja mellett előre kiírja, hogy ne a kattintás után,
 * egy mentési hibaként derüljön ki.
 */
export function companyTaxNumberReason(
  customer: BillingDocumentCustomer | null,
): string | null {
  if (!customer) return null;
  return buyerTaxNumberProblem({
    name: customer.name,
    type: customer.type,
    partnerMirror: customer.partnerMirror ?? false,
    taxNumber: customer.taxNumber,
    euTaxNumber: customer.euTaxNumber,
    partnerHint: customer.partnerTaxHint,
  });
}

/** Mi hiányzik a mentéshez; üres lista: menthető. */
export function missingForSave(state: EditorState): string[] {
  return [
    ...(state.customer ? [] : ["partner"]),
    ...(state.lines.length === 0 ? ["legalább egy tétel"] : []),
    ...(state.lines.some((line) => !line.description.trim())
      ? ["minden tétel megnevezése"]
      : []),
    ...(state.lines.some((line) => !line.unitNet.trim())
      ? ["minden tétel nettó egységára"]
      : []),
  ];
}

/**
 * Pénz megjelenítése: forint egészre, más pénznem két tizedesre. A közös formázó
 * (`@acropora/types`, T1.5); a számlázás lapjai a megszokott helyről érik el. Egy tétel-szintű
 * összeg (nettó egységár, tétel bruttó) `{ fractionDigits: 2 }`-vel hívja, mert ott a fillér
 * valódi adat lehet (a Számlázz.hu szabálya tételenként kerekít, a végösszeg egész).
 */
export { formatMoney } from "@acropora/types";

/**
 * EGY SOR KITÖLTÉSE A BRUTTÓ EGYSÉGÁRBÓL (Balázs a stage-en, 2026-09-30: "brutto osszeget is lehessen beirni"; 2026-12-16 10:49 UTC: a
 * bruttó mezőbe EGY DARAB árát írta, és az OS sor-összesnek vette, 6-tal visszaosztva). A beírt bruttó EGY DARABÉ; a nettó egységár
 * belőle a Számlázz.hu szabályával, KÉT tizedesen számolódik vissza (`szamlazzUnitNetFromGross`, mennyiség 1), a sor összesen a
 * mennyiséggel szorozva jön ki. Amíg a bruttó nem szám (gépelés közben), a nettó egységár nem változik, üres bruttónál kiürül.
 */
export function withGrossInput(
  line: EditorLine,
  grossInput: string,
  currency: string,
): EditorLine {
  if (!grossInput.trim()) return { ...line, grossInput, unitNet: "" };
  const result = unitGross(grossInput, line, currency);
  return result.ok
    ? { ...line, grossInput, unitNet: result.unitNet }
    : { ...line, grossInput };
}

/**
 * EGY SOR KITÖLTÉSE A SOR ÖSSZESEN BRUTTÓJÁBÓL (a pénztár kosara, `editorLinesFromPosHandoff`): a kosár a sor bruttóját adja, és a
 * számlának fillérre azt kell kiadnia. A nettó egységár a mennyiséggel osztva, négy tizedesen számolódik vissza, mint 2026-12-16
 * előtt a szerkesztő bruttó mezője; a bruttó egységár mezője ilyenkor a nettóból számolt darabárat mutatja.
 */
export function withLineGross(
  line: EditorLine,
  lineGross: string,
  currency: string,
): EditorLine {
  const result = szamlazzUnitNetFromGross({
    grossAmount: lineGross.trim(),
    quantity: line.quantity.trim(),
    vatRatePercent: line.vatRatePercent.trim() || "0",
    currency,
  });
  return result.ok ? { ...line, unitNet: result.unitNet } : line;
}

/** A beírt bruttó egységárból a nettó egységár, egy darabra, két tizedesen. */
function unitGross(grossInput: string, line: EditorLine, currency: string) {
  return szamlazzUnitNetFromGross({
    grossAmount: grossInput.trim(),
    quantity: "1",
    vatRatePercent: line.vatRatePercent.trim() || "0",
    currency,
    unitNetScale: 2,
  });
}

/** Az eltérés: forintban a SOR bruttója, más pénznemben EGY DARABÉ, ahogy a számlán állni fog. */
export interface GrossInputMismatch {
  scope: "line" | "unit";
  amount: string;
}

/**
 * HA A BEÍRT BRUTTÓ EGYSÉGÁR NEM JÖN KI PONTOSAN. `null`: nincs beírt bruttó, vagy a számlán az áll, amit beírtak.
 *
 * FORINTBAN A SORT KELL NÉZNI (mérve a tesztfiókon, 2026-12-16, CR-2026-6; barracuda, #3542): a Számlázz.hu a sor bruttóját kerekíti
 * egész forintra (`szamlazzDocumentTotals`), nem a darabét. Az 1 db, 10 000, 27% sor egységára 7874,02, a számlán 10 000: nincs mit
 * jelezni. A 100 db-os ugyanezzel 1 000 000,54, a számlán 1 000 001, a beírt szándék 1 000 000: ezt jelezni kell, a sor összegével.
 * Más pénznemben a fillér a számlán marad: ott egy darab bruttója a jelzés (27%-on a 10 000-ből 10 000,01).
 */
export function grossInputMismatch(
  line: EditorLine,
  currency: string,
): GrossInputMismatch | null {
  if (!line.grossInput?.trim()) return null;
  const result = unitGross(line.grossInput, line, currency);
  if (!result.ok) return null;
  if (currency.trim().toUpperCase() !== "HUF")
    return result.exact ? null : { scope: "unit", amount: result.grossAmount };
  const quantity = line.quantity.trim().replace(",", ".");
  const amounts = szamlazzLineAmounts({
    quantity,
    unitNet: result.unitNet,
    vatRatePercent: line.vatRatePercent.trim().replace(",", ".") || "0",
    currency,
  });
  if (!amounts.ok) return null;
  const onInvoice = szamlazzDocumentTotals([amounts], currency).grossAmount;
  const intended = Math.round(
    Number(line.grossInput.trim().replace(",", ".")) * Number(quantity),
  );
  return Number(onInvoice) === intended
    ? null
    : { scope: "line", amount: onInvoice };
}

/**
 * A VÁLASZTOTT TERMÉK ÁRA A SORBA (Balázs a stage-en, 2026-09-30; a szabály a
 * `billingProductPrice`-nál). A lekérés aszinkron, ezért ha a sor egységárát
 * közben kézzel kitöltötték, az nyer: a termék ára nem írja felül.
 *
 * A saját bruttó ár EGYSÉGÁR, és a beírt bruttó egységár útján megy (így a
 * pontatlan visszaszámolást a sor jelzi), a mennyiségtől függetlenül.
 */
export function withProductPrice(
  line: EditorLine,
  price: BillingProductPrice,
  currency: string,
): EditorLine {
  if (line.unitNet.trim() || line.grossInput !== undefined) return line;
  if (price.kind === "NONE") return { ...line, priceNote: price.reason };
  if (price.kind === "NET")
    return {
      ...line,
      unitNet: price.unitNet,
      vatRatePercent: price.vatRatePercent ?? line.vatRatePercent,
      priceNote: undefined,
    };
  // a termék bruttó ára egységár: ugyanaz az út, mint a beírt bruttó egységáré, a mennyiségtől függetlenül
  return {
    ...withGrossInput(
      { ...line, vatRatePercent: price.vatRatePercent },
      price.unitGross,
      currency,
    ),
    priceNote: undefined,
  };
}

/** Egy darab bruttója a nettó egységárból (a bruttó egységár mező értéke, ha nincs beírva). `null`: nem számolható. */
export function unitGrossOf(line: EditorLine, currency: string): string | null {
  if (!line.unitNet.trim()) return null;
  const amounts = szamlazzLineAmounts({
    quantity: "1",
    unitNet: line.unitNet.trim().replace(",", "."),
    vatRatePercent: line.vatRatePercent.trim().replace(",", ".") || "0",
    currency,
  });
  return amounts.ok ? amounts.grossAmount : null;
}
