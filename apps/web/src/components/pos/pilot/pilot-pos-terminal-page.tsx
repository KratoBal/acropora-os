"use client";

import {
  Alert,
  Icon,
  PageHeader,
  Skeleton,
  PilotSelect,
  PAGE_GUTTER_MX,
  PAGE_GUTTER_X,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  servedNavigationFeatures,
  PERMISSIONS,
  POS_INTERNAL_USE_NOTE_MAX,
  POS_MANUAL_LINE_SKU,
  POS_MANUAL_VAT_RATES,
  checkPosRedemption,
  maxPosRedeemablePoints,
  loyaltyCardNumber,
  type CreatePosInternalUseInput,
  type CreatePosSaleInput,
  type PosInternalUseListItem,
  type PosCustomerLookup,
  type PosInternalUseResult,
  type PosPaymentMethod,
  type PosSaleLoyalty,
  type PosProductSearchResult,
  type PosSaleListItem,
  type PosSaleResult,
} from "@acropora/types";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  POS_INVOICE_HANDOFF_PARAM,
  posInvoiceHandoffLines,
  posInvoiceTotal,
  writePosInvoiceHandoff,
} from "@/components/billing/pos-invoice-handoff";
import { ApiError } from "@/lib/api/client";
import { refusedByServer } from "@/lib/api/lost-answer";
import { posApi } from "@/lib/api/pos";
import { createDebouncer } from "@/lib/products/list-state";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

import { scrollRowIntoContainer } from "./cart-scroll";
import { newPosRequestKey } from "./pilot-pos-shared";
import { PilotPosWebshopOrders } from "./pilot-pos-webshop-orders";
import { ScanSafeNumberInput } from "./scan-safe-number-input";

/** POS redesign: canonical Figma 434:41 and 434:419.
 * Sale calculations, permissions, API payload and cart-scroll are retained.
 * Pre-sale stock warnings are estimates only; server stockWarnings remain authoritative.
 */

/** How long an added cart line stays highlighted (and the status line shows). */
export const CART_ADD_HIGHLIGHT_MS = 2000;

interface LastAdded {
  variantId: string;
  productName: string;
  quantity: number;
  unit: string;
}

interface CartLine {
  productId: string;
  variantId: string;
  sku: string;
  productName: string;
  unit: string;
  quantity: number;
  unitGross: number;
  /** a rendes bruttó ár, amíg a termék akciós; a sor ebből írja ki, hogy „Akciós” */
  regularGross?: number;
  discountPercent: number;
  currentStock: string;
  isPackageProduct: boolean;
  vatRate: string | null;
  /** `false`: készlet nélküli, OS-ben felvett termék (kártya 94f8e5d0): nincs készlet-figyelmeztetés. Hiányzó = készletkezelt. */
  stockTracked?: boolean;
  /** Miért nem adható el; csak belső felhasználásnál kerülhet így a kosárba. */
  unsellableReason?: string;
  /**
   * KÉZI TÉTEL (hétfői lista M3): nincs mögötte termék. A `variantId` ilyenkor
   * csak a kosár saját kulcsa (`kezi-…`), a szerver nem látja.
   */
  manual?: boolean;
}

/** A kézi tétel űrlapja, szövegként, ahogy a mezőkben áll. */
interface ManualDraft {
  description: string;
  quantity: string;
  unitGross: string;
  vatRatePercent: string;
}

const EMPTY_MANUAL: ManualDraft = {
  description: "",
  quantity: "1",
  unitGross: "",
  vatRatePercent: String(POS_MANUAL_VAT_RATES[0]),
};

const MANUAL_FIELD =
  "h-[38px] w-full min-w-0 rounded-lg bg-white px-3 py-2 text-[13px] text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500";

/** Miért nem vehető még fel a kézi tétel; `null`, ha felvehető. */
export function manualDraftProblem(draft: ManualDraft): string | null {
  if (!draft.description.trim()) return "Add meg a tétel megnevezését.";
  const quantity = Number(draft.quantity);
  if (!draft.quantity.trim() || !Number.isFinite(quantity) || quantity <= 0)
    return "A darabszám legyen nullánál nagyobb.";
  const unitGross = Number(draft.unitGross);
  if (!draft.unitGross.trim() || !Number.isFinite(unitGross) || unitGross < 0)
    return "Add meg a bruttó árat.";
  return null;
}

/** „Akciós”, mellette az áthúzott rendes ár: a találatnál és a kosár sorában (Balázs, 2026-12-31). */
function SaleMark({ regularGross }: { regularGross: number | string }) {
  return (
    <span className="mt-1 block text-[13px] font-semibold text-pilot-aqua-700">
      Akciós{" "}
      <s className="font-normal tabular-nums text-pilot-grey-500">
        <span className="sr-only">rendes ár: </span>
        {formatMoney(regularGross, "HUF", { fractionDigits: 2 })}
      </s>
    </span>
  );
}

/** Aggregate by variant, matching the server's duplicate-line merge. */
export function getCartStockWarnings(
  lines: ReadonlyArray<{
    variantId: string;
    sku: string;
    quantity: number;
    currentStock: string;
    isPackageProduct: boolean;
    unit: string;
    manual?: boolean;
    stockTracked?: boolean;
  }>,
) {
  const byVariant = new Map<string, (typeof lines)[number]>();
  for (const line of lines) {
    // a kézi tételnek nincs készlete, tehát nincs mit meghaladnia; a készlet nélküli termék sem (kártya 94f8e5d0)
    if (line.manual || line.stockTracked === false) continue;
    const previous = byVariant.get(line.variantId);
    byVariant.set(line.variantId, {
      ...line,
      quantity: (previous?.quantity ?? 0) + line.quantity,
    });
  }
  return [...byVariant.values()].filter(
    (line) =>
      line.isPackageProduct === false &&
      Number.isFinite(Number(line.currentStock)) &&
      line.quantity > Number(line.currentStock),
  );
}

const PAYMENT_METHOD_LABEL: Record<PosPaymentMethod, string> = {
  CASH: "Pénztárgép",
  CARD: "Kártya",
  TRANSFER: "Utalás",
  CASH_DESK: "Kassza",
};
/**
 * A "SZÁMLÁZÁS" AZ "UTALÁS" HELYÉN (kártya cdc2771b, Balázs 2026-10-08): nem
 * fizetési mód, hanem átadás az Új számla oldalnak, eladás nélkül. A korábbi
 * átutalásos eladások felirata (`PAYMENT_METHOD_LABEL`) marad.
 */
type CheckoutChoice = PosPaymentMethod | "INVOICE" | "INTERNAL_USE";
const CHECKOUT_OPTIONS: { label: string; value: CheckoutChoice }[] = [
  { label: "Pénztárgép", value: "CASH" },
  { label: "Kártya", value: "CARD" },
  { label: "Számlázás", value: "INVOICE" },
];
/** A három gomb alatt: a pénztárgépen nem átmenő készpénz. */
const CASH_DESK_OPTION: { label: string; value: CheckoutChoice } = {
  label: "Kassza",
  value: "CASH_DESK",
};
/**
 * A „BELSŐ FELHASZNÁLÁS” A KASSZA MELLETT (Balázs, 2026-11-20 15:10 UTC, kártya ec51e614): „amit leveszünk a polcról magunknak”,
 * kötelező megjegyzéssel. NEM eladás: nincs fizetés, és a bevételbe nem számít (saját rekord a szerveren, nem `SalesOrder`).
 * A készlet ugyanúgy csökken. Csak termék: kézi tétel nem lehet benne.
 */
const INTERNAL_USE_OPTION: { label: string; value: CheckoutChoice } = {
  label: "Belső felhasználás",
  value: "INTERNAL_USE",
};

/** How long a whole card number stands still before it is looked up by itself: a reader may send no Enter at all. */
const CARD_PAUSE_MS = 300;

/** The keys a reader may close a code with: Enter (CR), Tab, or a line feed (Ctrl+J in a keyboard wedge). */
function endsScan(event: { key: string; ctrlKey: boolean }): boolean {
  return (
    event.key === "Enter" ||
    event.key === "Tab" ||
    (event.ctrlKey && event.key.toLowerCase() === "j")
  );
}

/**
 * A VEVŐ HŰSÉGPONTJA az eladás után (e295215d, 3. szelet): mit mond a kassza az eladónak. A jóváírás sosem akasztja meg az eladást, ezért ez
 * tájékoztatás; ha a pont NEM írható jóvá, az eladó előtt kimondja az okot (a vevő ott áll).
 */
