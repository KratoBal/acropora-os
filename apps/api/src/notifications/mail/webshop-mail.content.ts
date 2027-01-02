/**
 * THE WEBSHOP MAILS' DEFAULT TEXT, AND THEIR FRAME.
 *
 * The wording is the webshop's own, moved here word for word from commerce
 * `apps/backend/src/workflows/utils/webshop-mail/*` (measured at 089a1e2), so
 * that "Alapértelmezett" shows what customers get today. What changes is
 * only the look of the EDITABLE part: the orange top line and the 26px title
 * become the OS editor's bold paragraph and heading, because the shared
 * sanitizer keeps no `style` in edited text. The styled parts (the item
 * list, the amount box, the carrier box with its logo) are blocks and keep
 * their look (`webshop-mail.ts` in `@acropora/types`).
 *
 * Each default is HTML in the editor's own stored form (variables as
 * `<span data-variable>`), so loading it into the editor changes nothing.
 */
import { richHtmlToText } from "@acropora/rich-text";
import {
  MAIL_TEMPLATE_VARIABLES,
  SHOP_CONTACT,
  WEBSHOP_ENGLISH_KEY_SUFFIX,
  WEBSHOP_MAIL_KEYS,
} from "@acropora/types";

const v = (name: string) => `<span data-variable="${name}">{{${name}}}</span>`;
const own = (name: string) => `<p>${v(name)}</p>`;

/**
 * THE WORDS AROUND THE TEXT, PER LANGUAGE. Hungarian is the default of every
 * helper below, so the Hungarian mails are exactly what they were; the English
 * twins (`<KEY>_EN`, card d5c6befd) pass `EN`.
 */
interface Copy {
  readonly order: string;
  readonly contact: string;
  readonly pay: string;
}
const HU: Copy = {
  order: "Rendelés",
  contact: `<p>Kérdésed van? Írj nekünk: ${SHOP_CONTACT}</p>`,
  pay: "Fizetés",
};
const EN: Copy = {
  order: "Order",
  contact: `<p>Any questions? Write to us: ${SHOP_CONTACT}</p>`,
  pay: "Pay",
};

const top = (eyebrow: string, title: string, orders: string, copy: Copy = HU) =>
  `<p><strong>${eyebrow}</strong></p><h2>${title}</h2><p>${copy.order}: ${orders}</p>`;
const contact = HU.contact;

const LINK_NAMES = MAIL_TEMPLATE_VARIABLES.filter((x) => x.kind === "link").map(
  (x) => x.name,
);

export interface WebshopDefaultTemplate {
  readonly subject: string;
  /** The text form, made from the HTML the same way a save makes it. */
  readonly body: string;
  readonly bodyHtml: string;
}

const status = (
  eyebrow: string,
  title: string,
  subject: string,
  lead: readonly string[],
  due: boolean,
  copy: Copy = HU,
  refunds = false,
) => ({
  subject,
  bodyHtml: [
    top(eyebrow, title, `#${v("rendeles_szam")}`, copy),
    ...lead.map((line) => `<p>${line}</p>`),
    ...(due ? [own("fizetendo_doboz")] : []),
    ...(refunds ? [own("visszajaro_osszegek")] : []),
    own("rendeles_tetelek"),
    copy.contact,
  ].join(""),
});

const paymentLink = (
  eyebrow: string,
  title: string,
  subject: string,
  copy: Copy = HU,
) => ({
  subject,
  bodyHtml: [
    top(eyebrow, title, v("rendeles_szamok"), copy),
    copy === EN
      ? "<p>Your order is ready. You can pay now with the button below; we ship the parcel after payment.</p>"
      : "<p>A rendelésed készen áll. Most fizetheted ki a lenti gombbal; a csomagot a fizetés után indítjuk.</p>",
    own("bolti_rendeles_mondat"),
    copy === EN
      ? `<p>The link is valid until ${v("link_lejarat")}. If no payment arrives by then, we will close the order.</p>`
      : `<p>A link ${v("link_lejarat")} végéig érvényes. Ha addig nem érkezik fizetés, a rendelést lezárjuk.</p>`,
    own("fizetendo_doboz"),
    `<p data-cta=""><a href="{{fizetesi_link}}">${copy.pay}</a></p>`,
    own("rendeles_tetelek"),
    copy.contact,
  ].join(""),
});

const RAW: Readonly<
  Record<
    (typeof WEBSHOP_MAIL_KEYS)[keyof typeof WEBSHOP_MAIL_KEYS],
    { subject: string; bodyHtml: string }
  >
