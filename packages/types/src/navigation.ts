import {
  hasPermission,
  PERMISSIONS,
  type Permission,
  type PermissionSubject,
  type UserRole,
} from "./auth.js";

/**
 * A MENÜ EGY FORRÁSBÓL. Mit lát egy szerep, és hol.
 *
 * A MÉRÉS, AMIÉRT LÉTREJÖTT (2026-09-02): a menü két helyen állt, két külön
 * névkészlettel. A weben 26 oldal egy kódba írt tömbben, tételenként egy
 * jogosultsági kulccsal; a telefonon 7 csempe, három különböző módon kapuzva
 * (tükrözött képesség-táblák `assetsView` néven ott, `service.view` néven a
 * szerveren; egy szerep-lista; és a "látszik-e" külön a "megnyitható-e"-től).
 * Ebből jött a korlát, amit ez feloldani készül: a telefon menüjének
 * megváltoztatása kódváltozás, tehát új bolti kiadás, míg a weben egy sor.
 *
 * ÉS EGY MÁSODIK, UGYANAZNAP MÉRT ELCSÚSZÁS, AMI NEM A TELEFONRÓL SZÓL: a
 * webes keret és a felhasználó-szerkesztő "mely oldalakat éri el ez a szerep"
 * előnézete KÉT KÜLÖN listát fűzött össze, és el is csúsztak. Az előnézet
 * kihagyta a Tartalom oldalt, és duplán sorolta a két szerviz-menüpontot.
 * Egy forrás mellett ez nem "javítva lett", hanem nem tud előállni.
 *
 * AMIT EZ A FÁJL NEM ÍR LE: a megjelenést (felirat, ikon, sorrend, a telefon
 * csempe-kódja és leírása). Az felületenként más, és jól van így. Ami itt áll,
 * az az AZONOSSÁG és a LÁTHATÓSÁGI SZABÁLY -- a két dolog, ami eddig két
 * helyen élt, és ezért csúszott.
 */

export type NavigationSurface = "web" | "mobile";

/**
 * KÉT SZABÁLY-FAJTA VAN, ÉS A MÁSODIK LEJÁRATTAL ÉRKEZIK.
 *
 * A `permission` az általános eset: ma mind a 26 webes oldal és a 7 csempéből
 * 6 pontosan egy jogon áll (mérve).
 *
 * JOG-HALMAZ (bármelyik/mindegyik) SZÁNDÉKOSAN NEM VOLT, amíg egyetlen tétel sem kérte. Az első kérő az ICP menü
 * (2026-12-11, acrobot): a jelentés akvárium- és vevőnevet mutat, ezért `icp.view` ÉS `aquariums.view` kell hozzá, és a
 * kettő jövőbeli szétválásától nem a szándék véd, hanem a szabály. A `permissions` alak ezért MINDEGYIKET kéri (nincs
 * "bármelyik" alak: azt még senki nem kérte), és a végpontok `RequirePermissions` listája ugyanez.
 */
export type NavigationVisibility =
  | { readonly kind: "permission"; readonly permission: Permission }
  /** MINDEGYIK jog kell (nem bármelyik); a végpont `RequirePermissions(...)` listájának a mása. */
  | {
      readonly kind: "permissions";
      readonly permissions: readonly Permission[];
    }
  | {
      readonly kind: "roles";
      readonly roles: readonly UserRole[];
      /**
       * MI SZÜNTETI MEG EZT AZ ÁGAT. Feltétel, nem határidő, és KÖTELEZŐ mező.
       *
       * Egy második szabály-fajta, amit senki nem köt feltételhez, örökre
       * ottmarad, és a következő olvasó tervezett képességnek fogja olvasni.
       * Azért mező és nem komment, mert egy komment elavul anélkül, hogy bárki
       * észrevenné -- ezt viszont ki kell tölteni ahhoz, hogy a fordító
       * átengedje. (Ugyanaz az elv, mint a `scripts/unas.sh` kötelező
       * `--approval` mezőjénél: a hívónak meg kell neveznie, mire hivatkozik.)
       */
      readonly retiredBy: string;
    };

/**
 * A SERVER SWITCH AN ENTRY ALSO WAITS ON, beyond the role rule.
 *
 * `homepage-content` is `MEDUSA_PROJECT_HOMEPAGE_CONTENT=true`: the web shop home page editor exists
 * only where the OS may write the test shop (the commerce exception is for the TEST shop only;
 * acrobot 34365). `reefclub-linking` is `REEFCLUB_WEB_URL` set AND `REEFCLUB_LINKING_ENABLED=true`:
 * issuing a ReefClub code (and e-mailing it to a customer) exists only where the ReefClub runs, so
 * no customer gets a letter about a service that is not there, or a localhost link.
 *
 * `webshop-coupons` is `MEDUSA_WEBSHOP_COUPONS=true`: the coupon list and entry write the TEST shop's promotions
 * (card 393ae5cb), so they exist only where the OS may write it. `webshop-shipping-settings` is
 * `MEDUSA_WEBSHOP_SHIPPING_SETTINGS=true`: the shipping fees and the payment methods per shipping method write the TEST
 * shop's settings (card e0e2378b), so they exist only where the OS may write it. `webshop-price-rules` is
 * `MEDUSA_WEBSHOP_PRICE_RULES=true`: the loyalty redemption and the Omnibus threshold write the TEST shop's settings
 * (acrobot 60467; commerce #880, #881), so they exist only where the OS may write it. `webshop-customer-texts` is
 * `MEDUSA_WEBSHOP_CUSTOMER_TEXTS=true`: the customer texts write the TEST shop's overrides (card 7bfca4eb; commerce #888,
 * #889), so the page exists only where the OS may write it.
 * `webshop-gift-cards` is `MEDUSA_WEBSHOP_GIFT_CARDS=true`: issuing a gift card writes money into the TEST shop (card
 * 495c0007), so the page exists only where the OS may write it.
 * `webshop-account-deletion` is `MEDUSA_ADMIN_URL` set: deleting a webshop account at the customer's request (card 73bc282f) is needed
 * wherever there is a webshop, the live one first of all, so it has no switch of its own.
 * `ai-glossary` is `AI_GLOSSARY_EDITOR=true`: the editor of the AI service's aquarium glossary (card 7a5ea203, part C) saves a new
 * version of the abbreviation list the model is told, so the page exists only where the OS may write it (the test OS first).
 *
 * `jev-product-enrichment` is `JEV_PRODUCT_ENRICHMENT` not being `off`
 * (docs/jev-product-intelligence/v1-discovery.md, answer 6). Only the server
 * reads the variable; it passes the switches that are on to
 * `visibleNavigationFor`, and the client learns them from the menu it is
 * served (`servedNavigationFeatures`), never from an environment variable.
 */