export function loyaltySentence(loyalty: PosSaleLoyalty): string {
  if (loyalty.state === "ACCRUED")
    return `Hűségpont jóváírva: ${loyalty.points} pont.`;
  if (loyalty.state === "PENDING")
    return "A hűségpont jóváírása később megy át (a webshop most nem érhető el); az eladás kész.";
  // a UNAS-egyenleg útja (c6607f50)
  if (loyalty.state === "DRY_RUN")
    return `Próbafuttatás: ${loyalty.points} pont járna a webshop-egyenlegre, írás nem történt.`;
  if (loyalty.state === "DIVERGED")
    return "A hűségpont jóváírása kézi ellenőrzésre vár: a webshop-egyenleg közben megváltozott. Az eladás kész.";
  switch (loyalty.reason) {
    case "NO_EMAIL":
      return `Hűségpont nem írható jóvá: a vevőnek nincs e-mail-címe (${loyalty.points} pont járna). Add meg az e-mail-címét a vevő adatlapján.`;
    case "ACCRUAL_OFF":
      return "Hűségpont nem jár: a pontgyűjtés a webshopban nincs bekapcsolva.";
    case "BELOW_ONE_POINT":
      return "Hűségpont nem jár: az összeg nem éri el az egy pontot.";
    case "LINK_CONFLICT":
      return "Hűségpont nem írható jóvá: a vevő webshop-fiókja ütközik egy másik vevőével.";
    case "NO_MEDUSA_CUSTOMER":
      return "Hűségpont nem írható jóvá: a webshop nem ismeri a vevőt.";
    case "NO_UNAS_ACCOUNT":
      return `Hűségpont nem írható jóvá: ezzel az e-mail-címmel nincs webshop-fiók (${loyalty.points} pont járna).`;
    case "UNAS_AMBIGUOUS":
      return "Hűségpont nem írható jóvá: két webshop-fiók is ezzel az e-mail-címmel áll.";
    case "BALANCE_UNKNOWN":
      return "Hűségpont nem írható jóvá: a webshop nem adta meg a pontegyenleget.";
    default:
      return "Hűségpont nem írható jóvá: a többszöri próba sem sikerült.";
  }
}

/** The server warns of a stock below zero only when it records; an answer to a repeated request must not read as "the stock is fine". */
const STOCK_UNKNOWN =
  "Azt, hogy közben negatívba fordult-e valamelyik készlet, ismételt kérésnél a rendszer nem jelzi: nézd meg a termékek készletét.";

/** What is locked looks locked. The fieldsets have no box of their own (`contents`), so the fields and the buttons fade. */
const FADED_WHEN_LOCKED =
  "[&:disabled_:is(button,input,textarea)]:cursor-not-allowed [&:disabled_:is(button,input,textarea)]:opacity-50";

/** One request to record what is in the cart, with its key: sent again as it is, the server gives back what it has already recorded. */
type TillRequest =
  | { kind: "SALE"; input: CreatePosSaleInput }
  | { kind: "INTERNAL_USE"; input: CreatePosInternalUseInput };

function localDayRange(now = new Date()): {
  createdFrom: string;
  createdTo: string;
} {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { createdFrom: from.toISOString(), createdTo: to.toISOString() };
}

function clampDiscount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * A TERV SAJÁT `NumberInput` MIKRO-KOMPONENSE, PILOT-TOKENEKRE ÁTÜLTETVE.
 * A `PilotInput` `value`/`onChange`-e SZÖVEGET vár, a kosár-mezők viszont
 * SZÁMOT tárolnak -- ugyanaz a döntés, mint a `pilot-aquarium-water-
 * values.tsx` mérési mezőinél: nyers `<input type="number">`, a
 * `PilotInput` osztálykészletével, nem a komponensen keresztül.
 *
 * A barcode scanned into it goes to the search (`ScanSafeNumberInput`). Any other Enter gives the focus back to the search,
 * for the next scan.
 */
function NumberInput({
  label,
  value,
  onChange,
  onEnter,
  min,
  ariaLabel,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  /** the barcode that was scanned into the field, or null when Enter closed an ordinary number */
  onEnter: (scannedCode: string | null) => void;
  min?: number;
  ariaLabel?: string;
  suffix?: string;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[13px]">
      <span className="text-[13px] font-medium text-pilot-grey-500">
        {label}
      </span>
      <div className="relative">
        <ScanSafeNumberInput
          min={min}
          value={value}
          aria-label={ariaLabel}
          onValue={onChange}
          // an emptied quantity is no number to go back to
          canReturnTo={(number) => number >= (min ?? 0)}
          onEnter={(scannedCode, preventDefault) => {
            preventDefault();
            onEnter(scannedCode);
          }}
          onChange={(event) => onChange(Number(event.target.value))}
          className={`h-[38px] w-full min-w-0 rounded-lg bg-white px-3 py-2 text-right text-[13px] text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500 ${
            suffix ? "pr-7" : ""
          }`}
        />
        {suffix ? (
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[13px] text-pilot-grey-300">
            {suffix}
          </span>
        ) : null}
      </div>
    </label>
  );
}

interface UnsoldScan {
  code: string;
  /** the lookup itself failed: nothing is known about the code */
  failed: boolean;
  /** what the lookup listed: any of them going into the cart answers the entry */
  variantIds: string[];
}

function UnsoldLine({
  codes,
  before,
  after,
}: {
  codes: UnsoldScan[];
  before: string;
  after: string;
}) {
  if (codes.length === 0) return null;
  return (
    <p>
      {`${before} `}
      <strong>{codes.map((entry) => entry.code).join(", ")}</strong>
      {`. ${after}`}
    </p>
  );
}

/** What the message of a recorded cart adds about the codes that were read and never got into it. */
function leftOut(codes: string[], where: string): string {
  return codes.length === 0
    ? ""
    : ` ${codes.length} beolvasott kód nem került ${where}: ${codes.join(", ")}.`;
}