> = {
  WEBSHOP_ORDER_PLACED: {
    subject: "Rendelésed visszaigazolása ({{rendeles_szamok}})",
    bodyHtml: [
      // Balázs's UNAS order text (2026-12-17, text 5), word for word; its tail (the contract sentence) closes the mail below
      own("koszontes"),
      // the tail about packing is a variable: a gift-card order is not packed (card 125456f5)
      `<p>A rendelésed megérkezett. Ez nem tréfa, hisz hivatalosan is bekerült a rendszerünkbe${v("feldolgozas_mondat")}.</p>`,
      `<p>${v("varakozas_mondat")}</p>`,
      `<p>Köszönjük, hogy nálunk vásároltál! ${v("vegyes_kosar_mondat")}</p>`,
      own("rendeles_tetelek"),
      // a company purchase: the company and its tax number; empty (and no paragraph) for a private one (A15)
      own("ceg_mondat"),
      own("kovetkezo_lepes"),
      // V2.6: empty (and no paragraph) until the kind's guide is in `webshop-acclimation.ts`
      own("akklimatizacio"),
      // the guest order page's address; empty (and no paragraph) when the shop sends none
      own("rendeles_megtekintes_mondat"),
      // the shop's ASZF and privacy-notice pages; empty (and no paragraph) when the shop sends no addresses (its Fogyasztóbarát switch is off)
      own("jogi_linkek_mondat"),
      "<p>Ez egy automata visszaigazolás a megrendelés leadásáról, nem jelenti a szerződés létrejöttét.</p>",
    ].join(""),
  },
  WEBSHOP_ORDER_CONFIRMED: status(
    "RENDELÉS VISSZAIGAZOLVA",
    "Visszaigazoltuk a rendelésedet",
    "Visszaigazoltuk a rendelésedet (#{{rendeles_szam}})",
    [
      `A rendelésedet átnéztük és visszaigazoltuk. ${v("visszaigazolas_mondat")}`,
    ],
    false,
  ),
  WEBSHOP_ORDER_OUT_FOR_DELIVERY: status(
    "ÚTON VAN",
    "Úton van a rendelésed",
    "Úton van a rendelésed (#{{rendeles_szam}})",
    [
      "A rendelésedet átadtuk a szállítónak.",
      `Szállítási mód: ${v("szallitasi_mod")}`,
    ],
    true,
  ),
  WEBSHOP_ORDER_READY_FOR_PICKUP: status(
    "ÁTVEHETŐ",
    "Átveheted a rendelésedet",
    "Átvehető a rendelésed (#{{rendeles_szam}})",
    [
      "A rendelésed elkészült, átveheted.",
      `Átvétel: ${v("szallitasi_mod")}`,
      v("atvetel_helye_mondat"),
    ],
    true,
  ),
  WEBSHOP_ORDER_CLOSED: status(
    "RENDELÉS LEZÁRVA",
    "Köszönjük a vásárlást!",
    "Köszönjük a vásárlást (#{{rendeles_szam}})",
    ["A rendelésedet lezártuk. Köszönjük, hogy nálunk vásároltál!"],
    false,
  ),
  WEBSHOP_ORDER_STOCKING: status(
    "FELDOLGOZÁS ALATT",
    "A rendelésed egy lépéssel közelebb került",
    "Egy lépéssel közelebb a rendelésed (#{{rendeles_szam}})",
    [
      // Balázs's UNAS status text (2026-12-17, text 6), word for word, the typo included: it is on his list
      "Igen, jól olvastad!",
      "A rendelésed egy lépéssel közelebb közelebb került hozzád! Gőzerővel dolgozunk, hogy mihamarabb megkapd a szuper termékeket, amiket választottál.",
    ],
    false,
  ),
  WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY: status(
    "RENDELÉS LEZÁRVA",
    "A rendelésedet nem tudtuk teljesíteni",
    "A rendelésedet nem tudtuk teljesíteni (#{{rendeles_szam}})",
    [
      // ours, a proposal (Balázs's status text does not fit a closed order: "one step closer" would be untrue); he approves it
      "A rendelésedet sajnos nem tudtuk teljesíteni, ezért lezártuk.",
    ],
    false,
    HU,
    true,
  ),
  WEBSHOP_ORDER_SHIPPED: {
    subject: "Feladtuk a csomagodat (#{{rendeles_szam}})",
    bodyHtml: [
      top("CSOMAG FELADVA", "Feladtuk a csomagodat", `#${v("rendeles_szam")}`),
      "<p>A csomagodat átadtuk a szállítónak. Az alábbi adatokkal tudod követni.</p>",
      own("szallitas_doboz"),
      own("fizetendo_doboz"),
      own("csomag_tartalma"),
      own("hasznalati_utmutato"),
      contact,
    ].join(""),
  },
  WEBSHOP_ORDER_SPLIT: {
    subject: "Két részben érkezik a rendelésed ({{rendeles_szamok}})",
    bodyHtml: [
      top(
        "RENDELÉS KÉT RÉSZBEN",
        "Két részben érkezik a rendelésed",
        v("rendeles_szamok"),
      ),
      `<p>A rendelésed néhány tétele még nem érkezett meg hozzánk. Hogy a többire ne kelljen várnod, a rendelést két részre bontottuk: amit már tudunk, elindítjuk, a többit a ${v("masodik_resz_szam")} rendelésben küldjük, amint megérkezik. A második rész szállításáért nem fizetsz.</p>`,
      own("reszek_fizetese_mondat"),
      own("rendeles_tetelek"),
      contact,
    ].join(""),
  },
  WEBSHOP_PROBLEM_REPORT_RECEIVED: {
    subject: "Megkaptuk a bejelentésedet ({{ugy_azonosito}})",
    bodyHtml: [
      `<p>Köszönjük, megkaptuk a bejelentésedet a #${v("rendeles_szam")} rendelésről.</p>`,
      `<p>Az ügy azonosítója: ${v("ugy_azonosito")}.</p>`,
      "<p>Kollégánk hamarosan jelentkezik.</p>",
    ].join(""),
  },
  /*
    A VAZLAT (Balazs dontesere var, Eldontendo lista 3. pont, 2026-11-09): a beerkezes visszaigazolasa tartos
    adathordozon (45/2014. Korm. rendelet 22. §), ezert csak a tenyek allnak benne: a rendeles, a nyilatkozat
    azonositoja, neve es napja. Nincs hatarido, nincs kimenet-igeret (visszaterites, csere), nincs torvenyi mondat:
    ezek a tulajdonos es a jogasz szavai. A vegleges szoveget a sablon-szerkeszto adja (a mentett szoveg elobb all).
  */
  WEBSHOP_WITHDRAWAL_RECEIVED: {
    subject:
      "Megkaptuk az elállási nyilatkozatodat ({{nyilatkozat_azonosito}})",
    bodyHtml: [
      `<p>Megkaptuk az elállási nyilatkozatodat a #${v("rendeles_szam")} rendelésről.</p>`,
      own("nyilatkozat_tetelek"),
      `<p>A nyilatkozat azonosítója: ${v("nyilatkozat_azonosito")}. A nyilatkozatot ${v("nyilatkozat_neve")} nevével adták le, ${v("nyilatkozat_idopont")} napján érkezett meg.</p>`,
      "<p>A további teendőkről a csapatunk jelentkezik.</p>",
    ].join(""),
  },
  WEBSHOP_NEWSLETTER_CONFIRM: {
    subject: "Erősítsd meg a feliratkozásodat a hírlevelünkre",
    // Balázs's UNAS text (2026-12-17, text 9), word for word; the two links are the shop's (the confirmation and the one-click leaving)
    bodyHtml: [
      "<p>Most már te is a VIP listánkon vagy! Köszönjük, hogy beléptél a legjobb ajánlatok, újdonságok és a különleges meglepetések világába.</p>",
      "<p>Ha nem szeretnél lemaradni a legfrissebb hírekről, csak tartsd a szemed a postafiókodon, mi megígérjük, hogy csak különleges alkalmakkor fogunk értesíteni.</p>",
      `<p data-cta=""><a href="{{hirlevel_megerosito_link}}">A feliratkozás megerősítéséhez kattints IDE »</a></p>`,
      `<p>A link ${v("megerosites_lejarat")} végéig működik. Ha nem te iratkoztál fel, nincs teendőd: megerősítés nélkül a címedre nem megy hírlevél.</p>`,
      `<p>A hírlevélről leiratkozni pedig <a href="{{hirlevel_leiratkozo_link}}">IDE kattintva »</a> tudsz. Ezt a későbbiekben is bármikor megteheted.</p>`,
    ].join(""),
  },
  WEBSHOP_UNAS_CLOSING: {
    subject: "Új helyre költözik az Acropora webáruháza",
    bodyHtml: [
      `<p>Az Acropora webáruháza új rendszerre költözik, a régi bolt megszűnik. A régi bolt megszűnésének napja: ${v("regi_bolt_megszunik")}. A fiókodat és a címeidet áthozzuk az új webáruházba. A régi webáruház rendelései az újban nem látszanak, a kuponjai és ajándékkártyái ott nem használhatók.</p>`,
      `<p data-cta=""><a href="{{uj_bolt_link}}">Az új webáruház</a></p>`,
      "<p>Az első belépéskor a régi jelszavad az új webáruházban is működik, és ott el is mentjük, nincs más teendőd. Ha nem emlékszel rá, az „Elfelejtett jelszó” oldalon kérhetsz újat:</p>",
      `<p><a href="{{elfelejtett_jelszo_link}}">Elfelejtett jelszó</a></p>`,
      contact,
    ].join(""),
  },
  WEBSHOP_UNAS_PASSWORD_SETUP: {
    subject: "Állíts be jelszót az Acropora webáruházában",
    bodyHtml: [
      "<p>Az Acropora webáruháza új rendszerre költözött. A fiókodat és a címeidet áthoztuk, de az új webáruházba még nem léptél be, a régi jelszavad pedig már nem működik.</p>",
      `<p data-cta=""><a href="{{elfelejtett_jelszo_link}}">Jelszó beállítása</a></p>`,
      "<p>Az „Elfelejtett jelszó” oldalon add meg az e-mail-címedet, és küldünk egy linket, amellyel új jelszót állíthatsz be. Utána be tudsz lépni:</p>",
      `<p><a href="{{uj_bolt_link}}">Az új webáruház</a></p>`,
      contact,
    ].join(""),
  },
  WEBSHOP_PAYMENT_SUCCEEDED: {
    subject: "Sikeres fizetés (#{{rendeles_szam}})",
    bodyHtml: [
      `<p>Köszönjük, a fizetésed megérkezett! ${v("fizetes_utan_mondat")} Köszönjük, hogy minket választottál!</p>`,
      `<p>Rendelésszám: #${v("rendeles_szam")} · fizetett összeg: ${v("fizetett_osszeg")}</p>`,
    ].join(""),
  },
  WEBSHOP_PAYMENT_FAILED: {
    subject: "Nem sikerült a fizetés, próbáld újra",
    bodyHtml: [
      "<p>Ne aggódj, a világ nem dől össze, csak egy kis technikai malőr történt! Lehet, hogy a kártyád épp szünetel vagy a rendszer egy pillanatra pihenőt tartott. Próbáld meg újra, hisz a kedvenc termékeid még mindig várnak rád!</p>",
      `<p data-cta=""><a href="{{fizetes_ujra_link}}">Fizetés újrapróbálása</a></p>`,
    ].join(""),
  },
  WEBSHOP_CUSTOMER_REGISTERED: {
    subject: "Üdvözlünk az Acropora tengeri akvarisztikánál!",
    // Balázs's UNAS registration text (2026-12-17, text 1); the greeting carries the name ("Kedves Márta!"), so a nameless account never reads ", üdvözlünk"
    bodyHtml: [
      `<p>${v("koszontes")} Üdvözlünk az Acropora tengeri akvarisztikánál!</p>`,
      "<p>Most már hivatalosan is tagja lettél az ország egyik legnagyobb és legprofibb tengeri akvarisztika vásárlói közösségének! A regisztrációd sikeres, mostantól semmi nem állhat a kedvenc termékeid útjába - a legújabb akciók és ajánlatok egyetlen kattintásra vannak tőled.</p>",
      "<p>Az adatok a következők:</p>",
      own("ugyfel_adatok"),
      // empty (and no paragraph) when no bonus was credited
      own("regisztracios_pont_mondat"),
      "<p>Kezdődhet a gyűjtögetés!</p>",
    ].join(""),
  },
  WEBSHOP_CUSTOMER_UPDATED: {
    subject: "Az adataid frissültek",
    // Balázs's UNAS data change text (2026-12-17, text 2), word for word; its mix of informal and formal address is on his list
    bodyHtml: [
      own("koszontes"),
      "<p>Úgy tűnik, egy kis frissítésre volt szükség, de most már minden rendben van! Az adataid újra csúcsformában vannak:</p>",
      own("ugyfel_adatok"),
      "<p>Ha bármi más változás történne, ne habozzon jelezni - mi itt vagyunk, hogy segíthessünk!</p>",
    ].join(""),
  },
  WEBSHOP_PASSWORD_CHANGED: {
    subject: "Megváltozott a jelszavad",
    // ours, a proposal (there is no UNAS text for it); Balázs approves
    bodyHtml: [
      "<p>A fiókodhoz tartozó jelszó megváltozott.</p>",
      "<p>Ha te állítottad be, nincs teendőd.</p>",
      `<p>Ha nem te voltál, állíts be új jelszót itt: <a href="{{elfelejtett_jelszo_link}}">Elfelejtett jelszó</a>.</p>`,
    ].join(""),
  },
  WEBSHOP_CUSTOMER_DELETED: {
    subject: "Töröltük a vásárlói fiókodat",
    // Balázs's UNAS text 4 (2026-12-17); his [service_link] is left out: the account it pointed to no longer exists, and the footer carries the shop
    bodyHtml: [
      own("tisztelt_koszontes"),
      "<p>Töröltük felhasználói fiókját az Acropora áruházból.</p>",
    ].join(""),
  },
  WEBSHOP_NEWSLETTER_UNSUBSCRIBED: {
    subject: "Leiratkoztál a hírlevelünkről",
    // Balázs's UNAS text (2026-12-17, text 10): his "A leiratkozás megerősítéséhez kattintson IDE" line is left out on purpose (acrobot): the leaving is one click here
    bodyHtml: [
      "<p>Tisztelt Látogató!</p>",
      "<p>Leiratkozott hírlevelünkről.</p>",
    ].join(""),
  },
  WEBSHOP_PASSWORD_RESET: {
    subject: "Új jelszó beállítása",
    bodyHtml: [
      "<p>Új jelszót kértél az Acropora webshop fiókodhoz.</p>",
      `<p data-cta=""><a href="{{jelszo_visszaallito_link}}">Új jelszó beállítása</a></p>`,
      `<p>A link egyszer használható, és ${v("jelszo_link_ervenyesseg")} múlva lejár. Ha lejárt, kérj újat az „Elfelejtett jelszó” oldalon.</p>`,
      "<p>Ha nem te kérted, nincs teendőd: a jelszavad addig nem változik, amíg a fenti linken új jelszót nem adsz meg.</p>",
    ].join(""),
  },
  WEBSHOP_GOOGLE_LINK_CONFIRM: {
    subject: "Erősítsd meg a Google-belépést",
    bodyHtml: [
      "<p>Google-fiókkal léptél be az Acropora webshopba. Ehhez az e-mail-címhez már van fiókod, ezért összekapcsolás előtt megerősítést kérünk.</p>",
      `<p data-cta=""><a href="{{google_megerosito_link}}">Google-fiók összekapcsolása</a></p>`,
      `<p>A link ${v("google_link_ervenyesseg")} múlva lejár. Ha lejárt, lépj be újra Google-fiókkal, és új levelet küldünk.</p>`,
      "<p>Ha nem te próbáltál belépni, ne kattints a linkre: a fiókod változatlan marad.</p>",
    ].join(""),
  },
  WEBSHOP_ADDRESS_CONFIRM: {
    subject: "Erősítsd meg az e-mail-címedet",
    bodyHtml: [
      "<p>Ezzel az e-mail-címmel fiókot nyitottak az Acropora webáruházában. Ha te voltál, erősítsd meg, hogy a cím a tiéd. A hűségpontjaidat a megerősítés után írjuk jóvá.</p>",
      `<p data-cta=""><a href="{{cim_megerosito_link}}">E-mail-cím megerősítése</a></p>`,
      `<p>A link ${v("cim_link_ervenyesseg")} múlva lejár, és a fiókodba belépve működik. Ha lejárt, a fiókodban kérhetsz újat.</p>`,
      "<p>Ha nem te nyitottad a fiókot, ne kattints a linkre. Nincs más teendőd.</p>",
      contact,
    ].join(""),
  },
  WEBSHOP_GOOGLE_LINKED: {
    subject: "Google-belépés kapcsolódott a fiókodhoz",
    bodyHtml: [
      "<p>A fiókodhoz Google-belépés kapcsolódott: mostantól Google-fiókkal is beléphetsz az Acropora webshopba.</p>",
      own("google_jelszo_mondat"),
      "<p>Ha nem te kapcsoltad össze, írj nekünk erre a levélre válaszolva.</p>",
    ].join(""),
  },
  WEBSHOP_STOCK_ALERT_CONFIRM: {
    subject: "Erősítsd meg az értesítéskérésedet",
    bodyHtml: [
      `<p>Értesítést kértél tőlünk, ha újra kapható ez: <strong>${v("ertesites_targya")}</strong>.</p>`,
      "<p>A kérésed akkor él, ha megerősíted a lenti gombbal. Amíg ez nem történik meg, nem írunk erről.</p>",
      `<p data-cta=""><a href="{{ertesites_megerosito_link}}">Értesítéskérés megerősítése</a></p>`,
      `<p>Megerősítés után egyetlen levelet küldünk, amikor ez újra kapható lesz. A link ${v("megerosites_lejarat")} végéig működik. Ha nem te kérted, nincs teendőd: megerősítés nélkül erről nem kapsz levelet.</p>`,
      `<p>Nem kérsz több értesítést erről? <a href="{{ertesites_leiratkozo_link}}">Leiratkozás</a> (egy kattintás, bejelentkezés nélkül).</p>`,
    ].join(""),
  },
  WEBSHOP_STOCK_ALERT_ARRIVAL: {
    subject: "Újra kapható: {{ertesites_targya}}",
    bodyHtml: [
      `<p>Értesítést kértél tőlünk, ha újra kapható ez: <strong>${v("ertesites_targya")}</strong>. Most kapható:</p>`,
      `<p><strong>${v("ertesites_termek_neve")}</strong></p>`,
      `<p data-cta=""><a href="{{ertesites_termek_link}}">Megnézem</a></p>`,
      "<p>Azért kapod ezt a levelet, mert ezen az e-mail-címen értesítést kértél, és megerősítetted. Erről a kérésről többet nem írunk. Ha a következő darabról is tudni szeretnél, kérd újra a webshopban.</p>",
      `<p>Nem kérsz több értesítést erről? <a href="{{ertesites_leiratkozo_link}}">Leiratkozás</a> (egy kattintás, bejelentkezés nélkül).</p>`,
    ].join(""),
  },
  WEBSHOP_SHIPPING_DELAYED: {
    subject: "Csúszik a rendelésed szállítása (#{{rendeles_szam}})",
    bodyHtml: [
      top(
        "SZÁLLÍTÁSI CSÚSZÁS",
        "Csúszik a rendelésed szállítása",
        v("rendeles_szamok"),
      ),
      "<p>A rendelésedet a vártnál később tudjuk elküldeni, mert nem minden tétel érkezett még meg hozzánk.</p>",
      `<p>A kártyádat NEM terheltük meg. A rendeléskor zárolt összeget (${v("zarolt_osszeg")}) feloldottuk; hogy ez mikor látszik a számládon, az a bankodon múlik.</p>`,
      "<p>Amint a rendelésed készen áll, e-mailben küldünk egy fizetési linket. A csomagot a fizetés után indítjuk.</p>",
      own("bolti_rendeles_mondat"),
      own("rendeles_tetelek"),
      contact,
    ].join(""),
  },
  WEBSHOP_PAYMENT_LINK: paymentLink(
    "FIZETÉS",
    "Kifizetheted a rendelésedet",
    "Kifizetheted a rendelésedet (#{{rendeles_szam}})",
  ),
  WEBSHOP_PAYMENT_REMINDER: paymentLink(
    "EMLÉKEZTETŐ",
    "Még kifizetheted a rendelésedet",
    "Emlékeztető: még kifizetheted a rendelésedet (#{{rendeles_szam}})",
  ),
  WEBSHOP_REFUND: {
    subject: "Visszatérítés a #{{rendeles_szam}} rendelésedről",
    bodyHtml: [
      `<p>Visszatérítettünk ${v("visszaterites_osszege")} összeget ${v("kartya_megnevezes")} a #${v("rendeles_szam")} rendelésedről.</p>`,
      own("eddigi_visszaterites_mondat"),
      "<p>A jóváírás ideje a bankodtól függ.</p>",
    ].join(""),
  },
};

