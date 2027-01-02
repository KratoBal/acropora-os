/**
 * WEBSHOP / RENDELÉSEK: az új (Medusa) webshop rendelései az OS-ben (Balázs,
 * 2026-10-05; terv: `agents/nautilus/megosztas/rendelesek-felmeres.md`).
 *
 * A rendelés, a fizetés és a hét üzleti státusz gazdája a webshop: az OS
 * olvassa (`GET /admin/order-overview`, acropora-commerce #472) és műveletet
 * hív rajta. Ez NEM a „UNAS Megrendelések” oldal adata.
 */

/** A hét üzleti státusz, a webshop kódjával (commerce `order-business-status/types.ts`). */
export const WEBSHOP_ORDER_STATUSES = [
  "pending_processing",
  "confirmed",
  "stocking",
  "out_for_delivery",
  "ready_for_pickup",
  "closed",
  "closed_unsuccessfully",
] as const;
export type WebshopOrderStatus = (typeof WEBSHOP_ORDER_STATUSES)[number];

export const WEBSHOP_ORDER_STATUS_LABELS: Record<WebshopOrderStatus, string> = {
  pending_processing: "Feldolgozásra vár",
  confirmed: "Visszaigazolva",
  stocking: "Készletezés alatt",
  out_for_delivery: "Kiszállítás",
  ready_for_pickup: "Átvehető",
  closed: "Megrendelés lezárva",
  closed_unsuccessfully: "Sikertelenül lezárt rendelés",
};

/** A két végállapot: a „Nyitott” nézet ezeket nem mutatja. */
export const WEBSHOP_ORDER_CLOSED_STATUSES: readonly WebshopOrderStatus[] = [
  "closed",
  "closed_unsuccessfully",
];

/**
 * Az elavulási küszöb alapértéke státuszonként (Balázs elfogadott terve,
 * 2026-09-02; a prompt 17. pontja). A beállítható változat egy későbbi PR;
 * addig ezek az értékek érvényesek.
 */
/**
 * AZ ELAVULÁSI KÜSZÖB STÁTUSZONKÉNT (a prompt 17. pontja): érték, egység és
 * be/ki kapcsoló. Ezek az alapértékek; a beállított érték az OS-ben él
 * (Beállítások, Rendelések elavulása).
 */
export const WEBSHOP_STALE_STATUSES = [
  "pending_processing",
  "stocking",
  "out_for_delivery",
  "ready_for_pickup",
] as const;
export type WebshopStaleStatus = (typeof WEBSHOP_STALE_STATUSES)[number];
export type WebshopStaleUnit = "HOUR" | "DAY";

export interface WebshopStaleThreshold {
  status: WebshopStaleStatus;
  /** Legalább 1: a figyelés kikapcsolása a kapcsoló dolga, nem a nulláé. */
  value: number;
  unit: WebshopStaleUnit;
  enabled: boolean;
}

export const WEBSHOP_STALE_THRESHOLD_DEFAULTS: readonly WebshopStaleThreshold[] =
  [
    { status: "pending_processing", value: 4, unit: "HOUR", enabled: true },
    { status: "stocking", value: 8, unit: "HOUR", enabled: true },
    { status: "out_for_delivery", value: 3, unit: "DAY", enabled: true },
    { status: "ready_for_pickup", value: 5, unit: "DAY", enabled: true },
  ];

/** A küszöbök órában, csak a bekapcsoltak: ezt nézi az elavultság. */
export function staleHoursOf(
  thresholds: readonly WebshopStaleThreshold[],
): Partial<Record<WebshopOrderStatus, { hours: number }>> {
  return Object.fromEntries(
    thresholds
      .filter((threshold) => threshold.enabled)
      .map((threshold) => [
        threshold.status,
        { hours: threshold.value * (threshold.unit === "DAY" ? 24 : 1) },
      ]),
  );
}

export const WEBSHOP_ORDER_STALE_DEFAULTS = staleHoursOf(
  WEBSHOP_STALE_THRESHOLD_DEFAULTS,
);

/**
 * NINCS VISSZAIGAZOLVA (kártya b0720d6d): az ÁSZF szerint a szerződés a visszaigazoló (második) levéllel jön létre, addig a rendelés nincs
 * elfogadva. A rendelés ezért 24 óra után jelet kap. A 24 óra a mi mércénk, az ÁSZF ehhez a levélhez nem ír határidőt (a 48 órája a leadáskor
 * menő automata levélre szól, barracuda 85619). Nem az elavulás küszöbe: az állítható és kikapcsolható.
 *
 * - `status`: a rendelés még feldolgozásra vár, a „Visszaigazolva” lépés küldi a levelet;
 * - `letter`: a rendelés már továbbment, de a levél nem ment ki (elbukott, nem kérték, ki van kapcsolva, elvetették, vagy a lépés kimaradt);
 * - `queue`: a levél elakadt a webshop sorában, onnan tehető újra sorba (az újraküldés egy második levelet küldene).
 */
export type WebshopConfirmationMissing = "status" | "letter" | "queue";
export const WEBSHOP_CONFIRMATION_MISSING_AFTER_HOURS = 24;

/**
 * A LEADÁSKOR MENŐ LEVÉL NEM MENT KI (kártya fbc6ccc7, barracuda 86048). Ez az első levél, nem a visszaigazolás: ebben kapja meg a vevő az
 * ÁSZF-et és az elállási tájékoztatót. Ha elakad, a rendelés attól még továbbléptethető, és a lapja eddig nem szólt róla.
 *
 * - `queue`: a webshop sorában áll, onnan tehető újra sorba (az újraküldés egy második levelet küldene);
 * - `letter`: a sorban sincs (el sem készült, ki volt kapcsolva a levélküldés, vagy elvetették);
 * - `unknown`: nem ment ki, de a sor most nem olvasható, tehát előbb ott kell megnézni.
 *
 * A HETVEN PERC: a webshop az egy órája álló levelet teszi az elakadtak közé, a levél SAJÁT idejétől számolva. Tíz perccel később kérdezve a
 * sorban álló levél már biztosan ott van, és nem mondjuk róla, hogy nincs a sorban.
 */
export type WebshopPlacementLetterMissing = "queue" | "letter" | "unknown";
export const WEBSHOP_PLACEMENT_LETTER_AFTER_MINUTES = 70;

/** A listafej számlálói: mindegyik egy szűrő is. */
export const WEBSHOP_ORDER_STAGES = [
  "processing",
  "invoice",
  "dispatch",
  "pickup",
  "stale",
] as const;
export type WebshopOrderStage = (typeof WEBSHOP_ORDER_STAGES)[number];

export const WEBSHOP_ORDER_STAGE_LABELS: Record<WebshopOrderStage, string> = {
  processing: "Feldolgozásra vár",
  invoice: "Számlára vár",
  dispatch: "Feladásra vár",
  pickup: "Átvehető",
  stale: "Elavult",
};

/** A díjbekérő fizetési határideje napokban (Balázs, 2026-10-06 16:32 UTC). */
export const WEBSHOP_PROFORMA_DUE_DAYS = 8;

/**
 * A WEBSHOPOS RENDELÉSBŐL INDÍTOTT SZÁMLA fizetési határideje napokban: a kiállítás napja + ennyi, a vevő saját napjaitól FÜGGETLENÜL
 * (Balázs, 2026-11-11 12:07 UTC). KIVÉTEL a bankkártyás (Stripe) rendelés (12:10 UTC): ott a Számlázás gombra a Stripe levonja az
 * összeget, és a kelte, a teljesítés ÉS a határidő ugyanaz a nap (a kiállítás napja). A TIG és a kézi számla ettől különbözik: ott
 * a vevő (partner) napjai számítanak.
 */
export const WEBSHOP_INVOICE_DUE_DAYS = 8;

/**
 * NO NEGATIVE DOCUMENT FOR A WEBSHOP ORDER (card d305e78a): when more credit (gift card, points) is taken off an order than it
 * costs (an item removed after the card was charged; the test shop's #333: 11 500 Ft, 12 000 Ft off the card), the total goes
 * below zero. The sentence that stops the document and that the order page shows; `null`: nothing stands in the way. Whole
 * forints, as everywhere: 0 and Medusa's -6.1e-21 are a fully covered order, which is invoiced.
 */
export function webshopNegativeTotalRefusal(
  total: number,
  currency: string,
): string | null {
  if (!Number.isFinite(total) || !(Math.round(total) < 0)) return null;
  return `A rendelés végösszege negatív (${Math.round(total)} ${currency === "HUF" ? "Ft" : currency}): a levont jóváírás több, mint a rendelés. Negatív összegű bizonylat nem állítható ki, előbb a különbözetet kell rendezni.`;
}

/**
 * „Nincs díjbekérő” jelzés: ennyi nap után áll be egy előre utalásos rendelésnél,
 * amelyhez díjbekérőt nem állítottak ki (acrobot, 2026-10-27 17:01, barracuda
 * kérdésére). NEM a 8 nap: ha senki nem állított ki díjbekérőt, a 8 napos
 * fizetési határidő el sem indult, tehát nyolc napot várni azt jelentené, hogy a
 * vevő a rendelés után tíz-tizenegy napig sem kap fizetési felszólítást.
 */
export const WEBSHOP_PROFORMA_MISSING_AFTER_DAYS = 2;

export interface WebshopOrderProforma {
  id: string;
  status: "DRAFT" | "ISSUING" | "ISSUED" | "ISSUE_FAILED";
  number: string | null;
  /** ÉÉÉÉ-HH-NN, Budapest. */
  dueDate: string | null;
  /** A kiküldés állapota a bizonylaton (`BillingEmailStatus`); még nem ment ki: `null`. */
  emailStatus: string | null;
  /** The last send got no answer: `emailStatus` is FAILED, but the letter may have arrived. */
  emailUnanswered?: true;
  expired: boolean;
  /** A díjbekérő bruttó összege, tizedesponttal; kiállítás előtt `null`. */
  grossAmount: string | null;
}