export const NAVIGATION_FEATURES = [
  "jev-product-enrichment",
  "quotes",
  "homepage-content",
  "reefclub-linking",
  "webshop-coupons",
  "webshop-shipping-settings",
  "webshop-mail-events",
  "webshop-price-rules",
  "webshop-customer-texts",
  "webshop-customer-texts-shop",
  "webshop-gift-cards",
  "webshop-account-deletion",
  "ai-glossary",
  "loyalty-card",
] as const;
export type NavigationFeature = (typeof NAVIGATION_FEATURES)[number];

const NO_FEATURES: ReadonlySet<NavigationFeature> = new Set();

export interface NavigationEntry {
  /**
   * ÁLLANDÓ KULCS, ÉS SZÁNDÉKOSAN NEM AZ ÚTVONAL. Az útvonal a megjelenés
   * része és változhat; erre az azonosítóra viszont a telefon a saját
   * képernyőit képezi le, és egy beállítás-felület is ezt fogja tárolni.
   */
  readonly id: string;
  readonly surfaces: readonly NavigationSurface[];
  readonly visibility: NavigationVisibility;
  /**
   * The entry is shown only while this switch is on, AND the role rule
   * holds. Unknown or unsent switches count as off: the entry stays hidden.
   */
  readonly feature?: NavigationFeature;
}

const permission = (value: Permission): NavigationVisibility => ({
  kind: "permission",
  permission: value,
});

const allPermissions = (
  ...values: readonly Permission[]
): NavigationVisibility => ({ kind: "permissions", permissions: values });

/**
 * A NAV-CSEMPE AZ EGYETLEN SZEREP-LISTÁS TÉTEL, ÉS KÜLÖN ÁLL A WEBES NAV
 * OLDALTÓL, MERT A KÉT SZABÁLY MÉRHETŐEN MÁS (2026-09-02):
 *
 *   a webes /admin/integrations/nav  ->  `settings.manage`  ->  OWNER, ADMIN
 *   a telefon NAV-csempéje           ->  szerep-lista       ->  OWNER, ADMIN,
 *                                                                MANAGER,
 *                                                                WAREHOUSE,
 *                                                                VIEWER
 *
 * Egy tétellé vonni őket VISELKEDÉST VÁLTOZTATNA az egyik felületen, és azt
 * senki nem döntötte el. Ezért két tétel, kiírt indokkal.
 *
 * ÉS AMIÉRT NEM `purchasing.view` LETT, HOLOTT MA UGYANAZT ADNÁ: a mai
 * szerep-lista PONTOSAN azoké, akiknek `purchasing.view` joguk van -- a két
 * szabály ma egybeesik, de nem ugyanaz. Ha valaki később ad `purchasing.view`
 * jogot a SALES szerepnek, a jog-alapú alak megmutatná neki a csempét, a mai
 * szabály nem. Egy ilyen eltérés csendben jönne elő, és senki nem kötné egy
 * refaktorhoz.
 */
const NAV_TILE: NavigationEntry = {
  id: "nav-integration-mobile",
  surfaces: ["mobile"],
  visibility: {
    kind: "roles",
    roles: ["OWNER", "ADMIN", "MANAGER", "WAREHOUSE", "VIEWER"],
    retiredBy:
      "Az a kimondott döntés, hogy a NAV-csempe joga `purchasing.view` legyen. " +
      "Ma nincs értelme megkérdezni: a csempe nem nyitható meg (enabled=false), " +
      "és egy nem nyitható csempe láthatóságáról dönteni ugyanaz a hiba lenne, " +
      "mint egy üres oldalhoz jogosultsági szabályt tervezni. Amikor a funkció " +
      "épül, a szabály BELE kerül, és ez az ág tárgytalanná válik.",
  },
};

