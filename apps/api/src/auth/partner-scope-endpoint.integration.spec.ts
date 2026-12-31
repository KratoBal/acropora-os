import assert from "node:assert/strict";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import { after, before, describe, it } from "node:test";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  AssetListQueryDto,
  AssetOwnersQueryDto,
  UpdateAssetDocumentCaptionDto,
  UploadAssetDocumentDto,
} from "../service-assets/dto/asset.dto.js";
import { ServiceAssetsController } from "../service-assets/service-assets.controller.js";
import { ServiceAssetsRepository } from "../service-assets/service-assets.repository.js";
import { ServiceAssetsService } from "../service-assets/service-assets.service.js";
import { SupplierListQueryDto } from "../suppliers/dto/supplier.dto.js";
import { SuppliersController } from "../suppliers/suppliers.controller.js";
import { SuppliersRepository } from "../suppliers/suppliers.repository.js";
import { SuppliersService } from "../suppliers/suppliers.service.js";
import { WorksheetListQueryDto } from "../worksheets/dto/worksheet.dto.js";
import { WorksheetsController } from "../worksheets/worksheets.controller.js";
import { WorksheetsRepository } from "../worksheets/worksheets.repository.js";
import { WorksheetsService } from "../worksheets/worksheets.service.js";
import { AuthUserResolver } from "./auth-user-resolver.js";
import { DeleteDocumentDto } from "../documents/delete-document.dto.js";

// the delete body: none for the usual case; an INVOICE has the PERMANENT class (retention step), so its row goes only with an administrator's reason
const NO_REASON = new DeleteDocumentDto();
const WITH_REASON = Object.assign(new DeleteDocumentDto(), {
  reason: "hibas feltoltes (teszt)",
});

/**
 * AZ OSSZESZERELES MERESE, ES CSAK AZ.
 *
 * A hatokor-szabaly DARABJAIT egysegtesztek bizonyitjak
 * (`partner-scope.util.spec.ts`: mit ad a helper; `partner-scope-and-branch.spec.ts`:
 * hogy a hivas `AND` agban all). Egyik sem hiv vegpontot, es egyik sem lat
 * adatbazist -- ket zold oldal kozott a VARRAT maradt probalatlan, pedig a
 * munka egesze pont arrol szol, hogy egy partner ne lasson idegen sort.
 *
 * EZ A SUITE AZT MERI, AMIT A JELENTES ALLIT: ket sor ket kulonbozo partnerhez,
 * a lekeres MINDKETTOVEL lefut, es mindegyik CSAK a sajatjat kapja. A kero
 * `AuthenticatedUser`-t nem kezzel epitjuk, hanem az `AuthUserResolver` allitja
 * elo a VALODI `User` sorbol -- igy a lanc a partner-kotest tarolo oszloptol a
 * valaszig egyben all, es nem csak a kozepetol.
 *
 * A MERCE, AMIRE MEGIRTUK: a suite akkor er valamit, ha ELBUKIK attol, hogy a
 * hatokor-szuro kikerul a tarolo retegbol. Kalibralva 2026-08-31; a SZAMOK a
 * commit uzenetekben allnak, nem itt, mert egy szam a suite meretehez kotott es
 * a kovetkezo teszttel elavul. Ami ide valo, az a szabaly, ami nem avul el:
 *
 * EGY NULLA EREDMENYU KALIBRACIO MELLE ODA KELL IRNI, MELYIK OLVASAT.
 * Jeloletlenul ugyanugy nez ki egy vak orzo es egy helyes nulla, es a kovetkezo
 * olvaso vagy folosleges munkat vegez, vagy elmegy mellette. Negy olvasat van,
 * es mas a teendo:
 *
 *   1. A PROBA nem erte el azt, amit a teszt figyel -> a probat kell atirni.
 *   2. A TESZT vak arra, amit elrontottunk        -> a tesztet kell atirni.
 *   3. A rontas olyat vett el, amit SZANDEKOSAN nem allitunk (peldaul a `scan`
 *      tulajdonos-ellenorzese, amit a spec 4.1 kifejezetten elvet)
 *                                                 -> a kodon nincs teendo, de
 *      a nullat VARTKENT kell jelolni.
 *   4. A rontas NEM VALTOZTATOTT SEMMIT: a ket alak szemantikailag azonos.
 *      Ilyen az a kalibracio, amelyik az alegyseg-szurot a felhasznaloi
 *      objektumbol a jogosultsagi `AND` tomb melle teszi -- a Prisma a tomb
 *      elemeit osszeANDeli, tehat a lekerdezes beture ugyanaz. A sor ott
 *      FELREVEZETO, nem hibas. -> nincs teendo, es NEM SZABAD tesztet irni ra:
 *      az stilust merne, nem viselkedest.
 *
 * A 3. es a 4. kulon all, mert konnyu osszemosni oket: a harmadiknal a
 * VISELKEDES megvaltozik, csak nem allitunk rola semmit; a negyediknel a
 * viselkedes VALTOZATLAN.
 *
 * MELYIK ELLENORZES MIT LAT -- ez a bekezdes azert all itt, hogy a kovetkezo
 * olvaso NE nezze duplikacionak a kettot, es ne vegye ki az egyiket. Merve,
 * ugyanazon a napon, ugyanazzal a kalibracioval:
 *
 *   - EZ A SUITE a VISELKEDEST latja: a hatokor teljes hianyat (a szuro
 *     kivetele piros lesz) es a kulcs-felulirast IS -- de a masodikat CSAK
 *     azokon a hivasokon, amik felhasznaloi szurot is visznek (`ownerId`,
 *     `customerId`). Merve: a szuro `AND` ag helyett spreadkent PONTOSAN ket
 *     allitast dont meg, mindketto ilyen hivas. A tobbi zold marad.
 *   - A `partner-scope-and-branch.spec.ts` a FORRAST latja: minden hivasi
 *     helyen, fuggetlenul attol, hogy van-e ra olyan hivas, ami a hibat
 *     eloidezne.
 *
 * Vagyis a ketto MAS hatokoru, nem ugyanaz ketszer. Egy uj `where`-epito hely,
 * amire ma nincs felhasznaloi szurot vivo teszteset, itt NEM bukna el, ott
 * igen.
 *
 * A KERESES ES A FELHASZNALOI SZURO SZANDEKOSAN SZEREPEL a hivasokban. Ez a
 * ket alak az, amitol a hatokor csendben hatastalanna valhat: a felso szintu
 * `OR` (kereses) egy ag melle sorolna a jogosultsagot, az azonos kulcsu
 * felhasznaloi szuro (`ownerId`, `customerId`) pedig FELULIRNA. Egy szures
 * nelkuli, sima lista mind a kettot atengedne.
 *
 * A suite sorokat hoz letre es torol, ezert csak tesztelesre megnevezett
 * adatbazison fut; lasd integrationDatabaseGate.
 */
const gate = integrationDatabaseGate(process.env);

const TEST_EMAIL_DOMAIN = "partner-scope-integration.invalid";
const TEST_CUSTOMER_PREFIX = "PS-INT-";
const TEST_SUPPLIER_PREFIX = "PS-INT-SUP-";
const TEST_ASSET_PREFIX = "PS-INT-ASSET-";

/** A feltoltes valodi PDF-et var: a szolgaltatas a `%PDF-` fejlecet ellenorzi. */
function pdf(fileName: string): Express.Multer.File {
  const buffer = Buffer.from("%PDF-1.4 teszt");
  return {
    fieldname: "file",
    originalname: fileName,
    encoding: "7bit",
    mimetype: "application/pdf",
    size: buffer.length,
    buffer,
  } as Express.Multer.File;
}

