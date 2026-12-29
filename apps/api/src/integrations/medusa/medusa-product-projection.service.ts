import {
  planVariantMeasureWrite,
  type VariantMeasureInput,
  type WrittenMeasures,
} from "./medusa-variant-measures.js";
import { buildProductDescription } from "@acropora/rich-text";
import { Injectable } from "@nestjs/common";

import {
  describeMedusaFailure,
  MedusaAdminHttpError,
  type MedusaAdminClient,
  type MedusaProductRow,
  type MedusaSalesChannelRow,
} from "./medusa-admin.client.js";
import {
  DEFAULT_OPTION_TITLE,
  DEFAULT_OPTION_VALUE,
} from "./medusa-default-variant.js";
import { vonalkodAlakjai } from "./medusa-barcode.policy.js";
import {
  OMNIBUS_METADATA_KEY,
  planOmnibusWrite,
  type VariantOmnibusInput,
} from "./medusa-variant-omnibus.js";
import {
  MedusaProductLinkRepository,
  type MedusaOrphanMark,
} from "./medusa-product-link.repository.js";
import {
  decidePublication,
  isDiscontinued,
  PUBLICATION_REASON_TEXT,
  type ProductPublicationState,
  type PublicationDecision,
} from "./medusa-publication.policy.js";

/**
 * Egy termék vetítése az Acropora OS-ből a Medusába.
 *
 * A kör egyetlen kérdése nem az, hogy MELY MEZŐK mennek át, hanem hogy a
 * futtatás MEGISMÉTELHETŐ-e. Ezért a szolgáltatás magja a döntés, nem az írás.
 */

import {
  medusaHandleFromSlug,
  medusaHandleParositas,
  type MedusaHandleParositas,
} from "./medusa-product-handle.js";
import {
  MEDUSA_ACCESSORY_IDS_KEY,
  MEDUSA_SIMILAR_IDS_KEY,
  relationIdsMetadataValue,
} from "./medusa-relations.policy.js";
import { MEDUSA_PACKAGE_COMPONENTS_KEY } from "./medusa-package-components.policy.js";
import {
  DISCONTINUED_KEY,
  mergeProductMetadata,
  PRIMARY_CATEGORY_KEY,
  LIVESTOCK_ARRIVED_KEY,
  LIVESTOCK_ARRIVAL_KEY,
  HUSBANDRY_KEY,
  UNIQUE_PIECE_KEY,
} from "./medusa-metadata-merge.js";
import {
  imageTextsMetadataPatch,
  type ProjectedImageText,
} from "./medusa-image-texts.js";
import type { ShippingOnCreate } from "./medusa-shipping-on-create.js";
import {
  projectVariantOptions,
  type VariantOptionsRefusal,
  type VariantRowForProjection,
} from "./medusa-variant-options.js";