export const NAVIGATION_ENTRIES: readonly NavigationEntry[] = [
  {
    id: "dashboard",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.DASHBOARD_VIEW),
  },
  {
    id: "my-tasks",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.TASKS_VIEW),
  },
  {
    /** Az Üzenetek modul (kártya 51d7aba0). A telefon a mobil PR-ral (1c) kapja meg. */
    id: "messages",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MESSAGES_USE),
  },
  {
    /**
     * A HIBAJEGY A LANC ELSO ELEME (hibajegy, munkalap, teljesitesi igazolas,
     * szamla), ezert all a munkalap ELOTT.
     *
     * CSAK `web`, HOLOTT A SZOMSZEDJAI `mobile`-ON IS ALLNAK, es ez MERESEN
     * all, nem ovatossagbol.
     *
     * A ket felulet NEM szimmetrikus: ELREJTENI egy csempet uj kiadas nelkul is
     * lehet, MEGMUTATNI viszont csak azt, amit a TELEPITETT alkalmazas mar
     * ismer (murena felmerese, 2026-09-02).
     *
     * ES A #355 UTAN PONTOSABBAN TUDJUK, MI TORTENNE, ezert all itt ez a
     * mondat a "nem nyilo csempe" helyett: a telefon KEZZEL IRT tablabol
     * kepezi a csempe-kodjait a menutetelekre (`TILE_ENTRY`,
     * `apps/mobile/src/lib/auth/tile-visibility.ts`), es abban ma NINCS
     * `service-jobs`. Merve az aktualis fo agon: nulla talalat a mobil faban.
     *
     * Vagyis a `mobile` felvetele NEM torott csempet adna, hanem SEMMIT - egy
     * deklaracio, ami telefon-csempet iger es nem csinal semmit, es errol senki
     * nem tudna. Ez a rosszabb fajta: a torott csempe HANGOS, a nem letezo NEMA.
     *
     * MI NYITJA MEG: a hibajegy-kepernyo elkeszulte a mobil alkalmazasban.
     * Akkor ez a sor bovul, es a dontes kulon megy Balazs ele, hogy ne
     * ketszer dontse el ugyanazt.
     */
    id: "service-jobs",
    /**
     * A MOBIL 2026-09-16-TOL, es ezt a sor folotti megjegyzes maga jelolte ki:
     * "a hibajegy-kepernyo elkeszulte a mobil alkalmazasban. Akkor ez a sor
     * bovul." A kepernyo elkeszult, tehat a sor bovul.
     *
     * A CSEMPE UGYANEBBEN A KORBEN KERULT BE (`TILE_ENTRY.HJ`). Kulon-kulon
     * egyik sem csinal semmit: e nelkul a sor nelkul a csempe rejtve maradna,
     * a csempe nelkul pedig ez a sor egy nem letezo belepesi pontot engedne.
     * A fel megoldas NEMA -- ezert megy a ketto egyutt.
     */
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    /**
     * 2026-10-06-TÓL A TELEFONON IS (kártya 49210cdd): az „Új Cápasuli
     * piszkozatok” értesítés a telefonos listára visz, és a csempe
     * (`TILE_ENTRY.PI`) ugyanebben a körben került be.
     */
    id: "service-drafts",
    surfaces: ["web", "mobile"],
    visibility: {
      kind: "roles",
      roles: ["OWNER", "ADMIN"],
      retiredBy:
        "A piszkozatokhoz külön felülvizsgálói jogosultság bevezetése.",
    },
  },
  {
    /** A karbantartás a szervizmunka külön listája, nem új technikusi jog. */
    id: "maintenance",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    id: "worksheets",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    id: "service-assets",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    /**
     * AZ ÜZEMELTETÉSI NAPLÓ HAVI KIMUTATÁSA (task os-uzemeltetesi-naplo, S4b): a bejegyzések olvasása és a PDF a nézet jogán
     * (`operations-log.view`: a szerelő és a vezetők). A rögzítés a telefon dolga (`operations-log.record`), a sablonok a
     * Beállításokban állnak (`operations-log.templates.manage`).
     */
    id: "operations-log",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.OPERATIONS_LOG_VIEW),
  },
  {
    /**
     * MEGRENDELÉSEK (KARBANTARTÁSI MEGRENDELŐLAPOK), A PARTNER PORTÁLON --
     * acrobot jóváhagyása, msg_id 23868, 2026-09-25 22:17 UTC, Balázs
     * sorrendjének (emlék 1840) 5. része.
     *
     * `SERVICE_VIEW`, UGYANAZ A JOG, mint a hibajegynél/munkalapnál -- a
     * `PARTNER_SERVICE` szerep már ma is hordozza, tehát külön jog felvétele
     * itt nem indokolt. A LÁTHATÓSÁG finomítását (melyik helyszín melyik
     * megrendelőlapját) a szerver a hívó saját, kiosztott helyszínei szerint
     * szűri, nem ez a bejegyzés -- lásd `maintenance-order-visibility.ts`.
     *
     * A BELSŐ, `PARTNERS_MANAGE`-es kiállítás/visszavonás NEM ide tartozik:
     * ez a menüpont KIZÁRÓLAG a portál olvasó és feltöltő útvonalára nyit.
     */
    id: "maintenance-orders",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    /**
     * AZ ÜZEMELTETÉSI NAPLÓ A PARTNER PORTÁLON (task os-uzemeltetesi-naplo, S5): a partner-fiók a SAJÁT helyszíneinek havi
     * kimutatását olvassa. Külön jog (`operations-log.partner.view`), nem a belső nézeté: a belső nézet kollégák nevét és belső
     * megjegyzést is mutat. A látható helyszíneket a szerver a hívó kiosztott helyszínei szerint szűri, nem ez a bejegyzés.
     */
    id: "operations-log-partner",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.OPERATIONS_LOG_PARTNER_VIEW),
  },
  {
    /**
     * TELJESÍTÉSI IGAZOLÁSOK, A PARTNER PORTÁLON -- ugyanaz a jóváhagyás és
     * ugyanaz az indok, mint a "maintenance-orders" bejegyzésnél.
     */
    id: "completion-certificates",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SERVICE_VIEW),
  },
  {
    /**
     * A BESZERZO SAJAT LISTAJA -- "RAM VARO ANYAGIGENYEK".
     *
     * A `SERVICE_MANAGE` csak azt engedi meg, hogy egyaltalan lassa a MENUPONTOT
     * -- hogy a lista TARTALMAT is latja-e, azt a szerver donti el a
     * `MATERIAL_REQUEST_MARK_RECEIVED` kepesseg alapjan (per-felhasznalo
     * jelolo, nem szerep). Ez a rendszer ma csak `permission`/`roles` alapu
     * lathatosagot ismer, egy per-felhasznalo kepesseget nem -- ezert a menu
     * DURVAN szur (barki, aki munkalapra irhat, latja a menupontot), a lap
     * viszont finoman (csak a kepesseggel rendelkezo lat adatot, masok
     * ertelmezheto uzenetet kapnak). Lasd `MaterialRequestsService.listPending`.
     */
    id: "material-requests-pending",
    /**
     * `mobile` HOZZAADVA 2026-09-23-AN, A MOBIL SZELETTEL EGYUTT. A menu-
     * szintu durva kapu (SERVICE_MANAGE) es a lap-szintu finom kapu
     * (MATERIAL_REQUEST_MARK_RECEIVED, per-felhasznalo) ugyanugy ket
     * retegben all a telefonon, mint a weben -- lasd a lenti fejlecet.
     */
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SERVICE_MANAGE),
  },
  {
    id: "content",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.CONTENT_VIEW),
  },
  {
    /** Az oktatóanyag-források listája (Picasso 3.17, acrobot 62278: kapjon menüpontot a Tartalom alatt): az olvasás ugyanaz a jog, mint a Tartalomé (`content.view`). */
    id: "teaching-sources",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.CONTENT_VIEW),
  },
  {
    /** A karácsonyi nyereményjáték kezelése (kártya 31445d0f): saját jog, csak emberi szerepnek (acrobot, 2026-11-05). */
    id: "game",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.GAME_VIEW),
  },
  {
    id: "pos",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.ORDERS_VIEW),
  },
  {
    id: "webshop-orders",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.ORDERS_VIEW),
  },
  {
    /** Az új (Medusa) webshop rendelései; a UNAS lista a `webshop-orders`. */
    id: "webshop-medusa-orders",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.ORDERS_VIEW),
  },
  {
    id: "webshop-customers",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.CUSTOMERS_VIEW),
  },
  {
    id: "webshop-products",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    id: "products",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    /**
     * KATALÓGUS ADATMINŐSÉG (JEV 5. fázis): a Termékek alatt, csak ha a
     * `JEV_PRODUCT_ENRICHMENT` nem `off`, és `products.view` kell hozzá
     * (v1-discovery.md, 6. válasz).
     */
    id: "product-data-quality",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
    feature: "jev-product-enrichment",
  },
  {
    id: "partners",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.PARTNERS_VIEW),
  },
  {
    /** Az áras szerződés az irodai partnerszerkesztés része. */
    id: "contracts",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PARTNERS_MANAGE),
  },
  {
    id: "purchasing",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.PURCHASING_VIEW),
  },
  {
    /** Várható beérkezések: a levélből és a NAV-ból jött, még be nem vételezett számlák. */
    id: "expected-arrivals",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PURCHASING_VIEW),
  },
  {
    id: "nav-invoices",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PURCHASING_VIEW),
  },
  {
    /** Beszállítói árlisták: a feltöltött CSV-k, a termékpárosítás alapja (task beszallitoi-arlistak). */
    id: "price-lists",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PURCHASING_VIEW),
  },
  {
    /** Vevői megkeresések: amit a vevő kért és nincs raktáron (task beszerzes-s2); a telefonon az S3 óta (beszerzes-s3). */
    id: "sourcing-requests",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.SOURCING_VIEW),
  },
  {
    /**
     * SZÁMLÁZÁS (Balázs briefje, 2026-09-30): a bizonylatok listája, a négy
     * típussal. A menüpont annak látszik, aki a listát láthatja (`billing.view`);
     * az Új számla gomb a listán a `billing.create`-hez kötött.
     */
    id: "billing",
    // a telefonon is (2026-11-03, kártya 050e138b): csak olvasó lista és adatlap, ugyanazzal a láthatósággal
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.BILLING_VIEW),
  },
  {
    /**
     * ÁRAJÁNLATOK (#1582 P1, acrobot 3. döntése): a Pénzügy alatt, a Figma 35
     * szerint. A `quotes` kapcsoló mögött áll (`QUOTES_ENABLED`, alapból ki);
     * a kapcsoló CSAK a menüt rejti, a végpontokat a quotes.* jog védi.
     */
    id: "quotes",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.QUOTES_VIEW),
    feature: "quotes",
  },
  {
    /**
     * MEGRENDELÉSEK (Luca kérése, Balázs prioritása, 2026-11-04): az Értékesítés alatt, az Árajánlatok
     * mellett. Ugyanaz a jog és ugyanaz a kapcsoló, mint az ajánlatoké: a megrendelés az elfogadott
     * ajánlatból indul, és ugyanazokat a tételeket mutatja.
     */
    id: "partner-orders",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.QUOTES_VIEW),
    feature: "quotes",
  },
  {
    /**
     * BÉRLÉS (task eszkozberles, S2; Balázs, 2026-11-06): the rental desk under Értékesítés. The same right as its endpoints'
     * reads (`rentals.view`); recording asks for `rentals.manage` on the server. No feature switch: Balázs asked for it now.
     */
    id: "rentals",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.RENTALS_VIEW),
  },
  {
    /**
     * ELSZÁMOLÁSOK (Balázs, 2026-09-30 15:06 UTC): egy menüpont a Pénzügy
     * alatt, fülekkel a Foxpost, a GLS és a SimplePay elszámolásra. A menüpont
     * annak látszik, akinek legalább egy fülhöz van joga; ma mindhárom
     * `finance.view`, és egy teszt őrzi, hogy ez a szabály és a fülek szabálya
     * ne váljon el. A három fül saját bejegyzése alább marad: a fülsor abból
     * dönti el, melyik fül látszik.
     */
    id: "settlements",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    /**
     * HIÁNYZÓ SZÁMLÁK (Balázs briefje, 2026-09-30): bankkivonat kontra
     * számlák, hónaponként. Az Elszámolások mellett, ugyanazzal a joggal:
     * nézni `finance.view`, módosítani és exportálni `finance.manage` (a
     * végpontok szerződése: agents/nautilus/megosztas/hianyzo-szamlak-vegpontok.md).
     */
    id: "missing-invoices",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    /**
     * LEJÁRÓ SZÁMLÁK (Balázs, 2026-11-20): az átutalással fizetendő, még ki nem fizetett bejövő számlák, a határidő szerint. A
     * Hiányzó számlák mellett, ugyanazzal a joggal (`finance.view`): a lista bankszámlaszámokat hordoz.
     */
    id: "due-invoices",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    id: "foxpost-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    id: "gls-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    id: "simplepay-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    // a Stripe-kifizetések (A9, kártya 6339b04c): a SimplePay kivezetésének helye
    id: "stripe-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    // egy banki jóváírás több saját számlára (kártya aeddb2c3); a beíráshoz a végpont billing.issue jogot kér
    id: "bank-transfer-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    // a kifizetett-jelölés napi futása (kártya e64540fd); a „Futtatás most” gomb billing.issue jogot kér
    id: "paid-marks-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_VIEW),
  },
  {
    /**
     * A KÖNYVELŐI CSOMAG AZ ELSZÁMOLÁSOK KÖZÖTT (kártya 26596047; Balázs, 2026-12-03 12:55 UTC: "a Hiányzó számláktól át kellene rakni a
     * könyvelői csomagot az elszámolások menüpontba a kimenő számlákkal együtt"). Eddig egy gomb a Hiányzó számlák havi oldalán. A
     * JOG UGYANAZ, MINT A GOMBÉ VOLT: a letöltés a végponton `finance.manage`, ezért a fül is csak annak látszik (a többi fül és az
     * Elszámolások pont változatlanul `finance.view`).
     */
    id: "accountant-package-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_MANAGE),
  },
  {
    // a kimenő számlák havi csomagja, ugyanonnan és ugyanazzal a joggal (`finance.manage` a végponton, kártya 26596047)
    id: "outgoing-invoices-settlement",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.FINANCE_MANAGE),
  },
  {
    id: "inventory",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.INVENTORY_VIEW),
  },
  {
    id: "inventory-reconciliation",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.INVENTORY_VIEW),
  },
  {
    /**
     * A kimenosor OLVASASA `inventory.view`, ugyanaz, mint a szomszedjaie. A
     * ket admin muvelet (ujra sorba allitas, azonnali futtatas) `inventory.manage`
     * jogot igenyel a vegponton -- a menupont attol meg lathato marad, mert a
     * lapon az ALLAPOT a lenyeg, es azt egy view-jogu felhasznalonak is latnia
     * kell.
     */
    id: "stock-sync-outbox",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.INVENTORY_VIEW),
  },
  {
    id: "aquariums",
    surfaces: ["web", "mobile"],
    visibility: permission(PERMISSIONS.AQUARIUMS_VIEW),
  },
  {
    /**
     * VÍZKEZELÉSI KALKULÁTOROK, A PARTNER PORTÁLON (2026-09-25, Balázs
     * jóváhagyása). UGYANAZ A JOG, mint az "aquariums" tételé -- a Figma
     * terv ezt is az "aquarium group" alá sorolja, és a `PARTNER_SERVICE`
     * szerep már ma is hordozza az `AQUARIUMS_VIEW`-t, tehát külön jog
     * felvétele itt nem indokolt. Saját azonosító mégis kell: a menüpont
     * és az útvonal ma a portálon él, de a láthatósági szabálynak a
     * jövőben (belső web, "Reef Club") a saját életét kell tudnia élni,
     * anélkül hogy az "aquariums" tétel jelentését módosítaná.
     */
    id: "calculators",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.AQUARIUMS_VIEW),
  },
  {
    id: "icp",
    surfaces: ["web"],
    // a jelentés akvárium- és vevőnevet mutat: az akváriumok olvasása nélkül nem látszik (acrobot, 2026-12-11)
    visibility: allPermissions(
      PERMISSIONS.ICP_VIEW,
      PERMISSIONS.AQUARIUMS_VIEW,
    ),
  },
  {
    /** Az elhullási napló (kártya 115c9740); a telefonra most nem kerül. */
    id: "mortality",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MORTALITY_VIEW),
  },
  {
    /** Az élő állat érkezések (kártya f4e4832b, V2.6 S2): a készletet vezetők látják; a telefonra most nem kerül. */
    id: "livestock-arrivals",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.INVENTORY_VIEW),
  },
  {
    id: "unas-connection",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "unas-sync",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    id: "ai-test",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.AI_TEST_VIEW),
  },
  {
    /**
     * A KUTATÁSI TUDÁSTÁR (Research & Knowledge Engine, S4; Figma
     * K2d2lES872xzwQHCMVXtam). Belső szerkesztői modul, csak a teszten él;
     * az olvasás joga a menü, a döntés (knowledge.manage) a gombok joga.
     */
    id: "knowledge-base",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.KNOWLEDGE_VIEW),
  },
  {
    /** A MEDIATÁR (os-mediatar-menu, 2. szelet): a fotó- és videótár keresése és megnyitása; a fájlok az Immichben maradnak. */
    id: "mediatar",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MEDIATAR_VIEW),
  },
  {
    /** A Médiatár videós projektjei (mediatar-projektek-s2): egy videó egy NAS-mappa; akinek Médiatár-joga van, látja és létrehozhat (Balázs, 2026-12-08). */
    id: "mediatar-projects",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MEDIATAR_VIEW),
  },
  {
    /** A megosztások naplója (mediatar-megosztas-naplo): ki, mikor, mit osztott meg linkkel; a megosztás jogán (OWNER, ADMIN). */
    id: "mediatar-share-log",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MEDIATAR_SHARE),
  },
  {
    /** A letöltések naplója (39bb3232): ki, melyik képet, mikor, melyik másolatban vitte el; az eredeti letöltésének jogán (OWNER, ADMIN). */
    id: "mediatar-download-log",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MEDIATAR_SHARE),
  },
  {
    /** A törlési kérések (kártya e3c2977b): egy személy kérésére képek törlése az OS-ből, előnézettel; a megosztás jogán (OWNER, ADMIN), mint a szerver útvonala. */
    id: "mediatar-erasure-requests",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.MEDIATAR_SHARE),
  },
  {
    id: "brands",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    /**
     * A WEBSHOP KATEGÓRIAFÁJA (/admin/kategoriak; kártya adf9ee85, 2. szelet): az Acropora bolti fa szerkesztője. A márkák joga, mint
     * az API végpontjaié (olvasás `products.view`, írás `products.manage`). Élesen is látszik: a fa az OS-é, a szerkesztés az OS
     * adatbázisába ír; a webshopba a vetítés viszi ki.
     */
    id: "store-categories",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    /**
     * A WEBSHOP KEZDŐLAP SZERKESZTŐJE (/admin/kezdolap). A márkák joga, mint az API végpontjaié, és
     * csak ahol a környezet a teszt-webshopba írhat (`homepage-content`): élesen nem látszik.
     */
    id: "homepage-content",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
    feature: "homepage-content",
  },
  {
    /**
     * A WEBSHOP BEÁLLÍTÁSOK GYŰJTŐOLDALA (/webshop/beallitasok; Balázs, 2026-10-26 13:05 UTC, msg
     * 1564263673932026020, acrobot döntése): UNAS kapcsolat és szinkron, Medusa kapcsolat,
     * rendelés-elavulás, webshop levélsablonok, kezdőlap. Minden kártya a saját jogát kéri; a
     * menüpont annak jár, aki legalább egyet lát. Ma ez pontosan a `products.view` köre (mérve: a
     * `settings.manage` és az `orders.view` minden viselője `products.view`-t is visel); egy teszt
     * rögzíti, és pirosodik, ha valaha elválnak.
     */
    id: "webshop-settings",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.PRODUCTS_VIEW),
  },
  {
    /**
     * A „ReefClub-kód kiadása” panel a vevő akváriumán (nem menüpont: a panelt ez a bejegyzés
     * kapcsolja). Ugyanaz a jog, mint a végpontoké (`aquariums.manage`), és csak ahol a ReefClub fut.
     */
    id: "reefclub-linking",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.AQUARIUMS_MANAGE),
    feature: "reefclub-linking",
  },
  {
    /**
     * A DIGITÁLIS TÖRZSKÁRTYA panel a vevő oldalán (nem menüpont; e295215d). Ugyanaz a jog, mint a küldő végponté
     * (`customers.manage`), és csak ahol a törzskártya be van kapcsolva (`LOYALTY_CARD=on`, élesen a kiadásig KI, acrobot 65143).
     */
    id: "loyalty-card",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.CUSTOMERS_MANAGE),
    feature: "loyalty-card",
  },
  {
    /**
     * A PÉNZTÁR VEVŐ-MEZŐJE (vevőszám vagy QR) és a bolti hűségpont (e295215d). Ugyanaz a jog, mint a POS-é (`orders.view`), és
     * ugyanaz a kapcsoló, mint a törzskártyáé: kikapcsolva a mező nem látszik, a keresés 404, és az eladás nem ír pontot.
     */
    id: "pos-loyalty",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.ORDERS_VIEW),
    feature: "loyalty-card",
  },
  {
    /**
     * A WEBSHOP KUPONJAI (/webshop/kuponok; kártya 393ae5cb). Nem menüpont: a Webshop beállítások lap kártyája. Ugyanaz a
     * jog, mint a végpontoké (`settings.manage`), és csak ahol az OS a teszt-webshopba írhat (`webshop-coupons`).
     */
    id: "webshop-coupons",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-coupons",
  },
  {
    /**
     * A WEBSHOP SZÁLLÍTÁSI DÍJAI ÉS FIZETÉSI MÓDJAI (/webshop/szallitas-fizetes; kártya e0e2378b). Nem menüpont: a Webshop
     * beállítások lap kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS a teszt-webshopba
     * írhat (`webshop-shipping-settings`).
     */
    id: "webshop-shipping-settings",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-shipping-settings",
  },
  {
    /**
     * A WEBSHOP VEVŐI LEVELEINEK KAPCSOLÓI (/webshop/ertesitesek; kártya cdb171a9, az UNAS "Értesítések" táblája). Nem menüpont: a
     * Webshop beállítások lap kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS a teszt-webshop
     * beállításaiba írhat (`webshop-mail-events`).
     */
    id: "webshop-mail-events",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-mail-events",
  },
  {
    /**
     * A WEBSHOP HŰSÉGPONT- ÉS ÁRSZABÁLYAI (/webshop/arszabalyok; acrobot 60467): a pontbeváltás és az Omnibus-küszöb. Nem
     * menüpont: a Webshop beállítások lap kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS
     * a teszt-webshopba írhat (`webshop-price-rules`).
     */
    id: "webshop-price-rules",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-price-rules",
  },
  {
    /**
     * A WEBSHOP VEVŐI SZÖVEGEI (/webshop/vevoi-szovegek; kártya 7bfca4eb): a kirakat vevőnek szóló szövegei a vevő útja szerint.
     * Nem menüpont: a Webshop beállítások lap kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS
     * a teszt-webshopba írhat (`webshop-customer-texts`).
     */
    id: "webshop-customer-texts",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-customer-texts",
  },
  {
    /**
     * A VEVŐI SZÖVEGEK LAP WEBSHOP-RÉSZE (t-20261203-torzskartya-szoveg-eles, acrobot 65429): a lap ott is megvan, ahol csak a törzskártya
     * van bekapcsolva (`webshop-customer-texts`), és ott a kirakat szövegei nincsenek rajta. Ez a kapcsoló-hordozó azt mondja meg a
     * kliensnek, hogy a webshop szövegei IS ott vannak (`MEDUSA_WEBSHOP_CUSTOMER_TEXTS=true`), hogy a Beállítások csempéje a valót írja.
     * Nem menüpont és nem oldal; ugyanaz a jog, mint a lapé.
     */
    id: "webshop-customer-texts-shop",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-customer-texts-shop",
  },
  {
    /**
     * WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (/webshop/fiok-torlese; kártya 73bc282f). Nem menüpont: a Webshop beállítások lap
     * kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és ott van, ahol az OS-nek van webshopja.
     */
    id: "webshop-account-deletion",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-account-deletion",
  },
  {
    /**
     * A WEBSHOP AJÁNDÉKKÁRTYÁI (/webshop/ajandekkartyak; kártya 495c0007). Nem menüpont: a Webshop beállítások lap kártyája.
     * Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS a teszt-webshopba írhat (`webshop-gift-cards`).
     */
    id: "webshop-gift-cards",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "webshop-gift-cards",
  },
  {
    /**
     * AZ AI SZÓJEGYZÉKE (/beallitasok/ai-szojegyzek; kártya 7a5ea203, C3): a rövidítések, amiket a modell kibont, a magyar nevükkel, verziózva.
     * Nem menüpont: a Beállítások lap kártyája. Ugyanaz a jog, mint a végpontoké (`settings.manage`), és csak ahol az OS írhatja
     * (`ai-glossary`, az `AI_GLOSSARY_EDITOR` kapcsoló).
     */
    id: "ai-glossary",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
    feature: "ai-glossary",
  },
  {
    id: "settings-general",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "nav-integration",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "medusa-connection",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "szamlazz-connection",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "aquawiz-connection",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    id: "users",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.USERS_MANAGE),
  },
  {
    /** THE ATTENDANCE SHEET (os-jelenleti-iv, S2b): its own right, so it works without `users.manage`. */
    id: "attendance",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.ATTENDANCE_MANAGE),
  },
  {
    /**
     * MATRICAKODOK KIADASA ES NYOMTATASA.
     *
     * A SZERVIZES NEM LATJA. Balazs dontese, 2026-09-02 21:00:53, Discord
     * (matricas szal), szo szerint: "Nem kell hogy lassa".
     *
     * A JOG EZERT `SETTINGS_MANAGE`, nem `SERVICE_MANAGE` -- ugyanaz, ami a
     * tobbi Beallitasok-tetelt kapuzza, amit a szervizes nem lat (Altalanos,
     * NAV, Medusa kapcsolat). Merve: mind a harom `SETTINGS_MANAGE` alatt all,
     * es azt csak az OWNER es az ADMIN kapja meg (a MANAGER-t a
     * ROLE_PERMISSIONS kifejezetten kiszuri).
     *
     * ES A VEGPONTOK UGYANEZT KAPJAK. Ha a menupont es a vegpont KULON jogon
     * allna, a ketto szetcsuszna: vagy latszana a gomb annak, aki nem hivhatja
     * meg, vagy hivhatna az, aki nem latja. Ez a mai napunk fo lelete volt --
     * egy szabaly ket helyen, es csak az egyik helyen javul.
     */
    id: "asset-labels",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * A MÉRTÉKEGYSÉGEK KARBANTARTÁSA.
     *
     * A JOG `SETTINGS_MANAGE`, nem `SERVICE_MANAGE` -- ez törzsadat-gondozás,
     * ugyanaz a fajta, mint a matricakiadás. A szerelő HASZNÁLJA a listát (az
     * eszköz-szerkesztő legördülője `SERVICE_VIEW` alatt olvassa), de nem
     * ÍRJA: ha bárki felvihetne egységet, a lista három nap alatt ötféle
     * „óra" változatot tartalmazna.
     *
     * A MENÜPONT ÉS A VÉGPONT UGYANAZT A JOGOT KAPJA. Ha kettévállnának, vagy
     * látszana a gomb annak, aki nem hívhatja meg, vagy hívhatná az, aki nem
     * látja -- és a kettő közül csak az első hangos.
     */
    id: "units-of-measure",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * AZ ESZKOZ-KATEGORIAK KARBANTARTASA.
     *
     * UGYANAZ A JOG, mint a mertekegysegnel, es ugyanabbol az okbol: ha barki
     * felvihetne kategoriat, pont az allna vissza, ami miatt a lista
     * letrejott -- 110 eszkozon tiz ertek hat helyett, negy elgepelessel.
     *
     * A MENUPONT ES A VEGPONT UGYANAZT A JOGOT KAPJA: kettevalva vagy latszik
     * a gomb annak, aki nem hivhatja, vagy hivhatja az, aki nem latja -- es a
     * ketto kozul csak az elso hangos.
     */
    id: "asset-categories",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * AZ ÜZEMELTETÉSI NAPLÓ SABLONJAI (task os-uzemeltetesi-naplo, S1b). A menüpont és a végpont ugyanazt a jogot kapja
     * (`operations-log.templates.manage`): a menedzser is kezeli (nincs `settings.manage`-je), a szerelő nem látja.
     */
    id: "operations-log-templates",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.OPERATIONS_LOG_TEMPLATES_MANAGE),
  },
  {
    /**
     * A PARTNER-DUPLIKÁTUMOK LISTÁJA (egy partnertörzs, 1. lépés; acrobot 42536: Balázs a listából dönt a bizonytalan
     * párokról). CSAK OLVAS. Ugyanaz a jog, mint a végponté (`settings.manage`): a lista neveket és adószámokat mutat.
     */
    id: "partner-duplicates",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * A PARTNEREK ÁTVEZETÉSÉNEK TERVE (egy partnertörzs, egyszeri átvezetés; Balázs a listából dönt). CSAK OLVAS. Ugyanaz a
     * jog, mint a végponté (`settings.manage`): a lista neveket és adószámokat mutat.
     */
    id: "partner-migration",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * A SZÁLLÍTÁSI JELZŐK EGYSZERI FELTÖLTÉSE (a82ed229; acrobot 43016): próba és írás a lenyomattal. Ugyanaz a jog,
     * mint a végponté (`settings.manage`); élesen Balázs nyomja.
     */
    id: "shipping-fill",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * AZ AJÁNLATI SZÖVEGRÉSZLETEK KEZELŐJE (#1582 P1). Ugyanaz a jog, ami a
     * végpontok írását védi (`quotes.templates.manage`), és ugyanaz a
     * kapcsoló, mint az Árajánlatok menüponté.
     */
    id: "quote-snippets",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.QUOTES_TEMPLATES_MANAGE),
    feature: "quotes",
  },
  {
    /**
     * AZ AJÁNLATSABLONOK KEZELŐJE (#1582, Balázs 2026-10-08: „Sablon
     * semmi”). Ugyanaz a jog és kapcsoló, mint a szövegrészleteké.
     */
    id: "quote-templates",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.QUOTES_TEMPLATES_MANAGE),
    feature: "quotes",
  },
  {
    /**
     * THE ORDER BACKLOG SETTING (Picasso 3.8): how many days without movement
     * before the Orders list calls an open order backlogged. Moved here from the
     * list, where it sat as a field next to the filters. Seen with the same right
     * as the Orders list; the page itself only lets `quotes.manage` save.
     */
    id: "partner-order-backlog",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.QUOTES_VIEW),
    feature: "quotes",
  },
  {
    /**
     * AZ ESZKOZ-FUNKCIOK KARBANTARTASA.
     *
     * Balazs kerese, 2026-09-22 (kanban 68add892): „ugyanolyan menut [...]
     * mint az Eszkoz kategoriak, csak Eszkoz-funkciok nevvel". UGYANAZ A JOG
     * es ugyanaz az okbol, mint a kategorianal: ha barki felvihetne funkciot
     * a Beallitasok lapjan kivul, a lista ugyanugy szetesne.
     *
     * FUGGETLEN AZ ASSET-CATEGORIES-TOL: ket kulon torzsadat, nincs kozottuk
     * kapcsolat.
     */
    id: "asset-functions",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /**
     * THE RENTAL EQUIPMENT MASTER (task eszkozberles, S1; Balázs, 2026-11-06): one row per rented-out device, under Settings.
     * The same right as its endpoints (`settings.manage`), so the menu and the calls cannot drift apart.
     */
    id: "rental-equipment",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  {
    /** THE RENTAL CONTRACT TEXT (task eszkozberles, S3): the same right as its endpoints (`settings.manage`). */
    id: "rental-contract",
    surfaces: ["web"],
    visibility: permission(PERMISSIONS.SETTINGS_MANAGE),
  },
  NAV_TILE,
];

