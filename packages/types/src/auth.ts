// TIPUS-IMPORT, TEHAT NINCS FUTASIDEJU KOR: a `navigation.ts` innen importal
// (`hasPermission`, `PERMISSIONS`), ez pedig onnan CSAK tipust. A `import type`
// a forditas soran eltunik, tehat a ket fajl kozott nem keletkezik korkoros
// modul-fuggoseg -- egy sima `import` mar keletkeztetne.
import type { NavigationEntryView } from "./navigation.js";

/**
 * A szerepek listája, KÉZZEL karbantartva, és a Prisma `UserRole` enumjának a
 * párja.
 *
 * A KÉT LISTA EL TUD CSÚSZNI, ÉS CSAK AZ EGYIK IRÁNYBAN SZÓL VALAKI. Ha ebből
 * kimarad egy érték, ami a Prismában megvan, itt semmi nem hibázik -- a
 * `ROLE_PERMISSIONS` rekord csak azt kényszeríti ki, hogy MINDEN itteni
 * szerephez legyen jogosultság-lista. Fordítva viszont hangos: egy itt felvett,
 * de a Prismában hiányzó szerep az első adatbázis-íráskor elhasal.
 *
 * Ezért a sorrend egy új szerepnél: előbb a Prisma enum és a migráció, utána ez
 * a lista.
 */