export interface ProjectableProduct {
  id: string;
  name: string;
  /** A ROVID leiras (a mai `Product.description`). */
  description: string | null;
  /**
   * A HOSSZU leiras, vagy `null`.
   *
   * KULON MEZO, MERT A MAI BOLT IS KET HELYEN MUTATJA a ket szoveget, es ahol
   * mind a ketto letezik, a ROVID all elobb a lapon. A ketto nem valtozata
   * egymasnak: merve a publikalt termekeken, 972-nek CSAK rovid es 105-nek CSAK
   * hosszu leirasa van, tehat barmelyiket valasztanank egyedul, a masik halmaz
   * lapjai URESEN erkeznenek meg.
   */
  descriptionLong: string | null;
  /**
   * A JOVAHAGYOTT OS-SZOVEG (termekismeret, #1431), vagy `null`/hianyzo.
   *
   * Ha a `description` itt nem `null`, AZ megy a bolt leirasaba, a ket UNAS
   * leiras helyett, es a ket `unas_*_description` metaadat-kulcs nem megy ki:
   * azok a UNAS szovegerol szolnak, nem errol. A SEO-cim es a meta-leiras
   * kulon-kulon ir felul, csak ha van ertekuk. A dontes (mi jovahagyott, mi
   * elavult, kie a torzsadat) a hivonal all: `products/knowledge/
   * knowledge.policy.ts` `projectedCopy`.
   */
  knowledgeCopy?: {
    description: string | null;
    seoTitle: string | null;
    seoDescription: string | null;
  } | null;
  /**
   * A vetítendő változat cikkszáma, vagy `null`, ha nincs.
   *
   * A HÍVÓ SZERZŐDÉSE, és ki van írva, mert az adatbázisban a `sku` oszlop NEM
   * nullázható (`sku String @unique`). Vagyis a `null` itt sosem azt jelenti,
   * hogy „van változat, de nincs cikkszáma" - azt jelenti, hogy a hívó nem
   * TALÁLT olyan változatot, amit átvinne. A parancssori felület az AKTÍV
   * változatok közül veszi az elsőt.
   */
  primarySku: string | null;
  /**
   * AZ OSSZES AKTIV VALTOZAT-SOR, a UNAS kombinaciojaval egyutt.
   *
   * A `primarySku` ettol meg megmarad, es nem duplikacio: azt a HIANY
   * ellenorzesere hasznaljuk (van-e egyaltalan atviheto valtozat), es a
   * tengely nelkuli termek egyetlen bolti valtozata is azt viseli. Ez a lista
   * arrol szol, hogy HANY valtozat megy ki es milyen opciokkal.
   */
  variantRows: VariantRowForProjection[];
  /**
   * A publikációs döntés BEMENETE, nem a döntés.
   *
   * Szándékosan az állapot utazik és nem a kész döntés: így a szabályt a
   * szolgáltatás alkalmazza, és a hívó nem tudja kihagyni. Egy parancssori
   * felület, ami maga döntene, egy nap másképp döntene.
   */
  publication: ProductPublicationState;
  /**
   * A termek kategoriai MEDUSA azonositokkal, vagy `null`.
   *
   * A `null` NEM azt jelenti, hogy a termeknek nincs kategoriaja. Azt jelenti,
   * hogy a hivo NEM TUD teljes listat adni -- vagy mert a termeknek tenyleg
   * nincs egy sem, vagy mert van, de valamelyik meg nincs lekepezve a
   * Medusara. A ket eset kovetkezmenye ELLENTETES a jelentesben (az egyik
   * rendben van, a masik hianyt jelez), de a KERES torzsere nezve ugyanaz: a
   * mezo nem megy ki.
   *
   * A megkulonboztetes ezert a HIVONAL lakik, ahol az adat is van. Ide mar
   * csak a dontes erkezik: van teljes lista, vagy nincs.
   */
  medusaCategoryIds: string[] | null;
  /**
   * THE PRIMARY'S MEDUSA ID, for a product in the Acropora tree (SEO P0 PR
   * 10b); null otherwise. It goes out as `metadata.primary_category_id`, an
   * owned key, so a product back on the UNAS tree loses it in the merge.
   */
  primaryMedusaCategoryId: string | null;
  /**
   * EGY DARAB-E EZ A TERMEK (a WYSIWYG reszfa donti el).
   *
   * A DONTES A HIVONAL SZULETIK, itt csak az eredmenye all -- ugyanaz a
   * szerkezet, mint a `medusaCategoryIds` eseteben: a szabaly tiszta
   * fuggvenyben merheto (`medusa-wysiwyg.policy.ts`), a lekerdezes a
   * futtatoban.
   *
   * ES KIFEJEZETTEN NEM az `allow_backorder` ertekbol szarmazik: annak a
   * jelentese "nem rendelheto elore", nem "egy darab". A kirakat a kettot
   * kulon olvassa, mert egy proxy egy barmilyen okbol elorendeles-mentes
   * termek lapjara "Eladva" feliratot tenne.
   */
  uniquePiece: boolean;
  /**
   * A TERMEK KOVETKEZO ELO ALLAT ERKEZESE (V2.6 S3a): a kulcs erteke, mar kesz szovegkent (`livestockArrivalMetadata`), vagy
   * `null`/hianyzik, ha nincs olyan erkezes, amire a vevo elojegyezhet. A hiany veszi le a kulcsot az osszefesuleskor.
   */
  livestockArrival?: string | null;
  /**
   * A LEGUTOBBI BEERKEZES (e4352fe7): a kulcs erteke, mar kesz szovegkent (`livestockArrivedMetadata`), vagy `null`/hianyzik, ha
   * nem elo allat vagy nincs valodi bevetelezese. A hiany veszi le a kulcsot az osszefesuleskor.
   */
  livestockArrived?: string | null;
  /**
   * A TARTASI BLOKK (V2.2 S3): a kulcs erteke, mar kesz szovegkent (`husbandryMetadata`), vagy `null`/hianyzik, ha nincs mit
   * mondani (nem elo allat, nem ellenorzott, kikapcsolt kapcsolo). A hiany veszi le a kulcsot az osszefesuleskor.
   */
  husbandry?: string | null;
  /**
   * A GONDOZOTT "HASONLO" KAPCSOLATOK, MAR MEDUSA AZONOSITOKKAL.
   *
   * A DONTES A HIVONAL SZULETIK, ide csak az eredmenye erkezik -- ugyanaz a
   * szerkezet, mint a `medusaCategoryIds` es a `medusaCollectionId` eseteben. A
   * szabaly (rendezes, lekepezetlen celpont kihagyasa) tiszta fuggvenyben all:
   * `medusa-relations.policy.ts`.
   *
   * ES ITT NINCS `null` ESET, ELTEROEN A KATEGORIATOL. Ott a `null` azt jelenti,
   * hogy a hivo nem tud TELJES listat adni, es ilyenkor a mezo elmarad, mert egy
   * reszleges lista letorolhetne a tobbit. Itt a hordozo egy `metadata` kulcs,
   * aminek mi vagyunk a gazdaja: egy rovidebb lista nem vesz el semmit. A
   * lekepezetlen celpont ezert KIMARAD, es a hivo szamolja meg.
   *
   * AZ URES TOMB JELENTESE: "nincs kapcsolat, amit ki tudnank kuldeni". Ilyenkor
   * a kulcs NEM megy ki -- es az osszefesules LE IS VESZI a cel oldalrol, mert
   * `unas_` elotagu kulcs. Ez helyes: egy megszunt kapcsolat tunjon el a boltbol.
   */
  medusaSimilarIds: string[];
  /**
   * A KIEGESZITOK MEDUSA-AZONOSITOI. KOTELEZO MEZO, nem elhagyhato -- ugyanabbol
   * az okbol, mint a `medusaSimilarIds`: az ures lista DONTES (nincs kapcsolat),
   * a hianyzo mezo pedig azt jelentene, hogy a hivo elfelejtette feltolteni. A
   * ketto a metaadatban megkulonboztethetetlen lenne.
   */
  medusaAccessoryIds: string[];
  /**
   * A PACKAGE PRODUCT'S COMPONENTS AS `medusaProductId:qty` PAIRS, comma-joined (`medusa-package-components.policy.ts`), or
   * absent/empty when the product is no package or none of its components is in the shop. OPTIONAL on purpose, unlike the two
   * lists above: most callers (and every older fixture) build a product that is no package. An empty value leaves the key out,
   * and the merge takes a key that is no longer written off the shop's side (`unas_` prefix).
   */
  medusaPackageComponents?: string;
  /**
   * A MARKA MEDUSA-OLDALI GYUJTEMENY-AZONOSITOJA, vagy `null`.
   *
   * A `null` HAROM allapotot fed le a hivo oldalan (nincs markaja; van, de
   * nincs lekepezve; nincs bekapcsolva), es a kulonbseg ITT mar nem
   * visszafejtheto -- ugyanugy, mint a `medusaCategoryIds` eseteben. A
   * megkulonboztetes ezert a HIVONAL lakik, ahol az adat is van; ide csak a
   * dontes erkezik. A szabaly: `medusa-brand.policy.ts`.
   */
  medusaCollectionId: string | null;
  /**
   * A VALTOZAT VONALKODJA, MAR ELDONTOTT MEZONEVVEL, vagy `null`.
   *
   * A dontes (ervenyes-e, melyik mezobe valo, ismetlodik-e) a HIVONAL lakik, a
   * `medusa-barcode.policy` modulban -- ide mar csak az eredmeny erkezik. A
   * `null` HAROM allapotot fed le (nincs ertek; van, de nem vonalkod; ervenyes,
   * de ismetlodik), es a kulonbseg itt mar nem visszafejtheto: ugyanaz a
   * szerkezet, mint a `medusaCategoryIds` es a `medusaCollectionId` eseteben.
   */
  barcode: { field: "ean" | "upc"; value: string } | null;
  /**
   * A VÁLTOZATONKÉNTI VONALKÓD (SEO P0 PR 4), a `ProductBarcode` primary sorából,
   * cikkszám szerint, már eldöntött mezőnévvel. A frissítés-ág ebből írja a
   * változatok `ean`/`upc` mezőjét, a létrehozás a többváltozatos sorokat. Üres
   * lista: nincs kiírható kód (vagy a kapcsoló a régi utat választotta).
   * KÖTELEZŐ: egy hívó, aki elfelejti, ne a "nincs kód" alakban essen át.
   */
  variantBarcodes: { sku: string; field: "ean" | "upc"; value: string }[];
  /**
   * A változatok tömege és méretei (SEO P0 PR 8), a VERIFIED natív célú
   * tényekből (`decideVariantMeasures`). Üres vagy hiányzó: nincs mit kiírni.
   */
  variantMeasures?: VariantMeasureInput[];
  /**
   * AZ OMNIBUS HIVATKOZÁSI ÁR változatonként (V0.2, 2. szelet): a futó árcsökkentés
   * előtti 30 nap legalacsonyabb ára, kész JSON-szövegként; "" üríti a kulcsot (nem
   * fut árcsökkentés, vagy nincs nevezhető ár). HIÁNYZÓ: a kapcsoló
   * (`MEDUSA_PROJECT_OMNIBUS`) kikapcsolt, és a vetítés a kulcshoz NEM nyúl.
   */
  variantOmnibus?: VariantOmnibusInput[];
  /**
   * Amit a vetítés korábban kiírt (az árva-kezelés nyilvántartása): csak ezeket
   * az értékeket ürítheti, ha a mögöttük álló tény eltűnt.
   */
  writtenMeasures?: WrittenMeasures;
  /**
   * A MERTEKEGYSEG ES A MASODLAGOS EGYSEG, MAR SZOVEGGE ALAKITVA.
   *
   * A Medusa termek- es variant-modelljenek NINCS mertekegyseg-mezoje (merve a
   * telepitett 2.19.0 forrasan: a varianson `barcode`, `ean`, `upc`, `hs_code`,
   * `mid_code`, `material` es `metadata` all, egyik sem az), tehat mind a harom
   * a metaadatba megy, `unas_` elotaggal.
   *
   * MIERT MEGY KI A "db" IS, HOLOTT 1893-bol 1844 termeken az all: mert a
   * szukites egy BEEGETETT erteket tenne a kodba a MI katalogusunkrol, es az a
   * valosag elmozdulasakor csendben hazuggá valna. A szorzo azert `string`,
   * mert a metaadat kulcs-ertek parokat tart, es a Decimal alakot a HIVO
   * fogalmazza meg -- itt mar nem lehet eldonteni, hany tizedes kell.
   */
  unit: string | null;
  secondaryUnit: string | null;
  secondaryUnitFactor: string | null;
  /**
   * A RENDELESI KORLATOK: MINIMUM, MAXIMUM ES LEPESKOZ, mar szoveggé alakitva.
   *
   * A Medusa 2.19.0 termek- ES variant-modelljen NINCS rendelesi korlat mezo
   * (merve a telepitett forras modelljein: a varianson `allow_backorder`,
   * `barcode`, `ean`, `height`, `hs_code`, `images`, `length`,
   * `manage_inventory`, `material`, `metadata`, `mid_code`, `name`, `options`,
   * `origin_country`, `sku`, `thumbnail`, `title`, `upc`, `variant_rank`,
   * `weight`, `width` all -- egyik sem mennyisegi korlat), tehat mind a harom a
   * metaadatba megy, `unas_` elotaggal, a mertekegyseg precedense szerint.
   *
   * ES EGY CSAPDA, AMI NEV SZERINT KERESVE PONTOSAN FORDITVA LATSZIK: a Medusa
   * ISMER `min_quantity` es `max_quantity` mezot, tehat ugy tunhet, hogy a
   * rendelesi korlat mar tamogatott. NEM az: azok az ARHOZ tartoznak. A sajat
   * dokumentacioja szo szerint azt mondja roluk, hogy "the minimum quantity
   * required to be purchased for this price to be applied" -- vagyis mennyisegi
   * arszab, nem rendelheto mennyiseg. Ugyanaz az alak, mint a
   * `SupplierProduct.minimumOrderQuantity`, ami a BESZERZESI oldal minimuma.
   *
   * AMIT EZ AZ ATVITEL NEM AD: a bolt a korlatot NEM tartja be. A store
   * kosar-validatora a mennyisegre egyetlen feltetelt allit (`gt(0)`), es az
   * egyetlen mennyisegi kapu a keszlet, amit az `allow_backorder` kikapcsol --
   * es a vetites azt kifejezetten igazra allitja. A metaadat tehat ATVISZI az
   * adatot, de sem meg nem jeleniti, sem ki nem kenyszeriti; mindketto kulon
   * dontes, es a kirakat epitesekor merul fel.
   *
   * A HIVO ALAKITJA SZOVEGGE, ugyanabbol az okbol, mint a masodlagos egyseg
   * szorzojanal: a `Decimal` a Prisma tipusa, a metaadat kulcs-ertek parokat
   * tart, es a tizedesek szamat itt mar nem lehet eldonteni.
   */
  minimumOrderQuantity: string | null;
  maximumOrderQuantity: string | null;
  orderQuantityStep: string | null;
  /**
   * A MAI BOLTI CIM (a UNAS SefUrl-je), vagy `null`, ha nincs.
   *
   * A `null` NEM azt jelenti, hogy a termeknek ne lenne cime a boltban: azt,
   * hogy a hivo nem tud MAI cimet adni. A ket eset kovetkezmenye ellentetes --
   * ha nem kuldunk `handle`-t, a Medusa a NEVBOL szarmaztat egyet --, es a
   * megkulonboztetes ezert a hivonal lakik, ahol az adat is van.
   *
   * MIERT SZAMIT: merve az 1893 termeken (2026-09-03), a nevbol szarmaztatott
   * alak a mai SefUrl-lel mindossze NEGY esetben egyezne beture. A tobbi 1809
   * termek uj cimet kapna a boltban, es a regi hivatkozasok sehova nem
   * vezetnenek.
   */
  slug: string | null;
  /**
   * AZ INDEXELESI TILTAS, VAGY `null`.
   *
   * EZ AZ EGYETLEN SEO-TETEL, AMINEK ONALLO TETJE VAN, es a szam mondja meg,
   * miert: az 1893 termekbol MINDOSSZE KETTONEK van kezzel irt Meta blokkja, es
   * mindkettonel CSAK a `Robots` mezo all benne, `noindex, nofollow` ertekkel.
   * A tobbi 1891 `AutomaticMeta`, amit a UNAS a nevbol general -- azt a bolt is
   * tudna.
   *
   * VAGYIS AZ AT NEM VITEL ITT NEM VESZTESEG, HANEM A TILTAS ELTUNESE: az a ket
   * termek a boltban indexelhetove valna. Nem SEO-szoveg, hanem egy DONTES,
   * amit valaki meghozott, es amit csendben visszavonnank.
   */
  seoRobots: string | null;
  /**
   * A TOVABBI HAROM SEO-MEZO, ES AMIT A SZAMUK MOND ROLUK.
   *
   * A `seoRobots` melletti megjegyzes kimondja, hogy az 1893 termekbol
   * MINDOSSZE KETTONEK van kezzel irt Meta blokkja, es mindkettonel csak a
   * `Robots` mezo all benne. A tobbi AutomaticMeta, amit a UNAS a nevbol
   * general -- es a kliens azt NEM is olvassa (a SEO-mezok a `Meta`
   * gyerekelembol jonnek, annak hianyaban mind null).
   *
   * EZERT EZ A HAROM MEZO MA NULLA HATASU, es ezt kimondjuk, nem elhallgatjuk:
   * a metaadat csak akkor kap erteket, ha van mit beletenni, tehat egy ures
   * mezo nem kuld ki uresset. Azert all mégis itt, mert a `Meta` blokk
   * kitoltese a bolt oldalan barmikor megtortenhet, es akkor a lekepezes mar
   * keszen all -- nem pedig azert, mert ma barmit szallitana.
   */
  seoTitle: string | null;
  seoDescription: string | null;
  seoKeywords: string | null;
  /**
   * A MAI UNAS BOLTI CIM, TELJES URL-KENT, vagy `null`.
   *
   * NEM ugyanaz, mint a `slug`: az a cel oldali `handle` lesz, ez pedig a REGI
   * lap cime, amit a koltozes alatt vissza lehet keresni. Ezert megy a
   * metaadatba `unas_` elotaggal, a leirasokkal egy csoportba, es NEM a
   * `handle`-be.
   */
  unasProductUrl: string | null;
  /**
   * A TERMEK KEPEI, MAR SORRENDBEN, vagy `null`.
   *
   * A LISTA SORRENDJE MAGA AZ ADAT: az ELSO elem a fo kep, a tobbi utana a
   * megadott sorrendben. A cel oldalon ugyanez az alak all -- a rang a tomb
   * indexebol keletkezik --, tehat itt sincs kulon rang-mezo.
   *
   * A `null` NEM azt jelenti, hogy a termeknek nincs kepe. Azt jelenti, hogy a
   * HIVO nem tud listat adni. A ket eset kovetkezmenye a keres torzsere nezve
   * ugyanaz (a mezo nem megy ki), de a jelentesben ELLENTETES, es ezert a
   * megkulonboztetes a hivonal lakik, ahol az adat is van -- ugyanugy, mint a
   * kategoriaknal es a bolti cimnel.
   *
   * MIERT NEM MEGY KI SOSEM URES TOMB: az `images` a cel oldalon az
   * update-agon CSERE-szemantikaju, tehat az ures lista LETOROLNE a termek
   * meglevo kepeit -- csendben, mert a hivas sikerrel terne vissza. Merve a
   * mai adaton: 1893 termekbol 88-nak nincs egyetlen kepe sem, tehat ez nem
   * elmeleti eset.
   *
   * AMI NEM UTAZIK VELE: az ALT SZOVEG. A cel oldali HTTP-ut a kepobjektumban
   * kizarolag `url`-t fogad, minden mas kulcsot csendben eldob. Ezert a lista
   * szandekosan URL-eket hordoz, nem objektumokat: egy `alt` mezo itt azt
   * igerne, hogy atmegy.
   */
  images: string[] | null;
  /**
   * A KÉPEK TÖRLÉSE, KIFEJEZETT SZÁNDÉKKAL (T4.1-D3, a képtörlés). Az üres vagy
   * hiányzó `images` szándékosan nem töröl (lásd lent), ezért egy OS-gazdájú
   * termék UTOLSÓ képének törlése eddig nem jutott el a boltba: nulla képsornál
   * a kiadó meg sem hívódik, a mező kimarad, és a régi kép kint marad. Ez a jelző
   * mondja ki, hogy a nulla kép tény, nem hiányzó tudás: csak a vetítő állítja,
   * és csak akkor, ha a terméknek nincs képsora ÉS az OS a gazdája (a UNAS-gazdájú
   * termék képsorát az import írja, ott a nulla lehet átmeneti).
   */
  imagesCleared?: boolean;
  /**
   * A KÉPEK ALT SZÖVEGE a kiadott URL-ekkel (SEO P0 PR 9), vagy `null`.
   *
   * A `null` itt is "most nem tudunk listát adni": a bolt oldalán álló érték
   * marad (`imageTextsMetadataPatch`), ugyanúgy, ahogy a képek is maradnak.
   */
  imageTexts: ProjectedImageText[] | null;
}

