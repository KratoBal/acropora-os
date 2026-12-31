/**
 * A SZÁMLA-BEGYŰJTÉS BEÁLLÍTÁSAI (kártya 3e75c2f4), EGY HELYEN. Ugyanaz az
 * alak, mint a többi behúzásé (`supplier-invoice-mail.config.ts`): egy kapcsoló,
 * ami se nem igaz, se nem hamis, felismeretlenként jelenik meg, nem csendben
 * kikapcsoltként.
 *
 *   INVOICE_COLLECTION_ENABLED        true / false; KI, ha nincs megadva
 *   INVOICE_COLLECTION_INFO_USER      alapból info@acropora.hu; a kulcsa a
 *                                     meglévő info@ kulcs (GMAIL_SUPPLIER_INVOICE_*,
 *                                     GMAIL_GLS_*, GMAIL_FOXPOST_*)
 *   GMAIL_BALAZS_CLIENT_ID, _CLIENT_SECRET, _REFRESH_TOKEN
 *                                     a balazs@ fiók SAJÁT, csak olvasó kulcsa;
 *                                     üresen a fiók kimarad (Balázs jóváhagyó
 *                                     linkjére vár, emlék 1959)
 *   INVOICE_COLLECTION_BALAZS_USER    alapból balazs@acropora.hu
 *   GOOGLE_DRIVE_CLIENT_ID, _CLIENT_SECRET, _REFRESH_TOKEN
 *                                     a Drive-mappa csak olvasó kulcsa; üresen
 *                                     a mappa kimarad
 *   MISSING_INVOICES_DRIVE_FOLDER_URL a mappa; ugyanaz, amit a drawer „Drive
 *                                     mappa megnyitása” gombja nyit, tehát a
 *                                     kettő nem mutathat máshová
 *   INVOICE_COLLECTION_DAYS           hány napra visszamenőleg (7..400, alap 150)
 *   INVOICE_COLLECTION_INTERVAL_MINUTES  alap 60 (5..1440)
 *   JEV_INVOICE_COLLECTION_THRESHOLD  a Jev „bejövő számla” besorolásának küszöbe
 *                                     a javaslathoz (0,5..1, alap 0,8; lásd
 *                                     `suggestionThreshold`)
 */
import type { GoogleReadonlyCredentials } from "../../integrations/google/google-readonly.client.js";
import {
  supplierInvoiceMailCredentials,
  supplierInvoiceMailSwitch,
  type SupplierInvoiceMailSwitch,
} from "../../purchasing/expected-arrivals/supplier-invoice-mail.config.js";

export const INVOICE_COLLECTION_SOURCES = [
  "INFO_MAIL",
  "BALAZS_MAIL",
  "DRIVE",
] as const;
export type InvoiceCollectionSource =
  (typeof INVOICE_COLLECTION_SOURCES)[number];

export type InvoiceCollectionSourceConfig =
  | {
      source: "INFO_MAIL" | "BALAZS_MAIL";
      credentials: GoogleReadonlyCredentials;
      user: string;
    }
  | {
      source: "DRIVE";
      credentials: GoogleReadonlyCredentials;
      folderId: string;
    };

export function invoiceCollectionSwitch(
  environment: NodeJS.ProcessEnv = process.env,
): SupplierInvoiceMailSwitch {
  return supplierInvoiceMailSwitch(environment.INVOICE_COLLECTION_ENABLED);
}

