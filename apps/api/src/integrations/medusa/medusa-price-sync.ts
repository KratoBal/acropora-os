import type { Prisma } from "@acropora/database";

/**
 * AZ ÁR-KIKÜLDÉS SAJÁT NYILVÁNTARTÁSA (kártya 329f8a2e; murena tény-kommentje,
 * acrobot 27698).
 *
 * Az ütemező az árat a termék-vetítés UTÁN, ugyanabban a körben viszi ki, de az
 * esedékességet a termék-kötés `lastSyncedAt`-je hozza, és azt csak a
 * termék-vetítés írja. Ha egy körben a termék kiment, de az ára elbukott
 * (`tax-inclusive-not-set`, `ambiguous-price`, `medusa-write-failed`), a termék a
 * következő forrás-változásig nem esedékes, tehát az ár NEM próbálkozik újra: a
 * bolt a régi árat tartja, és a napló sem ismétli.
 *
 * SAJÁT SOR, NEM A TERMÉK-KÖTÉS METAADATA, ugyanabból az okból, mint a készletnél
 * (`medusa-inventory-sync.ts`): a termék-kötés `metadata`-ját a termék-vetítés
 * olvassa-írja, és két író ugyanazon a mezőn felülírná egymást. Egy
 * `ExternalReference` sor `entityType: "ProductPrice"`-szal; a tábla meglévő,
 * migráció nem kell.
 *
 * CSAK A KUDARC TART ESEDÉKESEN, a soha nem árazott termék NEM. A kezdő ár-kör
 * (minden kötött termék ára egyszer) egy külön döntés, és itt nem dől el.
 */
export const MEDUSA_PRICE_REFERENCE = {
  system: "MEDUSA",
  entityType: "ProductPrice",
} as const;

/**
 * Egy elbukott ár ennyi idő múlva próbálkozik újra, ha a forrása nem változott.
 * Rövidebb, mint a készletnél (6 óra): az ár a vevő előtt áll, és egy átmeneti
 * írási hiba után egy óra a bolt felé is belátható késés. Egy tartós ok (például
 * a régió adóbeállítása) így óránként egyszer kerül a naplóba, nem minden körben.
 */
export const PRICE_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * ÚJRA KELL-E PRÓBÁLNI EGY TERMÉK ÁRÁT, forrás-változás nélkül. Tiszta függvény.
 *
 *   - az utolsó próbálkozás kudarc volt (a `failedAt` újabb a sikernél, vagy
 *     siker még nem volt), és a kudarc régebbi a visszalépési időnél:  igen
 *   - minden más (siker, vagy friss kudarc, vagy soha nem próbált):      nem
 */
export function decidePriceRetry(input: {
  syncedAt: Date | null;
  failedAt: Date | null;
  now: Date;
  retryAfterMs?: number;
}): boolean {
  const { syncedAt, failedAt, now } = input;
  if (!failedAt) return false;
  if (syncedAt && syncedAt.getTime() >= failedAt.getTime()) return false;
  return (
    now.getTime() - failedAt.getTime() >=
    (input.retryAfterMs ?? PRICE_RETRY_AFTER_MS)
  );
}

export interface PriceSyncDatabase {
  externalReference: {
    findMany(
      args: unknown,
    ): Promise<
      { entityId: string; lastSyncedAt: Date | null; metadata: unknown }[]
    >;
    upsert(args: unknown): Promise<unknown>;
  };
}

function failedAtOf(metadata: unknown): Date | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = (metadata as Record<string, unknown>).failedAt;
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A KÖR ELŐRE ÍRT JELE (kártya 90195257): „ennek az ára még nem ment ki”. A kör az ár-futás előtt írja, és az ár-futás eredménye
 * (`recordPriceAttempt`) felülírja. Ha közben az API leáll, a jel ott marad, és a következő kör azonnal viszi az árat: a termék-kötés
 * `lastSyncedAt`-je addigra már megmozdult, tehát a forrás-jel nem hozná vissza.
 */
const PRICE_PENDING_REASON =
  "az ar meg nem ment ki (a kor az ar-kikuldes elott vagy kozben felbeszakadt)";

function isPending(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    (metadata as Record<string, unknown>).pending === true
  );
}