export type ProjectionOutcome =
  /** Nem volt odaát, létrehoztuk, és rögzítettük a leképezést. */
  | {
      action: "created";
      medusaProductId: string;
      publication: ProjectionPublicationReport;
      /**
       * A REGI ES AZ UJ BOLTI CIM, HA KULONBOZNEK -- kulonben `null`.
       *
       * A kisbetusites EGYIRANYU: az uj alakbol nem lehet visszafejteni a
       * regit. Ha a par nem a vetitessel EGYUTT keletkezne, kesobb mar
       * sehonnan nem allna elo, es az atiranyitasoknak nem lenne forrasa.
       *
       * NEM atiranyitas-kezeles: csak a par, amit a parancs kiir, es amit a
       * kimenet atiranyitasaval le lehet menteni.
       */
      cim: MedusaHandleParositas | null;
      /**
       * A SZÁLLÍTÁS SORSA A LÉTREHOZÁSKOR (kártya 2a7f2313), egy mondatban:
       * kapott-e profilt, és mi lett a szállítási osztállyal. Csak akkor van,
       * ha a vetítés a szállítást is kezeli; a termék akkor is kint van, ha
       * az osztály kiírása elhasalt, és ez a mondat mondja ki.
       */
      shipping?: string;
      /** A változatok tömege és méretei a létrehozás után (SEO P0 PR 8). */
      measures?: VariantMeasureSyncReport;
    }
  /**
   * A meglévő terméket módosítottuk: `updated`, ha volt leképezés,
   * `relinked`, ha nem volt, de a külső azonosító megtalálta az ÉLŐ terméket
   * (és a leképezés ebből állt helyre). A kettő UGYANAZT írja odaát.
   */
  | {
      action: "updated" | "relinked";
      medusaProductId: string;
      publication: ProjectionPublicationReport;
      cim: MedusaHandleParositas | null;
      /** the default variant's name was brought in step with the product's (or could not be) */
      variantTitle?: DefaultVariantTitleReport;
      /**
       * A METAADAT SORSA EBBEN A FUTASBAN -- mert a hallgatas itt draga.
       *
       * Harom kulonbozo dolog tortenhet, es kivulrol MINDHAROM ugyanugy nez ki
       * (a termek frissult):
       *
       *   "merged"      osszefesultunk: az idegen kulcsok megmaradtak
       *   "unreadable"  a lekerdezes elhasalt, ezert NEM kuldtunk metaadatot
       *   "skipped"     nem volt mondanivalonk, es nem volt mit elvenni
       *
       * A masodik a fontos: olyankor a termek TOBBI mezoje frissul, a metaadat
       * viszont valtozatlan marad. Enelkul a jelentes "kesz"-t mondana egy
       * felig elvegzett futasra.
       */
      metadata: "merged" | "unreadable" | "skipped";
      /**
       * A változatok vonalkódja ebben a futásban (SEO P0 PR 4), ha volt kiírható
       * kód. A termék akkor is frissült, ha egy változat írása elhasalt: a
       * jelentés mondja ki, melyiké.
       */
      barcodes?: VariantBarcodeSyncReport;
      /** A változatok tömege és méretei ebben a futásban (SEO P0 PR 8). */
      measures?: VariantMeasureSyncReport;
      /** Az Omnibus hivatkozási ár a változatokon (V0.2), csak ha volt mit mondani. */
      omnibus?: VariantOmnibusSyncReport;
      /** A MI kulcsaink, amiket ez a futas levett a cel oldalrol. */
      metadataRemovedKeys: string[];
      /**
       * A lekerdezes hibauzenete, ha `metadata: "unreadable"`. Enelkul a
       * jelentes annyit mondana, hogy nem sikerult -- azt nem, hogy MIERT, es
       * egy lejart kulcs meg egy halozati hiba ket kulonbozo teendo.
       */
      metadataError?: string;
    }
  /** Nem lehet folytatni, és megmondjuk, miért. */
  | { action: "stopped"; reason: ProjectionStopReason; details: string };

/** Amit a jelentés a publikációs oldalról kiír. */
export interface ProjectionPublicationReport {
  status: PublicationDecision["status"];
  salesChannel: PublicationDecision["salesChannel"];
  reason: string;
  /**
   * Melyik csatornára írtunk, és mi a NEVE.
   *
   * Kiírjuk, nem állítjuk. Egy rossz, de létező azonosítót az vesz észre, aki
   * a jelentést olvassa - és nem egy ellenőrzés, ami egy jogos átnevezésre is
   * pirosodna.
   */
  salesChannelName: string;
}