function credentials(
  environment: NodeJS.ProcessEnv,
  prefix: string,
): GoogleReadonlyCredentials | null {
  const clientId = environment[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = environment[`${prefix}_CLIENT_SECRET`]?.trim();
  const refreshToken = environment[`${prefix}_REFRESH_TOKEN`]?.trim();
  return clientId && clientSecret && refreshToken
    ? { clientId, clientSecret, refreshToken }
    : null;
}

/** A Drive-mappa csak olvasó kulcsa (GOOGLE_DRIVE_*), vagy null; a kimenő számla PDF-kitöltője is ezt olvassa. */
export function driveReadonlyCredentials(
  environment: NodeJS.ProcessEnv = process.env,
): GoogleReadonlyCredentials | null {
  return credentials(environment, "GOOGLE_DRIVE");
}

/** A mappa azonosítója a megosztási linkből (`.../folders/<id>`), vagy null. */
export function driveFolderId(url: string | undefined): string | null {
  const id = /\/folders\/([A-Za-z0-9_-]{10,128})(?:[/?#]|$)/.exec(
    url?.trim() ?? "",
  )?.[1];
  return id ?? null;
}

/** A beállított források; ami kulcs nélkül áll, az kimarad, és a leírás megnevezi. */
export function invoiceCollectionSources(
  environment: NodeJS.ProcessEnv = process.env,
): InvoiceCollectionSourceConfig[] {
  const sources: InvoiceCollectionSourceConfig[] = [];
  const info = supplierInvoiceMailCredentials(environment);
  if (info)
    sources.push({
      source: "INFO_MAIL",
      credentials: {
        clientId: info.clientId,
        clientSecret: info.clientSecret,
        refreshToken: info.refreshToken,
      },
      user:
        environment.INVOICE_COLLECTION_INFO_USER?.trim() || "info@acropora.hu",
    });
  const balazs = credentials(environment, "GMAIL_BALAZS");
  if (balazs)
    sources.push({
      source: "BALAZS_MAIL",
      credentials: balazs,
      user:
        environment.INVOICE_COLLECTION_BALAZS_USER?.trim() ||
        "balazs@acropora.hu",
    });
  const drive = driveReadonlyCredentials(environment);
  const folderId = driveFolderId(environment.MISSING_INVOICES_DRIVE_FOLDER_URL);
  if (drive && folderId)
    sources.push({ source: "DRIVE", credentials: drive, folderId });
  return sources;
}

function bounded(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = Number(raw?.trim());
  return raw?.trim() &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}

/**
 * MIÉRT 150 ÉS NEM 45: a párosító a terhelés előtt 4 hónapig keres számlát
 * (`inWindow`), a 45 napos begyűjtés ennél rövidebb. Mérve 2026-10-01, éles:
 * a Fluidra KS26/08732 július 24-én kelt, szeptember 25-én fizettük, a levele
 * a 45 napos ablakon kívül esett, és a gyűjtő sosem látta. A már látott levelet
 * a `seen` nem tölti le újra, tehát a hosszabb ablak csak az első futást drágítja.
 */
export function invoiceCollectionDays(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  return bounded(environment.INVOICE_COLLECTION_DAYS, 7, 400, 150);
}

export function invoiceCollectionIntervalMinutes(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  return bounded(environment.INVOICE_COLLECTION_INTERVAL_MINUTES, 5, 1440, 60);
}

/**
 * A levél-keresés: PDF-melléklet az utolsó napokból, feladó-szűrés NÉLKÜL. A
 * szűrés a tartalmon megy (számlának látszik-e), nem a feladón: egy új
 * szállító így nem kíván beállítást.
 */
/**
 * A JEV JAVASLATÁNAK KÜSZÖBE (levél-válogatás terv, 4. szelet; acrobot 25803).
 * Ennél kisebb bizonyosságú „bejövő számla” besorolás nem lesz javaslat: a fájl
 * UNMATCHED marad, mint eddig.
 *
 * AZ ALAP 0,8, ÉS EZ MÉRT, NEM VÁLASZTOTT: nautilus DEV-értékelésén (538 fájl,
 * barracuda vak címkéivel) az UNMATCHED fájlok „bejövő számla” besorolása 0,8-tól
 * 36-ból 36 valódi számla, 0,7-től 41-ből 40. A végleges értéket a HOLDOUT egyszeri
 * futása adja; addig ez. A tartomány alja azért 0,5, mert alatta a besorolás
 * gyakorlatilag találgatás, és egy hamis számla a jelöltek közt egy terheléshez
 * hamis eredetit adhat (a jóváhagyás ezt fogja meg, de nem erre való).
 */
export function suggestionThreshold(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const raw = environment.JEV_INVOICE_COLLECTION_THRESHOLD?.trim();
  const value = Number(raw?.replace(",", "."));
  return raw && Number.isFinite(value) && value >= 0.5 && value <= 1
    ? value
    : 0.8;
}

export function invoiceCollectionMailQuery(days: number): string {
  return `has:attachment filename:pdf newer_than:${days}d`;
}

/** Az egy mondat, amit a napló és az állapot is mond. */
export function describeInvoiceCollectionState(
  switchState: SupplierInvoiceMailSwitch,
  sources: readonly InvoiceCollectionSourceConfig[],
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (!switchState.on) {
    const why = {
      NOT_SET: "INVOICE_COLLECTION_ENABLED is not set",
      OFF: "INVOICE_COLLECTION_ENABLED is false",
      UNRECOGNISED:
        "INVOICE_COLLECTION_ENABLED is set to something that is neither true nor false",
    }[switchState.reason];
    return `Invoice collection disabled (${why})`;
  }
  const missing = INVOICE_COLLECTION_SOURCES.filter(
    (source) => !sources.some((s) => s.source === source),
  ).map(
    (source) =>
      ({
        INFO_MAIL:
          "info@ (no GMAIL_SUPPLIER_INVOICE_*, GMAIL_GLS_*, GMAIL_FOXPOST_* key)",
        BALAZS_MAIL: "balazs@ (GMAIL_BALAZS_* empty)",
        DRIVE: driveFolderId(environment.MISSING_INVOICES_DRIVE_FOLDER_URL)
          ? "Drive (GOOGLE_DRIVE_* empty)"
          : "Drive (MISSING_INVOICES_DRIVE_FOLDER_URL has no folder id)",
      })[source],
  );
  if (!sources.length)
    return `Invoice collection disabled (switched on, but no source has a key: ${missing.join("; ")})`;
  return `Invoice collection enabled (${invoiceCollectionIntervalMinutes(environment)} min, sources: ${sources.map((s) => s.source).join(", ")}${missing.length ? `; skipped: ${missing.join("; ")}` : ""})`;
}

const BUDAPEST_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
});