/**
 * Azok a termékek, amelyeknek az ára újra kell: elbukott, és a visszalépési idő letelt, VAGY egy felbeszakadt kör jele maradt rajta
 * (az nem kudarc, amire várni kellene). A `pending` az utóbbiak listája. A `limit` nélkül mindet adja: az ütemező előbb kiszűri a
 * nem árazhatókat (inaktivált, kötés nélküli), és csak utána vág, különben azok kiszorítanák a valódiakat.
 */
export async function priceRetryState(
  db: PriceSyncDatabase,
  now: Date,
): Promise<{ retry: string[]; pending: string[] }> {
  const rows = await db.externalReference.findMany({
    where: { ...MEDUSA_PRICE_REFERENCE },
    select: { entityId: true, lastSyncedAt: true, metadata: true },
  });
  const pending = rows.filter((row) => isPending(row.metadata));
  const failed = rows.filter(
    (row) =>
      !isPending(row.metadata) &&
      decidePriceRetry({
        syncedAt: row.lastSyncedAt,
        failedAt: failedAtOf(row.metadata),
        now,
      }),
  );
  // the unsent ones first: they have no price at all, or an old one nobody will re-check
  return {
    retry: [...pending, ...failed].map((row) => row.entityId),
    pending: pending.map((row) => row.entityId),
  };
}

export async function priceRetryProducts(
  db: PriceSyncDatabase,
  now: Date,
  limit = Number.POSITIVE_INFINITY,
): Promise<string[]> {
  return (await priceRetryState(db, now)).retry.slice(0, limit);
}

/**
 * A jel megírása. ÚJ SORBAN A KÜLSŐ AZONOSÍTÓ MINDIG HELYTARTÓ, meglévőben nem változik: az `(system, entityType, externalId)` egyedi,
 * és egy átkötött bolti termék régi ár-sora a valódi azonosítót még viselheti. Az ütközés itt, a vetítés ELŐTT az egész kört vinné el;
 * a valódi azonosítót az ár-futás rögzítése írja be.
 */
export async function markPricePending(
  db: PriceSyncDatabase,
  input: { productId: string; startedAt: Date },
): Promise<void> {
  const metadata = {
    failedAt: input.startedAt.toISOString(),
    reason: PRICE_PENDING_REASON,
    pending: true,
  } satisfies Prisma.JsonObject;
  await db.externalReference.upsert({
    where: {
      system_entityType_entityId: {
        ...MEDUSA_PRICE_REFERENCE,
        entityId: input.productId,
      },
    },
    create: {
      ...MEDUSA_PRICE_REFERENCE,
      entityId: input.productId,
      externalId: `pending:${input.productId}`,
      lastSyncedAt: null,
      metadata,
    },
    update: { metadata },
  });
}

/** A jel levétele egy termékről, aminek ebben a körben nincs bolti párja: nincs mit árazni. */
export async function clearPricePending(
  db: PriceSyncDatabase,
  productId: string,
): Promise<void> {
  await db.externalReference.upsert({
    where: {
      system_entityType_entityId: {
        ...MEDUSA_PRICE_REFERENCE,
        entityId: productId,
      },
    },
    create: {
      ...MEDUSA_PRICE_REFERENCE,
      entityId: productId,
      externalId: `pending:${productId}`,
      lastSyncedAt: null,
      metadata: {},
    },
    update: { metadata: {} },
  });
}

/**
 * A KÉTÉRTELMŰ ÁR ÜTKÖZŐ SORAINAK ALAKJA (550b80d1), azonosító nélkül. A stage-en az `ambiguous-price` a leggyakoribb
 * ár-kudarc, és az nem látszik, hogy a második forint sor árlistás, szabályos (régió), mennyiségi, vagy egy sima
 * kettőzés: ettől függ, hogy a vetítés számlálása téved-e, vagy a megállás véd. EZ CSAK MÉRÉS: hogy melyik sor a
 * miénk, azt nem változtatja.
 *
 *   rows       az ütköző forint sorok száma
 *   priceList  van `price_list_id`-je
 *   rules      `rules_count` > 0
 *   quantity   van `min_quantity` vagy `max_quantity`
 *   plain      a három jel ismert, és egyik sem áll
 *   unknown    a válasz egyik jelet sem hozta: a `*prices` alak nem adja, ezt kell tudni
 *
 * Egy sor több jelben is számíthat (árlistás ÉS szabályos), tehát a jelek összege nem a `rows`.
 */
