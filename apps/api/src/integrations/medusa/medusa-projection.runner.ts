/**
 * A VETITES FUTTATOJA: a parancs TORZSE, a belepesi pontja nelkul.
 *
 * MIERT KULON MODUL. A `medusa-projection.cli.ts` ket dolgot csinalt egyszerre:
 * volt egy belepesi pontja (`process.argv`, `$disconnect`, `process.exit`) es
 * egy hatszaz soros torzse. Az elso CSAK parancssorbol hivhato; a masodikat az
 * utemezonek is hivnia kell majd. Amig egy fajlban alltak, a torzs orokolte a
 * belepesi pont korlatait.
 *
 * A SOROK BETURE VALTOZATLANOK, es ezt nem allitom, hanem MERTEM:
 * `agents/nautilus/scripts/mozgatas-azonos.sh` a regi es az uj tartomanyt
 * sorhalmazkent veti ossze, es a kulonbseg tetelesen all a PR torzseben.
 */
import {
  describeVariantMeasures,
  loadWrittenMeasures,
  sameLedger,
  saveWrittenMeasures,
  variantMeasuresFor,
  type MeasureLedgerDatabase,
  type MeasureSourceDatabase,
} from "./medusa-variant-measures.js";
import { imageTextsFor } from "./medusa-image-texts.js";
import { prisma } from "@acropora/database";

import {
  decideProductCategories,
  describeMissingCategoryMapping,
  planProductCategories,
} from "./medusa-category.policy.js";
import {
  decideMedusaBarcode,
  vonalkodSorKiirhato,
  type MedusaBarcodeDecision,
  vonalkodAlakjai,
  describeBlockedBarcode,
  describeSkippedBarcode,
} from "./medusa-barcode.policy.js";
import {
  barcodesFromProductBarcode,
  decideVariantBarcodes,
} from "./medusa-variant-barcode.js";
import type {
  VariantBarcodeSyncReport,
  DefaultVariantTitleReport,
  VariantOmnibusSyncReport,
} from "./medusa-product-projection.service.js";
import type { LowestPriceDatabase } from "../../products/price-history/lowest-price.reader.js";
import { livestockArrivalMetadata } from "./medusa-livestock-arrival.js";
import {
  type ArrivalReceiptSource,
  latestArrivalReceipts,
  livestockArrivedMetadata,
} from "./medusa-livestock-arrived.js";
import {
  husbandryMetadata,
  projectHusbandryEnabled,
} from "./medusa-husbandry.js";
import {
  deriveLivestockKind,
  liveAnimalKindSubtrees,
} from "./medusa-livestock.policy.js";
import { shippingSettingsClientFromEnvironment } from "../../webshop-shipping-settings/webshop-shipping-settings.client.js";
import {
  omnibusInputsFor,
  omnibusProjectionEnabled,
  readOmnibusMinHistoryDays,
} from "./medusa-variant-omnibus.js";
import {
  betoltTiltoLista,
  tiltottKodBarmelyikValtozaton,
} from "./medusa-vetitesi-szuro.js";
import {
  decideMedusaBrandCollection,
  describeMissingBrandMapping,
  MEDUSA_BRAND_REFERENCE,
} from "./medusa-brand.policy.js";
import { isKnownCatalogAuthority } from "./medusa-publication.policy.js";
import {
  describeMedusaFailure,
  MedusaAdminHttpError,
  MedusaConfigurationError,
  type MedusaAdminClient,
} from "./medusa-admin.client.js";
import { MedusaConnectionError } from "./medusa-connection.types.js";
import { MedusaCredentialProvider } from "./medusa-credential.provider.js";
import {
  MEDUSA_PRODUCT_REFERENCE,
  MedusaProductLinkRepository,
} from "./medusa-product-link.repository.js";
import type { ShippingAttributesCliDatabase } from "./medusa-shipping-attributes.cli.js";
import { MedusaShippingAttributesService } from "./medusa-shipping-attributes.service.js";
import {
  carryBrandPage,
  type BrandPagesDatabase,
} from "./medusa-brand-pages.js";
import {
  describeBrandLink,
  MedusaBrandModuleService,
} from "./medusa-brand-module.service.js";
import {
  OS_BRAND_FOR_SHOP_SELECT,
  type OsBrandForShop,
} from "./medusa-brand-module.policy.js";
import { MedusaShippingOnCreate } from "./medusa-shipping-on-create.js";
import {
  MedusaProductProjectionService,
  stoppedProductIsRunFailure,
  type ProjectionPublicationReport,
} from "./medusa-product-projection.service.js";
import {
  MEDUSA_STOREFRONT_SALES_CHANNEL_ENV,
  storefrontSalesChannelId,
} from "./medusa-sales-channel.config.js";
import {
  imageBlockChanged,
  imageBlockUpdate,
  NO_IMAGE_ROW_BLOCK,
} from "./medusa-image-block.js";
import { isAcroporaMasteredProduct } from "../../products/catalog-authority.js";
import { createDocumentStore } from "../../service-assets/document-store/document-store.provider.js";
import { MedusaImageLinkRepository } from "./medusa-image-link.repository.js";
import {
  decideMedusaAccessoryIds,
  relationFieldsForProjection,
  decideMedusaSimilarIds,
  describeMissingAccessoryMapping,
  describeMissingSimilarMapping,
} from "./medusa-relations.policy.js";
import { rewriteSavedImageSources } from "./medusa-description-images.js";
import {
  buildSkuLookup,
  decidePackageComponents,
  describeMissingPackageComponents,
  packageComponentRows,
  packageComponentsMetadataValue,
} from "./medusa-package-components.policy.js";
import {
  parseBatchArguments,
  selectBatchTargets,
} from "./medusa-projection-batch.js";
import {
  isWysiwygProduct,
  wysiwygSubtreeIds,
} from "./medusa-wysiwyg.policy.js";
import { projectedCopy } from "../../products/knowledge/knowledge.policy.js";
import {
  MedusaProductKnowledgeService,
  knowledgeRowsFor,
  projectKnowledgeEnabled,
} from "./medusa-product-knowledge.service.js";
import { PrismaWebshopSlugStore } from "../../products/slug/webshop-slug.repository.js";
import { WebshopSlugService } from "../../products/slug/webshop-slug.service.js";
import {
  loadOldShopLinkRules,
  rewriteOldShopLinks,
  type OldShopLinkRules,
} from "./medusa-description-links.js";
import {
  copyProductImages,
  type ImageCopyOutcome,
} from "./product-image-copier.js";
import { publishProductImages } from "./product-image-publisher.js";
import {
  describeCredentialFailure,
  medusaClientForProjection,
  storedCredentialProvider,
} from "./medusa-projection.credentials.js";

/**
 * A publikációs rész a jelentés sorában.
 *
 * Külön, exportált függvény, és nem a parancs törzsébe írt néhány sor: egy
 * jelentés-szöveg, ami csak egy adatbázissal és egy hálózattal mérhető, nem
 * mérhető. A brief 11. tesztje pont ezt a szöveget követeli meg.
 *
 * Egy "updated" sor önmagában nem mondja meg, mi lett a termékkel: attól még
 * lehet draft és lekötve. A csatorna NEVE azért van benne, mert egy rossz, de
 * létező azonosítót ez mutat meg - és nem egy ellenőrzés, ami egy jogos
 * átnevezésre is pirosodna.
 */
export function describePublication(
  publication: ProjectionPublicationReport,
): string {
  /**
   * A NÉV a LEKÖTÉSNÉL IS kiíródik, és ezt a brief javította ki rajtam.
   *
   * Az első változatom a lekötésnél elhagyta, azzal az indokkal, hogy a név
   * odatartozást sugallna. Ez gyengébb érv annál, amit cserébe elveszít: a
   * névre pontosan azért van szükség, hogy egy ROSSZ, de létező csatorna
   * azonosító kiderüljön - és a lekötés ugyanolyan művelet egy csatornán,
   * mint a hozzákötés. Aki egy másik bolt csatornájáról köt le egy terméket,
   * annak ugyanúgy látnia kell, melyikről.
   */
  const action =
    publication.salesChannel === "attach" ? "attached" : "detached";

  return [
    `publication: ${publication.status}`,
    `sales channel: ${action} -> ${publication.salesChannelName}`,
    `reason: ${publication.reason}`,
  ].join("\n      ");
}

/**
 * Cikkszámból termékazonosító - és a KÉT SIKERTELEN ESET KÜLÖN.
 *
 * Eddig mindkettő `null` volt, és egyetlen mondatot kapott: „nincs ilyen
 * cikkszámú aktív változat". A mondat IGAZ volt, de KÉT különböző állapotot
 * fedett, és a teendő nem ugyanaz: ha nincs ilyen cikkszám, elgépelés vagy
 * rossz termék; ha van, de inaktív, akkor a cikkszám jó és aktiválni kell.
 *
 * A lekérdezés nem változik (`findUnique` a cikkszámra, ami egyedi oszlop) -
 * csak nem dobjuk el azt, amit már úgyis megmértünk.
 */
type SkuLookup =
  | { found: true; productId: string }
  | { found: false; reason: "no-such-sku" | "variant-inactive" };

async function resolveBySku(sku: string): Promise<SkuLookup> {
  const variant = await prisma.productVariant.findUnique({
    where: { sku },
    select: { productId: true, isActive: true },
  });
  if (!variant) return { found: false, reason: "no-such-sku" };
  if (!variant.isActive) return { found: false, reason: "variant-inactive" };
  return { found: true, productId: variant.productId };
}

/** Melyik sikertelen eset áll fenn, embernek. Exportált, hogy mérhető legyen. */
/**
 * A CSATORNA-SOR HAT MEZOJE -> A VETITES BEMENETE, EGY TISZTA FUGGVENYBEN.
 *
 * KULON FUGGVENY, ES EZ MERESI KERDES, NEM STILUS. Egy tiszta fuggveny allitasa
 * NEV SZERINT tud pirosodni; a torzsbe irt lekepezes rontasa csak akkor, ha a
 * torzs-teszt eppen azt a mezot nezi.
 *
 * AZ EREDETI INDOKOM AZOTA ELAVULT, ES AZ EN SAJAT VALTOZASOM MIATT. Ez a
 * bekezdes korabban azt mondta, hogy a torzs a `prisma`-t MODUL-SZINTU importbol
 * veszi, tehat eles adatbazis nelkul nem merheto. A `db` parameter (2026-09-04)
 * ezt megszuntette: a torzs MA MERHETO. A kovetkeztetes valtozatlan, az OKA mas
 * -- es egy megjegyzes, ami egy azota bezart lyukat ir le, rosszabb a semminel.
 *
 * A hianyzo sor NEM hibaallapot: egy termeknek nem kotelezo UNAS-csatorna sora
 * lennie, es akkor mind a hat ertek `null`.
 */
export interface UnasChannelRow {
  slug: string | null;
  seoRobots: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  seoKeywords: string | null;
  productUrl: string | null;
}

export interface UnasChannelProjection {
  slug: string | null;
  seoRobots: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  seoKeywords: string | null;
  unasProductUrl: string | null;
}

/**
 * A VALTOZAT MEZOI -> A VETITES BEMENETE, EGY TISZTA FUGGVENYBEN.
 *
 * UGYANAZ AZ OK, MINT A CSATORNA-SORNAL: egy tiszta fuggveny allitasa nev
 * szerint pirosodik. A kalibracio elso koreben a torzsbe irt lekepezes rontasa
 * NULLA allitast dontott pirosra -- akkor azert, mert a torzs merhetetlen volt,
 * ma azert, mert a torzs-teszt a fo utat jarja, nem minden mezot.
 *
 * A SZORZO ITT VALIK SZOVEGGE, es ez a fuggveny egyetlen nem trivialis lepese: a
 * `Decimal` a Prisma tipusa, a metaadat viszont kulcs-ertek parokat tart. A
 * `toString` a TAROLT pontossagot adja vissza, nem egy talalgatast -- egy
 * `Number()` konverzio hat tizedesnel csendben kerekitene.
 */
export interface ValtozatMezok {
  unit?: string | null;
  secondaryUnit?: string | null;
  secondaryUnitFactor?: { toString(): string } | null;
}

export interface ValtozatProjekcio {
  unit: string | null;
  secondaryUnit: string | null;
  secondaryUnitFactor: string | null;
}

export function projectValtozatMezok(
  valtozat: ValtozatMezok | undefined,
): ValtozatProjekcio {
  return {
    unit: valtozat?.unit ?? null,
    secondaryUnit: valtozat?.secondaryUnit ?? null,
    secondaryUnitFactor: valtozat?.secondaryUnitFactor?.toString() ?? null,
  };
}

