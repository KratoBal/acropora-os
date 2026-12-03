import {
  ASSET_DOCUMENT_TYPES,
  type AssetDocumentTypeValue,
} from "../../auth/partner-scope.util.js";
import {
  ASSET_MAINTENANCE_MAX_MONTHS,
  ASSET_LABEL_BATCH_MAX,
  ASSET_LABEL_BATCH_MIN,
  ASSET_LABEL_CODE_SHAPE_MESSAGE,
  ASSET_LABEL_CODE_STORED_PATTERN,
  normalizeAssetLabelCode,
} from "@acropora/types";

import {
  ASSET_LIST_STATUS_FILTERS,
  type AssetListStatusFilter,
} from "../asset-status-filter.js";
import {
  ASSET_LIST_DIRECTIONS,
  ASSET_LIST_SORTS,
  type AssetListDirection,
  type AssetListSort,
} from "../asset-list-order.js";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

import { DOCUMENT_CAPTION_MAX_LENGTH } from "../../documents/document-caption.js";

export const ASSET_KINDS = [
  "SYSTEM",
  "EQUIPMENT",
  "COMPONENT",
  "SENSOR",
  "OTHER",
] as const;
const ASSET_STATUSES = [
  "ACTIVE",
  "WARM_STANDBY",
  "COLD_STANDBY",
  "IN_REPAIR",
  "OUT_OF_SERVICE",
  "RETIRED",
] as const;
const ASSET_CRITICALITIES = ["LOW", "NORMAL", "HIGH", "CRITICAL"] as const;
const ASSET_PHASE_CONNECTIONS = ["PHASE_1", "PHASE_3"] as const;
const ASSET_OWNER_TYPES = ["CUSTOMER", "SUPPLIER"] as const;
/**
 * A FAJTAK LISTAJA EGY FORRASBOL JON, ES EZ 2026-09-22 OTA IGY VAN.
 *
 * Eddig itt EGY MASODIK, kezzel karbantartott masolat allt ugyanazzal a negy
 * ertekkel. A kozos lista fejlece (`partner-scope.util.ts`) SZO SZERINT
 * megnevezte, mi fog tortenni: "egy otodik fajta felvetelenel az egyik
 * atvezetve marad, a masik nem -- es az elteres NEMA: a lemarado ag egyszeruen
 * kihagyja az uj fajtat a szuresbol".
 *
 * Es pontosan ez az eset allt elo: a PHOTO fajta felvetelekor a ket lista kozul
 * az egyik lemaradhatott volna. A ketto MA egyezett, de SEMMILYEN allitas nem
 * kotote ossze oket -- tehat az egyezes szokas volt, nem garancia.
 *
 * Ezert a DTO mostantol a lathatosagi szabaly listajabol dolgozik: egy ertek
 * felvetele EGY helyen tortenik, es a validacio meg a szures nem tud
 * szetcsuszni.
 */
export { ASSET_DOCUMENT_TYPES } from "../../auth/partner-scope.util.js";

/**
 * A query sztring nem hordoz tömböt: egy érték sztringként, több érték tömbként
 * vagy egyetlen vesszős sztringként érkezik. Mindhármat ugyanarra hozzuk.
 *
 * Az üres darabokat eldobjuk, de az ÜRES EREDMÉNYT `undefined`-re visszük, nem
 * üres tömbre: egy `?departmentIds=` alak így „nem szűrünk" marad, és nem
 * változik némán „egyetlen sort sem adunk vissza" jelentésűvé.
 */
export function toIdList(value: unknown): string[] | undefined {
  const raw = Array.isArray(value) ? value : [value];
  const ids = raw
    .flatMap((item) => (typeof item === "string" ? item.split(",") : []))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return ids.length > 0 ? ids : undefined;
}

/**
 * A QUERY-BOL ERKEZO MATRICAKOD TAROLHATO ALAKJA.
 *
 * A BEMENET MEGENGEDOBB, MINT A TAROLT ALAK: a leolvaso es a billentyuzet
 * egyarant adhat kisbetut, es az EMBER ugyanannak a matricanak latja. A
 * felfele normalizalas ezt hozza egy alakra, ugyanazzal a fuggvennyel, amit a
 * `scan-label` vegpont hasznal -- nem egy masodik peldannyal.
 *
 * A ROSSZ ALAKOT VALTOZATLANUL ENGEDI TOVABB, ES EZ A LENYEGE. Ha `undefined`
 * lenne belole, a szuro CSENDBEN eltunne, es egy elgepelt kodra a valasz a
 * helyszin OSSZES eszkoze lenne -- egy hivo, aki az elso sort veszi, MASIK
 * eszkozt kapna, es semmi nem szolna. Igy viszont a `@Matches` utasitja el,
 * megnevezve, mi a baj.
 */
export function toStoredLabelCode(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return normalizeAssetLabelCode(value) ?? value;
}