/**
 * MEGJÖTT A PÉNZ (bb3a6bd5): a banki párosításból vagy kézi rögzítésből. A
 * rendelésen „Kifizetve” áll helyette, nem „Utalásra vár”.
 */
export interface WebshopTransferReceipt {
  source: "BANK_PAIRING" | "MANUAL";
  /** ÉÉÉÉ-HH-NN, a jóváírás napja. */
  receivedOn: string;
  reference: string;
  /** Tizedesponttal. */
  amount: string;
  currency: string;
  /** Kézi rögzítésnél ki (a megjelenítendő név); párosításnál `null`. */
  recordedBy: string | null;
  /**
   * The transfer paid an advance proforma (card d31a66a3): part of the order is paid, and the order's invoice is not the
   * whole-order invoice. False for a whole-order proforma, which the OS invoices once the transfer is in (S1).
   */
  advance: boolean;
}

/**
 * AZ ELŐLEG UTÁNI HÁTRALÉK BEÉRKEZÉSE (kártya d31a66a3, S3): ugyanaz az alak, mint az előleg beérkezése, csak nincs előleg-jele.
 * Az összeg a webshop szerinti maradék.
 */
export type WebshopBalanceReceipt = Omit<WebshopTransferReceipt, "advance">;

/**
 * A SZÁMLÁZZ.HU ÁLTAL KIÁLLÍTOTT SZÁMLA (bb3a6bd5): előre utalásnál a
 * kifizetett díjbekérőből az Autokassza állítja ki, és a kimenő továbbítás
 * hozza be. `link`: miből tudjuk, hogy ehhez a rendeléshez tartozik; a
 * `BUYER_AMOUNT` gyenge (csak a vevő és az összeg egyezik), ellenőrizendő.
 */
export interface WebshopExternalInvoice {
  /** Az `ExternalBillingDocument` azonosítója (Számlázás, külső bizonylat). */
  id: string;
  number: string;
  link: "ORDER_NUMBER" | "PROFORMA_NUMBER" | "BUYER_AMOUNT";
  /** A számla saját kifizetései szerint ki van egyenlítve. */
  paid: boolean;
  paidOn: string | null;
}

/** A kézi rögzítés bemenete: a jóváírás napja és a banki hivatkozás. */
export interface WebshopTransferReceiptInput {
  receivedOn: string;
  reference: string;
}

/**
 * LEJÁRT-E A DÍJBEKÉRŐ: a határidő napja már elmúlt (a határidő napján még
 * nem). Ki nem állított díjbekérőnek nincs lejárata.
 */
export function webshopProformaExpired(
  proforma: { status: string; dueDate: string | null },
  today: string,
): boolean {
  return (
    proforma.status === "ISSUED" &&
    proforma.dueDate !== null &&
    proforma.dueDate < today
  );
}

export type WebshopOrderPaymentState =
  | "AWAITING"
  /** Cash on delivery or pay at the store, nothing taken yet (card 40b2df5e): no money is held anywhere, the customer pays on receipt. */
  | "ON_RECEIPT"
  | "AUTHORIZED"
  | "CAPTURED"
  /** An advance arrived by transfer, the balance not yet (card d31a66a3, 2b): part of the order is paid. */
  | "PARTIALLY_CAPTURED"
  | "PARTIALLY_REFUNDED"
  | "REFUNDED"
  | "CANCELED"
  | "FAILED";

export const WEBSHOP_ORDER_PAYMENT_STATE_LABELS: Record<
  WebshopOrderPaymentState,
  string
> = {
  AWAITING: "Fizetésre vár",
  ON_RECEIPT: "Átvételkor fizet",
  AUTHORIZED: "Zárolva",
  CAPTURED: "Levonva",
  PARTIALLY_CAPTURED: "Előleg fizetve",
  PARTIALLY_REFUNDED: "Részben visszatérítve",
  REFUNDED: "Visszatérítve",
  CANCELED: "Megszakítva",
  FAILED: "Sikertelen",
};

export interface WebshopOrderListItem {
  id: string;
  /** A webshop sorszáma (`display_id`); egyedi rendelésszám még nincs döntve. */
  displayId: number;
  createdAt: string;
  total: number;
  currency: string;
  customer: {
    name: string | null;
    email: string;
    phone: string | null;
    isNew: boolean;
    unsuccessfulOrderCount: number;
    hasOtherOpenOrder: boolean;
    guest: boolean;
  };
  shipping: {
    method: string | null;
    pickupPoint: string | null;
    /** A GLS-pont fajtája (a webshop mentett pont-adatából); más szállítónál `null`. */
    pointKind: WebshopPointKind | null;
    /** „Bolti átvétel”: a feldolgozási sáv és a „Feladásra vár” ettől függ. */
    storePickup: boolean;
  };
  payment: {
    /** A felületen álló név: „Stripe”, „Utánvét”, vagy „Egyéb (<azonosító>)”. */
    method: string | null;
    state: WebshopOrderPaymentState | null;
    /** A kártyás zárolás lejárata (a webshop számolja); `null`, ha nincs zárolás. */
    holdExpiresAt: string | null;
    /** A zárolás két napon belül lejár, vagy lejárt, és a rendelés még nincs kiszállítva. */
    holdWarning: WebshopHoldWarning;
  };
  /** A kiállított számla száma; az OS saját rekordja (`WEBSHOP_ORDER` forrású bizonylat). */
  invoiceNumber: string | null;
  /** Az aktív csomag száma a szállítónál, ha van (a kereső ezt is nézi). */
  parcelNumber: string | null;
  /**
   * „Lejárt díjbekérő” (Balázs, 2026-10-06 16:41 UTC): a díjbekérő határideje
   * elmúlt. Automatikusan semmi nem történik; kézzel törölhető vagy
   * újraküldhető.
   */
  proformaExpired: boolean;
  /**
   * „Nincs díjbekérő” (commerce-audit-p1, P1/6, acrobot 2026-10-27): egy előre
   * utalásos rendelés két napja áll, a pénz nem jött meg, és díjbekérőt SOHA
   * nem állítottak ki hozzá (nincs mit lejárttá jelölni, ezért a „Lejárt
   * díjbekérő” sem jelez). Csak jelzés: a rendszer semmit nem zár.
   */
  proformaMissing: boolean;
  /** Az előre utalás pénze megjött (bb3a6bd5): a listán „Kifizetve”. */
  transferReceived: boolean;
  /**
   * LEMONDOTT VAGY SIKERTELENÜL LEZÁRT RENDELÉS, AMINEK AZ ÁTUTALÁSA BEÉRKEZETT (cards 3aa69811, 33b57a00): `due`, amíg valaki
   * nem rögzíti, hogy visszautalta („Visszautalandó”), utána `sent` („Visszautaltuk”). Minden más rendelésen, és egy régi
   * webshopnál hiányzik.
   */
  transferRefund?: "due" | "sent";
  /** With `transferRefund`: what is owed back, or what was sent (a canceled order's `total` reads 0). Missing with an older shop. */
  transferRefundAmount?: number;
  /**
   * AKTÍV KÉSZLETHIÁNY a rendelésen (card ac167fc2): a nyitott (OPEN) és a megállapodott (AGREED) hiányok száma; `null`, ha nincs.
   * Az OS saját rekordja (`WebshopOrderShortage`), a rendelés a webshopban marad.
   */
  stockShortage: { open: number; agreed: number } | null;
  status: {
    code: WebshopOrderStatus | null;
    label: string | null;
    changedAt: string | null;
    stale: boolean;
  };
  /** Canceled in the shop (card cc4a8ccb): `status.label` reads „Lemondva”, the order is not open and waits for nothing. */
  cancelled?: true;
  /** `WebshopConfirmationMissing`: a day after it was placed. Missing: nothing to say. */
  confirmationMissing?: WebshopConfirmationMissing;
  /**
   * SZÁMLA HIÁNYZIK (kártya 5f3248f4): a rendelés a futárnál vagy a vevőnél van (Kiszállítás, Megrendelés lezárva), és nincs kiállított
   * számlája. A bolti átvétel, amelyet kimondva nyugtával zártak le, nem ilyen. Hiányzik, ha nincs mit jelezni, vagy régi a webshop.
   */
  invoiceOwed?: true;
  /** Melyik számlálóba esik (legfeljebb egybe, plusz az elavult külön). */
  stage: Exclude<WebshopOrderStage, "stale"> | null;
  relatedOrder: { id: string; role: "pickup" | "parent" } | null;
}

export type WebshopOrderView = "open" | "all";
export type WebshopOrderSortField =
  "displayId" | "createdAt" | "customer" | "total" | "status";