export type ProjectionStopReason =
  /**
   * A valtozat-kombinaciokbol NEM kepezheto konzisztens Medusa opcio-keszlet.
   *
   * A pontos alesetek a `medusa-variant-options.ts`-ben allnak, es a nevuk
   * atkerul ide valtozatlanul: a jelentesnek meg kell mondania, MELYIK
   * ellentmondas allitott meg, mert a teendo alesetenkent mas (hianyzo
   * tengely-nev az importban javul, ket azonos kombinacio a torzsadatban).
   */
  | VariantOptionsRefusal
  /**
   * A külső azonosító csak PUHÁN TÖRÖLT terméke(ke)n ül: MEGSZAKADT AZONOSSÁGI
   * LÁNC. Lásd az indoklást a `project` törzsében.
   */
  | "broken-identity-chain"
  /** Több ÉLŐ termék viseli ugyanazt a külső azonosítót. */
  | "ambiguous"
  /**
   * A hívó nem adott átvihető cikkszámot, tehát nincs mit változatként
   * átvinni.
   *
   * A NEVE SZÁNDÉKOSAN NEM „nincs cikkszáma": a `sku` oszlop nem nullázható,
   * tehát a termékNEK lehet cikkszáma - csak nem olyan változaton, amit a
   * hívó átvinne. A pontos okot az tudja, aki a lekérdezést futtatta; a
   * szolgáltatás csak azt tudja, hogy nem kapott értéket, és csak ezt is
   * állítja.
   */
  | "no-sku"
  /**
   * A keresés kimerítette a limitet, tehát lehet több találat is. Csonkolt
   * halmazon nem döntünk: az élők száma ilyenkor nem megbízható.
   */
  | "lookup-truncated"
  /**
   * Nincs beállítva a storefront csatorna azonosítója.
   *
   * MEGÁLLUNK, és nem "óvatoskodunk". A csatorna-kötésnek három alakja van, és
   * kettő közülük kívülről egyformán néz ki: ha a mezőt elhagynánk, a linkek
   * érintetlenül maradnának, miközben a status átáll - félkész állapot. Ha
   * üres listát küldenénk, az egy LEKÖTÉS, amit egy hét múlva senki nem tud
   * megkülönböztetni egy szándékos döntéstől. Mindkét óvatos alak rosszabb a
   * hibánál.
   */
  | "sales-channel-not-configured"
  /**
   * A beállított csatorna azonosítója nem létezik a cél oldalon.
   *
   * Ez az az eset, amit egy környezetből a másikba átörökölt beállítás
   * okoz. Az ELSŐ használatkor derül ki, egyszer, nem minden hívásnál - és
   * ez a jó pillanat: egy termék, ami nem jelenik meg a boltban, sokkal
   * később és sokkal drágábban mondaná el ugyanezt.
   */
  | "sales-channel-not-found"
  /**
   * EGY OLVASÓ Medusa-hívás elhasalt.
   *
   * Külön áll az írástól, és ez a legfontosabb különbség a kettő között: egy
   * olvasás bukásánál BIZTOSAN nem változott semmi odaát, egy írásénál nem
   * tudjuk. A jelentést olvasónak ez a legelső kérdése, tehát a NÉV mondja
   * meg, ne a szöveg.
   */
  | "medusa-read-failed"
  /**
   * EGY ÍRÓ Medusa-hívás elhasalt.
   *
   * A hívás elindult, tehát a cél oldali állapotot NEM tudjuk. Ilyenkor a
   * leképezést sem írjuk: egy leképezés azt állítaná, hogy a termék odaát a
   * mi azonosítónkon áll, holott épp ez az, ami bizonytalan.
   */
  | "medusa-write-failed"
  /**
   * A LEKÉPEZÉS ÁRVA: olyan bolti termékre mutat, ami már nincs.
   *
   * KÜLÖN ÁLL a `medusa-write-failed`-től, és pont azon a tengelyen, amin az
   * az írást elválasztja az olvasástól. Egy írás bukásánál azért nem tudjuk a
   * cél oldali állapotot, mert a hívás elindulhatott; egy HTTP 404-nél viszont
   * TUDJUK: nem volt mit módosítani, tehát odaát biztosan nem változott semmi.
   * Ugyanaz a név a kettőre azt mondaná a jelentés olvasójának, hogy „próbáld
   * újra" -- holott ez az egyetlen írásbukás, amit az ismétlés SOHA nem old
   * meg, és ami emberi döntést kér.
   */
  | "orphaned-link";

/**
 * A MEGALLT TERMEK HIBA-E A FUTASNAK (task t-20261116-arva-kotes, acrobot 53748). Az `orphaned-link` NEM: a kotes egy olyan bolti
 * termekre mutat, ami nincs meg (HTTP 404), es ez egy ismert allapot, ami EMBERI dontest ker (`--forget-link`), nem futasi hiba. Ha az
 * ilyen termek a futast `failed`-re (kilepesi kod 1, FAILED kor) tenne, egy egyetlen ilyen termek minden kort bukottnak mutatna, es
 * elfedne a valodi hibakat (mert 2026-11-16-an a stage-en pontosan ez tortent: `stopped {"orphaned-link": 1}`). A sora tovabbra is
 * kimegy a hibakimenetre es a `lastRound.stopped`-be szamit; a jelolt arvak szama a `lastRound.orphanedLinks`.
 */
export function stoppedProductIsRunFailure(
  reason: ProjectionStopReason,
): boolean {
  return reason !== "orphaned-link";
}

/**
 * MIÉRT nincs átvihető cikkszám - és a szolgáltatás EZT MEG TUDJA MONDANI.
 *
 * Az első változatom azt írta, hogy „a terméknek nincs cikkszáma". Ezt innen
 * nem lehet tudni, és ráadásul NEM IGAZ: az adatbázisban a `sku` oszlop nem
 * nullázható (`sku String @unique`), tehát a termékNEK lehet cikkszáma. A
 * mondat egy olyan állapotot nevezett meg, ami elő sem állhat, és a teendőre is
 * rosszul mutatott: cikkszámot kerestetett, ahelyett hogy változatot
 * aktiváltatna.
 *
 * A PONTOS OK VISZONT ITT VAN, plumbing nélkül: az `activeVariantCount` már
 * megérkezik a publikációs bemenetben, ugyanabból a lekérdezésből. A két mező
 * együtt eldönti, melyik eset áll fenn - és a MÁSODIK eset (aktív változat van,
 * cikkszám mégsem jött) a hívó szerződésszegése, amit szintén meg kell
 * nevezni, nem elhallgatni.
 */
function describeMissingSku(product: ProjectableProduct): string {
  if (product.publication.activeVariantCount === 0)
    return (
      `${product.id}: nincs AKTÍV változata, ezért nincs átvihető cikkszám. ` +
      `Ez NEM cikkszám-hiány: a mező nem nullázható, tehát a terméknek lehet ` +
      `inaktív változata cikkszámmal. A teendő egy változat aktiválása.`
    );

  return (
    `${product.id}: a hívó ${product.publication.activeVariantCount} aktív ` +
    `változatot jelzett, elsődleges cikkszámot mégsem adott. Ez ellentmondó ` +
    `bemenet, nem termék-állapot: a hívót kell megnézni.`
  );
}

/**
 * Az egyetlen opció, amit a Medusa megkövetel.
 *
 * A séma szerint csak a cím kötelező, a MUNKAFOLYAMAT viszont megtagadja az
 * opció nélküli terméket. Egy egyváltozatos terméknek is kell legalább egy
 * opció, tehát adunk neki egyet. Ez nem üzleti fogalom, hanem a cél oldali
 * modell kötelező eleme, és a neve is ezt mondja.
 */

@Injectable()
export class MedusaProductProjectionService {
  constructor(
    private readonly links: MedusaProductLinkRepository,
    private readonly medusa: MedusaAdminClient,
    /**
     * A storefront csatorna azonosítója, vagy `null`, ha nincs beállítva.
     *
     * Konstruktor-paraméter és nem futásidejű környezet-olvasás, hogy a
     * "hiányzó beállításnál megállunk" tulajdonság hálózat nélkül mérhető
     * legyen.
     */
    private readonly storefrontSalesChannelId: string | null,
    /**
     * A SZÁLLÍTÁS A LÉTREHOZÁSKOR (kártya 2a7f2313): profil és osztály. Ha
     * nincs megadva, a létrehozás a korábbi módon megy, profil nélkül.
     */
    private readonly shipping?: ShippingOnCreate,
  ) {}

  /** Az első használatkor kérdezzük le, utána a folyamat élettartamára tartjuk. */
  private resolvedChannel: MedusaSalesChannelRow | null | undefined;

  private async resolveSalesChannel(): Promise<MedusaSalesChannelRow | null> {
    if (this.resolvedChannel !== undefined) return this.resolvedChannel;
    this.resolvedChannel = await this.medusa.findSalesChannel(
      this.storefrontSalesChannelId!,
    );
    return this.resolvedChannel;
  }