export const USER_ROLES = [
  "OWNER",
  "ADMIN",
  "MANAGER",
  "SALES",
  "WAREHOUSE",
  "SERVICE",
  "VIEWER",
  "CONTENT_AGENT",
  "PARTNER_SERVICE",
  "ASSET_IMPORT_AGENT",
  "ASSISTANT",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

/** What a role is called on the screens and in a notification. */
export const ROLE_LABELS: Record<UserRole, string> = {
  OWNER: "Tulajdonos",
  ADMIN: "Admin",
  MANAGER: "Menedzser",
  SALES: "Értékesítés",
  WAREHOUSE: "Raktár",
  SERVICE: "Szerviz",
  VIEWER: "Megtekintő",
  /**
   * GÉPI ÁGENS. Megjelenik a szerep-választóban, és ez szándékos: az ágens
   * felhasználói fiókját EMBER hozza létre, tehát valahol ki kell tudnia
   * választani. Egy rejtett szerep, amit csak adatbázisból lehet beállítani,
   * ugyanaz a kézi lépés lenne, amit ezzel az egésszel megszüntetünk.
   */
  CONTENT_AGENT: "Tartalom-ágens (gépi)",
  PARTNER_SERVICE: "Partner szerviz",
  ASSET_IMPORT_AGENT: "Eszköz-import ágens (gépi)",
  /** Sutyerák rendszer-fiókja: nem választható (`ASSIGNABLE_ROLES`), csak a címke kell. */
  ASSISTANT: "Sutyerák (rendszer)",
};

/**
 * A GÉPI szerepek: ezek mögött nem ember ül, hanem egy ágens szolgáltatás-tokene.
 *
 * MIÉRT KELL EZ A LISTA, ÉS MIÉRT NEM ELÉG A NÉV: mert több szabályunk szól
 * "minden szerepről", és azok EMBERI szerepekre születtek, amikor gépi még nem
 * létezett. A legelső ilyen az `AI_TEST_VIEW`: Balázs 2026-08-26-i döntése
 * szerint "most kapja meg mindenki". Az a mondat a kollégákra vonatkozott. Egy
 * gépi fiók, ami magától kap egy felületet, csendben tágabb lenne, mint amiért
 * létrehoztuk -- és a tágítást senki nem venné észre, mert egy teszt kérte.
 *
 * Ezért a "mindenki" mostantól KIÍRVA jelenti azt, hogy minden emberi szerep, a
 * kivétel pedig itt áll, nem egy teszt belsejében.
 */
export const MACHINE_ROLES = [
  "CONTENT_AGENT",
  /**
   * Eszköz-törzsadat importnak, kanban 8c77cf3e, Balázs döntése
   * 2026-09-23: legyen gépi felhasználó az importnak. A fiókot ő hozza
   * létre a felületen; a szerep csak a jogkört adja.
   */
  "ASSET_IMPORT_AGENT",
  /**
   * Sutyerák rendszer-felhasználója (4. pont B, Balázs 2026-10-06): csak az
   * Üzenetek tagja lehet. Nem választható a felhasználó-kezelőben
   * (`ASSIGNABLE_ROLES`): migráció hozza létre, egyetlen fióknak.
   */
  "ASSISTANT",
] as const satisfies readonly UserRole[];

export type MachineRole = (typeof MACHINE_ROLES)[number];

/** A szerepek, amiket egy ember a felhasználó-kezelőben kioszthat: a rendszer-szerep nem. */
export const ASSIGNABLE_ROLES: readonly UserRole[] = USER_ROLES.filter(
  (role) => role !== "ASSISTANT",
);

export const isMachineRole = (role: UserRole): role is MachineRole =>
  (MACHINE_ROLES as readonly UserRole[]).includes(role);

/** A szerepek, amik mögött ember ül. */
export const HUMAN_ROLES: readonly UserRole[] = USER_ROLES.filter(
  (role) => !isMachineRole(role),
);

/**
 * AMELYIK SZEREP CSAK PARTNER-FIOKE -- ES EZ NEM A JOGAIBOL LATSZIK.
 *
 * A `PARTNER_SERVICE` megkapja a `service.manage` jogot, mert a sajat
 * hatokoreben ISMERNIE es KEZELNIE kell a munkat. Ettol viszont minden olyan
 * szabaly, ami a "ki a mi emberunk" kerdesre a JOGBOL valaszol, becsuszasra
 * nyitva all: a ket halmaz addig esett egybe, amig minden `service.manage`
 * jogu felhasznalo a sajat kollegank volt.
 *
 * MERT ESET (2026-09-17): a munkalap felelos-valasztojaban megjelent a
 * partner-fiok, ES ki is lehetett osztani ra a lapot -- mert az iro ut
 * ugyanabbol a jog-alapu listabol ellenorzott. A szabaly nem tevedett: MASRA
 * kerdezett.
 *
 * EZERT ALL ITT, A SZEREP-TABLA MELLETT, es nem egy modul belsejeben: egy uj
 * partner-szerep felvetele igy LATHATO dontes lesz ezen a lapon, nem egy
 * elfelejtett kiegeszites valahol.
 */
export const PARTNER_ROLES: readonly UserRole[] = ["PARTNER_SERVICE"];

/**
 * A SAJAT KOLLEGAINK SZEREPEI. A partner-szerepek KIVONASA, nem egy masodik
 * felsorolas: egy kezzel irt lista neman elavulna a kovetkezo szerepnel.
 */
export const INTERNAL_ROLES: readonly UserRole[] = USER_ROLES.filter(
  (role) => !PARTNER_ROLES.includes(role),
);

export const PERMISSIONS = {
  /// #1582 P0: quote permissions are deliberately excluded from VIEW_PERMISSIONS.
  QUOTES_VIEW: "quotes.view",
  QUOTES_MANAGE: "quotes.manage",
  QUOTES_PUBLISH: "quotes.publish",
  QUOTES_SEND: "quotes.send",
  QUOTES_COSTS_VIEW: "quotes.costs.view",
  QUOTES_ACCEPTANCE_RECORD: "quotes.acceptance.record",
  QUOTES_ACCEPTANCE_LINK_MANAGE: "quotes.acceptance_link.manage",
  QUOTES_TEMPLATES_MANAGE: "quotes.templates.manage",
  QUOTES_HANDOFF: "quotes.handoff",
  /// Eszközbérlés (task eszkozberles, S2): the rental desk. View lists the rentals, manage records one (and, in S4, the
  /// return). Granted to the shop's sales role (acrobot 44216: the role that sees the till and the partner orders).
  RENTALS_VIEW: "rentals.view",
  RENTALS_MANAGE: "rentals.manage",
  DASHBOARD_VIEW: "dashboard.view",
  TASKS_VIEW: "tasks.view",
  ORDERS_VIEW: "orders.view",
  ORDERS_MANAGE: "orders.manage",
  /**
   * A KISZÁLLÍTÁS KAPUJÁNAK FELÜLBÍRÁLÁSA (kártya 33a0d3c7, acrobot döntése: szerveroldali kapu naplózott felülbírálással). A Kiszállításra
   * számla és feladott csomag nélkül nem lehet lépni, mert a kártyás levonás erre az állapotra fut; ez a jog a kivételes utat nyitja:
   * kötelező indoklással, és az indok a naplóba kerül. SAJÁT JOG, NEM AZ `ORDERS_MANAGE`: a rendelések kezelését a saját kollégáink
   * mind kapják, a felülbírálás viszont pénzt mozgat számla és csomag nélkül. OWNER és ADMIN kapja, a MANAGER nem (lásd
   * `BASE_ROLE_PERMISSIONS`): egy észrevétlen felülbírálás addig áll, amíg valaki a számlát keresi.
   */
  ORDERS_SHIPPING_OVERRIDE: "orders.shipping-override",
  PRODUCTS_VIEW: "products.view",
  PRODUCTS_MANAGE: "products.manage",
  CUSTOMERS_VIEW: "customers.view",
  CUSTOMERS_MANAGE: "customers.manage",
  INVENTORY_VIEW: "inventory.view",
  INVENTORY_MANAGE: "inventory.manage",
  PURCHASING_VIEW: "purchasing.view",
  PURCHASING_MANAGE: "purchasing.manage",
  /// A Partnerek menüpont: beszállítók és szerviz partnerek. Szándékosan
  /// KÜLÖN a beszerzési jogtól, mert a partner már nem csak beszerzési
  /// fogalom: szerviz partnernek munkalap és ajánlat is készül, a beszerzés
  /// pedig egy szervizesnek nem tartozik rá. Amíg a kettő egy jog volt, a
  /// SERVICE szerepkör a partnereket sem tudta listázni.
  PARTNERS_VIEW: "partners.view",
  /// A látás és az írás azért két jog, mert a bővítés iránya ismert: a
  /// szervizesek "egyelőre csak lássák" (Balázs döntése, 2026-08-21). Egy
  /// későbbi engedés így szerepkör-kiosztás lesz, nem újabb jog bevezetése.
  PARTNERS_MANAGE: "partners.manage",
  FINANCE_VIEW: "finance.view",
  FINANCE_MANAGE: "finance.manage",
  /// A SZÁMLÁZÁS NÉGY JOGA (Balázs briefje, 2026-09-30, 29. pont; acrobot
  /// döntése 25175). Nem új szerepkör-kiosztás: a `ROLE_PERMISSIONS` a pénzügyi
  /// jogokból VEZETI LE őket (lásd `withBillingPermissions`), így aki ma látja a
  /// Pénzügyet, a Számlázást is látja, és aki nem, az nem. A szétválasztás arra
  /// kell, hogy később a kiállítás vagy az újraküldés külön szűkíthető legyen.
  BILLING_VIEW: "billing.view",
  BILLING_CREATE: "billing.create",
  BILLING_ISSUE: "billing.issue",
  BILLING_RESEND: "billing.resend",
  SERVICE_VIEW: "service.view",
  SERVICE_MANAGE: "service.manage",
  AQUARIUMS_VIEW: "aquariums.view",
  AQUARIUMS_MANAGE: "aquariums.manage",
  /// AZ ELHULLÁSI NAPLÓ (kártya 115c9740; acrobot döntése 2026-10-06, 27141):
  /// OWNER, ADMIN, MANAGER, SERVICE mindkettőt, VIEWER a view-t, partner semmit.
  MORTALITY_VIEW: "mortality.view",
  MORTALITY_MANAGE: "mortality.manage",
  /// Üzemeltetési napló (task os-uzemeltetesi-naplo): a nézet a sablonokat (S1), később a bejegyzéseket olvassa; a sablonok
  /// kezelése (felvétel, szerkesztés, kivezetés) külön, szűkebb jog. A bejegyzés rögzítése (S2) a harmadik: a szerelő rögzít, de
  /// a sablont nem gondozza.
  OPERATIONS_LOG_VIEW: "operations-log.view",
  OPERATIONS_LOG_RECORD: "operations-log.record",
  /// A partner-fiók látja a SAJÁT helyszíneinek naplóját és havi kimutatását (S5): külön jog, mert a belső nézet (`operations-log.view`)
  /// kollégák nevét és belső megjegyzést is mutat. A partner a saját, szűkített végpontjait kapja, a belsőket soha.
  OPERATIONS_LOG_PARTNER_VIEW: "operations-log.partner.view",
  OPERATIONS_LOG_TEMPLATES_MANAGE: "operations-log.templates.manage",
  ICP_VIEW: "icp.view",
  ICP_MANAGE: "icp.manage",
  CONTENT_VIEW: "content.view",
  /// Tartalmat ÍRNI és lektorálni. A jóváhagyás NEM ez: az a
  /// `CONTENT_APPROVE`, és szándékosan külön, mert Balázs szabálya szerint
  /// egyelőre semmi nem mehet ki nélküle vagy Luca nélkül. Egy közös
  /// "content.manage" azt jelentené, hogy aki írja, jóvá is hagyhatja -- a
  /// kapu pedig pont az, hogy a kettő nem ugyanaz a kéz.
  CONTENT_MANAGE: "content.manage",
  /// A KARÁCSONYI NYEREMÉNYJÁTÉK (kártya 31445d0f; acrobot döntése, 2026-11-05 22:41): a beküldések és a játékosok
  /// e-mail címei. Külön jog, nem a tartalomé: a tartalom-olvasás a VIEWER és a gépi CONTENT_AGENT szerepben is
  /// benne van, a játékosok címe pedig csak emberi szerepnek (OWNER, ADMIN, MANAGER) jár.
  GAME_VIEW: "game.view",
  /// A kérdés felvétele, a kétes válasz kézi döntése és a sorsolás: csak emberi szerepnek, gépi token nem sorsolhat.
  GAME_MANAGE: "game.manage",
  /// A második lépcső: jóváhagyás és kiküldésre bocsátás.
  ///
  /// EZ A JOG MA KÉT NEVESÍTETT EMBERHEZ TARTOZIK: Balázshoz és Lucához. Nem
  /// vezetői szint, hanem két személy -- és ezt azért kell kiírni, mert a jog
  /// NEVE túléli a mai helyzetet. Egy szerepkör-tábla, amiben csak annyi áll,
  /// hogy a MANAGER nem kapja meg, egy év múlva önkényesnek látszik, és valaki
  /// jó szándékkal hozzáadja.
  ///
  /// A DÖNTÉS: Balázs, 2026-09-01 14:28, Discord. Szó szerint ennyi áll a
  /// kérésében a jóváhagyásról: „jova lehet hagyni mondjuk egy posztot ugy,
  /// hogy elotte lektoralja az akire tartozik."
  ///
  /// A kiadásról ugyanabban az üzenetben ez áll, szintén szó szerint:
  /// „egyelore ne menjen ki semmi amig en vagy Luca nem latja."
  ///
  /// MINDKÉT MONDAT IDÉZET. Ez a megjegyzés 2026-09-01 15:42-ig úgy állt, hogy
  /// a második a mi összefoglalásunk -- akkor még nem volt meg a szó szerinti
  /// alakja, és inkább jelöltem összefoglalásnak, mint hogy idézőjelbe tegyek
  /// valamit, ami nem az ő szava. Egy hamis idézet rosszabb, mint egy hiányzó:
  /// egy év múlva pont az idézőjel lenne a bizonyíték.
  CONTENT_APPROVE: "content.approve",
  SETTINGS_MANAGE: "settings.manage",
  USERS_MANAGE: "users.manage",
  /// Egyedi rekordokra korlátozott, auditált készlet-repair (checkpoint 6
  /// - lásd apps/api/src/inventory/stock-reconciliation-repair.*).
  /// Szándékosan KÜLÖN a sima INVENTORY_MANAGE-től, amit a WAREHOUSE
  /// szerepkör is megkap a mindennapi leltár/beszerzés/POS munkához - egy
  /// repair közvetlenül felülírja a készlet "igazságát", ezért ugyanolyan
  /// szűk körnek jár, mint a SETTINGS_MANAGE/USERS_MANAGE (lásd
  /// ROLE_PERMISSIONS lent: csak OWNER/ADMIN, még a MANAGER sem).
  INVENTORY_RECONCILIATION_REPAIR: "inventory.reconciliation.repair",
  /// Lezárt munkalap módosítása (új verzió készítése). Szándékosan KÜLÖN a
  /// SERVICE_MANAGE-től: munkalapot írni és egy már kiadott, esetleg aláírt
  /// munkalapot átírni nem ugyanaz a jogkör - az utóbbi számlát alapozó
  /// dokumentumot érint. Ezért a SERVICE szerepkör NEM kapja meg (lásd
  /// ROLE_PERMISSIONS lent).
  SERVICE_WORKSHEET_AMEND: "service.worksheet.amend",
  /// Eszköz VÉGLEGES törlése a saját adatlapjáról. Szándékosan KÜLÖN a
  /// SERVICE_MANAGE-től: eszközt felvinni és szerkeszteni a napi szerviz-munka,
  /// egy eszközt megszüntetni viszont visszafordíthatatlan, és a hozzá tartozó
  /// esemény- és dokumentum-történet is vele megy (kaszkád). Ezért ugyanolyan
  /// szűk körnek jár, mint a SETTINGS_MANAGE és a SERVICE_WORKSHEET_AMEND
  /// (lásd ROLE_PERMISSIONS lent: a MANAGER sem kapja meg).
  ///
  /// A KIVEZETÉS NEM EZ: egy használatból kivont eszköz `RETIRED` állapotba
  /// kerül, és megmarad. Ez a jog a téves felvitel visszavonására való.
  SERVICE_ASSET_DELETE: "service.asset.delete",
  /**
   * MUNKALAP VAGY HIBAJEGY ELREJTÉSE A LISTÁKBÓL -- ÉS A VISSZAÁLLÍTÁSA.
   *
   * Balázs kérése, 2026-09-18 11:09 UTC, szó szerint, MÁR ÉLES HASZNÁLAT
   * KÖZBEN: „megcsinaltam, de a gomb ottmarad es megnyomhato barmelyik lapnal,
   * jegynel. Azt szeretnem, hogy csak admin jogos felhasznalonal jelenjen meg"
   *
   * === MIÉRT KÜLÖN JOG, ÉS MIÉRT NEM A `SERVICE_MANAGE` ===
   *
   * A `SERVICE_MANAGE`-et a saját szerelő kollégáink (SERVICE) ÉS a
   * partner-fiókok (PARTNER_SERVICE) is viselik -- az a NAPI szerviz-munka
   * jogköre. A rejtés viszont azt dönti el, mit LÁT a többi ember: egy
   * elrejtett lap senki listájában nem szerepel, és aki keresi, nem találja.
   *
   * === MIÉRT NEM A `SERVICE_WORKSHEET_AMEND` ÚJRAHASZNÁLÁSA ===
   *
   * Az is admin-körű, tehát kézenfekvő volna. Attól viszont az a jog KÉT dolgot
   * jelentene, és ha valaha változik, ki módosíthat lezárt lapot, azzal EGYÜTT
   * változna az is, ki rejthet -- némán, mert senki nem keresné az összefüggést.
   *
   * === A MANAGER SEM KAPJA MEG, ÉS EZ MA DÖNTÉS, NEM KÖVETKEZMÉNY ===
   *
   * Balázs „admin jogos felhasználót" mondott. Ugyanabba a szűk körbe kerül,
   * mint a `SETTINGS_MANAGE`, a `SERVICE_ASSET_DELETE` és a
   * `SERVICE_WORKSHEET_AMEND` (lásd `ROLE_PERMISSIONS` lent). Ha ez valaha
   * megváltozik, LÁTSZÓDJON: ezért áll rá saját állítás is.
   *
   * === ÉS A REJTÉS NEM TÖRLÉS ===
   *
   * A sor megmarad, a szám foglalva marad, a fájlok megmaradnak, és a művelet
   * visszavonható. Ez a jog mégis szűk körű: nem a kár mérete miatt, hanem
   * mert egy észrevétlen rejtés addig áll, amíg valaki keresi a lapot.
   */
  SERVICE_HIDE: "service.hide",
  /**
   * HIBAJEGY VÉGLEGES TÖRLÉSE (Balázs, Luca-Balázs-Acrobot szál, 2026-11-18 11:21 UTC: „egy gombnyomással törölni úgy, hogy feldob egy
   * figyelmeztető ablakot", és a HJ-2026-039..043 jegyek „véglegesen" törlése).
   *
   * SAJÁT JOG, NEM A `SERVICE_MANAGE`, ugyanazért, amiért a `SERVICE_ASSET_DELETE` az: a saját szerelő kollégáink is kapják a
   * `SERVICE_MANAGE`-et, a törlés viszont visszafordíthatatlan (a jegy, a nem lezárt munkalapjai, a fájljaik és az értesítő-nyom
   * együtt tűnnek el). OWNER és ADMIN kapja, a MANAGER nem (lásd `BASE_ROLE_PERMISSIONS`). A rejtés (`SERVICE_HIDE`) a
   * visszafordítható párja; a törlés NEM rejtés: a sor nem marad meg, csak a szám marad foglalva (`ServiceJobDeletion`).
   */
  SERVICE_JOB_DELETE: "service.job.delete",
  /**
   * KI LATHATJA MELYIK ALEGYSEG HIBAJEGYEIT -- A LATHATOSAGI HOZZARENDELES.
   *
   * KULON JOGKOR, ES NEM A `service.manage` alatt, mert MAS FAJTA: a
   * `service.manage` ADATOT ir (jegy lepteteset, partner beallitasat), ez
   * viszont azt szabalyozza, KI MIT LAT. A ketto tevedese sem egyforma -- egy
   * rossz lepes a naploban latszik, egy rossz hozzarendeles viszont csendben
   * TOBB jegyet mutat valakinek, es senki nem keresi.
   *
   * Merve (2026-09-03): a 32 mai jogkor kozul EGYIK SEM szabalyoz lathatosagot.
   * Huszonhet domain szerinti view/manage, ot pedig egy-egy nevesitett VESZELYES
   * MUVELETRE szol. Nem volt mihez csatlakozni.
   *
   * A PARTNER SAJAT VEZETOJE SOHA nem kapja meg (Balazs, 2026-08-26 22:10:
   * "mindig mi allitjuk"). Ezert nincs partner-oldali valtozata, es a vegpont
   * belsos hatokort kovetel.
   */
  SERVICE_VISIBILITY_ASSIGN: "service.visibility.assign",
  /// A termék törzsadat-gazdájának átvétele a UNAS-tól (UNAS -> ACROPORA).
  /// Szándékosan KÜLÖN a PRODUCTS_MANAGE-től, és nem azért, mert ritkán
  /// használt: az átvétel után a webshop-szinkron TÖBBÉ NEM ír a terméken,
  /// tehát egy UNAS oldali javítás némán nem érkezik meg. Aki napi
  /// terméktörzset gondoz, annak ehhez nem kell jog; ez ugyanolyan szűk
  /// körnek szól, mint az INVENTORY_RECONCILIATION_REPAIR (lásd
  /// ROLE_PERMISSIONS lent: csak OWNER/ADMIN, még a MANAGER sem).
  PRODUCTS_CATALOG_AUTHORITY_TRANSFER: "products.catalog-authority.transfer",
  /// A termékismeret elfogadása és a vevői szöveg jóváhagyása (KZ Amino
  /// szelet, #1431). Ugyanolyan szűk kör, mint az átvétel: ami itt elfogadott
  /// és jóváhagyott, az a webshop termékoldalára vetül, tehát a vevő olvassa.
  /// Csak OWNER/ADMIN, a MANAGER sem (lásd ROLE_PERMISSIONS lent).
  PRODUCTS_KNOWLEDGE_APPROVE: "products.knowledge.approve",
  /// Az attribútum-készletek létrehozása és a termékek hozzájuk kötése (S1, kártya
  /// 8639ac2a; acrobot 41628/41631). KÜLÖN a PRODUCTS_MANAGE-től: a készlet a tények
  /// kötelező kulcsait és a kitöltöttségi mérést határozza meg minden termékre, és a
  /// kötés a UNAS-gazdájú termékeken is megy (az `attributeSetId` OS-oldali metaadat), tehát
  /// az őr a végponton áll, nem a mezőn. Csak OWNER/ADMIN, a MANAGER sem (lásd ROLE_PERMISSIONS).
  PRODUCTS_ATTRIBUTE_SET_MANAGE: "products.attribute-set.manage",
  /// A KÉZI WEBSHOP-ÁTIRÁNYÍTÁS (SEO P0 PR 6, D2). Szándékosan KÜLÖN a
  /// PRODUCTS_MANAGE-től: egy rossz átirányítás a bolt egy élő címét viheti el,
  /// és a vevő nem hibát lát, hanem egy másik oldalt. Csak OWNER/ADMIN, a MANAGER
  /// sem (lásd ROLE_PERMISSIONS lent).
  SEO_REDIRECTS_MANAGE: "seo.redirects.manage",
  /// A belső AI teszt-felület. Minden szerepkör megkapja, mert Balázs döntése
  /// szó szerint az volt, hogy "most kapja meg mindenki" (2026-08-26), és a
  /// szűkítés feltételét is ő mondta ki: amikor a felhasználói jogosultságokat
  /// rendezzük. Ezért NINCS a MANAGER tiltólistáján, és ezért szerepel a
  /// tételes szerepkör-listákon is - anélkül a SALES, WAREHOUSE, SERVICE és
  /// VIEWER nem kapná meg, és a "mindenki" csendben háromra szűkülne.
  AI_TEST_VIEW: "ai-test.view",
  /// AZ AI CSEVEGÉS BEÁLLÍTÁSAI (kártya f5b8f7ba, 4a szelet): az üzenetek és a
  /// kapcsolat-kérések megőrzési ideje, a kapcsolat-kérés kapcsolója és a
  /// címzett. Személyes adat sorsáról dönt, ezért csak OWNER/ADMIN, a MANAGER
  /// sem (lásd ROLE_PERMISSIONS lent), egyénileg adható.
  AI_SETTINGS_MANAGE: "ai-test.settings.manage",
  /// AZ ÜZENETEK MODUL (kártya 51d7aba0). Minden belső emberi szerepkör
  /// megkapja, a VIEWER is; gépi ágens és partnerfiók nem (acrobot döntése,
  /// 26174). A beszélgetésen belüli jogot a tagság adja, nem ez.
  MESSAGES_USE: "messages.use",
  /// BÁRMELY BESZÉLGETÉS TÖRLÉSE (kártya fecbb1fe; Balázs, 2026-10-06 13:15:49
  /// UTC: „törölni az tud, aki nyitotta az üzenet szálat és az admin”). A saját
  /// beszélgetését a létrehozója e nélkül is törölheti; ez az adminé, ezért
  /// csak OWNER/ADMIN, a MANAGER sem (lásd ROLE_PERMISSIONS lent).
  MESSAGES_ADMIN: "messages.admin",
  /// A KUTATÁSI FORRÁS-FELDERÍTÉS INDÍTÁSA ÉS A FUTÁSOK OLVASÁSA (Research &
  /// Knowledge Engine S2, acrobot 35604). Egy futás külső API-k közös, kulcs
  /// nélküli keretét használja, és a kutatási tudástárba ír, ezért szűk kör:
  /// csak OWNER/ADMIN, a MANAGER sem (lásd ROLE_PERMISSIONS lent); a flotta
  /// teszt-fiókja egyéni jogként kaphatja meg. A szerkesztői jogok (olvas,
  /// szerkeszt, jóváhagy) az S4-ben jönnek.
  KNOWLEDGE_RESEARCH_RUN: "knowledge.research.run",
  /// A KUTATÁSI TUDÁSTÁR OLVASÁSA (S4, a szerkesztői felület „olvas” szintje):
  /// források, állítások, a szűrés állapota. Semmit nem módosít.
  KNOWLEDGE_VIEW: "knowledge.view",
  /// A KUTATÁSI TUDÁSTÁR SZERKESZTÉSE (S4, a „szerkeszt” szint): forrás
  /// befogadása vagy kizárása okkal, később állítás elfogadása és javítása. Ma a
  /// szakmai szerkesztő Balázs; csak OWNER/ADMIN, a MANAGER sem (lásd lent),
  /// egyénileg adható. A végleges jóváhagyás (szótár, következtetés, cikk) külön
  /// jog lesz, amikor az első ilyen képernyő elkészül.
  KNOWLEDGE_MANAGE: "knowledge.manage",
  /// A KUTATÁSI TUDÁSTÁR VÉGLEGES JÓVÁHAGYÁSA (S5, a „jóváhagy” szint): ma a
  /// szótár-változat jóváhagyása (K4), később a következtetés és a cikk. Balázs
  /// szabálya (acrobot 35807, 35810): a szótár-változat jóváhagyása az övé. A
  /// MANAGER nem kapja (lásd lent), és a `knowledge.manage` sem hozza magával: aki
  /// szerkeszt, a saját szerkesztését e jog nélkül nem hagyhatja jóvá.
  KNOWLEDGE_APPROVE: "knowledge.approve",
  /// THE MEDIATAR (task os-mediatar-menu, slice 2): searching and opening the shop's photo and video library (Immich, on the NAS).
  /// One shared library key serves every account, so who may look is decided HERE and not by Immich: OWNER, ADMIN and MANAGER by
  /// their role, anyone else one by one. It does not link a picture to an OS record (that is the record's own manage right, slice 3).
  MEDIATAR_VIEW: "mediatar.view",
  /// TAGGING THE MEDIATAR'S PICTURES (task mediatar-ai-cimkezes): adding a tag from the closed lists, turning down or restoring an AI
  /// tag, starting a tagging run on chosen pictures (a paid model call per picture). Reading the tags is `mediatar.view`. Given to
  /// those who manage products (OWNER, ADMIN, MANAGER by their role; acrobot's decision 68096), anyone else one by one.
  MEDIATAR_TAG: "mediatar.tag",
  /// SHARING THE MEDIATAR'S PICTURES WITH PEOPLE OUTSIDE (task os-mediatar-menu, share links): making a share link (expiry required, 30 days
  /// at most) and revoking one of ours. A link gives anyone who holds it the pictures, so the circle is narrow: OWNER and ADMIN, NOT the
  /// MANAGER (acrobot's decision 68170); anyone else one by one. Reading the list of links is this right too (the address is the secret).
  MEDIATAR_SHARE: "mediatar.share",
  /// UPLOADING PICTURES INTO THE MEDIATAR (card 56d7a410): from the OS into the library's one upload album, after the location, author
  /// and serial fields are taken out. Kept apart from `mediatar.view` (barracuda 68813), so looking never brings uploading with it:
  /// OWNER, ADMIN and MANAGER by their role (acrobot 68818), anyone else one by one, and it can be taken from a person on their own.
  MEDIATAR_UPLOAD: "mediatar.upload",
  /// THE ATTENDANCE SHEET (task os-jelenleti-iv, S1): an employee's weekly schedule and the day marks (sick, leave, day off,
  /// other times), past months included. KEPT APART FROM `users.manage`: who keeps the sheets is an HR job, not account
  /// administration, and the two may well be different people; a sick day is health data, so the circle is narrow: OWNER
  /// and ADMIN, not the MANAGER (see below), grantable one by one. The employee's own advance marks (S3) need no right.
  ATTENDANCE_MANAGE: "attendance.manage",
  /// BESZERZÉSTÁMOGATÁS (task beszerzes-s1, card 7fdeb4bb): the customers' sourcing requests (what a customer asked for and we
  /// do not have now). The shop's work: SALES views and keeps them, WAREHOUSE sees them (the goods arrive there), the
  /// MANAGER (Luca) gets both from the template, OWNER and ADMIN everything; no machine role (acrobot 72356).
  SOURCING_VIEW: "sourcing.view",
  SOURCING_MANAGE: "sourcing.manage",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

const VIEW_PERMISSIONS: readonly Permission[] = [
  PERMISSIONS.AI_TEST_VIEW,
  PERMISSIONS.DASHBOARD_VIEW,
  PERMISSIONS.TASKS_VIEW,
  PERMISSIONS.ORDERS_VIEW,
  PERMISSIONS.PRODUCTS_VIEW,
  PERMISSIONS.CUSTOMERS_VIEW,
  PERMISSIONS.INVENTORY_VIEW,
  PERMISSIONS.PURCHASING_VIEW,
  PERMISSIONS.PARTNERS_VIEW,
  PERMISSIONS.FINANCE_VIEW,
  PERMISSIONS.SERVICE_VIEW,
  PERMISSIONS.AQUARIUMS_VIEW,
  PERMISSIONS.MORTALITY_VIEW,
  PERMISSIONS.ICP_VIEW,
  PERMISSIONS.CONTENT_VIEW,
];

const BASE_ROLE_PERMISSIONS: Readonly<Record<UserRole, readonly Permission[]>> =
  {
    OWNER: ALL_PERMISSIONS,
    ADMIN: ALL_PERMISSIONS,
    MANAGER: ALL_PERMISSIONS.filter(
      (permission) =>
        permission !== PERMISSIONS.SETTINGS_MANAGE &&
        permission !== PERMISSIONS.USERS_MANAGE &&
        permission !== PERMISSIONS.INVENTORY_RECONCILIATION_REPAIR &&
        permission !== PERMISSIONS.SERVICE_WORKSHEET_AMEND &&
        permission !== PERMISSIONS.SERVICE_ASSET_DELETE &&
        permission !== PERMISSIONS.SERVICE_JOB_DELETE &&
        // A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSA NEM VEZETŐI JOG: számla és csomag nélkül indítana kártyás levonást (33a0d3c7).
        permission !== PERMISSIONS.ORDERS_SHIPPING_OVERRIDE &&
        // A REJTES SEM VEZETOI JOG: Balazs "admin jogos felhasznalot" kert
        // (2026-09-18 11:09 UTC). Egy MANAGER, aki rejthet, csendben kivehetne
        // sorokat masok listajabol -- es a hianyt senki nem keresne, mert a
        // lista nem hibazik, csak rovidebb.
        permission !== PERMISSIONS.SERVICE_HIDE &&
        // A LATHATOSAGI HOZZARENDELES NEM VEZETOI JOG. Egy MANAGER, aki
        // hozzarendelest allithat, sajat magat is beallithatna -- es a lathatosag
        // epp az a fajta, ahol a tullepes NEM latszik: a lista tobb sort ad, es
        // helyes valasznak nez ki.
        permission !== PERMISSIONS.SERVICE_VISIBILITY_ASSIGN &&
        permission !== PERMISSIONS.PRODUCTS_CATALOG_AUTHORITY_TRANSFER &&
        permission !== PERMISSIONS.PRODUCTS_KNOWLEDGE_APPROVE &&
        permission !== PERMISSIONS.PRODUCTS_ATTRIBUTE_SET_MANAGE &&
        permission !== PERMISSIONS.SEO_REDIRECTS_MANAGE &&
        // MÁS BESZÉLGETÉSÉNEK TÖRLÉSE AZ ADMINÉ (fecbb1fe): egy MANAGER, aki
        // bármit törölhet, mások beszélgetését is eltüntethetné a listájukról.
        permission !== PERMISSIONS.MESSAGES_ADMIN &&
        // A FELDERÍTÉS A KÖZÖS KÜLSŐ KERETET HASZNÁLJA ÉS A TUDÁSTÁRBA ÍR (S2).
        permission !== PERMISSIONS.KNOWLEDGE_RESEARCH_RUN &&
        // A SZAKMAI DÖNTÉS (befogad, kizár, elfogad) A SZERKESZTŐÉ (S4).
        permission !== PERMISSIONS.KNOWLEDGE_MANAGE &&
        // AZ AI CSEVEGÉS ADATAINAK MEGŐRZÉSE ÉS A KAPCSOLAT-KÉRÉS CÍMZETTJE (f5b8f7ba, 4a).
        permission !== PERMISSIONS.AI_SETTINGS_MANAGE &&
        // A VÉGLEGES JÓVÁHAGYÁS (szótár-változat, K4) A SZERKESZTŐÉ, BALÁZSÉ (S5).
        permission !== PERMISSIONS.KNOWLEDGE_APPROVE &&
        // A SICK DAY IS HEALTH DATA, AND THE SHEET IS AN HR RECORD (os-jelenleti-iv, S1).
        permission !== PERMISSIONS.ATTENDANCE_MANAGE &&
        // A PARTNER-NÉZET A PARTNER-FIÓKÉ (os-uzemeltetesi-naplo, S5): a vezető a belső nézetet (`operations-log.view`) kapja, a
        // partner szűkített végpontjait nem; az OWNER és az ADMIN mindent kap, de a végpont a partner-hatókört kéri, tehát nekik üres.
        permission !== PERMISSIONS.OPERATIONS_LOG_PARTNER_VIEW &&
        // A JOVAHAGYAS NEM VEZETOI JOG, HANEM KET NEVESITETT EMBERE. Balazs
        // szabalya 2026-09-01 14:28-rol: egyelore semmi nem mehet ki nelkule vagy
        // Luca nelkul. Egy MANAGER, aki tartalmat IR, sajat magat hagyna jova --
        // es akkor a kapu nem kapu, hanem egy pipa a sajat munkajan.
        permission !== PERMISSIONS.CONTENT_APPROVE &&
        // A MEGOSZTÁSI LINK KÜLSŐ EMBERNEK ADJA A KÉPEKET (os-mediatar-menu): OWNER és ADMIN, a MANAGER nem (acrobot 68170).
        permission !== PERMISSIONS.MEDIATAR_SHARE,
    ),
    SALES: [
      PERMISSIONS.RENTALS_VIEW,
      PERMISSIONS.RENTALS_MANAGE,
      PERMISSIONS.QUOTES_VIEW,
      PERMISSIONS.QUOTES_MANAGE,
      PERMISSIONS.QUOTES_PUBLISH,
      PERMISSIONS.QUOTES_SEND,
      PERMISSIONS.QUOTES_ACCEPTANCE_RECORD,
      PERMISSIONS.QUOTES_ACCEPTANCE_LINK_MANAGE,
      PERMISSIONS.MESSAGES_USE,
      PERMISSIONS.AI_TEST_VIEW,
      PERMISSIONS.DASHBOARD_VIEW,
      PERMISSIONS.TASKS_VIEW,
      PERMISSIONS.ORDERS_VIEW,
      PERMISSIONS.ORDERS_MANAGE,
      PERMISSIONS.PRODUCTS_VIEW,
      PERMISSIONS.CUSTOMERS_VIEW,
      PERMISSIONS.CUSTOMERS_MANAGE,
      PERMISSIONS.INVENTORY_VIEW,
      PERMISSIONS.FINANCE_VIEW,
      PERMISSIONS.SOURCING_VIEW,
      PERMISSIONS.SOURCING_MANAGE,
    ],
    WAREHOUSE: [
      PERMISSIONS.MESSAGES_USE,
      PERMISSIONS.AI_TEST_VIEW,
      PERMISSIONS.DASHBOARD_VIEW,
      PERMISSIONS.TASKS_VIEW,
      PERMISSIONS.ORDERS_VIEW,
      PERMISSIONS.PRODUCTS_VIEW,
      PERMISSIONS.INVENTORY_VIEW,
      PERMISSIONS.INVENTORY_MANAGE,
      PERMISSIONS.PURCHASING_VIEW,
      PERMISSIONS.PURCHASING_MANAGE,
      PERMISSIONS.PARTNERS_VIEW,
      PERMISSIONS.PARTNERS_MANAGE,
      PERMISSIONS.SOURCING_VIEW,
    ],
    /**
     * A LISTA, AMIT BALÁZS ADOTT (2026-09-02 08:39), ÉS AMI TELJES, NEM MINIMUM:
     * Dashboard, Feladataim, Partnerek (csak olvasás), Szerviz (a két
     * menüpontjával, olvasás és írás). Szó szerint: "ezen kívül nem kell másnak
     * látszania".
     *
     * EZÉRT ESETT KI HÁROM JOG: `products.view`, `customers.view`,
     * `ai-test.view`. Nem a menüből tűntek el, hanem INNEN -- a menü, az oldal és
     * a szerver ugyanarra a kulcsra néz, tehát a jog elvétele mind a hármat
     * lezárja. Ha csak a menüpontot vettük volna ki, az oldal a cím beírásával
     * továbbra is megnyílt volna, és a szerver kiszolgálta volna: láthatatlan,
     * de nyitva. (Pontosan ez az állapot állt fenn fordítva a Partnereknél, lásd
     * lentebb.)
     *
     * AZ `ai-test.view` ELVÉTELE NEM ÍRJA FELÜL A 2026-08-26-I DÖNTÉST, hanem az
     * abban KIMONDOTT feltétel teljesülése. A döntés mellé maga Balázs tette oda,
     * hogy a szűkítés "a felhasználói jogosultságok rendezésekor" jön -- ez a
     * mondat a menüben és a tesztben is ott állt, és ez a kör az.
     *
     * AZ AKVÁRIUM SZÁNDÉKOSAN MARAD, `manage` joggal együtt. Nem szerepel Balázs
     * listáján, de az akvárium a szerviz TÁRGYA, tehát lehet, hogy kell neki; a
     * kérdés nála van, és amíg nem válaszol, ez a sor nem mozdul. Egy elvett jog
     * itt olyan munkát állítana meg, amit ma végeznek.
     */
    SERVICE: [
      PERMISSIONS.MESSAGES_USE,
      PERMISSIONS.DASHBOARD_VIEW,
      PERMISSIONS.TASKS_VIEW,
      /// Csak nézni. A szerviz partner a szervizesnek munkakörnyezet, de a
      /// törzsadatát nem ő gondozza (Balázs döntése, 2026-08-21: "a
      /// szervizesek csak lássák egyelőre"), ezért PARTNERS_MANAGE nincs.
      PERMISSIONS.PARTNERS_VIEW,
      PERMISSIONS.SERVICE_VIEW,
      PERMISSIONS.SERVICE_MANAGE,
      PERMISSIONS.AQUARIUMS_VIEW,
      PERMISSIONS.AQUARIUMS_MANAGE,
      // az elhullási napló (kártya 115c9740): a bolt élőállatait ők is gondozzák
      PERMISSIONS.MORTALITY_VIEW,
      PERMISSIONS.MORTALITY_MANAGE,
      // az üzemeltetési napló sablonjai: a szerelő ezekből rögzít (S2); a sablonokat nem ő gondozza
      PERMISSIONS.OPERATIONS_LOG_VIEW,
      PERMISSIONS.OPERATIONS_LOG_RECORD,
    ],
    VIEWER: [...VIEW_PERMISSIONS, PERMISSIONS.MESSAGES_USE],

    /**
     * GÉPI ÁGENS, AMI CSAK TARTALMAT VISZ BE.
     *
     * A legszűkebb szerep, ami tartalmat tud létrehozni. A mérés, amiért létezik:
     * előtte a legszűkebb ilyen szerep a MANAGER volt, ami a rendszer 32 jogából
     * 25-öt ad -- köztük a rendelés, a pénzügy, a készlet és a vevők írását. Egy
     * gépi fiók, amit ember nem használ, túl tág jogkörrel NÉMA kockázat: senki
     * nem veszi észre, ha többet tesz a kelleténél.
     *
     * NINCS BENNE `CONTENT_APPROVE`, és ez a szerep egyetlen legfontosabb
     * tulajdonsága: egy ágens nem hagyhatja jóvá a saját vázlatát. Ezt a határt a
     * SZEREPNEK kell tartania, nem annak, hogy a hívó nem próbálja meg.
     *
     * A `CONTENT_VIEW` benne van, és ez tágabb, mint "a saját tételei": a
     * tartalom-nézetek olvasását engedi, nem csak a sajátokét. A saját-szűrés a
     * szerzői nézet tulajdonsága, nem a jogosultságé -- ezt itt kimondjuk, hogy
     * ne látszódjon szűkebbnek, mint amilyen.
     *
     * A `MEDIATAR_VIEW` 2026-12-14 óta benne van (Balázs, kártya fd0ef709): a
     * tartalomhoz a Mediatár képeit is látnia kell. CSAK a nézés: a
     * `MEDIATAR_TAG`, a `MEDIATAR_SHARE` és a `MEDIATAR_UPLOAD` nem. A
     * `MEDIATAR_VIEW` önmagában néhány írást is nyit (projekt létrehozása és
     * szerkesztése, kép csatolása egy rekordhoz, saját súgószöveg): ezek a
     * vezérlőkön ezzel az egy joggal állnak, és a csatolásnál a rekord
     * fajtájának joga is kell.
     */
    CONTENT_AGENT: [
      PERMISSIONS.CONTENT_VIEW,
      PERMISSIONS.CONTENT_MANAGE,
      PERMISSIONS.MEDIATAR_VIEW,
    ],

    /**
     * PARTNERHEZ KOTOTT SZERVIZES FIÓK.
     *
     * Ez nem a belso `SERVICE` szerep szukitese: azt a sajat kollegaink
     * hasznaljak, es a mukodesukhoz a dashboard, a feladatok, a partnerek es az
     * akvariumok is kellenek. A partner-fiók viszont csak a sajat hatokorbe eso
     * hibajegyeket, munkalapokat, eszkozoket es (2026-09-25-tol) akvariumokat
     * kezelheti. A hatar ezert itt, a jogoknal all; a menuk es a szerver
     * ugyanebből a jogokbol indulnak ki.
     *
     * Kulonosen nincs benne `partners.view`: egy partner-fióknak a sajat
     * cegén kivuli partnerek olvasasa sem megengedett.
     *
     * === AZ AQUARIUMS_VIEW/MANAGE FELVETELE, ÉS AMIT EZ ÖNMAGÁBAN NEM OLD MEG
     *     (Balázs döntése, 2026-09-25, Partner Portál Akváriumok terv) ===
     *
     * A jog megléte NEM elég a hatókörhöz -- az `aquariums.service.ts`
     * `visibilityFor()`-ja szűkíti a listát/adatlapot a hívó saját
     * ügyfelére és kiosztott helyszíneire (lásd `aquarium-visibility.ts`).
     * ÉS EZ A JOG TÖBBET ENGEDNE, MINT AMIT BALÁZS KÉRT: az `AQUARIUMS_MANAGE`
     * ugyanaz a jog gátolja az akvárium-szerkesztést, a berendezés- és a
     * karbantartó-kezelést is, amiket a portál mai köre NEM kér. Ezeket a
     * szolgáltatás-réteg `requireInternalWriter()`-rel zárja el partner-
     * hívóktól, ugyanúgy, mint a munkalap-létrehozást -- a jog tehát tágabb,
     * mint amit a partner ténylegesen elér.
     *
     * === AZ ESZKÖZ-AKVÁRIUM HOZZÁRENDELÉS SZÁNDÉKOSAN NINCS ITT (emlék 1843,
     *     1847) ===
     *
     * Balázs szó szerint: "akinek megvan a kulon jog, hozzarendel es levesz;
     * akinek nincs, csak latja" -- majd (1847, 2026-09-25 16:12 UTC) pontosan
     * megnevezte a mintát: a `MATERIAL_REQUEST_MARK_RECEIVED`-hez hasonló,
     * FELHASZNÁLÓNKÉNTI jelölő (`ServiceCapability`/`UserServiceCapability`,
     * lásd a Prisma séma és a `service-capabilities.ts` fejlécét), NEM
     * szerep-szintű jog. Ez a lista tehát SZÁNDÉKOSAN nem bővült
     * `AQUARIUM_ASSET_ASSIGN`-nal -- egy ilyen sor itt AZONNAL minden
     * `PARTNER_SERVICE` fióknak megnyitná a képességet, pontosan azt, amit
     * Balázs a "külön jog" kéréssel el akart kerülni. Az ellenőrzés helye a
     * `ServiceAssetsController`/`ServiceAssetsRepository`
     * `hasAquariumAssetAssignCapability()`-ja, a `SERVICE_MANAGE` mögötti,
     * MÁSODIK, finomabb rétegként -- ugyanaz a két-rétegű minta, mint a
     * `MaterialRequestsService.listPending()`-nél
     * (`requireInternalWriter` + `hasMarkReceivedCapability`).
     *
     * === A MEGRENDELŐLAP ÉS A TELJESÍTÉSI IGAZOLÁS OLVASÁSA/FELTÖLTÉSE
     *     UGYANEZT A KÉT JOGOT ÚJRAHASZNÁLJA (acrobot, msg_id 23868,
     *     2026-09-25 22:17 UTC) ===
     *
     * A portál olvasó végpontjai (`GET /service/maintenance-orders`,
     * `GET /service/completion-certificates`) `SERVICE_VIEW` alatt állnak, az
     * aláírt példány feltöltése `SERVICE_MANAGE` alatt -- UGYANAZ a két jog,
     * amit ez a szerep már hordoz a hibajegynél/munkalapnál/eszköznél. A
     * KIÁLLÍTÁS és a VISSZAVONÁS ITT SEM kerül a listára: azok a `partners/
     * maintenance-orders` és `partners/completion-certificates` `PARTNERS_
     * MANAGE`-es, belső végpontok maradnak, a portál felé nem nyílnak meg.
     * Az aláírt példány feltöltésének FINOM kapuja a `MAINTENANCE_ORDER_
     * UPLOAD_SIGNED`/`COMPLETION_CERTIFICATE_UPLOAD_SIGNED` felhasználónkénti
     * `ServiceCapability`, ugyanabban a két-rétegű mintában, mint az
     * `AQUARIUM_ASSET_ASSIGN`-nál.
     */
    PARTNER_SERVICE: [
      PERMISSIONS.SERVICE_VIEW,
      PERMISSIONS.SERVICE_MANAGE,
      PERMISSIONS.AQUARIUMS_VIEW,
      PERMISSIONS.AQUARIUMS_MANAGE,
      // az üzemeltetési napló partner-nézete (task os-uzemeltetesi-naplo, S5): a saját helyszínek bejegyzései és havi kimutatása, olvasva
      PERMISSIONS.OPERATIONS_LOG_PARTNER_VIEW,
    ],

    /**
     * GÉPI ÁGENS, AMI ESZKÖZ-TÖRZSADATOT IMPORTÁL.
     *
     * Kanban 8c77cf3e, Balázs döntése 2026-09-23: legyen gépi felhasználó az
     * importnak, ne a meglévő `SERVICE` szerep. A MÉRT KÜLÖNBSÉG, amiért nem
     * elég egy meglévő szerep: a `SERVICE` 7 jogot ad (dashboard, feladatok,
     * partnerek, eszközök, akváriumok), a betöltőnek ebből KETTŐ kell. A másik
     * öt (`DASHBOARD_VIEW`, `TASKS_VIEW`, `PARTNERS_VIEW`, `AQUARIUMS_VIEW`,
     * `AQUARIUMS_MANAGE`) csendben átmenne egy gépi fiókra, amit soha senki
     * nem venne észre -- ugyanaz a kockázat, amiért a `CONTENT_AGENT` sem a
     * `MANAGER`-ből lett szűkítve, hanem a hívásokból levezetve.
     *
     * A KÉT JOG, ÉS MELYIK HÍVÁS MIATT KELL (mérve, nem feltételezve -- a
     * betöltő négy hívását végigkövetve a saját kontrollereimben):
     *   - `SERVICE_VIEW`: HÁROM olvasó hívás miatt kell -- a
     *     GET /service/assets?search= (partnerkód-kihagyás és lánc-szülő
     *     keresés), a GET /worksheets/customers/:id/departments
     *     (helyszín-feloldás) és a GET /asset-categories (kategória-feloldás)
     *     mindegyike ezt a jogot várja el a saját `@RequirePermissions`
     *     dekorátorán.
     *   - `SERVICE_MANAGE`: az ÍRÓ hívás miatt -- a POST /service/assets
     *     (a tényleges létrehozás) ezt kéri.
     *
     * NINCS BENNE SEMMI MÁS: a betöltő nem olvas partnert, nem lát feladatot,
     * nem nyúl akváriumhoz -- egyiket sem hívja, tehát egyiket sem kapja meg.
     */
    ASSET_IMPORT_AGENT: [PERMISSIONS.SERVICE_VIEW, PERMISSIONS.SERVICE_MANAGE],

    /**
     * SUTYERÁK: csak az Üzenetek tagsága. Semmit nem olvas a saját jogán: az
     * átjárót mindig a kérdező dolgozó ASSISTANT_READONLY belépőjével hívjuk.
     */
    ASSISTANT: [PERMISSIONS.MESSAGES_USE],
  };

const BILLING_PERMISSIONS: readonly Permission[] = [
  PERMISSIONS.BILLING_VIEW,
  PERMISSIONS.BILLING_CREATE,
  PERMISSIONS.BILLING_ISSUE,
  PERMISSIONS.BILLING_RESEND,
];

/**
 * A SZÁMLA KIÁLLÍTÁSA A PÉNZÜGY ÍRÁSA NÉLKÜL, NÉV SZERINT (Balázs döntése,
 * 2026-10-08 09:43 UTC: "Az értékesítő szerepkör kapjon számlakiállítási
 * jogot."). A SALES nem kap `finance.manage`-et (az a teljes Pénzügy írása),
 * ezért a levezetés nem adná meg; itt a szerepkör a számlázás írási jogait
 * külön, kifejezetten kapja.
 *
 * A `billing.resend` is benne van, mert a kiállítás folyamata igényli: az
 * e-számla kiállítása és kiküldése egy lépés ("Kiállítás és kiküldés"), és a
 * gomb a kiküldés joga nélkül tiltva van (`billingEmailDelivery` = REQUIRED).
 *
 * Ez nem lazítja a szűrőt: a teljes listát kapó szerepkör továbbra is csak a
 * pénzügyi jogaiból jut számlázási joghoz, kivételt csak ez a lista ad.
 */
const ROLE_BILLING_GRANTS: Partial<Record<UserRole, readonly Permission[]>> = {
  SALES: [
    PERMISSIONS.BILLING_CREATE,
    PERMISSIONS.BILLING_ISSUE,
    PERMISSIONS.BILLING_RESEND,
  ],
};

/**
 * A SZÁMLÁZÁS JOGAI A PÉNZÜGYIEKBŐL, NEM KÉZI LISTÁBÓL: `billing.view` pontosan
 * annak jár, akinek `finance.view` van, a három írási jog pontosan annak, akinek
 * `finance.manage`. Egy szerepkör, ami a teljes listát kapja (OWNER), a
 * szűrésen át ugyanide jut; egy kézi felsorolás elcsúszhatna a pénzügyi jogoktól,
 * ez nem tud.
 */
function withBillingPermissions(
  permissions: readonly Permission[],
  grants: readonly Permission[] = [],
): readonly Permission[] {
  const base = permissions.filter(
    (permission) => !BILLING_PERMISSIONS.includes(permission),
  );
  const derived: Permission[] = [
    ...(base.includes(PERMISSIONS.FINANCE_VIEW)
      ? [PERMISSIONS.BILLING_VIEW]
      : []),
    ...(base.includes(PERMISSIONS.FINANCE_MANAGE)
      ? [
          PERMISSIONS.BILLING_CREATE,
          PERMISSIONS.BILLING_ISSUE,
          PERMISSIONS.BILLING_RESEND,
        ]
      : []),
  ];
  return [
    ...base,
    ...derived,
    ...grants.filter((grant) => !derived.includes(grant)),
  ];
}

export const ROLE_PERMISSIONS: Readonly<
  Record<UserRole, readonly Permission[]>
> = Object.fromEntries(
  Object.entries(BASE_ROLE_PERMISSIONS).map(([role, permissions]) => [
    role,
    withBillingPermissions(
      permissions,
      ROLE_BILLING_GRANTS[role as UserRole] ?? [],
    ),
  ]),
) as Record<UserRole, readonly Permission[]>;

export interface AuthenticatedUser {
  id: string;
  email: string;
  /** The official, full name. Documents use this one. */
  displayName: string;
  /** What the team calls them; see `personDisplayName`. */
  nickname?: string | null;
  role: UserRole;
  avatarUrl?: string | null;
  /**
   * Which customer this account acts on behalf of, or `null` for our own
   * colleagues.
   *
   * REQUIRED, NOT OPTIONAL, and that is the point of the field. An optional
   * one would default to `undefined` at every construction site that forgot
   * it, and `undefined` reads as "no partner" - which is exactly the value
   * that means "an internal colleague who may see everything". A forgotten
   * field would therefore widen access silently. Required, the compiler
   * lists every place that builds an authenticated user and makes each one
   * state the membership out loud.
   */
  customerId: string | null;
  /** Which service partner this account acts on behalf of. See `customerId`. */
  supplierId: string | null;
  /**
   * THE ACCOUNT'S OWN, COMPUTED PERMISSIONS: its role's template, plus (once
   * they exist) its personal exceptions (Balázs, 2026-10-06: role template +
   * per-user exceptions). The server fills it when it resolves the session
   * (`auth-user-resolver.ts`), and `/auth/me` hands it to the clients.
   *
   * OPTIONAL FOR NOW, AND ONLY WHILE IT EQUALS THE TEMPLATE: a missing list
   * reads as the role's template (`effectivePermissions`), which is today's
   * behaviour exactly. The moment an exception can narrow a template, a
   * missing list would ignore that narrowing, so the step that stores
   * exceptions must make every construction site fill it.
   */
  permissions?: readonly Permission[];
  /**
   * THE THEME THE PERSON CHOSE, saved on the account (Balázs, 2026-11-09: the phone's browser forgot it every time).
   * `null`: not chosen yet, the browser's own setting decides. Optional: an older server leaves it out, which reads
   * the same as `null`.
   */
  themePreference?: ThemePreference | null;
}

/** A person's theme: light, dark, or the device's own mode. */
export type ThemePreference = "light" | "dark" | "system";

export const THEME_PREFERENCES = ["light", "dark", "system"] as const;

/**
 * WHOSE PERMISSIONS ARE ASKED ABOUT: a role (its template) and, when known, the
 * account's own computed list. Every user-shaped value fits; a bare role does
 * not, on purpose (see `roleTemplateHasPermission`).
 */
export interface PermissionSubject {
  role: UserRole;
  permissions?: readonly Permission[];
}

/**
 * Who an authenticated account belongs to.
 *
 * A discriminated value rather than the two raw columns, because the reader
 * always wants the same thing: one partner, or none. The "both are set" state
 * is unrepresentable here, so no caller has to decide what it would mean.
 */
export type PartnerMembership =
  | { kind: "internal" }
  | { kind: "customer"; customerId: string }
  | { kind: "supplier"; supplierId: string }
  /**
   * Both columns are filled. The database forbids this
   * (`User_at_most_one_partner_check`), so reaching it means the constraint
   * is gone or the value never came from the database. NOT collapsed into
   * `internal`: that would turn a broken row into the widest possible access.
   */
  | { kind: "ambiguous" };

/**
 * Reads the membership off an authenticated user.
 *
 * This is NOT the authorisation filter - it answers "who is this account",
 * not "what may it see". The filter is a separate step and lives in the
 * repository layer; keeping the two apart is what lets this one be tested
 * without a database.
 */
export function partnerMembership(
  user: Pick<AuthenticatedUser, "customerId" | "supplierId">,
): PartnerMembership {
  /**
   * PRESENCE, not truthiness, and the difference points one way only.
   *
   * An empty string cannot name a partner - the foreign key would refuse it -
   * but the type allows one, and `if (user.customerId)` would read it as
   * absent, i.e. as one of our own colleagues, i.e. as the widest access
   * there is. Treated as present it becomes a membership that matches no
   * partner, so a filter built from it returns nothing. Both readings are
   * wrong about the value; only one of them is wrong in the safe direction.
   *
   * `undefined` is normalised to `null` first: the declared type does not
   * allow it, but a value crossing a JSON boundary or arriving from
   * untyped code can still carry it, and absent really does mean absent.
   */
  const customerId = user.customerId ?? null;
  const supplierId = user.supplierId ?? null;

  if (customerId !== null && supplierId !== null) return { kind: "ambiguous" };
  if (customerId !== null) return { kind: "customer", customerId };
  if (supplierId !== null) return { kind: "supplier", supplierId };
  return { kind: "internal" };
}

/**
 * A `GET /auth/me` VALASZA: a felhasznalo, PLUSZ a menuje, PLUSZ a
 * munkamenet aktualis lejarata.
 *
 * KULON TIPUS, ES NEM AZ `AuthenticatedUser` BOVITESE. A menu nem a
 * felhasznalo tulajdonsaga, hanem azt irja le, mit LAT -- es az
 * `AuthenticatedUser` sok helyen all (munkamenet, kereshez csatolt kero, teszt-
 * fixturak). Ha a mezo oda kerulne, minden ilyen helyen ki kellene tolteni,
 * holott a legtobbnek semmi koze a menuhoz.
 *
 * `expiresAt` UGYANEZEN AZ ALAPON KULON MEZO, NEM AZ `AuthenticatedUser`
 * RESZE -- Balazs kerese (2026-09-24 08:37, mobil szal): a csuszo
 * munkamenet-lejarat (`AuthGuard`, `SessionRepository.findActive`) csak
 * ott adhatja vissza a HOSSZABBITAS UTANI erteket, ahol a hivas a MEGLEVO
 * sessiont oldja fel, es ez pontosan ez a vegpont -- a mobil kliens
 * (`restoreSession`, hidegindulaskor) ezzel irja felul a helyben tarolt
 * `expiresAt`-et, mert kulonben a szerver oldali csuszasnak semmi
 * lathato hatasa nem lenne a telefonon (lasd docs/AUTHENTICATION.md).
 * OPCIONALIS: egy regebbi API-telepites nem kuldi, es a hianya NEM azt
 * jelenti, hogy a session lejart -- csak azt, hogy a hivo a MEGLEVO
 * helyi erteket tartsa meg.
 */
export interface CurrentUserResponse extends AuthenticatedUser {
  navigation: NavigationEntryView[];
  expiresAt?: string;
}

export interface Session {
  id: string;
  user: AuthenticatedUser;
  expiresAt: string;
  token?: string;
  /**
   * The menu the server served with the session (`/auth/me`), kept by the
   * web client so switch-gated entries follow the server's decision
   * (`servedNavigationFeatures`). Optional: the server's own session objects
   * do not carry it, and a missing menu means every switch is off.
   */
  navigation?: readonly NavigationEntryView[];
}

/**
 * WHAT A ROLE'S TEMPLATE GIVES, AND NOTHING ELSE.
 *
 * A SEPARATE NAME FROM `hasPermission`, and that is the point of the split
 * (2026-10-06, the first step towards per-user exceptions). Until then one
 * function took a user OR a bare role, and the two answered the same
 * question. With exceptions they no longer do: a role says what its holders
 * get by default, a user says what this one person may do. Asking about a
 * person through their role would silently ignore their exceptions, so a
 * bare role now only fits here, where the question really is the template.
 */
export function roleTemplateHasPermission(
  role: UserRole,
  permission: Permission,
): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** The roles whose template carries this permission. */
export function rolesWithPermission(
  permission: Permission,
  roles: readonly UserRole[] = USER_ROLES,
): UserRole[] {
  return roles.filter((role) => roleTemplateHasPermission(role, permission));
}

/**
 * THE ACCOUNT'S PERMISSIONS: its own computed list when the server sent one,
 * otherwise its role's template. Today the two are always equal.
 */
export function effectivePermissions(
  subject: PermissionSubject,
): readonly Permission[] {
  return subject.permissions ?? ROLE_PERMISSIONS[subject.role];
}

export function hasPermission(
  subject: PermissionSubject,
  permission: Permission,
): boolean {
  return effectivePermissions(subject).includes(permission);
}

export function hasAnyPermission(
  subject: PermissionSubject,
  permissions: readonly Permission[],
): boolean {
  return permissions.some((permission) => hasPermission(subject, permission));
}

export function hasAllPermissions(
  subject: PermissionSubject,
  permissions: readonly Permission[],
): boolean {
  return permissions.every((permission) => hasPermission(subject, permission));
}