const BY_ID = new Map(NAVIGATION_ENTRIES.map((entry) => [entry.id, entry]));

export function navigationEntry(id: string): NavigationEntry | undefined {
  return BY_ID.get(id);
}

/**
 * LÁTJA-E EZ A SZEREP.
 *
 * ISMERETLEN AZONOSÍTÓRA `false`, ÉS EZ NEM AZ ALAPÉRTELMEZÉS MEGKERÜLÉSE. Az
 * "új oldal alapértelmezetten látszik" szabály arról szól, hogy a menü-ADAT
 * hiánya ne rejtsen el semmit -- ott a jog dönt. Itt viszont a KÉRDÉS
 * értelmetlen: egy azonosító, ami nincs a forrásban, nem egy tétel, amiről
 * nincs adat, hanem egyáltalán nem tétel. Igazat adni rá annyi lenne, mint egy
 * elgépelt azonosítót mindenkinek megmutatni.
 */
export function isNavigationEntryVisible(
  id: string,
  viewer: PermissionSubject,
  features: ReadonlySet<NavigationFeature> = NO_FEATURES,
): boolean {
  const entry = BY_ID.get(id);
  if (!entry) return false;
  if (entry.feature && !features.has(entry.feature)) return false;
  const rule = entry.visibility;
  // a permission rule asks the person (their own list), a role rule the role
  if (rule.kind === "roles") return rule.roles.includes(viewer.role);
  if (rule.kind === "permissions")
    return rule.permissions.every((value) => hasPermission(viewer, value));
  return hasPermission(viewer, rule.permission);
}