  async project(
    product: ProjectableProduct,
    now: Date,
  ): Promise<ProjectionOutcome> {
    if (!product.primarySku)
      return {
        action: "stopped",
        reason: "no-sku",
        details: describeMissingSku(product),
      };

    /**
     * A VALTOZAT-KEPZES A LEGELSO LEPESEK KOZOTT ALL, ES EZ NEM SORREND-IZLES.
     *
     * Ha ebbol ellentmondas jon, akkor a termek NEM allithato elo helyesen a
     * boltban -- es ezt azelott kell kimondani, hogy barmit is IRTUNK volna.
     * Egy kesobbi megallas mar egy felig frissitett terméket hagyna maga utan.
     */
    const valtozatok = projectVariantOptions(product.variantRows);
    if (!valtozatok.ok)
      return {
        action: "stopped",
        reason: valtozatok.reason,
        details: `${product.id}: ${valtozatok.details}`,
      };

    if (!this.storefrontSalesChannelId)
      return {
        action: "stopped",
        reason: "sales-channel-not-configured",
        details:
          `${product.id}: nincs beállítva a storefront csatorna azonosítója. ` +
          `Nem küldtünk semmit: sem státuszt, sem csatorna-műveletet. ` +
          `A csatorna elhagyása félkész állapotot hagyna, az üres lista pedig ` +
          `lekötésnek látszana, és egyik sem különböztethető meg utólag egy ` +
          `szándékos döntéstől.`,
      };

    /**
     * A csatorna LÉTEZÉSE egyszer, az első használatkor.
     *
     * Nem minden hívásnál: az azonosító nem változik futás közben. Az első
     * használat viszont a legkorábbi pillanat, amikor egy átörökölt vagy
     * elgépelt beállítás kiderülhet.
     */
    let channel: MedusaSalesChannelRow | null;
    try {
      channel = await this.resolveSalesChannel();
    } catch (error) {
      return {
        action: "stopped",
        reason: "medusa-read-failed",
        details:
          `${product.id}: a storefront csatorna lekérdezése elhasalt ` +
          `(${describeMedusaFailure(error)}). Nem írtunk semmit.`,
      };
    }
    if (!channel)
      return {
        action: "stopped",
        reason: "sales-channel-not-found",
        details:
          `${product.id}: a beállított storefront csatorna ` +
          `(${this.storefrontSalesChannelId}) nem létezik a cél oldalon. ` +
          `A csatorna azonosítója KÖRNYEZETENKÉNTI érték: a stage azonosítója ` +
          `az élesen nem létezik. Nem küldtünk semmit.`,
      };

    const publication = decidePublication(product.publication);
    /**
     * Amit a jelentés kiír. A brief 11. tesztje ezt követeli: a felület
     * mondja meg, publikáció és csatorna szinten MIT változtatott. Egy
     * "kész" sor önmagában nem mondja meg, mi lett a termékkel.
     */
    const report: ProjectionPublicationReport = {
      status: publication.status,
      salesChannel: publication.salesChannel,
      reason: PUBLICATION_REASON_TEXT[publication.reason],
      salesChannelName: channel.name,
    };
    const salesChannels =
      publication.salesChannel === "attach"
        ? [{ id: this.storefrontSalesChannelId }]
        : [];

    /**
     * A MEZO CSAK AKKOR KERUL A TORZSBE, HA VAN MIT KULDENI.
     *
     * Ures tombot SOHA nem kuldunk: ha a `categories` csere-szemantikaju (a
     * `sales_channels` bizonyitottan az), az ures lista TOROLNE a termek
     * besorolasat -- csendben, mert a hivas sikerrel terne vissza.
     */
    const categoryPatch =
      product.medusaCategoryIds && product.medusaCategoryIds.length > 0
        ? { categories: product.medusaCategoryIds.map((id) => ({ id })) }
        : {};

    /**
     * A MARKA GYUJTEMENYE, ES A MEZO ELHAGYASA ITT IS DONTES.
     *
     * Ugyanaz az alak, mint a kategoriaknal, es ugyanabbol az okbol: a
     * `collection_id: null` LEVENNE a termekrol azt a gyujtemenyt, amit a bolt
     * oldalan barki mas oda tett. A vetites nem a marka gazdaja, tehat amit nem
     * tudunk megnevezni, ahhoz nem is nyulunk.
     */
    const collectionPatch = product.medusaCollectionId
      ? { collection_id: product.medusaCollectionId }
      : {};

    /**
     * A `handle` MEZO ELHAGYASA ES AZ URES ERTEK NEM UGYANAZ, ugyanugy, mint a
     * kategoriaknal -- csak itt a kulonbseg MERT, nem felteves.
     *
     * Ha a mezot elhagyjuk, a Medusa a NEVBOL szarmaztat handle-t
     * (`productCategory.handle ??= kebabCase(name)` a kategoriaknal merve, a
     * termeknel ugyanez a minta). Ha URESET kuldenenk, azt vagy elutasitana,
     * vagy felulirna a mar meglevo cimet -- mindket eset rosszabb, mint ha a
     * mezo nem megy ki.
     *
     * Ezert a `medusaHandleFromSlug` `null`-t ad, ha nincs mit atvinni, es a
     * mezo ilyenkor KI SEM KERUL a kerésbe.
     */
    const handle = medusaHandleFromSlug(product.slug);
    const handlePatch = handle ? { handle } : {};
    /**
     * A REGI-UJ PAR UGYANITT SZULETIK, ahol a cim maga. Egy kesobbi, kulon
     * szamolas ugyanezt a lekepezest ismetelne meg -- es a ketto elcsuszhatna.
     */
    const cim = medusaHandleParositas(product.slug);

    /**
     * A `metadata` MEZOBE MEGY, MERT A MEDUSANAK NINCS SAJAT SEO-MEZOJE.
     *
     * Merve a telepitett 2.19.0 tipusdefiniciojan (acrobot, 2026-09-03): a
     * `CreateProductDTO` ismer `thumbnail`, `images`, `handle` es `metadata`
     * mezot -- SEO-mezot nem. A `metadata` tehat nem kenyelmi valasztas, hanem
     * az egyetlen hely, ahol ez az ertek atmehet.
     *
     * A KULCS `snake_case`, a Medusa sajat konvencioja szerint. Es a mezo
     * ELMARAD, ha nincs ertek: egy ures `metadata` felulirna, amit a bolt
     * oldalan barki mas oda tett.
     */
    /**
     * A KET LEIRAS OSSZERAKASA, ES A METAADAT MINDKETTOT VISZI.
     *
     * A cel oldalon EGY leiras-mezo van, a mai bolt viszont KET helyen mutatja
     * a ket szoveget. Ezert a fo mezobe osszefuzve mennek (rovid elol, ahogy a
     * lapon allnak), a metaadatba pedig KULON is -- hogy a kirakat ket slotba
     * tudja tenni oket, ahogy a mai bolt teszi.
     *
     * A KIVETEL: ha az egyik szoveg tartalmazza a masikat, csak a tartalmazo
     * megy a fo mezobe. Merve a publikalt termekeken: 79 ilyen eset van a 181
     * ket-mezosbol, es a TOBBSEG a forditott irany (66-nal a HOSSZU van benne a
     * ROVIDBEN). Egy egyiranyu vizsgalat 66 lapon hagyna ott a duplikatumot.
     */
    const descriptions = product.knowledgeCopy?.description
      ? { description: product.knowledgeCopy.description, metadata: {} }
      : buildProductDescription(product.description, product.descriptionLong);
    const seoTitle = product.knowledgeCopy?.seoTitle ?? product.seoTitle;
    const seoDescription =
      product.knowledgeCopy?.seoDescription ?? product.seoDescription;

    /**
     * A METAADAT MINDEN DARABJA KULON FELTETELES, ES EZ NEM STILUS.
     *
     * Egy `null` vagy ures erteket kikuldeni nem ugyanaz, mint elhagyni a
     * kulcsot: a cel oldal osszefesul, es az ures szoveg TOROL (Medusa
     * `mergeMetadata`). Ezert minden mezo csak akkor kerul bele, ha van erteke;
     * a mar nem mondott sajat kulcsot az osszefesules veszi le, `""`-vel.
     */
    const seoMetadata = {
      ...(product.seoRobots ? { seo_robots: product.seoRobots } : {}),
      ...(seoTitle ? { seo_title: seoTitle } : {}),
      ...(seoDescription ? { seo_description: seoDescription } : {}),
      ...(product.seoKeywords ? { seo_keywords: product.seoKeywords } : {}),
      ...(product.unasProductUrl
        ? { unas_product_url: product.unasProductUrl }
        : {}),
      ...(product.unit ? { unas_unit: product.unit } : {}),
      ...(product.secondaryUnit
        ? { unas_secondary_unit: product.secondaryUnit }
        : {}),
      ...(product.secondaryUnitFactor
        ? { unas_secondary_unit_factor: product.secondaryUnitFactor }
        : {}),
      ...(product.minimumOrderQuantity
        ? { unas_minimum_order_quantity: product.minimumOrderQuantity }
        : {}),
      ...(product.maximumOrderQuantity
        ? { unas_maximum_order_quantity: product.maximumOrderQuantity }
        : {}),
      ...(product.orderQuantityStep
        ? { unas_order_quantity_step: product.orderQuantityStep }
        : {}),
      /**
       * A JELZO CSAK AKKOR KERUL BE, HA IGAZ -- es a hianya a "nem egyedi".
       *
       * Egy kikuldott `"false"` ugyanezt jelentene, de a kirakat oldalan a
       * HIANYZO jelzo mar most is hamisat ad, tehat a ket alak kozul ez a
       * szukebb. A kikerult termekrol pedig nem a `"false"` ertek, hanem az
       * OSSZEFESULES veszi le a kulcsot (`medusa-metadata-merge.ts`).
       */
      ...(product.uniquePiece ? { [UNIQUE_PIECE_KEY]: "true" } : {}),
      // csak akkor kerul be, ha van; a hianya a "nincs ilyen erkezes", az osszefesules veszi le (V2.6 S3a)
      ...(product.livestockArrival
        ? { [LIVESTOCK_ARRIVAL_KEY]: product.livestockArrival }
        : {}),
      // csak akkor kerul be, ha van mit mondani; a hianya veszi le a kulcsot az osszefesuleskor (V2.2 S3)
      ...(product.husbandry ? { [HUSBANDRY_KEY]: product.husbandry } : {}),
      // csak akkor kerul be, ha van; a hianya veszi le a kulcsot az osszefesuleskor (e4352fe7)
      ...(product.livestockArrived
        ? { [LIVESTOCK_ARRIVED_KEY]: product.livestockArrived }
        : {}),
      ...(isDiscontinued(publication.reason, product.unasProductUrl)
        ? { [DISCONTINUED_KEY]: "true" }
        : {}),
      ...(product.primaryMedusaCategoryId
        ? { [PRIMARY_CATEGORY_KEY]: product.primaryMedusaCategoryId }
        : {}),
      /**
       * A KAPCSOLATOK EGY SZTRINGBEN, VESSZOVEL. Ures listara a kulcs KI SEM
       * MEGY: egy ures ertek ugyanazt jelentene, mint a hianya, csak a bolt
       * oldalan hagyna maga utan egy ertelmetlen kulcsot.
       */
      ...(product.medusaSimilarIds.length > 0
        ? {
            [MEDUSA_SIMILAR_IDS_KEY]: relationIdsMetadataValue(
              product.medusaSimilarIds,
            ),
          }
        : {}),
      /**
       * A KIEGESZITOK UGYANIGY, KULON KULCSON. Ures listara ez a kulcs sem megy
       * ki -- es a ket lista FUGGETLEN: egy termeknek lehet hasonlo kapcsolata
       * kiegeszito nelkul es forditva.
       */
      ...(product.medusaAccessoryIds.length > 0
        ? {
            [MEDUSA_ACCESSORY_IDS_KEY]: relationIdsMetadataValue(
              product.medusaAccessoryIds,
            ),
          }
        : {}),
      // the package contents; the key is left out when there is nothing to say (the merge then takes it off the shop's side)
      ...(product.medusaPackageComponents
        ? { [MEDUSA_PACKAGE_COMPONENTS_KEY]: product.medusaPackageComponents }
        : {}),
    };
    /**
     * AMIT MI MONDUNK. A cel oldalon allo TOBBI kulcsot a `mergeProductMetadata`
     * orzi meg -- de csak az UPDATE agon, mert egy uj termeken nincs mit
     * megorizni.
     */
    const ourMetadata: Record<string, string> = {
      ...seoMetadata,
      ...descriptions.metadata,
    };
    const createMetadata = {
      ...ourMetadata,
      ...imageTextsMetadataPatch(product.imageTexts, null),
    };
    const createMetadataPatch =
      Object.keys(createMetadata).length > 0
        ? { metadata: createMetadata }
        : {};

    /**
     * A KEPEK ES A FO KEP EGYUTT MENNEK, ES A THUMBNAIL MINDIG KIIRODIK.
     *
     * A ket mezot azert epiti egy helyen ez a foltocska, mert egyutt igazak:
     * a fo kep a lista ELSO eleme, es ha a lista nem megy ki, a thumbnailnek
     * sincs mire mutatnia.
     *
     * A THUMBNAIL NEM HAGYHATO EL, ES EZ MERT KULONBSEG A KET AG KOZOTT: a
     * create-ag normalizaloja visszaesik az `images[0].url` ertekere, ha a mezo
     * hianyzik; az UPDATE-agon viszont nincs ilyen visszaeses, ott a REGI ertek
     * maradna. Egy megvaltozott fo kep tehat a masodik futastol csendben nem
     * erne at -- es a vetites eppen a masodik futastol update-el.
     *
     * URES LISTA SOSEM MEGY: sem a `null`, sem az ures tomb nem kerul a
     * torzsbe, mert az update-agon a mezo csere-szemantikaju, es az ures lista
     * letorolne a termek meglevo kepeit. Kivetel a kifejezett `imagesCleared`:
     * akkor a torles a szandek, es a fo kep is lekerul.
     */
    const imagePatch =
      product.images && product.images.length > 0
        ? {
            images: product.images.map((url) => ({ url })),
            thumbnail: product.images[0],
          }
        : product.imagesCleared
          ? { images: [], thumbnail: null }
          : {};

    /**
     * THE WRITE TO A PRODUCT WE ARE LINKED TO, used by the `updated` AND the
     * `relinked` path. KZ Amino stage run (#1431 comment 5972125293, finding
     * 3): a `relinked` run used to stop at the link, so the description, the
     * metadata and everything else waited for a second run. A run that finds
     * the product writes it, whichever way it found it.
     */
    const updateLinked = async (
      medusaProductId: string,
    ): Promise<ProjectionOutcome> => {
      /**
       * A CEL OLDALI METAADAT LEKERDEZESE, MIELOTT IRUNK.
       *
       * Ebbol tudjuk, mely sajat kulcsunkat kell levenni: a cel oldal
       * OSSZEFESUL (merve 2026-10-08), tehat egy kulcs csak akkor tunik el, ha
       * `""` ertekkel kuldjuk, ahhoz pedig tudni kell, hogy ott all.
       *
       * A BUKAS IRANYA A MEGORZES FELE ALL: ha a lekerdezes elhasal, NEM
       * kuldunk metaadatot. Egy kimaradt frissites a kovetkezo futason
       * potolhato; egy felulirt idegen kulcs nem.
       */
      let existingMetadata: Record<string, unknown> | null = null;
      let metadataReadable = true;
      let metadataError: string | null = null;
      try {
        existingMetadata = await this.medusa.fetchMetadata(medusaProductId);
      } catch (error) {
        /**
         * A HIBA NEM VESZ EL, DE NEM IS ITT SZOL: az eredmeny `metadata`
         * mezoje viszi ki (`"unreadable"`), es a futtato irja ki. Ugyanaz a
         * szerkezet, mint a publikacios jelentesnel -- a szolgaltatas
         * MEGALLAPIT, a parancs BESZEL.
         */
        metadataReadable = false;
        metadataError = error instanceof Error ? error.message : String(error);
      }
      const merged = mergeProductMetadata(existingMetadata, {
        ...ourMetadata,
        ...imageTextsMetadataPatch(product.imageTexts, existingMetadata),
      });
      const metadataPatch =
        metadataReadable && merged.metadata
          ? { metadata: merged.metadata }
          : {};
      /**
       * A státusz és a csatorna EGY kérésben megy, és ez nem tömörítés.
       * Két kérésben lenne egy pillanat, amikor az egyik már átállt, a másik
       * még nem - és a storefront a KETTŐ metszetét nézi, tehát a félkész
       * állapot pont úgy néz ki, mint egy sikeres váltás.
       */
      try {
        await this.medusa.update(medusaProductId, {
          title: product.name,
          description: descriptions.description,
          external_id: product.id,
          ...handlePatch,
          ...metadataPatch,
          ...imagePatch,
          status: publication.status,
          sales_channels: salesChannels,
          ...categoryPatch,
          ...collectionPatch,
        });
      } catch (error) {
        /**
         * A 404 NEM ÍRÁSBUKÁS, HANEM VÁLASZ: a termék, amire a leképezésünk
         * mutat, nincs a boltban. Itt derül ki a legolcsóbban, mert ez az a
         * kérés, amit ÚGYIS elküldünk -- egy előzetes létezés-ellenőrzés
         * minden termékre, minden futásban egy plusz kört fizetne azért, amit
         * ez a válasz ingyen megmond.
         */
        if (error instanceof MedusaAdminHttpError && error.status === 404) {
          /**
           * A JEL ELMARADHAT, A DIAGNÓZIS NEM. Ha a megjelölés maga hasal el,
           * attól még ugyanaz a baj áll fenn, és a jelentésnek ki kell
           * mondania -- egy elnyelt árvaság rosszabb, mint egy jel nélküli.
           */
          let mark: MedusaOrphanMark | null = null;
          try {
            mark = await this.links.markOrphaned(
              product.id,
              medusaProductId,
              now,
            );
          } catch {
            mark = null;
          }
          return {
            action: "stopped",
            reason: "orphaned-link",
            details:
              `${product.id}: a leképezés ÁRVA -- a Medusa-termék ` +
              `(${medusaProductId}) a bolt szerint NEM LÉTEZIK ` +
              `(HTTP 404), tehát odaát biztosan nem változott semmi. ` +
              `A leképezést NEM töröltük és új terméket sem hoztunk létre: ` +
              `egy 404 mögött rendszerint SZÁNDÉKOS bolti törlés áll, amit az ` +
              `újra létrehozás csendben visszacsinálna. ` +
              (mark
                ? `Megjelöltük (először így láttuk: ${mark.firstObservedAt}). `
                : `A megjelölés nem sikerült, a leképezés érintetlen. `) +
              `Ha a törlés szándékos volt, a leképezést a --forget-link engedi ` +
              `el, és a következő vetítés tiszta lappal hoz létre újat.`,
          };
        }
        return {
          action: "stopped",
          reason: "medusa-write-failed",
          details:
            `${product.id}: a meglévő Medusa-termék ` +
            `(${medusaProductId}) módosítása elhasalt ` +
            `(${describeMedusaFailure(error)}). A cél oldali állapot ` +
            `BIZONYTALAN, ezért a leképezést sem frissítettük.`,
        };
      }
      await this.links.link(product.id, medusaProductId, now);
      return {
        action: "updated",
        cim,
        medusaProductId,
        publication: report,
        metadata: !metadataReadable
          ? "unreadable"
          : merged.metadata
            ? "merged"
            : "skipped",
        metadataRemovedKeys: metadataReadable ? merged.removedKeys : [],
        ...(metadataError ? { metadataError } : {}),
        ...(valtozatok.kind === "default"
          ? await this.syncDefaultVariantTitle(medusaProductId, product.name)
          : {}),
        ...(product.variantBarcodes.length
          ? {
              barcodes: await this.syncVariantBarcodes(
                medusaProductId,
                product.variantBarcodes,
              ),
            }
          : {}),
        // a frissítés MINDIG megnézi a változatok mértékét: egy tény nélküli
        // (árva) érték is a jelentésbe kerül, és a saját árvát üríti. A kimenet
        // csak akkor kap `measures`-t, ha van mit mondani vagy menteni.
        ...(await (async () => {
          const r = await this.syncVariantMeasures(
            medusaProductId,
            product.variantMeasures ?? [],
            product.writtenMeasures ?? {},
          );
          const vanMit =
            r.written.length ||
            r.missing.length ||
            r.failed.length ||
            r.cleared.length ||
            r.orphans.length ||
            r.unchanged ||
            Object.keys(product.writtenMeasures ?? {}).length;
          return vanMit ? { measures: r } : {};
        })()),
        ...(product.variantOmnibus
          ? await (async () => {
              const r = await this.syncVariantOmnibus(
                medusaProductId,
                product.variantOmnibus!,
              );
              return r.written.length ||
                r.cleared.length ||
                r.missing.length ||
                r.failed.length ||
                r.gaps.length
                ? { omnibus: r }
                : {};
            })()
          : {}),
      };
    };

    const existingLink = await this.links.findByProductId(product.id);
    if (existingLink) return updateLinked(existingLink.medusaProductId);

    /**
     * Nincs leképezés. Ez NEM hibaállapot: az első éles betöltés normál
     * állapota. Mielőtt bármit létrehoznánk, meg kell nézni, nem áll-e már
     * odaát a mi külső azonosítónk - különben egy elveszett leképezés minden
     * futásnál új terméket szülne.
     */
    let found: Awaited<ReturnType<MedusaAdminClient["findByExternalId"]>>;
    try {
      found = await this.medusa.findByExternalId(product.id);
    } catch (error) {
      return {
        action: "stopped",
        reason: "medusa-read-failed",
        details:
          `${product.id}: a külső azonosítós keresés elhasalt ` +
          `(${describeMedusaFailure(error)}). Nem írtunk semmit, és nem is ` +
          `hoztunk létre terméket: egy sikertelen keresésből NEM következik, ` +
          `hogy a termék nincs odaát.`,
      };
    }

    /**
     * Csonkolt válaszon NEM döntünk. A lista nem rendez, tehát egy kimerített
     * limit nem „az elsőket" adja vissza, hanem tetszőleges részhalmazt - és
     * abból az élők száma bármi lehet. Ez a megállás olcsóbb, mint egy
     * magabiztos rossz ág.
     */
    if (found.truncated)
      return {
        action: "stopped",
        reason: "lookup-truncated",
        details:
          `${product.id}: a keresés kimerítette a limitet (${found.rows.length} sor), ` +
          `tehát lehet több találat is. Csonkolt halmazon nem döntünk.`,
      };

    const live = found.rows.filter((row) => !row.deleted_at);
    const deleted = found.rows.filter((row) => row.deleted_at);

    /**
     * A SZÁMLÁLÁS AZ ÉLŐKRE MEGY, nem a nyers sorokra. Egy törölt és egy élő
     * termék ugyanazzal a külső azonosítóval hétköznapi állapot: pont az áll
     * elő, ha valamit törölnek és ugyanaz az azonosító újra bekerül. Ilyenkor
     * az élő számít, a törölt sor történelem.
     */
    if (live.length >= 2)
      return {
        action: "stopped",
        reason: "ambiguous",
        details: `${product.id}: több élő Medusa-termék viseli ugyanezt az azonosítót: ${live
          .map((row) => row.id)
          .join(", ")}`,
      };

    /**
     * THE SAME WRITE AS `updated`, and it writes the link after a successful
     * update, as there. A failed update leaves no link, so its report ("the
     * mapping was not refreshed") stays true and the next run searches again.
     */
    if (live.length === 1) {
      const written = await updateLinked(live[0]!.id);
      if (written.action !== "updated") return written;
      return { ...written, action: "relinked" };
    }

    /**
     * Csak törölt találat: MEGÁLLUNK, és jelentjük.
     *
     * Balázs döntése, 2026-08-24, szó szerint: „Törölt Medusa rekord plusz
     * nincs élő találat esetén a projection álljon meg ennél a terméknél és
     * jelentse az identity conflictot. Nem hozunk létre újat automatikusan.
     * Nem próbálunk restore-t. Nem skipeljük csendben. Az ok: ez nem ownership
     * konfliktus, hanem MEGSZAKADT AZONOSSÁGI LÁNC."
     *
     * A különbség nem szószépítés. Egy tulajdon-konfliktusnál KÉT JOGOS IGÉNY
     * áll szemben, és dönteni kell közöttük. Itt a láncnak az egyik VÉGE
     * hiányzik: tudjuk, melyik a mi termékünk, és tudjuk, hogy az azonosítója
     * egy eltemetett soron ül, de azt nem tudjuk, mi történt közben. Bármelyik
     * automatikus válasz találgatás lenne.
     *
     * A másik két út egyébként sem járható: létrehozni tilos, mert akkor két
     * termék viselné ugyanazt a külső azonosítót, és ezt a Medusa nem
     * akadályozza meg (nincs egyedi index a mezőn); visszaállítani pedig nem
     * lehet, mert az admin API-n NINCS ilyen művelet.
     */
    if (deleted.length > 0)
      return {
        action: "stopped",
        reason: "broken-identity-chain",
        details:
          `Megszakadt azonossági lánc. Acropora OS termék: ${product.id} ` +
          `(ez egyben a Medusának küldött külső azonosító is). ` +
          `Odaát csak TÖRÖLT termék viseli ezt az azonosítót: ` +
          `${deleted.map((row) => row.id).join(", ")}. ` +
          `Nem hoztunk létre újat és nem állítottunk vissza semmit: ` +
          `ember döntése, hogy a törölt sor sorsa mi legyen.`,
      };

    /*
      A PROFIL A LÉTREHOZÁS RÉSZE, nem utólagos javítás: profil nélkül a
      termék nem rendelhető meg. Ha a lekérdezés elhasal, a termék nem születik
      meg (a következő futás újra megpróbálja), mert egy profil nélküli
      termék csendes hiba lenne a pénztárban.
    */
    let shippingProfileId: string | null = null;
    if (this.shipping) {
      try {
        shippingProfileId = await this.shipping.defaultProfileId();
      } catch (error) {
        return {
          action: "stopped",
          reason: "medusa-write-failed",
          details:
            `${product.id}: a bolt szállítási profilja nem kérdezhető le ` +
            `(${describeMedusaFailure(error)}). A terméket NEM hoztuk létre: ` +
            `profil nélkül nem lenne megrendelhető.`,
        };
      }
    }

    let created: MedusaProductRow;
    try {
      created = await this.medusa.create({
        ...(shippingProfileId
          ? { shipping_profile_id: shippingProfileId }
          : {}),
        title: product.name,
        description: descriptions.description,
        external_id: product.id,
        ...handlePatch,
        ...createMetadataPatch,
        ...imagePatch,
        status: publication.status,
        sales_channels: salesChannels,
        ...categoryPatch,
        ...collectionPatch,
        options:
          valtozatok.kind === "default"
            ? [{ title: DEFAULT_OPTION_TITLE, values: [DEFAULT_OPTION_VALUE] }]
            : valtozatok.axes,
        variants:
          valtozatok.kind === "default"
            ? [
                {
                  title: product.name,
                  sku: product.primarySku,
                  options: { [DEFAULT_OPTION_TITLE]: DEFAULT_OPTION_VALUE },
                  /**
                   * A VONALKOD KULCSA CSAK AKKOR KERUL BE, HA VAN ERTEK. Egy
                   * ures `ean` kikuldese nem semleges: felulirna azt, amit a
                   * bolt oldalan barki mas oda tett -- ugyanaz a szabaly, mint
                   * a metaadatnal.
                   */
                  ...(product.barcode
                    ? { [product.barcode.field]: product.barcode.value }
                    : {}),
                  /**
                   * ÜRESEN, és ez állítás, nem mulasztás: nem viszünk át árat.
                   * A mező azért van itt, mert a Medusa megköveteli; a
                   * tartalma azért üres, mert az árazás nem ennek a körnek a
                   * dolga.
                   */
                  prices: [],
                },
              ]
            : valtozatok.rows.map((row) => ({
                title: row.title,
                sku: row.sku,
                options: row.options,
                /*
                  SEO P0 PR 4: a `ProductBarcode` VÁLTOZATONKÉNT külön sor, tehát
                  itt nincs ütközés; a lenti tiltás a gyártói cikkszámra szólt
                  (termék-szintű érték). Kód nélkül a kulcs nem kerül be.
                */
                ...(() => {
                  const b = product.variantBarcodes.find(
                    (v) => v.sku === row.sku,
                  );
                  return b ? { [b.field]: b.value } : {};
                })(),
                /**
                 * A GYARTOI CIKKSZAMBOL TOBB VALTOZATNAL A VONALKOD NEM MENT KI
                 * (a kapcsolo kikapcsolt allasa, SEO P0 PR 4 elott minden),
                 * ES EZ MERT DONTES VOLT. A `ProductBarcode` forrasnal a kod
                 * valtozatonkent kulon sor, ezert fent mar kimegy.
                 *
                 * A Medusa mind a harom vonalkod-mezore EGYEDI indexet tart
                 * (`IDX_product_variant_ean_unique`, `..._upc_unique`,
                 * `..._barcode_unique`, merve a telepitett 2.19.0-s
                 * `@medusajs/product` modell-fajljaban). A mi oldalunkon
                 * viszont egy termek MINDEN valtozat-sora UGYANAZT a
                 * `manufacturerPartNumber` erteket kapja a szinkrontol, tehat
                 * ugyanaz a vonalkod kerulne mindegyikre -- es a letrehozas
                 * elhasalna.
                 *
                 * AMIT HELYETTE NEM TESZUNK: nem tesszuk ra az ELSO
                 * valtozatra sem. Az azt allitana, hogy epp ANNAK a
                 * valtozatnak ez az EAN kodja, holott a forrasban a kod a
                 * TERMEKHEZ tartozik. A hianyzo mezo lathato; egy rossz
                 * valtozathoz rendelt vonalkod nem az.
                 */
                prices: [],
              })),
      });
    } catch (error) {
      return {
        action: "stopped",
        reason: "medusa-write-failed",
        details:
          `${product.id}: a termék létrehozása elhasalt ` +
          `(${describeMedusaFailure(error)}). A cél oldali állapot ` +
          `BIZONYTALAN: a létrehozás elindult, tehát lehet, hogy a ` +
          `termék megszületett. Leképezést NEM írtunk, így a ` +
          `következő futás újra megkeresi a külső azonosítót.`,
      };
    }
    await this.links.link(product.id, created.id, now);
    return {
      action: "created",
      cim,
      medusaProductId: created.id,
      publication: report,
      // a létrehozás után is: különben egy új termék a következő forrás-változásig
      // mérték nélkül maradna (a tény nem tesz esedékessé, SEO P0 PR 8)
      ...(product.variantMeasures?.length
        ? {
            measures: await this.syncVariantMeasures(
              created.id,
              product.variantMeasures,
              {},
            ),
          }
        : {}),
      ...(this.shipping
        ? {
            shipping: await this.shippingAfterCreate(
              product.id,
              shippingProfileId,
            ),
          }
        : {}),
    };
  }

