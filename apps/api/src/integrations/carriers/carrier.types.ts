/**
 * A FUVAROZOI KLIENSEK KOZOS FELULETE (acrobot 26354; a Foxpost prompt 13-18.
 * pontja). A FOXPOST es a GLS ugyanezt adja; a rendeles-oldal (nautilus,
 * Rendelesek 5. PR) csak ezt latja.
 *
 * ELES FIOKOT SEMMI NEM HIV ALAPBOL: a mod `stub` (alszolgaltato), es csak egy
 * kifejezett `live` beallitas visz a valodi szolgaltatohoz. A Foxpost Web API
 * eles fiokja valodi kuldemenyt hoz letre (store/.foxpost-credentials
 * fejlece), teszt-kulcsunk nincs.
 */
/** `mpl`: the Magyar Posta through Packli (card 0588e52b; `PackliApiClient`). */
export type CarrierCode = "foxpost" | "gls" | "mpl";

/** FOXPOST csomagmeret (OpenAPI: CreateParcelRequest.size, "xs, s, m, l, xl"). */
export type ParcelSize = "xs" | "s" | "m" | "l" | "xl";

export type ParcelDestination =
  | {
      kind: "point";
      pointId: string;
      /** MPL only: a Postapont or a parcel locker picks the Packli service (default Postapont). */
      pointKind?: "postapont" | "locker";
      /**
       * MPL through the Posta only: the point's type at the Posta (PM post office, PP Postapont, CS parcel locker), its delivery mode;
       * stored on the order by the shop (commerce #978).
       */
      postaPointType?: "PM" | "PP" | "CS";
      /** MPL through the Posta only: the point's own address (the Posta's delivery address with the pickup site). */
      pointAddress?: { zip: string; city: string; address: string };
    }
  | { kind: "home"; zip: string; city: string; address: string };

export interface CreateParcelInput {
  /**
   * A fuvarozoi referencia: a rendelesszam (Balazs, 2026-10-05). EGY helyen
   * allitjuk elo, a hivo oldalon (`shipmentReference`), nem itt.
   */
  reference: string;
  recipient: { name: string; phone: string; email: string };
  destination: ParcelDestination;
  /** FOXPOST: ha nincs megadva, a szolgaltato alaperteke. MPL (Packli): kotelezo. */
  size?: ParcelSize;
  /** MPL (Packli) only, and required there: the parcel's weight in kg (0.1 to 40, ParcelCreateRequest.weight). */
  weightKg?: number;
  /** Utanvet osszege egesz forintban; ha nincs, nincs utanvet. */
  codHuf?: number;
  /**
   * Az utanvet hivatkozasa: a SZAMLA sorszama (Balazs GLS-beallitasa, emlek
   * 2109). Ha nincs megadva, a referencia (rendelesszam). A Foxpost nem kéri.
   */
  codReference?: string;
  /** A cimken allo szoveg: a rendelesazonosito (es kesobb a vevo megjegyzese). GLS: `Content`. */
  labelContent?: string;
  /**
   * A szallitonak szolo uzenet (commerce #493: a penztarban, legfeljebb 50
   * karakter, csak hazhoz szallitasnal). Foxpost: `deliveryNote` (a hazhoz
   * szallito futarnak, 50 karakter, a teszt-API leirasan merve, v1.2.14). GLS:
   * a cimke szovegebe kerul (`labelContent`), mert kulon mezo nincs ra.
   */
  courierNote?: string;
}

export interface TrackingEvent {
  status: string;
  statusText: string;
  at: Date | null;
}

/**
 * EGY LETREJOTT CSOMAG A SZALLITONAL. A `parcelNumber` a vevo es a kollega
 * szama (FOXPOST: CLFOX vonalkod, GLS: ParcelNumber). A `carrierParcelId` a
 * szallito belso azonositoja, ha a cimke ujrakeresehez vagy a torleshez az
 * kell (GLS: ParcelId; a MyGLS WSDL szerint a GetPrintedLabels es a
 * DeleteLabels ParcelIdList-et var, nem csomagszamot). FOXPOST-nal nincs.
 */
export interface ParcelRef {
  parcelNumber: string;
  carrierParcelId?: string | null;
}

/**
 * WHERE A PARCEL STANDS AT THE CARRIER, asked before it is cancelled and after a cancel whose answer proves nothing (card c66f0758).
 *   untouched  the carrier has it, and its tracking shows nothing beyond the parcel's own creation
 *   moved      the tracking shows a later event
 *   gone       the carrier itself says it has no such parcel
 *   unknown    it answered, and the answer decides nothing
 * A carrier that cannot be asked is an error, never `unknown`. `said` is the carrier's codes for the log, never its free text.
 */
export interface ParcelStanding {
  at: "untouched" | "moved" | "gone" | "unknown";
  said: string;
}

export interface CarrierClient {
  readonly carrier: CarrierCode;
  /** Absent: the carrier's own answer to the cancel decides alone (MPL, until the day's close). */
  standing?(parcel: ParcelRef, createdAt: Date): Promise<ParcelStanding>;
  createParcel(input: CreateParcelInput): Promise<ParcelRef>;
  labelPdf(parcel: ParcelRef): Promise<Buffer>;
  tracking(parcel: ParcelRef): Promise<TrackingEvent[]>;
  cancelParcel(parcel: ParcelRef): Promise<void>;
}

/**
 * A HIBA KODJA ES A FELHASZNALONAK SZOLO MONDAT (prompt 18. pont): a kollega
 * egy tennivalot lat, nem nyers szolgaltatoi valaszt. A technikai reszlet
 * (`detail`) csak naplozasra valo, a feluletre nem megy ki.
 */