/**
 * A RENDELESI KORLATOK A TUKORBOL, MAR SZOVEGKENT.
 *
 * KULON, EXPORTALT TISZTA FUGGVENY, ugyanabbol az okbol, mint a valtozat-mezok
 * es a csatorna-sor lekepezese: a torzsbe irt lekepezes rontasara csak akkor
 * szolna valami, ha a torzs-teszt eppen ezt a harom mezot nezne -- es nem nezi.
 *
 * A HAROM MEZO A `UnasProductSnapshot` MODELLEN UL, nem a varianson es nem a
 * terméken -- ezert jon MASIK relaciobol, mint a mertekegyseg.
 *
 * A NEGYEDIK, az `initialOrderQuantity`, MA MAR NEM LETEZIK. Merve holt volt
 * (nulla iras, nulla olvasas, a UNAS kliens ki sem bontotta), ezert a
 * `20260917233000_drop_dead_unas_snapshot_columns` migracio eldobta, az eles
 * adatbazisbol is. Nincs mit atvinni belole, es nincs rajta mit eldonteni.
 *
 * A MONDAT ELOZO ALAKJA AZT ALLITOTTA, HOGY AZ OSZLOP MEG LETEZIK es hogy a
 * torlese meg nyitott dontes. A megirasakor igaz volt, es egy KESOBBI lepes
 * tette hamissa -- ezert all itt a migracio NEVE, szam helyett: egy darabszam
 * ("ket elofordulasa van") a kovetkezo mozgatasnal megint hazudni fog.
 */
export interface TukorKorlatok {
  minimumOrderQuantity?: { toString(): string } | null;
  maximumOrderQuantity?: { toString(): string } | null;
  orderQuantityStep?: { toString(): string } | null;
}

export interface KorlatProjekcio {
  minimumOrderQuantity: string | null;
  maximumOrderQuantity: string | null;
  orderQuantityStep: string | null;
}

/** The OS's own order limits on the product (`Product.ownMinimumOrderQuantity`, `ownOrderQuantityStep`), written only by the OS. */
export interface SajatKorlatok {
  ownMinimumOrderQuantity?: { toString(): string } | null;
  ownOrderQuantityStep?: { toString(): string } | null;
}

/**
 * AZ OS SAJAT KORLATA ELOBB, MEZONKENT (acrobot 77810, kartya 53e6be68): a minimum es a lepeskoz, ha az OS kimondta, felulirja a tukret; az
 * ures sajat ertek a tukret hagyja. A maximumnak nincs sajat mezoje. A T7 utan a tukor befagy, ezert ez a Triton "kimert" termekek egyetlen
 * javitasi utja.
 */
export function projectRendelesiKorlatok(
  snapshot: TukorKorlatok | null | undefined,
  own?: SajatKorlatok | null,
): KorlatProjekcio {
  return {
    minimumOrderQuantity:
      own?.ownMinimumOrderQuantity?.toString() ??
      snapshot?.minimumOrderQuantity?.toString() ??
      null,
    maximumOrderQuantity: snapshot?.maximumOrderQuantity?.toString() ?? null,
    orderQuantityStep:
      own?.ownOrderQuantityStep?.toString() ??
      snapshot?.orderQuantityStep?.toString() ??
      null,
  };
}

export function projectUnasChannelRow(
  row: UnasChannelRow | undefined,
): UnasChannelProjection {
  return {
    slug: row?.slug ?? null,
    seoRobots: row?.seoRobots ?? null,
    seoTitle: row?.seoTitle ?? null,
    seoDescription: row?.seoDescription ?? null,
    seoKeywords: row?.seoKeywords ?? null,
    /**
     * A NEV ITT VALTOZIK, es ez a fuggveny egyetlen nem trivialis lepese: a
     * csatorna-soron `productUrl`, a vetites bemeneten `unasProductUrl`. A ket
     * nev NEM ugyanaz a fogalom -- a masodik kimondja, MELYIK bolt cimerol van
     * szo --, es epp az ilyen atnevezes csuszik el csendben egy select
     * boviteskor.
     */
    unasProductUrl: row?.productUrl ?? null,
  };
}

export function describeSkuLookupFailure(
  sku: string,
  reason: "no-such-sku" | "variant-inactive",
): string {
  return reason === "no-such-sku"
    ? `sku:${sku}: nincs ilyen cikkszámú változat`
    : `sku:${sku}: van ilyen cikkszámú változat, de INAKTÍV. A cikkszám tehát ` +
        `jó; a teendő a változat aktiválása, nem másik cikkszám keresése.`;
}

/**
 * A LEKEPEZES-TORLES MONDATA, ES MIERT KULON FUGGVENY.
 *
 * A leiro fuggvenyek (`describeSkuLookupFailure`, `describePublication`) mind
 * kulon allnak, hogy a MONDATUK nev szerint merheto legyen. A torzs maga a `db`
 * parameter ota merheto (2026-09-04), de egy torzs-allitas a TELJES lancot
 * futtatja: a szoveg elirasat egy sajat allitas olcsobban fogja meg.
 *
 * ES A NULLA ESET KULON MONDAT, NEM CSAK MAS SZAM. A regi szoveg nulla sornal
 * is azt allitotta, hogy "lekepezes torolve (0 sor)" -- kijelentette a torlest,
 * holott nem volt mit torolni. Ket okbol allhat elo, es a masodik NEMA:
 *
 *   a termek eleve nem volt lekepezve  -> rendben, nincs teendo
 *   a keresesi kulcs elcsuszott        -> a lekepezes OTT MARAD, es a mondat
 *                                         megnyugtat
 */
/**
 * A REGI ES AZ UJ BOLTI CIM, EGY SORBAN -- ES `""`, HA NINCS MIT MONDANI.
 *
 * === MIERT A PARANCS KIMENETEN, ES NEM KULON FAJLBAN ===
 *
 * Az atiranyitasokhoz kell egy REGI-UJ lista, es a kisbetusites EGYIRANYU:
 * kesobb a regi cim mar sehonnan nem all elo. A legkisebb alak, ami ezt
 * megorzi, egy sor a kimeneten: a futast ugyis naploba iranyitja, aki
 * futtatja, tehat a lista MAGATOL megmarad -- uj fajl-kezeles, uj jogosultsag
 * es uj hibaag nelkul.
 *
 * NEM atiranyitas-kezeles. Ez a lista a FORRASA lesz, amikor az uj bolt
 * elesedik; hogy mi olvassa fel, kulon dontes.
 *
 * === URES SOR, HA A KET CIM AZONOS ===
 *
 * Olyankor a regi cim tovabbra is mukodik, es egy onmagara mutato sor csak
 * zaj lenne -- a mai adaton 14 termek. Aki a kimenetet szuri, ne kapjon
 * olyan sort, amivel nincs teendo.
 */
export function describeCimValtozas(
  cim: { regi: string; uj: string } | null,
): string {
  if (!cim) return "";
  return `      CIM: ${cim.regi} -> ${cim.uj}\n`;
}

/**
 * A MESTER ATHOZASA EGY TERMEKNEL, EGY SORBAN -- ES `""`, HA NEM TORTENT SEMMI.
 *
 * === MIERT KELL EGYALTALAN LATNI ===
 *
 * A masolas NEM forditható vissza konnyen: 3426 kep athozasa utan egy rossz
 * futast fajlonkent kellene rendezni. Ezert az ELSO futas legyen olyan, amit
 * kozben MEG LEHET NEZNI -- nem korlatozas, hanem lathatosag (acrobot, 2026-09-04).
 *
 * A szamlalo termekenkent all ki, tehat a futas kozben latszik, hol tart, es
 * egy Ctrl-C utan is tudni lehet, meddig jutott.
 *
 * === A BUKAS KULON SZAMBAN ALL, NEM A SIKERBE OLVASZTVA ===
 *
 * Egy megszunt URL vagy egy lassu valasz nem allitja meg a tobbit, es a sor
 * VALTOZATLAN marad -- tehat a kovetkezo futas ujra probalja. Ha a bukas a
 * sikerrel egy szamban allna, egy csendben fogyo keszlet ugy nezne ki, mint egy
 * kesz munka.
 */
export function describeKepMasolas(outcome: ImageCopyOutcome | null): string {
  if (!outcome) return "";
  if (!outcome.copied && !outcome.failed.length) return "";
  const reszek = [`${outcome.copied} kép áthozva`];
  if (outcome.alreadyStored)
    reszek.push(`${outcome.alreadyStored} már megvolt`);
  if (outcome.failed.length)
    reszek.push(`${outcome.failed.length} NEM sikerült (a sor változatlan)`);
  // the address and the reason: the product's own row only says that the picture is not here yet
  const okok = outcome.failed.map(
    ({ url, reason }) => `        ${url}: ${reason}\n`,
  );
  return `      MESTER: ${reszek.join(", ")}\n${okok.join("")}`;
}

/** The default variant's name, only when it was rewritten or could not be. */
export function describeDefaultVariantTitle(
  r: DefaultVariantTitleReport,
): string {
  return r.written
    ? "      változatnév: a termék nevéhez igazítva\n"
    : `      változatnév: HIBA: ${r.error}\n`;
}

/**
 * A VÁLTOZATOK VONALKÓD-ÍRÁSA (SEO P0 PR 4), csak ha volt mit mondani: írt, nem
 * talált, vagy elbukott. A „mind egyezett” csend: minden futásban ott állna.
 */
export function describeVariantBarcodes(r: VariantBarcodeSyncReport): string {
  const reszek = [
    r.written.length ? `${r.written.length} írva` : "",
    r.missing.length ? `nincs a boltban: ${r.missing.join(", ")}` : "",
    r.failed.length
      ? `HIBA: ${r.failed.map((f) => `${f.sku} (${f.error})`).join("; ")}`
      : "",
  ].filter(Boolean);
  return reszek.length ? `      vonalkód: ${reszek.join("; ")}\n` : "";
}

/**
 * AZ OMNIBUS HIVATKOZÁSI ÁR ÍRÁSA (V0.2, 2. szelet), csak ha volt mit mondani: írt, ürített,
 * nem talált, vagy elbukott. A „mind egyezett” csend.
 */
export function describeVariantOmnibus(r: VariantOmnibusSyncReport): string {
  const reszek = [
    r.written.length ? `${r.written.length} írva` : "",
    r.cleared.length ? `${r.cleared.length} ürítve` : "",
    r.gaps.length
      ? `rés az ablakban (nincs érték, akció indítása előtt nézd meg): ${r.gaps.join(", ")}`
      : "",
    r.missing.length ? `nincs a boltban: ${r.missing.join(", ")}` : "",
    r.failed.length
      ? `HIBA: ${r.failed.map((f) => `${f.sku} (${f.error})`).join("; ")}`
      : "",
  ].filter(Boolean);
  return reszek.length ? `      omnibus: ${reszek.join("; ")}\n` : "";
}

export function describeForgottenLink(
  productId: string,
  removedRows: number,
): string {
  return removedRows > 0
    ? `${productId}: leképezés törölve (${removedRows} sor). A termék érintetlen.`
    : `${productId}: NEM volt leképezése, így nem is töröltünk semmit. A termék érintetlen.`;
}

/**
 * AZ ADATBAZIS-HOZZAFERES, MINT PARAMETER -- ES EZ A HARMADIK PARAMETER
 * MINTAJANAK FOLYTATASA, NEM UJ TALALMANY.
 *
 * A `credentials` melletti megjegyzes szo szerint azt mondja: "Parameter, hogy
 * adatbazis nelkul is merheto legyen". Ugyanez az ok all itt is, egy szinttel
 * lejjebb: a torzs `prisma`-t hasznal MODUL-SZINTU importbol, tehat a benne allo
 * 304 sor erdemi kodot ma egyetlen teszt sem tudja lefuttatni.
 *
 * MIERT NEM MODUL-MOCKOLAS: merve (2026-09-04) a `mock.module` ezen a futtaton
 * NEM elerheto (kiserleti kapcsolot var, es a teszt-parancs nem adja meg), es a
 * repo sehol nem hasznalja. A bevezetese a teszt-parancsot valtoztatna meg, ami
 * az EGESZ csomag futtatasat erinti.
 *
 * AZ ALAPERTELMEZES A MAI VISELKEDES: minden mai hivo ugyanazt a `prisma`
 * peldanyt kapja, amit eddig.
 *
 * A TIPUS A VALODI SZERZODES RESZHALMAZA (`Pick<typeof prisma, ...>`), nem egy
 * kezzel irt interfesz. Az elso valtozat kezzel irt alakot hasznalt `unknown`
 * visszateressel, es a FORDITO fogta meg: a torzs a `webshopSellable` es a
 * `variants` mezot olvassa a talalatbol, tehat a laza tipus nem irja le a
 * hasznalatot. A `Pick` a Prisma sajat tipusat viszi tovabb, igy a torzs minden
 * mezo-hivatkozasa ellenorzott marad.
 */