  /**
   * AZ OSZTÁLY A KÖTÉS UTÁN, és a hibája NEM vonja vissza a terméket: az már
   * kint van, kötéssel. A mondat kimondja, mi történt, és a
   * `medusa:shipping-attributes` parancs újrafuttatása pótolja.
   */
  /**
   * A VÁLTOZATOK VONALKÓDJA A FRISSÍTÉS-ÁGON (SEO P0 PR 4, C3 „Vetítés” 2.).
   *
   * Eddig a vonalkód csak a létrehozáskor ment ki: egy egyszer létrehozott termék
   * sosem kapott kódot. Itt a bolt mai értékét olvassuk, és csak az eltérő mezőt
   * írjuk; üres kódot nem küldünk (a mai szabály: egy üres `ean` felülírná, amit
   * más tett oda).
   *
   * Egy változat írásának bukása (például a bolt egyedi indexe: a kód egy másik
   * változaton áll) nem állítja meg a terméket: a jelentésbe kerül, név szerint.
   */
  /**
   * A TÖMEG ÉS A MÉRETEK (SEO P0 PR 8), a vonalkód-írás mintájára: egy lekérés a
   * termék változataira, összevetés cikkszám szerint, és csak az eltérő mezők
   * mennek ki. Ürítés nincs. Egy változat hibája nem állítja meg a többit.
   */
  private async syncVariantMeasures(
    medusaProductId: string,
    wanted: VariantMeasureInput[],
    written: WrittenMeasures,
  ): Promise<VariantMeasureSyncReport> {
    const report: VariantMeasureSyncReport = {
      written: [],
      unchanged: 0,
      missing: [],
      failed: [],
      cleared: [],
      orphans: [],
      ledger: { ...written },
    };
    let rows: Awaited<ReturnType<MedusaAdminClient["listVariantMeasures"]>>;
    try {
      rows = await this.medusa.listVariantMeasures(medusaProductId);
    } catch (error) {
      report.failed.push({ sku: "*", error: describeMedusaFailure(error) });
      return report;
    }
    for (const w of wanted)
      if (!rows.some((r) => r.sku === w.sku)) report.missing.push(w.sku);
    const ledger: WrittenMeasures = {};
    for (const row of rows) {
      if (!row.sku) continue;
      const terv = planVariantMeasureWrite(
        wanted.find((w) => w.sku === row.sku)?.patch,
        row,
        written[row.sku],
      );
      report.orphans.push(...terv.orphans.map((m) => `${row.sku}.${m}`));
      if (!Object.keys(terv.patch).length) {
        if (Object.keys(terv.record).length) {
          report.unchanged += 1;
          ledger[row.sku] = terv.record;
        }
        continue;
      }
      try {
        await this.medusa.updateVariantMeasures(
          medusaProductId,
          row.id,
          terv.patch,
        );
        if (Object.values(terv.patch).some((v) => v !== null))
          report.written.push(row.sku);
        report.cleared.push(...terv.cleared.map((m) => `${row.sku}.${m}`));
        if (Object.keys(terv.record).length) ledger[row.sku] = terv.record;
      } catch (error) {
        report.failed.push({
          sku: row.sku,
          error: describeMedusaFailure(error),
        });
        // a hiba után a régi nyilvántartás marad: a következő kör újra eldönti
        if (written[row.sku]) ledger[row.sku] = written[row.sku]!;
      }
    }
    report.ledger = ledger;
    return report;
  }

