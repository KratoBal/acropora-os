/**
 * SZOLGALTATAS-KEPESSEGEK -- MEGNEVEZETT KESZLET, EGY HELYEN.
 *
 * UGYANAZ A HAZI MINTA, MINT A `notification-roles.ts`, DE SZANDEKOSAN KULON
 * KESZLET, MERT MAS TENGELY: az ertesites arrol szol, KI ERTESUL; ez arrol,
 * KI VEGEZHETI EL. Balazs a ket jelolot KIFEJEZETTEN fuggetlennek kerte
 * (2026-09-22 20:28:56 UTC, "Nem. Ket kulon jelolo legyen") -- lasd a
 * `UserServiceCapability` sema-jegyzetet.
 *
 * A FELIRAT ITT ALL, NEM A FELULETEN, ugyanabbol az okbol, mint a masik
 * keszletnel: ket masolatbol az egyik elobb-utobb mast mond, es a kulonbseg
 * nema.
 */
export interface ServiceCapabilityInfo {
  /** Az adatbazis enum erteke. */
  readonly value:
    | "MATERIAL_REQUEST_MARK_RECEIVED"
    | "AQUARIUM_ASSET_ASSIGN"
    | "MAINTENANCE_ORDER_UPLOAD_SIGNED"
    | "COMPLETION_CERTIFICATE_UPLOAD_SIGNED"
    | "TICKET_MAIL_AI_WATCH";
  /** A jelolonegyzet felirata. */
  readonly label: string;
  /** Mit jelent, ha be van jelolve -- a felirat ala. */
  readonly description: string;
  /**
   * MELYIK FIÓK-FAJTÁN JELENIK MEG A FELHASZNÁLÓ-SZERKESZTŐN.
   *
   * A KÉSZLET EDDIG EGYETLEN, "csak saját kollégánál" ágra épült (lásd
   * `user-editor-page.tsx` fejlécét): a `MATERIAL_REQUEST_MARK_RECEIVED`
   * a MI oldalunk munkája, egy partner-fióknál bejelölve MINDEN vevő
   * anyagigényét mutatná. Az `AQUARIUM_ASSET_ASSIGN` (emlék 1843, 1847)
   * VISZONT KIFEJEZETTEN partner-fiókra való -- egy internal kollégának
   * bejelölve semmit nem jelentene (ő úgyis `SERVICE_MANAGE`-en át
   * mindent elér). Ez a mező ezért NEM dísz: a szerkesztő ez alapján
   * dönti el, melyik fiók-fajtánál mutassa az adott sort, ahelyett hogy
   * a TELJES "Képességek" szakaszt egyetlen `customerId === ""` ág
   * mögé rejtené (az korábban helyes volt, amíg csak egyetlen, belsős
   * kapacitás létezett).
   *
   * `both`: mindkét fiók-fajtán értelmes (kártya 1eefb610: az "E-mail AI
   * figyelése" a partner-fiók saját levelére is szól).
   */
  readonly audience: "internal" | "partner" | "both";
}

export const SERVICE_CAPABILITIES: readonly ServiceCapabilityInfo[] = [
  {
    value: "MATERIAL_REQUEST_MARK_RECEIVED",
    /*
      V2 (docs/material-requests/v2-discovery.md §8.7): the same capability
      now means "may handle purchases" -- claim, order, receive. The value is
      unchanged, so nothing is migrated; only the words follow the meaning.
    */
    label: "Anyagbeszerzés intézése",
    description:
      "Elvállalhatja az anyagigények beszerzését („Én intézem a beszerzést”), és a vállalt igényt megrendeltként, részben vagy teljesen beérkezettként jelölheti. Ez csak a beszerzés joga, attól függetlenül állítható, hogy kap-e értesítést az új igényekről.",
    audience: "internal",
  },
  /**
   * PARTNER-FIÓKOKON JELÖLENDŐ (emlék 1843, 1847) -- de a mezőt maga a
   * jelölőnégyzet nem korlátozza szerepre, ugyanúgy, ahogy a másik
   * kapacitás sem: aki bejelöli valakinél a felhasználó-szerkesztőn, azé
   * a döntés, nem ezé a listáé.
   */
  {
    value: "AQUARIUM_ASSET_ASSIGN",
    label: "Eszköz hozzárendelése akváriumhoz (partner portál)",
    description:
      "A partner portálon hozzárendelheti vagy leveheti a saját helyszínének eszközeit egy akváriumról. Az akvárium többi mezője (név, víztípus, víztérfogat) enélkül is, ezzel is csak olvasható marad a portálon.",
    audience: "partner",
  },
  /**
   * PARTNER-FIÓKOKON JELÖLENDŐ, ugyanúgy mint az `AQUARIUM_ASSET_ASSIGN`
   * (acrobot jóváhagyása, msg_id 23868, 2026-09-25 22:17 UTC).
   */
  {
    value: "MAINTENANCE_ORDER_UPLOAD_SIGNED",
    label: "Aláírt megrendelőlap feltöltése (partner portál)",
    description:
      "A partner portálon feltöltheti egy megrendelőlap aláírt, visszaküldött példányát. A megrendelőlap adatait és a letöltést enélkül is látja mindenki, akinek a helyszíne a hatókörébe esik.",
    audience: "partner",
  },
  /**
   * KÜLÖN JELÖLŐ, NEM A MEGRENDELŐLAPÉ -- ugyanaz az indok, amit Balázs a
   * `MATERIAL_REQUEST_MARK_RECEIVED`-nél is kimondott: két különböző
   * felelősség, két külön jelölő, mert más ember kaphatja meg az egyiket,
   * mint a másikat.
   */
  {
    value: "COMPLETION_CERTIFICATE_UPLOAD_SIGNED",
    label: "Aláírt teljesítési igazolás feltöltése (partner portál)",
    description:
      "A partner portálon feltöltheti egy teljesítési igazolás aláírt, visszaküldött példányát. Az igazolás adatait és a letöltést enélkül is látja mindenki, akinek a helyszíne a hatókörébe esik.",
    audience: "partner",
  },
  /**
   * AZ "E-MAIL AI FIGYELÉSE" KAPCSOLÓ (kártya ec7b947b, Balázs 2026-09-18 12:50
   * UTC). NEM beállítás, hanem ENGEDÉLY: a gép a felhasználó nevében érkező
   * levélből vázlatot ír. Csak a felhasználó-szerkesztő (`users.manage`: OWNER,
   * ADMIN) jelölheti, a felhasználó a sajátját nem. Alapérték: KI.
   * 2026-12-01-től partner-fiókon is (kártya 1eefb610, Balázs 08:07 UTC): a
   * partner levele is vázlat lehet, ugyanazzal a feladó-hitelesítéssel.
   */
  {
    value: "TICKET_MAIL_AI_WATCH",
    label: "E-mail AI figyelése",
    description:
      "A ticket@ postafiókba tőle érkező levélből az AI hibajegy-vázlatot készít, és erről push megy a felelősöknek. Ha nincs bejelölve, a levele csak a vázlatok listáján jelenik meg, vázlat nélkül.",
    audience: "both",
  },
] as const;

export type ServiceCapabilityValue = ServiceCapabilityInfo["value"];

export const SERVICE_CAPABILITY_VALUES: readonly ServiceCapabilityValue[] =
  SERVICE_CAPABILITIES.map((kepesseg) => kepesseg.value);