export class AssetListQueryDto {
  @Type(() => Number) @IsInt() @Min(1) @IsOptional() page = 1;
  /**
   * A FELSŐ HATÁR 500 (Balázs, 2026-10-02 08:23 UTC: „a szülőeszköz lista
   * hosszát ki kell bővíteni mondjuk 350-re”; acrobot 26061). A szülő-választó
   * egy lapot kér; a BIO/OSV alatt ma 600 új eszköz áll, tehát 100-nál csonkolt.
   * Az alapérték 25 marad: a többi hívó nem változik.
   */
  @Type(() => Number) @IsInt() @Min(10) @Max(500) @IsOptional() pageSize = 25;
  @IsString() @IsOptional() search?: string;
  @IsIn(ASSET_OWNER_TYPES)
  @IsOptional()
  ownerType?: (typeof ASSET_OWNER_TYPES)[number];
  @IsString() @IsOptional() ownerId?: string;
  /**
   * MATRICA SZERINTI SZUKITES: `with` vagy `without`.
   *
   * MIERT VAN, HOLOTT MA NINCS HOZZA KEPERNYO. Balazs dontese szerint a
   * matrica a felvitelnel NEM kotelezo (2026-09-02 19:24), es az indok az,
   * hogy egy szerelo, akinel elfogyott a matrica, ne akadjon el a helyszinen.
   * EBBOL VISZONT KOVETKEZIK, hogy keletkezni fog egy halmaz, amit valakinek
   * vegig kell jarnia -- es egy szandekosan megengedett allapot CSENDBEN
   * halmozodik, ha semmi nem tudja megkerdezni.
   *
   * Ez a szuro teszi MEGKERDEZHETOVE. Most nehany sor; kesobb egy kulon kor.
   */
  @IsIn(["with", "without"])
  @IsOptional()
  label?: "with" | "without";
  /**
   * KATEGORIA SZERINTI SZUKITES -- KET KULON MEZO, ugyanaz az alak, mint a
   * matricanal fent.
   *
   * A `category` azt kerdezi, hogy VAN-E; a `categoryId` azt, hogy MELYIK. A
   * „nincs" ag nem elovigyazat: az atvezeto migracio szandekosan hagyja
   * `NULL`-on azt a sort, aminek a szoveges erteke egyetlen kategoriara sem
   * illeszkedett -- es az a halmaz csendben nőne, ha semmi nem tudna
   * rakerdezni.
   */
  @IsIn(["with", "without"])
  @IsOptional()
  category?: "with" | "without";
  @IsString() @IsOptional() categoryId?: string;
  /**
   * VAN-E / NINCS-E CSATOLMÁNYA (kártya 1277394e), a `documentType` fajtájából
   * vagy bármelyikből. A partner csak a neki látható fajtákat számolja
   * (`assetDocumentWhere`).
   */
  @IsIn(["with", "without"])
  @IsOptional()
  document?: "with" | "without";
  @IsIn(ASSET_DOCUMENT_TYPES)
  @IsOptional()
  documentType?: AssetDocumentTypeValue;
  /**
   * EGY KONKRET MATRICAKOD, PONTOS EGYEZESSEL.
   *
   * MIERT KULON A `search` MEZOTOL, HOLOTT AZ IS MEGTALALNA. A `search` EMBERI
   * mezo: reszleteket keres tobb oszlopban (`contains`), tehat egy otkarakteres
   * kodra MAS sor is illeszkedhet -- egy leltari szam, ami tartalmazza. Ez a
   * szuro viszont GEPI: a felulet azt kerdezi vele, hogy EZ A MATRICA ezen a
   * helyszinen all-e, es egy masik sor itt nem "kozeli talalat", hanem hibas
   * valasz. Ha a ketto egy mezo lenne, a `search` barmely kesobbi tagitasa
   * csendben megvaltoztatna a kod-alapu hozzaadas jelenteset.
   *
   * MIERT NEM ELEG HELYETTE A `scan-label` VEGPONT (merve 2026-09-16): az a kod
   * -> eszkoz lekepezest oldja fel, a RESZFA-TAGSAGOT nem. A valaszaban allo
   * `unit.path` NEVEKET hordoz, nem azonositokat, tehat a hivo nem tudja
   * eldonteni, hogy a talalat a valasztott helyszin ALATT all-e. A lista
   * viszont eppen azt tudja, es ugyanazt a reszfa-szabalyt hasznalja, mint a
   * mentes ellenorzese.
   */
  @Transform(({ value }) => toStoredLabelCode(value))
  @Matches(ASSET_LABEL_CODE_STORED_PATTERN, {
    message: ASSET_LABEL_CODE_SHAPE_MESSAGE,
  })
  @IsOptional()
  labelCode?: string;
  /**
   * A tulajdonos FAJTÁJA szerinti szűkítés, egyetlen értékkel: csak azok az
   * eszközök, amiknek a gazdája aktív, SZERVIZ-jelölt partner. Ugyanaz a
   * feltétel, mint a tulajdonos-választón (`SERVICE_OWNER_WHERE`), a második
   * használati helyén.
   *
   * KÜLÖN mező, és nem az `ownerType` kiterjesztése: az egy KONKRÉT tulajdonost
   * nevez meg az `ownerId`-vel együtt, ez pedig egy halmazt. Elhagyva a lista
   * változatlan marad -- a webes nyilvántartásnak a teljesség az értéke.
   */
  @IsIn(["SERVICE_PARTNER"]) @IsOptional() ownerScope?: "SERVICE_PARTNER";
  /**
   * A RENDEZES OSZLOPA ES IRANYA (Balazs kerese, 2026-09-16).
   *
   * A LISTA LAPOZVA JON, tehat a rendezes NEM lehet a bongeszoben: az az epp
   * latszo huszonot sort rendezne, es ugy nezne ki, mintha az egeszet tenne.
   * Ezert all a parameter itt, a lekerdezesen.
   *
   * ELHAGYVA a lista a ma is ervenyes alapertelmezest kapja (nev szerint
   * novekvo), tehat egy regi hivas beture ugyanazt adja.
   */
  @IsIn(ASSET_LIST_SORTS) @IsOptional() sort?: AssetListSort;
  @IsIn(ASSET_LIST_DIRECTIONS) @IsOptional() direction?: AssetListDirection;
  /**
   * A PARTNER ALEGYSÉGE, ÉS A SZŰRÉS A RÉSZFÁRA SZÓL, nem csak a megnevezett
   * csomópontra: a „Biodóm" alatti medencéken lógó eszközök is benne vannak.
   * Az indok a `unit-subtree.ts` jegyzetében áll -- röviden: az eszköz bármelyik
   * csomóponthoz köthető, tehát a pontos egyezés csendben hiányos listát adna.
   */
  @IsString() @IsOptional() departmentId?: string;
  /**
   * TÖBB ALEGYSÉG, ÉS A VÁLASZ A RÉSZFÁIK UNIÓJA.
   *
   * MIÉRT KELL A TÖBBES ALAK: a tulajdonos döntése szerint egy emberhez EGY VAGY
   * TÖBB fa-csomópont rendelhető, és ő azt és mindent alatta lát. Egy csomópont
   * tehát nem elég hatókörnek.
   *
   * KÜLÖN MEZŐ, ÉS NEM A `departmentId` KITERJESZTÉSE: a singularis név egy
   * értéket ígér, és a két mező együtt is megadható -- a szűrő az összes megadott
   * azonosító részfáinak az uniója. Így a meglévő hívások betűre változatlanok.
   *
   * Ismételt paraméterként (`?departmentIds=a&departmentIds=b`) és vesszővel
   * elválasztva is megadható: a query sztringben nincs tömb-típus, és egy
   * felület mindkét alakot természetesnek találja.
   */
  @Transform(({ value }) => toIdList(value))
  @IsString({ each: true })
  @IsOptional()
  departmentIds?: string[];
  @IsString() @IsOptional() aquariumId?: string;
  @IsString() @IsOptional() parentAssetId?: string;
  /**
   * A SZÜLŐ-VÁLASZTÓHOZ (acrobot 26045): az eszköz maga és minden
   * leszármazottja kimarad a listából, mert egyik sem lehet a szülője.
   */
  @IsString() @MinLength(1) @IsOptional() excludeSubtreeOf?: string;
  /**
   * AZ ALLAPOT-SZURO HAROM FAJTA ERTEKET VESZ FEL: egy konkret allapotot, az
   * `ALL` erteket, vagy az `IN_PLACE` erteket (minden, KIVEVE a kivezetettet --
   * a feluleten "Beepitett", Balazs kerese 2026-09-16). A jelentesuk az
   * `asset-status-filter.ts` fajlban all, egy helyen.
   */
  @IsIn([...ASSET_STATUSES, ...ASSET_LIST_STATUS_FILTERS])
  @IsOptional()
  status: (typeof ASSET_STATUSES)[number] | AssetListStatusFilter = "ACTIVE";
  @IsIn(ASSET_KINDS) @IsOptional() kind?: (typeof ASSET_KINDS)[number];
  @IsISO8601({ strict: true }) @IsOptional() dueBefore?: string;
}