export type ProjectionDatabase = Pick<
  typeof prisma,
  | "product"
  | "externalReference"
  | "productVariant"
  | "productImage"
  /**
   * A KATEGORIA-FA, a WYSIWYG reszfahoz. Futasonkent EGY lekerdezes: a reszfa
   * bejarasahoz a szulo-gyerek kapcsolatok kellenek, tehat nem szurheto.
   */
  | "category"
  /** A gondozott termek-termek kapcsolatok (`ProductRelation`). */
  | "productRelation"
  /**
   * A TERMEKISMERET (#1431): az elfogadott tenyek es a jovahagyott szoveg.
   * Termekenkent ket lekerdezes, es csak olvasas: az iras a bolti oldalra
   * megy, az OS-ben semmi nem valtozik tole.
   */
  | "productKnowledgeFact"
  | "productCopy"
  /** Whether the accepted dose is disputed (card c0625ab7): asked only for a product that has one. */
  | "productEnrichmentFieldResult"
  /** A változatok vonalkódja (SEO P0 PR 4). */
  | "productBarcode"
  /** A natív célú definíciók: tömeg és méretek (SEO P0 PR 8). */
  | "attributeDefinition"
  /** Az élő állat legutóbbi valódi bevételezése (e4352fe7): a mozgássorok és a számla állapota. */
  | "stockMovementLine"
  | "purchaseInvoice"
>;

/** SEO P0 PR 7d: a handle a WEBSHOP-slugból (alapból ki). */
export const handleFromWebshopSlug = (
  env: Record<string, string | undefined>,
): boolean => env.MEDUSA_HANDLE_FROM_WEBSHOP_SLUG === "true";

/**
 * A CSATORNA-SOROK A VETÍTÉS BEMENETÉBEN. A SEO-mezők és a régi cím mindig a
 * UNAS-sorból jönnek. A `slug` (ebből lesz a handle) kapcsolóval a WEBSHOP-sorból
 * (SEO P0 PR 7d); slug nélküli terméknél a mai UNAS-alapú marad (a slugot a
 * `slug-backfill` adja). A kapcsoló átbillentése egy terméket sem tesz
 * esedékessé: az átkapcsolás a `medusa:handle-switch` parancs.
 */
export function csatornaBemenet(
  sorok: readonly (UnasChannelRow & { channel: string })[],
  env: Record<string, string | undefined>,
): UnasChannelProjection {
  const unas = projectUnasChannelRow(
    sorok.find((sor) => sor.channel === "UNAS"),
  );
  const webshop = sorok.find((sor) => sor.channel === "WEBSHOP")?.slug;
  return handleFromWebshopSlug(env) && webshop
    ? { ...unas, slug: webshop }
    : unas;
}