export interface WebshopOrderListQuery {
  /** `due`: the canceled orders whose transfer still has to be sent back; they are found in either view (card 3aa69811). */
  transferRefund?: "due";
  view?: WebshopOrderView;
  stage?: WebshopOrderStage;
  q?: string;
  /** ÉÉÉÉ-HH-NN, a leadás napja, a kettő zárt intervallum. */
  from?: string;
  to?: string;
  /** `cancelled`: canceled in the shop, which is not a business status (card cc4a8ccb). */
  status?: WebshopOrderStatus | "cancelled";
  shippingMethod?: string;
  paymentMethod?: string;
  paymentState?: WebshopOrderPaymentState;
  invoice?: "issued" | "missing";
  /** `due`: the `invoiceOwed` ones; found in either view, the closed ones too (card 5f3248f4). */
  invoiceOwed?: "due";
  customerType?: "registered" | "guest";
  newCustomer?: boolean;
  /** `active`: csak a nyitott (OPEN vagy AGREED) készlethiányos rendelések (card ac167fc2). */
  shortage?: "active";
  sort?: WebshopOrderSortField;
  direction?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export interface WebshopOrderListResponse {
  items: WebshopOrderListItem[];
  /** A szűrés utáni darabszám (nem a lapé). */
  total: number;
  page: number;
  pageSize: number;
  /** A számlálók a nézet szerint (Nyitott/Összes), a többi szűrőtől függetlenül. */
  counters: Record<WebshopOrderStage, number>;
  /** A nyitott (OPEN vagy AGREED) készlethiányos rendelések száma a nézetben, a többi szűrőtől függetlenül (card ac167fc2). */
  shortageOrders: number;
  /** A visszautalásra váró lemondott rendelések száma, a nézettől és a többi szűrőtől függetlenül (card 3aa69811). */
  transferRefundDue: number;
  /**
   * Hány átadott rendelésnek nincs számlája (`invoiceOwed`), a nézettől és a többi szűrőtől függetlenül. `null`: nem tudjuk (a webshop
   * még nem adja ki az átadott rendeléseket, vagy most nem olvasható), és ez nem nulla.
   */
  invoiceOwed: number | null;
  /** A szűrők választéka: a ténylegesen előforduló módok. */
  shippingMethods: string[];
  paymentMethods: string[];
  /** Igaz, ha a webshop több rendelést tart, mint amennyit az OS egy körben beolvas. */
  truncated: boolean;
}

/** Egy cím a rendelésen, a felületre összerakva. */
export interface WebshopOrderAddress {
  name: string | null;
  company: string | null;
  /** „1117 Budapest, Fehérvári út 24.” */
  line: string | null;
  countryCode: string | null;
  phone: string | null;
  /** A cím mezőnként, a szerkesztő párbeszédhez (a webshop saját alakjából). */
  fields: Omit<WebshopOrderAddressInput, "kind">;
}

export interface WebshopOrderLine {
  id: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  unitPrice: number;
  total: number;
  /**
   * AZ OS KÉSZLETE a tétel cikkszámára, a rendelés megnyitásakor számolva (nem tárolva), és CSAK a szállítás előtti rendelésen
   * (a kiszállítás levonja a készletet, utána az összevetés hamis jelzést adna). `null`: nincs mit összevetni (nincs cikkszám, nem
   * követett vagy csomag termék, vagy a rendelés már szállítás alatt/lezárt). A mező hiánya ugyanezt jelenti.
   */
  stockOnHand?: number | null;
  /** Igaz, ha a rendelt mennyiség meghaladja az OS készletét: a készlethiányt az ügyintéző még nem látta, amíg ezt ki nem teszi a felület. */
  exceedsStock?: boolean;
  /** A bought gift card: its price is the card's value, so it cannot be set by hand. */
  giftCard?: true;
  /** A line named by hand: no product behind it. */
  custom?: true;
}

/** A feldolgozási sáv egy lépése (a prompt 5. pontja). */
export interface WebshopOrderStep {
  key: string;
  label: string;
  detail: string;
  state: "done" | "current" | "blocked" | "todo";
  /** The end of an order that did not succeed (cancelled or closed unsuccessfully): reached, and no tick on it. */
  unsuccessful?: true;
}

export interface WebshopOrderHistoryEntry {
  at: string;
  text: string;
  /**
   * A sor státuszlevele a webshopból (commerce #479): a legutóbbi küldés,
   * az újraküldésekkel együtt; `null`, ha nem ment levél (vagy a levélküldés
   * ki van kapcsolva).
   */
  mail: WebshopOrderMailState | null;
}

export interface WebshopOrderMailState {
  /** `collected`: a collecting test shop kept the mail, it reached nobody (task teszt-levelgyujto-commerce). */
  status: "sent" | "failed" | "pending" | "collected";
  at: string;
  /** Hányszor küldték újra (az első küldésen felül). */
  resent: number;
}

/**
 * A státuszlevél sorsa egy váltás vagy újraküldés után (commerce #479). Az okok
 * a webshopéi: `not_requested`, `mail_off`, `no_mail_for_status`, `no_email`,
 * `already_sent`, `shipped_mail_sent`, `failed`.
 */
export type WebshopStatusMailOutcome =
  { sent: true } | { sent: false; reason: string };

/**
 * A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSÁNAK INDOKA (kártya 33a0d3c7): kötelező, szabad szöveg, a naplóba kerül. Az alsó határ nem kényelem:
 * egy "x" vagy "ok" indok nem indok, és a napló épp az indokért van.
 */
export const SHIPPING_OVERRIDE_REASON_MIN = 10;

/**
 * A KAPU 409-ES MONDATÁNAK ELEJE: a felület ebből ismeri fel, hogy a váltást a kiszállítási kapu tartotta vissza (és nem egy másik
 * ütközés, például egy elavult lap), és csak akkor kínálja a felülbírálást. A mondatot a szerver ezzel kezdi (`shippingGateRefusal`).
 */
export const SHIPPING_GATE_SENTENCE_PREFIX = "A Kiszállítás előtt kell:";
export const SHIPPING_OVERRIDE_REASON_MAX = 500;

/**
 * A BOLTI ÁTVÉTEL LEZÁRÁSA SZÁMLA NÉLKÜL (acrobot 85698): az OS rákérdez, nem tilt. Az elutasítás mondatának eleje, ebből ismeri fel a
 * felület, hogy a lezárás a számla kérdésén állt meg.
 */
export const PICKUP_INVOICE_SENTENCE_PREFIX =
  "Ehhez a rendeléshez nincs kiállított számla.";
/** A till receipt is not a choice: an order collected and paid in the shop is always invoiced (Balázs, 2026-12-31). `later`: the invoice is still to come. */
export const WEBSHOP_PICKUP_CLOSE_CHOICES = ["later"] as const;
export type WebshopPickupCloseChoice =
  (typeof WEBSHOP_PICKUP_CLOSE_CHOICES)[number];
/**
 * A BOLTI ÁTVÉTEL PÉNZE MÉG NINCS NÁLUNK, és a lezárás sem hozza meg (barracuda 85961). `shared_card`: egy vegyes kosár kártyája, amelyet a
 * MÁSIK rendelés Kiszállítása terhel meg. `card`: nincs élő zárolás, és a link sincs kifizetve (feloldott zárolás, kettéválasztott rendelés új fele). `balance`: csak az előleg jött meg.
 */
export type WebshopPickupUnpaid =
  "transfer" | "balance" | "shared_card" | "card" | "unknown";

/**
 * JELEK, AMELYEKET KÉZZEL IS LEHET RENDEZNI (kártya 95d0169f). Amit a rendszeren kívül intéztek el, azt a jel magától nem veszi észre, és egy
 * jel, amelyet senki nem tud levenni, arra tanít, hogy ne nézzük a listát.
 *
 * - `placement_letter`: a leadáskor menő levelet kézzel küldték el;
 * - `pickup_unpaid`: a pénz nélkül lezárt átvételt kifizették a pénztárnál;
 * - `invoice`: a lezárt rendeléshez nem készül számla (visszahozott áru, sztornózott számla); a „Számla hiányzik” csempéről is leveszi.
 */
export const WEBSHOP_ORDER_SIGNALS = [
  "placement_letter",
  "pickup_unpaid",
  "invoice",
] as const;
export type WebshopOrderSignalKind = (typeof WEBSHOP_ORDER_SIGNALS)[number];
export const WEBSHOP_SIGNAL_REASON_MIN = 10;
export const WEBSHOP_SIGNAL_REASON_MAX = 500;

export interface WebshopOrderSignal {
  signal: WebshopOrderSignalKind;
  /** Az a tény, amelyre a rendezés szól. Ha megváltozik, a jel újra él: a rendezés egy látott állapotról szólt, nem a rendelésről örökre. */
  basis: string;
  settled?: WebshopSignalSettlement;
}
export interface WebshopSignalSettlement {
  by: string | null;
  at: string;
  reason: string;
}
/** Melyik jelről van szó, ahogy a lap mutatta; ennyi kell egy rendezés visszavonásához. */
export type WebshopSignalRef = Pick<WebshopOrderSignal, "signal" | "basis">;
export type WebshopSignalSettleInput = WebshopSignalRef & { reason: string };

/**
 * A BANK ÁLTAL VISSZAKÜLDÖTT KÁRTYÁS VISSZATÉRÍTÉS A RENDELÉSEN, ÉS A RENDEZÉSE (kártya a8daad20). A webshop megjegyzése (`card_refunds_sent_back`);
 * a rendezés is ott áll, mert a webshopnak tudnia kell róla: egy későbbi lemondás különben még egyszer visszaküldené a pénzt.
 *
 * Hogyan rendezték (lemondáskor mást jelentenek, ezért a kezelő mondja meg, alapértelmezés nincs):
 * - `transferred`: átutalta; a webshop nem látja, tehát levonja;
 * - `at_stripe`: a Stripe-ban küldte vissza, ugyanarra a kártyára; a webshop látja a Stripe egyenlegén, tehát nem vonja le, és ha az is visszajön,
 *   a jelzés újra megszólal. Közös fizetésnél nem választható: onnan a webshop nem tudná, melyik rendelésé a pénz;
 * - `in_shop`: a webshop adminjából térítette vissza újra; a webshop már beszámolta;
 * - `customer_has_it`: most nem küldött semmit, a pénz megvan a vevőnek; csak elfedettnél (`covered`), vagy ha egyszer már elküldték
 *   (`WEBSHOP_SENT_BACK_SENT`).
 */
export const WEBSHOP_SENT_BACK_HOW = [
  "transferred",
  "at_stripe",
  "in_shop",
  "customer_has_it",
] as const;
export type WebshopSentBackHow = (typeof WEBSHOP_SENT_BACK_HOW)[number];
/** Ezután a vevőnek meglehet a pénz akkor is, ha a jelzés újra megszólal; a Stripe-ban küldött visszatérítés viszont maga is visszajött. */
export const WEBSHOP_SENT_BACK_SENT: readonly WebshopSentBackHow[] = [
  "transferred",
  "in_shop",
];
export interface WebshopSentBackSettlement {
  how: WebshopSentBackHow;
  amount: number;
  by: string;
  at: string;
  reason: string;
}
/** Melyik megjegyzésről van szó, ahogy a lap mutatta. */
export interface WebshopSentBackRef {
  /** A bukott visszatérítés a webshopban. */
  refundId: string;
  /** Ugyanaz a Stripe-ban. */
  stripeId: string;
  /** A webshop nem tudja, megvan-e a vevőnek: a fizetésen van olyan pénz is, amelyről nem látszik, mire ment. */
  covered: boolean;
}
export interface WebshopSentBackRefund extends Omit<
  WebshopSentBackRef,
  "covered"
> {
  amount: number;
  /** Vegyes kosár közös fizetése. */
  shared: boolean;
  /** Hiányzik: a webshop régebbi kiadása írta, a rendezést még nem ismeri. */
  covered?: boolean;
  settled?: WebshopSentBackSettlement;
  /** Korábbi rendezések, a legrégebbi elöl: azóta más derült ki a pénzről, ezért a jelzés újra megszólalt. Hiányzik, ha nem volt. */
  settledBefore?: WebshopSentBackSettlement[];
  /** Átutalták, és a Stripe szerint a pénz oda is visszament: a vevőnél kétszer lehet. */
  evenAtStripe?: true;
}
export interface WebshopSentBackSettleInput extends WebshopSentBackRef {
  how: WebshopSentBackHow;
  reason: string;
}

/** Az elutasítás és az ablak közös mondatának eleje. */
export const PICKUP_UNPAID_SENTENCE_PREFIX =
  "Ennek a rendelésnek a pénze még nincs nálunk.";
const PICKUP_UNPAID_WHY: Record<WebshopPickupUnpaid, string> = {
  transfer: "Az átutalás nem érkezett meg.",
  balance: "Csak az előleg érkezett meg, a hátralék nem.",
  shared_card:
    "A kártyát a kosár másik rendelésének Kiszállítása terheli meg, és az még nem történt meg.",
  card: "A kártyán nincs zárolt összeg, és a fizetési linket nem fizették ki.",
  unknown: "Az OS nem lát beérkezett fizetést.",
};
export const pickupUnpaidSentence = (why: WebshopPickupUnpaid): string =>
  `${PICKUP_UNPAID_SENTENCE_PREFIX} ${PICKUP_UNPAID_WHY[why]}`;

/**
 * A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20 08:17 UTC, a Kiszállítás kivétele a kapu alól; acrobot 57771): ritkán, de a kolléga viszi ki a csomagot, ilyenkor
 * csomag nincs, SZÁMLA viszont kell. Nem felülbírálás: külön, kimondott választás a Kiszállítás gombnál, saját naplósorral (ki, mikor, ok). Az ok állandó, a
 * kezelő nem ír indokot: a választás maga az ok.
 */
export const PERSONAL_DELIVERY_REASON =
  "Személyes kiszállítás: a kolléga viszi ki, csomag nélkül.";

/**
 * ELŐBB A VISSZAIGAZOLÁS (kártya b0720d6d, acrobot 85593): az ÁSZF szerint a szerződés a visszaigazoló levéllel jön létre, és az a
 * „Visszaigazolva” állapottal megy ki. Ha egy új rendelést egyenesen előreléptetnek, az OS előbb ezt a lépést végzi el, a levéllel együtt.
 * A sikertelen lezárás nem visszaigazolás.
 */
export function webshopConfirmsFirst(
  from: WebshopOrderStatus | null,
  to: WebshopOrderStatus,
): boolean {
  return (
    from === "pending_processing" &&
    to !== "pending_processing" &&
    to !== "confirmed" &&
    to !== "closed_unsuccessfully"
  );
}

export interface WebshopOrderStatusChangeResult {
  order: WebshopOrderDetail;
  mail: WebshopStatusMailOutcome;
  /** A kért lépés előtt a rendelés visszaigazolva is lett (`webshopConfirmsFirst`): ennek a levelének a sorsa. */
  confirmation?: WebshopStatusMailOutcome;
  /**
   * A rendelés visszaigazolva lett, de a KÉRT lépés elmaradt: a mondat megmondja, miért. Nem hiba-válasz, mert az első lépés megtörtént,
   * és az `order` már azt mutatja.
   */
  stopped?: string;
  /** Igaz, ha a Kiszállítás a kapu felülbírálásával ment át (a napló az indokot tartalmazza). */
  shippingGateOverridden?: boolean;
  /** Igaz, ha a Kiszállítás személyes kiszállításként ment át (csomag nélkül; a napló tartalmazza, ki és mikor). */
  personalDelivery?: boolean;
}

/** Egy jóváírás a rendelésen: a Medusa `credit_lines` sora (kártya e62a1a64). `other`: ismeretlen hivatkozás, nem találgatjuk. */
export interface WebshopOrderCredit {
  id: string;
  kind: "loyalty" | "gift_card" | "other";
  label: string;
  /** a jóváírt összeg (pozitív, a végösszeget csökkenti) */
  amount: number;
  /** Written back since, to the gift card or the customer's points (cards d305e78a, b5677bad); `amount` and `points` are already without it. Absent: nothing went back. */
  returned?: number;
  /** a beváltott pontok száma (csak hűségpontnál, ha a sor megmondja) */
  points: number | null;
}

export interface WebshopOrderDetail {
  id: string;
  displayId: number;
  createdAt: string;
  currency: string;
  status: WebshopOrderListItem["status"];
  /**
   * A webshopban lemondták (Medusa admin), és az üzleti státusz ezt nem mondja: a fejléc „Lemondva”, léptetni nem lehet. A
   * tárolt státuszkód nem íródik át. A „Sikertelenül lezárt” maga mondja le a rendelést, az nem kap jelzést.
   */
  cancelled?: true;
  /** Ugyanaz a jel, mint a listán. */
  confirmationMissing?: WebshopConfirmationMissing;
  /** A kézzel is rendezhető jelek, a rendezettek is; hiányzik, ha egy sincs. A jelek saját mezői a rendezés után is a mai tényt mondják. */
  signals?: WebshopOrderSignal[];
  /** A bank által visszaküldött visszatérítések, a rendezettek is; hiányzik, ha egy sincs. */
  sentBackRefunds?: WebshopSentBackRefund[];
  /** `WebshopPlacementLetterMissing`. Hiányzik: a levél kiment, vagy nincs mit mondani. */
  placementLetterMissing?: WebshopPlacementLetterMissing;
  /** A webshop átmenet-táblájából: ide léptetheti a kezelő most. */
  nextStatuses: { status: WebshopOrderStatus; label: string }[];
  /**
   * Egy vegyes kosár szállított rendelése, amelynek a bolti (élő állatos) rendelése még nem jött létre: a „Sikertelenül
   * lezárt” lépés előtt ezt ki kell mondani. `cardHeld`: a kártyán mind a két rész összege zárolva van; `closeCancels`: a
   * lezárás lemondja a rendelést a webshopban, tehát a zárolás is feloldódik (kiszállítás alatt álló rendelésnél nem).
   * Hiányzik, ha nincs ilyen, vagy a webshop még nem küldi.
   */
  pickupMissing?: { cardHeld: boolean; closeCancels: boolean };
  /**
   * Bolti átvétel, amelyhez még nincs számla: a „Lezárva” lépés rákérdez. `stockByInvoice`: a készletet és a bolt foglalását a számla
   * rendezi (`WEBSHOP_STOCK_SETTLE`), tehát számla nélkül egyik sem változik.
   */
  pickupInvoiceMissing?: {
    stockByInvoice: boolean;
    /** A számla kiállítása folyamatban van, vagy az eredménye bizonytalan. */
    issuing?: true;
  };
  /** Bolti átvétel, amelynek a pénze nincs nálunk: a „Lezárva” lépés előtt ezt ki kell mondani, lezárva is látszik. */
  pickupUnpaid?: WebshopPickupUnpaid;
  /**
   * Hogyan zárták le a bolti átvételt számla vagy pénz nélkül: ki, mikor, mit választott. Hiányzik, ha azóta van számla és megjött a pénz,
   * vagy a lezárás nem az OS-ben történt.
   */
  pickupClosed?: {
    at: string;
    by: string | null;
    /** `receipt`: closed on a till receipt before 2026-12-31, when it could still be chosen; only read. */
    invoice: WebshopPickupCloseChoice | "receipt" | null;
    receiptNumber: string | null;
    unpaid: WebshopPickupUnpaid | null;
  };
  customer: {
    name: string | null;
    email: string;
    phone: string | null;
    isNew: boolean;
    guest: boolean;
    /**
     * A vevő korábbi, sikertelenül lezárt rendelései és a másik nyitott
     * rendelése, ahogy a lista is mutatja (a webshop áttekintéséből). `null`:
     * nem olvasható most; vendég és első rendelés esetén 0 és `false`.
     */
    unsuccessfulOrderCount: number | null;
    hasOtherOpenOrder: boolean | null;
  };
  /**
   * A CSOMAGFELADÁS ELŐNÉZETE, ugyanabból, amiből a feladás dolgozik
   * (`parcelInputOf`): a gomb előtt kiderül, ha valami hiányzik, és látszik az
   * utánvét. `null`: bolti átvétel, nincs csomag.
   */
  dispatchPreview: {
    ready: boolean;
    reason: string | null;
    codHuf: number | null;
  } | null;
  billingAddress: WebshopOrderAddress | null;
  shippingAddress: WebshopOrderAddress | null;
  shipping: {
    method: string | null;
    storePickup: boolean;
    /** `MPL`: the Magyar Posta's own MPL (card 0588e52b). */
    carrier: "FOXPOST" | "GLS" | "MPL" | null;
    pickupPoint: {
      id: string | null;
      name: string;
      address: string | null;
      /** A GLS-pont fajtája; Foxpostnál `null`. */
      kind: WebshopPointKind | null;
      /**
       * A Foxpost-pont típusa a vevő szavaival (`foxpostPointType`): „FOXPOST
       * automata”, „Packeta Z-BOX”, „Packeta Z-Pont / átvevőhely”. MPL-nél a
       * pont fajtája (`mplPointType`): „Posta”, „MPL Postapont”, „MPL
       * csomagautomata”. GLS-nél és típus nélkül `null`.
       */
      type: string | null;
    } | null;
  };
  lines: WebshopOrderLine[];
  /**
   * WHICH GOODS THE INVOICE DOES NOT TAKE FROM STOCK (`WEBSHOP_STOCK_SETTLE`, card 24a40d20): before issue what it will
   * not take, after issue what it did not; absent or empty: nothing to say.
   */
  stockWarnings?: string[];
  totals: {
    subtotal: number;
    discount: number;
    shipping: number;
    /** Az utánvét kezelési díja (külön díjsor a webshopban). */
    codFee: number;
    /**
     * A rendelés jóváírásai (kártya e62a1a64): a beváltott hűségpont és az ajándékkártya. A `total` ezek UTÁN számolt összeg, tehát
     * `subtotal + shipping + codFee - discount - a jóváírások = total`; enélkül a sorok nem adják ki a végösszeget.
     */
    credits: WebshopOrderCredit[];
    total: number;
  };
  payment: {
    method: string | null;
    state: WebshopOrderPaymentState | null;
    /** A zárolt (engedélyezett) összeg. */
    authorized: number | null;
    /** Amit a Kiszállításkor levonunk: a rendelés mostani végösszege. */
    toCapture: number;
    captured: number;
    refunded: number;
    /** A Stripe PaymentIntent azonosítója (`pi_…`); más szolgáltatónál `null`. */
    stripePaymentIntentId: string | null;
    /** Jóváírásokkal (ajándékkártya, pont) teljesen kifizetett rendelésen a fedezett összeg; egyébként hiányzik. */
    paidByCredits?: number;
  } | null;
  invoiceNumber: string | null;
  /**
   * A rendelés bizonylata a Számlázásban, ha van: a vázlat, a kiállítás alatti
   * és az elutasított is (az adatlap ebből linkel, és ebből mondja meg, miért
   * nincs még szám).
   */
  invoice: {
    id: string;
    status: "DRAFT" | "ISSUING" | "ISSUED" | "ISSUE_FAILED";
    number: string | null;
  } | null;
  /**
   * THE ORDER'S STORNO'D INVOICE (card 24a40d20), the latest one, or `null`. It does not count as the order's invoice
   * (`invoice` and `finalInvoice` leave it out), so a new one can be made; the lines stay locked.
   */
  cancelledInvoice?: {
    id: string;
    number: string | null;
  } | null;
  /**
   * THE ADVANCE INVOICE (card d31a66a3, S2): made from the advance proforma once the advance transfer is in, issued by the OS.
   * `null` until it is made. Like `invoice`, the draft, the issuing and the refused one show too.
   */
  advanceInvoice: {
    id: string;
    status: "DRAFT" | "ISSUING" | "ISSUED" | "ISSUE_FAILED";
    number: string | null;
  } | null;
  /**
   * THE FINAL INVOICE ON THE BALANCE (card d31a66a3, S4): made once the balance came in, deducting the advance invoice, the
   * whole order's lines. `null` until it is made; the draft, the issuing and the refused one show too.
   */
  finalInvoice: {
    id: string;
    status: "DRAFT" | "ISSUING" | "ISSUED" | "ISSUE_FAILED";
    number: string | null;
  } | null;
  /**
   * A rendelés szállítólevele (kártya 0a14f739 C/1): a kiállított számla
   * tételeiből, a Számlázz.hu-n át. Amíg nem készült, `null`.
   */
  deliveryNote: {
    id: string;
    status: "DRAFT" | "ISSUING" | "ISSUED" | "ISSUE_FAILED";
    number: string | null;
  } | null;
  /**
   * ELŐRE UTALÁS (kártya bb3a6bd5): a rendelést előre, átutalással fizetik.
   * Ilyenkor a „Díjbekérő kiküldése” gomb áll az adatlapon.
   */
  bankTransfer: boolean;
  /**
   * A rendelés díjbekérője, ha készült: a Számlázz.hu-n kiállítva, és az OS
   * kiküldő útján elküldve (a Számlázz.hu sosem küld). `expired`: a fizetési
   * határidő (8 nap, Balázs 2026-10-06) elmúlt; ilyenkor SEMMI automatikus
   * nem történik, a rendelés „Lejárt díjbekérő” jelöléssel áll (Balázs,
   * 2026-10-06 16:41 UTC).
   */
  proforma: WebshopOrderProforma | null;
  /** Az előre utalás beérkezése, ha már rögzítve van; különben `null`. */
  transferReceipt: WebshopTransferReceipt | null;
  /** Az előleg utáni hátralék beérkezése (kártya d31a66a3, S3), ha rögzítve van; különben `null`. */
  balanceReceipt: WebshopBalanceReceipt | null;
  /**
   * A még várt hátralék, tizedesponttal (a rendelés végösszege mínusz a beérkezett előleg), amíg az előleg megjött és a hátralék
   * még nem; minden más esetben `null`. Ezt az összeget rögzíti a "Hátralék beérkezett" gomb, és ezt fogadja el a webshop.
   */
  balanceDue: string | null;
  /** A Számlázz.hu számlája, ha bejött és a rendeléshez köthető; különben `null`. */
  externalInvoice: WebshopExternalInvoice | null;
  /** A vevő OS-partnere, ha a számlázás már bekötötte (Medusa-kötés); különben `null`. */
  osCustomer: {
    id: string;
    customerNumber: string;
    displayName: string;
  } | null;
  /** A belső megjegyzés: csak az OS-é, a vevő nem látja. */
  internalNote: { text: string; updatedAt: string } | null;
  /**
   * A vevő megjegyzése és a szállítónak szóló üzenet (commerce #493: a pénztár
   * kéri be, a rendelés metaadatán áll). `null`: nincs.
   */
  notes: { customer: string | null; carrier: string | null };
  /** Szerkeszthető-e most a két megjegyzés, és ha nem, miért. */
  notesEdit: {
    customer: { allowed: boolean; reason: string | null };
    carrier: { allowed: boolean; reason: string | null };
  };
  /** Cserélhető-e most a csomagpont (commerce #494), és ha nem, miért. */
  pointEdit: { allowed: boolean; reason: string | null };
  /** Cserélhető-e most a szállítási mód (kártya 0a14f739 C/2), és ha nem, miért. */
  methodEdit: { allowed: boolean; reason: string | null };
  /** Szerkeszthető-e most a számlázási, illetve a szállítási cím, és ha nem, miért. */
  addressEdit: {
    billing: { allowed: boolean; reason: string | null };
    shipping: { allowed: boolean; reason: string | null };
  };
  /** A kártyás fizetés útja (zárolás, feloldás, fizetési link); más fizetésnél `null`. */
  cardPayment: WebshopOrderCardPayment | null;
  /**
   * THE BANK TRANSFER OF A CALLED-OFF ORDER (canceled, or closed as unsuccessful; cards 30372fb9, 33b57a00), as the shop counts it: `amount` came in by transfer and goes back
   * by hand, `sent` is a person's record that it was sent. `available: false`: the shop cannot take that record yet. `null`
   * or absent: nothing of the kind.
   */
  transferRefund?:
    | { available: false }
    | {
        available: true;
        amount: number;
        sent: { refundedOn: string; by: string; at: string } | null;
      }
    | null;
  /**
   * KÉZI VISSZATÉRÍTÉS KELL (commerce #895, kártya 527ba41e): a sikertelen lezárás a pontot és az ajándékkártyát visszaadta, de a
   * kártyán RÖGZÍTETT összeget nem térítette vissza (a feladott csomag fulfillmentjét a webshop nem mondja le, így a rendelés sem
   * mondható le). `amount` a rögzített, vissza nem térített összeg a rendelés pénznemében, `creditLines` a visszaadott jóváírás-sorok
   * száma, `at` a jelölés ideje. `null` vagy hiányzó: nincs ilyen teendő. Opcionális: a régebbi kliensek nem ismerik.
   */
  manualRefund?: {
    amount: number;
    creditLines: number;
    at: string | null;
    /**
     * LE VAN MONDVA A WEBSHOPBAN (kártya de520d71): lemondott rendelésre a webshop nem térít vissza, tehát a teendő más. A Medusa
     * rendelés státuszából; „Sikertelenül lezárt” mellett is állhat (a `cancelled` jelző ott sosem). Hiányzik: nem tudjuk.
     */
    shopCancelled?: boolean;
    /** A visszatérítés elindult, de a bank visszaküldte a pénzt (a jel `failed_refunds` listája nem üres; commerce 909d3764). */
    refundReturned?: true;
    /** Ugyanezt a bukást már jeleztük, amikor a rendelés még élt (a jel `noted_before` mezője): lehet, hogy azóta rendezték. */
    notedBefore?: true;
    /**
     * RENDEZVE (kártya abf3f8f4): a visszatérítést valaki a Stripe irányítópultján elvégezte, és a „Visszatérítve” gombbal rögzítette
     * (a webshop nem látja a Stripe-ban indított visszatérítést). A jelzés helyén ilyenkor ki és mikor áll; a lezárás nyoma megmarad.
     * `null` vagy hiányzó: még nincs rendezve.
     */
    settled?: { by: string; at: string; note: string | null } | null;
  } | null;
  /**
   * LEMONDOTT VAGY SIKERTELENÜL LEZÁRT RENDELÉS ELADOTT AJÁNDÉKKÁRTYÁI, amelyekkel teendő van (kártya b9a62a5c): `spent` a velük kifizetett
   * összeg (a rendelés pénze közben visszament), `live` az egyenleg, amivel a kártya még mindig fizet. `unknown`: a boltból nem derül ki
   * minden, `unreadable` most, `unlisted` a lista hossza miatt később sem. Hiányzik: nincs teendő. A kártya kódjából csak az utolsó négy jel jön.
   */
  soldGiftCards?: {
    cards: { last4: string; spent: number; live: number }[];
    unknown?: "unreadable" | "unlisted";
  };
  /** A rendelés aktív csomagja az OS-ben (Rendelések, 5. PR), ha van. */
  parcel: WebshopOrderParcel | null;
  /**
   * Módosíthatók-e most a tételek (mennyiség, csere, törlés), és ha nem,
   * miért (Rendelések, 6. PR).
   */
  lineEdit: { allowed: boolean; reason: string | null };
  /** What the money already in lets the total become, although the lines may change. Absent: it decides nothing. */
  lineTotalLimits?: WebshopLineTotalLimits;
  /** The VAT rate the shop puts on a line named by hand, read off this order's goods; absent where they do not agree. */
  customLineVatRate?: number;
  /** The shop's version of the order: every line operation raises it, so an edit from an old page is told apart. */
  version?: number;
  /**
   * Átállítható-e most a rendelés előre utalásra (kártya d31a66a3; Balázs, 2026-11-25: a vevő bármivel rendel, előleget kérünk,
   * és MI állítjuk át, MI készítjük a díjbekérőt), és ha nem, miért.
   */
  transferSwitch: { allowed: boolean; reason: string | null };
  /**
   * Bontható-e most a rendelés (kártya 0a14f739 C/3). Ugyanaz a határ, mint a
   * tételeké: a bontás az eredeti rendelés tételeit csökkenti. A webshop a
   * saját tiltásait (fizetett, vegyes kosár bolti fele) a kérésre mondja ki.
   */
  splitEdit: { allowed: boolean; reason: string | null };
  /**
   * A SZÉTBONTÁS KAPCSOLATA (commerce, murena 26630): `from` az eredeti
   * rendelés, ha ez belőle bontott; `into` a belőle bontott rendelések. Nem
   * a vegyes kosár párja (`relatedOrder`): annak a fizetése közös, ezé nem.
   */
  split: {
    from: { id: string; displayId: number | null } | null;
    into: { id: string; displayId: number | null }[];
    /**
     * FÉLBEMARADT SZÉTBONTÁS (acrobot 26807): a tételek már kikerültek ebből a
     * rendelésből, az új rendelés még nem jött létre. A kezelő a „Szétbontás
     * befejezése” gombbal fejezi be; a webshop a rekordból folytatja.
     * Opcionális: a régebbi kliensek nem ismerik.
     */
    unfinished?: {
      requestId: string;
      lines: { itemId: string; title: string; quantity: number }[];
    } | null;
  };
  steps: WebshopOrderStep[];
  relatedOrder: {
    id: string;
    displayId: number | null;
    role: "pickup" | "parent";
  } | null;
  history: WebshopOrderHistoryEntry[];
}

/** Foxpost csomagméret (a szállító OpenAPI-ja szerint); GLS-nél nincs. */
export const WEBSHOP_PARCEL_SIZES = ["xs", "s", "m", "l", "xl"] as const;
export type WebshopParcelSize = (typeof WEBSHOP_PARCEL_SIZES)[number];

/**
 * A RENDELÉS CSOMAGJA, ahogy az adatlap látja. A `parcelNumber` `null`, amíg a
 * létrehozás fut, vagy ha a kimenete bizonytalan (a szállítónál létrejöhetett):
 * ilyenkor új csomag csak kifejezett feloldás után indítható.
 */
export interface WebshopOrderParcel {
  carrier: "FOXPOST" | "GLS" | "MPL";
  /** A fuvarozói referencia: a rendelésszám. */
  reference: string;
  parcelNumber: string | null;
  /** Alszolgáltatói (`STUB-`) csomag: nem valódi, levél nem megy róla. */
  stub: boolean;
  size: string | null;
  codHuf: number | null;
  createdAt: string;
  /** A szállító nyilvános követő oldala, ha a címe be van állítva (különben `null`). */
  trackingUrl: string | null;
  /** Csak MPL-nél: a napi zárás, ami a csomagot lezárta; utána a Posta már nem törli. */
  dayClosedAt?: string;
}

/** A csomag állapotai a szállítónál, a legutóbbi elöl. */
export interface WebshopParcelTracking {
  events: { status: string; text: string; at: string | null }[];
  /** Mikor kérdeztük a szállítót. */
  checkedAt: string;
}

/**
 * A „Feladtuk a csomagodat” levél sorsa a csomag létrehozása után. A webshop
 * okai mellé az OS kettőt tesz: `stub` (teszt-csomagszámról nem megy levél)
 * és `failed` (a webshop nem volt elérhető; a csomag ettől még létrejött).
 */
export type WebshopShippingNoticeOutcome =
  | { sent: true }
  | {
      sent: false;
      reason:
        "mail_off" | "no_email" | "already_sent" | "stub" | "failed" | string;
    };

/** The parcel to cancel: the number on the caller's page, so that a parcel made since is not touched (card c66f0758). */
export interface WebshopOrderParcelCancel {
  parcelNumber: string;
}

/** A cancelled parcel (card 0588e52b). `trackingLeft`: the shop could not be told, so the customer still sees the cancelled number. */
export interface WebshopOrderParcelCancelResult {
  order: WebshopOrderDetail;
  trackingLeft?: true;
}

export interface WebshopOrderParcelResult {
  order: WebshopOrderDetail;
  notice: WebshopShippingNoticeOutcome;
}

/**
 * AZ MPL NAPI ZÁRÁSA (card 0588e52b, slice d2; Balázs 2026-12-12: „mi megnyomjuk”, a csomagokat postára viszik): a Posta lezárja a nap
 * MPL-csomagjait, és a feladójegyzéket adja, amit a csomagokkal együtt a postára kell vinni.
 */
export interface WebshopMplDayCloseResult {
  /** A feladójegyzék(ek) PDF-je, base64-ben. */
  manifests: string[];
  /** A lezárt csomagok a Posta tájékoztató árával (a végleges ár a feladáskor dől el). */
  parcels: { trackingNumber: string; price: number | null }[];
  /** Csak részleges zárásnál: ennyi hibát nevezett meg a Posta a lezártak mellett. */
  refused?: number;
  closedAt: string;
  /** A zárás megtörtént, de az OS nem (vagy nem mindent) tudott elmenteni belőle: a lap kiírja, és a jegyzék csak itt van meg. */
  saveError?: string;
}

/** Egy korábbi MPL-zárás, ahogy az OS elmentette (card 0588e52b). */
export interface WebshopMplDayCloseEntry {
  id: string;
  closedAt: string;
  /** Aki lezárta; `null`, ha a fiókja már nincs meg. */
  closedBy: string | null;
  parcels: { trackingNumber: string; price: number | null }[];
  refused: number;
  /** A letölthető feladójegyzékek, sorrendben. */
  manifests: { id: string; position: number }[];
  /** Ennyi feladójegyzéket adott a Posta, de az OS-be nem került be. */
  manifestsMissing: number;
}

export interface WebshopMplDayCloseListResponse {
  items: WebshopMplDayCloseEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface WebshopOrderParcelCreate {
  /**
   * Foxpostnál: ha nincs, a szállító alapértéke. MPL-nél kötelező, és
   * legfeljebb L (`WEBSHOP_MPL_PARCEL_SIZES`: az MPL mérete S, M vagy L).
   * GLS-nél nem megy.
   */
  size?: WebshopParcelSize;
  /** A csomag súlya kg-ban: csak MPL-nél, és ott kötelező. */
  weightKg?: number;
}

/** Az MPL méretei (a Posta `Item.size`: S, M, L): az XL-nek nincs MPL-mérete (card 0588e52b). */
export const WEBSHOP_MPL_PARCEL_SIZES = ["xs", "s", "m", "l"] as const;
/** Az MPL-csomag súlyának határai kg-ban (a kliens is ezt kéri). */
export const WEBSHOP_MPL_WEIGHT_MIN_KG = 0.1;
export const WEBSHOP_MPL_WEIGHT_MAX_KG = 40;

/**
 * AZ MPL-PONT FAJTÁJA A VEVŐ SZAVAIVAL, ahogy a webshop tárolta (commerce #978): a Posta típusa (PM posta, PP Postapont, CS automata),
 * vagy ha az nincs, a pont fajtája (postapont, locker). Ismeretlennél `null`.
 */
export function mplPointType(
  servicePointType: unknown,
  kind: unknown,
): string | null {
  if (servicePointType === "PM") return "Posta";
  if (servicePointType === "PP") return "MPL Postapont";
  if (servicePointType === "CS" || kind === "locker")
    return "MPL csomagautomata";
  if (kind === "postapont") return "MPL Postapont";
  return null;
}

/** Egy tételművelet (Rendelések, 6. PR). */
export type WebshopOrderLineEdit =
  | { kind: "quantity"; quantity: number }
  | { kind: "remove" }
  | { kind: "replace"; variantId: string; quantity: number }
  /** A price set by hand for this order (card 551c792e); `version` is the order the operator was looking at. */
  | { kind: "price"; unitPrice: number; version?: number };

/** One more product on an order already placed (card 551c792e), at the gross unit price the operator said on the phone. */
export interface WebshopOrderLineAdd {
  variantId: string;
  quantity: number;
  unitPrice: number;
  /** The order the operator was looking at: on any other one the shop changes nothing (a double click, a lost answer). */
  version?: number;
}

/**
 * A LINE WITH A NAME OF OUR OWN (card 551c792e, 2): something that is no product in the shop. No stock, no product page, the shop's
 * default VAT rate, and no coupon reaches it.
 */
export interface WebshopOrderCustomLineAdd {
  /** One per opened window: pressing again after a lost answer gives the same line, not a second one. */
  requestId: string;
  title: string;
  quantity: number;
  unitPrice: number;
  /** The order's total the operator was looking at; on any other one the shop changes nothing. */
  expectedTotal: number;
}

/** The name goes on the invoice's line, the shop itself takes 200. */
export const WEBSHOP_CUSTOM_LINE_TITLE_MAX = 120;
export const WEBSHOP_CUSTOM_LINE_QUANTITY_MAX = 999;

/** Whole forints, gross. The upper end is a guard against a slipped digit, not a business rule. */
export const WEBSHOP_LINE_PRICE_MIN = 1;
export const WEBSHOP_LINE_PRICE_MAX = 2_000_000;

/** THE MONEY ALREADY IN, AND THE TOTAL: one rule for the page's windows and for the server (card 551c792e). */
export interface WebshopLineTotalLimits {
  /** The total may go up to this; `null`: not above what it is now. */
  max: number | null;
  over: string;
  /** The total may not go below this; absent: it may. */
  min?: number;
  under?: string;
  /** What came in, where a lower total leaves a part of it to give back. */
  paid?: number;
}

/** What a line's new quantity or price changes the total by. Of a discounted line it is an estimate: the shop counts the discount again. */
export function webshopLineChange(
  line: Pick<WebshopOrderLine, "quantity" | "unitPrice" | "total">,
  next: { quantity?: number; unitPrice?: number },
): { difference: number; estimate: boolean } {
  const gross = line.unitPrice * line.quantity;
  const nextGross =
    (next.unitPrice ?? line.unitPrice) * (next.quantity ?? line.quantity);
  return {
    difference: Math.round(
      (nextGross - gross) * (gross > 0 ? line.total / gross : 1),
    ),
    estimate: line.total !== gross && nextGross > 0,
  };
}

/** Why the total cannot change by that much; `null`: it can. An estimate is given the one forint its rounding may miss by. */
export function webshopLineTotalRefusal(
  limits: WebshopLineTotalLimits | undefined,
  total: number,
  change: { difference: number; estimate?: boolean },
): string | null {
  if (!limits) return null;
  const next = total + change.difference;
  const slack = change.estimate ? 1 : 0;
  if (change.difference > 0 && next > (limits.max ?? total) + slack)
    return limits.over;
  if (change.difference < 0 && next < (limits.min ?? -Infinity) - slack)
    return limits.under ?? limits.over;
  return null;
}

/** Egy termékváltozat a cseréhez és az új tételhez. */
export interface WebshopVariantOption {
  variantId: string;
  title: string;
  sku: string | null;
  /** What the shop charges for it now (gross, a running sale included); `null`: the OS does not know it. */
  price?: number | null;
}

/**
 * A KÁRTYÁS FIZETÉS ÚTJA (lejáró zárolás, Balázs 2026-10-05; commerce
 * `GET /admin/order-payment`). A zárolás 7 nap után lejár; ha a szállítás
 * csúszik, a zárolást feloldjuk, és áruérkezéskor fizetési linket küldünk.
 */
export const WEBSHOP_CARD_PAYMENT_STATES = [
  "hold",
  "awaiting_payment",
  "link_sent",
  "reminded",
  "paid",
  "expired",
] as const;
export type WebshopCardPaymentState =
  (typeof WEBSHOP_CARD_PAYMENT_STATES)[number];

export const WEBSHOP_CARD_PAYMENT_STATE_LABELS: Record<
  WebshopCardPaymentState,
  string
> = {
  hold: "Zárolva",
  awaiting_payment: "Fizetésre vár",
  link_sent: "Fizetési link elküldve",
  reminded: "Emlékeztető elküldve",
  paid: "Linken fizetve",
  expired: "A fizetési link lejárt",
};

/**
 * A KÁRTYÁS FIZETÉS FELIRATA AZ ADATLAPON (card d31a66a3, nautilus 63452 a 160. és 161. teszt-rendelésen): a `paid` állapot mindig
 * „Linken fizetve” volt, pedig a `paid` a webshop saját állapota, és nem mondja meg sem azt, hogy link volt-e, sem azt, hogy a pénz
 * azóta visszament. A felirat a rendelés fizetési állapotából (`payment.state`) és a link meglétéből áll össze:
 * visszatérített kártyás rendelés „Visszatérítve” / „Részben visszatérítve”; link nélküli `paid` „Kártyáról levonva”;
 * a link után fizetett marad „Linken fizetve”. Más kártya-állapotot nem érint (a zárolás, a link és a lejárat felirata változatlan).
 */
export function webshopCardPaymentLabel(
  card: { state: WebshopCardPaymentState; link: unknown },
  paymentState: WebshopOrderPaymentState | null | undefined,
): string {
  if (card.state !== "paid")
    return WEBSHOP_CARD_PAYMENT_STATE_LABELS[card.state];
  if (paymentState === "REFUNDED") return "Visszatérítve";
  if (paymentState === "PARTIALLY_REFUNDED") return "Részben visszatérítve";
  return card.link
    ? WEBSHOP_CARD_PAYMENT_STATE_LABELS.paid
    : "Kártyáról levonva";
}

/** A zárolás lejáratának jelzése: két napon belül (`soon`) vagy már lejárt (`expired`). */
export type WebshopHoldWarning = "soon" | "expired" | null;

export interface WebshopOrderCardPayment {
  state: WebshopCardPaymentState;
  holdExpiresAt: string | null;
  holdWarning: WebshopHoldWarning;
  link: {
    sentAt: string;
    expiresAt: string;
    remindedAt: string | null;
    amount: number;
    url: string;
  } | null;
  paidAt: string | null;
  /**
   * Amit a fizetési link most fizettetne: a feloldott zárolás helyett a
   * végösszeg, vagy egy utólag hozzáadott tétel különbözete (Balázs „Mehet”,
   * 2026-10-05 18:01 UTC; a zárolás ilyenkor megmarad).
   */
  due: { amount: number; reason: "released" | "difference" } | null;
  /** „Csúszik a szállítás”: a zárolás feloldása, levél a vevőnek. */
  canRelease: boolean;
  /** „Fizetési link küldése” (újraküldés is: ugyanarra az összegre ugyanaz a link). */
  canSendLink: boolean;
}

/** Egy cím szerkesztése az adatlapról (a webshop beépített rendelés-frissítésén át). */
export interface WebshopOrderAddressInput {
  kind: "billing" | "shipping";
  lastName: string;
  firstName: string;
  company: string | null;
  /** Csak a számlázási címen: a cég adószáma (a webshop `metadata.tax_id`). */
  taxNumber: string | null;
  postalCode: string;
  city: string;
  line1: string;
  line2: string | null;
  phone: string | null;
  countryCode: string;
}

/**
 * A GLS-PONT FAJTÁJA (a webshop `gls_pickup_point.type`, a GLS saját értékei;
 * murena 26523): `parcel-shop` = ParcelShop (csomagpont), `parcel-locker` =
 * automata.
 */
export type WebshopPointKind = "parcel-shop" | "parcel-locker";

export const pointKindOf = (value: unknown): WebshopPointKind | null =>
  value === "parcel-shop" || value === "parcel-locker" ? value : null;

/**
 * A GLS SZÁLLÍTÁS NEVE a listán és az adatlapon (a GLS prompt 11. pontja):
 * GLS ParcelShop, GLS automata, GLS házhoz. Más szállítónál `null`.
 */
export function glsDeliveryLabel(input: {
  method: string | null;
  pointKind: WebshopPointKind | null;
  hasPoint: boolean;
  storePickup: boolean;
}): string | null {
  if (input.pointKind === "parcel-shop") return "GLS ParcelShop";
  if (input.pointKind === "parcel-locker") return "GLS automata";
  if (!input.storePickup && !input.hasPoint && /^gls/i.test(input.method ?? ""))
    return "GLS házhoz";
  return null;
}

/**
 * A FOXPOST-PONT TÍPUSA A VEVŐ SZAVAIVAL, ugyanúgy, ahogy a kirakat írja
 * (commerce #498, `foxpostPontTipus`; murena 26688). A Foxpost saját címkéi
 * („FOXPOST A-BOX”, „FOXPOST Z-BOX”, „Packeta Z-Pont”) közül a Z-BOX is
 * „FOXPOST” előtaggal áll, de az Packeta Z-BOX, nem FOXPOST automata. Egy
 * ismeretlen típus a Foxpost szavaival marad: abból sem lesz automata.
 */
export function foxpostPointType(variant: string | null | undefined): string {
  const raw = (variant ?? "").trim();
  const code = raw.toUpperCase().replace(/\s+/g, " ");
  if (/\bZ-?BOX\b/.test(code)) return "Packeta Z-BOX";
  if (/\bZ-?PONT\b/.test(code)) return "Packeta Z-Pont / átvevőhely";
  if (/\bA-?BOX\b/.test(code) || code === "FOXPOST") return "FOXPOST automata";
  return raw;
}

/** A szállítónak szóló üzenet felső határa: a Foxpost mezője (commerce #493). */
export const WEBSHOP_CARRIER_NOTE_MAX = 50;
/** A vevő megjegyzésének felső határa (commerce #493). */
export const WEBSHOP_CUSTOMER_NOTE_MAX = 1000;

/** Egy választható csomagpont a cseréhez (commerce #494, a pénztár listája). */
export interface WebshopPickupPointOption {
  id: string;
  name: string;
  /** „1033 Budapest, Szentendrei út 115.” */
  address: string;
  /** GLS-nél csomagpont vagy automata; Foxpostnál `null`. */
  kind: WebshopPointKind | null;
  /** Foxpostnál a pont típusa a saját szavával („FOXPOST A-BOX”); GLS-nél `null`. */
  variant: string | null;
  /** Üzemen kívüli GLS-automata: nem választható. */
  outOfOrder: boolean;
}

export interface WebshopPickupPointSearch {
  carrier: "FOXPOST" | "GLS";
  currentPointId: string | null;
  points: WebshopPickupPointOption[];
  /** Az összes találat, nem csak a lap. */
  count: number;
}

/** A szétbontás kérése: a kijelölt tételek és mennyiségük (commerce, murena 26630). */
export interface WebshopOrderSplitInput {
  lines: { itemId: string; quantity: number }[];
  /**
   * A párbeszédablak saját azonosítója: ugyanazzal a kéréssel a webshop
   * ugyanazt az új rendelést adja, tehát a dupla kattintás nem bont kétszer.
   */
  requestId: string;
}

/** A szétbontás válasza: a friss adatlap és az új rendelés. */
export interface WebshopOrderSplitResult {
  order: WebshopOrderDetail;
  created: {
    id: string;
    displayId: number | null;
    /** Az új rendelés összege; az eredetié a friss adatlapon áll. */
    total: number;
    /**
     * Kártyás rendelésnél az új rendelés „Fizetésre vár”: a linket a kezelő
     * küldi az adatlapjáról, amikor kiszállítható (acrobot 26652).
     */
    awaitingPayment: boolean;
  };
}

/**
 * A rendelés választható futáros módjai (commerce, murena 26640): a pénztár
 * szállítási osztálya és díjszámítása szerint, a rendelés tételeire.
 */
export interface WebshopShippingOption {
  id: string;
  name: string;
  /** A rendelés ÚJ szállítási díja ezzel a móddal, forintban. */
  amount: number;
  carrier: "GLS" | "FOXPOST";
  needsPoint: boolean;
  heavy: boolean;
}

export interface WebshopShippingOptions {
  currentOptionId: string | null;
  options: WebshopShippingOption[];
}

/** A szállítási mód cseréje; csomagpontos módnál a pont kötelező. */
export interface WebshopOrderMethodInput {
  optionId: string;
  pointId?: string;
}

/** A csere válasza: a friss adatlap, és ha drágult, a különbözet linkje. */
export interface WebshopOrderMethodResult {
  order: WebshopOrderDetail;
  change: {
    changed: boolean;
    previousTotal: number;
    total: number;
    /** Előjeles: pozitív, ha drágult. */
    difference: number;
    /** Drágulásnál a különbözet linkje kiment-e a vevőnek; különben `null`. */
    link: WebshopStatusMailOutcome | null;
  };
}

/** A kézi kártya-visszatérítés rendezése (kártya abf3f8f4): csak egy rövid megjegyzés; a „ki” a bejelentkezett felhasználóból jön, SOHA a kérésből. */
export const WEBSHOP_MANUAL_REFUND_NOTE_MAX = 300;
export interface WebshopOrderManualRefundSettleInput {
  note?: string;
}

export interface WebshopOrderNotesInput {
  /** Hiányzó mező: nem változik; üres szöveg: törlődik. */
  customerNote?: string;
  carrierNote?: string;
}

/**
 * A FIGYELMET KÉRŐ RENDELÉSEK (commerce-audit-p1, P1/6; acrobot 2026-10-27):
 * a webshop `GET /admin/order-attention` válaszából. Ma egy fajta, csak jelzés
 * (az OS nem zár és nem módosít semmit):
 * - `pickup_missing`: egy vegyes kosár kiszállított rendelése megvan, a bolti
 *   (élő állatos) rendelése nincs meg, a webshop újrapróbálása után sem.
 *
 * Az előre utalás lejárata NINCS itt: azt az OS a díjbekérő saját határidejéből
 * tudja (`WEBSHOP_PROFORMA_DUE_DAYS`, `webshopProformaExpired`), a webshop a
 * díjbekérő kiküldésének napját nem ismeri.
 */
/** `pickup_missing` comes from the webshop; the stock ones (card 24a40d20) and `pickup_closed_unsettled` (17b5e4ae) from the OS itself. */
export type WebshopOrderAttentionKind =
  | "pickup_missing"
  | "closed_pickup_live"
  | "card_refund_sent_back"
  | "invoice_stock_missing"
  | "storno_stock_missing"
  | "invoice_stock_unplaced"
  | "pickup_closed_unsettled";

export interface WebshopOrderAttentionItem {
  kind: WebshopOrderAttentionKind;
  /** A kiszállított rendelés azonosítója a webshopban; `null`, ha nem található. */
  orderId: string | null;
  displayId: number | null;
  /** Mióta vár (ISO). */
  since: string;
  /** Mennyi ideje vár, percben. */
  waiting: number;
  /**
   * Valaki leállította a hiányzó rendelés ismételt megpróbálását (a webshopban,
   * `POST /admin/order-attention/pickup-skip`). A bejegyzés ettől NEM tűnik el:
   * a kártyán a zárolás még állhat, a feloldása vagy visszatérítése emberi
   * döntés. `by` a webshop admin-azonosítója. `null`: a próbálkozás fut.
   */
  retryStopped: { at: string; reason: string; by: string | null } | null;
  /**
   * A szállított rendelést lemondták vagy sikertelenül lezárták: bolti rendelés már nem készül, a tétel csak azért áll itt,
   * mert pénz maradt rajta.
   */
  calledOff?: true;
  /** `closed_pickup_live`: a sikertelenül lezárt szállított rendelés élő bolti átvételes párja. */
  pickupOrder?: { orderId: string; displayId: number | null };
  /** `closed_pickup_live`: a bolti rendelést közös kártyával fizették, és róla nem vontak le semmit. */
  cardUnpaid?: true;
  /**
   * `card_refund_sent_back`: ÉLŐ rendelés kártyás visszatérítése, amit a bank visszaküldött (kártya 909d3764). `shared`: vegyes kosár közös
   * fizetése, a Stripe-ban indított visszatérítésből a webshop nem tudja, melyik rendelésé a pénz.
   */
  cardRefund?: {
    amount: number;
    stripeRefundId: string;
    shared: boolean;
    /** Mint `WebshopSentBackRefund.covered`; hiányzik: a rendezést a webshop még nem ismeri. */
    covered?: boolean;
  };
  /**
   * `pickup_closed_unsettled`: BOLTI ÁTVÉTEL, AMELYET PÉNZ VAGY SZÁMLA NÉLKÜL ZÁRTAK LE, ÉS AZÓTA SEM RENDEZŐDÖTT (kártya 17b5e4ae). `unpaid`: a
   * pénz hiányzik, és miért; `invoiceMissing`: a számla. A kettő együtt is állhat. `by`: aki lezárta.
   */
  closedPickup?: {
    unpaid?: WebshopPickupUnpaid;
    invoiceMissing?: true;
    by: string | null;
  };
}

/** What the OS could read of its own entries on the attention list. */
export interface WebshopOrderAttentionOwn {
  /**
   * The invoices whose stock did not get booked, settled or restored:
   * - `read`: they were read, so none on the list means there is none since `stockSince`;
   * - `off`: the settlement is switched off, nothing is followed;
   * - `no_start`: it is switched on, but its start is missing or unreadable, so nothing is followed;
   * - `error`: the read failed.
   */
  stock: "read" | "off" | "no_start" | "error";
  /** `read`: from which moment the invoices are followed (ISO). */
  stockSince?: string;
  /** The store pickups closed without their money or invoice. */
  closedPickups: "read" | "error";
}

export interface WebshopOrderAttentionResponse {
  /**
   * Hamis, ha a lista nem olvasható: ilyenkor üres, de NEM "nincs teendő".
   * Az `reason` mondja meg, miért.
   */
  available: boolean;
  /**
   * - `not_found`: a webshop még nem ismeri a végpontot (404): a webshop éles
   *   telepítése befagyasztva áll, ez várt állapot, a panel nem mutat semmit;
   * - `error`: a webshop hibát adott (5xx), nem érhető el, vagy nincs
   *   kapcsolat: a lista nem olvasható, a panel kimondja.
   */
  reason?: "not_found" | "error";
  /** Az OS saját tételei olvashatók voltak-e: enélkül egy nulla és egy elbukott olvasás ugyanúgy nézne ki. */
  own?: WebshopOrderAttentionOwn;
  count: number;
  items: WebshopOrderAttentionItem[];
}

/** „Átállítás előre utalásra” (kártya d31a66a3): a webshop válasza és a friss adatlap. */
export interface WebshopOrderTransferSwitchResult {
  order: WebshopOrderDetail;
  /** `false`: már előre utalásos volt, nem történt semmi. */
  switched: boolean;
  /** Honnan: a webshop fizetési szerepe (ONLINE_CARD, COD, PAY_AT_STORE). */
  from: string | null;
  /** Lekerült-e az utánvét-díj sora. */
  removedCodFee: boolean;
}

/** "Visszautaltuk": the day the money was sent, and the amount the page showed. */
export interface WebshopTransferRefundInput {
  refundedOn: string;
  amount: number;
}