/**
 * A tulajdonos-választó lekérdezése.
 *
 * A két mező EGYÜTT jelent valamit: egy MÁR RÖGZÍTETT eszköz tulajdonosa, akit a
 * lista akkor is tartalmazzon, ha ma nem lenne választható. A szerkesztő
 * képernyő küldi, az új felvétel nem.
 */
export class AssetOwnersQueryDto {
  @IsIn(ASSET_OWNER_TYPES)
  @IsOptional()
  ownerType?: (typeof ASSET_OWNER_TYPES)[number];
  @IsString() @IsOptional() ownerId?: string;
}

/**
 * A NÉV-ÜTKÖZÉS LEKÉRDEZÉSE, A MENTÉS ELŐTT (Balázs kérése, 2026-09-23 09:03).
 *
 * A `name` ugyanazt a mezőt kérdezi, amit a `CreateAssetDto.name` felvinne --
 * ezért ugyanaz a megkötés (`@MinLength(1)`), semmivel sem szigorúbb.
 */
export class AssetNameCheckQueryDto {
  @IsString() @MinLength(1) name!: string;
}

export class CreateAssetDto {
  /**
   * A KLIENS ALTAL ADOTT MUVELET-AZONOSITO, A HELYSZINI ROGZITES
   * IDEMPOTENCIA-KULCSA.
   *
   * ELHAGYHATO, ES EZ KIKOTES: a webes felvitel nem kuld kulcsot, es MA
   * MUKODIK. Kotelezove teve az urlapot is at kellene irni.
   *
   * AZ ALAK MEGENGEDOBB, MINT A MUNKALAP-SORE (`^[A-Za-z0-9_-]{8,64}$`), es ez
   * merve van: a telefon mai kulcsa `asset-create:<matricakod>:<ISO idopont>`
   * alaku, tehat KETTOSPONTOT es PONTOT is tartalmaz. Egy szukebb minta a
   * meglevo kliens-kulcsot utasitana el -- vagyis nem vedene, hanem elvagna.
   */
  @Matches(/^[A-Za-z0-9_.:-]{8,128}$/, {
    message:
      "A művelet-azonosító 8-128 karakter lehet: betű, szám, kötőjel, aláhúzás, pont és kettőspont.",
  })
  @IsOptional()
  clientOperationId?: string;
  @IsIn(ASSET_OWNER_TYPES) ownerType!: (typeof ASSET_OWNER_TYPES)[number];
  @IsString() @MinLength(1) ownerId!: string;
  /**
   * MIND AZ ÖT KÜLSŐ KULCS `@MinLength(1)`-GYEL -- ugyanaz a minta, mint a
   * `categoryId`/`functionId`-nél (acrobot mérése, 2026-09-23, kanban
   * 66c161e0). Ezek IS valódi idegen kulcsok (schema.prisma:
   * customerAddress/department/aquarium/parentAsset/productVariant, mind
   * `@relation`-nel), és a `validateReferences()` (service-assets.service.ts)
   * igazságérték szerint vizsgál (`if (input.x && ...)`), tehát egy `""`
   * ugyanúgy „nincs megadva"-ként megy át rajta, mint az `undefined` -- a
   * tárolóig VÉDELEM NÉLKÜL jutna, ahol egy valódi Postgres idegen kulcs áll.
   * Az eredmény `P2003` lenne, amit a `map()` hibakezelő NEM nevesít, tehát
   * 500-ként érne a hívóhoz, nem 400-ként.
   */
  @IsString() @MinLength(1) @IsOptional() customerAddressId?: string;
  /** A partner ALEGYSÉGE (a partner képernyőn ez a neve). Csak szerviz partner
   * tulajdonosnál értelmes; vevőnél a `customerAddressId` a pontosítás. */
  @IsString() @MinLength(1) @IsOptional() departmentId?: string;
  @IsString() @MinLength(1) @IsOptional() aquariumId?: string;
  @IsString() @MinLength(1) @IsOptional() parentAssetId?: string;
  @IsString() @MinLength(1) @IsOptional() productVariantId?: string;
  @IsIn(ASSET_KINDS) kind!: (typeof ASSET_KINDS)[number];
  @IsIn(ASSET_STATUSES) @IsOptional() status?: (typeof ASSET_STATUSES)[number];
  @IsIn(ASSET_CRITICALITIES)
  @IsOptional()
  criticality?: (typeof ASSET_CRITICALITIES)[number];
  @IsString() @MinLength(1) name!: string;
  /**
   * A KATEGORIA MOSTANTOL HIVATKOZAS, NEM SZOVEG.
   *
   * A szabad szoveg 110 eszkozon tiz kulonbozo erteket szult, de csak hat
   * volt valodi -- a masik negy elgepeles. A `category` szoveges mezo a
   * SEMABAN megmarad (a meglevo sorok miatt), de a felvitel mar NEM irja.
   */
  @IsString() @IsOptional() categoryId?: string | null;
  /**
   * A FUNKCIO -- FUGGETLEN A KATEGORIATOL, lasd az `AssetFunction` fejleceit.
   * Ugyanaz az alak, mint a `categoryId`-nel: nincs kozottuk kapcsolat.
   */
  @IsString() @IsOptional() functionId?: string | null;
  @IsString() @IsOptional() manufacturer?: string;
  @IsString() @IsOptional() model?: string;
  @IsString() @IsOptional() serialNumber?: string;
  /**
   * A PARTNER SAJÁT KÓDJA -- 2026-09-23-IG "inventoryNumber" NÉVEN ÁLLT.
   * Lásd a séma jegyzetét: a mező mindig ezt jelentette, csak a felirata
   * volt félrevezető ("Leltári szám").
   */
  @IsString() @IsOptional() partnerInternalCode?: string;
  /** AZ IGAZI LELTÁRI SZÁM, ÚJ MEZŐKÉNT. Lásd a séma jegyzetét. */
  @IsString() @IsOptional() inventoryNumber?: string;
  /**
   * Előre nyomtatott matrica kódja (egy betű és négy szám, pl. V2196). Az
   * ALAKOT a szolgáltatás ellenőrzi a közös `normalizeAssetLabelCode`
   * függvénnyel, nem itt egy második mintával: két minta két helyen pontosan
   * ott csúszna el, ahol senki nem nézi.
   *
   * A SZŰRŐ `@ValidateIf`, NEM `@IsOptional()` -- UGYANAZ A RÉS, AMIT acrobot
   * A MÓDOSÍTÓ OSZTÁLYON MEGTALÁLT (2026-09-16), CSAK A FELVITELI ÁGON.
   *
   * Az `@IsOptional()` a `null`-t ugyanúgy kihagyja, mint az `undefined`-ot.
   * A `null` így eljutott a tárolóig, ahol `input.labelCode === undefined`
   * HAMIS rá, a `normalizeAssetLabelCode` pedig `raw.trim()`-et hív rajta.
   * Mérve ezen az osztályon, 2026-09-16: nulla validációs hiba, majd
   * `TypeError: Cannot read properties of null (reading 'trim')` -- amit a
   * szolgáltatás `map` függvénye a végén továbbdob, tehát **500 lett volna,
   * nem 400**.
   *
   * ÉLES TÖRÉS NEM VOLT: a webes és a mobil kliens is `?? undefined` alakban
   * küldi. A határ viszont nyitva állt, és a módosító osztály megjegyzése azt
   * sugallta, hogy a csapda kezelve van -- egy zárnak látszó nyitott ajtó
   * rosszabb a nyilván nyitottnál.
   *
   * ÉS A TESTVÉREI (`model`, `serialNumber`) MARADNAK `@IsOptional()`-ön:
   * azokat az `optionalText` nyeli el, ami a `null`-t kezeli. A matrica azért
   * más, mert a normalizálója nem.
   */
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  labelCode?: string;
  /**
   * A BERENDEZES TELJESITMENYE, ES A MERTEKEGYSEGE.
   *
   * A KETTO EGYUTT MOZOG, es ezt a TABLA is orzi
   * (`Asset_performance_pairing_check`): egy "500" onmagaban nem informacio,
   * hanem talalgatasra hivas -- watt? liter per ora? A felallapotot a
   * szolgaltatas utasitja el, sajat mondattal, MIELOTT a CHECK uzenete
   * eljutna a felhasznalohoz.
   *
   * A szam SZOVEGKENT erkezik, es ez szandekos: a `number` a JSON-ban
   * lebegopontos, tehat egy `0.1`-es lepteku ertek mar az uton elcsuszhatna.
   * A `Decimal` oszlop pontosan azt tarolja, amit a kezelo beirt.
   */
  @IsString() @IsOptional() performance?: string;
  /**
   * A mezo neve NEM `unitId`: az MAR FOGLALT ezen a modellen, es a HELYSZINT
   * jelenti. Lasd a `UnitOfMeasure` sema-fejlecet.
   */
  @IsString() @IsOptional() performanceUnitId?: string;
  /**
   * A TERFOGAT, MINDIG m3-BEN. Az ALAKOT a szolgaltatas ellenorzi a kozos
   * `normalizePerformanceValue` fuggvennyel, nem itt egy masodik mintaval --
   * ugyanaz az indok, mint a `performance`-nel.
   */
  @IsString() @IsOptional() volume?: string;
  /**
   * AZ ARAMFELVETEL, AMPERBEN -- SZABAD SZOVEG ("6,15/5,5"), NINCS
   * ALAK-ELLENORZES. Lasd az `AssetDetail.currentDraw` fejleceit.
   */
  @IsString() @MaxLength(40) @IsOptional() currentDraw?: string;
  /** A BEKOTES. Lasd az `AssetDetail.phaseConnection` fejleceit. */
  @IsIn(ASSET_PHASE_CONNECTIONS)
  @IsOptional()
  phaseConnection?: (typeof ASSET_PHASE_CONNECTIONS)[number];
  /**
   * @deprecated A KORABBI, kW-BAN VEZETETT `powerConsumption` MEZO -- KIVEZETVE
   * (Balazs, 2026-10-21, kanban 541e2716; a kulcs sorsa: acrobot, 2026-10-22,
   * kanban 3cc20b59). A DTO-ban azert marad, es nem torlodik, mert a globalis
   * `forbidNonWhitelisted` miatt egy regi mobil-build (vagy egy offline sorban
   * rekedt, a frissites elott keszult mentes) 400-at kapna, es a sor soha nem
   * urulne. ELFOGADJUK ES ELDOBJUK: a tarolo nem olvassa, semmit nem ir belole
   * (a regi szam a migracioban mar atkerult az eredeti bejegyzesbe). A mezo
   * 2026-12-31 utan torolheto a DTO-bol is, ha mar nincs regi build.
   */
  @IsOptional() powerConsumption?: unknown;
  /**
   * A FOGYASZTAS EREDETI SZOVEGE -- SZABAD SZOVEG, NINCS ALAK-ELLENORZES.
   * Lasd az `AssetDetail.powerConsumptionRaw` fejleceit.
   */
  @IsString() @MaxLength(40) @IsOptional() powerConsumptionRaw?: string;
  /**
   * A TÁBLÁZAT ELSŐ OSZLOPA, NYERS SZÖVEGKÉNT. A felület felirata "FP /
   * Elektromos" (Balázs döntése, 2026-09-23 18:59) -- NEM "MAT kód": az a
   * forrás "Teljes lista" lapjának fejléce, de csak az LSS-lapokra igaz, a
   * Biodom lapjai "FP kód"-ot használnak.
   * Balázs kérése, 2026-09-23 (kanban 8c77cf3e): "kapjon saját mezőt", mert a
   * keresés (lásd `service-assets.repository.ts`) nem nézi a `notes`-t, tehát
   * egy oda írt kód gyakorlatilag megtalálhatatlan lenne.
   *
   * NINCS ALAK-ELLENŐRZÉS: a forrás vegyes ("10M", "30M/1-5", "13M"), sem
   * tiszta szám, sem egységes hosszúságú.
   */
  @IsString() @IsOptional() electricalCode?: string;
  @IsString() @IsOptional() description?: string;
  @IsISO8601({ strict: true }) @IsOptional() installedAt?: string;
  @IsISO8601({ strict: true }) @IsOptional() purchasedAt?: string;
  @IsISO8601({ strict: true }) @IsOptional() warrantyExpiresAt?: string;
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  serviceIntervalDays?: number;
  @IsISO8601({ strict: true }) @IsOptional() lastServicedAt?: string;
  @IsISO8601({ strict: true }) @IsOptional() nextServiceAt?: string;
  /**
   * A KARBANTARTÁS GYAKORISÁGA FAJTÁNKÉNT, HÓNAPBAN (kártya c8f4ec0c): a megléte a fajta bekapcsolása. Ha bármelyik
   * meg van adva, a `nextServiceAt`-ot a szerver számolja (a bekapcsolt fajták legkorábbi esedékessége), a kézzel
   * megadott érték nem érvényesül.
   */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ASSET_MAINTENANCE_MAX_MONTHS)
  @IsOptional()
  preventiveIntervalMonths?: number;
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ASSET_MAINTENANCE_MAX_MONTHS)
  @IsOptional()
  generalIntervalMonths?: number;
  @IsString() @IsOptional() notes?: string;
}