  /**
   * AZ OMNIBUS HIVATKOZÁSI ÁR (V0.2, 2. szelet): egy lekérés a termék változatainak
   * metaadatára, összevetés cikkszám szerint, és CSAK a saját kulcs megy ki vagy
   * ürül. A Medusa a metaadatot kulcsonként egyesíti, az üres szöveg törli a
   * kulcsot, tehát a kulcs teljesen a miénk: nyilvántartás nem kell. Egy változat
   * hibája nem állítja meg a többit.
   */
  private async syncVariantOmnibus(
    medusaProductId: string,
    wanted: VariantOmnibusInput[],
  ): Promise<VariantOmnibusSyncReport> {
    const report: VariantOmnibusSyncReport = {
      written: [],
      cleared: [],
      unchanged: 0,
      missing: [],
      failed: [],
      gaps: wanted.filter((w) => w.gap).map((w) => w.sku),
    };
    let rows: Awaited<ReturnType<MedusaAdminClient["listVariantMetadata"]>>;
    try {
      rows = await this.medusa.listVariantMetadata(medusaProductId);
    } catch (error) {
      report.failed.push({ sku: "*", error: describeMedusaFailure(error) });
      return report;
    }
    for (const w of wanted) {
      const row = rows.find((r) => r.sku === w.sku);
      if (!row) {
        report.missing.push(w.sku);
        continue;
      }
      if (planOmnibusWrite(row.metadata, w.value) === "unchanged") {
        report.unchanged += 1;
        continue;
      }
      try {
        await this.medusa.updateVariantMetadata(medusaProductId, row.id, {
          [OMNIBUS_METADATA_KEY]: w.value,
        });
        (w.value === "" ? report.cleared : report.written).push(w.sku);
      } catch (error) {
        report.failed.push({ sku: w.sku, error: describeMedusaFailure(error) });
      }
    }
    return report;
  }

