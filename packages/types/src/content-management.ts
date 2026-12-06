/**
 * A TARTALOM-SOR MEGOSZTOTT TÍPUSAI.
 *
 * A `ContentState` és a „kire vár" fogalma az API oldalán tiszta függvényekben
 * él (`apps/api/src/content/content-state.ts`), ahol mérve is van. Ez a fájl
 * csak a DRÓTON átmenő alakot írja le, hogy a web ne találgassa.
 */
export type ContentState =
  | "IDEA"
  | "DRAFTING"
  | "AWAITING_REVIEW"
  | "AWAITING_REVISION"
  | "AWAITING_APPROVAL"
  | "READY_TO_SEND"
  | "SCHEDULED"
  | "SENT"
  | "DISCARDED";

export type ContentChannel =
  | "FACEBOOK_POST"
  | "FACEBOOK_AD"
  | "ARTICLE"
  /** A teaching material's source (T5.2): its body is a `TeachingSource`. */
  | "TEACHING_SOURCE"
  | "OTHER"
  /** The newsletter (T5.5 S4): two rows of the calendar template are newsletters. */
  | "NEWSLETTER"
  /** A video script (card 77f91576, R4): its body is an article body; it is never published or sent. */
  | "VIDEO_SCRIPT";

/**
 * A TARTALOM EREDETE (Tartalom menüpont, B alak, S0). `OWN`: mi gyártjuk. `MIRROR`: a Drive-on vagy a Facebookon már meglévő anyag
 * tükre: csak olvasható, a szerver nem ad rá lépést és nem fogad módosítást.
 */
export type ContentOrigin = "OWN" | "MIRROR";

/** Melyik szerep szemével kérdezzük, hogy „mi vár rám". */
export type ContentViewerRole = "author" | "reviewer" | "approver" | "sender";

/**
 * EGY LÉPÉS, AHOGY A DRÓTON ÁTJÖN.
 *
 * A SZABÁLYOK A SZERVEREN ÉLNEK (`apps/api/src/content/content-state.ts`), és
 * ez a típus csak azt írja le, ami átjön belőlük. A felület NEM tartja a saját
 * listáját arról, mi a megengedett lépés: ha itt tartaná, egy nap a szerver
 * változna és a felület nem, és a különbség egy olyan gombban jelenne meg, ami
 * elutasításba fut.
 *
 * A `blockedByExternalWork` azért van itt, hogy a felület ELŐRE tudja
 * megmondani, ha egy lépés ma nem hajtható végre (ütemezett poszt visszavonása
 * a Facebookon). Egy gomb, ami hibába fut, azt tanítja meg, hogy a gombok néha
 * nem működnek.
 */
export interface ContentMoveOption {
  to: ContentState;
  requiresApproval: boolean;
  blockedByExternalWork: string | null;
  /**
   * A FOLYAMATBAN ELŐRE VIVŐ LÉPÉS, állapotonként legfeljebb egy. A felület ezt
   * emeli ki, a többit halkítja -- de a rangsort a szerver adja, különben
   * minden képernyő maga találná ki, melyik a kézenfekvő lépés.
   */
  primary: boolean;
  /**
   * HA NEM `null`, EZ A LÉPÉS SZÖVEGET KÍVÁN, és a felület azt kéri be előbb.
   * A `field` az a név, amin a szöveg a kérés törzsében visszamegy -- így a
   * képernyőnek nem kell tudnia, melyik állapot melyik mezőt kívánja.
   */
  note: { field: "discardReason" | "revisionNote"; label: string } | null;
}

/**
 * EGY SOR A LISTÁBAN.
 *
 * A `body` SZÁNDÉKOSAN HIÁNYZIK: egy lista sosem mutatja a teljes szöveget, és
 * ami nem látszik, azt nem is kell átküldeni.
 *
 * A KÉP KÉT MEZŐ, NEM EGY. Az `imageRequired` azt mondja meg, kell-e, az
 * `imageAttachedAt` azt, hogy megvan-e. Egy összevont „hiányzik a kép" jelző
 * elveszítené azt az esetet, ahol nem is kell -- és a listát tele lenne
 * hamis figyelmeztetéssel.
 */
export interface ContentListItem {
  id: string;
  title: string;
  channel: ContentChannel;
  state: ContentState;
  /**
   * Saját vagy tükrözött tétel. Opcionális: a régebbi szerver nem küldi, és a hiánya `OWN`-t jelent. Tükrözött tételen a felület
   * nem mutat lépést, hozzászólás-mezőt és szerkesztést (a szerver úgyis elutasítaná), csak a forrás linkjét.
   */
  origin?: ContentOrigin;
  imageRequired: boolean;
  imageAttachedAt: string | null;
  authorId: string | null;
  reviewerId: string | null;
  plannedFor: string | null;
  scheduledFor: string | null;
  scheduleAnchoredAt: string | null;
  sentAt: string | null;
  externalUrl: string | null;
  updatedAt: string;
  /**
   * ELLENŐRIZETLEN KUTATÁSI VÁZLATBÓL INDULT CIKK (kártya 77f91576, R3): a jelölés nem vehető le, és amíg minden mondata
   * nem hivatkozik ellenőrzött állításra, nem hagyható jóvá. Opcionális: a régebbi szerver nem küldi.
   */
  unverifiedResearch?: boolean;
  /**
   * MIT LEHET EBBŐL A SORBÓL LÉPNI. A szerver számolja, a felület megjeleníti.
   *
   * A MEZŐ KÖTELEZŐ, MERT A SZERVER MINDIG KÜLDI -- de ez a fordító ígérete,
   * nem a dróté. A típus arról szól, mit ír a mi kódunk; hogy a JSON, ami
   * megérkezik, tartalmazza-e, azt egy régebbi szerver vagy egy köztes réteg
   * eldöntheti másképp. A felület ezért futásidőben is számol a hiányával, és
   * ilyenkor egyszerűen nem mutat lépést -- nem hasal el.
   */
  moves: readonly ContentMoveOption[];
}