export class UpdateAssetDto {
  @IsIn(ASSET_OWNER_TYPES)
  @IsOptional()
  ownerType?: (typeof ASSET_OWNER_TYPES)[number];
  @IsString() @MinLength(1) @IsOptional() ownerId?: string;
  /**
   * MIND AZ ÖT KÜLSŐ KULCS `@MinLength(1)`-GYEL -- lásd a `CreateAssetDto`
   * jegyzetét, betűre ugyanaz az indok. A `null` TOVÁBBRA IS engedett (törli
   * a kötést): az `@IsOptional()` a `null`-t és az `undefined`-et egyaránt
   * ellenőrzés nélkül engedi át, tehát a `@MinLength(1)` csak a NEM üres, NEM
   * null "" esetet bírálja el.
   */
  @IsString() @MinLength(1) @IsOptional() customerAddressId?: string | null;
  /** `null` törli a kötést, a mező elhagyása érintetlenül hagyja. */
  @IsString() @MinLength(1) @IsOptional() departmentId?: string | null;
  @IsString() @MinLength(1) @IsOptional() aquariumId?: string | null;
  @IsString() @MinLength(1) @IsOptional() parentAssetId?: string | null;
  @IsString() @MinLength(1) @IsOptional() productVariantId?: string | null;
  @IsIn(ASSET_KINDS) @IsOptional() kind?: (typeof ASSET_KINDS)[number];
  @IsIn(ASSET_STATUSES) @IsOptional() status?: (typeof ASSET_STATUSES)[number];
  @IsIn(ASSET_CRITICALITIES)
  @IsOptional()
  criticality?: (typeof ASSET_CRITICALITIES)[number];
  @IsString() @MinLength(1) @IsOptional() name?: string;
  /**
   * `@MinLength(1)`, UGYANAZ, MINT A `name`-EN -- egy üres szöveg itt sem
   * "nincs kategória" jelentéssel bír, hanem érvénytelen bemenet.
   *
   * A `null` TOVÁBBRA IS ENGEDETT: az `@IsOptional()` a `null`-t és az
   * `undefined`-et is átengedi ELLENŐRZÉS NÉLKÜL (lásd a `labelCode`
   * fejlécét fentebb), tehát a `@MinLength(1)` csak a NEM üres, NEM null
   * eseteket bírálja el -- pontosan a `""` az egyetlen új elutasítás.
   *
   * MIÉRT KELLETT (acrobot mérése, 2026-09-23, a #1030 átvételekor): a
   * repository korábban `input.categoryId || null` alakban állt, ami az
   * `""`-t is `null`-ra vitte -- CSENDBEN. A javítás után a repository a
   * DTO-értéket közvetlenül adja tovább, tehát `""` nélküle a Prisma elé
   * kerülne, és idegen kulcs -- nem érvényesítési -- hibát, 500-at adna.
   * A határ a DTO dolga, nem a repository-é: itt utasítjuk el, mielőtt a
   * kérdés egyáltalán eljutna odáig.
   */
  @IsString() @MinLength(1) @IsOptional() categoryId?: string | null;
  /** A FUNKCIO -- FUGGETLEN A KATEGORIATOL, ugyanaz az alak, mint fent. */
  @IsString() @MinLength(1) @IsOptional() functionId?: string | null;
  @IsString() @IsOptional() manufacturer?: string | null;
  @IsString() @IsOptional() model?: string | null;
  @IsString() @IsOptional() serialNumber?: string | null;
  /** A PARTNER SAJÁT KÓDJA -- lásd a create DTO jegyzetét. */
  @IsString() @IsOptional() partnerInternalCode?: string | null;
  /** AZ IGAZI LELTÁRI SZÁM -- lásd a create DTO jegyzetét. */
  @IsString() @IsOptional() inventoryNumber?: string | null;
  /**
   * Előre nyomtatott matrica kódja, UTÓLAG is. Az ALAKOT a szolgáltatás
   * ellenőrzi a közös `normalizeAssetLabelCode` függvénnyel, nem itt egy
   * második mintával -- ugyanaz az indok, mint a `CreateAssetDto`-nál.
   *
   * A MEZŐ ELHAGYÁSA ÉRINTETLENÜL HAGYJA a meglévő matricát. Egy ÜRES SZÖVEG
   * viszont NEM azt jelenti, hogy "nincs matrica", hanem hogy érvénytelen kód:
   * a felvitelnél ugyanez a szabály áll a webes űrlapon.
   *
   * ÉS ITT SZÁNDÉKOSAN NINCS `| null`, holott a többi mezőn ott van. A `null`
   * ezen az osztályon azt jelenti, hogy "töröld a kötést" -- a matrica
   * LESZEDÉSE viszont ebben a körben nem készült el, és az ok nem a mechanika:
   * az esemény-naplónak NINCS NEVE rá. Az egyetlen létező típus a
   * `LABEL_ASSIGNED`, ami épp az ellenkezőjét mondja, egy `LABEL_RELEASED`
   * felvétele pedig séma-migráció.
   *
   * === A `@ValidateIf` NEM DÍSZ, ÉS AZ `@IsOptional()` NEM HELYETTESÍTI ===
   *
   * Itt korábban `@IsString() @IsOptional()` állt, a megjegyzés pedig azt
   * ígérte, hogy egy `null` "hangosan elbukik a validáción". NEM BUKOTT EL: az
   * `@IsOptional()` dokumentált viselkedése, hogy a `null` értéket UGYANÚGY
   * kihagyja, mint az `undefined`-ot.
   *
   * MÉRVE ezen az osztályon (class-validator 0.15.1): a hiányzó mező, az
   * `undefined`, a `null`, az üres szöveg és a `V2196` MIND átment; egyedül
   * egy szám bukott el ("labelCode must be a string").
   *
   * A következménye nem elméleti volt. A `null` így eljutott a tárolóig, ahol
   * `input.labelCode !== undefined` IGAZ rá, és a `normalizeAssetLabelCode`
   * `raw.trim()` hívása `TypeError`-t dobott -- amit a szolgáltatás `map`
   * függvénye a végén továbbdob, tehát **500 lett belőle, nem 400**. És a
   * `null` nem kitalált eset: ezen az osztályon MINDEN testvér `string | null`,
   * és a webes szerkesztő minden szöveges mezőre ezt az alakot küldi.
   *
   * A `@ValidateIf` az `undefined`-ra kapcsolja KI az ellenőrzést, a `null`-ra
   * nem -- így a mező azt csinálja, amit a fenti bekezdés ígér. Aki ezt valaha
   * "egyszerűsítené" vissza `@IsOptional()`-ra, csendben újranyitja a rést;
   * ezért áll mellette állítás is (`asset-update-dto.spec.ts`).
   *
   * (acrobot mérése, 2026-09-16, a #715 átvételekor. Visszamértem ezen az
   * osztályon: a táblázata betűre kijött.)
   */
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  labelCode?: string;
  /**
   * A BERENDEZES TELJESITMENYE, ES A MERTEKEGYSEGE.
   *
   * A KETTO EGYUTT MOZOG, es ezt a TABLA is orzi
   * (`Asset_performance_pairing_check`): egy "500" onmagaban nem informacio,
   * hanem talalgatasra hivas -- watt? liter per ora? A felallapotot a
   * szolgaltatas utasitja el, sajat mondattal, MIELOTT a CHECK uzenete
   * eljutna a felhasznalohoz.
   *
   * A `null` MIND A KET mezon a TORLEST jelenti, a tobbi mezovel egyezoen --
   * es a ketto CSAK EGYUTT torolheto, ugyanabbol az okbol.
   *
   * A szam SZOVEGKENT erkezik, es ez szandekos: a `number` a JSON-ban
   * lebegopontos, tehat egy `0.1`-es lepteku ertek mar az uton elcsuszhatna.
   * A `Decimal` oszlop pontosan azt tarolja, amit a kezelo beirt.
   */
  /**
   * A SZURO A `null`-T ATENGEDI, A `labelCode`-dal ELLENTETBEN -- es a ket
   * ellentetes alak ugyanabbol a szabalybol jon: a `null` ezen az osztalyon
   * TORLEST jelent, es itt a torles LETEZIK (a matricanal nem). Ezert a
   * feltetel `undefined` ES `null` eseten hagyja ki az ellenorzest, nem csak
   * `undefined`-nal.
   */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  performance?: string | null;
  /**
   * A mezo neve NEM `unitId`: az MAR FOGLALT ezen a modellen, es a HELYSZINT
   * jelenti. Lasd a `UnitOfMeasure` sema-fejlecet.
   */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  performanceUnitId?: string | null;
  /**
   * A TERFOGAT -- ugyanaz az alak, mint a `performance`-nel: `null` torol,
   * az ALAKOT a szolgaltatas ellenorzi a kozos `normalizePerformanceValue`
   * fuggvennyel.
   */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  volume?: string | null;
  /**
   * AZ ARAMFELVETEL (A, szabad szoveg) -- `null` torol, a mezo elhagyasa
   * erintetlenul hagyja.
   */
  @IsString()
  @MaxLength(40)
  @IsOptional()
  currentDraw?: string | null;
  /** A BEKOTES -- `null` torol, a mezo elhagyasa erintetlenul hagyja. */
  @IsIn(ASSET_PHASE_CONNECTIONS)
  @IsOptional()
  phaseConnection?: (typeof ASSET_PHASE_CONNECTIONS)[number] | null;
  /** @deprecated Elfogadva es eldobva (2026-12-31 utan torolheto) -- lasd a `CreateAssetDto` jegyzetet. */
  @IsOptional() powerConsumption?: unknown;
  /**
   * A FOGYASZTAS EREDETI SZOVEGE -- SZABAD SZOVEG, NINCS ALAK-ELLENORZES.
   */
  @IsString()
  @MaxLength(40)
  @IsOptional()
  powerConsumptionRaw?: string | null;
  /**
   * A TÁBLÁZAT ELSŐ OSZLOPA -- lásd a `CreateAssetDto` jegyzetét. A `null` itt
   * is TÖRLÉST jelent, a mező elhagyása érintetlenül hagyja.
   */
  @IsString() @IsOptional() electricalCode?: string | null;
  @IsString() @IsOptional() description?: string | null;
  @IsISO8601({ strict: true }) @IsOptional() installedAt?: string | null;
  @IsISO8601({ strict: true }) @IsOptional() purchasedAt?: string | null;
  @IsISO8601({ strict: true }) @IsOptional() warrantyExpiresAt?: string | null;
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  serviceIntervalDays?: number | null;
  @IsISO8601({ strict: true }) @IsOptional() lastServicedAt?: string | null;
  @IsISO8601({ strict: true }) @IsOptional() nextServiceAt?: string | null;
  /** `null` kikapcsolja a fajtát, szám bekapcsolja vagy átírja; a hiányzó mező nem változtat (kártya c8f4ec0c). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ASSET_MAINTENANCE_MAX_MONTHS)
  @IsOptional()
  preventiveIntervalMonths?: number | null;
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ASSET_MAINTENANCE_MAX_MONTHS)
  @IsOptional()
  generalIntervalMonths?: number | null;
  @IsString() @IsOptional() notes?: string | null;
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
}

/**
 * ESZKÖZ HOZZÁRENDELÉSE/LEVÉTELE EGY AKVÁRIUMRÓL -- KÜLÖN, SZŰK DTO,
 * NEM AZ `UpdateAssetDto` ÚJRAHASZNÁLÁSA.
 *
 * Ez a végpont a portál `service.asset.aquarium-assign` joga alatt áll
 * (lásd `packages/types` `auth.ts` fejlécét) -- ha a hívó a TELJES
 * `UpdateAssetDto`-t küldhetné be, a mező-szintű szűkítés látszat lenne: a
 * kliens ALAKJA korlátozná a felületet, nem a szerver. Ez a DTO ezért
 * KIZÁRÓLAG az `aquariumId`-t és a kötelező `expectedUpdatedAt` mező-szintű
 * ütközés-védelmet ismeri (lásd `asset-field-conflict.ts`).
 *
 * A `@ValidateIf`, NEM `@IsOptional()` -- UGYANAZ A MINTA, ÉS UGYANAZÉRT,
 * MINT AZ `UpdateAssetDto` `labelCode` MEZŐJÉNÉL (lásd ott a fejlécet): az
 * `@IsOptional()` a `null`-t ÉS az `undefined`-et is egyformán átengedné,
 * itt viszont a `null` ÉRVÉNYES ÉRTÉK ("vedd le az akváriumról"), az
 * `undefined` (a mező elhagyása) pedig HIBA -- ennek a végpontnak nincs
 * "ne változtass semmit" ága, mint a teljes PATCH-nek.
 */
export class AssignAssetAquariumDto {
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MinLength(1)
  aquariumId!: string | null;
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
}

export class UploadAssetDocumentDto {
  /**
   * A KARBANTARTÁSI LAP, AMELYIK MIATT A SZERVIZ MUNKALAP FELKERÜL (kártya e8d15fd8): csak `type=SERVICE_WORKSHEET` mellett adható meg és ott kötelező; az eszköz a laphoz tartozzon.
   */
  @IsString() @IsOptional() serviceJobId?: string;