export function PilotPosTerminalPage() {
  const { session } = useAuth();
  const router = useRouter();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );
  // the customer field and the sale's points only where the loyalty card is on (the server's `LOYALTY_CARD`; off live until the release)
  const loyaltyCard = servedNavigationFeatures(session?.navigation).has(
    "loyalty-card",
  );
  // a számla vázlatát ugyanez a jog hozza létre (`billing.create`)
  const canInvoice = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_CREATE),
  );
  const checkoutOptions = CHECKOUT_OPTIONS.filter(
    (option) => option.value !== "INVOICE" || canInvoice,
  );

  const [searchTerm, setSearchTerm] = useState("");
  // a barcode was scanned into a number field of the cart: said under the search until the next product is added
  const [fieldScan, setFieldScan] = useState(false);
  const [searchResults, setSearchResults] = useState<PosProductSearchResult[]>(
    [],
  );
  const [searching, setSearching] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<CheckoutChoice>("CASH");
  const [discountPercent, setDiscountPercent] = useState(0);
  // A VEVŐ-MEZŐ (e295215d, 3. szelet): vevőszám beírva vagy a QR beolvasva. Az olvasó nem biztos, hogy Entert küld a végén (Balázs,
  // éles pénztár, 2027-01-02), ezért egy TELJES kártyakód egy rövid szünet után magától keres.
  const [customerNumber, setCustomerNumber] = useState("");
  const [customer, setCustomer] = useState<PosCustomerLookup | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  /** the card number that was already looked up: a late Enter, or the pause, does not ask for it again */
  const [askedCard, setAskedCard] = useState<string | null>(null);
  const customerBlockRef = useRef<HTMLDivElement>(null);
  /** a card read into the product field where no customer can be taken on */
  const [cardNotice, setCardNotice] = useState<string | null>(null);
  /** The payment waits for the customer (8 seconds at most, `posApi.lookupCustomer`): one found later would miss this sale, or get on the next one. */
  const [lookingUpCustomer, setLookingUpCustomer] = useState(false);
  // a pontból fizetett rész (4. szelet)
  const [redeemPoints, setRedeemPoints] = useState(0);
  /**
   * The answer was lost, so the cart may have been recorded (53db2255): only this same request may go again, and what is in the cart
   * stays locked until the server says yes or no. Otherwise the next press records the same goods a second time.
   */
  const [unanswered, setUnanswered] = useState<TillRequest | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  // while a request is on its way too: what stands on the screen has to be what was sent
  const locked = checkingOut || unanswered !== null;
  /** The last record came back for a repeated request: its empty stock warnings say nothing about the stock. */
  const [stockUnknown, setStockUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PosSaleResult | null>(null);
  /** of what was just recorded: the read codes that never reached the cart */
  const [recordedWithout, setRecordedWithout] = useState<string[]>([]);
  const [lastInternalUse, setLastInternalUse] =
    useState<PosInternalUseResult | null>(null);
  const [internalNote, setInternalNote] = useState("");
  const [recentSales, setRecentSales] = useState<PosSaleListItem[]>([]);
  const [recentInternalUses, setRecentInternalUses] = useState<
    PosInternalUseListItem[]
  >([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [lastAdded, setLastAdded] = useState<LastAdded | null>(null);
  /** A nyitott kézi-tétel űrlap, vagy `null`, ha zárva van. */
  const [manualDraft, setManualDraft] = useState<ManualDraft | null>(null);
  const [manualTried, setManualTried] = useState(false);
  const setManualField = (field: keyof ManualDraft, value: string) =>
    setManualDraft((current) =>
      current ? { ...current, [field]: value } : current,
    );
  const cartListRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  /** The text whose search has come back: anything else in the field (a scan just before the payment) is still to be looked up. */
  const searchedTerm = useRef("");
  // the codes closed with Enter, answered in the order they came in, and the one the debounced search must not ask again
  const scanQueue = useRef<Promise<void>>(Promise.resolve());
  const scannedTerm = useRef<string | null>(null);
  // an Enter whose answer is still on its way, until the field is typed into again: pressing it twice is one scan
  const pendingEnter = useRef<string | null>(null);
  // codes asked and not yet answered: nothing is paid, recorded or invoiced while one is on its way
  const [pendingScans, setPendingScans] = useState(0);
  // what was read and did not go into the cart stays on the screen until it does, or the cashier closes the line
  const [unsold, setUnsold] = useState<UnsoldScan[]>([]);
  const [fromNumberField, setFromNumberField] = useState<{
    code: string;
  } | null>(null);

  const loadRecentSales = useCallback(() => {
    // Gate on the permission, not on having a client-readable token: in
    // production the session is an httpOnly cookie and `token` is always
    // "" (see ProductionAuthAdapter) - apiRequest already knows to rely on
    // the cookie when no Bearer token is given.
    if (!canView) return;
    setLoadingRecent(true);
    const dayRange = localDayRange();
    void posApi
      .listSales(token, { page: 1, pageSize: 10, ...dayRange })
      .then((response) => {
        // A response from yesterday must not repopulate the list after midnight.
        if (dayRange.createdFrom === localDayRange().createdFrom) {
          setRecentSales(response.items);
        }
      })
      .catch(() => undefined)
      .finally(() => setLoadingRecent(false));
    // the day's internal uses, a list of their own: they are no sales (card ec51e614)
    void posApi
      .listInternalUses(token, { page: 1, pageSize: 10, ...dayRange })
      .then((response) => {
        if (dayRange.createdFrom === localDayRange().createdFrom) {
          setRecentInternalUses(response.items);
        }
      })
      .catch(() => undefined);
  }, [canView, token]);

  useEffect(() => {
    if (!canView) return;
    loadRecentSales();
    let currentDay = localDayRange().createdFrom;
    let timer: ReturnType<typeof setTimeout>;
    const refreshDay = () => {
      const day = localDayRange().createdFrom;
      if (day !== currentDay) {
        currentDay = day;
        setRecentSales([]);
        setRecentInternalUses([]);
        loadRecentSales();
      }
    };
    const scheduleMidnight = () => {
      timer = setTimeout(
        () => {
          refreshDay();
          scheduleMidnight();
        },
        Math.max(1, new Date(localDayRange().createdTo).getTime() - Date.now()),
      );
    };
    scheduleMidnight();
    // Catch a date change while the browser's background timers were suspended.
    document.addEventListener("visibilitychange", refreshDay);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshDay);
    };
  }, [canView, loadRecentSales]);

  useEffect(() => {
    if (!canView) return;
    if (!searchTerm.trim()) {
      // the next text is a new question, even if it is the same item number again (2bb45fc8)
      searchedTerm.current = "";
      scannedTerm.current = null;
      setSearchResults([]);
      return;
    }
    // a scan must not write into what was sent: it waits in the field, and is looked up when the lock is off
    if (locked) return;
    // Enter has asked for this one already (`scanInTill`): asking twice would sell it twice
    if (scannedTerm.current === searchTerm) return;
    scannedTerm.current = null;
    const card = loyaltyCardNumber(searchTerm);
    if (card) {
      const timer = setTimeout(() => takeCardRef.current(card), CARD_PAUSE_MS);
      return () => clearTimeout(timer);
    }
    let stopped = false;
    const debouncer = createDebouncer((value: string) => {
      if (scannedTerm.current === value) return;
      setSearching(true);
      void posApi
        .searchProducts(token, value)
        .then((results) => {
          if (stopped || scannedTerm.current === value) return;
          searchedTerm.current = value;
          // A PÉNZTÁRI OLVASÓ (QR-lap, Balázs 2026-12-12): ha a beírt (vagy a magyar kiosztásból visszafordított) szöveg PONTOSAN egy cikkszám vagy vonalkód, a szerver ezt az egy találatot `exactSku`-nak jelöli: a csippantás
          // egy sor a kosárban, nem kell keresni és kattintani. Minden más találat a listában marad, a kosárba tétel az eladó kattintása.
          if (results.length === 1 && results[0]!.exactSku) {
            addToCartRef.current(results[0]!);
            setSearchTerm("");
            setSearchResults([]);
            return;
          }
          setSearchResults(results);
        })
        .catch(() => {
          if (!stopped) setSearchResults([]);
        })
        .finally(() => setSearching(false));
    }, 300);
    debouncer.schedule(searchTerm);
    return () => {
      stopped = true;
      debouncer.cancel();
    };
  }, [canView, locked, searchTerm, token]);

  useEffect(() => {
    if (!lastAdded) return;
    const list = cartListRef.current;
    const row = list
      ? Array.from(
          list.querySelectorAll<HTMLElement>("[data-variant-id]"),
        ).find((line) => line.dataset.variantId === lastAdded.variantId)
      : undefined;
    if (list && row) scrollRowIntoContainer(list, row);
    const timer = setTimeout(() => setLastAdded(null), CART_ADD_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [lastAdded]);

  /**
   * THE HAND SCANNER ENDS A CODE WITH ENTER. The caller leaves it selected in the search field, so the next scan replaces it
   * instead of being typed after it; the lookup is the code's own, so a second scan before the answer loses neither. One exact
   * item number goes into the cart, anything else stays listed.
   */
  const scanInTill = (code: string) => {
    const card = loyaltyCardNumber(code);
    if (card) {
      takeCard(card);
      return;
    }
    setCardNotice(null);
    scannedTerm.current = code;
    setPendingScans((count) => count + 1);
    const forget = (list: UnsoldScan[]) =>
      list.filter((entry) => entry.code !== code);
    setUnsold(forget);
    scanQueue.current = scanQueue.current.then(async () => {
      let found: PosProductSearchResult[] | null;
      try {
        found = (await posApi.searchProducts(token, code)) ?? [];
      } catch {
        found = null;
      }
      setPendingScans((count) => count - 1);
      if (pendingEnter.current === code) pendingEnter.current = null;
      if (found?.length === 1 && found[0]!.exactSku) {
        addToCartRef.current(found[0]!);
        setSearchTerm((current) => (current === code ? "" : current));
        return;
      }
      const entry = {
        code,
        failed: found === null,
        variantIds: (found ?? []).map((result) => result.variantId),
      };
      setUnsold((list) => [...forget(list), entry]);
      // the line says what happened, so a recorded sale may clear the field with it, failed lookup or not
      searchedTerm.current = code;
      if (searchInputRef.current?.value === code) setSearchResults(found ?? []);
    });
  };

  // a code moved over from a number field is in the search field only after the render
  useLayoutEffect(() => {
    const input = searchInputRef.current;
    if (fromNumberField && input?.value === fromNumberField.code)
      input.select();
  }, [fromNumberField]);

  /** Enter in one of the cart's number fields (`NumberInput`). */
  const closeNumberField = (scannedCode: string | null) => {
    setFieldScan(scannedCode !== null);
    if (scannedCode !== null) {
      setSearchTerm(scannedCode);
      if (!locked) {
        scanInTill(scannedCode);
        setFromNumberField({ code: scannedCode });
      }
    }
    searchInputRef.current?.focus();
  };

  const addToCartRef = useRef<(product: PosProductSearchResult) => void>(
    () => undefined,
  );
  const addToCart = (product: PosProductSearchResult) => {
    // ár vagy ÁFA-kulcs nélkül nem adható el (a lista megmondja, mi hiányzik): 0 forintos sorként sem kerül a kosárba.
    // Belső felhasználás nem eladás, oda ár nélkül is mehet (acrobot 79276).
    if (product.unsellableReason && paymentMethod !== "INTERNAL_USE") return;
    const existingLine = cart.find(
      (line) => line.variantId === product.variantId,
    );
    // A fresh object on every add - also for the same line - re-runs the
    // highlight effect, so a repeat click restarts the 2 s highlight.
    setLastAdded({
      variantId: product.variantId,
      productName: product.productName,
      quantity: (existingLine?.quantity ?? 0) + 1,
      unit: product.unit,
    });
    searchInputRef.current?.focus();
    setFieldScan(false);
    setUnsold((list) =>
      list.filter(
        (entry) =>
          entry.code !== product.sku &&
          !entry.variantIds.includes(product.variantId),
      ),
    );
    setCart((previous) => {
      const existing = previous.find(
        (line) => line.variantId === product.variantId,
      );
      if (existing) {
        return previous.map((line) =>
          line.variantId === product.variantId
            ? {
                ...line,
                quantity: line.quantity + 1,
                currentStock: product.currentStock,
                isPackageProduct: product.isPackageProduct,
                vatRate: product.vatRate,
                stockTracked: product.stockTracked,
              }
            : line,
        );
      }
      return [
        ...previous,
        {
          productId: product.productId,
          variantId: product.variantId,
          sku: product.sku,
          productName: product.productName,
          unit: product.unit,
          quantity: 1,
          unitGross: product.grossPrice ? Number(product.grossPrice) : 0,
          ...(product.regularGrossPrice
            ? { regularGross: Number(product.regularGrossPrice) }
            : {}),
          discountPercent: 0,
          currentStock: product.currentStock,
          isPackageProduct: product.isPackageProduct,
          vatRate: product.vatRate,
          stockTracked: product.stockTracked,
          ...(product.unsellableReason
            ? { unsellableReason: product.unsellableReason }
            : {}),
        },
      ];
    });
  };
  // a pénztári olvasó (fent, a keresés effektje) mindig a legfrissebb kosárba tevőt hívja
  addToCartRef.current = addToCart;

  const updateQuantity = (variantId: string, quantity: number) => {
    setCart((previous) =>
      previous.map((line) =>
        line.variantId === variantId ? { ...line, quantity } : line,
      ),
    );
  };

  const updateUnitGross = (variantId: string, unitGross: number) => {
    setCart((previous) =>
      previous.map((line) =>
        line.variantId === variantId ? { ...line, unitGross } : line,
      ),
    );
  };

  const updateLineDiscount = (variantId: string, value: number) => {
    setCart((previous) =>
      previous.map((line) =>
        line.variantId === variantId
          ? { ...line, discountPercent: clampDiscount(value) }
          : line,
      ),
    );
  };

  const removeLine = (variantId: string) => {
    setCart((previous) =>
      previous.filter((line) => line.variantId !== variantId),
    );
  };

  const manualProblem = manualDraft ? manualDraftProblem(manualDraft) : null;
  const addManualLine = () => {
    setManualTried(true);
    if (!manualDraft || manualProblem) return;
    const key = `kezi-${crypto.randomUUID()}`;
    const description = manualDraft.description.trim();
    const quantity = Number(manualDraft.quantity);
    setCart((previous) => [
      ...previous,
      {
        productId: "",
        variantId: key,
        sku: POS_MANUAL_LINE_SKU,
        productName: description,
        unit: "db",
        quantity,
        unitGross: Number(manualDraft.unitGross),
        discountPercent: 0,
        currentStock: "",
        isPackageProduct: false,
        vatRate: manualDraft.vatRatePercent,
        manual: true,
      },
    ]);
    setLastAdded({
      variantId: key,
      productName: description,
      quantity,
      unit: "db",
    });
    setManualDraft(null);
    setManualTried(false);
    searchInputRef.current?.focus();
  };

  const subtotalGross = useMemo(
    () =>
      cart.reduce(
        (sum, line) =>
          sum +
          line.unitGross * line.quantity * (1 - line.discountPercent / 100),
        0,
      ),
    [cart],
  );
  const totalGross = subtotalGross * (1 - discountPercent / 100);
  // A PONTBEVÁLTÁS (4. szelet): csak eladásnál (a számla-átadásnál és a belső felhasználásnál nincs), és csak ha a vevőhöz a szerver szabályt adott
  const redemptionRules =
    paymentMethod !== "INVOICE" && paymentMethod !== "INTERNAL_USE"
      ? (customer?.redemption ?? null)
      : null;
  const redemptionCheck =
    redemptionRules && redeemPoints > 0
      ? checkPosRedemption(redeemPoints, totalGross, redemptionRules)
      : null;
  const redeemedHuf = redemptionCheck?.ok ? redemptionCheck.valueHuf : 0;
  const redemptionRefused = redemptionCheck !== null && !redemptionCheck.ok;
  const resetRedemption = () => {
    setRedeemPoints(0);
  };
  // a számla tételenként egész forintra kerekít: Számlázásnál a kiírt összeg a
  // kerekített sorok összege, hogy a számla végösszegével egyezzen
  const invoiceLines = useMemo(
    () => posInvoiceHandoffLines(cart, discountPercent),
    [cart, discountPercent],
  );

  const stockWarnings = useMemo(() => getCartStockWarnings(cart), [cart]);
  const missingVat = cart.filter((line) => line.vatRate === null);

  /** The next code is a product: the focus goes to its field, unless the cashier is already somewhere else. */
  const backToProducts = () => {
    const at = document.activeElement;
    if (!at || at === document.body || customerBlockRef.current?.contains(at))
      searchInputRef.current?.focus();
  };

  const lookupCustomer = (number = customerNumber.trim()) => {
    if (!number || lookingUpCustomer) return;
    const card = loyaltyCardNumber(number);
    setAskedCard(card);
    // at once, not when the answer comes: a product read meanwhile must not be typed after the card
    if (card) backToProducts();
    setLookingUpCustomer(true);
    setCustomerError(null);
    void posApi
      .lookupCustomer(token, number)
      .then((found) => {
        setCustomer(found);
        resetRedemption();
        // only the number that was asked about leaves the field: a second card read meanwhile stays, and is asked next
        setCustomerNumber((current) => {
          const next = loyaltyCardNumber(current);
          return next && next !== card ? current : "";
        });
        backToProducts();
      })
      .catch((cause: unknown) => {
        setCustomer(null);
        resetRedemption();
        setCustomerError(
          cause instanceof Error && cause.message
            ? cause.message
            : "A vevő keresése nem sikerült.",
        );
      })
      .finally(() => setLookingUpCustomer(false));
  };

  const lookupCustomerRef = useRef(lookupCustomer);
  lookupCustomerRef.current = lookupCustomer;
  useEffect(() => {
    const card = loyaltyCardNumber(customerNumber);
    if (!card) {
      setAskedCard(null);
      return;
    }
    // what was read is shown as the card says it
    if (card !== customerNumber) {
      setCustomerNumber(card);
      return;
    }
    // one lookup at a time: a card read while one is on its way is asked when that one is answered
    if (locked || lookingUpCustomer || askedCard === card) return;
    const timer = setTimeout(
      () => lookupCustomerRef.current(card),
      CARD_PAUSE_MS,
    );
    return () => clearTimeout(timer);
  }, [askedCard, customerNumber, locked, lookingUpCustomer]);

  /** A loyalty card read into the product field: the customer comes in, as if it had been read into its own field. */
  const takeCard = (card: string) => {
    scannedTerm.current = null;
    setSearchTerm((current) =>
      loyaltyCardNumber(current) === card ? "" : current,
    );
    setSearchResults([]);
    if (!loyaltyCard) {
      setCardNotice(
        `Ez vevőszám (hűségkártya), nem termék: ${card}. Itt most nem lehet vevőt az eladáshoz venni.`,
      );
      return;
    }
    setCardNotice(null);
    setCustomerNumber(card);
    lookupCustomer(card);
  };
  const takeCardRef = useRef(takeCard);
  takeCardRef.current = takeCard;

  /** Records the cart, for the first time or again with the same request. */
  const send = (request: TillRequest) => {
    const repeated = request === unanswered;
    setCheckingOut(true);
    setError(null);
    // "Eladás rögzítve" of the customer before must not stand over a request nobody has answered
    setLastResult(null);
    setLastInternalUse(null);
    const recorded =
      request.kind === "SALE"
        ? posApi.createSale(token, request.input).then((result) => {
            setLastResult(result);
            setCustomer(null);
            resetRedemption();
            setCustomerNumber("");
            setCustomerError(null);
          })
        : posApi.createInternalUse(token, request.input).then((result) => {
            setLastInternalUse(result);
            setInternalNote("");
            setPaymentMethod("CASH");
          });
    void recorded
      .then(() => {
        setUnanswered(null);
        setStockUnknown(repeated);
        setLastAdded(null);
        // nothing can be read while the till is locked, and payment waits for a lookup on its way
        setRecordedWithout(unsold.map((entry) => entry.code));
        setUnsold([]);
        setCart([]);
        setDiscountPercent(0);
        // a scan that was not looked up yet is no part of what was recorded: it stays, and opens the next cart
        setSearchTerm((term) => (term === searchedTerm.current ? "" : term));
        setSearchResults([]);
        loadRecentSales();
      })
      .catch((cause: unknown) => {
        setUnanswered(refusedByServer(cause) ? null : request);
        // an answer that breaks off throws the parser's message, which is not for a person
        setError(
          cause instanceof ApiError
            ? cause.message
            : "A szerver válasza nem érkezett meg.",
        );
      })
      .finally(() => setCheckingOut(false));
  };

  // the scanner types into the search field: it gets the focus back when the lock is off
  useEffect(() => {
    if (unanswered) return () => searchInputRef.current?.focus();
  }, [unanswered]);

  // a card that was read and not asked about yet: a sale paid now would miss its customer, who could get on the next one
  const fieldCard = loyaltyCardNumber(customerNumber);
  const cardWaiting =
    loyaltyCard &&
    Boolean(
      (fieldCard && fieldCard !== askedCard) || loyaltyCardNumber(searchTerm),
    );

  const checkout = () => {
    // Mirrors the button's own `canManage ? ... : null` rendering guard -
    // reasserted here so this can't silently no-op or (worse) proceed if
    // ever called from anywhere else. Not a token check: apiRequest
    // relies on the session cookie in production, same as everywhere
    // else in this component.
    if (
      !canManage ||
      cart.length === 0 ||
      checkingOut ||
      lookingUpCustomer ||
      cardWaiting ||
      pendingScans > 0 ||
      missingVat.length > 0 ||
      redemptionRefused
    )
      return;
    // neither one is a sale: the invoice hands over, the internal use has its own record (`recordInternalUse`)
    if (paymentMethod === "INVOICE" || paymentMethod === "INTERNAL_USE") return;
    send({
      kind: "SALE",
      input: {
        key: newPosRequestKey("eladas"),
        paymentMethod,
        discountPercent,
        ...(customer ? { customerId: customer.id } : {}),
        // the points are taken under a key of their own, a new one with every new request
        ...(redemptionCheck?.ok
          ? {
              loyaltyRedeem: {
                points: redeemPoints,
                key: newPosRequestKey("pos"),
              },
            }
          : {}),
        lines: cart.map((line) =>
          line.manual
            ? {
                description: line.productName,
                vatRatePercent: Number(line.vatRate),
                quantity: line.quantity,
                unitGross: line.unitGross,
                discountPercent: line.discountPercent,
              }
            : {
                variantId: line.variantId,
                quantity: line.quantity,
                unitGross: line.unitGross,
                discountPercent: line.discountPercent,
              },
        ),
      },
    });
  };

  const internalUse = paymentMethod === "INTERNAL_USE";
  const internalUseManualLines = cart.filter((line) => line.manual);
  // belső felhasználásnál bekerült, de nem adható el: fizetési módra váltva ne mehessen eladásba
  const unsellableLines = internalUse
    ? []
    : cart.filter((line) => line.unsellableReason);
  const internalNoteMissing = internalNote.trim() === "";
  const recordInternalUse = () => {
    if (
      !canManage ||
      cart.length === 0 ||
      checkingOut ||
      pendingScans > 0 ||
      internalNoteMissing ||
      internalUseManualLines.length > 0
    )
      return;
    send({
      kind: "INTERNAL_USE",
      input: {
        key: newPosRequestKey("belso"),
        note: internalNote.trim(),
        // no price, no discount: an internal use carries none (the server values it at purchase price)
        lines: cart.map((line) => ({
          variantId: line.variantId,
          quantity: line.quantity,
        })),
      },
    });
  };

  const sendToInvoice = () => {
    if (!canInvoice || pendingScans > 0) return;
    if (cart.length === 0 || missingVat.length > 0) return;
    const key = writePosInvoiceHandoff(
      () => window.sessionStorage,
      invoiceLines,
    );
    if (key === null) {
      setError(
        "A böngésző nem engedi a webhely-adatot, ezért a kosarat nem tudom átadni a számlázásnak. Engedélyezd a webhely-adatot ennél az oldalnál, vagy készítsd el a számlát kézzel.",
      );
      return;
    }
    router.push(
      `/penzugy/szamlazas/uj?${POS_INVOICE_HANDOFF_PARAM}=${encodeURIComponent(key)}`,
    );
  };
  const renderCheckoutOption = ({
    label,
    value,
  }: {
    label: string;
    value: CheckoutChoice;
  }) => {
    const selected = value === paymentMethod;
    return (
      <button
        key={label}
        type="button"
        aria-pressed={selected}
        onClick={() => setPaymentMethod(value)}
        className={`h-12 cursor-pointer rounded-lg py-2.5 text-[13px] font-semibold ring-1 transition-colors ${selected ? "bg-pilot-aqua-600 text-white ring-pilot-aqua-600" : "bg-white text-pilot-grey-900 ring-pilot-grey-200 hover:bg-pilot-grey-50"}`}
      >
        {label}
      </button>
    );
  };
  const invoicing = paymentMethod === "INVOICE";
  const unansweredName =
    unanswered?.kind === "INTERNAL_USE" ? "a belső felhasználás" : "az eladás";
  const payableGross = invoicing
    ? posInvoiceTotal(invoiceLines)
    : totalGross - redeemedHuf;

  if (!canView) {
    return (
      <PilotThemeRoot
        bleed
        className="flex min-h-screen flex-col bg-pilot-grey-50 [&_h1]:![font-family:inherit] [&_h2]:![font-family:inherit] [&_h3]:![font-family:inherit]"
      >
        <div className="p-8">
          <Alert
            variant="danger"
            title="Nincs hozzáférésed a pénztárhoz"
            description="A megnyitáshoz orders.view jogosultság szükséges."
          />
        </div>
      </PilotThemeRoot>
    );
  }

  return (
    <PilotThemeRoot
      bleed
      className="flex min-h-screen flex-col bg-pilot-grey-50 [&_h1]:![font-family:inherit] [&_h2]:![font-family:inherit] [&_h3]:![font-family:inherit]"
    >
      <div className={`${PAGE_GUTTER_X} pb-5 pt-6`}>
        <PageHeader
          eyebrow="Pénztár"
          title="Bolti eladás"
          description="Keresés, kosár és fizetés egy képernyőn. A készlet az Acropora OS-ből jön."
        />
        {canView ? (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            <button
              type="button"
              onClick={() => router.push("/pos/osszesito")}
              className="text-[13px] font-semibold text-pilot-aqua-700 hover:underline"
            >
              Összesítő fizetési módonként
            </button>
            <button
              type="button"
              onClick={() => router.push("/pos/eladasok")}
              className="text-[13px] font-semibold text-pilot-aqua-700 hover:underline"
            >
              Eladások listája
            </button>
            <button
              type="button"
              onClick={() => router.push("/pos/belso-felhasznalas")}
              className="text-[13px] font-semibold text-pilot-aqua-700 hover:underline"
            >
              Belső felhasználás havonta
            </button>
          </div>
        ) : null}
      </div>

      {lastResult ? (
        <div className={`${PAGE_GUTTER_MX} mb-5`}>
          <Alert
            variant="info"
            className={
              lastResult.stockWarnings.length > 0 ||
              stockUnknown ||
              recordedWithout.length > 0
                ? "!border-pilot-amber-100 !bg-pilot-amber-50 !text-pilot-amber-700"
                : "!border-pilot-aqua-200 !bg-pilot-aqua-50 !text-pilot-aqua-700"
            }
            title={`Eladás rögzítve: ${lastResult.detail.orderNumber}`}
            description={
              (lastResult.stockWarnings.length > 0
                ? `Figyelem, negatívba fordult a nyilvántartott készlet: ${lastResult.stockWarnings.map((warning) => `${warning.productName} (${warning.resultingQty})`).join(", ")}. Ez nem akadályozta meg az eladás rögzítését.`
                : `A készlet helyileg lekönyvelve. A UNAS-szinkron a háttérben, ettől függetlenül fut.${stockUnknown ? ` ${STOCK_UNKNOWN}` : ""}${lastResult.detail.loyaltyRedeemedPoints ? ` Pontból fizetve: ${lastResult.detail.loyaltyRedeemedPoints} pont.` : ""}${lastResult.loyalty ? ` ${loyaltySentence(lastResult.loyalty)}` : ""}`) +
              leftOut(recordedWithout, "az eladásba")
            }
            action={
              <button
                type="button"
                onClick={() => setLastResult(null)}
                aria-label="Bezárás"
              >
                <Icon name="x" size={14} />
              </button>
            }
          />
        </div>
      ) : null}

      {lastInternalUse ? (
        <div className={`${PAGE_GUTTER_MX} mb-5`}>
          <Alert
            variant="info"
            className={
              lastInternalUse.stockWarnings.length > 0 ||
              stockUnknown ||
              recordedWithout.length > 0
                ? "!border-pilot-amber-100 !bg-pilot-amber-50 !text-pilot-amber-700"
                : "!border-pilot-aqua-200 !bg-pilot-aqua-50 !text-pilot-aqua-700"
            }
            title={`Belső felhasználás rögzítve: ${lastInternalUse.detail.number}`}
            description={
              (lastInternalUse.stockWarnings.length > 0
                ? `Figyelem, negatívba fordult a nyilvántartott készlet: ${lastInternalUse.stockWarnings.map((warning) => `${warning.productName} (${warning.resultingQty})`).join(", ")}. Ez nem akadályozta meg a rögzítést.`
                : `Nem eladás: a bevételbe nem számít. A készlet helyileg lekönyvelve, a UNAS-szinkron a háttérben fut.${stockUnknown ? ` ${STOCK_UNKNOWN}` : ""}`) +
              leftOut(recordedWithout, "a rögzítésbe")
            }
            action={
              <button
                type="button"
                onClick={() => setLastInternalUse(null)}
                aria-label="Bezárás"
              >
                <Icon name="x" size={14} />
              </button>
            }
          />
        </div>
      ) : null}

      <div
        className={`grid flex-1 grid-cols-1 items-start gap-6 ${PAGE_GUTTER_X} pb-8 lg:grid-cols-[minmax(0,1fr)_424px]`}
      >
        <div className="flex min-w-0 flex-col gap-5">
          <fieldset
            disabled={locked}
            className={`contents ${FADED_WHEN_LOCKED}`}
          >
            <PilotCard className="px-5 py-6">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-pilot-grey-900">
                  Termék keresése
                </h2>
                <PilotButton
                  variant="secondary"
                  size="regular"
                  onClick={() => {
                    setManualTried(false);
                    setManualDraft((open) => (open ? null : EMPTY_MANUAL));
                  }}
                >
                  Kézi tétel
                </PilotButton>
              </div>
              {manualDraft ? (
                <form
                  aria-label="Kézi tétel"
                  className="mb-4 grid grid-cols-1 gap-2 rounded-lg bg-pilot-grey-50 p-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,0.8fr)]"
                  onSubmit={(event) => {
                    event.preventDefault();
                    addManualLine();
                  }}
                >
                  {(
                    [
                      ["description", "Megnevezés", "text"],
                      ["quantity", "Darabszám", "number"],
                      ["unitGross", "Bruttó egységár (Ft)", "number"],
                    ] as const
                  ).map(([field, label, type]) => (
                    <label
                      key={field}
                      className="flex min-w-0 flex-col gap-1 text-[13px]"
                    >
                      <span className="text-[13px] font-medium text-pilot-grey-500">
                        {label}
                      </span>
                      {type === "number" ? (
                        <ScanSafeNumberInput
                          min={0}
                          value={manualDraft[field]}
                          onValue={(value) => setManualField(field, value)}
                          onChange={(event) =>
                            setManualField(field, event.target.value)
                          }
                          onEnter={(scannedCode) => {
                            // an ordinary Enter sends the form, as in any other field of it
                            if (scannedCode !== null)
                              closeNumberField(scannedCode);
                          }}
                          className={MANUAL_FIELD}
                        />
                      ) : (
                        <input
                          type="text"
                          autoFocus
                          value={manualDraft[field]}
                          onChange={(event) =>
                            setManualField(field, event.target.value)
                          }
                          className={MANUAL_FIELD}
                        />
                      )}
                    </label>
                  ))}
                  <label className="flex min-w-0 flex-col gap-1 text-[13px]">
                    <span className="text-[13px] font-medium text-pilot-grey-500">
                      ÁFA
                    </span>
                    <PilotSelect
                      value={manualDraft.vatRatePercent}
                      onChange={(nextValue) =>
                        setManualDraft((current) =>
                          current
                            ? { ...current, vatRatePercent: nextValue }
                            : current,
                        )
                      }
                      className="w-full min-w-0"
                      chevron
                    >
                      {POS_MANUAL_VAT_RATES.map((rate) => (
                        <option key={rate} value={String(rate)}>
                          {rate}%
                        </option>
                      ))}
                    </PilotSelect>
                  </label>
                  <p className="text-[13px] text-pilot-grey-600 sm:col-span-4">
                    Készletet nem von le; a végösszegben és a számlán benne van.
                  </p>
                  {manualTried && manualProblem ? (
                    <p
                      role="alert"
                      className="text-[13px] text-pilot-red-700 sm:col-span-4"
                    >
                      {manualProblem}
                    </p>
                  ) : null}
                  <div className="flex gap-2 sm:col-span-4">
                    <PilotButton variant="primary" size="regular" type="submit">
                      Hozzáadás a kosárhoz
                    </PilotButton>
                    <PilotButton
                      variant="secondary"
                      size="regular"
                      onClick={() => setManualDraft(null)}
                    >
                      Mégsem
                    </PilotButton>
                  </div>
                </form>
              ) : null}
              <div className="relative">
                <Icon
                  name="search"
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-pilot-grey-500"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  autoFocus
                  value={searchTerm}
                  onChange={(event) => {
                    pendingEnter.current = null;
                    setCardNotice(null);
                    setSearchTerm(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    const typed = event.currentTarget.value;
                    // no item number or barcode has a space (311 of the item numbers have no digit): a name of words stays as it is
                    // a card may also be closed with Tab or a line feed; anything else only with Enter
                    if (
                      locked ||
                      !(loyaltyCardNumber(typed)
                        ? endsScan(event)
                        : event.key === "Enter")
                    )
                      return;
                    if (!/^\S+$/.test(typed.trim())) return;
                    event.preventDefault();
                    // a held or twice-pressed Enter is not a second scan: that one types the code again
                    if (event.repeat || pendingEnter.current === typed) return;
                    pendingEnter.current = typed;
                    event.currentTarget.select();
                    scanInTill(typed);
                  }}
                  placeholder="Cikkszám, terméknév vagy vonalkód…"
                  aria-label="Termék keresése"
                  className="h-[50px] w-full min-w-0 rounded-lg bg-white pl-10 pr-3 text-[13px] text-pilot-grey-900 ring-1 ring-pilot-grey-500 placeholder:text-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
                />
              </div>
              {/*
              Reserve feedback space so result buttons never move on add. The mint
              background shows only while there is something to say: an empty tinted
              box under the search field read as a stray element (stage photo, 390 px).
            */}
              <p
                role="status"
                aria-live="polite"
                className={`mt-3 flex h-[50px] items-center rounded-lg px-3 text-[13px] text-pilot-aqua-700 ${
                  lastAdded ? "bg-pilot-aqua-50" : ""
                }`}
              >
                <span className="truncate" title={lastAdded?.productName}>
                  {lastAdded
                    ? `Hozzáadva: ${lastAdded.productName}. A kosárban: ${lastAdded.quantity} ${lastAdded.unit}`
                    : fieldScan
                      ? "A vonalkód egy szám mezőjébe került, a szám visszaállt. Ha nincs találat, olvasd be újra."
                      : ""}
                </span>
              </p>
              {cardNotice ? (
                <p
                  role="status"
                  className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-900 ring-1 ring-amber-300"
                >
                  {cardNotice}
                </p>
              ) : null}
              {unsold.length > 0 ? (
                <div
                  aria-live="assertive"
                  data-testid="pos-unsold-scans"
                  className="mt-2 flex items-start justify-between gap-3 rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-900 ring-1 ring-amber-300"
                >
                  <div className="min-w-0 break-all">
                    <UnsoldLine
                      codes={unsold.filter((entry) => !entry.failed)}
                      before="Nem került a kosárba:"
                      after="Válassz a listából, vagy olvasd be újra."
                    />
                    <UnsoldLine
                      codes={unsold.filter((entry) => entry.failed)}
                      before="A keresés nem sikerült, nem került a kosárba:"
                      after="Olvasd be újra."
                    />
                  </div>
                  <button
                    type="button"
                    className="shrink-0 cursor-pointer font-semibold underline"
                    onClick={() => {
                      setUnsold([]);
                      searchInputRef.current?.focus();
                    }}
                  >
                    Bezárás
                  </button>
                </div>
              ) : null}
            </PilotCard>

            <PilotCard className="overflow-hidden">
              <PilotCardHeader
                title="Találatok"
                action={
                  <PilotBadge variant="grey">
                    {searchResults.length} találat
                  </PilotBadge>
                }
              />
              {searching || (pendingScans > 0 && searchResults.length === 0) ? (
                <div className="p-5" aria-label="Keresés folyamatban">
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ) : searchResults.length === 0 ? (
                /* an empty card is one line, not a tall box (Picasso 3.19, acrobot 62633; the same below for the day's sales and internal uses) */
                <p className="px-5 py-3 text-[13px] text-pilot-grey-500">
                  {searchTerm.trim()
                    ? unsold.some(
                        (entry) => entry.failed && entry.code === searchTerm,
                      )
                      ? "A keresés nem sikerült."
                      : "Nincs találat."
                    : "Keress cikkszám, terméknév vagy vonalkód alapján."}
                </p>
              ) : (
                searchResults.map((product) => (
                  <button
                    key={product.variantId}
                    type="button"
                    onClick={() => addToCart(product)}
                    disabled={Boolean(product.unsellableReason) && !internalUse}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto_18px] items-center gap-3 px-4 py-4 text-left transition-colors hover:bg-pilot-aqua-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                  >
                    <span className="min-w-0">
                      <span className="block break-words text-[13px] font-semibold text-pilot-grey-900">
                        {product.productName}
                      </span>
                      <span className="mt-1 block break-all text-[13px] text-pilot-grey-500">
                        {product.sku}
                      </span>
                      {product.unsellableReason ? (
                        <span className="mt-1 block text-[13px] font-semibold text-pilot-amber-700">
                          Nem adható el: {product.unsellableReason}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-right">
                      <span className="block text-[13px] font-semibold tabular-nums text-pilot-grey-900">
                        {product.grossPrice
                          ? formatMoney(product.grossPrice, "HUF", {
                              fractionDigits: 2,
                            })
                          : "Nincs ár"}
                      </span>
                      {product.regularGrossPrice ? (
                        <SaleMark regularGross={product.regularGrossPrice} />
                      ) : null}
                      <span
                        className={`mt-1 block text-[13px] tabular-nums ${product.stockTracked !== false && Number(product.currentStock) <= 0 ? "text-pilot-amber-700" : "text-pilot-grey-600"}`}
                      >
                        {product.stockTracked === false
                          ? "Készlet nélkül"
                          : `Készlet: ${product.currentStock} ${product.unit}`}
                      </span>
                    </span>
                    <span
                      aria-hidden="true"
                      className="text-center text-lg font-semibold text-pilot-aqua-700"
                    >
                      {product.unsellableReason && !internalUse ? "" : "+"}
                    </span>
                  </button>
                ))
              )}
            </PilotCard>
          </fieldset>

          <PilotCard>
            <PilotCardHeader
              title="Mai eladások"
              action={
                <span className="text-[13px] text-pilot-grey-500">
                  Csak a mai nap · legfeljebb 10
                </span>
              }
            />
            {loadingRecent ? (
              <div className="p-5">
                <Skeleton className="h-4 w-1/3" />
              </div>
            ) : recentSales.length === 0 ? (
              <p className="px-5 py-3 text-[13px] text-pilot-grey-500">
                Ma még nem történt eladás.
              </p>
            ) : (
              <div className="px-4">
                {recentSales.map((sale) => (
                  <button
                    key={sale.id}
                    type="button"
                    onClick={() => router.push(`/pos/${sale.id}`)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto_12px] items-center gap-3 border-b border-pilot-grey-100 py-4 text-left last:border-0 hover:bg-pilot-grey-50"
                  >
                    <span className="min-w-0">
                      <span className="block break-all text-[13px] font-semibold text-pilot-grey-900">
                        {sale.orderNumber}
                      </span>
                      <span className="mt-1 block text-[13px] text-pilot-grey-500">
                        {new Date(sale.createdAt).toLocaleTimeString("hu-HU", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        ·{" "}
                        {sale.paymentMethod
                          ? PAYMENT_METHOD_LABEL[sale.paymentMethod]
                          : "—"}{" "}
                        · {sale.lineCount} tétel
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-pilot-grey-900">
                      {formatMoney(sale.totalGross, "HUF", {
                        fractionDigits: 2,
                      })}
                    </span>
                    <span aria-hidden="true" className="text-pilot-grey-600">
                      ›
                    </span>
                  </button>
                ))}
              </div>
            )}
          </PilotCard>

          <PilotCard>
            <PilotCardHeader
              title="Mai belső felhasználások"
              action={
                <span className="text-[13px] text-pilot-grey-500">
                  Nem eladás · beszerzési áron
                </span>
              }
            />
            {recentInternalUses.length === 0 ? (
              <p className="px-5 py-3 text-[13px] text-pilot-grey-500">
                Ma még nem volt belső felhasználás.
              </p>
            ) : (
              <div className="px-4" data-testid="pos-internal-uses">
                {recentInternalUses.map((item) => (
                  <div
                    key={item.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-pilot-grey-100 py-4 last:border-0"
                  >
                    <span className="min-w-0">
                      <span className="block break-all text-[13px] font-semibold text-pilot-grey-900">
                        {item.number}
                      </span>
                      <span className="mt-1 block text-[13px] text-pilot-grey-500">
                        {new Date(item.occurredAt).toLocaleTimeString("hu-HU", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}{" "}
                        · {item.performedByName ?? "—"} · {item.lineCount} tétel
                      </span>
                      <span className="mt-1 block break-words text-[13px] text-pilot-grey-700">
                        {item.note}
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-pilot-grey-900">
                      {item.totalCost === null
                        ? "ár nélkül"
                        : formatMoney(item.totalCost, "HUF", {
                            fractionDigits: 0,
                          })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </PilotCard>
        </div>

        <div className="min-w-0 lg:sticky lg:top-16">
          <PilotCard className="flex flex-col overflow-hidden lg:h-[min(830px,calc(100dvh-12.5rem))]">
            <div className="flex shrink-0 items-center justify-between px-4 py-3">
              <h2 className="text-sm font-semibold text-pilot-grey-900">
                Kosár
              </h2>
              <PilotBadge variant="grey">{cart.length} tétel</PilotBadge>
            </div>
            <div
              ref={cartListRef}
              data-testid="pos-cart-lines"
              className="px-2 pb-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain"
            >
              {cart.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-5 py-10 text-center">
                  <Icon name="cart" size={24} className="text-pilot-grey-500" />
                  <p className="text-[13px] text-pilot-grey-500">
                    A kosár üres. Keress rá egy termékre a hozzáadáshoz.
                  </p>
                </div>
              ) : (
                <fieldset
                  disabled={locked}
                  className={`min-w-0 space-y-2 ${FADED_WHEN_LOCKED}`}
                >
                  {cart.map((line) => {
                    const justAdded = lastAdded?.variantId === line.variantId;
                    return (
                      <div
                        key={line.variantId}
                        data-variant-id={line.variantId}
                        data-just-added={justAdded ? "true" : undefined}
                        className={`rounded-[10px] border border-pilot-grey-200 p-3 transition-colors duration-500 ${justAdded ? "bg-pilot-aqua-50" : "bg-white"}`}
                      >
                        <div className="mb-2 flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="break-words text-[13px] font-semibold leading-4 text-pilot-grey-900">
                              {line.productName}
                            </p>
                            <p className="mt-0.5 break-all text-[13px] leading-[14px] text-pilot-grey-500">
                              {line.manual
                                ? `Kézi tétel · ${line.vatRate}% ÁFA · készlet nélkül`
                                : line.sku}
                            </p>
                            {line.regularGross &&
                            line.unitGross < line.regularGross ? (
                              <SaleMark regularGross={line.regularGross} />
                            ) : null}
                          </div>
                          <button
                            type="button"
                            onClick={() => removeLine(line.variantId)}
                            aria-label={`${line.productName} eltávolítása`}
                            className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-pilot-grey-600 hover:bg-pilot-grey-100"
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                        <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.3fr)_minmax(0,0.85fr)] gap-2">
                          <NumberInput
                            label="Mennyiség"
                            ariaLabel={`Mennyiség (${line.unit})`}
                            suffix={line.unit}
                            value={line.quantity}
                            min={0.001}
                            onEnter={closeNumberField}
                            onChange={(value) =>
                              updateQuantity(line.variantId, value)
                            }
                          />
                          <NumberInput
                            label="Egységár"
                            ariaLabel="Egységár (Ft, bruttó)"
                            suffix="Ft"
                            value={line.unitGross}
                            min={0}
                            onEnter={closeNumberField}
                            onChange={(value) =>
                              updateUnitGross(line.variantId, value)
                            }
                          />
                          <NumberInput
                            label="Kedvezmény"
                            suffix="%"
                            ariaLabel={`${line.productName} kedvezmény`}
                            value={line.discountPercent}
                            min={0}
                            onEnter={closeNumberField}
                            onChange={(value) =>
                              updateLineDiscount(line.variantId, value)
                            }
                          />
                        </div>
                        <p className="mt-1 text-right text-[13px] font-semibold leading-4 tabular-nums text-pilot-grey-900">
                          {formatMoney(
                            line.unitGross *
                              line.quantity *
                              (1 - line.discountPercent / 100),
                            "HUF",
                            { fractionDigits: 2 },
                          )}
                        </p>
                      </div>
                    );
                  })}
                </fieldset>
              )}
            </div>

            <div
              data-testid="pos-cart-footer"
              className="flex shrink-0 flex-col gap-3 border-t border-pilot-grey-200 bg-white p-4"
            >
              {unanswered ? (
                <>
                  <Alert
                    variant="danger"
                    className="!px-3 !py-2 [&_p]:!text-[13px]"
                    title={`Nem tudni, hogy ${unansweredName} rögzült-e`}
                    description={`${error ?? "Az előző kérés válasza nem érkezett meg."} Az Újrapróbálás ugyanazt a kérést küldi: ha már rögzült, azt adja vissza, nem rögzít másodikat. Addig a kosár zárolva van. Ha előbb újratöltöd a lapot, nézd meg a mai listában, mielőtt újra rögzíted.`}
                  />
                  <div className="text-[13px] font-semibold [&_button]:!h-[42px] [&_button]:!rounded-lg">
                    <PilotButton
                      variant="primary"
                      size="regular"
                      fullWidth
                      onClick={() => send(unanswered)}
                      disabled={checkingOut}
                    >
                      {checkingOut
                        ? "Újrapróbálás folyamatban…"
                        : unanswered.kind === "SALE"
                          ? `Újrapróbálás · ${formatMoney(payableGross, "HUF", { fractionDigits: 2 })}`
                          : "Újrapróbálás"}
                    </PilotButton>
                  </div>
                </>
              ) : (
                <fieldset
                  disabled={locked}
                  className={`contents ${FADED_WHEN_LOCKED}`}
                >
                  {loyaltyCard ? (
                    <div
                      ref={customerBlockRef}
                      data-testid="pos-customer"
                      className="flex flex-col gap-2"
                    >
                      <p className="text-[13px] font-medium text-pilot-grey-500">
                        Vevő (hűségpont)
                      </p>
                      {customer ? (
                        <div
                          data-testid="pos-customer-chosen"
                          className="flex items-start justify-between gap-2 rounded-lg bg-pilot-aqua-50 px-3 py-2 text-[13px] text-pilot-grey-900"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold">
                              {customer.name}
                            </p>
                            <p className="text-pilot-grey-600">
                              {customer.customerNumber}
                              {customer.email ? ` · ${customer.email}` : ""}
                            </p>
                            {customer.email ? (
                              <p className="text-pilot-grey-600">
                                {customer.loyaltyBalance === null
                                  ? "Még nincs pont-egyenlege a webshopban."
                                  : `Egyenleg: ${customer.loyaltyBalance} pont`}
                              </p>
                            ) : (
                              <p className="text-pilot-amber-700">
                                Nincs e-mail-címe: a pont nem írható jóvá.
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setCustomer(null)}
                            aria-label="Vevő levétele"
                            className="shrink-0"
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={customerNumber}
                            onChange={(event) =>
                              setCustomerNumber(event.target.value)
                            }
                            onKeyDown={(event) => {
                              // Tab closes a card that was not asked about yet; after that it leaves the field
                              if (
                                event.key === "Enter" ||
                                (fieldCard &&
                                  fieldCard !== askedCard &&
                                  endsScan(event))
                              ) {
                                event.preventDefault();
                                lookupCustomer();
                              }
                            }}
                            // what is read into it next replaces what stands there
                            onFocus={(event) => event.currentTarget.select()}
                            aria-label="Vevőszám vagy QR"
                            placeholder="Vevőszám, vagy olvasd be a QR-kódot"
                            autoComplete="off"
                            className="h-[38px] min-w-0 flex-1 rounded-lg bg-white px-3 py-2 text-[13px] text-pilot-grey-900 ring-1 ring-pilot-grey-500 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
                          />
                          <button
                            type="button"
                            onClick={() => lookupCustomer()}
                            disabled={
                              !customerNumber.trim() || lookingUpCustomer
                            }
                            className="h-[38px] shrink-0 cursor-pointer rounded-lg bg-pilot-aqua-600 px-3 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Keresés
                          </button>
                        </div>
                      )}
                      {customer &&
                      redemptionRules &&
                      customer.loyaltyBalance ? (
                        <div
                          data-testid="pos-redeem"
                          className="flex flex-col gap-1 rounded-lg ring-1 ring-pilot-grey-200 p-2 text-[13px]"
                        >
                          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                            <NumberInput
                              label="Beváltott pont"
                              ariaLabel="Beváltott pont"
                              suffix="pont"
                              value={redeemPoints}
                              min={0}
                              onEnter={closeNumberField}
                              onChange={(value) => {
                                setRedeemPoints(
                                  Number.isFinite(value) && value > 0
                                    ? value
                                    : 0,
                                );
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setRedeemPoints(
                                  maxPosRedeemablePoints(
                                    customer.loyaltyBalance ?? 0,
                                    totalGross,
                                    redemptionRules,
                                  ),
                                );
                              }}
                              className="h-[38px] shrink-0 cursor-pointer rounded-lg bg-pilot-aqua-600 px-3 text-[13px] font-semibold text-white"
                            >
                              Mind
                            </button>
                          </div>
                          {redemptionCheck && !redemptionCheck.ok ? (
                            <p
                              role="alert"
                              data-testid="pos-redeem-error"
                              className="text-pilot-red-700"
                            >
                              {redemptionCheck.reason}
                            </p>
                          ) : null}
                          {redemptionCheck?.ok ? (
                            <p
                              data-testid="pos-redeem-value"
                              className="text-pilot-grey-600"
                            >
                              {`Pontból: −${formatMoney(redemptionCheck.valueHuf, "HUF", { fractionDigits: 0 })}`}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {customerError ? (
                        <p
                          role="alert"
                          data-testid="pos-customer-error"
                          className="text-[13px] text-pilot-red-700"
                        >
                          {customerError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="grid grid-cols-[160px_minmax(0,1fr)] items-center gap-3">
                    <NumberInput
                      label="Végösszeg kedvezmény"
                      ariaLabel="Végösszeg kedvezmény"
                      suffix="%"
                      value={discountPercent}
                      min={0}
                      onEnter={closeNumberField}
                      onChange={(value) =>
                        setDiscountPercent(clampDiscount(value))
                      }
                    />
                    <div className="flex items-center justify-end gap-2 text-[13px]">
                      <span className="text-pilot-grey-600">Részösszeg</span>
                      <span className="whitespace-nowrap font-medium tabular-nums text-pilot-grey-900">
                        {formatMoney(subtotalGross, "HUF", {
                          fractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>
                  {internalUse ? (
                    <p
                      className="rounded-lg bg-pilot-grey-100 px-3 py-3 text-[13px] text-pilot-grey-700"
                      data-testid="pos-internal-use-notice"
                    >
                      Belső felhasználás: nem eladás, nincs fizetés, és a
                      bevételbe nem számít. A készlet csökken, az érték
                      beszerzési áron kerül a nyilvántartásba.
                    </p>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] text-pilot-grey-600">
                        Fizetendő
                      </span>
                      <p className="text-[26px] font-semibold leading-tight tabular-nums text-pilot-grey-900">
                        {formatMoney(payableGross, "HUF", {
                          fractionDigits: 2,
                        })}
                      </p>
                    </div>
                  )}
                  <div>
                    <p className="mb-2 text-[13px] text-pilot-grey-600">
                      Fizetési mód
                    </p>
                    <div
                      className={`grid ${checkoutOptions.length === 3 ? "grid-cols-3" : "grid-cols-2"} gap-2 text-[13px] font-semibold`}
                    >
                      {checkoutOptions.map(renderCheckoutOption)}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[13px] font-semibold">
                      {renderCheckoutOption(CASH_DESK_OPTION)}
                      {renderCheckoutOption(INTERNAL_USE_OPTION)}
                    </div>
                  </div>
                  {internalUse ? (
                    <label className="block text-[13px] text-pilot-grey-700">
                      <span className="mb-1 block font-semibold">
                        Miért vették ki? (kötelező)
                      </span>
                      <textarea
                        value={internalNote}
                        onChange={(event) =>
                          setInternalNote(event.target.value)
                        }
                        maxLength={POS_INTERNAL_USE_NOTE_MAX}
                        rows={3}
                        className="w-full rounded-lg border border-pilot-grey-500 bg-white px-3 py-2 text-[13px] text-pilot-grey-900 focus:border-pilot-aqua-600 focus:outline-none"
                        placeholder="Például: a bemutató akváriumba, műhely, csere a vevőnek"
                      />
                      <span className="mt-1 block text-right text-[13px] text-pilot-grey-500">
                        {internalNote.length} / {POS_INTERNAL_USE_NOTE_MAX}
                      </span>
                    </label>
                  ) : null}
                  {internalUse && internalUseManualLines.length > 0 ? (
                    <Alert
                      variant="danger"
                      className="!px-3 !py-2 [&_p]:!text-[13px]"
                      title="Kézi tétel nem lehet belső felhasználás"
                      description={`Csak termék rögzíthető így; vedd ki a kosárból: ${internalUseManualLines.map((line) => line.productName).join(", ")}.`}
                    />
                  ) : null}
                  {stockWarnings.length > 0 ? (
                    <div data-testid="pos-stock-warning">
                      <Alert
                        variant="info"
                        role="alert"
                        className="!border-pilot-amber-100 !bg-pilot-amber-50 !text-pilot-amber-700 !px-3 !py-2 [&_p]:!text-[13px]"
                        title="A mennyiség meghaladja a készletet"
                        description={`${stockWarnings[0]!.sku}: kosár ${stockWarnings[0]!.quantity} ${stockWarnings[0]!.unit}, készlet ${stockWarnings[0]!.currentStock} ${stockWarnings[0]!.unit}${stockWarnings.length > 1 ? `; további ${stockWarnings.length - 1} termék` : ""}. Eladás engedélyezett; keresési készlet alapján becslés.`}
                      />
                    </div>
                  ) : (
                    <p className="rounded-lg bg-pilot-grey-100 px-3 py-4 text-[13px] text-pilot-grey-600">
                      Negatív készlet engedélyezett, figyelmeztetéssel.
                    </p>
                  )}
                  <PilotPosWebshopOrders token={token} lines={cart} />
                  {unsellableLines.length > 0 ? (
                    <Alert
                      variant="danger"
                      className="!px-3 !py-2 [&_p]:!text-[13px]"
                      title="Nem adható el"
                      description={`Vedd ki a kosárból: ${unsellableLines.map((line) => `${line.productName} (${line.unsellableReason})`).join(", ")}.`}
                    />
                  ) : null}
                  {missingVat.length > 0 ? (
                    <Alert
                      variant="danger"
                      className="!px-3 !py-2 [&_p]:!text-[13px]"
                      title="Hiányzó ÁFA kulcs"
                      description={`Nincs beállítva ÁFA kulcs ehhez a termékhez: ${missingVat[0]!.sku}${missingVat.length > 1 ? ` (+${missingVat.length - 1} termék)` : ""}.`}
                    />
                  ) : null}
                  {error ? (
                    <Alert
                      variant="danger"
                      className="!px-3 !py-2 [&_p]:!text-[13px]"
                      title="Hiba történt"
                      description={error}
                      action={
                        <button
                          type="button"
                          onClick={() => setError(null)}
                          aria-label="Bezárás"
                        >
                          <Icon name="x" size={14} />
                        </button>
                      }
                    />
                  ) : null}
                  {invoicing && canInvoice ? (
                    <div className="text-[13px] font-semibold [&_button]:!h-[42px] [&_button]:!rounded-lg">
                      <PilotButton
                        variant="primary"
                        size="regular"
                        fullWidth
                        onClick={sendToInvoice}
                        disabled={
                          cart.length === 0 ||
                          pendingScans > 0 ||
                          missingVat.length > 0 ||
                          unsellableLines.length > 0
                        }
                      >
                        {`Tovább a számlához · ${formatMoney(payableGross, "HUF", { fractionDigits: 2 })}`}
                      </PilotButton>
                    </div>
                  ) : internalUse && canManage ? (
                    <div className="text-[13px] font-semibold [&_button]:!h-[42px] [&_button]:!rounded-lg">
                      <PilotButton
                        variant="primary"
                        size="regular"
                        fullWidth
                        onClick={recordInternalUse}
                        disabled={
                          cart.length === 0 ||
                          checkingOut ||
                          lookingUpCustomer ||
                          pendingScans > 0 ||
                          internalNoteMissing ||
                          internalUseManualLines.length > 0
                        }
                      >
                        {checkingOut
                          ? "Rögzítés folyamatban…"
                          : "Belső felhasználás rögzítése"}
                      </PilotButton>
                    </div>
                  ) : !invoicing && canManage ? (
                    <div className="text-[13px] font-semibold [&_button]:!h-[42px] [&_button]:!rounded-lg">
                      <PilotButton
                        variant="primary"
                        size="regular"
                        fullWidth
                        onClick={checkout}
                        disabled={
                          cart.length === 0 ||
                          checkingOut ||
                          lookingUpCustomer ||
                          cardWaiting ||
                          pendingScans > 0 ||
                          missingVat.length > 0 ||
                          unsellableLines.length > 0 ||
                          redemptionRefused
                        }
                      >
                        {checkingOut
                          ? "Fizetés folyamatban…"
                          : lookingUpCustomer || cardWaiting
                            ? "Vevő keresése…"
                            : pendingScans > 0
                              ? "Beolvasás…"
                              : `Fizetés · ${formatMoney(totalGross - redeemedHuf, "HUF", { fractionDigits: 2 })}`}
                      </PilotButton>
                    </div>
                  ) : null}
                </fieldset>
              )}
            </div>
          </PilotCard>
        </div>
      </div>
    </PilotThemeRoot>
  );
}