export type PriceConflictShape = {
  rows: number;
  priceList: number;
  rules: number;
  quantity: number;
  plain: number;
  unknown: number;
};

export function priceConflictShape(
  rows: readonly {
    price_list_id?: string | null;
    rules_count?: number | null;
    min_quantity?: number | null;
    max_quantity?: number | null;
  }[],
): PriceConflictShape {
  const shape: PriceConflictShape = {
    rows: rows.length,
    priceList: 0,
    rules: 0,
    quantity: 0,
    plain: 0,
    unknown: 0,
  };
  for (const row of rows) {
    if (
      row.price_list_id === undefined &&
      row.rules_count === undefined &&
      row.min_quantity === undefined &&
      row.max_quantity === undefined
    ) {
      shape.unknown += 1;
      continue;
    }
    const list = row.price_list_id != null;
    const rules = (row.rules_count ?? 0) > 0;
    const quantity = row.min_quantity != null || row.max_quantity != null;
    if (list) shape.priceList += 1;
    if (rules) shape.rules += 1;
    if (quantity) shape.quantity += 1;
    if (!list && !rules && !quantity) shape.plain += 1;
  }
  return shape;
}

/** Két alak összege (a kör több kétértelmű változatáé). */
export function addPriceConflictShape(
  sum: PriceConflictShape | null,
  next: PriceConflictShape,
): PriceConflictShape {
  if (!sum) return { ...next };
  return {
    rows: sum.rows + next.rows,
    priceList: sum.priceList + next.priceList,
    rules: sum.rules + next.rules,
    quantity: sum.quantity + next.quantity,
    plain: sum.plain + next.plain,
    unknown: sum.unknown + next.unknown,
  };
}

/**
 * EGY ÁR-KUDARC FAJTÁJA (550b80d1), a health számára: csak a kód, a cikkszám és a részletek nélkül. A szövegek az
 * ár-futás (`medusa-pricing.cli.ts`, `priceTargets`) és az ütemező kudarc-üzenetei; egy új, ismeretlen alak `other`.
 *
 *   "<sku>: MEGÁLLT (<ok>) <részlet>"          a feloldó vagy a vetítés megállt:      <ok>
 *   "<sku>: <ok>"                              a vetítés megállt, vagy az előzmény:   <ok>
 *   "<argumentum>: nincs aktív változata ..."  nincs aktív változat:                  no-active-variant
 *   "sku:<x>: nincs ilyen cikkszámú ..."       nincs ilyen cikkszám:                  no-such-sku
 *   "az ar-futas kivetellel allt le: <név>"    az ár-futás dobott:                    run-threw
 *   "az ar-futas elbukott (kod <n>)"           termék nélküli bukás (pl. a bolt):     run-failed
 */
export function priceFailureKind(reason: string): string {
  const megallt = /MEGÁLLT \(([a-z0-9-]+)\)/.exec(reason);
  if (megallt) return megallt[1]!;
  if (reason.includes("nincs aktív változata")) return "no-active-variant";
  if (reason.includes("nincs ilyen cikkszámú")) return "no-such-sku";
  if (reason.startsWith("az ar-futas kivetellel allt le")) return "run-threw";
  if (reason.startsWith("az ar-futas elbukott")) return "run-failed";
  const ok = /: ([a-z0-9]+(?:-[a-z0-9]+)+)$/.exec(reason);
  return ok ? ok[1]! : "other";
}