  /**
   * A TELEFON MŰVELET-AZONOSÍTÓJA (barracuda 63979): a sorból újraküldött feltöltés a korábbi sort kapja vissza, nem egy második példányt.
   * Ugyanaz a minta, mint a munkalap-feltöltésnél; kulccsal egy kérés egy fájlt vihet.
   */
  @Matches(/^[A-Za-z0-9_.:-]{8,128}$/, {
    message:
      "A művelet-azonosító 8-128 karakter lehet: betű, szám, kötőjel, aláhúzás, pont és kettőspont.",
  })
  @IsOptional()
  clientOperationId?: string;

  /**
   * A FAJTA ELHAGYHATO, ES HA HIANYZIK, A FAJL DONTI EL.
   *
   * === KET DOLGOT OLD MEG EGYSZERRE, ES A MASODIK KULON LELET ===
   *
   * 1. A FENYKEP-FAJTA (a kert munka). A partner mostantol latja az eszkozerol
   *    keszult kepeket; ehhez a kepnek `PHOTO` fajtat kell kapnia. Ha a
   *    feltolto nem mond fajtat, a bajtokbol dol el: kep -> PHOTO, minden mas
   *    -> OTHER (`assetDocumentKindForUpload`).
   *
   * 2. A PARTNER-FELTOLTES 400-AS HIBAJA. Ez a mezo eddig KOTELEZO volt, a
   *    partner-feluleten viszont nincs fajta-valaszto: az onnan erkezo keres
   *    `type` nelkul jott, es a validacio 400-zal elutasitotta. Ezt Balazs NEM
   *    kerte, es kulon leletkent all a PR leirasaban -- ugyanaz a sor javitja,
   *    de nem a fenykep-munka mellekhatasa.
   *
   * MIERT NEM ALLANDO AZ ALAPERTELMEZES (`OTHER` vagy `PHOTO`): mert akkor a
   * fajta nem a fajlrol allitana valamit, hanem a KLIENSROL -- hogy olyan
   * felulet kuldte, ami nem valaszt tipust. Az a nev hazudna, amint egy masik
   * kliens is igy kuld. A teljes indoklas a fuggveny fejlecen all.
   *
   * ELTER A KET TESTVER-DTO ALAKJATOL, es ez tudatos: azok allando
   * alapertelmezest visznek, ami egy FELTETELEZESEN all (hogy a telefonrol
   * erkezo feltoltes mindig fenykep). A mienk a FAJL tulajdonsagan. A testverek
   * kesobb atvehetik; ez a kartya nem nyul hozzajuk.
   */
  @IsIn(ASSET_DOCUMENT_TYPES)
  @IsOptional()
  type?: (typeof ASSET_DOCUMENT_TYPES)[number];