export type ContentListResponse = ContentListItem[];

/**
 * EGY HOZZÁSZÓLÁS, AHOGY A DRÓTON ÁTJÖN.
 *
 * A `body` itt NEM hiányzik, ellentétben a listával: ez a beszélgetés maga, és
 * ami nem látszik belőle, azt senki nem tudja megválaszolni.
 */
export interface ContentComment {
  id: string;
  authorId: string | null;
  body: string;
  createdAt: string;
}

/**
 * EGY ÁLLAPOTVÁLTÁS A NAPLÓBÓL (T5.1): ki, mikor, honnan, hová, és az indok, ha volt.
 *
 * A `fromState` null a létrehozásnál. Az `actorName` a felhasználó hivatalos neve, ha még megvan; az azonosító akkor is
 * megmarad, hogy a sor ne üres legyen egy törölt felhasználónál.
 */
export interface ContentStateEvent {
  id: string;
  fromState: ContentState | null;
  toState: ContentState;
  actorUserId: string | null;
  actorName: string | null;
  note: string | null;
  createdAt: string;
}

/**
 * EGY TÉTEL RÉSZLETESEN.
 *
 * MIÉRT KELL, HA A LISTA MÁR MINDENT MUTAT: mert nem mutat mindent, és
 * szándékosan nem. A lista sosem hordozza a szöveget (`body`), és a
 * hozzászólásokat sem -- csak azt, amiből egy sor eldönthető. A DÖNTÉS viszont
 * nem sorból születik: aki jóváhagy, elolvassa, amit jóváhagy, és aki javít,
 * elolvassa, mit kértek tőle.
 *
 * MÉRVE 2026-09-01: a felület egyik hívása sem kérte le ezt a végpontot, tehát a
 * szöveg és a beszélgetés SEHOL nem látszott. A visszaküldés felvetése aznap
 * délután került a tétel alá hozzászólásként, épp azért, hogy „ott álljon, ahol
 * a válasz is lesz" -- és a szerző nem látta sehol.
 */
/**
 * EGY VISSZATARTOTT FACEBOOK-POST JAVASLATA (B alak, S2b): a tükör nem hozott létre ikret egy saját tételről, és megkérdezi az embert, hogy ez a poszt a
 * tételé-e. Csak a döntéshez kell adat: a poszt szövegének első sora, a linkje, az állapota és az ideje.
 */
export interface ContentPairingSuggestion {
  id: string;
  externalUrl: string | null;
  title: string;
  state: "SENT" | "SCHEDULED";
  at: string;
}

export interface ContentDetail extends ContentListItem {
  body: string | null;
  /** A függő párosítási javaslatok (S2b); a régebbi szerver nem küldi. */
  pairingSuggestions?: ContentPairingSuggestion[];
  comments: ContentComment[];
  /** Az állapotváltások naplója, régitől az újig (T5.1). A bevezetés előtti tételeknél hiányos lehet. */
  history: ContentStateEvent[];
  blockers: {
    waitsOn: { on: string };
    waitsForImage: boolean;
  };
  /**
   * The manufacturer claims the item stands on (T5.3), with what each allows: the approver sees an
   * unchecked or disputed claim before approving. Approval is refused while one is not PUBLISHABLE.
   */
  claims: ContentClaimSummary[];
}

/** A manufacturer claim as the content detail shows it (T5.3; the API's `output` rule). */
export interface ContentClaimSummary {
  id: string;
  productName: string;
  claimType: string;
  claimText: string;
  status: string;
  output: {
    mode: "PUBLISHABLE" | "DRAFT_ONLY" | "BLOCKED";
    attribution: string | null;
    reasons: string[];
  };
}

/**
 * A „MI VÁR RÁM" NÉZET VÁLASZA.
 *
 * NEM CSAK LISTA, ÉS EZ SZÁNDÉKOS: a `notCovered` megnevezi, mit NEM fed le ez a
 * nézet. Ma a `sender` szerep nem vezethető le semmiből (nincs mező, nincs jog),
 * és egy „mi vár rám" lista, ami erről hallgat, azt a hamis megnyugvást adná,
 * hogy minden ott van. Aki nem tudja, hogy hiányzik valami, a hiányzót nem
 * létezőnek hiszi.
 */
export interface ContentWaitingOnMeResponse {
  items: ContentListItem[];
  notCovered: { role: ContentViewerRole; reason: string }[];
}