  /**
   * THE DEFAULT VARIANT'S NAME FOLLOWS THE PRODUCT'S. It is set from the product's name when the product is created,
   * and a later rename changed only the product: the shop, its mails and our invoice line kept printing the old one
   * under the new title (measured on the test shop 2026-12-29: 140 of 1497, two of them naming another article).
   * Writes only when the name differs, and only when the product has exactly one variant.
   */
  private async syncDefaultVariantTitle(
    medusaProductId: string,
    name: string,
  ): Promise<{ variantTitle?: DefaultVariantTitleReport }> {
    try {
      const rows = await this.medusa.listVariantTitles(medusaProductId);
      const [row, ...more] = rows;
      if (!row || more.length || row.title === name) return {};
      await this.medusa.updateVariantTitle(medusaProductId, row.id, name);
      return { variantTitle: { written: true } };
    } catch (error) {
      return {
        variantTitle: {
          written: false,
          error: describeMedusaFailure(error),
        },
      };
    }
  }

  private async syncVariantBarcodes(
    medusaProductId: string,
    wanted: ProjectableProduct["variantBarcodes"],
  ): Promise<VariantBarcodeSyncReport> {
    const report: VariantBarcodeSyncReport = {
      written: [],
      unchanged: 0,
      missing: [],
      failed: [],
    };
    let rows: Awaited<ReturnType<MedusaAdminClient["listVariantBarcodes"]>>;
    try {
      rows = await this.medusa.listVariantBarcodes(medusaProductId);
    } catch (error) {
      report.failed.push({ sku: "*", error: describeMedusaFailure(error) });
      return report;
    }
    for (const w of wanted) {
      const row = rows.find((r) => r.sku === w.sku);
      if (!row) {
        report.missing.push(w.sku);
        continue;
      }
      /*
        A MÁSIK MEZŐ ELTÉRŐ KÓDJA ÜRÜL (barracuda, #1591 átvétel). Mezőváltásnál
        (a boltban régi `upc`, az új kód 13 jegyű `ean`) a régi különben ott
        maradna, és a változatnak két különböző kódja lenne a boltban. Az üres
        mezőhöz nem nyúlunk.
      */
      /*
        UGYANAZ A GTIN MÁS ALAKBAN NEM ELTÉRŐ KÓD (barracuda, 27732): a
        `036000291452` (12 jegy, `upc`) és a `0036000291452` (13 jegy, `ean`) egy
        nyomtatott kód. Az összevetés ezért a `vonalkodAlakjai`-val megy, ugyanaz a
        szabály, mint az ismétlődés-szűrésnél: a másik mező csak akkor ürül, ha a
        kódja NEM a kívánt kód egyik alakja; és ha a bolt a kívánt GTIN-t a másik
        mezőben már viseli (a saját mező üres), nincs mit írni.
      */
      const masik = w.field === "ean" ? "upc" : "ean";
      const alakok = vonalkodAlakjai(w.value);
      const masikKod = row[masik] ?? null;
      const urit = masikKod !== null && !alakok.includes(masikKod);
      const marOtt =
        row[w.field] === w.value ||
        ((row[w.field] ?? null) === null &&
          masikKod !== null &&
          alakok.includes(masikKod));
      if (marOtt && !urit) {
        report.unchanged += 1;
        continue;
      }
      try {
        await this.medusa.updateVariantBarcode(medusaProductId, row.id, {
          [w.field]: w.value,
          ...(urit ? { [masik]: null } : {}),
        });
        report.written.push(w.sku);
      } catch (error) {
        report.failed.push({ sku: w.sku, error: describeMedusaFailure(error) });
      }
    }
    return report;
  }

  private async shippingAfterCreate(
    osProductId: string,
    profileId: string | null,
  ): Promise<string> {
    const profile = profileId
      ? "profil: az alapértelmezett"
      : "profil: NINCS (a boltban nem pontosan egy alapértelmezett profil áll; a medusa:shipping-profile-link pótolja)";
    try {
      const outcome = await this.shipping!.afterCreate(osProductId);
      const osztaly =
        outcome.action === "skipped"
          ? "osztály: nincs korlátozás (nincs kézi sor, UNAS-felülírás vagy élő állat besorolás)"
          : `osztály: ${outcome.flags}`;
      return `${profile}; ${osztaly}`;
    } catch (error) {
      return `${profile}; osztály: NEM íródott ki (${describeMedusaFailure(error)}); a medusa:shipping-attributes --apply pótolja`;
    }
  }
}

/** Csak a teszteknek, hogy a sor alakja egy helyen legyen leírva. */
export type { MedusaProductRow };

/**
 * A tömeg- és méret-írás jelentése (SEO P0 PR 8): a vonalkódéval azonos mezők,
 * plusz az árva-kezelés. A `ledger` az új nyilvántartás, amit a futtató ment.
 */
export interface VariantMeasureSyncReport extends VariantBarcodeSyncReport {
  /** `cikkszám.mező`: a saját, tény nélkül maradt értékek, amiket ürített. */
  cleared: string[];
  /** `cikkszám.mező`: tény nélküli értékek, amiket NEM mi írtunk: érintetlenek. */
  orphans: string[];
  ledger: WrittenMeasures;
}

/** Az Omnibus hivatkozási ár írásának jelentése (V0.2, 2. szelet). */
export interface VariantOmnibusSyncReport {
  /** A cikkszámok, amiknek a kulcsát ez a futás írta. */
  written: string[];
  /** A cikkszámok, amiknek a kulcsát ez a futás ürítette (a csökkentés véget ért). */
  cleared: string[];
  unchanged: number;
  missing: string[];
  failed: { sku: string; error: string }[];
  /** A cikkszámok, amiknek az ablakában ismeretlen árú rés van: értéket nem kaptak (a kulcsuk üres). */
  gaps: string[];
}

/** A frissítés-ág vonalkód-írásának jelentése (SEO P0 PR 4). */
/** What happened to a default variant's name; absent when it already matched. */
export type DefaultVariantTitleReport =
  { written: true } | { written: false; error: string };

export interface VariantBarcodeSyncReport {
  /** A cikkszámok, amiknek a kódját ez a futás írta. */
  written: string[];
  /** Ennyi változaton már a kívánt kód állt. */
  unchanged: number;
  /** A cikkszámok, amiket a bolt termékén nem találtunk. */
  missing: string[];
  failed: { sku: string; error: string }[];
}