/**
 * AZ ÁR-MEGÁLLÁSOK, AMIK EMBERI ADAT-ÁLLAPOTOT JELENTENEK, ÉS NEM TESZIK FAILED-DÉ A KÖRT (t-20261117-vetito-ar-megallas, kártya 7ee90727,
 * acrobot 54976 és 54985; ADR-017 szelleme). A megállás szándékos és marad: a termék ára nem megy ki, a fajta a `priceFailures`-ben látszik,
 * és a termék a következő körben újra próbálkozik. A KÖR FAILED-je viszont a valódi futási hibát jelentse: egy ilyen állapot, amíg az adatot
 * egy ember nem javítja, minden körben ugyanaz, és elfedné a valódi hibát (2026-11-17 17:44Z a stage-en három ilyen termék volt, a kör FAILED).
 *
 * A LISTA ZÁRT, ÉS A TÉVEDÉS IRÁNYA A HANGOS: ami nincs itt (új fajta, `other`, `run-failed`, `run-threw`, a bolt olvasása/írása, a bolti
 * oldali variáns-állapotok: `variant-not-found`, `variant-identity-chain-broken`) futási hibának számít, és FAILED-dé teszi a kört.
 */
const PRICE_DATA_STOPS: ReadonlySet<string> = new Set([
  "price-not-whole-forint",
  "own-price-missing",
  "mirror-price-missing",
  "mirror-row-missing",
  "authority-unknown",
  "price-negative",
  "ambiguous-price",
  "foreign-currency-price-present",
  "ambiguous-variant",
]);

/**
 * A LISTÁN AZ EMBERNEK SZÓLÓ FAJTÁK, a kör kimenetétől KÜLÖN (task t-20261117-arstop-web; acrobot 55273, barracuda 55276). A `tax-inclusive-not-set` a
 * bolt régiójának beállítása: egyszerre MINDEN terméket megállít, és az újrapróba nem javítja, tehát a listán emberi teendő (a Medusa ár-beállításán
 * kell javítani, nem a termékeken). A KÖR FAILED-JE VISZONT MARAD rá, ezért NEM a `PRICE_DATA_STOPS`-ban áll: oda téve a kör APPLIED lenne, és egy
 * bolt-szintű kiesés csendben maradna (#2665). A kettő két külön kérdés: ki cselekszen (ez), és riasztunk-e (a `priceFailureIsRunFailure`).
 */
const PRICE_STOP_PERSON_BUT_ROUND_FAILS: ReadonlySet<string> = new Set([
  "tax-inclusive-not-set",
]);

/** A listán EMBERI teendő-e a fajta: az adat-állapotok és a bolt-szintű beállítási hiba. */
export function priceStopNeedsPerson(kind: string): boolean {
  return (
    !priceFailureIsRunFailure(kind) ||
    PRICE_STOP_PERSON_BUT_ROUND_FAILS.has(kind)
  );
}

/** Egy ár-kudarc fajtája (lásd `priceFailureKind`) futási hiba-e: minden, ami nem emberi adat-állapot. */
export function priceFailureIsRunFailure(kind: string): boolean {
  return !PRICE_DATA_STOPS.has(kind);
}

/** A kör ár-kudarcai fajtánként: minden üzenet egyszer számít (egy termék több változata többször). */
export function priceFailureCounts(
  failures: ReadonlyMap<string, readonly string[]>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const reasons of failures.values())
    for (const reason of reasons) {
      const kind = priceFailureKind(reason);
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
  return counts;
}

/**
 * A TÁROLT ÁR-MEGÁLLÁSOK, CSAK OLVASVA (task t-20261117-arstop-lista; acrobot 55208). A `recordPriceAttempt` minden elbukott terméknél a
 * `metadata`-ba írja a `failedAt`-ot és az `okot` (`<cikkszám>: MEGÁLLT (<ok>) <részlet>`, több üzenet `; `-vel), siker után a metadata üres:
 * ez adja az emberi munkalistát, amit a #2665 óta (az adat-állapot nem teszi FAILED-dé a kört) semmi nem mutatott meg. Nem ír, nem tisztít.
 * A SZŰRÉS A KÓDBAN VAN, nem Prisma JSON-úttal: az helyi adatbázis nélkül nem mérhető.
 */