export async function runProjectionCli(
  productIds: string[],
  out: {
    stdout(value: string): void;
    stderr(value: string): void;
    /**
     * A FUTAS KILEPESI KODJAT NOVELO TERMEK-KUDARCOK FAJTAJA (task t-20261116-vetito-felkodok, acrobot 53800): minden `failed += 1`
     * helyen egy KOD (`sku-lookup`, `product-not-found`, `unknown-authority`, `stopped`, `knowledge-projection`, `brand-link`), termek-
     * azonositoval, de a hivo csak a fajtat szamolja. Opcionalis: a CLI nem adja. A hibasor szovege valtozatlanul a `stderr`-re megy.
     */
    failed?(productId: string, kind: string): void;
  } = {
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
  },
  /** A hitelesítő adat útja. Paraméter, hogy adatbázis nélkül is mérhető legyen. */
  credentials: MedusaCredentialProvider = storedCredentialProvider(),
  env: Record<string, string | undefined> = process.env,
  db: ProjectionDatabase = prisma as unknown as ProjectionDatabase,
  /**
   * A HALOZATI HIVAS UTJA, ES EZ IS A REPO SAJAT MINTAJA: a
   * `medusaClientForProjection` MAR FOGAD `fetchImpl` parametert, es a
   * `medusa-admin.client.spec.ts` pontosan igy meri a klienst -- nem globalis
   * `fetch` felulirassal, hanem atadassal.
   *
   * `undefined` eseten a kliens a globalis `fetch` fuggvenyt hasznalja, tehat a
   * mai viselkedes valtozatlan.
   */
  fetchImpl?: typeof fetch,
  /**
   * A WEBSHOP-SLUG ELSŐ KÉPZÉSE (SEO D2, seo-d2-slug-bekotes): a termék meglévő
   * slugját adja, vagy egyszer képez egyet a névből. Megadva ez fut; megadás
   * nélkül a valódi szolgáltatás, de CSAK a valódi adatbázissal: egy átadott
   * adatbázis-dupla mellé a futtató nem nyúl a globális adatbázishoz.
   */
  ensureWebshopSlug?: (productId: string) => Promise<string>,
  /**
   * A RÉGI BOLTRA MUTATÓ LEÍRÁS-LINKEK ÁTÍRÁSÁNAK SZABÁLYAI (card aaf002d3): kisbetűs forrás-út -> cél az aktív
   * átirányítások közül. Megadva ez fut; megadás nélkül a valódi adatbázisból tölt, de CSAK a valódi adatbázissal
   * (ugyanaz a rend, mint a webshop-slugnál: egy adatbázis-dupla mellé a futtató nem nyúl a globális adatbázishoz).
   * Ha a betöltés elbukik, a linkek érintetlenek maradnak, és a kimenet kimondja.
   */
  loadLinkRules?: () => Promise<OldShopLinkRules>,
): Promise<number> {
  const slugKepzes =
    ensureWebshopSlug ??
    (db === (prisma as unknown as ProjectionDatabase)
      ? (productId: string) =>
          new WebshopSlugService(new PrismaWebshopSlugStore()).webshopSlug(
            productId,
          )
      : null);
  const linkSzabalyok =
    loadLinkRules ??
    (db === (prisma as unknown as ProjectionDatabase)
      ? () => loadOldShopLinkRules(prisma)
      : null);
  /**
   * AZ OMNIBUS ELŐZMÉNY-KÜSZÖB (a webshop `omnibus_min_history_days` beállítása, card 90c54873, Balázs 2026-11-24): FUTÁSONKÉNT EGYSZER
   * olvassa a Medusa admin API-ról, és csak ha az Omnibus-vetítés be van kapcsolva. Olvashatatlan vagy határon kívüli válasznál a 15 nap
   * (a rendelet alsó határa) érvényes, és a futás kimondja.
   */
  let omnibusKuszob: Promise<number> | undefined;
  const omnibusKuszobMost = (): Promise<number> =>
    (omnibusKuszob ??= readOmnibusMinHistoryDays(
      async (key) => {
        const resolved = await credentials.resolve();
        return shippingSettingsClientFromEnvironment(
          resolved.apiKey,
          env,
          fetchImpl,
        ).getSetting(key);
      },
      (message) => out.stderr(`${message}\n`),
    ));
  /** `undefined`: még nem töltöttük; `null`: nincs (nincs betöltő, vagy elbukott): a linkek érintetlenek. */
  let linkSzabalyKeszlet: OldShopLinkRules | null | undefined;
  const linkSzabalyokMost = async (): Promise<OldShopLinkRules | null> => {
    if (linkSzabalyKeszlet !== undefined) return linkSzabalyKeszlet;
    try {
      linkSzabalyKeszlet = linkSzabalyok ? await linkSzabalyok() : null;
    } catch {
      linkSzabalyKeszlet = null;
      out.stderr(
        "A régi bolt linkjeinek szabályai nem töltődtek be: a leírás linkjei érintetlenek.\n",
      );
    }
    return linkSzabalyKeszlet;
  };
  let linkAtirt = 0;
  const linkNemLekepezett = new Set<string>();
  if (!productIds.length) {
    out.stderr("Adj meg legalább egy termékazonosítót.\n");
    return 1;
  }

  /**
   * A `--forget-link` CSAK a leképezés sorát törli, a terméket sem itt, sem
   * odaát nem érinti. A harmadik bizonyításhoz kell (az elveszett leképezés
   * helyreállítása), és azért van a parancsban, hogy ne kelljen kézzel írt
   * DELETE utasítást adni valakinek egy éles adatbázisra. A vetítés
   * újrafuttatása vissza is állítja.
   */
  /**
   * AZ ERTELMEZES KULON MODULBAN AL, ES A HIBAT ITT IRJUK KI.
   *
   * A kotegeles nelkul a parancs csak kezzel felsorolt azonositokat vett, es a
   * teljes katalogushoz (1893 termek) semmilyen alakban nem ment. Az
   * ertelmezes azert tiszta fuggveny, mert a parancs torzsenek nem lehet
   * teszt-duplat adni -- egy elgepelt kapcsolo viszont CSENDBEN mast futtatna.
   */
  const parsed = parseBatchArguments(productIds);
  if (parsed.kind === "error") {
    out.stderr(`${parsed.message}\n`);
    return 1;
  }
  const { forgetOnly, from } = parsed.selection;

  /**
   * A HARMADIK KORAI KILEPES: A CSATORNA-AZONOSITO HIANYA.
   *
   * A ket masik konfiguracios kilepes (a hitelesito adat es a cim hianya) a
   * lenti `catch` agban all, es a komment ott ki is mondja, miert kap kulon
   * sort a ketto: mas a teendo. Ez a harmadik pontosan oda tartozik, csak
   * eddig NEM allt meg -- a hiany a szolgaltatasban derult ki, TERMEKENKENT.
   *
   * MERVE 2026-09-04: egy futasban huszonket azonos megallas keletkezett
   * (`sales-channel-not-configured`), egyetlen okra. A vetites aznap negyszer
   * futott, es minden korben at kellett olvasni azt a huszonketto sort, hogy
   * megtalaljuk az EGY valodi okot. A megallas maga helyes es nevesitett --
   * csak huszonketszer all elo ott, ahol egyszer kellene, MIELOTT barmi
   * elindul.
   *
   * AMIT EZ NEM CSINAL, es ezt ki kell mondani: nem potolja a hianyzo
   * erteket, es egy mar elindult futast nem javit meg. Csak annyit valtoztat,
   * hogy a kovetkezo ilyen esetben EGY sorbol kiderul, mit kell beallitani.
   *
   * ES A TERMEKENKENTI MEGALLAS MARAD. Nem ez valtja ki: a szolgaltatast mas
   * hivo is hasznalhatja, es egy belso orzo, amit egy kulso orzo "feleslegesse
   * tesz", pontosan addig felesleges, amig valaki egy masodik hivot nem ir.
   */
  if (!forgetOnly && storefrontSalesChannelId(env) === null) {
    out.stderr(
      `Nincs beállítva a ${MEDUSA_STOREFRONT_SALES_CHANNEL_ENV} ` +
        `környezeti változó, ezért egyetlen termék sem vetíthető: ` +
        `csatorna-kötés nélkül a vetítés félkész állapotot hagyna. ` +
        `Az érték KÖRNYEZETENKÉNT más -- a stage csatornája az élesen nem ` +
        `létezik, tehát nem örökölhető át. Nem küldtünk semmit.\n`,
    );
    return 1;
  }

  /**
   * A KOTEG STABIL RENDEZESSEL JON, es ez nem kozmetika: a `--from` egy adott
   * ponttol folytat, es egy rendezetlen lekerdezes minden futasnal MAS ablakot
   * adna -- ugyanaz a parancs ketszer futtatva termekeket hagyna ki es
   * ismetelne, csendben.
   *
   * A `gt` (nem `gte`) azert kell, mert a `--from` a MAR MEGVOLT utolso
   * azonosito: azt nem akarjuk megegyszer.
   */
  const targets = await selectBatchTargets(parsed.selection, db);

  if (!targets.length) {
    /**
     * A KOTEG ES A FELSOROLAS URES ESETE MAS UZENETET KAP.
     *
     * Egy ures koteg NEM hiba: azt jelenti, hogy a `--from` utan mar nincs
     * termek, tehat a menet VEGIGERT. Egy kozos "adj meg azonositot" sor itt
     * azt sugallna, hogy a hivo rontott el valamit.
     */
    out.stdout(
      from
        ? `A(z) ${from} után nincs több termék: a menet végigért.\n`
        : "Nincs vetíthető termék.\n",
    );
    return 0;
  }

  let service: MedusaProductProjectionService | null = null;
  /** A termekismeret vetitese (#1431); ugyanazzal a klienssel. */
  let knowledge: MedusaProductKnowledgeService | null = null;
  /** The brand module and the product link (SEO P0 PR 11); same client. */
  let brandModule: MedusaBrandModuleService | null = null;
  /**
   * A KEP-OLDALI VARRATOK KULON ALLNAK, MERT MAS AZ ELETUK.
   *
   * A vetites-szolgaltatas a kliens KORE epul; a kep-kivitel UGYANAZT a
   * klienst hasznalja (a feltoltes az `uploadFile`-on megy), de a lekepezese
   * mas tabla. Egy kozos konstruktorba tomorites azt sugallna, hogy a ketto
   * egyutt romlik el -- pedig a kep-lekepezes hianya nem akadalyozza a
   * termek-vetitest.
   */
  let imageClient: MedusaAdminClient | null = null;
  /**
   * A KET LINK-TARHOZ IS A PARAMETERKENT KAPOTT ADATBAZIS MEGY.
   *
   * Mindketto konstruktora OPCIONALIS adatbazist fogad, es hianyaban a
   * modul-szintu `prisma` peldanyra esik vissza -- vagyis eddig a torzs
   * megkerulte a sajat parameteret. A mai viselkedes valtozatlan: az
   * alapertelmezett `db` maga a `prisma`.
   */
  const imageLinks = new MedusaImageLinkRepository(
    db as unknown as ConstructorParameters<typeof MedusaImageLinkRepository>[0],
  );
  /**
   * A TERMEK-LEKEPEZESEK TAROLOJA, KIEMELVE -- KET HELY HASZNALJA.
   *
   * Eddig a szolgaltatas konstruktoraban, helyben keletkezett. A ciklusnak is
   * kell (a kapcsolatok celpontjait oldja fel tomegesen), es KET peldany
   * ugyanarra a tablara ugyanaz az alak, mint ket literal ugyanarra a kulcsra:
   * ma egyforman viselkednek, es semmi nem tartja oket egyutt.
   */
  const productLinks = new MedusaProductLinkRepository(
    db as unknown as ConstructorParameters<
      typeof MedusaProductLinkRepository
    >[0],
  );
  if (!forgetOnly) {
    try {
      imageClient = await medusaClientForProjection(
        credentials,
        out,
        env,
        fetchImpl,
      );
      service = new MedusaProductProjectionService(
        productLinks,
        imageClient,
        storefrontSalesChannelId(env),
        // kártya 2a7f2313: a létrehozott termék profilt és szállítási osztályt kap
        new MedusaShippingOnCreate(
          db as unknown as ShippingAttributesCliDatabase,
          imageClient,
          new MedusaShippingAttributesService(productLinks, imageClient),
        ),
      );
      knowledge = new MedusaProductKnowledgeService(productLinks, imageClient);
      const shopClient = imageClient;
      brandModule = new MedusaBrandModuleService(shopClient, (brandId) =>
        carryBrandPage(
          db as unknown as BrandPagesDatabase,
          shopClient,
          brandId,
        ),
      );
    } catch (error) {
      /**
       * A KÉT HIÁNY KÜLÖN SORT KAP, mert a teendő is más: a kulcs a
       * Beállítások oldalon áll be, a cím a környezetben.
       */
      if (error instanceof MedusaConnectionError) {
        out.stderr(`${describeCredentialFailure(error)}\n`);
        return 1;
      }
      if (error instanceof MedusaConfigurationError) {
        out.stderr(`${error.message}\n`);
        return 1;
      }
      /**
       * A HARMADIK AG, ES A LEGCSENDESEBB: A TOVABBDOBOTT HTTP-HIBA.
       *
       * Egy `MedusaAdminHttpError` eddig ITT ment tovabb, es a parancs
       * belepesi pontja korul NINCS `try/catch` -- tehat kezeletlen
       * kivetelkent allt meg, es a Node a TELJES stack trace-t kiirta, benne az
       * `error.message` ertekevel. Az pedig a valasz elso 500 karakteret is
       * viszi.
       *
       * Vagyis a `describeMedusaFailure` vedelme allt, csak EZEN az uton nem
       * ment at semmi. Ugyanaz a javitas, mint a keszlet-vetitesnel: a STATUSZ
       * megy ki, a torzs nem -- es a parancs HIBAKODDAL all meg, nem
       * osszeomlassal.
       */
      if (error instanceof MedusaAdminHttpError) {
        out.stderr(
          `A Medusa nem fogadta a kapcsolódást: ${describeMedusaFailure(error)}\n`,
        );
        return 1;
      }
      throw error;
    }
  }

  let failed = 0;
  /**
   * HANY VONALKODOT ZART KI AZ ISMETLODES-SZURO.
   *
   * A termekenkenti sor megnevezi az egyes eseteket, de egy sok szazas futasban
   * elvesz kozottuk. Ez a szam a futas VEGEN all, es azt mondja meg, mekkora a
   * halmaz -- egy szuro, ami sosem mond semmit, nem szuro, hanem tartalek.
   *
   * ES NEM A FORRAS-OLDALI MERT SZAMOT IRJUK KI: azt a MI adatunkon szamoljuk,
   * mert a ketto elterhet, es a kulonbseg maga is lelet lenne.
   */
  let kihagyottVonalkod = 0;
  /**
   * A VETITESI SZURON FENNAKADT ERTEKEK SZAMA -- KULON A ISMETLODESTOL.
   *
   * Ket kulonbozo ok, ket kulonbozo teendovel: az ismetlodesnel az a kerdes,
   * MELYIK terméké a kod; a tiltott ertekeknel az, hogy EGYIKÜKÉ SEM ezen a
   * termeken. Egy kozos szamlalo a naploban osszemosna oket.
   */
  let tiltottVonalkod = 0;

  /**
   * A VONALKOD SORA, A KOZZETETELI DONTES ISMERETEBEN (0c1fb1c2).
   *
   * Azert helyi lezaras, mert a kimenetre kell latnia -- a DONTES viszont
   * tiszta fuggvenyben all (`vonalkodSorKiirhato`), adatbazis es kimenet
   * nelkul merhetoen.
   */
  const vonalkodSort = (
    dontes: MedusaBarcodeDecision,
    termekId: string,
    nyers: string | null,
    azonosDarab: number,
    publikacioOka: string | null,
  ): void => {
    if (!vonalkodSorKiirhato({ kind: dontes.kind, publikacioOka })) return;
    if (dontes.kind === "blocked") {
      out.stdout(`${describeBlockedBarcode(termekId, (nyers ?? "").trim())}\n`);
      return;
    }
    if (dontes.kind === "skipped")
      out.stdout(
        `${describeSkippedBarcode(termekId, dontes.duplicate, azonosDarab)}\n`,
      );
  };
  /**
   * A LISTA EGYSZER TOLTODIK BE, A FUTAS ELEJEN, ES KIIRJA A MERETET.
   *
   * Termekenkent betolteni nem csak folosleges kor lenne: a merete a
   * NAPLOBAN mondja meg, hogy a szuro egyaltalan all-e. Egy ures lista
   * hangosan kimondja magat -- egy csendben nem szuro szuro rosszabb a
   * hianyzonal.
   */
  const tiltoIndex = betoltTiltoLista(out);
  /**
   * HANY TERMEKET NEZETT MEG A FUTAS -- ES EZ A SZAM A SZURO SZAMA MELLE KELL.
   *
   * A "84 parosbol 0 illeszkedett" onmagaban ketfelet jelenthet: vagy egyetlen
   * tiltott ertek sem all mar a katalogusban, vagy a futas KET termeket nezett
   * meg, es egyik sem volt a listan. A ket szam egyutt eldontheto, egy magaban
   * nem. (acrobot kikotese, 2026-09-10.)
   */
  let megnezettTermek = 0;
  let webshopbolKihagyott = 0;
  let masoltKepek = 0;
  let bukottKepek = 0;
  /**
   * A WYSIWYG RESZFA, FUTASONKENT EGYSZER.
   *
   * A halmaz a TELJES kategoria-fabol all elo (a reszfa bejarasahoz a
   * szulo-gyerek kapcsolatok kellenek, tehat a lekerdezes nem szurheto), es
   * minden termekre ugyanaz. Termekenkent ujra lekerdezni egy sok szazas
   * futasban ugyanannyi folosleges kort jelentene.
   *
   * A LUSTA BETOLTES SZANDEKOS: ha egyetlen termek sem jut el a vetitesig (mind
   * elhasal a cikkszam-feloldason), ez a kerdes el sem megy.
   */
  let wysiwygIds: ReadonlySet<string> | null = null;
  const wysiwygReszfa = async (): Promise<ReadonlySet<string>> => {
    if (!wysiwygIds)
      wysiwygIds = wysiwygSubtreeIds(
        await db.category.findMany({
          select: { id: true, name: true, parentId: true },
        }),
      );
    return wysiwygIds;
  };
  /**
   * AZ ELO ALLAT FAJTA-RESZFAI (V2.2 S3), FUTASONKENT EGYSZER, LUSTAN, a WYSIWYG reszfa mintajara: a tartasi blokk csak elo
   * allatra megy ki, es a fajtat a kategoria-fa adja (nem a nev). A teljes fa kell hozza, ezert nem termekenkent kerdezzuk.
   */
  let fajtaReszfak: ReturnType<typeof liveAnimalKindSubtrees> | null = null;
  const eloAllatFajtaReszfak = async () => {
    if (!fajtaReszfak)
      fajtaReszfak = liveAnimalKindSubtrees(
        await db.category.findMany({
          select: { id: true, name: true, parentId: true },
        }),
      );
    return fajtaReszfak;
  };
  for (const argument of targets) {
    let productId: string;
    if (argument.startsWith("sku:")) {
      const lookup = await resolveBySku(argument.slice(4));
      if (!lookup.found) {
        out.stderr(
          `${describeSkuLookupFailure(argument.slice(4), lookup.reason)}\n`,
        );
        failed += 1;
        out.failed?.(argument, "sku-lookup");
        continue;
      }
      productId = lookup.productId;
    } else productId = argument;

    megnezettTermek += 1;

    /*
      A FUTÁS ÓRÁJA A BEOLVASÁS ELŐTT INDUL (kártya 25155727, barracuda 77287). Ebből lesz a kötés `lastSyncedAt`-je, és az ütemező
      egy terméket akkor vesz újra elő, ha valami EZUTÁN változott (az akció határa, egy akció-esemény, a termék sora). Eddig az óra a
      beolvasás UTÁN indult: ami a kettő között változott (például egy levett akció), azt a kör vetítettnek látta, pedig a régi
      állapotot vitte ki. A beolvasás előtti idő legfeljebb egy fölösleges újra-vetítést okoz, egy elmaradtat soha.
    */
    const futasIdeje = new Date();

    const betoltott = await db.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        name: true,
        description: true,
        descriptionLong: true,
        catalogAuthority: true,
        isActive: true,
        webshopSellable: true,
        webshopHiddenByOs: true,
        webshopExcluded: true,
        // the OS's own order limits: read before the UNAS mirror's (projectRendelesiKorlatok)
        ownMinimumOrderQuantity: true,
        ownOrderQuantityStep: true,
        // a kep-blokkolas mostani allapota: csak valtozaskor irjuk (lent)
        medusaImageBlockReason: true,
        medusaImageBlockDetails: true,
        /**
         * A MARKA, ES CSAK AZ AZONOSITOJA.
         *
         * A nevre itt nincs szukseg: a Medusa-oldali gyujtemeny NEVET az hozza
         * letre, aki a gyujtemenyt letrehozza, nem a vetites. Innen csak azt
         * kerdezzuk meg, MELYIK markarol van szo, hogy a lekepezest meg tudjuk
         * keresni.
         */
        brandId: true,
        /**
         * SEO P0 PR 11: the brand module needs the brand's own fields too (the
         * collection above needs only the id). A product without a brand reads
         * `null` here, and its link is cleared rather than left as it was.
         */
        brand: { select: OS_BRAND_FOR_SHOP_SELECT },
        /**
         * AZ ERKEZESEK, AMIKRE A VEVO ELOJEGYEZHET (V2.6 S3a): csak a termekhez kotott, elojegyezheto, meg nem
         * erkezett sorok; a szabaly (melyik a kovetkezo, mi megy ki) a `livestockArrivalMetadata`-ban all.
         */
        livestockArrivals: {
          where: {
            preorderable: true,
            status: { in: ["ORDERED", "IN_TRANSIT"] },
          },
          select: { id: true, expectedOn: true, status: true },
        },
        /**
         * A TARTASI BLOKK ELLENORZOTT TENYEI (V2.2 S3): a szabaly (csak elo allat, csak ellenorzott, csak a kitoltott tenyek)
         * a `husbandryMetadata`-ban all. A forras tipusa es hivatkozasa, es az ellenorzo azonositoja szandekosan NEM kerul
         * ide: azok nem hagyhatjak el az OS-t.
         */
        datasheet: {
          select: {
            careDifficulty: true,
            minLiter: true,
            medenceErettsegHonap: true,
            elhelyezesZona: true,
            reefSafe: true,
            reefSafeIndok: true,
            socialKeeping: true,
            aggression: true,
            korallevo: true,
            gerinctelenevo: true,
            feedingType: true,
            etetesGyakorisag: true,
            eloEleseg: true,
            fenyIgeny: true,
            aramlasIgeny: true,
            meretMax: true,
            meretDimenzio: true,
            szarmazas: true,
            kinekNem: true,
            tempMinC: true,
            tempMaxC: true,
            salinityMinSg: true,
            salinityMaxSg: true,
            khMinDkh: true,
            khMaxDkh: true,
            lifespanYears: true,
            stingOrVenom: true,
            handlingWarning: true,
            quarantineWeeks: true,
            acclimatization: true,
            breedsInTank: true,
            ellenorizveAt: true,
          },
        },
        // every variant with its flag: which ones go out is decided below (ca422e92)
        variants: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            isActive: true,
            sku: true,
            manufacturerPartNumber: true,
            unit: true,
            secondaryUnit: true,
            secondaryUnitFactor: true,
            /**
             * A UNAS KOMBINACIO, amibol a bolti opcio-blokk kepzodik.
             *
             * A SORREND SZAMIT, es ezert marad az `orderBy` valtozatlan: a
             * tengelyek egyezeset a lista POZICIO szerint vetjuk ossze, es a
             * bolti opcio-ertekek is ebben a sorrendben allnak elo.
             */
            unasVariantValues: true,
          },
        },
        /**
         * A RENDELESI KORLATOK A TUKORBOL, ES CSAK A HAROM MEZO.
         *
         * A `unasSnapshot` a UNAS TUKRE: nem a mi torzsadatunk, hanem az, amit
         * a forras allit. A rendelesi korlatok ott ulnek, nem a terméken es nem
         * a varianson, ezert kell kulon relacio.
         */
        unasSnapshot: {
          select: {
            minimumOrderQuantity: true,
            maximumOrderQuantity: true,
            orderQuantityStep: true,
            // the package contents (card b89be7de): the components go to the shop as ids
            isPackageProduct: true,
            packageComponents: true,
          },
        },
        categories: { select: { categoryId: true } },
        // the Acropora tree (SEO P0 PR 10b): a product with any row here is
        // projected from it, every other one from the UNAS tree above
        storeCategories: {
          select: { storeCategoryId: true, isPrimary: true, sortOrder: true },
        },
        /**
         * A MAI BOLTI CIM, ES CSAK A UNAS CSATORNAROL.
         *
         * A `ChannelListing` tobb csatornat is hordozhat; a `slug`, amit at
         * akarunk vinni, a UNAS-bol jott (a szinkron a `sefUrl`-t irja ide).
         * Egy szures nelkuli `findFirst` egy masik csatorna cimet hozna, ha
         * valaha lesz ilyen -- es a hiba csak a boltban latszana.
         */
        channelListings: {
          // a WEBSHOP-sor is jön (SEO P0 PR 7d): kapcsolóval a handle a WEBSHOP-slug
          where: { channel: { in: ["UNAS", "WEBSHOP"] } },
          select: {
            channel: true,
            slug: true,
            seoRobots: true,
            seoTitle: true,
            seoDescription: true,
            seoKeywords: true,
            productUrl: true,
          },
        },
        /**
         * A KEPEK SORRENDBEN, es a `sortOrder` NEM elhagyhato: a cel oldalon a
         * tomb sorrendje adja a rangot, es az ELSO elem lesz a fo kep. Egy
         * rendezetlen lekerdezes csendben mas fo kepet adna minden futasnal.
         */
        images: {
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          select: {
            id: true,
            url: true,
            storageKey: true,
            fileName: true,
            altText: true,
            title: true,
          },
        },
      },
    });

    if (!betoltott) {
      out.stderr(`${argument}: nincs ilyen termék (${productId})\n`);
      failed += 1;
      out.failed?.(productId, "product-not-found");
      continue;
    }

    /**
     * AZ INAKTÍV TERMÉK AKTÍV VÁLTOZAT NÉLKÜL IS KIMEGY (kártya ca422e92).
     *
     * A vetítés az aktív változatokkal dolgozik. Egy inaktivált terméknél
     * viszont gyakran a változatai is inaktívak, és akkor cikkszám nélkül a
     * vetítés `no-sku` okkal megállt: a bolt published vagy jelölő nélküli
     * draft maradt, a kötés `lastSyncedAt`-je nem lépett, és az ütemező minden
     * körben újra elővette volna. Ilyenkor a termék az ÖSSZES változatával megy,
     * hogy a boltba a draft és a kifutott-jelölő kerüljön; a publikációs döntés
     * bemenete ettől nem változik (`activeVariantCount` az aktívakat számolja).
     * Aktív terméknél minden marad a régiben: az inaktív változat nem megy ki.
     */
    const aktivValtozatok = betoltott.variants.filter((v) => v.isActive);
    const product = {
      ...betoltott,
      variants:
        betoltott.isActive || aktivValtozatok.length
          ? aktivValtozatok
          : betoltott.variants,
    };

    /**
     * Csak azt vetítjük ki, aminek a törzsadata a MIÉNK. Egy UNAS-gazdájú
     * terméket átvinni annyi lenne, mint a webshop adatát egy harmadik helyre
     * másolni, ahol senki nem gondozza.
     */
    if (!isKnownCatalogAuthority(product.catalogAuthority)) {
      out.stderr(
        `${productId}: a törzsadat gazdája ismeretlen (${product.catalogAuthority ?? "nincs megadva"}), kihagyva\n`,
      );
      failed += 1;
      out.failed?.(productId, "unknown-authority");
      continue;
    }

    if (forgetOnly) {
      const removed = await db.externalReference.deleteMany({
        where: {
          ...MEDUSA_PRODUCT_REFERENCE,
          entityId: product.id,
        },
      });
      out.stdout(`${describeForgottenLink(product.id, removed.count)}\n`);
      continue;
    }

    /**
     * A WEBSHOPBOL KIHAGYOTT TERMEK (Balazs, 2026-09-28 20:53 UTC).
     *
     * A beszallitoi szamlasorbol felvett uj termek csak akkor megy a boltba,
     * ha a felvevo kerte. Ez SZANDEKOS kihagyas, nem hiba: kiirodik, de a
     * futast nem bukja el. A `--forget` ag elotte all, tehat egy korabbi
     * lekepezes ettol meg torolheto.
     */
    if (product.webshopExcluded) {
      out.stdout(`${productId}: a felvevő nem kérte a webshopba, kihagyva\n`);
      webshopbolKihagyott += 1;
      continue;
    }

    /*
      A WEBSHOP-SLUG AZ ELSŐ VETÍTÉSKOR (SEO D2, seo-d2-slug-bekotes, 2026-11-09). A D2
      szerint a slug az első kéréskor keletkezik, és a vetítés kéri, de a
      `WebshopSlugService.webshopSlug()`-nak a backfill CLI-n kívül nem volt hívója: egy
      kézzel felvitt vagy a backfill után létrejött termék slugot csak kézi CLI-futással
      kapott, és addig a bolt a Medusa saját szabályával képzett handle-t a névből
      (ékezettel, például `tengeri-só-25-kg-zsák`). Itt egyszer képződik, a terv
      algoritmusával; a meglévőt nem írja át, és a név későbbi változása sem. Ha a
      képzés elhasal, a vetítés a mai úton megy tovább: a slug a következő körben
      képződik, a termék addig sem marad ki.
    */
    if (
      slugKepzes &&
      !product.channelListings.some(
        (sor) => sor.channel === "WEBSHOP" && sor.slug,
      )
    ) {
      try {
        const slug = await slugKepzes(product.id);
        product.channelListings = [
          ...product.channelListings.filter((sor) => sor.channel !== "WEBSHOP"),
          {
            channel: "WEBSHOP",
            slug,
            seoRobots: null,
            seoTitle: null,
            seoDescription: null,
            seoKeywords: null,
            productUrl: null,
          },
        ];
        out.stdout(`${productId}: webshop-slug képezve: ${slug}\n`);
      } catch (error) {
        out.stderr(
          `${productId}: a webshop-slug nem képződött (${
            error instanceof Error ? error.name : "UNKNOWN"
          }), a vetítés a mai úton megy\n`,
        );
      }
    }

    /**
     * A MI KATEGORIAINK -> MEDUSA AZONOSITOK.
     *
     * Itt csak a LEKERDEZES all; maga a szabaly a `medusa-category.policy.ts`
     * modulban, hogy nev szerint merheto legyen. (A `db` parameter ota a torzs
     * is merheto, de a szabaly kulon allitasa ettol nem lett folosleges.)
     *
     * A lekepezes-sorokat az irja, aki a kategoriakat a Medusaban LETREHOZZA
     * (`ExternalReference`, `system: "MEDUSA"`): a Medusa-azonosito ott
     * keletkezik, nem itt.
     *
     * A HAROM ESETBOL KETTO ITT VALIK SZET: a keres torzsere nezve a "nincs
     * kategoriaja" es a "van, de meg nincs lekepezve" ugyanaz (egyik sem kuld
     * mezot), de a masodik HIANY, ezert kiirodik.
     */
    // PRODUCT BY PRODUCT (SEO P0 PR 10b): a product in the Acropora tree goes
    // out with that tree's categories, through its own links, and its primary;
    // every other product stays on the UNAS tree, without a primary. The
    // all-or-nothing rule holds on both paths.
    const plan = planProductCategories(
      product.storeCategories,
      product.categories.map((row) => row.categoryId),
    );
    const categoryReference = plan.reference;
    const categoryMappings = plan.osCategoryIds.length
      ? await db.externalReference.findMany({
          where: {
            ...categoryReference,
            entityId: { in: plan.osCategoryIds },
          },
          select: { entityId: true, externalId: true },
        })
      : [];
    const { categories, primaryMedusaCategoryId: primaryCategoryId } =
      decideProductCategories(plan, product.storeCategories, categoryMappings);
    /**
     * A HIANY SORA A STDOUT-RA MEGY, NEM A STDERR-RE, ES EZ NEM IZLES.
     *
     * Egy utemezett futast burkolo szkript gyakran a STDERR JELENLETET olvassa
     * hibanak, akkor is, ha a kilepesi kod nulla. A hianyzo lekepezes viszont
     * NEM bukas: a vetites lefut, a termek kimegy, csak kategoria nelkul -- es
     * amig a betoltes nincs kesz, MINDEN kategoriaval rendelkezo termek ide
     * esik. A stderr-en tehat egy tokeletesen egeszseges futas riasztasnak
     * latszana, minden egyes alkalommal.
     *
     * A testverparancs ugyanezt csinalja a maga hianyzo-sor esetevel
     * (`describeMissingStockRow`), es ugyanezert. A stderr ebben a parancsban
     * a valodi bukasoke: azok mind novelik a `failed` szamlalot is.
     */
    if (categories.kind === "incomplete")
      out.stdout(
        `${describeMissingCategoryMapping(product.id, categories.missing, categoryReference.entityType)}\n`,
      );

    /**
     * A MI MARKANK -> MEDUSA GYUJTEMENY.
     *
     * Ugyanaz a szerkezet, mint a kategorianal: itt csak a LEKERDEZES all, a
     * szabaly a `medusa-brand.policy.ts` modulban, hogy nev szerint merheto
     * legyen.
     *
     * A HIANY SORA A STDOUT-RA MEGY, ugyanabbol az okbol, mint a kategoriae: a
     * hianyzo lekepezes NEM bukas. A termek kimegy, csak gyujtemeny nelkul, es
     * amig a marka-gyujtemenyek betoltese nincs kesz, MINDEN markas termek ide
     * esik.
     */
    const brand = decideMedusaBrandCollection(
      product.brandId,
      product.brandId
        ? await db.externalReference.findMany({
            where: {
              ...MEDUSA_BRAND_REFERENCE,
              entityId: product.brandId,
            },
            select: { entityId: true, externalId: true },
          })
        : [],
    );
    if (brand.kind === "unmapped")
      out.stdout(
        `${describeMissingBrandMapping(product.id, brand.missingBrandId)}\n`,
      );

    /**
     * A KEPEK KIVITELE A VETITES ELE KERUL, ES EZ A SORREND KOTOTT: a vetites
     * BOLTI URL-eket var, azok pedig csak a feltoltes utan leteznek.
     *
     * A bukas ITT NEM allitja meg a termeket -- a `blockedBy` sor a jelentesbe
     * megy, es a vetites `null` kep-listaval fut le. Egy termek, aminek a nevet
     * javitottuk, attol meg frissuljon, hogy a kepei meg uton vannak.
     */
    /**
     * A VALTOZAT VONALKODJA, ES AZ ISMETLODES SZAMLALASA.
     *
     * A `manufacturerPartNumber` oszlop VEGYES: hol valodi gyartoi cikkszam
     * all benne, hol vonalkod. A szetvalasztas a `medusa-barcode.policy`
     * modulban all, adatbazis nelkul merhetoen; itt csak a LEKERDEZES van.
     *
     * AZ ISMETLODEST EGYEDUL A HIVO TUDJA MEGMONDANI: a vetites termekenkent
     * fut, tehat a policy nem lathatja, hany masik valtozaton all ugyanaz a
     * kod. Ezert szamoljuk meg itt, es adjuk at szamkent.
     *
     * A szamlalas AKTIV valtozatokra szol: egy inaktiv valtozat nem kerul ki a
     * boltba, tehat nem is utkozhet ott.
     */
    /*
      A FORRÁS (SEO P0 PR 4, D1): a kapcsoló mellett a változatok primary
      `ProductBarcode` sora, kikapcsolva a mai út (a gyártói cikkszám). A mai út
      kódja változatlanul alatta áll, hogy a visszakapcsolás ugyanazt adja.
    */
    /* A TÖMEG ÉS A MÉRETEK (SEO P0 PR 8): a VERIFIED natív célú tények. */
    const mertekek = await variantMeasuresFor(
      db as unknown as MeasureSourceDatabase,
      product.id,
      product.variants,
    );
    const kiirtMertekek = await loadWrittenMeasures(
      db as unknown as MeasureLedgerDatabase,
      product.id,
    );
    const pbForras = barcodesFromProductBarcode(env);
    const valtozatVonalkodok = pbForras
      ? await (async () => {
          const primaries = await db.productBarcode.findMany({
            where: {
              variantId: { in: product.variants.map((v) => v.id) },
              isPrimary: true,
            },
            select: { variantId: true, code: true, type: true },
          });
          const szamok = new Map<string, number>();
          for (const p of primaries)
            szamok.set(
              p.code,
              await db.productBarcode.count({
                where: { code: { in: vonalkodAlakjai(p.code) } },
              }),
            );
          return decideVariantBarcodes({
            variants: product.variants,
            primaries,
            sameValueCount: (code) => szamok.get(code) ?? 1,
            blocked: (sku, code) =>
              tiltottKodBarmelyikValtozaton([sku], code, tiltoIndex),
          });
        })()
      : [];
    const nyersVonalkod = pbForras
      ? product.variants.length === 1
        ? (valtozatVonalkodok[0]?.code ?? null)
        : null
      : (product.variants[0]?.manufacturerPartNumber ?? null);
    /**
     * EGY lekerdezes, es a szamot MEGTARTJUK a hiany-sorhoz is. Egy masodik
     * `count` ugyanarra az ertekre nem csak folosleges kor: ket kulonbozo
     * pillanatban futna, tehat a dontes es a rola szolo mondat MAS szamon
     * allhatna.
     */
    /*
      A SZAMLALAS MIND A KET IRASMODOT LATJA (2026-09-21).

      Eddig pontos egyezessel ment, tehat a `653341191120` es a `0653341191120`
      -- UGYANAZ a nyomtatott kod -- ket kulonbozo erteknek szamitott. Ket
      termek viselhette ugyanazt a fizikai kodot ugy, hogy az ismetlodes-ag
      egyiknel sem sult el, es a cel oldali egyedi indexek sem, mert a ket alak
      KET KULONBOZO mezobe megy.

      A jelolt-lista a `vonalkodAlakjai`-bol jon, hogy a szabaly adatbazis
      nelkul merheto legyen. Nem vonalkod-szeru erteknel egyelemu, tehat a
      valodi gyartoi cikkszamokon a viselkedes valtozatlan.
    */
    const kodAlakok = vonalkodAlakjai(nyersVonalkod);
    const azonosKodudarab = !kodAlakok.length
      ? 0
      : pbForras
        ? await db.productBarcode.count({ where: { code: { in: kodAlakok } } })
        : await db.productVariant.count({
            where: {
              manufacturerPartNumber: { in: kodAlakok },
              isActive: true,
            },
          });
    /**
     * A SZURO A CIKKSZAM ES AZ ERTEK PARJAT NEZI, NEM CSAK AZ ERTEKET.
     *
     * Ugyanaz a vonalkod egy masik terméken helyes lehet, es a legtobb hibas
     * ertek egy JOGOS gazda kodja. A paros-egyezes ezert nem szigor, hanem az,
     * ami a jogos gazdat nem nemitja el -- es ami a szurot MAGATOL lejaratja,
     * ha a forrasban javul az ertek.
     */
    const vonalkod = decideMedusaBarcode(
      nyersVonalkod,
      azonosKodudarab,
      tiltottKodBarmelyikValtozaton(
        product.variants.map((valtozat) => valtozat.sku),
        nyersVonalkod,
        tiltoIndex,
      ),
    );
    /*
      A SZAMLALAS ITT MARAD, A KIIRAS VISZONT A KOZZETETELI DONTES UTANRA
      KERULT (0c1fb1c2).

      A `skipped` mondata azt allitja, hogy "a tisztitas helye a forras: ott
      dol el, melyik terméke a kod". Egy NEM-TERMEK soron ez hamis -- es a
      kozzeteteli kapu epp ezt a sort zarja ki `not-a-product` okkal, csak
      KESOBB. Amig a kiiras itt allt, a jelentesben megjelent volna.

      A SZAMLALO SZANDEKOSAN MARAD ELOL: a futas vegi osszesito arrol szol,
      hany kod maradt ki a VETITESBOL, es az a nem-termek soroknal is igaz.
      Ha a szamot is a kiirashoz kotnenk, ket kulonbozo kerdesre adnank egy
      valaszt.
    */
    if (vonalkod.kind === "blocked") tiltottVonalkod += 1;
    if (vonalkod.kind === "skipped") kihagyottVonalkod += 1;

    /**
     * A MESTER ELOSZOR, A FELTOLTES UTANA -- ES A SORREND NEM CSERELHETO FEL.
     *
     * A `publishProductImages` `storageKey` nelkuli kepet NEM tolt fel, hanem
     * megnevezi ("a kép még nincs áthozva a mesterbe"). Merve 2026-09-04: a
     * masolo meg volt irva, beolvasztva, es NULLA hivoja volt -- ezert allt a
     * mai reggeli naplo MINDEN termeknel ugyanaz a sor. Nem hiba volt: a masolo
     * soha nem futott le.
     *
     * CSAK AMI HIANYZIK. Aminek mar van kulcsa, azt nem hozzuk at ujra: a
     * masolo maga is felismeri (`alreadyStored`), de a szuressel a keres el sem
     * indul.
     */
    const mesterNelkul = product.images.filter(
      (image) => image.storageKey === null,
    );
    const masolas = mesterNelkul.length
      ? await copyProductImages(
          mesterNelkul.map((image) => ({
            id: image.id,
            productId: product.id,
            url: image.url,
          })),
          {
            /**
             * UGYANAZ A PARAMETER, MINT A MEDUSA KLIENSNEL: a masolo ag igy halozat nelkul merheto. Nelkule a vedett lehivas
             * megy (`product-image-source.ts`), nem a globalis `fetch`.
             */
            ...(fetchImpl && { fetchImage: fetchImpl }),
            store: createDocumentStore(env),
            recordStorageKey: async (imageId, storageKey) => {
              await db.productImage.update({
                where: { id: imageId },
                data: { storageKey },
              });
            },
          },
        )
      : null;
    masoltKepek += masolas?.copied ?? 0;
    bukottKepek += masolas?.failed.length ?? 0;

    /**
     * A KULCSOKAT UJRA OLVASSUK, NEM SZAMOLJUK KI.
     *
     * A masolo a sorba irja a kulcsot, a memoriaban levo `product.images`
     * viszont a masolas ELOTTI allapotot hordozza. A kulcs helyi
     * ujraszarmaztatasa ugyanazt a lekepezest ismetelne meg egy masodik
     * helyen -- es a ket hely elcsuszhatna. Egy lekerdezes olcsobb, mint egy
     * nema elteres a tarolo-kulcsban.
     */
    const kepek = masolas
      ? await db.productImage.findMany({
          where: { id: { in: product.images.map((image) => image.id) } },
          /**
           * UGYANAZ A SORREND, mint a termék lekérdezésében (SEO P0 PR 9). A
           * rendezés nélküli újraolvasás a másolást végző futáson más fő képet
           * és más alt-párosítást adhatott.
           */
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          select: {
            id: true,
            url: true,
            storageKey: true,
            fileName: true,
            altText: true,
            title: true,
          },
        })
      : product.images;

    const published = kepek.length
      ? await publishProductImages(
          product.id,
          kepek.map((image) => ({
            id: image.id,
            url: image.url,
            storageKey: image.storageKey,
            fileName: image.fileName ?? `${image.id}.jpg`,
            contentType: "image/jpeg",
          })),
          {
            store: createDocumentStore(env),
            medusa: imageClient!,
            links: imageLinks,
            /**
             * UGYANAZ AZ IDOPONT, mint amit a vetites kap -- ket kulon
             * `new Date()` ket kulonbozo masodpercet adna ugyanarra a
             * muveletre, es a ket lekepezes idobelyege elcsuszna egymastol.
             */
            now: futasIdeje,
          },
        )
      : null;
    /**
     * AZ OTODIK OK ITT KELETKEZIK: ha nincs egyetlen kep-sor sem, a kiadot meg
     * sem hivjuk meg, tehat o ezt az allapotot nem is latja. Ma ez az eset
     * NEMA -- egy sort sem irunk ki rola --, holott pont ez a valasz arra, hogy
     * miert nincs kepe a termeknek a boltban.
     */
    const kepBlokk = published ? published.blockedBy : NO_IMAGE_ROW_BLOCK;
    if (published?.blockedBy)
      out.stdout(
        `${product.id}: a képek nem mentek ki (${published.blockedBy.details})\n`,
      );

    /**
     * AZ OK A TERMEK SORARA IS FELKERUL, ES EZ AZ IRAS NEM VALTOZTAT A
     * VETITES VISELKEDESEN.
     *
     * A `try/catch` nem ovatoskodas: a kep-hiba SZANDEKOSAN csak a kep-mezot
     * erinti, es egy termek, aminek a nevet javitottuk, attol meg frissuljon,
     * hogy a kepei uton vannak. Ha ez a feliras elhasalna es kivetelt dobna, az
     * a termek OSSZES tobbi mezojet visszatartana -- vagyis egy DIAGNOSZTIKAI
     * mezo dontene egy uzleti frissitesrol.
     *
     * A bukas ezert egy sor a kimeneten, es a menet megy tovabb.
     */
    /**
     * ES CSAK AKKOR, HA VALTOZIK. Minden update a valodi irasi idovel frissiti a
     * `Product.updatedAt`-et, amit az utemezo forras-valtozasnak lat: egy
     * feltetel nelkuli iras minden vetitett termeket a kovetkezo korben ujra
     * esedekesse tenne (`imageBlockChanged` fejlece, mert eset).
     */
    try {
      if (imageBlockChanged(product, kepBlokk))
        await db.product.update({
          where: { id: product.id },
          data: imageBlockUpdate(kepBlokk, futasIdeje),
        });
    } catch (error) {
      out.stdout(
        `${product.id}: a kép-blokkolás oka nem került a termékre ` +
          `(${error instanceof Error ? error.message : String(error)})\n`,
      );
    }

    const publishedImageUrls = published?.urls.length ? published.urls : null;
    /**
     * AZ OS-GAZDAJU TERMEK NULLA KEPSORA TENY: a kepeit csak a kepszerkeszto
     * irja, tehat az utolso kep torlese utan ures. A boltnak ezt kifejezetten
     * meg kell kapnia (`imagesCleared`), kulonben a regi kep kint marad. A
     * UNAS-gazdanal a nulla atmeneti lehet (az import torol-es-ujrair), ott nem.
     *
     * SZANDEKOS MELLEKHATAS (barracuda, #2144): egy OS-gazdaju, kepsor nelkuli
     * termek boltbeli kepeit -- ha valaki a Medusa adminban kezzel rakott fel --
     * minden vetites leveszi. Az OS-gazdanal az OS a kep igazsaga; ugyanez a
     * torzs megy a letrehozaskor is (`images: []`, `thumbnail: null`, a 2.20.1
     * validatora elfogadja).
     */
    const kepekToroltek =
      kepek.length === 0 && isAcroporaMasteredProduct(product);

    /**
     * A GONDOZOTT "HASONLO" KAPCSOLATOK -> MEDUSA AZONOSITOK.
     *
     * Ugyanaz a szerkezet, mint a kategorianal es a markanal: itt csak a
     * LEKERDEZES all, a szabaly (rendezes, lekepezetlen celpont kihagyasa) a
     * `medusa-relations.policy.ts` modulban, hogy nev szerint merheto legyen.
     *
     * A FELOLDAS TOMEGES, ES EZ NEM KENYELMI KERDES. Termekenkent MEDIAN 15
     * celpont all (merve az UNAS exportjan, 1421 terméken, maximum 97).
     * Egyesevel ez nagysagrendileg huszonegyezer plusz lekerdezes egy teljes
     * vetitesben -- nem lassulas, hanem a futasido nagysagrendi valtozasa.
     */
    const similarRows = await db.productRelation.findMany({
      where: { sourceProductId: product.id, relationType: "SIMILAR" },
      select: { targetProductId: true, sortOrder: true },
    });
    /**
     * A KIEGESZITOK KULON LEKERDEZESSEL, ES NEM EGY `in`-nel a kettore.
     *
     * Egy `relationType: { in: [...] }` egyetlen kerest sporolna, es utana a
     * ket listat NEKUNK kellene szetvalogatni -- egy tipus-cimke alapjan, amit
     * a `select` ma nem is ker le. Ket nevesitett lekerdezes olcsobb annal,
     * mint egy szetvalogatas, ami a hivo oldalan romolhat el csendben.
     */
    const accessoryRows = await db.productRelation.findMany({
      where: { sourceProductId: product.id, relationType: "ACCESSORY" },
      select: { targetProductId: true, sortOrder: true },
    });
    const similar = decideMedusaSimilarIds(
      similarRows,
      similarRows.length
        ? await productLinks.findManyByProductIds(
            similarRows.map((row) => row.targetProductId),
          )
        : new Map<string, string>(),
    );
    /**
     * A HIANY SORA A STDOUT-RA MEGY, NEM A STDERR-RE -- ugyanabbol az okbol,
     * mint a kategorianal: ez NEM bukas. A vetites lefut, a termek kimegy, csak
     * kevesebb kapcsolattal. Az elso teljes vetites alatt ez minden terméknél
     * megjelenhet, es egy egeszseges futas stderr-en riasztasnak latszana.
     *
     * A NEVEZO SZAMOLT, NEM A SOROK HOSSZA: a dontes ismetlodes nelkul dolgozik,
     * es a ket szam ma csak azert egyezik, mert a sema kizarja a duplikaciot
     * (`@@unique([sourceProductId, targetProductId, relationType])`). Egy
     * megszorítas-valtozas eseten a hossz-alak NEMA hibava valna.
     */
    if (similar.kind === "incomplete")
      out.stdout(
        `${describeMissingSimilarMapping(
          product.id,
          similar.missing.length,
          similar.medusaSimilarIds.length + similar.missing.length,
        )}\n`,
      );

    const accessory = decideMedusaAccessoryIds(
      accessoryRows,
      accessoryRows.length
        ? await productLinks.findManyByProductIds(
            accessoryRows.map((row) => row.targetProductId),
          )
        : new Map<string, string>(),
    );
    /**
     * KULON SOR A KIEGESZITOKNEK, es nem egy osszevont szam. A ket lista ket
     * kulonbozo dolgot mond; egy osszeg elrejtene, MELYIK oldalon all a hiany.
     */
    if (accessory.kind === "incomplete")
      out.stdout(
        `${describeMissingAccessoryMapping(
          product.id,
          accessory.missing.length,
          accessory.medusaSimilarIds.length + accessory.missing.length,
        )}\n`,
      );

    /**
     * THE PACKAGE CONTENTS (card b89be7de): the component SKUs of a UNAS package product, resolved to Medusa product ids by the
     * rule in `medusa-package-components.policy.ts`. A product that is no package asks nothing and gives the empty value, so the key
     * is left out (and the merge takes a stale one off the shop's side). The line for a component not yet in the shop goes to stdout:
     * it is not a failure.
     */
    const packageRows = product.unasSnapshot?.isPackageProduct
      ? packageComponentRows(product.unasSnapshot.packageComponents)
      : [];
    let packageComponentsValue = "";
    if (packageRows.length > 0) {
      const componentVariants = await db.productVariant.findMany({
        where: {
          OR: packageRows.map((row) => ({
            sku: { equals: row.sku.trim(), mode: "insensitive" as const },
          })),
        },
        select: { sku: true, productId: true },
        orderBy: { id: "asc" },
      });
      const productIdBySku = buildSkuLookup(componentVariants);
      const medusaIdByProductId = componentVariants.length
        ? await productLinks.findManyByProductIds(
            componentVariants.map((variant) => variant.productId),
          )
        : new Map<string, string>();
      const decision = decidePackageComponents(
        packageRows,
        productIdBySku,
        medusaIdByProductId,
      );
      if (decision.kind === "incomplete")
        out.stdout(
          `${describeMissingPackageComponents(product.id, decision.missing.length, packageRows.length)}\n`,
        );
      packageComponentsValue = packageComponentsMetadataValue(decision.entries);
    }

    /**
     * A TERMEKISMERET (#1431): a jovahagyott, nem elavult OS-szoveg a leiras
     * es a SEO helyere, de CSAK a mi torzsadatunkon (ACROPORA). Ha nincs mit
     * mondania, `null`, es a leiras pontosan a mai marad.
     */
    /*
      A TERMEKISMERET CSAK A KAPCSOLOVAL MEGY KI (`MEDUSA_PROJECT_KNOWLEDGE`, alapbol KI):
      kikapcsolva a rows-lekerdezes sem fut, es az ismeret-vegpontra semmi nem megy (ami ott
      all, ott marad). DE A LEIRAS ES A SEO-SZOVEG NEM MARAD MEG: `tudasSzoveg` null, tehat
      az OS szovegebol allnak ossze, es egy boltbeli, termekismeretbol szarmazo leiras vagy
      SEO-szoveg a termek kovetkezo vetitesi korben visszaall az OS-eredetire (barracuda,
      #2095). Ezert a kikapcsolas azokban a kornyezetekben, ahol ilyen leiras all a boltban,
      a bolt leirasanak irasa: elotte meg kell szamolni az ilyen termekeket.
    */
    const tudasBekapcsolva = projectKnowledgeEnabled(env);
    const tudas = tudasBekapcsolva
      ? await knowledgeRowsFor(db, product.id)
      : { facts: [], copy: [] };
    const tudasSzoveg = tudasBekapcsolva
      ? projectedCopy(tudas.copy, tudas.facts, product.catalogAuthority)
      : null;
    /*
      AZ OMNIBUS HIVATKOZÁSI ÁR CSAK A KAPCSOLÓVAL MEGY KI (`MEDUSA_PROJECT_OMNIBUS`, alapból KI):
      kikapcsolva az előzmény-lekérdezés sem fut, és a változatok kulcsához a vetítés nem nyúl
      (ami ott áll, ott marad). Bekapcsolva MINDEN változatra értéket számol: ahol nem fut
      árcsökkentés, az érték "", és a vetítés üríti a saját kulcsát.
    */
    const omnibus = await omnibusInputsFor(
      db as unknown as LowestPriceDatabase,
      product.variants,
      env,
      undefined,
      omnibusProjectionEnabled(env) ? await omnibusKuszobMost() : undefined,
    );
    // a UNAS-leírás régi-bolt linkjei a Commerce-címre (a jóváhagyott termékismeret-szöveget nem érinti)
    const linkSzabaly = await linkSzabalyokMost();
    const rovidLink = linkSzabaly
      ? rewriteOldShopLinks(product.description, linkSzabaly)
      : null;
    const hosszuLink = linkSzabaly
      ? rewriteOldShopLinks(product.descriptionLong, linkSzabaly)
      : null;
    /*
      THE OLD PLATFORM'S DESCRIPTION IMAGES -> THE SAVED COPIES (K4, c49fa456): the same projection-time rewrite as the links, on the text
      the links just left (so both apply), table in `medusa-description-images.ts`. Nothing changes where no table address occurs.
    */
    const rovidKep = rewriteSavedImageSources(
      rovidLink ? rovidLink.text : product.description,
    );
    const hosszuKep = rewriteSavedImageSources(
      hosszuLink ? hosszuLink.text : product.descriptionLong,
    );
    const termekLinkAtirt =
      (rovidLink?.rewritten ?? 0) + (hosszuLink?.rewritten ?? 0);
    const termekLinkNemLekepezett = [
      ...(rovidLink?.unmapped ?? []),
      ...(hosszuLink?.unmapped ?? []),
    ];
    linkAtirt += termekLinkAtirt;
    for (const ut of termekLinkNemLekepezett) linkNemLekepezett.add(ut);
    const outcome = await service!.project(
      {
        id: product.id,
        name: product.name,
        knowledgeCopy: tudasSzoveg,
        description: rovidKep.text,
        descriptionLong: hosszuKep.text,
        primarySku: product.variants[0]?.sku ?? null,
        /**
         * MIND AZ AKTIV VALTOZAT, es nem csak az elso.
         *
         * A lekepezes szabalya a `medusa-variant-options.ts`-ben all, tiszta
         * fuggvenyben; ide csak a nyers sorok kerulnek. Ugyanaz az indok, mint
         * a publikacios allapotnal: a hivo ne dontson helyette.
         */
        variantRows: product.variants.map((variant) => ({
          sku: variant.sku,
          unasVariantValues: variant.unasVariantValues,
        })),
        medusaCategoryIds: categories.medusaCategoryIds,
        primaryMedusaCategoryId: primaryCategoryId,
        ...relationFieldsForProjection(similar, accessory),
        medusaPackageComponents: packageComponentsValue,
        /**
         * A JELZO A MI KATEGORIA-FANKBOL JON, nem a forras jelzoibol es nem a
         * Medusa-oldali besorolasbol. A szabaly a `medusa-wysiwyg.policy.ts`
         * modulban all, ugyanaz, amibol a rendelhetoseg is dol -- egy forras,
         * ket kerdes.
         */
        // the WYSIWYG subtree lives in the UNAS tree (`Category`), so the
        // flag reads the UNAS rows on both paths: a store-tree id never
        // matches it, and a pilot product would silently lose the flag
        livestockArrival: livestockArrivalMetadata(product.livestockArrivals),
        /*
          A LEGUTOBBI VALODI BEVETELEZES NAPJA (e4352fe7): csak elo allatra, es csak akkor kerdezzuk a mozgasokat, ha az. A
          Prisma kliens a ket olvasast adja; a szabaly (melyik mozgas szamit) a `latestArrivalReceipts`-ben all.
        */
        livestockArrived: await (async () => {
          const kind = deriveLivestockKind(
            product.categories.map((row) => row.categoryId),
            await eloAllatFajtaReszfak(),
          );
          if (!kind) return null;
          const receipts = await latestArrivalReceipts(
            db as unknown as ArrivalReceiptSource,
            { productIds: [product.id] },
          );
          return livestockArrivedMetadata(receipts.get(product.id), kind);
        })(),
        // CSAK A KAPCSOLOVAL (`MEDUSA_PROJECT_HUSBANDRY`, alapbol KI): kikapcsolva a kulcs nem megy ki, es egy meglevo kulcsot az
        // osszefesules levesz (V2.2 S3)
        husbandry: projectHusbandryEnabled(env)
          ? husbandryMetadata(
              product.datasheet,
              deriveLivestockKind(
                product.categories.map((row) => row.categoryId),
                await eloAllatFajtaReszfak(),
              ),
            )
          : null,
        uniquePiece: isWysiwygProduct(
          product.categories.map((row) => row.categoryId),
          await wysiwygReszfa(),
        ),
        medusaCollectionId: brand.medusaCollectionId,
        barcode: vonalkod.field
          ? { field: vonalkod.field, value: vonalkod.value }
          : null,
        variantMeasures: mertekek.measures,
        ...(omnibus ? { variantOmnibus: omnibus } : {}),
        writtenMeasures: kiirtMertekek,
        variantBarcodes: valtozatVonalkodok.flatMap((v) =>
          v.decision.field
            ? [{ sku: v.sku, field: v.decision.field, value: v.decision.value }]
            : [],
        ),
        /**
         * A SZORZO ITT VALIK SZOVEGGE, es itt van a helye: a `Decimal` alak a
         * PRISMA tipusa, es a metaadat kulcs-ertek parokat tart. A vetites mar
         * nem tudna eldonteni, hany tizedes kell -- a `toString` a tarolt
         * pontossagot adja vissza, nem egy talalgatast.
         */
        ...projectValtozatMezok(product.variants[0]),
        ...projectRendelesiKorlatok(product.unasSnapshot, product),
        ...csatornaBemenet(product.channelListings, env),
        /**
         * A KEPEK BOLTI URL-JEI, vagy `null`.
         *
         * A `null` NEM azt jelenti, hogy nincs kep: azt, hogy MOST nem tudunk
         * teljes listat adni (nincs meg a mester, serult a fajl, vagy elhasalt
         * a feltoltes). A vetites ilyenkor KIHAGYJA a mezot, tehat a boltban
         * mar kint levo kepek ERINTETLENUL maradnak.
         *
         * ES EZ PONTOSITAS A SAJAT KORABBI TERVEMHEZ KEPEST. Azt irtam, hogy a
         * termek KIMARAD a vetitesbol, ha a kepei nem mennek. Az tul szigoru:
         * akkor a NEV, a leiras es az allapot sem frissulne, holott azoknak
         * semmi kozuk a kepekhez. A helyes alak az, hogy a KEP-MEZO marad ki,
         * nem a termek.
         */
        images: publishedImageUrls,
        imagesCleared: kepekToroltek,
        imageTexts: imageTextsFor(
          kepekToroltek ? [] : publishedImageUrls,
          kepek,
          product.name,
        ),
        publication: {
          catalogAuthority: product.catalogAuthority,
          isActive: product.isActive,
          webshopSellable: product.webshopSellable,
          hiddenByOs: product.webshopHiddenByOs,
          activeVariantCount: aktivValtozatok.length,
          /*
            A CIKKSZAMOK A NEM-TERMEK KAPUHOZ KELLENEK. A lekerdezes mar
            hozza oket (`variants.select.sku`), tehat ez nem uj kor -- csak
            eddig nem jutottak el a szabalyig.
          */
          variantSkus: product.variants.map((valtozat) => valtozat.sku),
        },
      },
      futasIdeje,
    );

    /* AZ ÁRVA-KEZELÉS NYILVÁNTARTÁSA (SEO P0 PR 8 után): csak változásnál írunk. */
    if (
      (outcome.action === "created" ||
        outcome.action === "updated" ||
        outcome.action === "relinked") &&
      outcome.measures &&
      !sameLedger(outcome.measures.ledger, kiirtMertekek)
    )
      await saveWrittenMeasures(
        db as unknown as MeasureLedgerDatabase,
        product.id,
        outcome.medusaProductId,
        outcome.measures.ledger,
        futasIdeje,
      );

    if (outcome.action === "stopped") {
      /*
        A MEGALLT FUTAS NEM JUT EL A KOZZETETELI DONTESIG, tehat az ok
        ISMERETLEN -- a vonalkod sora ezert KIMEGY, ugyanugy, mint korabban.
        Egy ismeretlen allapotban elhallgatott jelzes rosszabb, mint egy
        folosleges.
      */
      vonalkodSort(vonalkod, product.id, nyersVonalkod, azonosKodudarab, null);
      out.stderr(
        `${productId}: MEGÁLLT (${outcome.reason}) ${outcome.details}\n`,
      );
      // az `orphaned-link` ismert allapot, emberi dontest ker: nem teszi a futast hibassa (a sora kimegy, a kor `stopped`-jaba szamit)
      if (stoppedProductIsRunFailure(outcome.reason)) {
        failed += 1;
        out.failed?.(productId, "stopped");
      }
      continue;
    }

    vonalkodSort(
      vonalkod,
      product.id,
      nyersVonalkod,
      azonosKodudarab,
      outcome.publication.reason,
    );
    /**
     * AMI NEM KERULT RA, A SIKER MELLE -- ES CSAK AKKOR, HA VAN MIT MONDANIA.
     *
     * MIERT KELL: a siker-blokk utolso sora azt mondja, hogy `reason:
     * értékesíthető a webshopban`. Az a PUBLIKACIOS dontes sajat indoka, de a
     * kimeneten ALLITASKENT olvasodik -- es pont ott all, ahol a termek
     * kategoria nelkul ment ki. Egy hallgatas felreolvashato; egy leirt allitas
     * viszont atveheto mondat, es a naplot olvaso azt fogja idezni.
     *
     * A HIANY OKAT MAR KIIRTUK feljebb (a lekepezes-hiany sorai), de az a
     * termek-sor ELOTT all, es kulon sorban. Ez a fel-sor a SIKER melle teszi
     * oda, ahol a dontes olvasodik.
     *
     * ES CSAK AKKOR ALL OTT, HA VAN MIT MONDANIA: egy sor, ami minden termeknel
     * megjelenik, ket nap alatt lathatatlan lesz. Ezert a MEGLEVO jelzesekre
     * epul (`incomplete`, `unmapped`), nem arra, hogy a lista ures -- egy
     * termek, aminek nincs is kategoriaja, nem "veszitett" semmit.
     */
    const kimaradt: string[] = [];
    if (categories.kind === "incomplete") kimaradt.push("kategória");
    if (brand.kind === "unmapped") kimaradt.push("gyűjtemény");
    if (similar.kind === "incomplete")
      kimaradt.push(`${similar.missing.length} hasonló kapcsolat`);

    out.stdout(
      `${productId}: ${outcome.action} -> ${outcome.medusaProductId}\n` +
        `      ${describePublication(outcome.publication)}\n` +
        (kimaradt.length
          ? `      nem került rá: ${kimaradt.join(", ")}\n`
          : "") +
        describeKepMasolas(masolas) +
        (termekLinkAtirt || termekLinkNemLekepezett.length
          ? `      régi-bolt link a leírásban: ${termekLinkAtirt} átírva` +
            (termekLinkNemLekepezett.length
              ? `, ${termekLinkNemLekepezett.length} nem leképezett (${termekLinkNemLekepezett.join(", ")})`
              : "") +
            "\n"
          : "") +
        describeCimValtozas(outcome.cim) +
        (outcome.action !== "created" && outcome.variantTitle
          ? describeDefaultVariantTitle(outcome.variantTitle)
          : "") +
        (outcome.action !== "created" && outcome.barcodes
          ? describeVariantBarcodes(outcome.barcodes)
          : "") +
        (outcome.action === "created" ||
        outcome.action === "updated" ||
        outcome.action === "relinked"
          ? describeVariantMeasures(outcome.measures, mertekek.skipped)
          : "") +
        (outcome.action !== "created" && outcome.omnibus
          ? describeVariantOmnibus(outcome.omnibus)
          : "") +
        (outcome.action === "created" && outcome.shipping
          ? `      szállítás: ${outcome.shipping}\n`
          : ""),
    );

    /**
     * A TERMEKISMERET KULON IRAS, A TERMEK UTAN, ES A HIBAJA KULON SOR.
     *
     * A termek mar kint van; ha az ismeret-vegpont elhasal (peldaul a bolt
     * oldalan meg nincs kint a modul), az NEM vonja vissza a termeket, de a
     * futas hibakoddal zarul, hogy ne latszodjon zoldnek.
     */
    try {
      const tudasKimenet = tudasBekapcsolva
        ? await knowledge!.project(
            product.id,
            tudas,
            true,
            outcome.medusaProductId,
          )
        : ({ action: "skipped", reason: "switch-off" } as const);
      if (tudasKimenet.action !== "skipped")
        out.stdout(
          `      termékismeret: ${
            tudasKimenet.action === "unchanged"
              ? "már így állt"
              : "most állítottuk be"
          } (${tudasKimenet.summary})\n`,
        );
      else if (tudasKimenet.reason === "no-link")
        out.stdout("      termékismeret: kihagyva, nincs bolti leképezés\n");
    } catch (error) {
      out.stderr(
        `${productId}: a termékismeret vetítése nem sikerült (${
          error instanceof MedusaAdminHttpError
            ? describeMedusaFailure(error)
            : error instanceof Error
              ? error.message
              : String(error)
        })\n`,
      );
      failed += 1;
      out.failed?.(productId, "knowledge-projection");
    }

    /**
     * A MARKA-MODUL ES A TERMEK KAPCSOLATA (SEO P0 PR 11), A TUDAS UTAN.
     *
     * Ugyanaz a szabaly, mint a tudasnal: a termek mar kint van, a bukas nem
     * vonja vissza, de a futas hibakoddal zarul. A gyujtemeny (`collection_id`)
     * irasa ATMENETILEG marad mellette: a markaoldal termeklistaja meg abbol
     * olvas. A sor csak akkor all ki, ha van mit mondania.
     */
    try {
      const markaKimenet = await brandModule!.project(
        outcome.medusaProductId,
        (product as { brand?: OsBrandForShop | null }).brand ?? null,
      );
      if (markaKimenet.action === "applied" || markaKimenet.osBrandId)
        out.stdout(describeBrandLink(markaKimenet));
    } catch (error) {
      out.stderr(
        `${productId}: a márka-kapcsolat vetítése nem sikerült (${
          error instanceof MedusaAdminHttpError
            ? describeMedusaFailure(error)
            : error instanceof Error
              ? error.message
              : String(error)
        })\n`,
      );
      failed += 1;
      out.failed?.(productId, "brand-link");
    }
  }

  /**
   * A ZARO SOR CSAK AKKOR ALL KI, HA VOLT MIT KIZARNI.
   *
   * Egy allando "0 vonalkod kihagyva" sor minden futasban ott allna, es epp
   * attol nem venne eszre senki, amikor NEM nulla. A nulla eset nem hallgatas:
   * a termekenkenti sorok hianya mondja meg ugyanazt.
   */
  /**
   * A KEPEK ZARO SZAMA UGYANAZZAL A SZABALLYAL: csak ha volt mit mondani.
   * A bukas KULON all, mert a teendo mas -- a sor valtozatlan maradt, tehat a
   * kovetkezo futas ujra probalja, es addig latszania kell, hany var meg.
   */
  if (masoltKepek || bukottKepek)
    out.stdout(
      `${masoltKepek} kép mestere került át` +
        (bukottKepek
          ? `, ${bukottKepek} nem sikerült -- azok sora változatlan, a következő futás újra próbálja.\n`
          : ".\n"),
    );

  /**
   * A KET SOR KULON ALL, ES AKKOR IS KIIRODIK, HA A MASIK NULLA.
   *
   * Egy osszevont "N vonalkod maradt ki" sor ket kulonbozo teendot mosna
   * ossze: az ismetlodesnel a forrasban azt kell eldonteni, melyik terméké a
   * kod; a tiltottaknal a lista mar eldontotte, hogy egyiküké sem ezen a
   * termeken, es ott a forras JAVITASA a teendo.
   */
  /**
   * A SZURO MERLEGE MINDIG KIIRODIK, MEG AKKOR IS, HA NULLA ILLESZKEDETT.
   *
   * A tobbi sor felteteles, mert azok ESEMENYT jelentenek. Ez a sor ALLAPOTOT:
   * azt mondja meg, hogy a szuro egyaltalan dolgozott-e. Egy halott sor a
   * listaban (rossz kis-nagybetu, elgepelt cikkszam) SEMMILYEN esemenyt nem
   * valt ki -- pontosan attol halott. A merleg az egyetlen hely, ahol
   * megjelenhet.
   *
   * MERVE 2026-09-10: a lista egy sora sosem illeszkedett volna, mert az ertek
   * kisbetusen allt benne. A darabszam stimmelt, a sor ott volt, es soha nem
   * sult volna el.
   */
  out.stdout(
    `A vetítési szűrő ${tiltoIndex.size} párosából ${tiltottVonalkod} ` +
      `illeszkedett | a futás ${megnezettTermek} terméket érintett.\n`,
  );

  if (tiltottVonalkod)
    out.stdout(
      `${tiltottVonalkod} vonalkód maradt ki a vetítési szűrő miatt. ` +
        `Ezek megmért, bizonyíthatóan téves értékek: a kód nem ezé a terméké. ` +
        `A javítás helye a forrás (UNAS); a szűrő addig tartja vissza.\n`,
    );

  if (linkAtirt || linkNemLekepezett.size)
    out.stdout(
      `Régi-bolt linkek a leírásokban: ${linkAtirt} átírva a Commerce-címre` +
        (linkNemLekepezett.size
          ? `, ${linkNemLekepezett.size} különböző út nem leképezett (érintetlen)`
          : "") +
        ".\n",
    );

  if (webshopbolKihagyott)
    out.stdout(
      `${webshopbolKihagyott} termék maradt ki, mert a felvevője nem kérte a webshopba.\n`,
    );

  if (kihagyottVonalkod)
    out.stdout(
      `${kihagyottVonalkod} vonalkód maradt ki ismétlődés miatt. ` +
        `A tisztítás helye a forrás (UNAS): ott dől el, melyik terméké a kód.\n`,
    );

  /**
   * A FUTAS HATOKORE, EGYSZER, A VEGEN -- NEM TERMEKENKENT.
   *
   * Ezt a parancs termekenkent NEM tudhatja: az ar es a keszlet KULON
   * parancsokban all, es ez a futas nem is kerdezi le oket. Amit tud, az a
   * sajat hatokore, es azt egyszer mondja ki.
   *
   * MIERT KELL: egy sikeres futas ma azt jelenti, hogy a TERMEK kiment -- nem
   * azt, hogy eladhato. A ket dolog kozotti kulonbseg eddig sehol nem allt, es
   * a siker-blokk `reason` sora eppen az erosebb olvasat fele huz.
   */
  if (!forgetOnly)
    out.stdout(
      "Ez a parancs nem állít árat és készletet: azok külön parancsok. " +
        "Egy sikeres futás azt jelenti, hogy a TERMÉK kiment, nem azt, hogy " +
        "eladható.\n",
    );

  return failed ? 1 : 0;
}