describe(
  "Partner-hatokoru vegpontok integracio",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`.padStart(6, "0");
    /** Minden fixture-sor nevében benne áll, hogy a keresés MINDKETTŐT elérje. */
    const shared = `PSINT${suffix}`;

    const resolver = new AuthUserResolver();
    const worksheets = new WorksheetsController(
      new WorksheetsService(new WorksheetsRepository()),
    );
    const assets = new ServiceAssetsController(
      new ServiceAssetsService(
        new ServiceAssetsRepository(),
        new InMemoryDocumentStore(),
      ),
    );
    const suppliers = new SuppliersController(
      new SuppliersService(new SuppliersRepository()),
    );

    let customerA: string;
    let customerB: string;
    let supplierA: string;
    let supplierB: string;
    let worksheetA: string;
    let worksheetB: string;
    let assetA: string;
    let assetB: string;
    let assetSupplierA: string;
    let qrTokenA: string;
    let qrTokenB: string;
    let unitOfSupplierA: string;
    let unitOfSupplierB: string;
    /**
     * HARMADIK EGYSEG, UGYANAHHOZ A PARTNERHEZ (mirrorA), MERT A SEMA
     * SZIGORITASA OTA (20260924180000_department_required) EGY ESZKOZNEK
     * MINDIG VAN HELYSZINE -- lasd az `-SO` eszkoz jegyzetet lejjebb.
     */
    let unitOfSupplierAOther: string;
    let assetSupplierAOther: string;
    let assetSupplierB: string;
    /**
     * TOROLT PARTNER, KIZAROLAG A `keep` AG KONTROLLJAHOZ. A valaszto-listaba
     * nem fer bele (torolt es inaktiv), tehat ha megis megjelenik, az CSAK a
     * `keep` agon at tortenhetett -- enelkul a "nem latja" allitas ugy is igaz
     * lenne, hogy a `keep` ag egyaltalan nem mukodik.
     */
    let retiredSupplier: string;
    /** Csak a masodik partner-A eszkoz nevere illeszkedik. */
    const otherOnly = `MASODIK${Date.now() % 1_000_000}`;
    let invoiceOfA: string;
    let warrantyOfA: string;
    let invoiceFileNameOfA: string;
    /** Kulon eszkoz a torles-esemenyekhez, hogy a tobbi allitas ne mozduljon. */
    let assetForDeletes: string;
    /**
     * KULON ESZKOZ AZ IRO UTAKHOZ, ugyanabbol az okbol, mint a torleses: a
     * pozitiv kontroll FELTOLT es TOROL rajta, tehat a dokumentum-listaja es az
     * esemenynaploja a teszt kozben mozog. Egy megosztott eszkozon ez a mozgas
     * MAS allitasok alol huzna ki a talajt, es a hiba a futasi sorrendtol
     * fuggene -- vagyis billegne.
     */
    let assetForWrites: string;
    let deletedInvoiceFileName: string;
    let deletedWarrantyFileName: string;
    /** A MASIK partner eszkozen, a letoltes tulajdonos-agahoz. */
    let warrantyOfB: string;
    let departmentOfA: string;
    let departmentOfB: string;

    /** A kérő ugyanúgy áll elő, ahogy egy valódi munkamenetben: a User sorból. */
    let asCustomerA: AuthenticatedUser;
    let asCustomerB: AuthenticatedUser;
    let asSupplierA: AuthenticatedUser;
    let asInternal: AuthenticatedUser;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();

      const [rowA, rowB] = await Promise.all([
        prisma.customer.create({
          data: {
            customerNumber: `${TEST_CUSTOMER_PREFIX}${suffix}-A`,
            type: "COMPANY",
            displayName: `${shared} Vevo A`,
          },
        }),
        prisma.customer.create({
          data: {
            customerNumber: `${TEST_CUSTOMER_PREFIX}${suffix}-B`,
            type: "COMPANY",
            displayName: `${shared} Vevo B`,
          },
        }),
      ]);
      customerA = rowA.id;
      customerB = rowB.id;

      const [supA, supB] = await Promise.all([
        prisma.supplier.create({
          data: {
            code: `${TEST_SUPPLIER_PREFIX}${suffix}-A`,
            name: `${shared} Partner A`,
            isService: true,
            // A valaszto-lista megkoveteli, kulonben mindenkinek ures, es a
            // teszt nem tudna elbukni.
            worksheetPartnerCode: `A${suffix.slice(-3)}`,
          },
        }),
        prisma.supplier.create({
          data: {
            code: `${TEST_SUPPLIER_PREFIX}${suffix}-B`,
            name: `${shared} Partner B`,
            isService: true,
            worksheetPartnerCode: `B${suffix.slice(-3)}`,
          },
        }),
      ]);
      supplierA = supA.id;
      supplierB = supB.id;

      const retired = await prisma.supplier.create({
        data: {
          code: `${TEST_SUPPLIER_PREFIX}${suffix}-R`,
          name: `PS-INT-torolt-${suffix}`,
          isService: false,
          isActive: false,
          deletedAt: new Date(),
        },
      });
      retiredSupplier = retired.id;

      /**
       * A PARTNER ALEGYSEGEI A TUKOR-VEVON keresztul erhetok el
       * (`Supplier.customerId`). Tukor nelkul a `units` vegpont MINDIG ures
       * listat ad -- vagyis a hatokor-ellenorzes kivetele sem valtoztatna a
       * valaszon, es a rola szolo teszt nem tudna elbukni. Ezert kap MINDKET
       * partner tukrot es alegyseget: az egyik a kontroll (a sajat alegyseg
       * latszik), a masik a merce (az idegene nem).
       */
      const [mirrorA, mirrorB] = await Promise.all([
        prisma.customer.create({
          data: {
            customerNumber: `${TEST_CUSTOMER_PREFIX}${suffix}-MA`,
            type: "COMPANY",
            displayName: `${shared} Tükör A`,
            partner: { connect: { id: supplierA } },
          },
        }),
        prisma.customer.create({
          data: {
            customerNumber: `${TEST_CUSTOMER_PREFIX}${suffix}-MB`,
            type: "COMPANY",
            displayName: `${shared} Tükör B`,
            partner: { connect: { id: supplierB } },
          },
        }),
      ]);
      /*
        HARMADIK SZALLITO, AKIT EGYIK FIXTURA-FELHASZNALO SEM KEPVISEL.

        A vevo-oldali eszkozok 2026-09-22 ota szallitoi tulajdonuak (a valos
        alak: vevo-tulajdonu sornak nem lehet helyszine). Ha ezek a `supplierA`
        nevehez kerulnenek, a SZALLITOI hatokoru allitas ("a sajat eszkozet
        kapja, a vevoket nem") beleutkozne: az a kero a sajat sorait a vevo
        helyszinen is latna.

        EZ A SZALLITO TEHAT CSAK TULAJDONOS, NEM HIVO -- igy a ket tengely (ki a
        tulajdonos, ki a kero) fuggetlenul merheto.
      */
      const szallitoC = await prisma.supplier.create({
        data: {
          // A KOD A KOZOS ELOTAGGAL MEGY: a takaritas arra szur, es egy
          // sajat nevkonvencio itt azt jelentene, hogy ez az egy sor
          // BENNMARAD -- a kovetkezo futast pedig az egyedi kodon buktatna el,
          // olyan hibaval, aminek semmi koze a mert viselkedeshez.
          code: `${TEST_SUPPLIER_PREFIX}${suffix}-C`,
          /*
            A NEVE SZANDEKOSAN NEM TARTALMAZZA A KOZOS KERESOSZOT.

            A partner-lista allitasa `search: shared` alakkal kerdez, es a
            kereses a NEVRE is illeszkedik. Ha ez a szallito is viselne a
            kozos szot, harmadikkent feljonne egy olyan allitasban, aminek a
            targya a KET partner -- es a vart lista bovitese elfedne, hogy itt
            csak egy TULAJDONOS all, nem egy harmadik szereplo.

            A takaritast ez nem erinti: az a KODRA szur, nem a nevre.
          */
          name: `Tulajdonos ${suffix}`,
        },
        select: { id: true },
      });

      const [unitA, unitB, unitAOther] = await Promise.all([
        prisma.worksheetDepartment.create({
          data: {
            customerId: mirrorA.id,
            code: "UNA",
            name: `${shared} egység A`,
          },
        }),
        prisma.worksheetDepartment.create({
          data: {
            customerId: mirrorB.id,
            code: "UNB",
            name: `${shared} egység B`,
          },
        }),
        prisma.worksheetDepartment.create({
          data: {
            customerId: mirrorA.id,
            code: "UNC",
            name: `${shared} egység A második`,
          },
        }),
      ]);
      unitOfSupplierA = unitA.id;
      unitOfSupplierB = unitB.id;
      unitOfSupplierAOther = unitAOther.id;

      const [userA, userB, userSup, userInternal] = await Promise.all([
        prisma.user.create({
          data: {
            email: `customer-a-${suffix}@${TEST_EMAIL_DOMAIN}`,
            displayName: "Vevő A kapcsolattartó",
            role: "VIEWER",
            isActive: true,
            customerId: customerA,
          },
        }),
        prisma.user.create({
          data: {
            email: `customer-b-${suffix}@${TEST_EMAIL_DOMAIN}`,
            displayName: "Vevő B kapcsolattartó",
            role: "VIEWER",
            isActive: true,
            customerId: customerB,
          },
        }),
        prisma.user.create({
          data: {
            email: `supplier-a-${suffix}@${TEST_EMAIL_DOMAIN}`,
            displayName: "Partner A kapcsolattartó",
            role: "VIEWER",
            isActive: true,
            supplierId: supplierA,
          },
        }),
        prisma.user.create({
          data: {
            email: `internal-${suffix}@${TEST_EMAIL_DOMAIN}`,
            displayName: "Belsős kolléga",
            role: "OWNER",
            isActive: true,
          },
        }),
      ]);

      [asCustomerA, asCustomerB, asSupplierA, asInternal] = await Promise.all([
        resolver.resolveById(userA.id),
        resolver.resolveById(userB.id),
        resolver.resolveById(userSup.id),
        resolver.resolveById(userInternal.id),
      ]);

      const [departmentA, departmentB] = await Promise.all([
        prisma.worksheetDepartment.create({
          data: { customerId: customerA, code: "BIO", name: `${shared} A` },
        }),
        prisma.worksheetDepartment.create({
          data: { customerId: customerB, code: "BIO", name: `${shared} B` },
        }),
      ]);

      departmentOfA = departmentA.id;
      departmentOfB = departmentB.id;

      /*
        A HOZZARENDELES A FIXTURA RESZE, NEM DISZ.

        2026-09-22 ota a vevo-hatokoru olvasas a HOZZARENDELT helyszinekre szur.
        Egy hozzarendeles nelkuli felhasznalo SEMMIT nem lat -- es akkor minden
        "csak a sajatjat latja" allitas egy ures listan lenne zold, vagyis a
        tulajdon hatarat nem merne semmi.

        MINDEGYIK PONTOSAN EGY helyszint kap, es a ketto KULONBOZIK: e nelkul
        egy "mindent atengedo" es egy "helyesen szukito" szuro ugyanazt adna.
      */
      await Promise.all([
        prisma.userWorksheetDepartment.create({
          data: { userId: userA.id, departmentId: departmentA.id },
        }),
        prisma.userWorksheetDepartment.create({
          data: { userId: userB.id, departmentId: departmentB.id },
        }),
      ]);

      const [sheetA, sheetB] = await Promise.all([
        prisma.worksheet.create({
          data: {
            customerId: customerA,
            departmentId: departmentA.id,
            versions: {
              create: { version: 1, subject: `${shared} munka A` },
            },
          },
        }),
        prisma.worksheet.create({
          data: {
            customerId: customerB,
            departmentId: departmentB.id,
            versions: {
              create: { version: 1, subject: `${shared} munka B` },
            },
          },
        }),
      ]);
      worksheetA = sheetA.id;
      worksheetB = sheetB.id;

      const [aA, aB, aSup] = await Promise.all([
        prisma.asset.create({
          data: {
            assetNumber: `${TEST_ASSET_PREFIX}${suffix}-A`,
            name: `${shared} eszköz A`,
            /*
              SZALLITOI TULAJDON A VEVO HELYSZINEN -- ES EZ A VALOS ALAK.

              Merve 2026-09-22, a kodbol: a `create` ES az `update` is NULLARA
              kenyszeriti a `departmentId` mezot, ha a tulajdonos VEVO
              (`ownerType === "SUPPLIER" ? input.departmentId : null`). Vagyis
              egy vevo-tulajdonu eszkoznek SOHA nincs helyszine -- a sajat
              jegyzete szerint ott `customerAddressId` es `aquariumId` all.

              A partner tehat a sajat helyszinen allo, SZALLITOI tulajdonu
              eszkozt latja (a lathatosag masodik aga). Ugyanezt mutatja acrobot
              2026-09-21-i eles merese is: 79 eszkozbol 79 szallitoi tulajdonu.

              A KORABBI FIXTURA VEVO-TULAJDONT ADOTT HELYSZIN NELKUL, es 2026-09-22
              elott az is lathato volt. A mai szabaly alatt az a sor nem letezhet
              ugy, hogy latszik -- egy fixtura, ami lehetetlen allapotot mer,
              semmit nem bizonyit.
            */
            supplierId: szallitoC.id,
            departmentId: departmentA.id,
          },
        }),
        prisma.asset.create({
          data: {
            assetNumber: `${TEST_ASSET_PREFIX}${suffix}-B`,
            name: `${shared} eszköz B`,
            // Ugyanaz az alak, mint az A eszkoznel: szallitoi tulajdon a MASIK
            // vevo helyszinen. A ket sor CSAK a helyszinben ter el.
            supplierId: szallitoC.id,
            departmentId: departmentB.id,
          },
        }),
        prisma.asset.create({
          data: {
            assetNumber: `${TEST_ASSET_PREFIX}${suffix}-S`,
            name: `${shared} eszköz partner A`,
            supplierId: supplierA,
            /*
              KOZVETLENUL A HELYSZINNEL JON LETRE, NEM KULON UPDATE-tel.

              2026-09-22-IG a sor helyszin nelkul szuletett, es egy KULON
              `prisma.asset.update()` allitotta be a lentebbi `unitOfSupplierA`-t
              -- a sema szigoritasa (20260924180000_department_required) ota
              ez a create-hivas MAGABAN elbukna NOT NULL megsertessel, tehat a
              ket lepest osszevontuk. Viselkedesi kulonbseg nincs: a ket lepes
              UGYANABBAN a before() horogban futott, egyetlen teszt sem lathatta
              a koztes, helyszin nelkuli allapotot.
            */
            departmentId: unitOfSupplierA,
          },
        }),
      ]);
      assetA = aA.id;
      assetB = aB.id;
      assetSupplierA = aSup.id;

      /**
       * AZ ALEGYSEG SZERINTI SZURES A HATOKOR MELLE KERULT (murena PR 270), es
       * ket kerdest nyit, amire eddig egyik oldal tesztje sem valaszolt:
       *
       * 1. Egy partner IDEGEN alegyseg azonositojaval sem lathat idegen sort. A
       *    `departmentId` felhasznalo altal kuldott parameter, ugyanugy, mint az
       *    `ownerId` -- es ugyanugy kell viselkednie.
       * 2. Az alegyseg-szuro a keresessel EGYUTT szukit, nem vagylagosan. Ha a
       *    feltetel a kereses `OR` tombjebe kerulne, a reszfa sorai a keresestol
       *    FUGGETLENUL feljonnenek.
       *
       * Ehhez kell: a partner A eszkoze egy alegysegben, egy MASIK eszkoze EGY
       * MASIK alegysegben (a metszet mereséhez), es a partner B-nek is egy
       * eszkoze a sajat alegysegeben (az idegen azonosito mereséhez).
       *
       * === EZ 2026-09-22-IG "ALEGYSEG NELKUL" VOLT, ES A KULONBSEG NEM SZAMIT ===
       *
       * A metszet-allitas (lasd lejjebb, "az alegység-szűrő a kereséssel EGYÜTT
       * szűkít") azt bizonyitja, hogy `departmentId=X ES search=Y` szukebb, mint
       * barmelyik ONMAGABAN -- ehhez csak az kell, hogy a masodik eszkoz NE essen
       * X ala. Hogy X HELYETT egy MASIK, VALODI alegysegben all, vagy egyaltalan
       * nincs alegysege, a bizonyitasnak KOZOMBOS -- az elso mindket alakkal
       * elbukna X-re, es a keresesre mindketto illeszkedik. A helyszin hianya
       * tehat NEM VOLT A BIZONYITEK RESZE, csak a sor letezesenek egyik lehetseges
       * modja -- ezert cserelheto le VALODI alegysegre a sema szigoritasa utan.
       */
      const [supplierAExtra, supplierBAsset] = await Promise.all([
        prisma.asset.create({
          data: {
            assetNumber: `${TEST_ASSET_PREFIX}${suffix}-SO`,
            name: `${shared} eszköz partner A második ${otherOnly}`,
            supplierId: supplierA,
            // EGY MASIK egysegben all, nem `unitOfSupplierA`-ban -- lasd a
            // fenti jegyzetet arrol, miert csereltuk le a helyszin hianyat.
            departmentId: unitOfSupplierAOther,
          },
        }),
        prisma.asset.create({
          data: {
            assetNumber: `${TEST_ASSET_PREFIX}${suffix}-SB`,
            name: `${shared} eszköz partner B`,
            supplierId: supplierB,
            departmentId: unitOfSupplierB,
          },
        }),
      ]);
      assetSupplierAOther = supplierAExtra.id;
      assetSupplierB = supplierBAsset.id;
      qrTokenA = aA.qrToken;
      qrTokenB = aB.qrToken;

      /**
       * KET DOKUMENTUM A SAJAT ESZKOZON, ES A TIPUSUK A LENYEG. A tulajdonos
       * egyeztetese ONMAGABAN nem eleg: Balazs dontese szerint a partner a
       * SAJAT eszkozen sem lathat szamlat. A garancia a kontroll -- enelkul a
       * "nem latod a szamlat" allitas ugy is igaz lenne, ha egyetlen dokumentum
       * sem menne ki, es a szures tul szeles voltat semmi nem mutatna.
       *
       * A FELTOLTES A VALODI VEGPONTON MEGY, nem `prisma.assetDocument.create`
       * hivason. Nem kenyelmi kulonbseg: az eles ut ESEMENYT is ir
       * (`DOCUMENT_UPLOADED`), aminek a payloadjaban ott all a fajlnev es a
       * tipus -- es az esemenynaplo szinten az adatlapon megy ki. Egy kezzel
       * beszurt sor mellett ez a masodik hordozo nem letezne, tehat a teszt
       * pont azt nem latna, amit vedeni akar.
       */
      invoiceFileNameOfA = `${shared}-szamla.pdf`;
      const [invoice, warranty] = await Promise.all([
        assets.uploadDocument(
          assetA,
          Object.assign(new UploadAssetDocumentDto(), { type: "INVOICE" }),
          [pdf(invoiceFileNameOfA)],
          asInternal,
        ),
        assets.uploadDocument(
          assetA,
          Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
          [pdf(`${shared}-garancia.pdf`)],
          asInternal,
        ),
      ]);
      invoiceOfA = invoice[0]!.id;
      warrantyOfA = warranty[0]!.id;

      /**
       * DOKUMENTUM A MASIK PARTNER ESZKOZEN. A letoltesi uton KET ellenorzes
       * all: a tulajdonos es a dokumentum tipusa. A tipus-agat a szamla meri, a
       * TULAJDONOS-agat eddig SEMMI: a letoltes-teszt a sajat eszkozt hasznalta,
       * tehat a tulajdonos-ellenorzes kikapcsolva is zold maradt.
       */
      const warrantyB = await assets.uploadDocument(
        assetB,
        Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
        [pdf(`${shared}-garancia-B.pdf`)],
        asInternal,
      );
      warrantyOfB = warrantyB[0]!.id;

      /**
       * A TORLES-ESEMENY KULON ESZKOZON all, hogy a fenti allitasok ne
       * mozduljanak: a feltoltes esemenye a torles UTAN is megmarad, tehat
       * ugyanazon az eszkozon a feltoltes-lista is bovulne.
       *
       * A TORLES KEMENY (`assetDocument.delete`), tehat mire barki visszaolvassa
       * az esemenyt, a dokumentum-sor MAR NINCS MEG. Egy `documentId` alapu
       * visszakeresesre epulo szuro itt nem talalna semmit -- es pont a torolt
       * szamlanal nyilna ki. Ezt az agat csak igy lehet lemerni: torolt
       * dokumentummal, nem letezovel.
       */
      const forDeletes = await prisma.asset.create({
        data: {
          assetNumber: `${TEST_ASSET_PREFIX}${suffix}-D`,
          // A NEVE NEM TUDJA KIHAGYNI A LISTAKAT, es ezt lemertem: az eszkoz-
          // kereses a `customer.displayName` mezore is illeszkedik, tehat a
          // vevo A minden eszkoze feljon a kozos kulcsszora, barhogy hivjak.
          // Ezert a lista-allitasok SOROLJAK FEL ezt a sort is, ahelyett hogy
          // egy allapot-trukkel rejtenenk el.
          name: `${shared} eszköz A törléshez`,
          supplierId: szallitoC.id,
          departmentId: departmentOfA,
        },
      });
      assetForDeletes = forDeletes.id;
      deletedInvoiceFileName = `${shared}-torolt-szamla.pdf`;
      deletedWarrantyFileName = `${shared}-torolt-garancia.pdf`;
      const [toDeleteInvoice, toDeleteWarranty] = await Promise.all([
        assets.uploadDocument(
          assetForDeletes,
          Object.assign(new UploadAssetDocumentDto(), { type: "INVOICE" }),
          [pdf(deletedInvoiceFileName)],
          asInternal,
        ),
        assets.uploadDocument(
          assetForDeletes,
          Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
          [pdf(deletedWarrantyFileName)],
          asInternal,
        ),
      ]);
      await assets.deleteDocument(
        assetForDeletes,
        toDeleteInvoice[0]!.id,
        WITH_REASON,
        asInternal,
      );
      await assets.deleteDocument(
        assetForDeletes,
        toDeleteWarranty[0]!.id,
        NO_REASON,
        asInternal,
      );

      const forWrites = await prisma.asset.create({
        data: {
          assetNumber: `${TEST_ASSET_PREFIX}${suffix}-W`,
          name: `${shared} eszköz A íráshoz`,
          supplierId: szallitoC.id,
          departmentId: departmentOfA,
        },
      });
      assetForWrites = forWrites.id;
      /**
       * CSATOLMANY NELKUL INDUL, es ez szandekos: a pozitiv kontroll MAGA
       * tolt fel egyet, irja at a feliratat, majd torli. Igy a harom iro ut
       * egy lancban mérhető, es az eszkoz a teszt vegen ugyanott all, ahol
       * kezdte -- nincs sor, amit egy kesobbi allitas veletlenul megtalalna.
       */
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      /**
       * ES A TAKARITAS EREDMENYET MEG IS MERJUK: minden `deleteMany` nulla
       * sorra is sikeres, tehat egy elcsuszott elotag vagy domain pontosan ugy
       * nez ki, mint egy tiszta futas.
       *
       * MIND A NEGY TABLA KULON SZAMLALOT KAP, mert egyik sem `Cascade` a
       * masikrol: a `User.customerId` es a `User.supplierId` `Restrict`, az
       * `Asset.customerId` szinten -- vagyis nem az van, hogy az egyik torlese
       * elviszi a masikat, hanem hogy a SORRENDJUK kotott. Egy bent maradt sor
       * barmelyik tablaban kulon eset.
       */
      nincsMaradek([
        {
          nev: "a suite eszkozei bent maradtak a takaritas utan",
          darab: await prisma.asset.count({
            where: { assetNumber: { startsWith: TEST_ASSET_PREFIX } },
          }),
        },
        {
          nev: "a suite fiokjai bent maradtak a takaritas utan",
          darab: await prisma.user.count({
            where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
          }),
        },
        {
          nev: "a suite szallitoi bent maradtak a takaritas utan",
          darab: await prisma.supplier.count({
            where: { code: { startsWith: TEST_SUPPLIER_PREFIX } },
          }),
        },
        {
          nev: "a suite vevoi bent maradtak a takaritas utan",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: TEST_CUSTOMER_PREFIX } },
          }),
        },
      ]);
    });

    async function removeLeftovers() {
      // A sorrend a hivatkozasokat koveti: a `User.customerId` /
      // `User.supplierId` kapcsolat `Restrict`, tehat a fiokoknak a partner
      // ELOTT kell eltunniuk.
      await prisma.asset.deleteMany({
        where: { assetNumber: { startsWith: TEST_ASSET_PREFIX } },
      });
      const customers = await prisma.customer.findMany({
        where: { customerNumber: { startsWith: TEST_CUSTOMER_PREFIX } },
        select: { id: true },
      });
      const customerIds = customers.map((customer) => customer.id);
      if (customerIds.length > 0) {
        await prisma.worksheet.deleteMany({
          where: { customerId: { in: customerIds } },
        });
        await prisma.worksheetDepartment.deleteMany({
          where: { customerId: { in: customerIds } },
        });
      }
      await prisma.user.deleteMany({
        where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
      });
      await prisma.supplier.deleteMany({
        where: { code: { startsWith: TEST_SUPPLIER_PREFIX } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: TEST_CUSTOMER_PREFIX } },
      });
    }

    const worksheetQuery = (over: Partial<WorksheetListQueryDto> = {}) =>
      Object.assign(new WorksheetListQueryDto(), over);
    const assetQuery = (over: Partial<AssetListQueryDto> = {}) =>
      Object.assign(new AssetListQueryDto(), over);
    const supplierQuery = (over: Partial<SupplierListQueryDto> = {}) =>
      Object.assign(new SupplierListQueryDto(), over);

    /**
     * A MASODIK KONTROLL A FIXTURARA, ES NEM UGYANAZT MERI, MINT AZ ALATTA ALLO.
     *
     * Az alatta allo azt bizonyitja, hogy MINDKET sor LETEZIK es lekerdezheto.
     * Ez azt, hogy a ket felhasznalo hozzarendelese KULONBOZIK -- mert
     * 2026-09-22 ota a vevo-hatokoru olvasas a HOZZARENDELT helyszinekre szur.
     *
     * AMI NELKULE ELVESZNE, ES CSENDBEN: ha valaki a fixturat ugy "javitja",
     * hogy mindket felhasznalonak MINDKET helyszint adja, az osszes lenti
     * "csak a sajatjat latja" allitas ZOLD MARAD egy MINDENT ATENGEDO szuro
     * mellett is. A defektus maga elegiti ki a tobbi allitast.
     *
     * A feltetel a fixtura fejleceben MONDATKENT mar allt. Egy mondat, amit
     * nem allit senki, a sajat vedelmet nem meri.
     */
    it("kontroll: mindkét partner-felhasználónak PONTOSAN EGY, és KÜLÖNBÖZŐ helyszíne van", async () => {
      const [a, b] = await Promise.all([
        prisma.userWorksheetDepartment.findMany({
          where: { userId: asCustomerA.id },
          select: { departmentId: true },
        }),
        prisma.userWorksheetDepartment.findMany({
          where: { userId: asCustomerB.id },
          select: { departmentId: true },
        }),
      ]);

      assert.deepEqual(
        a.map((sor) => sor.departmentId),
        [departmentOfA],
      );
      assert.deepEqual(
        b.map((sor) => sor.departmentId),
        [departmentOfB],
      );
      assert.notEqual(departmentOfA, departmentOfB);
    });

    /**
     * A KONTROLL A FIXTURE-RE, es ez az allitas tartja a tobbit.
     *
     * Egy hatokor-teszt, aminek a ket sora nem is letezik vagy nem is latszik,
     * ZOLDEN HAZUDIK: "nem lattad a masikat" ugyanugy igaz ures adatbazison. A
     * belsos kero pont azt bizonyitja, hogy MINDKET sor lekerdezheto ezen az
     * uton -- tehat a partner-koroknel a hianyzo sor DONTES, nem veletlen.
     */
    it("kontroll: a belsős kérő MINDKÉT partner sorát látja", async () => {
      const sheets = await worksheets.list(
        worksheetQuery({ search: shared }),
        asInternal,
      );
      assert.deepEqual(
        sheets.items.map((item) => item.id).sort(),
        [worksheetA, worksheetB].sort(),
      );

      const list = await assets.list(
        assetQuery({ search: shared }),
        asInternal,
      );
      assert.deepEqual(
        list.items.map((item) => item.id).sort(),
        [
          assetA,
          assetB,
          assetSupplierA,
          assetForDeletes,
          assetForWrites,
          assetSupplierAOther,
          assetSupplierB,
        ].sort(),
      );

      const partners = await suppliers.list(
        supplierQuery({ search: shared }),
        asInternal,
      );
      assert.deepEqual(
        partners.items.map((item) => item.id).sort(),
        [supplierA, supplierB].sort(),
      );
    });

    describe("GET /worksheets", () => {
      it("mindegyik vevő CSAK a saját lapját kapja", async () => {
        const forA = await worksheets.list(worksheetQuery({}), asCustomerA);
        assert.deepEqual(
          forA.items.map((item) => item.id),
          [worksheetA],
        );
        assert.equal(forA.pagination.totalItems, 1);

        const forB = await worksheets.list(worksheetQuery({}), asCustomerB);
        assert.deepEqual(
          forB.items.map((item) => item.id),
          [worksheetB],
        );
        assert.equal(forB.pagination.totalItems, 1);
      });

      /**
       * A KERESES FELSO SZINTU `OR`-t epit. Ha a hatokor ugyanarra a szintre
       * kerulne, a talalat az `OR` barmelyik agatol atmenne -- vagyis pont az a
       * keres hozna fel az idegen lapot, amiben a vevo a sajat nevere keres.
       */
      it("a keresés nem nyitja meg az idegen lapot", async () => {
        const forA = await worksheets.list(
          worksheetQuery({ search: shared }),
          asCustomerA,
        );
        assert.deepEqual(
          forA.items.map((item) => item.id),
          [worksheetA],
        );
      });

      /**
       * A FELHASZNALOI SZURO UGYANAZT A KULCSOT hasznalja, mint a jogosultsagi
       * (`customerId`). Egy objektum-literalban az utolso nyerne, tehat a kero
       * a MASIK partner azonositojaval kikapcsolhatna a sajat szureset.
       */
      it("idegen customerId szűrővel sem jön fel idegen lap", async () => {
        const forA = await worksheets.list(
          worksheetQuery({ customerId: customerB }),
          asCustomerA,
        );
        assert.deepEqual(forA.items, []);
        assert.equal(forA.pagination.totalItems, 0);
      });
    });

    describe("GET /worksheets/:id", () => {
      it("a saját lap betölthető", async () => {
        const detail = await worksheets.detail(worksheetA, asCustomerA);
        assert.equal(detail.id, worksheetA);
      });

      /** 404, nem 403: a letezes maga sem szivarog ki. */
      it("az idegen lap NEM tölthető be, és 404-et ad", async () => {
        await assert.rejects(
          () => worksheets.detail(worksheetB, asCustomerA),
          NotFoundException,
        );
      });
    });

    /**
     * A HAROM IRO VEGPONT: PARTNERKENT EGYIK SEM MEGY -- ES A PAR A BIZONYITEK.
     *
     * === A MERT RES (2026-09-21, a mai fo agon) ===
     *
     * Ot kod-megjegyzes allitotta, hogy ezek a vegpontok `SERVICE_MANAGE` jog
     * alatt allnak, "amit partner-oldali felhasznalo nem kap meg". A masodik
     * fele hamis: a `PARTNER_SERVICE` szerep VISELI a jogot. A harom vegpont
     * pedig beegetett `{ kind: "internal" }` hatokorrel hivott, ami
     * `rowBelongsToScope`-ban FELTETEL NELKUL igazat ad.
     *
     * Kettonek a metodusa a kerot MEG SEM KAPTA -- tehat nem is tudott
     * hatokort szukiteni.
     *
     * === MIERT PAR, ES NEM EGY ALLITAS (acrobot kikotese) ===
     *
     * Egy elutasitas HAROM okbol lehet piros, es kivulrol mind egyforma: a
     * kero be sem tud lepni, a keres el sem jut idaig, vagy TENYLEG a hianyzo
     * hatokor miatt. Ezert all mellette az OLVASO ag: ugyanaz a partner,
     * ugyanabban a korben, a SAJAT lapjat betolti.
     *
     * Ha az iro ag elutasit es az olvaso ag megy, akkor az elutasitas oka
     * bizonyitottan a hatokor -- nem a hitelesites.
     *
     * ES A JAVITAS TULLOVESET IS EZ A PAR FOGJA MEG: ha valaki az olvaso agat
     * is elvagja, ez a masodik allitas azonnal pirosodik.
     */
    describe("a három író végpont partnerként nem megy", () => {
      it("KONTROLL: ugyanaz a partner a SAJÁT lapját betölti", async () => {
        const detail = await worksheets.detail(worksheetA, asCustomerA);
        assert.equal(detail.id, worksheetA);
      });

      it("a saját lapját sem szerkesztheti", async () => {
        await assert.rejects(
          () =>
            worksheets.updateDraft(
              worksheetA,
              { subject: "Partner írta" } as never,
              asCustomerA,
            ),
          ForbiddenException,
        );
      });

      it("felelőst sem állíthat be, a saját lapján sem", async () => {
        await assert.rejects(
          () =>
            worksheets.setAssignees(
              worksheetA,
              { userIds: [] } as never,
              asCustomerA,
            ),
          ForbiddenException,
        );
      });

      it("eszközt sem köthet rá, a saját lapján sem", async () => {
        await assert.rejects(
          () =>
            worksheets.setAssets(
              worksheetA,
              { assetIds: [] } as never,
              asCustomerA,
            ),
          ForbiddenException,
        );
      });

      /**
       * ES AZ IDEGEN LAP UGYANIGY -- de MAS okbol, es ezert kulon all: itt a
       * kapu MAR a hatokornel elvag, tehat a 404-ig el sem jutunk. Ha valaha
       * valaki a partnert beengedne az iro utra, EZ az allitas mondja meg,
       * hogy az idegen lap is nyitva allna.
       */
      it("idegen lapot sem szerkeszthet", async () => {
        await assert.rejects(
          () =>
            worksheets.updateDraft(
              worksheetB,
              { subject: "Idegen lap" } as never,
              asCustomerA,
            ),
          ForbiddenException,
        );
      });
    });

    /**
     * KET ELLENORZES, AMIT A SAJAT KALIBRACIOM NEM ERINTETT.
     *
     * A PR-torzsem ugy fogalmazott, hogy "a negy elem-szintu tulajdonos-
     * ellenorzes" -- ami keszen hangzik, de a forrasban HAT hivasi hely van
     * (`rowBelongsToScope` es `rowIsScopeOwner` egyutt). A kimaradt ketto: az
     * alegyseg-lista utvonal-parametere es a dokumentum-letoltes tulajdonos-aga.
     * Merve 2026-08-31: mind a kettot kikapcsolva a suite 24/24 ZOLD maradt,
     * tehat egyik sem volt lefedve.
     *
     * A tanulsag nem a ket tesztrol szol, hanem a mondatrol, ami ele allt: egy
     * kalibracios felsorolas MODSZERT allit, es ugyanugy lehet szukebb, mint
     * amit sugall. (murena fogalmazta meg altalanosan, ugyanaznap.)
     */
    describe("A két ellenőrzés, amit a kalibráció addig nem érintett", () => {
      /**
       * Itt nincs betoltott sor: maga az utvonal-parameter a tulajdonos, es a
       * nem egyezo keres 404, nem 403.
       */
      it("idegen partner alegység-listája 404, a sajátja megjön", async () => {
        const own = await worksheets.departments(customerA, asCustomerA);
        assert.deepEqual(
          own.items.map((item) => item.id),
          [departmentOfA],
          "kontroll: a saját alegység-lista megjön",
        );
        assert.ok(
          departmentOfB.length > 0,
          "a mércéhez kell egy idegen alegység",
        );

        await assert.rejects(
          () => worksheets.departments(customerB, asCustomerA),
          NotFoundException,
        );
      });

      /**
       * A LETOLTESEN KET FELTETEL ALL, es eddig csak az egyiket mertuk. A szamla
       * a TIPUS agat probalja ki, ez a teszt a TULAJDONOS agat: egy GARANCIA,
       * tehat tipusra engedett dokumentum, a MASIK partner eszkozen.
       */
      it("idegen eszköz dokumentuma akkor sem tölthető le, ha a típusa engedett", async () => {
        const own = await assets.downloadDocument(
          assetA,
          warrantyOfA,
          asCustomerA,
        );
        assert.ok(own, "kontroll: a saját garancia letölthető");

        await assert.rejects(
          () => assets.downloadDocument(assetB, warrantyOfB, asCustomerA),
          NotFoundException,
        );
      });
    });

    /**
     * AZ ÍRÓ UTAK -- ÉS EZEK 2026-09-17-IG HATÓKÖR NÉLKÜL FUTOTTAK.
     *
     * Mindhárom `{ kind: "internal" }` hatókörrel dolgozott, arra hivatkozva,
     * hogy a `SERVICE_MANAGE` jogot partner-fiók nem kapja meg. MEGKAPJA:
     * `PARTNER_SERVICE: [SERVICE_VIEW, SERVICE_MANAGE]`. A hivatkozás egy másik
     * jogra (`SERVICE_ASSET_DELETE`) igaz.
     *
     * ITT, VALÓDI SOROKON MÉRJÜK, mert a szűrés a betöltött soron áll: egy
     * hamis tárolóval pontosan az a két lépés maradna ki, ami a tárgy.
     */
    describe("a csatolmányok írása a hívó hatókörével megy", () => {
      /**
       * A POZITÍV KONTROLL ELÖL ÁLL, ÉS NEM UDVARIASSÁGBÓL. Nélküle a lenti
       * három elutasítás akkor is zöld lenne, ha a partner-fiók EGYÁLTALÁN nem
       * tudna csatolmányt írni -- és akkor a javítás egy működő funkciót vett
       * volna el, csendben.
       */
      /**
       * === A HAROMBOL KETTO MEGY, ES A HARMADIK SZANDEKOSAN NEM (2026-09-22) ===
       *
       * Ez az allitas 2026-09-22-ig mind a harmat egyben merte. Aznap a
       * torles ELVALT a masik kettotol, es a kulonbseg DONTES:
       *
       *   feltoltes, felirat   a LISTA kapujan mennek (`detail`)
       *   torles               a szukebb, tulajdon-alapu ellenorzesen marad
       *
       * AZ INDOK: a ket muvelet ara nem egyforma. Egy rossz felirat javithato,
       * egy torolt dokumentum nem -- egy visszafordithatatlan tagitasra kulon
       * engedely kell, es a gazda erre nem valaszolt.
       *
       * EZERT BONTOTTAM KET ALLITASRA, es nem irtam at egyet. Ha a harom egy
       * tesztben maradna, a kalibracio kimenete nem mondana meg, MELYIK ut
       * romlott el: harom kulonbozo rontas ugyanazt az egy pirosat adna.
       */
      it("a saját eszközén a feltöltés és a felirat MEGY", async () => {
        const feltoltve = await assets.uploadDocument(
          assetForWrites,
          Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
          [pdf(`${shared}-partner-feltoltes.pdf`)],
          asCustomerA,
        );
        assert.equal(feltoltve.length, 1);

        const felirat = await assets.setDocumentCaption(
          assetForWrites,
          feltoltve[0]!.id,
          Object.assign(new UpdateAssetDocumentCaptionDto(), {
            caption: "A saját garanciám",
          }),
          asCustomerA,
        );
        assert.deepEqual(felirat, { ok: true });

        // A TAKARITAST BELSOS HIVOVAL VEGEZZUK, mert a partner nem torolhet --
        // lasd a kovetkezo allitast. E nelkul a sor bennmaradna, es a kovetkezo
        // futas mas szamokat latna.
        await assets.deleteDocument(
          assetForWrites,
          feltoltve[0]!.id,
          NO_REASON,
          asInternal,
        );
      });

      /**
       * ES A TORLES A PARTNERNEK NEM MEGY -- KULON ALLITAS, NEV SZERINT.
       *
       * Nem hiany es nem feledekenyseg: a torles visszafordithatatlan, es a
       * gazda a megnyitasara nem adott engedelyt (2026-09-22). Amit a partner
       * lat, arra megnevezett elutasitast kap ("belsos lepes"); amit nem lat,
       * arra ugyanazt a 404-et, mint egy nem letezo dokumentumra.
       *
       * HA EZ AZ ALLITAS PIROSODIK, a valtozas nem feltetlenul hiba -- de akkor
       * a dontest ki kell mondani, nem csendben atirni.
       */
      it("a saját eszközén a TÖRLÉS viszont NEM megy", async () => {
        const feltoltve = await assets.uploadDocument(
          assetForWrites,
          Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
          [pdf(`${shared}-partner-torles-proba.pdf`)],
          asCustomerA,
        );
        assert.equal(feltoltve.length, 1);

        await assert.rejects(
          () =>
            assets.deleteDocument(
              assetForWrites,
              feltoltve[0]!.id,
              NO_REASON,
              asCustomerA,
            ),
          (error: unknown) =>
            error instanceof ForbiddenException &&
            /Csatolmány törlése belsős lépés/.test(error.message),
        );

        // ISMERT POZITIV KONTROLL: a sor LETEZIK, es belsos hivoval torolheto.
        // E nelkul a fenti elutasitas akkor is zold lenne, ha a feltoltes
        // egyaltalan nem hozott volna letre semmit.
        assert.deepEqual(
          await assets.deleteDocument(
            assetForWrites,
            feltoltve[0]!.id,
            NO_REASON,
            asInternal,
          ),
          { ok: true },
        );
      });

      /**
       * A BELSŐS ÚT IS MÉRVE VAN, ÉS EZT A JAVÍTÁS TETTE SZÜKSÉGESSÉ.
       *
       * A felirat lekérdezése két ÚJ feltételt kapott: egy beágyazott
       * kapcsolat-szűrőt (`asset: { AND: [...] }`) és egy fajta-listát
       * (`type: { in: ... }`). Belsős hívóra mindkettőnek MINDENT engednie
       * kell -- ha valamelyik üresre szűkülne, az `updateMany` nulla sort
       * érintene, abból 404 lenne, és a saját kollégáink feliratai NÉMÁN
       * elvesznének. Éppen az az út, amit a legtöbben használnak.
       *
       * SZÁMLÁN mérjük, mert az a fajta, amit egy partner NEM lát: így az
       * állítás a fajta-lista belsős ágát is kipróbálja, nem csak a
       * tulajdonosét.
       *
       * A sor a teszt végén eltűnik, hogy a többi állítás ne találjon rá.
       */
      it("belsős hívó a számla feliratát is átírhatja", async () => {
        const feltoltve = await assets.uploadDocument(
          assetForWrites,
          Object.assign(new UploadAssetDocumentDto(), { type: "INVOICE" }),
          [pdf(`${shared}-belsos-szamla.pdf`)],
          asInternal,
        );

        assert.deepEqual(
          await assets.setDocumentCaption(
            assetForWrites,
            feltoltve[0]!.id,
            Object.assign(new UpdateAssetDocumentCaptionDto(), {
              caption: "belsős felirat",
            }),
            asInternal,
          ),
          { ok: true },
        );

        // ES A SORBAN IS OTT ALL: a `{ ok: true }` annyit mond, hogy erintett
        // sort -- azt nem, hogy a HELYESET.
        const sor = await prisma.assetDocument.findUniqueOrThrow({
          where: { id: feltoltve[0]!.id },
          select: { caption: true },
        });
        assert.equal(sor.caption, "belsős felirat");

        await assets.deleteDocument(
          assetForWrites,
          feltoltve[0]!.id,
          WITH_REASON,
          asInternal,
        );
      });

      it("idegen vevő eszközére nem tölthet fel", async () => {
        await assert.rejects(
          () =>
            assets.uploadDocument(
              assetB,
              Object.assign(new UploadAssetDocumentDto(), { type: "WARRANTY" }),
              [pdf(`${shared}-idegenre.pdf`)],
              asCustomerA,
            ),
          NotFoundException,
        );

        // ES NEM IS KELETKEZETT SOR. Egy orzot nem az minosit, hogy szol, hanem
        // hogy NEM TORTENT SEMMI -- a hibauzenet melle a kimenetet is meg kell
        // nezni, amit vedeni akart.
        const bDocs = await prisma.assetDocument.count({
          where: { assetId: assetB },
        });
        assert.equal(bDocs, 1, "csak a fixtúra garanciája állhat a B eszközön");
      });

      it("idegen vevő csatolmányának feliratát nem írhatja át", async () => {
        await assert.rejects(
          () =>
            assets.setDocumentCaption(
              assetB,
              warrantyOfB,
              Object.assign(new UpdateAssetDocumentCaptionDto(), {
                caption: "ide nem írhatok",
              }),
              asCustomerA,
            ),
          NotFoundException,
        );

        const sor = await prisma.assetDocument.findUniqueOrThrow({
          where: { id: warrantyOfB },
          select: { caption: true },
        });
        assert.equal(sor.caption, null, "a felirat nem változott meg");
      });

      it("idegen vevő csatolmányát nem törölheti", async () => {
        // a document that is there and one that is not answer alike, so the
        // refusal does not say whether the other customer's row exists
        const answer = (documentId: string) =>
          assets
            .deleteDocument(assetB, documentId, NO_REASON, asCustomerA)
            .then(
              () => assert.fail("a törlés átment"),
              (error: unknown) => {
                assert.ok(error instanceof NotFoundException);
                return error.message;
              },
            );
        assert.equal(
          await answer(warrantyOfB),
          await answer(`${shared}-nincs-ilyen`),
        );

        // A SOR MEGVAN. Enelkul ez az allitas egy olyan torlestol is zold
        // lenne, ami ELVEGZI a muveletet, es UTANA dob.
        assert.equal(
          await prisma.assetDocument.count({ where: { id: warrantyOfB } }),
          1,
        );
      });

      /**
       * A MÁSODIK TENGELY: A SAJÁT ESZKÖZÖN IS SZÁMÍT A FAJTA.
       *
       * A vevő a saját eszközén sem látja a SZÁMLÁT (`scopeMaySeeDocumentType`),
       * és amit nem lát, azt ne is írhassa át és ne is törölhesse. E nélkül a
       * válaszból azt is megtudná, hogy az a sor LÉTEZIK.
       *
       * A tulajdonos-ág ezt nem fedi le: ez az eszköz az övé.
       */
      it("a saját eszközén sem nyúlhat a számlához", async () => {
        await assert.rejects(
          () =>
            assets.setDocumentCaption(
              assetA,
              invoiceOfA,
              Object.assign(new UpdateAssetDocumentCaptionDto(), {
                caption: "a számlához nem",
              }),
              asCustomerA,
            ),
          NotFoundException,
        );
        await assert.rejects(
          () =>
            assets.deleteDocument(assetA, invoiceOfA, NO_REASON, asCustomerA),
          NotFoundException,
        );

        assert.equal(
          await prisma.assetDocument.count({ where: { id: invoiceOfA } }),
          1,
          "a számla sora megmaradt",
        );
      });
    });

    describe("GET /service/assets", () => {
      it("mindegyik vevő CSAK a saját eszközét kapja", async () => {
        const forA = await assets.list(
          assetQuery({ search: shared }),
          asCustomerA,
        );
        assert.deepEqual(
          forA.items.map((item) => item.id).sort(),
          [assetA, assetForDeletes, assetForWrites].sort(),
        );

        const forB = await assets.list(
          assetQuery({ search: shared }),
          asCustomerB,
        );
        assert.deepEqual(
          forB.items.map((item) => item.id),
          [assetB],
        );
      });

      /**
       * A TOKEN A VALASZ EGESZEBEN NEM JELENHET MEG, nem csak kulon sorkent: egy
       * szivargas nem feltetlenul uj sor alakjaban jon.
       *
       * === A JEGYZET INDOKA 2026-09-22-EN MEGVALTOZOTT ===
       *
       * Itt az allt, hogy a `scan/:qrToken` vegpont SZANDEKOSAN nem ellenoriz
       * tulajdonost, tehat a lista szurese az EGYETLEN vedelem az idegen token
       * ellen. Ez MA MAR NEM IGAZ: Balazs 2026-09-22 08:55:25 UTC-kor felulirta
       * ("ne lassa"), es a beolvasas is a hivo lathatosagan belul marad.
       *
       * AZ ALLITAS ATTOL MEG ALL, es szandekosan maradt: a ket vedelem KULON tud
       * elromlani. Ha a beolvasas szurese egyszer kiesne, ez a sor az EGYETLEN,
       * ami meg megfogja, hogy a token egyaltalan a partner kezebe jut.
       */
      it("az idegen eszköz qrToken-je SEHOL nem jelenik meg a válaszban", async () => {
        const forA = await assets.list(
          assetQuery({ search: shared }),
          asCustomerA,
        );
        assert.ok(qrTokenB.length > 0, "a kontrollhoz kell egy valódi token");
        assert.equal(JSON.stringify(forA).includes(qrTokenB), false);
      });

      /** Ugyanaz a kulcs-utkozes, mint a munkalapnal: `ownerId` a `customerId`-ra megy. */
      it("idegen ownerId szűrővel sem jön fel idegen eszköz", async () => {
        const forA = await assets.list(
          assetQuery({ ownerType: "CUSTOMER", ownerId: customerB }),
          asCustomerA,
        );
        assert.deepEqual(forA.items, []);
      });

      /**
       * AZ ALEGYSEG AZONOSITOJA UGYANOLYAN FELHASZNALOI PARAMETER, MINT AZ
       * `ownerId`, tehat ugyanaz a kerdes all ra: kikapcsolhatja-e vele a kero a
       * sajat szureset. Nem -- a jogosultsagi feltetel kulon `AND` agban all, az
       * alegyseg-szuro pedig a felhasznaloi objektumban.
       *
       * A MERCE: a hatokor-szuro kivetelevel ez a teszt PIROS lesz, mert akkor a
       * partner B alegysegeben allo eszkoz feljonne.
       */
      it("idegen alegység azonosítójával sem jön fel idegen eszköz", async () => {
        const forSupplier = await assets.list(
          assetQuery({ departmentId: unitOfSupplierB }),
          asSupplierA,
        );
        assert.deepEqual(forSupplier.items, []);
        assert.equal(forSupplier.pagination.totalItems, 0);
      });

      /**
       * A LEGTAGABB FELHASZNALOI SZURO, ES EZ MAS ALLITAS, MINT A TOBBI.
       *
       * A tobb-erteku alak (`departmentIds`, #278 ota) TAGITJA a szurot: ha a
       * kero KET azonositot ad meg, es az egyik IDEGEN partnere, akkor az idegen
       * reszfa azonositoi is BEKERULNEK az `IN` listaba. Merve murena oldalan: az
       * idegen azonosito NEM esik ki "nem letezo"-kent -- a bejaras megtalalja,
       * betolti a masik partner alegyseg-sorait is, es a TELJES idegen reszfat
       * beteszi.
       *
       * Vagyis ez a teszt nem azt meri, hogy a bovites nem rontott el semmit,
       * hanem hogy a jogosultsagi feltetel AKKOR IS hat, amikor a felhasznaloi
       * szuro SZANDEKOSAN tagabb a hatokornel. Ez a legrosszabb eset, amit egy
       * kero eloallithat, es epp ezert ezt kell merni.
       *
       * A BELSOS KONTROLL AZ ALLITAS MASIK FELE: ugyanaz a ket ertek belsos
       * hatokorrel MIND A KETTO reszfajat behozza. Enelkul a partner-kor akkor is
       * zold lenne, ha a tobb-erteku alak egyaltalan nem mukodne -- es akkor nem
       * a hatokort mernenk, hanem egy elromlott parametert.
       *
       * AMIT EZ A TESZT NEM VED, ES EZT KI KELL IRNI, KULONBEN FEL IGAZSAG LESZ
       * BELOLE (murena masodik olvasata, 2026-08-31, a bejaras ismereteben):
       * a fenti ket alegyseg LAPOS GYOKER -- nincs szuloje es nincs gyereke.
       * Emiatt ez az allitas AKKOR IS ZOLD MARADNA, ha valaki a reszfa-bejarast
       * visszaegyszerusitene EGY partner soraira: a rontott alak a GYOKERET
       * akkor is visszaadja, ha a masik partner sorai be sem toltodtek, tehat az
       * azonosito bekerul az `IN` listaba es az eszkoz illeszkedik.
       *
       * A kulonbseg CSAK melyebb fanal latszik, es azt MAS suite meri
       * (`service-assets/unit-subtree.integration.spec.ts`, harom szintu ag plusz
       * masodik partner; ott ugyanaz a rontas harom allitast dont meg). A ketto
       * tehat MAST ved: ez itt a HATOKORT a legtagabb szuronel, az ott a
       * BEJARAST tobb partneren at. Aki erre a tesztre hivatkozva mondana, hogy
       * "a tobb-erteku alak le van fedve", tul sokat allitana.
       */
      it("két partner alegységét kérve is CSAK a sajátja jön be", async () => {
        const both = [unitOfSupplierA, unitOfSupplierB];

        const forInternal = await assets.list(
          assetQuery({ departmentIds: both }),
          asInternal,
        );
        assert.deepEqual(
          forInternal.items.map((item) => item.id).sort(),
          [assetSupplierA, assetSupplierB].sort(),
          "kontroll: belsős kérőnél MINDKÉT részfa bejön",
        );

        const forSupplier = await assets.list(
          assetQuery({ departmentIds: both }),
          asSupplierA,
        );
        assert.deepEqual(
          forSupplier.items.map((item) => item.id),
          [assetSupplierA],
        );
        assert.equal(
          JSON.stringify(forSupplier).includes(assetSupplierB),
          false,
        );
      });

      /**
       * AZ ALEGYSEG-SZURO ES A KERESES EGYUTT SZUKIT, NEM VAGYLAGOSAN.
       *
       * Ez nem a hatokorrol szol, hanem az alegyseg-szuro sajat helyerol: ha a
       * feltetel a kereses `OR` tombjebe kerulne, a reszfa sorai a keresestol
       * FUGGETLENUL feljonnenek. Merve 2026-08-31, a beolvasztas utan: az `OR`-ba
       * tolt sor mellett SEMMI nem valt pirosra, sem itt, sem a
       * `unit-subtree.spec.ts`-ben -- az a spec tiszta fuggvenyt mer egy memoriabeli
       * listan, es a lekerdezest nem latja. Ez a teszt azt a rest zarja.
       *
       * A kereses SZANDEKOSAN a MASIK eszkozre illeszkedik: az alegysegben allo
       * sor igy csak akkor jonne fel, ha a ket feltetel vagylagos lenne.
       */
      it("az alegység-szűrő a kereséssel EGYÜTT szűkít, nem vagylagosan", async () => {
        const inUnit = await assets.list(
          assetQuery({ departmentId: unitOfSupplierA }),
          asSupplierA,
        );
        assert.deepEqual(
          inUnit.items.map((item) => item.id),
          [assetSupplierA],
          "kontroll: az alegység önmagában megtalálja a saját eszközét",
        );

        const bySearchOnly = await assets.list(
          assetQuery({ search: otherOnly }),
          asSupplierA,
        );
        assert.deepEqual(
          bySearchOnly.items.map((item) => item.id),
          [assetSupplierAOther],
          "kontroll: a keresés önmagában a MÁSIK eszközt találja meg",
        );

        const both = await assets.list(
          assetQuery({ departmentId: unitOfSupplierA, search: otherOnly }),
          asSupplierA,
        );
        assert.deepEqual(both.items, []);
      });

      /**
       * A KET PARTNER-AG NEM LAT AT EGYMASHOZ. Az eszkoz ket oszlopon kotodhet,
       * es egy vevo-hatokoru kero nem lathat szerviz-partner eszkozt attol, hogy
       * a masik oszlopban all egy azonosito.
       */
      it("a szállító-hatókörű kérő a saját eszközét kapja, a vevőkét nem", async () => {
        const forSupplier = await assets.list(
          assetQuery({ search: shared }),
          asSupplierA,
        );
        assert.deepEqual(
          forSupplier.items.map((item) => item.id).sort(),
          [assetSupplierA, assetSupplierAOther].sort(),
        );
      });
    });

    describe("GET /service/assets/:id", () => {
      it("az idegen eszköz NEM tölthető be, és 404-et ad", async () => {
        await assert.rejects(
          () => assets.detail(assetB, asCustomerA),
          NotFoundException,
        );
        assert.equal((await assets.detail(assetA, asCustomerA)).id, assetA);
      });
    });

    /**
     * A DOKUMENTUM-TIPUS SZABALYA MINDKET UTON, NEM CSAK A LETOLTESIN.
     *
     * Murena masodik olvasata (2026-08-31) nevezte meg a rest, es a merese
     * szerkezeti volt: a `scopeMaySeeDocumentType` EGYETLEN eles hivasi helyen
     * allt, a letoltesben. Az adatlap viszont behuzza a dokumentumokat, es
     * valtozatlanul kepezi le oket -- vagyis a partner megkapta a SZAMLA
     * letezeset, a fajlnevet, a meretet, a lenyomatot es a feltolto KOLLEGA
     * nevet, mikozben a letoltes ugyanarra 404-et adott.
     *
     * UGYANAZ AZ ALAK, AMIT A SPEC 4.1 MAR LEIR eggyel kintebb: egy elem-szintu
     * korlat hatastalan, ha egy MASIK valasz hordozza azt, amit vedeni akart.
     * Ott a lista vitte a `qrToken`-t, itt az adatlap viszi a szamla adatait.
     */
    describe("A számla a partner elől mindkét úton rejtve marad", () => {
      /** A kontroll: a belsős kérőnél MINDKÉT dokumentum kimegy. */
      it("kontroll: a belsős kérő a számlát is látja az adatlapon", async () => {
        const detail = await assets.detail(assetA, asInternal);
        assert.deepEqual(
          detail.documents.map((document) => document.id).sort(),
          [invoiceOfA, warrantyOfA].sort(),
        );
      });

      it("a partner a saját eszközén NEM kapja meg a számlát, a garanciát igen", async () => {
        const detail = await assets.detail(assetA, asCustomerA);
        assert.deepEqual(
          detail.documents.map((document) => document.id),
          [warrantyOfA],
        );
      });

      /**
       * A SOR AZONOSITOJA NEM AZ EGESZ VALASZ. A szivargas itt nem kulon
       * sorkent all, hanem metaadatkent (fajlnev, lenyomat, feltolto neve),
       * ezert a teljes valaszban keresunk.
       */
      it("a számla fájlneve SEHOL nem jelenik meg a partner válaszában", async () => {
        const detail = await assets.detail(assetA, asCustomerA);
        assert.ok(
          invoiceFileNameOfA.length > 0,
          "a mércéhez kell egy valódi fájlnév",
        );
        assert.equal(
          JSON.stringify(detail).includes(invoiceFileNameOfA),
          false,
        );
      });

      /**
       * A `scan` VEGPONT UGYANEZT A VALASZT ADJA VISSZA, es EZ AZ ALLITAS A
       * DOKUMENTUM-TIPUSROL SZOL, NEM A TULAJDONOSROL.
       *
       * AMI ITT ALLT 2026-09-22-IG: "a spec 4.1 szerint SZANDEKOSAN nem ellenoriz
       * tulajdonost: a token maga a kulcs. A TULAJDONOS kerdese ettol el van
       * dontve." MA EGYIK FELE SEM ALL:
       *
       *   a TULAJDONOS kerdese    Balazs felulirta 2026-09-22 08:55:25 UTC-kor
       *                           (Discord, uzenet 1551879584851431436), szo
       *                           szerint: "ne lassa". A `detailByQrToken` azota
       *                           a teljes lathatosagi fuggvenyt hasznalja.
       *   "a token maga a kulcs"  SOSEM allt: a vegpont `SERVICE_VIEW` jog alatt
       *                           all es `@CurrentUser`-t vesz, tehat a token a
       *                           MASODIK tenyezo, nem az egyetlen. (acrobot
       *                           merese, 2026-09-22 10:54.)
       *
       * AMI VALTOZATLANUL ALL, ES AMIERT EZ AZ ALLITAS LETEZIK: a dokumentum-tipus
       * szurese KULON kerdes a tulajdonostol. A partner a sajat eszkoze tokenjet
       * jogosan ismeri, tehat ezen az uton ugyanugy hozzajutna a szamlahoz, ha a
       * fajta-szures nem allna.
       *
       * MIERT MARADT ITT A HAMIS MONDAT, HOLOTT UGYANAZNAP HAROM TARSAT MAR
       * JAVITOTTAM: a #976-ban a metodus NEVERE es az UTVONALRA kerestem. Ez a
       * jegyzet EGYIKET SEM emliti -- a `scan` vegpontrol beszel, nem a
       * `detailByQrToken`-rol es nem a `scan/:qrToken` utrol. A kereses, ami
       * megtalalta, magara az INDOKLASRA ment ("a token maga a kulcs").
       */
      it("a scan végpont sem adja ki a számlát partner-hatókörű kérőnek", async () => {
        const scanned = await assets.scan(qrTokenA, asCustomerA);
        assert.deepEqual(
          scanned.documents.map((document) => document.id),
          [warrantyOfA],
        );

        const internalScan = await assets.scan(qrTokenA, asInternal);
        assert.deepEqual(
          internalScan.documents.map((document) => document.id).sort(),
          [invoiceOfA, warrantyOfA].sort(),
        );
      });

      /**
       * A NEGYEDIK HORDOZO: AZ ESEMENYNAPLO. A feltoltes `DOCUMENT_UPLOADED`
       * esemenyt ir, aminek a payloadjaban ott all a `documentType` es a
       * `fileName`. A dokumentum-lista szurese utan is ez MARADT az egyetlen
       * hely, ahol a szamla neve kiment a partnerhez -- merve, mielott a szures
       * bekerult volna.
       *
       * A GARANCIA ESEMENYE A KONTROLL: a szures nem az esemenynaplot veszi el,
       * csak azt a sort, ami olyan dokumentumrol szol, amit a kero ugysem lat.
       */
      it("a számla feltöltési eseménye sem megy ki, a garanciáé igen", async () => {
        const forPartner = await assets.detail(assetA, asCustomerA);
        const documentEvents = forPartner.events.filter(
          (event) => event.type === "DOCUMENT_UPLOADED",
        );
        assert.deepEqual(
          documentEvents.map((event) => event.payload.documentType),
          ["WARRANTY"],
        );

        const forInternal = await assets.detail(assetA, asInternal);
        assert.deepEqual(
          forInternal.events
            .filter((event) => event.type === "DOCUMENT_UPLOADED")
            .map((event) => event.payload.documentType)
            .sort(),
          ["INVOICE", "WARRANTY"],
        );
      });

      /**
       * A TORLES ESEMENYE UGYANUGY HORDOZZA A FAJLNEVET, es ez az az ag, ahol a
       * dokumentum-sor mar NEM letezik. Murena vetette fel 2026-08-31: ha a
       * szures visszakeresesre epulne, itt nem talalna semmit, es a szuro pont
       * a torolt szamlanal nyilna ki.
       *
       * A TOROLT GARANCIA A KONTROLL: a szures nem a torles-esemenyeket veszi
       * el, csak azt, amelyik olyan dokumentumrol szol, amit a kero ugysem lat.
       */
      it("a törölt számla eseménye sem megy ki, a törölt garanciáé igen", async () => {
        const forPartner = await assets.detail(assetForDeletes, asCustomerA);
        assert.deepEqual(
          forPartner.events
            .filter((event) => event.type === "DOCUMENT_DELETED")
            .map((event) => event.payload.documentType),
          ["WARRANTY"],
        );
        assert.equal(
          JSON.stringify(forPartner).includes(deletedInvoiceFileName),
          false,
        );
        assert.equal(
          JSON.stringify(forPartner).includes(deletedWarrantyFileName),
          true,
        );

        const forInternal = await assets.detail(assetForDeletes, asInternal);
        assert.deepEqual(
          forInternal.events
            .filter((event) => event.type === "DOCUMENT_DELETED")
            .map((event) => event.payload.documentType)
            .sort(),
          ["INVOICE", "WARRANTY"],
        );
      });

      /** A letoltesi ut, ami eddig is helyes volt: a merce mindket iranyban all. */
      it("a letöltés a garanciát adja, a számlára 404-et", async () => {
        await assert.rejects(
          () => assets.downloadDocument(assetA, invoiceOfA, asCustomerA),
          NotFoundException,
        );
        const file = await assets.downloadDocument(
          assetA,
          warrantyOfA,
          asCustomerA,
        );
        assert.ok(file);
      });
    });

    /**
     * A HAROM VALASZTO. Ezek eddig SEMMILYEN hatokort nem vettek, es a `VIEWER`
     * szerep viszi a `SERVICE_VIEW` jogot, tehat partner-oldali fiok is eleri
     * oket. Merve 2026-08-31: a partner megkapta az IDEGEN partner nevet, es a
     * MI kollegaink nevet es beosztasat.
     *
     * A spec (C) csoportja azert hagyta szuretlenul a valasztokat, mert BELSOS
     * keroket felteteleztek. Az erv nem hamis, csak a HATOKORE mas -- es egy
     * erv, aminek megvaltozik a hatokore, nem dontés tobbe, hanem elavult
     * indoklas.
     *
     * MINDEN ALLITAS MELLETT OTT A BELSOS KONTROLL. Enelkul a szuro akkor is
     * zold lenne, ha mindenkitol mindent elvenne -- es egy ures valaszto nem
     * szigorubb felulet, hanem elromlott.
     */
    describe("A három választó szűkül a kérővel", () => {
      it("GET service/assets/owners: a szállító a sajátját látja, a vevő egyet sem", async () => {
        const forInternal = await assets.owners(
          new AssetOwnersQueryDto(),
          asInternal,
        );
        const internalIds = forInternal.items.map((item) => item.id);
        assert.ok(
          internalIds.includes(supplierA) && internalIds.includes(supplierB),
          "kontroll: a belsős kérő MINDKÉT partnert látja",
        );

        const forSupplier = await assets.owners(
          new AssetOwnersQueryDto(),
          asSupplierA,
        );
        assert.deepEqual(
          forSupplier.items.map((item) => item.id),
          [supplierA],
        );

        // A vevo-hatokoru kero szamara egyetlen szerviz partner sem a sajatja.
        const forCustomer = await assets.owners(
          new AssetOwnersQueryDto(),
          asCustomerA,
        );
        assert.deepEqual(forCustomer.items, []);
      });

      /**
       * A `keep` AG A MASODIK UT, ES SZANDEKOSAN MEGKERULI A SZURESt: egy MAR
       * ROGZITETT eszkoz tulajdonosa a szerkesztoben akkor is latszodjon, ha ma
       * nem valaszthato. Belsos keronel helyes; partner-oldalinal a
       * legszelesebb kaput nyitna. Merve a javitas elott: egy TOROLT, inaktiv,
       * nem is szerviz-jelolt partner neve, kodja es teljes postai cime jott
       * vissza egy tetszoleges azonositora.
       */
      it("GET service/assets/owners: a keep-ág sem ad ki idegen partnert", async () => {
        const keep = (id: string) =>
          Object.assign(new AssetOwnersQueryDto(), {
            ownerType: "SUPPLIER" as const,
            ownerId: id,
          });

        const forInternal = await assets.owners(
          keep(retiredSupplier),
          asInternal,
        );
        assert.ok(
          forInternal.items.some((item) => item.id === retiredSupplier),
          "kontroll: a keep-ág belsős kérőnél BEHOZZA a törölt partnert",
        );

        const forSupplier = await assets.owners(
          keep(retiredSupplier),
          asSupplierA,
        );
        assert.equal(
          forSupplier.items.some((item) => item.id === retiredSupplier),
          false,
        );

        // A masik, MA IS valaszthato partner sem jon be a keep-agon.
        const foreign = await assets.owners(keep(supplierB), asSupplierA);
        assert.equal(
          foreign.items.some((item) => item.id === supplierB),
          false,
        );
      });

      it("GET worksheets/selectable-partners: mindenki csak a sajátját látja", async () => {
        const forInternal = await worksheets.selectablePartners(asInternal);
        const internalNames = forInternal.items.map((item) => item.name);
        assert.ok(
          internalNames.includes(`${shared} Partner A`) &&
            internalNames.includes(`${shared} Partner B`),
          "kontroll: a belsős kérő MINDKÉT partnert látja",
        );

        const forSupplier = await worksheets.selectablePartners(asSupplierA);
        assert.deepEqual(
          forSupplier.items.map((item) => item.name),
          [`${shared} Partner A`],
        );
        assert.equal(
          JSON.stringify(forSupplier).includes(`${shared} Partner B`),
          false,
        );
      });

      /**
       * EZ A HARMADIK MAS TENGELY, ES EZERT VAN KULON ALLITASA.
       *
       * A masik ket valasztonal a kerdes az, hogy latja-e a kero az IDEGEN
       * PARTNERT. Itt nem partner-adat megy ki, hanem a MI kollegaink neve ES
       * beosztasa -- szemelyes adat, ami nem a partnerre tartozik. A "nem latja
       * az idegen partnert" allitas ezt NEM fedne le.
       *
       * Hogy egy partner-oldali fiok oszthat-e egyaltalan munkat, ma nincs
       * eldontve; amig nincs, az ures lista a helyes atmenet.
       */
      it("GET worksheets/assignable-users: a partner egyetlen kollégánk nevét sem kapja meg", async () => {
        const forInternal = await worksheets.assignableUsers(asInternal);
        assert.ok(
          forInternal.items.some((item) => item.name === "Belsős kolléga"),
          "kontroll: a belsős kérő megkapja a kiosztható kollégákat",
        );

        for (const caller of [asCustomerA, asSupplierA]) {
          const forPartner = await worksheets.assignableUsers(caller);
          assert.deepEqual(forPartner.items, []);
          assert.equal(
            JSON.stringify(forPartner).includes("Belsős kolléga"),
            false,
          );
        }
      });
    });

    describe("GET /suppliers", () => {
      it("a szállító CSAK a saját sorát látja", async () => {
        const forSupplier = await suppliers.list(
          supplierQuery({ search: shared }),
          asSupplierA,
        );
        assert.deepEqual(
          forSupplier.items.map((item) => item.id),
          [supplierA],
        );
        assert.equal(forSupplier.pagination.totalItems, 1);
      });

      /**
       * A KERESZT-ESET, ES EZ NEM UGYANAZ, MINT A SZUKITES. A vevo-hatokoru kero
       * a szallitok tablajan URES halmazt kap, nem szuretlent: egy `{}` feltetel
       * itt a TELJES partnerlistat adna vissza.
       */
      it("a vevő-hatókörű kérő egyetlen szállítót sem lát", async () => {
        const forCustomer = await suppliers.list(
          supplierQuery({ search: shared }),
          asCustomerA,
        );
        assert.deepEqual(forCustomer.items, []);
        assert.equal(forCustomer.pagination.totalItems, 0);
      });
    });

    describe("GET /suppliers/:id és /:id/units", () => {
      it("az idegen partner adatlapja 404", async () => {
        assert.equal(
          (await suppliers.detail(supplierA, asSupplierA)).id,
          supplierA,
        );
        await assert.rejects(
          () => suppliers.detail(supplierB, asSupplierA),
          NotFoundException,
        );
      });

      /**
       * Itt nincs betoltott sor: maga az utvonal-parameter a tulajdonos.
       *
       * A KONTROLL ELOSZOR FUT, es nem udvariassagbol. A `units` vegpont tukor
       * nelkul is ures listat ad, tehat egy onallo "ures a valasz" allitas
       * akkor is zold lenne, ha az ellenorzest kivennenk. A sajat alegyseg
       * megjelenese bizonyitja, hogy ez az ut EGYALTALAN tud sort visszaadni.
       */
      it("a saját alegység látszik, az idegené nem", async () => {
        /**
         * A `units()` a TUKOR VEVO OSSZES helyszinet adja vissza (lasd
         * `suppliers.repository.ts:units`), nem csak azt, amin eszkoz all --
         * a `unitOfSupplierAOther` UGYANAHHOZ a tukorhoz tartozik, mint
         * `unitOfSupplierA` (mindketto `mirrorA.id` alatt), tehat MINDKETTO
         * a "sajat" listaban all. Ez a helyes viselkedes: a lista a partner
         * helyszin-fajat adja, nem az eszkoz-erintettseget.
         */
        const own = await suppliers.units(supplierA, asSupplierA);
        assert.deepEqual(
          own.items.map((item) => item.id).sort(),
          [unitOfSupplierA, unitOfSupplierAOther].sort(),
        );

        const foreign = await suppliers.units(supplierB, asSupplierA);
        assert.deepEqual(foreign, { items: [] });
        assert.ok(
          unitOfSupplierB.length > 0,
          "a mércéhez kell egy létező idegen alegység",
        );
      });

      /**
       * KARTYA 227a2137: a vevo-sorhoz nem kotott partner ures listaja nem "meg nincs helyszin".
       * A belso felhasznalo (hatokoron belul) az okot is megkapja; egy idegen partner-felhasznalo
       * ugyanerre a partnerre csupasz ures listat kap, ok nelkul -- a letezes nem szivaroghat ki.
       */
      it("a vevő-sorhoz nem kötött partner: belül az ok, kívülről csupasz üres lista", async () => {
        const unlinked = await prisma.supplier.create({
          data: {
            code: `${TEST_SUPPLIER_PREFIX}${suffix}-N`,
            name: `PS-INT nem kötött partner ${suffix}`,
            isService: true,
          },
        });
        assert.equal(unlinked.customerId, null, "a mérce: nincs vevő-sor");
        assert.deepEqual(await suppliers.units(unlinked.id, asInternal), {
          items: [],
          reason: "SUPPLIER_NOT_LINKED",
        });
        assert.deepEqual(await suppliers.units(unlinked.id, asSupplierA), {
          items: [],
        });
      });
    });
  },
);