export interface StoredPriceStop {
  productId: string;
  failedAt: string;
  /** a tárolt üzenetek egyenként (legfeljebb 300 karakter az egészből, ahogy az írás vágja) */
  reasons: string[];
  /** az üzenetek fajtái egyszer-egyszer (`priceFailureKind`); egy VÁGOTT utolsó üzenet, aminek a fajtája nem olvasható, `truncated` (nem `other`) */
  kinds: string[];
  /**
   * A tárolt ok eléri a 300 karaktert, amire a `recordPriceAttempt` vág: az UTOLSÓ üzenet vége levágódhatott, és a `: <fajta>` végződés nélkül a fajtája
   * nem olvasható (barracuda, #2666). Egy emberi adat-állapot így nem látszik futási hibának: a fajta `truncated`, és ez a jelző mondja ki.
   */
  reasonCut: boolean;
}

/** A `recordPriceAttempt` ennyi karakternél vágja a tárolt okot (`input.failure.slice(0, 300)`). */
export const PRICE_REASON_STORED_LIMIT = 300;

export async function storedPriceStops(
  db: Pick<PriceSyncDatabase, "externalReference">,
): Promise<StoredPriceStop[]> {
  const rows = await db.externalReference.findMany({
    where: { ...MEDUSA_PRICE_REFERENCE },
    select: { entityId: true, lastSyncedAt: true, metadata: true },
  });
  const stops: StoredPriceStop[] = [];
  for (const row of rows) {
    // a round's mark is not a stop: it is being sent, or the next round sends it (its number is the round's `priceUnsent`)
    if (isPending(row.metadata)) continue;
    const failedAt = failedAtOf(row.metadata);
    if (!failedAt) continue;
    const text = (row.metadata as Record<string, unknown>).reason;
    const reasons =
      typeof text === "string"
        ? text.split("; ").filter((r) => r.trim() !== "")
        : [];
    const reasonCut =
      typeof text === "string" && text.length >= PRICE_REASON_STORED_LIMIT;
    const kinds = reasons.map((reason, index) => {
      const kind = priceFailureKind(reason);
      // only the LAST message can be the cut one; an unreadable kind there is `truncated`, not a run failure called `other`
      return reasonCut && index === reasons.length - 1 && kind === "other"
        ? "truncated"
        : kind;
    });
    stops.push({
      productId: row.entityId,
      failedAt: failedAt.toISOString(),
      reasons,
      kinds: [...new Set(kinds)],
      reasonCut,
    });
  }
  return stops.sort((a, b) => b.failedAt.localeCompare(a.failedAt));
}

/**
 * A PRÓBÁLKOZÁS RÖGZÍTÉSE, a készlet mintájára. Sikernél a `lastSyncedAt` a kör
 * kezdete, és a kudarc-jel törlődik; kudarcnál a `lastSyncedAt` nem mozdul, a
 * `metadata.failedAt` és az ok kerül rá.
 *
 * ÜTKÖZÉSNÉL A KÜLSŐ AZONOSÍTÓ NÉLKÜL ÍRÓDIK FEL (barracuda, #3647): egy átkötött bolti termék régi ár-sora a valódi azonosítót
 * még viselheti, és az `(system, entityType, externalId)` egyedi. Az eredmény a lényeg (ettől kerül le a kör jele, vagyis nem
 * ismétlődik minden körben); ennek a sornak a külső azonosítóját semmi nem olvassa.
 */
export async function recordPriceAttempt(
  db: PriceSyncDatabase,
  input: {
    productId: string;
    medusaProductId: string;
    startedAt: Date;
    failure: string | null;
  },
): Promise<void> {
  const failure = input.failure
    ? ({
        failedAt: input.startedAt.toISOString(),
        reason: input.failure.slice(0, 300),
      } satisfies Prisma.JsonObject)
    : null;
  const eredmeny = failure
    ? { metadata: failure }
    : { lastSyncedAt: input.startedAt, metadata: {} };
  const write = (externalId: string | null) =>
    db.externalReference.upsert({
      where: {
        system_entityType_entityId: {
          ...MEDUSA_PRICE_REFERENCE,
          entityId: input.productId,
        },
      },
      create: {
        ...MEDUSA_PRICE_REFERENCE,
        entityId: input.productId,
        externalId: externalId ?? `pending:${input.productId}`,
        lastSyncedAt: failure ? null : input.startedAt,
        metadata: failure ?? undefined,
      },
      update: externalId ? { externalId, ...eredmeny } : eredmeny,
    });
  try {
    await write(input.medusaProductId);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "P2002") throw error;
    await write(null);
  }
}