/**
 * THE ENGLISH DEFAULTS (card d5c6befd; wording: exchange-ready draft v1,
 * acrobot 41435: friendly and short, as the Hungarian is). Only the editable
 * part: the sentences and labels the code builds around it (payment lines,
 * block titles, the amount box) are the second step, and the LEGAL part of the
 * order confirmation stays the renderer's own, in Hungarian, until the English
 * documents exist (`webshop-legal.ts`; Balazs's question, acrobot 41439).
 */
const RAW_EN: typeof RAW = {
  WEBSHOP_ORDER_PLACED: {
    subject: "Your order confirmation ({{rendeles_szamok}})",
    bodyHtml: [
      own("koszontes"),
      `<p>We have received your order. This is no joke: it is officially in our system${v("feldolgozas_mondat")}.</p>`,
      `<p>${v("varakozas_mondat")}</p>`,
      `<p>Thank you for shopping with us! ${v("vegyes_kosar_mondat")}</p>`,
      own("rendeles_tetelek"),
      // a company purchase: the company and its tax number; empty (and no paragraph) for a private one (A15)
      own("ceg_mondat"),
      own("kovetkezo_lepes"),
      // V2.6: empty (and no paragraph) until the kind's guide is in `webshop-acclimation.ts`
      own("akklimatizacio"),
      // the guest order page's address; empty (and no paragraph) when the shop sends none
      own("rendeles_megtekintes_mondat"),
      // the shop's ASZF and privacy-notice pages; empty (and no paragraph) when the shop sends no addresses (its Fogyasztóbarát switch is off)
      own("jogi_linkek_mondat"),
      "<p>This is an automatic confirmation that the order was placed; it does not mean that the contract has been concluded.</p>",
    ].join(""),
  },
  WEBSHOP_ORDER_CONFIRMED: status(
    "ORDER CONFIRMED",
    "We have confirmed your order",
    "We have confirmed your order (#{{rendeles_szam}})",
    [
      `We have reviewed and confirmed your order. ${v("visszaigazolas_mondat")}`,
    ],
    false,
    EN,
  ),
  WEBSHOP_ORDER_OUT_FOR_DELIVERY: status(
    "OUT FOR DELIVERY",
    "Your order is on its way",
    "Your order is on its way (#{{rendeles_szam}})",
    [
      "We have handed your order to the carrier.",
      `Delivery method: ${v("szallitasi_mod")}`,
    ],
    true,
    EN,
  ),
  WEBSHOP_ORDER_READY_FOR_PICKUP: status(
    "READY FOR PICKUP",
    "Your order is ready for pickup",
    "Your order is ready for pickup (#{{rendeles_szam}})",
    [
      "Your order is ready, you can pick it up.",
      `Pickup: ${v("szallitasi_mod")}`,
      v("atvetel_helye_mondat"),
    ],
    true,
    EN,
  ),
  WEBSHOP_ORDER_CLOSED: status(
    "ORDER CLOSED",
    "Thank you for your purchase!",
    "Thank you for your purchase (#{{rendeles_szam}})",
    ["Your order is now closed. Thank you for shopping with us!"],
    false,
    EN,
  ),
  WEBSHOP_ORDER_STOCKING: status(
    "STOCKING",
    "Your order is a step closer",
    "Your order is a step closer (#{{rendeles_szam}})",
    [
      "Yes, you read that right!",
      "Your order has come a step closer to you! We are working at full steam so that you get the great products you chose as soon as possible.",
    ],
    false,
    EN,
  ),
  WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY: status(
    "ORDER CLOSED",
    "We could not fulfil your order",
    "We could not fulfil your order (#{{rendeles_szam}})",
    ["Unfortunately we could not fulfil your order, so we have closed it."],
    false,
    EN,
    true,
  ),
  WEBSHOP_ORDER_SHIPPED: {
    subject: "We have shipped your parcel (#{{rendeles_szam}})",
    bodyHtml: [
      top(
        "PARCEL SHIPPED",
        "We have shipped your parcel",
        `#${v("rendeles_szam")}`,
        EN,
      ),
      "<p>We have handed your parcel to the carrier. You can track it with the details below.</p>",
      own("szallitas_doboz"),
      own("fizetendo_doboz"),
      own("csomag_tartalma"),
      own("hasznalati_utmutato"),
      EN.contact,
    ].join(""),
  },
  WEBSHOP_ORDER_SPLIT: {
    subject: "Your order arrives in two parts ({{rendeles_szamok}})",
    bodyHtml: [
      top(
        "ORDER IN TWO PARTS",
        "Your order arrives in two parts",
        v("rendeles_szamok"),
        EN,
      ),
      `<p>Some items of your order have not reached us yet. So that you do not have to wait for the rest, we have split the order in two: we are sending what we already have, and the rest will follow in order ${v("masodik_resz_szam")} as soon as it arrives. You pay no delivery fee for the second part.</p>`,
      own("reszek_fizetese_mondat"),
      own("rendeles_tetelek"),
      EN.contact,
    ].join(""),
  },
  WEBSHOP_PROBLEM_REPORT_RECEIVED: {
    subject: "We have received your report ({{ugy_azonosito}})",
    bodyHtml: [
      `<p>Thank you, we have received your report about order #${v("rendeles_szam")}.</p>`,
      `<p>The case reference is ${v("ugy_azonosito")}.</p>`,
      "<p>A colleague will be in touch shortly.</p>",
    ].join(""),
  },
  WEBSHOP_WITHDRAWAL_RECEIVED: {
    subject:
      "We have received your withdrawal declaration ({{nyilatkozat_azonosito}})",
    bodyHtml: [
      `<p>We have received your withdrawal declaration about order #${v("rendeles_szam")}.</p>`,
      own("nyilatkozat_tetelek"),
      `<p>The declaration's reference is ${v("nyilatkozat_azonosito")}. It was made in the name of ${v("nyilatkozat_neve")} and reached us on ${v("nyilatkozat_idopont")}.</p>`,
      "<p>Our team will get in touch about what follows.</p>",
    ].join(""),
  },
  WEBSHOP_NEWSLETTER_CONFIRM: {
    subject: "Confirm your subscription to our newsletter",
    bodyHtml: [
      "<p>You are now on our VIP list too! Thank you for joining the world of the best offers, news and special surprises.</p>",
      "<p>If you do not want to miss the latest news, just keep an eye on your inbox; we promise to write only on special occasions.</p>",
      `<p data-cta=""><a href="{{hirlevel_megerosito_link}}">Click HERE to confirm your subscription »</a></p>`,
      `<p>The link works until ${v("megerosites_lejarat")}. If you did not subscribe, there is nothing to do: without a confirmation, no newsletter goes to your address.</p>`,
      `<p>You can unsubscribe by <a href="{{hirlevel_leiratkozo_link}}">clicking HERE »</a>. You can do this at any time later too.</p>`,
    ].join(""),
  },
  WEBSHOP_UNAS_CLOSING: {
    subject: "The Acropora webshop is moving",
    bodyHtml: [
      `<p>The Acropora webshop is moving to a new system, and the old shop closes on ${v("regi_bolt_megszunik")}. We bring your account and your addresses over to the new webshop. Your orders from the old shop will not show in the new one, and its coupons and gift cards cannot be used there.</p>`,
      `<p data-cta=""><a href="{{uj_bolt_link}}">The new webshop</a></p>`,
      '<p>At your first sign-in your old password works in the new webshop too, and we save it there: there is nothing else to do. If you do not remember it, ask for a new one on the "Forgot password" page:</p>',
      `<p><a href="{{elfelejtett_jelszo_link}}">Forgot password</a></p>`,
      EN.contact,
    ].join(""),
  },
  WEBSHOP_UNAS_PASSWORD_SETUP: {
    subject: "Set your password at the Acropora webshop",
    bodyHtml: [
      "<p>The Acropora webshop has moved to a new system. We brought your account and your addresses over, but you have not signed in to the new webshop yet, and your old password no longer works there.</p>",
      `<p data-cta=""><a href="{{elfelejtett_jelszo_link}}">Set your password</a></p>`,
      '<p>On the "Forgot password" page, give your e-mail address and we will send you a link to set a new password. Then you can sign in:</p>',
      `<p><a href="{{uj_bolt_link}}">The new webshop</a></p>`,
      EN.contact,
    ].join(""),
  },
  WEBSHOP_PAYMENT_SUCCEEDED: {
    subject: "Payment successful (#{{rendeles_szam}})",
    bodyHtml: [
      `<p>Congratulations! Your payment is complete! ${v("fizetes_utan_mondat")} Thank you for choosing us!</p>`,
      `<p>Order number: #${v("rendeles_szam")} · amount paid: ${v("fizetett_osszeg")}</p>`,
    ].join(""),
  },
  WEBSHOP_PAYMENT_FAILED: {
    subject: "The payment did not go through, please try again",
    bodyHtml: [
      "<p>Don't worry, the world is not ending, it was just a small technical hiccup! Maybe your card is on a break or the system took a moment's rest. Try again, your favourite products are still waiting for you!</p>",
      `<p data-cta=""><a href="{{fizetes_ujra_link}}">Try the payment again</a></p>`,
    ].join(""),
  },
  WEBSHOP_CUSTOMER_REGISTERED: {
    subject: "Welcome to Acropora!",
    bodyHtml: [
      `<p>${v("koszontes")} Welcome to Acropora, your marine aquarium shop!</p>`,
      "<p>You are now officially part of one of Hungary's largest and most knowledgeable marine aquarium communities! Your registration is complete, and from now on nothing stands between you and your favourite products - the latest deals and offers are one click away.</p>",
      "<p>Your details are:</p>",
      own("ugyfel_adatok"),
      own("regisztracios_pont_mondat"),
      "<p>Let the collecting begin!</p>",
    ].join(""),
  },
  WEBSHOP_CUSTOMER_UPDATED: {
    subject: "Your details have been updated",
    bodyHtml: [
      own("koszontes"),
      "<p>Looks like it was time for a little update, and it is all done! Here are your current details:</p>",
      own("ugyfel_adatok"),
      "<p>If anything else changes, do not hesitate to let us know - we are here to help!</p>",
    ].join(""),
  },
  WEBSHOP_PASSWORD_CHANGED: {
    subject: "Your password has been changed",
    bodyHtml: [
      "<p>Your account password has been changed.</p>",
      "<p>If you made this change, you do not need to do anything.</p>",
      `<p>If this was not you, set a new password here: <a href="{{elfelejtett_jelszo_link}}">Forgot password</a>.</p>`,
    ].join(""),
  },
  WEBSHOP_CUSTOMER_DELETED: {
    subject: "Your account has been deleted",
    bodyHtml: [
      own("tisztelt_koszontes"),
      "<p>We have deleted your customer account at the Acropora shop.</p>",
    ].join(""),
  },
  WEBSHOP_NEWSLETTER_UNSUBSCRIBED: {
    subject: "You have unsubscribed from our newsletter",
    bodyHtml: [
      "<p>Dear visitor!</p>",
      "<p>You have unsubscribed from our newsletter.</p>",
    ].join(""),
  },
  WEBSHOP_PASSWORD_RESET: {
    subject: "Set a new password",
    bodyHtml: [
      "<p>You asked for a new password for your Acropora webshop account.</p>",
      `<p data-cta=""><a href="{{jelszo_visszaallito_link}}">Set a new password</a></p>`,
      `<p>The link works once and expires after ${v("jelszo_link_ervenyesseg")}. If it has expired, ask for a new one on the "Forgot password" page.</p>`,
      "<p>If it was not you, there is nothing to do: your password does not change until you set a new one through the link above.</p>",
    ].join(""),
  },
  WEBSHOP_GOOGLE_LINK_CONFIRM: {
    subject: "Confirm your Google sign-in",
    bodyHtml: [
      "<p>You signed in to the Acropora webshop with your Google account. There is already an account for this e-mail address, so we ask you to confirm before connecting them.</p>",
      `<p data-cta=""><a href="{{google_megerosito_link}}">Connect your Google account</a></p>`,
      `<p>The link expires after ${v("google_link_ervenyesseg")}. If it has expired, sign in with Google again and we will send a new one.</p>`,
      "<p>If it was not you who tried to sign in, do not click the link: your account stays as it is.</p>",
    ].join(""),
  },
  WEBSHOP_ADDRESS_CONFIRM: {
    subject: "Confirm your e-mail address",
    bodyHtml: [
      "<p>An account was opened at the Acropora webshop with this e-mail address. If it was you, please confirm that the address is yours. We credit your loyalty points once it is confirmed.</p>",
      `<p data-cta=""><a href="{{cim_megerosito_link}}">Confirm your e-mail address</a></p>`,
      `<p>The link expires after ${v("cim_link_ervenyesseg")} and works when you are signed in to your account. If it has expired, you can ask for a new one in your account.</p>`,
      "<p>If you did not open the account, do not click the link. There is nothing else to do.</p>",
      EN.contact,
    ].join(""),
  },
  WEBSHOP_GOOGLE_LINKED: {
    subject: "Google sign-in was connected to your account",
    bodyHtml: [
      "<p>Google sign-in was connected to your account: from now on you can also sign in to the Acropora webshop with your Google account.</p>",
      own("google_jelszo_mondat"),
      "<p>If you did not connect it, reply to this e-mail and let us know.</p>",
    ].join(""),
  },
  WEBSHOP_STOCK_ALERT_CONFIRM: {
    subject: "Confirm your notification request",
    bodyHtml: [
      `<p>You asked us to tell you when this is available again: <strong>${v("ertesites_targya")}</strong>.</p>`,
      "<p>The request starts once you confirm it with the button below. Until then, we do not write about it.</p>",
      `<p data-cta=""><a href="{{ertesites_megerosito_link}}">Confirm the request</a></p>`,
      `<p>After you confirm, we send you one mail when it is available. The link works until ${v("megerosites_lejarat")}. If it was not you, there is nothing to do: without a confirmation, you get no mail about it.</p>`,
      `<p>No more notifications about this? <a href="{{ertesites_leiratkozo_link}}">Unsubscribe</a> (one click, no login).</p>`,
    ].join(""),
  },
  WEBSHOP_STOCK_ALERT_ARRIVAL: {
    subject: "Available again: {{ertesites_targya}}",
    bodyHtml: [
      `<p>You asked us to tell you when this is available again: <strong>${v("ertesites_targya")}</strong>. Available now:</p>`,
      `<p><strong>${v("ertesites_termek_neve")}</strong></p>`,
      `<p data-cta=""><a href="{{ertesites_termek_link}}">Take a look</a></p>`,
      "<p>You get this e-mail because you asked for a notification at this address and confirmed it. This is our only mail for this request, and we will not send more. To hear about the next piece too, ask again in the webshop.</p>",
      `<p>No more notifications about this? <a href="{{ertesites_leiratkozo_link}}">Unsubscribe</a> (one click, no login).</p>`,
    ].join(""),
  },
  WEBSHOP_SHIPPING_DELAYED: {
    subject: "Your order's delivery is delayed (#{{rendeles_szam}})",
    bodyHtml: [
      top(
        "SHIPPING DELAY",
        "Your order's delivery is delayed",
        v("rendeles_szamok"),
        EN,
      ),
      "<p>Your order will ship later than expected, because not every item has reached us yet.</p>",
      `<p>We have NOT charged your card. The ${v("zarolt_osszeg")} hold placed when you ordered has been released; when this shows on your statement depends on your bank.</p>`,
      "<p>As soon as your order is ready, we will email you a payment link. We ship the parcel after payment.</p>",
      own("bolti_rendeles_mondat"),
      own("rendeles_tetelek"),
      EN.contact,
    ].join(""),
  },
  WEBSHOP_PAYMENT_LINK: paymentLink(
    "PAYMENT",
    "You can pay for your order now",
    "You can pay for your order now (#{{rendeles_szam}})",
    EN,
  ),
  WEBSHOP_PAYMENT_REMINDER: paymentLink(
    "REMINDER",
    "You can still pay for your order",
    "Reminder: you can still pay for your order (#{{rendeles_szam}})",
    EN,
  ),
  WEBSHOP_REFUND: {
    subject: "Refund for your order #{{rendeles_szam}}",
    bodyHtml: [
      `<p>We have refunded ${v("visszaterites_osszege")} ${v("kartya_megnevezes")} for your order #${v("rendeles_szam")}.</p>`,
      own("eddigi_visszaterites_mondat"),
      "<p>The time the refund takes to show up depends on your bank.</p>",
    ].join(""),
  },
};

/**
 * The default of a webshop key, or `null` for any other key. An English twin
 * (`<KEY>_EN`) gets the English default.
 */
export function webshopDefaultTemplate(
  id: string,
): WebshopDefaultTemplate | null {
  const english = id.endsWith(WEBSHOP_ENGLISH_KEY_SUFFIX);
  const table = (english ? RAW_EN : RAW) as Readonly<
    Record<string, { subject: string; bodyHtml: string }>
  >;
  const raw =
    table[english ? id.slice(0, -WEBSHOP_ENGLISH_KEY_SUFFIX.length) : id];
  if (!raw) return null;
  return {
    subject: raw.subject,
    bodyHtml: raw.bodyHtml,
    body: richHtmlToText(raw.bodyHtml, { hrefPlaceholders: LINK_NAMES }),
  };
}