export type CarrierErrorCode =
  | "NOT_CONFIGURED"
  | "SERVICE_UNAVAILABLE"
  | "TIMEOUT"
  | "INVALID_POINT"
  | "INVALID_ADDRESS"
  | "INVALID_SIZE"
  | "LABEL_FAILED"
  | "DUPLICATE"
  | "UNCONFIRMED"
  | "NO_PARCEL"
  | "REJECTED"
  | "UNEXPECTED_RESPONSE"
  /** the parcel already moved at the carrier: nothing was called to cancel it */
  | "MOVED"
  /** the carrier did not say where the parcel stands, before the cancel: nothing was called */
  | "STANDING_UNKNOWN"
  /** the carrier answered, and the answer does not decide it: asking again helps nobody */
  | "STANDING_UNDECIDED"
  /** marked as deleted at the carrier, and the carrier still has it */
  | "STILL_THERE"
  /** not the parcel the caller saw, or somebody else cancelled it in the meantime */
  | "PARCEL_CHANGED"
  /** the connection is read-only (`live-read`): no shipment is created or cancelled from here (card 6ae05968) */
  | "READ_ONLY";

export const CARRIER_ERROR_MESSAGE: Record<CarrierErrorCode, string> = {
  NOT_CONFIGURED:
    "A szállító hozzáférése nincs beállítva. Szólj a rendszergazdának.",
  SERVICE_UNAVAILABLE:
    "A szállító rendszere most nem érhető el. Próbáld újra néhány perc múlva.",
  TIMEOUT:
    "A szállító nem válaszolt időben. Mielőtt újra próbálod, frissítsd az oldalt, mert a csomag közben létrejöhetett.",
  INVALID_POINT:
    "Érvénytelen átvételi pont. Frissítsd a pontot és próbáld újra.",
  INVALID_ADDRESS:
    "Hibás vagy hiányos szállítási cím vagy elérhetőség. Javítsd a rendelés adatait és próbáld újra.",
  INVALID_SIZE: "Érvénytelen csomagméret. Válassz másik méretet.",
  LABEL_FAILED:
    "A címke most nem készült el. A csomag létezik, a címkét próbáld újra letölteni.",
  DUPLICATE:
    "Ehhez a rendeléshez már tartozik csomag. Ne hozz létre duplikátumot.",
  UNCONFIRMED:
    "Ehhez a rendeléshez egy csomag létrehozása folyamatban van, vagy az eredménye bizonytalan. Várj egy percet és frissítsd az oldalt. Ha a csomagszám akkor sem jelenik meg, nézd meg a szállító felületén, létrejött-e, és csak utána engedd újra a létrehozást.",
  NO_PARCEL: "Ehhez a rendeléshez még nincs csomag.",
  REJECTED:
    "A szállító elutasította a csomagot. Ellenőrizd a rendelés adatait, és próbáld újra.",
  UNEXPECTED_RESPONSE:
    "A szállító válasza nem értelmezhető, de a csomag nála már létrejöhetett. Ne add fel újra, mert kettő lehet belőle: előbb nézd meg a szállító felületén.",
  MOVED:
    "A csomag a szállítónál már elindult, innen nem törölhető. A szállítóval kell rendezni.",
  STANDING_UNKNOWN:
    "A szállító most nem mondta meg, hol tart a csomag, ezért nem történt semmi. Próbáld újra néhány perc múlva.",
  STANDING_UNDECIDED:
    "A szállító válaszolt, de nem derül ki belőle, törölhető-e a csomag, ezért nem történt semmi. Nézd meg a szállító felületén.",
  STILL_THERE:
    "A szállító szerint ez a csomag még megvan. Előbb a szállító felületén töröld.",
  PARCEL_CHANGED:
    "A rendelés csomagja közben megváltozott. Frissítsd az oldalt, és nézd meg, melyik csomagja él.",
  READ_ONLY:
    "A szállító kapcsolata csak olvasó módban fut (követés): csomagot innen most nem lehet feladni vagy lemondani. A csomagot a szállító felületén add fel.",
};

export class CarrierError extends Error {
  readonly userMessage: string;

  constructor(
    readonly code: CarrierErrorCode,
    /** null, ha a hiba nem egy szallitohoz kotodik (pl. nincs csomag). */
    readonly carrier: CarrierCode | null,
    readonly detail?: string,
  ) {
    super(`${carrier ?? "carrier"}:${code}`);
    this.name = "CarrierError";
    this.userMessage = CARRIER_ERROR_MESSAGE[code];
  }
}

/** A szolgaltato elerese: alszolgaltato, teszt-host vagy eles. */
export type CarrierMode = "stub" | "test" | "live";

/**
 * The setting `live-read` (card 6ae05968): the LIVE system, read-only (`carrierReadOnly`, `ReadOnlyCarrierClient`). For the host
 * it is `live`; anything else unknown stays the stub.
 */
export const LIVE_READ_SETTING = "live-read";

export const carrierMode = (value: string | undefined): CarrierMode =>
  value === "test" || value === "live"
    ? value
    : value === LIVE_READ_SETTING
      ? "live"
      : "stub";

/** The setting asks for the live system read-only: no shipment is created or cancelled. */
export const carrierReadOnly = (value: string | undefined): boolean =>
  value === LIVE_READ_SETTING;

/**
 * NO PARCEL WITHOUT A SIZE, where the carrier has one (Foxpost, MPL): neither has a default, the live Foxpost refused the first parcel that
 * went without it (2027-01-01, card 2d34bba5). The stand-in calls this too: it refuses what the real one refuses.
 */
export function requireSize(
  carrier: CarrierCode,
  input: CreateParcelInput,
): void {
  if (carrier !== "gls" && !input.size)
    throw new CarrierError("INVALID_SIZE", carrier, "createParcel: no size");
}