/**
 * A BEGYŰJTŐ SZABÁLYAINAK VÁLTOZATA. Minden olyan változásnál lépjen, ami egy
 * már látott levél ítéletét megváltoztathatja (acrobot 25750: a Hetzner- és a
 * Kia-szabály a kiadás után csak az új levelekre hatott, a reggel látott két
 * Hetzner-számla UNMATCHED maradt). A futás eltárolja; ha a kódé más, az első
 * futás az UNMATCHED leveleket újraolvassa.
 *
 *   2026-10-01.1  fizetési emlékeztető, IBAN nem hivatkozás (#1342)
 *   2026-10-01.2  NAV nélküli számla egy kártyás fizetéshez (#1344)
 *   2026-10-01.3  kártyás fizetés-halmaz a végösszeghez (#1347)
 *   2026-10-01.4  a saját bankszámlánk a szövegben: saját kimenő számla (#1315)
 *   2026-10-06.1  a Számlázz.hu feed számai is ismert számok (acrobot 26752)
 *   2026-11-12.1  a balazs@ nem kötött, számlának ítélt PDF-je is UNASSIGNED-ként tárolódik (Balázs, Eldöntendő szál):
 *                 az első futás a már látott UNMATCHED balazs@ leveleket újraolvassa, és eltárolja őket
 *   2026-11-13.1  a balazs@ nem a cégre szóló számlája is tárolódik (acrobot 49566), és az ismétlődő, azonos összegű
 *                 kártyás előfizetés a számla napjához legközelebbi fizetéshez köt (TypeSafe AI): az első futás a
 *                 150 napos ablak UNMATCHED leveleit újraolvassa, a szeptemberieket is
 *   2026-11-13.2  más devizájú számla és kártyás fizetés (USD Stripe-számla, EUR terhelés): partner, legfeljebb 3 nap,
 *                 józan arány, egyetlen jelölt (acrobot 49581); a tárolt UNASSIGNED TypeSafe így előléptethető
 *   2026-11-20.1  az ismert számlaszám, ami adószámnak látszik, a dokumentum száma (GLS: HU + 8 jegy; acrobot 57891, 57900):
 *                 az első futás a 150 napos ablak UNMATCHED leveleit újraolvassa, a 13 GLS PDF így köthet
 *   2026-12-02.1  új végösszeg-címkék (Teljes összeg, Total invoice amount, Esedékes/Kifizetett összeg, Amount paid, Total
 *                 with discount, Total, no tax, Total (€)), t-20261202-osszeg-nem-olvashato: az első futás újraolvas, és a
 *                 Javasolt számlák tárolt UNASSIGNED sorai a mai olvasatot kapják (`refreshUnassignedReading`), kézi
 *                 újraolvasás nélkül
 *   2026-12-02.2  az eladó neve a szövegből (sellerName, t-20261202-javasolt-67-atnezes): a Javasolt számlák továbbított sorai
 *                 megmondják, ki a szállító; a 150 napos ablakon kívüliekre: invoice-text:reread --pending
 *   2026-12-10.1  egy nem jelölt postafiókos bájtazonos példány nem ejti ki a gyűjtött számlát (#3386, Aquarioom CM9480): az első
 *                 futás a 150 napos ablak dokumentum nélküli DUPLICATE/SAME_CONTENT leveleit IS újraolvassa (csak a verzió
 *                 váltásakor, a napi újraolvasáskor nem: task os-begyujtes-ujrafeldolgozas)
 *   2026-12-30.1  a "c/o" cella cégneve nem az eladó (kártya 448a20e7, Tesla Hrvatska): a továbbított számla szállítója felismerhető, és a
 *                 Javasolt számlák tárolt UNASSIGNED sorai a mai olvasatot kapják
 *   2026-12-31.1  a "Proforma" a címben számla-szó (kártya fbaca589); a már eldobott leveleket nem olvassa újra
 */
export const INVOICE_COLLECTION_RULES_VERSION = "2026-12-31.1";

/**
 * Az UNMATCHED újraolvasás döntése: nincs még teljes futás, az utolsó teljes
 * futás más szabály-változattal vagy egy korábbi budapesti napon indult, vagy
 * azóta új terhelés jött.
 */
export function unmatchedRetryDue(
  lastCompleteStartedAt: Date | null,
  newDebitsSince: number,
  now: Date,
  lastRulesVersion: string | null = INVOICE_COLLECTION_RULES_VERSION,
): boolean {
  if (!lastCompleteStartedAt) return true;
  if (lastRulesVersion !== INVOICE_COLLECTION_RULES_VERSION) return true;
  if (BUDAPEST_DAY.format(lastCompleteStartedAt) !== BUDAPEST_DAY.format(now))
    return true;
  return newDebitsSince > 0;
}