  /**
   * A FELIRAT MAR A FELTOLTESKOR MEGADHATO.
   *
   * EGY KERESRE EGY FELIRAT: a vegpont egyszerre tiz fajlt fogad, es ez az egy
   * szoveg MINDEGYIKRE rakerul. Aki darabonkent mast ir, a szerkeszto uton
   * teszi (`PATCH`), vagy egyesevel tolt fel. A fajlonkenti, tomb-alaku felirat
   * SZANDEKOSAN nem szerepel: a multipart mezok sorrendje nem garantalja az
   * igazitast a fajlokhoz, es egy elcsuszott felirat NEM hibazna -- csak rossz
   * fajlra kerulne.
   */
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  @IsOptional()
  caption?: string;
}

/**
 * A FELIRAT UTOLAGOS ATIRASA EGY ESZKOZ-CSATOLMANYON.
 *
 * A HIANYZO MEZO ES A `null` UGYANAZT JELENTI: toroljem a feliratot. Ez a
 * vegpont EGY mezot ir, tehat nincs mit megkulonboztetni.
 */
export class UpdateAssetDocumentCaptionDto {
  @ValidateIf((_, ertek) => ertek !== null && ertek !== undefined)
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  caption?: string | null;
}

/**
 * MATRICAK KIADASA. Egy nyomtatott iv kodjai egy hivasban.
 *
 * A FELSO HATAR NEM ONKENYES: egy iv legfeljebb nehany szaz matricat hordoz,
 * es egy korlatlan lista egy elgepelt ciklusbol is erkezhet. A hatar itt all,
 * a DTO-ban, hogy a szolgaltatas ne egy mar beolvasott, tetszoleges meretu
 * tombbel talalkozzon.
 */
export class IssueAssetLabelsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  codes!: string[];
}

/** A szabad matricak lekerdezesenek hatara. */
export class FreeAssetLabelsQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  @IsOptional()
  limit?: number;
}

/**
 * UJ MATRICA-TETEL GENERALASA.
 *
 * A felso hatar a kozos csomagbol jon, nem itt beirt szam: a felulet ES a
 * szerver ugyanazt a korlatot kell mondja, kulonben a felhasznalo azt latja,
 * hogy az urlap atengedi, a mentes meg elutasitja.
 */
export class IssueAssetLabelBatchDto {
  @Type(() => Number)
  @IsInt()
  @Min(ASSET_LABEL_BATCH_MIN)
  @Max(ASSET_LABEL_BATCH_MAX)
  count!: number;
}

/** A korabbi generalasok listaja. */
export class AssetLabelBatchQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit?: number;
}