export function navigationIdsFor(
  viewer: PermissionSubject,
  surface: NavigationSurface,
  features: ReadonlySet<NavigationFeature> = NO_FEATURES,
): string[] {
  return NAVIGATION_ENTRIES.filter(
    (entry) =>
      entry.surfaces.includes(surface) &&
      isNavigationEntryVisible(entry.id, viewer, features),
  ).map((entry) => entry.id);
}

/**
 * A KIADOTT ALAK: EGY TETEL UGY, AHOGY A SZERVER ATADJA A KLIENSNEK.
 *
 * MIERT AZ AZONOSITO ES A FELULET, ES MIERT NEM CSAK EGY AZONOSITO-LISTA: egy
 * puszta lista mellett a kliens nem tudja megkulonboztetni azt, hogy egy
 * azonositot NEM ISMER (regebbi telepites, ujabb szerver), attol, hogy az a
 * MASIK feluletre valo. A ket eset ugyanugy "hagyd ki" -- de az elso egy
 * verzio-csuszas, ami elobb-utobb kiadast igenyel, a masodik pedig a normal
 * mukodes. Egy naplosorban ez a kulonbseg minden.
 */
export interface NavigationEntryView {
  readonly id: string;
  readonly surfaces: readonly NavigationSurface[];
}

/**
 * AMIT EGY SZEREP LATHAT, MINDKET FELULETEN, A KIADASHOZ.
 *
 * A SZURES ITT TORTENIK, EGYSZER. Ha a szerver a valasz osszeallitasakor
 * ujra eldontene, ki mit lat, ket forras keletkezne megint -- csak egy
 * szinttel feljebb, es a ket oldal elterese eppolyan nema lenne, mint amilyen
 * a webes es a mobil tabla kozott volt.
 */
export function visibleNavigationFor(
  viewer: PermissionSubject,
  features: ReadonlySet<NavigationFeature> = NO_FEATURES,
): NavigationEntryView[] {
  return NAVIGATION_ENTRIES.filter((entry) =>
    isNavigationEntryVisible(entry.id, viewer, features),
  ).map((entry) => ({ id: entry.id, surfaces: entry.surfaces }));
}

/**
 * THE SWITCHES THE SERVER HAD ON, read back from the menu it served: a switch
 * is on when an entry that waits on it was served. The client never reads an
 * environment variable; without a served menu every switch is off.
 */
export function servedNavigationFeatures(
  served: readonly Pick<NavigationEntryView, "id">[] | null | undefined,
): ReadonlySet<NavigationFeature> {
  const features = new Set<NavigationFeature>();
  for (const { id } of served ?? []) {
    const feature = BY_ID.get(id)?.feature;
    if (feature) features.add(feature);
  }
  return features;
}
