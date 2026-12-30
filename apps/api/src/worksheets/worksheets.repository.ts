import { assignedUnitIdsFor } from "../service-jobs/assigned-units.query.js";
import { serviceJobVisibilityWhere } from "../service-jobs/service-job-visibility.js";
import { advanceAssetMaintenance } from "../service-assets/asset-maintenance-advance.js";
import {
  worksheetUnitAllowed,
  worksheetUnitWhere,
} from "./worksheet-unit-scope.js";
import { advanceTicketOnFirstLine } from "./first-line-ticket-step.js";
import {
  AutoTicketLost,
  autoTicketDecision,
  openTicketForWorksheet,
} from "./worksheet-auto-ticket.js";
import {
  rowBelongsToScope,
  scopeOwnWhereForAndBranch,
  scopeWhereForAndBranch,
  type PartnerScope,
} from "../auth/partner-scope.util.js";
import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import { listOrderBy } from "../common/list-sort.js";
import { assetsOutsideDepartment } from "../common/assets-in-department.js";
import { unitPathFor, unitPathsFor } from "../common/unit-path-lookup.js";
import { sumDocumentBytesInUse } from "../documents/document-bytes-in-use.js";
import {
  personDisplayName,
  personLegalName,
  type WorksheetAssignableUserListResponse,
  type WorksheetSelectablePartnerListResponse,
  type WorksheetDepartmentListResponse,
  type WorksheetDepartmentSummary,
  type WorksheetListResponse,
  type WorksheetPhotoPhase,
  type WorksheetVersionStatus,
} from "@acropora/types";

import {
  assertPartnerCodeNeverNumbered,
  assertPartnerCodeUnlocked,
} from "../suppliers/partner-code-numbers.js";
import { isPrismaUniqueConstraintViolation } from "../common/prisma-error.util.js";
import { assertPartnerCodeFreeForCustomer } from "../suppliers/suppliers.repository.js";
import type {
  CreateWorksheetDepartmentDto,
  WorksheetListQueryDto,
} from "./dto/worksheet.dto.js";
import { amendRefusal } from "./worksheet-amendment.js";
import { sumWorksheetAmounts } from "./worksheet-amounts.js";
import { assignableUserWhere } from "../common/service-assignment.js";
import type {
  NormalizedWorksheetContent,
  NormalizedWorksheetLine,
} from "./worksheet-content.js";
import { hiddenRowsWhere } from "../common/hidden-rows.js";
import type { WorksheetSignerSource } from "./worksheet-signer.js";
import { WORKSHEET_LIST_SORT } from "./worksheet-list-sort.js";
import { signedSheetTypeFor } from "./worksheet-signed-sheet.js";
import { attachableWorksheetFilters } from "./attachable-worksheets.js";
import {
  worksheetCloseBlocker,
  type WorksheetCloseBlocker,
} from "./worksheet-close-blockers.js";
import { buildWorksheetNumber, worksheetYear } from "./worksheet-number.js";
import {
  requireClosedSheetLabel,
  signedSheetFileName,
  worksheetSheetDocument,
} from "./worksheet-sheet-document.js";
import {
  entriesUpToClose,
  worksheetSheetInput,
} from "./worksheet-sheet-mapping.js";
import { worksheetCreatedRange } from "./worksheet-created-range.js";
import { worksheetJobKindWhere } from "./worksheet-job-kind-filter.js";
import {
  archiveOfIssuedSheet,
  sheetToRegenerate,
  type RegenerateIssuedSheetResult,
} from "./worksheet-sheet-regeneration.js";
import {
  entryAuthorName,
  sheetAssigneeNames,
  toWorksheetDetail,
  type WorksheetHandover,
  toWorksheetListItem,
  WORKSHEET_DOCUMENT_SUMMARY_SELECT,
  worksheetDetailInclude,
  worksheetSummaryInclude,
  type WorksheetDetailRow,
  type WorksheetLineWriteResult,
} from "./worksheets.types.js";

/** A feltételes csere elvesztése (közben más cserélt): a kivétel visszagörgeti az archív sort is, a hívó `CONFLICT`-ot kap. */
class SheetReplaceLost extends Error {}

/**
 * A lezárás kudarcai. A `NOT_FOUND` az egyetlen, ami NEM a feltétel-listából
 * jön: azt a lekérdezés dönti el, nem a szabály. A többi egy forrásból
 * származik (`worksheet-close-blockers.ts`), hogy egy új feltétel felvétele
 * ott is, itt is egyetlen helyen jelenjen meg.
 */
export type WorksheetCloseFailure = "NOT_FOUND" | WorksheetCloseBlocker;

export type WorksheetCloseResult =
  { ok: true } | { ok: false; reason: WorksheetCloseFailure };

export type WorksheetAmendResult =
  | { ok: true; version: number }
  | {
      ok: false;
      reason: "NOT_FOUND" | "NOT_CLOSED" | "SIGNED" | "CONCURRENT_VERSION";
    };

/** Az aláíráskor vagy kiküldéskor automatikusan nyitott jegy (`worksheet-auto-ticket.ts`), vagy `null`. */
export type AutoOpenedTicket = { id: string; jobNumber: string } | null;

export type WorksheetSignResult =
  | {
      ok: true;
      autoTicket: AutoOpenedTicket;
      /**
       * A KARBANTARTÁSI (KT) LAP, AMIHEZ A LAP HIVATKOZÁSSAL KÖTÖTT, ha van ilyen (és csak akkor van a kulcs). Az ilyen lap
       * jegy nélkül íródik alá (Balázs, 2026-11-18, kártya e2651523: a karbantartási lap munkalapként él, KT sorozat, hibajegy
       * NÉLKÜL), ezért az aláírás értesítése nem a lap jegyének, hanem a KT feladatnak a nyitójához megy.
       */
      maintenanceJobId?: string;
    }
  | {
      ok: false;
      /**
       * A `NOT_SENT` 2026-09-21-en kerult fel, es NEM a `NOT_AWAITING_SIGNATURE`
       * finomitasa: KET KULONBOZO allapotrol szol, es MAS a teendo.
       *
       *   NOT_AWAITING_SIGNATURE   a lap meg piszkozat, vagy mar dontottek rola
       *   NOT_SENT                 a lap KI VAN ALLITVA, de senkinek nem kuldtuk
       *                            ki alairasra
       *
       * Amig csak az elso letezett, a lezaras MAGA tette alairhatova a lapot --
       * es a portalon MINDEN lezart lap alairhatonak latszott.
       */
      /** `NO_TICKET`: a lapnak nincs jegye, és ezen az úton nem nyílhat (a partner útja). A KT-hoz kötött lap jegy nélkül is aláírható. */
      reason: "NOT_FOUND" | "NOT_AWAITING_SIGNATURE" | "NOT_SENT" | "NO_TICKET";
    };

/**
 * A KIKULDES EREDMENYE. A `SIGNER_NOT_IN_PARTNER` ugyanazt a hatart orzi, amit
 * az alairasnal a valasztott alairo ellenorzese: a cimzett a lap partnerenek
 * nyilvantartott munkatarsa legyen, kulonben a lap tetejere egy idegen ember
 * neve kerulne.
 */
export type WorksheetSendForSignatureResult =
  | {
      ok: true;
      signerName: string;
      signerEmail: string;
      autoTicket: AutoOpenedTicket;
    }
  | {
      ok: false;
      reason: "NOT_FOUND" | "NOT_AWAITING_SIGNATURE" | "SIGNER_NOT_IN_PARTNER";
    };

/**
 * AZ AUTOMATIKUS JEGY ÚJRAPRÓBÁJA. Két ütközés ad újrapróbát, és mindkettő a tranzakció visszagörgetésével jár: egy
 * egyidejű jegynyitás ugyanarra a számra (egyedi index), és egy közben kézzel csatolt jegy (`AutoTicketLost`). A
 * második próba a már meglévő jegyet látja, és nem nyit újat. Más hiba nem nyelődik el.
 */
async function withAutoTicketRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const retriable =
        error instanceof AutoTicketLost ||
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002" &&
          isPrismaUniqueConstraintViolation(error, "jobNumber"));
      if (!retriable || attempt >= 3) throw error;
    }
  }
}

type TransactionClient = Prisma.TransactionClient;

/**
 * A NEGYEDIK ÍRÁSI ÚT UGYANARRA AZ OSZLOPRA, és eddig egyedül ez nem
 * ellenőrzött semmit. A partner képernyő két útja (létrehozás, szerkesztés)
 * mindkét táblát megnézi; itt az adatbázis egyedi indexe volt az egyetlen fék,
 * az pedig csak a VEVŐ oldalt fogja meg.
 *
 * AMI ÍGY ÁTMENT (mérve 2026-08-27, main @ e8580d5): olyan kód, amit egy TÜKÖR
 * NÉLKÜLI szállító-sor visel. Kód tükör nélkül akkor létezik, ha a partner nem
 * szerviz partner, de van kódja -- a webes űrlap ezt nem engedi, közvetlen
 * API-hívás igen. Ilyenkor sem az index, sem más nem szólt, és a hiba KÉSŐBB
 * jött elő, rossz helyen: a szállító következő mentése bukott el egy olyan
 * üzenettel, ami a VEVŐ nevét mondta arra a kódra, amit a szállító régóta
 * visel.
 *
 * KÜLÖN FÜGGVÉNY, NEM A METÓDUS TÖRZSE, és ennek a teszt az oka: a metódus a
 * `$transaction` mögött ül, tehát a HÍVÁS meglétét egységteszt nem tudná
 * őrizni, és EGY ŐRZŐ, AMI NEM TUD LEFUTNI, NEM ŐRZŐ. Így viszont az őrző
 * pontosan arra vált pirosra, amitől félünk -- ha valaki kiveszi az
 * ellenőrzést, a teszt megbukik, nem csak akkor, ha az ellenőrző függvény maga
 * romlik el. Ha ezt a függvényt valaha visszaolvasztanád a metódusba, ezzel a
 * mondattal együtt veszne el a garancia.
 */
export async function writePartnerCode(
  transaction: TransactionClient,
  customerId: string,
  partnerCode: string,
) {
  // A TÜKÖR-SORT NEM LEHET INNEN ÍRNI, és ez nem óvatosság, hanem tulajdonjog:
  // a tükör vevő-sor kódja SZÁRMAZTATOTT érték, a forrása a szállító sora, és a
  // `syncWorksheetMirror` minden mentésnél visszaírja. Egy származtatott érték
  // közvetlen írása nem csak elveszik: a visszaírásig HAT is, és mérve a
  // munkalapszám ebből a kódból épülne, tehát a közbenső ablakban rossz számot
  // adhat. Ezért elutasítás, nem "majd úgyis felülíródik".
  //
  // Az üzenet megmondja, HOL kell beállítani. Enélkül a hívó azt hiszi, hogy ő
  // hibázott, pedig csak rossz ajtón kopogott.
  //
  // ELSŐKÉNT fut, a kód vizsgálata előtt: egy tükör-sort akkor sem innen kell
  // írni, ha a kód történetesen szabad lenne.
  const mirrorOf = await transaction.supplier.findFirst({
    where: { customerId },
    select: { name: true },
  });
  if (mirrorOf) throw new Error(`PARTNER_CODE_MIRROR_ROW:${mirrorOf.name}`);

  // A HÁROM ELLENŐRZÉS SORRENDJE SZÁMÍT: előbb az, amit a kód ELHAGY, aztán az,
  // amibe ÉRKEZIK. Aki egy elhasznált kódot akar frissre cserélni, azt kapja
  // válaszul, hogy a RÉGI zárolt, nem azt, hogy az új szabad.
  //
  // Mind a három csak akkor fut, ha a kód tényleg változik: aki a saját, már
  // számot adott kódját tartja meg, annak egy telefonszám-javítás miatt nem
  // szabad elakadnia.
  const existing = await transaction.customer.findUniqueOrThrow({
    where: { id: customerId },
    select: { worksheetPartnerCode: true },
  });
  if (existing.worksheetPartnerCode !== partnerCode) {
    if (existing.worksheetPartnerCode)
      await assertPartnerCodeUnlocked(
        transaction,
        existing.worksheetPartnerCode,
      );
    await assertPartnerCodeFreeForCustomer(
      transaction,
      partnerCode,
      customerId,
    );
    await assertPartnerCodeNeverNumbered(transaction, partnerCode);
  }

  return transaction.customer.update({
    where: { id: customerId },
    data: { worksheetPartnerCode: partnerCode },
    select: {
      id: true,
      customerNumber: true,
      displayName: true,
      worksheetPartnerCode: true,
    },
  });
}

/**
 * Az alegység neve nem a beküldött tartalomból jön, hanem a munkalap
 * alegységéből, a kiírás pillanatában. Így a lapon látható egység és a szám
 * első tagja ugyanaz a sor, egy későbbi átnevezés viszont nem írja át
 * visszamenőleg a már lezárt verziót.
 */
function versionContentData(
  content: NormalizedWorksheetContent,
  unitName: string,
) {
  return {
    subject: content.subject,
    unitName,
    description: content.description,
    issueDate: content.issueDate,
    fulfillmentDate: content.fulfillmentDate,
    dueDate: content.dueDate,
    netAmount: content.totals.netAmount,
    vatAmount: content.totals.vatAmount,
    grossAmount: content.totals.grossAmount,
  };
}

function lineData(content: NormalizedWorksheetContent, versionId: string) {
  return content.lines.map((line) => ({
    worksheetVersionId: versionId,
    position: line.position,
    description: line.description,
    detail: line.detail,
    assetId: line.assetId,
    quantity: line.quantity,
    unit: line.unit,
    kind: line.kind,
    workerCount: line.workerCount,
    unitNet: line.unitNet,
    vatRatePercent: line.vatRatePercent,
    netAmount: line.netAmount,
    vatAmount: line.vatAmount,
    grossAmount: line.grossAmount,
  }));
}

/**
 * A MUNKALAP-LISTA KET `where`-JE, EGY HIVASBOL.
 *
 * A lista es az allapot-szamlalo UGYANITT szuletik, tehat a jogosultsagi ag nem
 * tud CSAK az egyikbol kimaradni. A `PartnerScope` itt LATHATOSAGI hatar (ki
 * latja egyaltalan a sort), nem a felhasznalo szukitese -- a szamlalo ezert
 * megkapja. Elhagyva a csempek idegen partner lapjait szamolnak meg.
 */
export function worksheetListWheres(
  scope: PartnerScope,
  /**
   * A HIVOHOZ RENDELT HELYSZINEK. KOTELEZO, ES NEM `?`-OS.
   *
   * Balazs, 2026-09-22 07:46:59 UTC: egy partner-felhasznalo CSAK a hozza
   * rendelt helyszinek dolgait lassa. Ha ez elhagyhato lenne, egy kifelejtett
   * hivohely CSENDBEN a regi, tagabb viselkedest tartana meg; igy FORDITASI
   * HIBA lesz belole.
   *
   * AZ URES LISTA ERVENYES ERTEK, ES "SEMMIT" JELENT, nem "nem szurunk" --
   * ugyanaz a dontes, mint a hibajegyeknel es az eszkozoknel.
   */
  assignedUnitIds: readonly string[],
  userWhereWithoutStatus: Prisma.WorksheetWhereInput,
  statusWhere: Prisma.WorksheetWhereInput,
  includeHidden?: boolean,
  /**
   * LATHAT-E EGYALTALAN REJTETT SORT. A `SERVICE_HIDE` jog megletet a hivo
   * adja at TENYKENT; a DONTES (hatokor ES jog egyutt) a `hiddenRowsWhere`-ben
   * marad. Alapertelmezese `false`: aki elfelejti atadni, KEVESEBBET lat, nem
   * tobbet -- a nema irany a szigorubb.
   */
  mayHide = false,
): { list: Prisma.WorksheetWhereInput; counts: Prisma.WorksheetWhereInput } {
  /**
   * A REJTES SZURJE `AND` AGKENT, UGYANOTT, AHOL A HATOKOR -- ES UGYANABBOL A
   * HIVASBOL, MINT A SZAMLALOE.
   *
   * Ha csak a listaba kerulne bele, a csempek a rejtett lapokat is megszamolnak:
   * a lista ures maradna, a szam mellette pedig nem nulla. Az a fajta elteres,
   * amit a felhasznalo hibanak lat, es amirol nem tudja megmondani, melyik
   * oldal hazudik.
   */
  const hidden = hiddenRowsWhere(scope, includeHidden, mayHide);

  /**
   * A HELYSZIN-TENGELY KULON AG, ES SZANDEKOSAN NEM A `scopeWhereForAndBranch`
   * BELSEJEBEN.
   *
   * Az a fuggveny KOZOS: a hibajegyek, a partnerek es a munkalapok is hivjak,
   * es tobbsegukhoz a helyszin fogalma nem is tartozik. Ha a szukites oda
   * kerulne, egy ELTERO jelentesu valtozas hatna minden hivojara -- pontosan az
   * a "egy szabaly ket helyen" alak, amit a repo tobb orzoje is tilt.
   *
   * A BELSOS HIVO VALTOZATLAN: ott a hatokor `{}`, es ez az ag sem sul el.
   */
  /*
    CSAK A VEVO-HATOKOR SZUKUL, ES EZ SZANDEKOS -- UGYANAZ A DONTES, MINT AZ
    ESZKOZ OLDALAN (`assetVisibilityForAndBranch`).

    A szallitoi hatokort azert nem szukitem, mert MA NULLA ilyen felhasznalo
    letezik (acrobot merese, 2026-09-22), tehat nincs hozza pozitiv kontroll:
    egy szukites ott olyan allitast rogzitene helyesnek, amit senki nem tud
    megcafolni. A nulla egy PILLANAT, nem allapot -- ha keletkezik ilyen fiok,
    ez a dontes ujramerendo.

    ES A KET OLDALNAK EGYEZNIE KELL: ha a munkalap szukitene a szallitot es az
    eszkoz nem, ugyanaz a felhasznalo ket felulet kozott mast latna, es a
    kulonbsegre semmilyen szabaly nem mutatna ra.
  */
  // a szabály egy helyen áll, a részletes nézet is ezt olvassa (`worksheet-unit-scope.ts`, kártya 5f4af2aa)
  const egysegTengely = worksheetUnitWhere(scope, assignedUnitIds);

  return {
    list: {
      AND: [
        scopeWhereForAndBranch(scope),
        egysegTengely,
        hidden,
        { ...userWhereWithoutStatus, ...statusWhere },
      ],
    },
    counts: {
      AND: [
        scopeWhereForAndBranch(scope),
        egysegTengely,
        hidden,
        userWhereWithoutStatus,
      ],
    },
  };
}

/**
 * A SZAMLALO KIINDULOPONTJA: MINDEN ALLAPOT NULLAN.
 *
 * `Record<WorksheetVersionStatus, 0>` alakban KET dolgot csinal: a nullas
 * allapot is bekerul a valaszba (a csoportositas csak a letezo sorokat adja,
 * es a hianyzo kulcs a kliensen ugy nez ki, mint a nulla), ES egy UJ allapot
 * ide is kell, kulonben a forditas all meg, nev szerint.
 */
const ZERO_PER_WORKSHEET_STATUS: Record<WorksheetVersionStatus, 0> = {
  DRAFT: 0,
  AWAITING_SIGNATURE: 0,
  SIGNED: 0,
  REJECTED: 0,
};

@Injectable()
export class WorksheetsRepository extends Repository {
  /**
   * A REJTES BEALLITASA -- ES A VISSZAVONAS UGYANEZ, `null`-lal.
   *
   * EGY METODUS KET IRANYRA, es ez nem rovidites: a ket muvelet ugyanazt a ket
   * mezot irja, es ket masolatban az egyik elobb-utobb elfelejtene torolni a
   * `hiddenById` erteket. Egy rejtett lap, amin egy REGI rejto neve all, a
   * kovetkezo olvasonak tenynek latszik.
   *
   * A VISSZAVONAS MIND A KET MEZOT NULLAZZA. A "ki rejtette el utoljara"
   * kerdes nem ezen a soron lakik: erre a naplo valaszol, nem egy mezo, ami
   * mar nem all fenn.
   */
  async setHidden(
    id: string,
    hiddenAt: Date | null,
    hiddenById: string | null,
  ): Promise<void> {
    await this.database.worksheet.update({
      where: { id },
      data: { hiddenAt, hiddenById: hiddenAt ? hiddenById : null },
    });
  }

  /**
   * AZ ATADAS IRASA. A KET MEZO EGYUTT MOZDUL, es ezt a TIPUS tartja, nem egy
   * futasideju feltetel: a `WorksheetHandover` ket alakja kozul az egyik nevet
   * ES datumot hoz, a masik egyiket sem. Fel-kitoltott allapot nem all elo.
   */
  async setHandedOver(id: string, handover: WorksheetHandover): Promise<void> {
    await this.database.worksheet.update({
      where: { id },
      data: handover.handedOver
        ? { handedOverAt: handover.at, handedOverById: handover.byUserId }
        : { handedOverAt: null, handedOverById: null },
    });
  }

  constructor() {
    super(prisma);
  }

  customer(id: string) {
    return this.database.customer.findUnique({
      where: { id },
      select: {
        id: true,
        customerNumber: true,
        displayName: true,
        worksheetPartnerCode: true,
        isActive: true,
      },
    });
  }

  /**
   * Tranzakcióban, mert az ellenőrzés és az írás csak együtt ér valamit: két
   * párhuzamos hívás között a kiolvasott állapot elavul. Maga a döntés a
   * `writePartnerCode` függvényben áll, hogy tesztelhető legyen -- lásd ott.
   */
  async setPartnerCode(customerId: string, partnerCode: string) {
    return this.database.$transaction((transaction) =>
      writePartnerCode(transaction, customerId, partnerCode),
    );
  }

  async departments(
    customerId: string,
    scope: PartnerScope,
    assignedUnitIds: readonly string[],
  ): Promise<WorksheetDepartmentListResponse> {
    /**
     * A HELYSZIN-LISTA IS A KIOSZTOTT HELYSZINEKRE SZUKUL (Balazs dontese,
     * 2026-09-22): "idegen helyszinre nem is tud jegyet nyitni".
     *
     * A SZUKITES CSAK A VEVO-HATOKORRE SZOL, ugyanabban az alakban, ahogy a
     * lista- es adatlap-szurok -- es ez nem stilus, hanem mukodes: a BELSOS
     * felhasznalok NULLA hozzarendelessel dolgoznak (elesben merve: mind a hat
     * belsos fioknak nulla, a ket partner-fioknak negy es harom). Ha ra is
     * vonatkozna, a sajat szerelonk URES valasztot kapna.
     *
     * ES EGY KOVETKEZMENY, AMI A FELULETEN LATSZIK: a valaszto a `parentId`
     * mezobol epit fat, a gyokertol lefele. Egy kiosztott helyszin szuloje
     * ettol a szukitestol kimaradhat a valaszbol -- a felulet ezert az
     * "arva" sorokat is felso szinten rajzolja (`orderedDepartments`).
     */
    const egysegSzukites =
      scope.kind === "customer" ? { id: { in: [...assignedUnitIds] } } : {};
    // Laposan, a fat a hivo epiti a parentId mezobol -- ugyanaz az alak, mint a
    // partner menu oldalan (SuppliersRepository.units).
    const items = await this.database.worksheetDepartment.findMany({
      where: { customerId, ...egysegSzukites },
      select: {
        id: true,
        parentId: true,
        code: true,
        name: true,
        isActive: true,
      },
      orderBy: [{ parentId: "asc" }, { code: "asc" }],
    });
    return { items };
  }

  /**
   * A MASODIK AJTO UGYANARRA A TABLARA. A partner menu oldalan
   * `SuppliersRepository.createUnit` ir ide, innen pedig a munkalap-kepernyo.
   * A ket ut szandekosan kulon all (ott partner-, itt vevo-azonositobol
   * indul), de amit ENGEDNEK, annak egyeznie kell -- kulonben az egyik ajton
   * be lehet vinni olyat, amit a masik tilt.
   */
  async createDepartment(
    customerId: string,
    input: CreateWorksheetDepartmentDto,
  ): Promise<WorksheetDepartmentSummary> {
    // A szulo ugyanahhoz a vevohoz tartozzon: az idegen kulcs csak a letezest
    // nezi, a tulajdonost nem.
    const parentId = input.parentId?.trim() || null;
    if (parentId) {
      const parent = await this.database.worksheetDepartment.findFirst({
        where: { id: parentId, customerId },
        select: { id: true },
      });
      if (!parent) throw new Error("WORKSHEET_DEPARTMENT_PARENT_NOT_FOUND");
    }

    return this.database.worksheetDepartment.create({
      data: {
        customerId,
        parentId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
      },
      select: {
        id: true,
        parentId: true,
        code: true,
        name: true,
        isActive: true,
      },
    });
  }

  department(id: string) {
    return this.database.worksheetDepartment.findUnique({
      where: { id },
      select: { id: true, customerId: true, code: true, isActive: true },
    });
  }

  /**
   * Four conditions, and the middle two are the point.
   *
   * A partner with no code could be picked, worked on, and then refuse to
   * close: the close path still requires the abbreviation, even though the
   * number stopped carrying it. The technician would be standing in front of
   * the customer when that came out, and it is not something they can fix. So
   * the pressure sits here, on the list, where the gap is visible to whoever
   * can close it.
   *
   * Why it is still required once the number does not contain it: the
   * abbreviation is a uniqueness key across two tables, and filling it in
   * later is a one-off step. A key supplied after the fact is not the same as
   * a field filled in later -- by then a worksheet may already point at the
   * partner, and "which partner carries this abbreviation" turns ambiguous in
   * retrospect. The condition is an ORDER rather than a restriction: the
   * partner is finished first, then it can have sheets.
   *
   * This is the FIRST of two gates on the same condition. The second sits in
   * the close path and catches what got here by another route -- old data, a
   * manual edit, a later import that does not write through this picker. They
   * are not copies of each other, and neither should be removed as a
   * duplicate.
   *
   * A partner with no mirror row has no worksheets to belong to. It cannot
   * happen for a service partner saved through the partner screen, which
   * creates the row, but a list that assumes its own invariants is how a
   * missing row turns into a crash instead of an absence.
   */
  static selectablePartnerWhere(): Prisma.SupplierWhereInput {
    return {
      isService: true,
      isActive: true,
      // Törölt partnerre új lapot nyitni azt jelentené, hogy a törlés nem
      // történt meg. A régi lapjain a neve továbbra is ott van.
      deletedAt: null,
      worksheetPartnerCode: { not: null },
      customerId: { not: null },
    };
  }

  /**
   * A VALASZTO IS SZUKUL A KEROVEL, es ez nem uj dontes, hanem a meglevo
   * alkalmazasa: a partner-oldali kero nem lathatja MAS partner nevet.
   *
   * A spec (C) csoportja azert hagyta szuretlenul a valasztokat, mert BELSOS
   * keroket felteteleztek -- az erv nem hamis, csak a HATOKORE mas, es 2026-08-31
   * merve kiderult, hogy partner-oldali kero is eleri (a `VIEWER` szerep viszi a
   * `SERVICE_VIEW` jogot).
   *
   * URES LISTA HELYETT SZURT LISTA. Egy valaszto azert letezik, hogy a
   * hasznaloja ki tudjon valasztani valamit, amit szabad neki; egy ures lista
   * ott, ahol egy elem jogos, nem szigorubb, hanem ELROMLOTT felulet -- es a
   * kovetkezo ember a hibas felulet miatt veszi ki a szurot.
   */
  async selectablePartners(
    scope: PartnerScope,
  ): Promise<WorksheetSelectablePartnerListResponse> {
    const rows = await this.database.supplier.findMany({
      where: {
        AND: [
          scopeOwnWhereForAndBranch(scope, "supplier"),
          WorksheetsRepository.selectablePartnerWhere(),
        ],
      },
      select: { name: true, worksheetPartnerCode: true, customerId: true },
    });
    const items = rows
      .map((row) => ({
        customerId: row.customerId!,
        name: row.name,
        partnerCode: row.worksheetPartnerCode!,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "hu"));
    return { items };
  }

  /**
   * Akiket felelősnek fel lehet ajánlani. A rendezés a MEGJELENÍTETT néven
   * fut, nem a hivatalos néven: a lista a becenevet mutatja, tehát az
   * adatbázis-oldali `displayName` szerinti sorrend a felületen
   * rendezetlennek látszana.
   */
  /**
   * A PARTNER-OLDALI KERO ITT URES LISTAT KAP, es ez a harom valaszto kozul
   * kifejezetten MASKEPP dol el, mint a masik ketto.
   *
   * A masik kettonel a szures azert szurt lista, mert van olyan sor, ami a
   * keroe. Itt NINCS: a lista a MI kollegaink neve ES beosztasa, ami szemelyes
   * adat, es nem a partnerre tartozik. Hogy egy partner-oldali fiok
   * oszthat-e egyaltalan munkat -- es ha igen, kinek --, az ma nincs eldontve;
   * amig nincs, az ures lista a helyes atmenet, mert a ket irany kara
   * aszimmetrikus: egy hianyzo valaszto panaszt szul, egy kereetlen viszont
   * szemelyes adatot ad ki.
   */
  async assignableUsers(
    scope: PartnerScope,
  ): Promise<WorksheetAssignableUserListResponse> {
    if (scope.kind !== "internal") return { items: [] };
    const rows = await this.database.user.findMany({
      where: assignableUserWhere(),
      select: { id: true, displayName: true, nickname: true, role: true },
    });
    const items = rows
      .map((row) => ({
        id: row.id,
        name: personDisplayName(row),
        role: row.role,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "hu"));
    return { items };
  }

  /** A megadottak közül azok, akik ma tényleg kioszthatók. */
  /**
   * A MÁR RAJTA LÉVŐ FELELŐSÖK (a jelenlegi sorok azonosítói): a mentés ezeket NEM kérdőjelezi meg újra. Egy gépi fiók
   * (`isServiceAccount`) ma már nem osztható újra, de a rá korábban kiosztott sor megmarad, és nem akadályozza a többi felelős mentését.
   */
  async currentAssigneeIds(id: string): Promise<Set<string>> {
    const rows = await this.database.worksheetAssignee.findMany({
      where: { worksheetId: id },
      select: { userId: true },
    });
    return new Set(rows.map((row) => row.userId));
  }

  async assignableUserIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.database.user.findMany({
      where: { id: { in: [...ids] }, ...assignableUserWhere() },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /**
   * A lap felelőseinek beállítása. A beküldött lista a teljes névsor: aki
   * nincs rajta, lekerül.
   *
   * A már fent lévő sorokhoz NEM nyúlunk (`skipDuplicates`), és ez nem
   * takarékosság: az `assignedAt` az egyetlen jel arról, ki KERÜLT ÚJONNAN a
   * lapra. Ha minden mentés újraírná az összes sort, az értesítés ("új
   * munkalapod van") minden szerkesztésnél mindenkinek újra kimenne.
   */
  /**
   * Reports who is NEWLY on the sheet, not merely who is on it.
   *
   * The caller notifies people, and the difference decides whether a
   * technician's phone stays quiet: saving the same sheet twice, or adding a
   * second colleague, must not buzz everyone who was already responsible. The
   * comparison is made inside the transaction, against the rows that were
   * there before this write.
   */
  /**
   * A HIBAJEGY ALA CSATOLHATO MUNKALAPOK.
   *
   * A SZUKITES EGYETLEN FELTETELRE EPUL: nincs mogotte hibajegy. SEMMI MAS.
   *
   * Kezenfekvo volna a friss vagy nyitott lapokra szukiteni, es az pontosan a
   * folyamat felet vagna el. A masodik ut lenyege, hogy a lap MAR REGEN
   * elkeszulhetett - karbantartas kozben derult ki a hiba, a szerelo felvette
   * a lapot, atadta, es a hibajegy csak HETEKKEL kesobb szuletik meg nalunk.
   * Egy "csak a mai piszkozatok" valaszto mellett az a lap soha nem kerulne
   * hibajegy ala, es a felhasznalo nem is ertene, miert nem talalja.
   *
   * Ezert nem szur allapotra, korra es atadottsagra. A LEZART lap is
   * csatolhato: a lezaras a dokumentumrol szol, a csatolas a besorolasrol.
   */
  /**
   * The ticket of a sheet is named to a partner account only if that account can
   * open the ticket itself (card 0f13b8b4); the sheet stays as it is.
   */
  async ticketsSeenBy<T extends { serviceJob?: { id: string } | null }>(
    items: T[],
    scope: PartnerScope,
  ): Promise<T[]> {
    const ids = items.flatMap((item) => item.serviceJob?.id ?? []);
    if (scope.kind === "internal" || ids.length === 0) return items;
    const userId = scope.kind === "customer" ? (scope.userId ?? "") : "";
    const seen = await this.database.serviceJob.findMany({
      where: {
        AND: [
          { id: { in: ids } },
          serviceJobVisibilityWhere({
            scope,
            userId,
            unitIds: userId ? await this.assignedUnitIds(userId) : [],
          }),
        ],
      },
      select: { id: true },
    });
    const open = new Set(seen.map((job) => job.id));
    return items.map((item) =>
      item.serviceJob && !open.has(item.serviceJob.id)
        ? { ...item, serviceJob: null }
        : item,
    );
  }

  async attachableWorksheets(customerId: string, scope: PartnerScope) {
    // the units of the caller, as on the list and the detail; without a user nothing is assigned
    const unitIds =
      scope.kind === "customer" && scope.userId
        ? await this.assignedUnitIds(scope.userId)
        : [];
    const rows = await this.database.worksheet.findMany({
      // A JOGOSULTSAGI SZURO `AND` AGKENT, ahogy a lista is teszi: a
      // felhasznaloi feltetel es a hatokor nem keveredhet egy szintre. A ket
      // felhasznaloi szuro is KULON agkent all: mast jelentenek, es egy
      // celzott rontas igy nev szerint mondja meg, melyik szunt meg.
      where: {
        AND: [
          scopeWhereForAndBranch(scope),
          /**
           * REJTETT LAP NEM CSATOLHATO JEGY ALA, es itt NINCS kapcsolo. Ez nem
           * lista, hanem VALASZTO: aki innen valaszt, egy uj kapcsolatot hoz
           * letre. Egy rejtett lapot ujra elohuzni azzal, hogy egy jegy ala
           * teszik, pont azt a rejtest vonna vissza, amit senki nem kert.
           *
           * A hatokor itt mindig belso is lehetne, megis a kozos fuggveny dont,
           * hogy a szabaly EGY helyen alljon.
           */
          hiddenRowsWhere(scope, false, false),
          worksheetUnitWhere(scope, unitIds),
          ...attachableWorksheetFilters(customerId),
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        number: true,
        createdAt: true,
        handedOverAt: true,
        customer: { select: { displayName: true } },
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { subject: true, status: true },
        },
      },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        // A SZAM CSAK LEZART LAPNAL VAN MEG. A valaszto ettol nem hagyja ki:
        // epp a meg szamozatlan, helyszinen felvett lap az, amiert ez a lista
        // letezik.
        number: row.number,
        subject: row.versions[0]?.subject ?? "",
        status: row.versions[0]?.status ?? null,
        customerName: row.customer.displayName,
        createdAt: row.createdAt.toISOString(),
        handedOverAt: row.handedOverAt?.toISOString() ?? null,
      })),
    };
  }

  /**
   * A LAP ESZKOZEI, TELJES LISTAKENT.
   *
   * A MAR FENT LEVO SOROKHOZ NEM NYULUNK (`skipDuplicates`), es ez nem
   * takarekossag: a `createdAt` az egyetlen jel arrol, MIKOR kerult egy eszkoz
   * a lapra, es a felulet ki is irja. Ha minden mentes ujrairna az osszes sort,
   * egy honapja rajta allo eszkoz "ma csatoltnak" latszana.
   *
   * URES LISTA MINDET LEVESZI -- a `notIn` ilyenkor elmarad --, es ez kimondott
   * szandek, nem elgepeles: a DTO mezoje kotelezo.
   *
   * A HIANYZO LAP `false`-t ad, nem kivetelt: a hivo dolga eldonteni, mit mond
   * rola, es ugyanazt a 404-et adja, mint a tobbi uton.
   */
  async setAssets(input: {
    worksheetId: string;
    assetIds: readonly string[];
  }): Promise<boolean> {
    return this.database.$transaction(async (transaction) => {
      const worksheet = await transaction.worksheet.findUnique({
        where: { id: input.worksheetId },
        select: { id: true },
      });
      if (!worksheet) return false;

      await transaction.worksheetAsset.deleteMany({
        where: {
          worksheetId: input.worksheetId,
          ...(input.assetIds.length > 0
            ? { assetId: { notIn: [...input.assetIds] } }
            : {}),
        },
      });

      if (input.assetIds.length > 0) {
        await transaction.worksheetAsset.createMany({
          data: input.assetIds.map((assetId) => ({
            worksheetId: input.worksheetId,
            assetId,
          })),
          skipDuplicates: true,
        });
      }

      return true;
    });
  }

  async setAssignees(input: {
    worksheetId: string;
    userIds: readonly string[];
    actorUserId: string;
  }): Promise<{ ok: boolean; added: string[] }> {
    return this.database.$transaction(async (transaction) => {
      const worksheet = await transaction.worksheet.findUnique({
        where: { id: input.worksheetId },
        select: { id: true },
      });
      if (!worksheet) return { ok: false, added: [] };

      const before = await transaction.worksheetAssignee.findMany({
        where: { worksheetId: input.worksheetId },
        select: { userId: true },
      });
      const alreadyAssigned = new Set(before.map((row) => row.userId));

      // A KÉZI MENTÉS A FELÜLBÍRÁLÁS (kártya d91005e9): a munkalap onnantól nem követi a karbantartási lap felelőseit,
      // akkor sem, ha a mentett lista történetesen ugyanaz: a döntés a munkalapé lett
      await transaction.worksheet.update({
        where: { id: input.worksheetId },
        data: { followsJobAssignees: false },
      });

      await transaction.worksheetAssignee.deleteMany({
        where: {
          worksheetId: input.worksheetId,
          ...(input.userIds.length > 0
            ? { userId: { notIn: [...input.userIds] } }
            : {}),
        },
      });

      if (input.userIds.length > 0) {
        await transaction.worksheetAssignee.createMany({
          data: input.userIds.map((userId) => ({
            worksheetId: input.worksheetId,
            userId,
            assignedById: input.actorUserId,
          })),
          skipDuplicates: true,
        });
      }

      return {
        ok: true,
        added: input.userIds.filter((userId) => !alreadyAssigned.has(userId)),
      };
    });
  }

  async existingAssetIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.database.asset.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /**
   * AZOK A LAPOK, AMIKNEK A LEGUTOLSÓ VERZIÓJA ILYEN ÁLLAPOTBAN VAN.
   *
   * Ez az a lekérdezés, ami miatt az állapot-szűrő eddig nem létezett. A
   * kézenfekvő Prisma-alak (`versions: { some: { status } }`) BÁRMELYIK
   * korábbi verzióra illeszkedne: egy háromszor átírt lap, ami ma aláírt,
   * továbbra is feljönne „piszkozat" szűrőre, mert az ELSŐ verziója az volt.
   * A lista nem látszana hibásnak, csak rossz sorokat tartalmazna.
   *
   * A `DISTINCT ON` a PostgreSQL egyetlen olyan eszköze, ami soronként a
   * legutolsó verziót adja vissza egy menetben. A rendezés (`version DESC`)
   * nem díszítés: a `DISTINCT ON` AZT a sort tartja meg, amelyik a rendezés
   * szerint az első.
   *
   * Miért azonosító-halmaz, és nem nyers lapozás: így a lapozás és a darabszám
   * UGYANABBÓL a `where` feltételből származik, mint eddig. Egy szűrő, ami a
   * sorokat jól válogatja, de a darabszámot a szűretlen halmazból adja,
   * ugyanaz a néma hiba, csak a másik végén.
   *
   * ÁRA, kimondva: a lista mérete a KIVÁLASZTOTT ÁLLAPOTÚ lapok számával nő,
   * mert azok azonosítói mennek bele a következő lekérdezésbe. Néhány ezer
   * lapig ez nem mérhető; ha egyszer tízezres nagyságrend lesz, a helye egy
   * karbantartott oszlop a `Worksheet` soron, és akkor ez a metódus tűnik el.
   */
  private async worksheetIdsByLatestStatus(
    status: WorksheetVersionStatus,
  ): Promise<string[]> {
    const rows = await this.database.$queryRaw<{ worksheetId: string }[]>`
      SELECT "worksheetId"
      FROM (
        SELECT DISTINCT ON ("worksheetId") "worksheetId", "status"
        FROM "WorksheetVersion"
        ORDER BY "worksheetId", "version" DESC
      ) AS latest
      WHERE latest."status" = ${status}::"WorksheetVersionStatus"
    `;
    return rows.map((row) => row.worksheetId);
  }

  /**
   * A FELHASZNALOHOZ RENDELT HELYSZINEK, A KOZOS LEKERDEZESSEL.
   *
   * Vekony atjaro: a valodi lekerdezes a `service-jobs/assigned-units.query.ts`
   * fajlban all, es ugyanaz szolgalja ki a hibajegyeket, az eszkozoket es a
   * munkalapokat. Harom kulon bejaras ugyanarra a fara harom kulonbozo valaszt
   * tudna adni -- es a kulonbseg csendes lenne.
   */
  async assignedUnitIds(userId: string): Promise<string[]> {
    return assignedUnitIdsFor(userId);
  }

  async list(
    query: WorksheetListQueryDto,
    scope: PartnerScope,
    /** Lasd a `worksheetListWheres` azonos nevu parameteret. */
    assignedUnitIds: readonly string[],
    /** Lasd a `worksheetListWheres` azonos nevu parameteret. */
    mayHide = false,
  ): Promise<WorksheetListResponse> {
    /**
     * A szűrt azonosító-halmaz ELŐBB áll elő, mint a `where`, mert a `where`-be
     * kerül bele. Üres halmaz esetén az `in: []` üres listát ad -- ez helyes:
     * nincs olyan lap, aminek a legutolsó verziója ilyen állapotú.
     */
    const latestStatusIds = query.status
      ? await this.worksheetIdsByLatestStatus(query.status)
      : null;

    /**
     * A FELHASZNALOI SZURO AZ ALLAPOT NELKUL. A csempek EZT a halmazt bontjak
     * allapotokra, tehat a sajat dimenziojuk nem lehet benne -- kulonben az
     * "alairasra var" csempe a MAR arra szurt listat szamolna meg.
     */
    const userWhereWithoutStatus: Prisma.WorksheetWhereInput = {
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...worksheetJobKindWhere(query.jobKind),
      ...worksheetCreatedRange(query.createdFrom, query.createdTo),
      ...(query.assigneeId
        ? { assignees: { some: { userId: query.assigneeId } } }
        : {}),
      ...(query.search
        ? {
            OR: [
              { number: { contains: query.search, mode: "insensitive" } },
              {
                customer: {
                  displayName: { contains: query.search, mode: "insensitive" },
                },
              },
              {
                versions: {
                  some: {
                    subject: { contains: query.search, mode: "insensitive" },
                  },
                },
              },
            ],
          }
        : {}),
    };

    // A JOGOSULTSAGI SZURO `AND` AGKENT, SOHA NEM KULCSKENT -- a fenti objektum
    // felhasznaloi szurot spreadel es felso szintu `OR`-t is tartalmaz.
    //
    // A KET FELTETEL EGY HIVASBOL SZULETIK, es ez nem stilus: igy a
    // lathatosagi ag nem tud CSAK az egyikbol kimaradni. A szamlalo feltetele
    // pontosan annyival ter el, hogy az ALLAPOT nincs benne.
    const { list: where, counts: countsWhere } = worksheetListWheres(
      scope,
      assignedUnitIds,
      userWhereWithoutStatus,
      latestStatusIds ? { id: { in: latestStatusIds } } : {},
      query.includeHidden,
      mayHide,
    );

    const [rows, totalItems, counts] = await Promise.all([
      this.database.worksheet.findMany({
        where,
        include: worksheetSummaryInclude,
        orderBy: listOrderBy(WORKSHEET_LIST_SORT, query.sort, query.direction),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.database.worksheet.count({ where }),
      this.countsByLatestStatus(countsWhere),
    ]);

    /**
     * A TELJES UTAK EGY KOTEGBEN, A LAP LEKERESE UTAN.
     *
     * Nem a `Promise.all` agaba kerult, es ez szandekos: a kert azonositokat
     * csak a visszakapott sorokbol tudjuk. Cserebe ket lekerdezes all itt,
     * fuggetlenul attol, hany sor jott -- soronkent ket kerdes egy otvenes
     * lapon szazat jelentene.
     */
    const departmentPaths = await unitPathsFor(
      this.database,
      rows.map((row) => row.department.id),
    );

    return {
      items: await this.ticketsSeenBy(
        rows.map((row) => toWorksheetListItem(row, departmentPaths)),
        scope,
      ),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.pageSize)),
      },
      counts,
    };
  }

  /**
   * ALLAPOTONKENTI DARABSZAM -- ES EZ NEM AZ ESZKOZ-LISTA MINTAJANAK A MASOLATA.
   *
   * Az eszkoznel az allapot a SORON all, tehat egy `groupBy` eleg. A munkalap
   * allapota viszont a LEGUTOLSO VERZIOJE: a `Worksheet` soron nincs ilyen
   * oszlop, es a `WorksheetVersion` tablan tobb sor tartozik egy laphoz. Egy
   * naiv `groupBy` a VERZIOKAT szamolna meg, nem a lapokat -- egy haromszor
   * atirt lap haromszor szerepelne, kulonbozo allapotokban.
   *
   * EZERT KET LEPES, ES A SORREND SZAMIT:
   *
   * 1. Prisma adja a SZURT lapok azonositoit. A szuro (lathatosag, kereses,
   *    partner, felelos) igy EGY helyen marad, a lista `where`-jevel kozos
   *    fuggvenybol -- nem irjuk ujra SQL-ben, ahol elcsuszhatna tole.
   * 2. Egy nyers lekerdezes a `DISTINCT ON`-nal kivalasztott legutolso verzio
   *    allapota szerint csoportosit, CSAK ezekre az azonositokra.
   *
   * AZ ARA, KIMONDVA: a szurt azonosito-halmaz a memorian megy at. Ugyanaz a
   * kompromisszum, amit a `worksheetIdsByLatestStatus` jegyzete mar felvallalt
   * (nehany ezer lapig nem merheto); ha egyszer tizezres nagysagrend lesz, mind
   * a ketto helye egy karbantartott oszlop a `Worksheet` soron.
   */
  /**
   * THE MENU NUMBER (navigation counters, card 4a6813db): worksheets
   * assigned to the user whose latest version is a draft. That is the phone
   * list's default filter, "Új és folyamatban" (Balázs, 2026-10-04; a new and
   * an in-progress sheet are both drafts, told apart by their line count), so
   * the number and the list show the same sheets. The list's visibility
   * (`worksheetListWheres`), hidden rows out.
   */
  async countAssignedDrafts(
    scope: PartnerScope,
    assignedUnitIds: readonly string[],
    userId: string,
  ): Promise<number> {
    const { counts } = worksheetListWheres(
      scope,
      assignedUnitIds,
      { assignees: { some: { userId } } },
      {},
      false,
      false,
    );
    const byStatus = await this.countsByLatestStatus(counts);
    return byStatus.DRAFT;
  }

  private async countsByLatestStatus(
    where: Prisma.WorksheetWhereInput,
  ): Promise<Record<WorksheetVersionStatus, number>> {
    const rows = await this.database.worksheet.findMany({
      where,
      select: { id: true },
    });
    const counts: Record<WorksheetVersionStatus, number> = {
      ...ZERO_PER_WORKSHEET_STATUS,
    };
    if (rows.length === 0) return counts;

    const ids = rows.map((row) => row.id);
    const grouped = await this.database.$queryRaw<
      { status: WorksheetVersionStatus; count: bigint }[]
    >`
      SELECT latest."status", COUNT(*) AS count
      FROM (
        SELECT DISTINCT ON ("worksheetId") "worksheetId", "status"
        FROM "WorksheetVersion"
        WHERE "worksheetId" = ANY(${ids})
        ORDER BY "worksheetId", "version" DESC
      ) AS latest
      GROUP BY latest."status"
    `;
    /**
     * A `COUNT(*)` BIGINT-KENT JON VISSZA, es a `Number` ide szandekos: a
     * darabszam nagysagrendje a lapok szama, ami a `Number.MAX_SAFE_INTEGER`
     * kozeleben sincs. Nyersen hagyva a JSON-valasz `1n` alaku erteket adna,
     * amin a `JSON.stringify` eldobna a keres.
     */
    for (const row of grouped) counts[row.status] = Number(row.count);
    return counts;
  }

  /**
   * A KOTELEZO `scope` a mechanizmus maga: egy elem-lekeresnel az elfelejtett
   * ellenorzes NEMA -- az idegen adat EGYETLEN hivasra megy ki. A kotelezo
   * parameterrel a FORDITO sorolja fel a hivasi helyeket.
   *
   * Az ellenorzes a BETOLTOTT soron all: a nem egyezo sor `null`, tehat a hivo
   * 404-et ad, NEM 403-at -- a 403 elarulna, hogy a sor letezik.
   */
  async detail(
    id: string,
    scope: PartnerScope,
  ): Promise<WorksheetDetailRow | null> {
    const row = await this.detailRow(id);
    if (!row) return null;
    if (!rowBelongsToScope(row, scope)) return null;
    /*
      A VEVŐN BELÜL AZ EGYSÉG IS (kártya 5f4af2aa): ugyanaz a szabály, mint a listán. Minden partner-oldali olvasás
      (részletes nézet, csatolmány és PDF, többes letöltés) ezen a ponton megy át. Egy kézzel épített, felhasználó nélküli
      vevő-hatókör itt ZÁR: nem tudjuk, kinek az egységeit kellene nézni.
    */
    if (scope.kind === "customer") {
      const unitIds = scope.userId
        ? await this.assignedUnitIds(scope.userId)
        : [];
      if (!worksheetUnitAllowed(row.department.id, scope, unitIds)) return null;
    }
    return row;
  }

  /**
   * A LAP SORA, ES VELE A HELYSZIN TELJES UTJA.
   *
   * AZ UT KULON LEKERDEZESBOL JON, nem az `include` melyitesevel: a helyszin-fa
   * melysege NEM korlatos, tehat egy `parent: { parent: { ... } }` lanc mindig
   * csak addig latna, ameddig valaki megirta -- es a hianyzo szint CSENDBEN
   * maradna ki.
   *
   * ES A TAROLOBAN, nem a szolgaltatasban: a szolgaltatas egyseg-tesztjei hamis
   * tarolot kapnak, tehat egy ottani adatbazis-hivas kivezetne oket a fedes
   * alol. (Merve: huszonhat teszt bukott el, amikor eloszb odatettem.)
   */
  private async detailRow(
    id: string,
    client: TransactionClient = this.database,
  ): Promise<WorksheetDetailRow | null> {
    const sor = await this.detailRowInner(id, client);
    if (!sor) return sor;
    return {
      ...sor,
      departmentPath: await unitPathFor(client, sor.department.id),
    };
  }

  private detailRowInner(
    id: string,
    client: TransactionClient = this.database,
  ): Promise<WorksheetDetailRow | null> {
    return client.worksheet.findUnique({
      where: { id },
      include: worksheetDetailInclude,
    });
  }

  /**
   * EGY HIBAJEGY PARTNERE, A LAP-NYITASHOZ.
   *
   * `undefined`, ha a jegy nem letezik; `null` a `customerId` helyen, ha
   * letezik, de meg nincs partnere. A KETTO KULONBSEGE SZAMIT: az elso
   * elgepelt azonosito, a masodik egy rendes jegy, aminek eloszor partnert
   * kell adni -- ket kulonbozo teendo.
   */
  async ticketPartner(serviceJobId: string) {
    const row = await this.database.serviceJob.findUnique({
      where: { id: serviceJobId },
      select: {
        customerId: true,
        kind: true,
        // a karbantartasi lap felelosei: a munkalap ezeket koveti, ha a nyitaskor pontosan ezek (kartya d91005e9)
        assignees: { select: { userId: true } },
      },
    });
    return row ?? undefined;
  }

  /**
   * MELYIK MEGNEVEZETT ESZKOZ ESIK KIVUL A LAP HELYSZINEN.
   *
   * A SZABALY KOZOS FUGGVENYBEN ALL (`common/assets-in-department.ts`), mert a
   * hibajegy felvitele is ugyanezt kerdezi. Itt azert van metodus, es nem
   * kozvetlen hivas a szolgaltatasban, mert igy a dontes MERHETO: egy hamis
   * tarolo meg tudja mutatni, hogy a `createDraft` el sem indult -- egy
   * modul-szintu hivast a szolgaltatas-teszt nem tudna elvalasztani.
   */
  async assetsOutsideDepartment(
    assetIds: readonly string[],
    departmentId: string,
  ): Promise<string[]> {
    return assetsOutsideDepartment(assetIds, departmentId);
  }

  async createDraft(input: {
    customerId: string;
    departmentId: string;
    content: NormalizedWorksheetContent;
    actorUserId: string;
    /** A lap felelősei, a lappal EGY tranzakcióban. Üres lista megengedett. */
    assigneeIds?: readonly string[];
    /**
     * A lap altal erintett eszkozok, a lappal EGY tranzakcioban.
     *
     * A HIBAJEGYBOL NYITOTT LAP A JEGY ESZKOZEIVEL INDUL, de a mezo nem a
     * jegyhez kot: onnantol a lap sajat adata. Ures lista megengedett -- a lap
     * keletkezhet eszkoz megnevezese nelkul.
     */
    assetIds?: readonly string[];
    /** A hibajegy, ami alá a lap kerül. `null`, ha jegy nélkül keletkezik. */
    serviceJobId?: string | null;
    /** A karbantartási lap felelőseit követi (kártya d91005e9): a `followsJobAssignees` mező kezdőértéke. Alap: hamis. */
    followsJobAssignees?: boolean;
    /**
     * A HELYSZÍNI RÖGZÍTÉS IDEMPOTENCIA-KULCSA. `undefined` a webes felvitelnél
     * -- az nem sorba áll, tehát nincs mit újraküldeni.
     */
    clientOperationId?: string;
  }): Promise<string> {
    /**
     * A KULCSRA KERESÉS A LÉTREHOZÁS ELŐTT.
     *
     * A telefon térerő nélkül sorba teszi a lapot, és a sor a hálózati hibát
     * SZÁNDÉKOSAN újrapróbálja. Épp ott lehet viszont, hogy ez a kérés MÁR
     * lefutott, és csak a válasz veszett el: kulcs nélkül az újraküldés MÁSODIK
     * munkalapot hozna létre, és a szerelő azt látná, hogy mindent kétszer
     * rögzített.
     *
     * A KERESÉS ÖNMAGÁBAN NEM ELÉG: két párhuzamos kérés elcsúszhat a keresés
     * és a beszúrás között. Azt az EGYEDI INDEX vágja el, és a lenti `catch`
     * fordítja vissza ugyanarra a válaszra.
     */
    if (input.clientOperationId) {
      const meglevo = await this.database.worksheet.findUnique({
        where: { clientOperationId: input.clientOperationId },
        select: { id: true },
      });
      if (meglevo) return meglevo.id;
    }

    try {
      return await this.createDraftRow(input);
    } catch (error) {
      /**
       * A SZŰRÉS SZŰK: kizárólag a `clientOperationId` ütközése. Bármi más
       * VALÓDI hiba, és hangosan kell elbuknia.
       */
      if (
        input.clientOperationId &&
        isPrismaUniqueConstraintViolation(error, "clientOperationId")
      ) {
        const meglevo = await this.database.worksheet.findUnique({
          where: { clientOperationId: input.clientOperationId },
          select: { id: true },
        });
        if (meglevo) return meglevo.id;
      }
      throw error;
    }
  }

  private createDraftRow(input: {
    customerId: string;
    departmentId: string;
    content: NormalizedWorksheetContent;
    actorUserId: string;
    assigneeIds?: readonly string[];
    assetIds?: readonly string[];
    serviceJobId?: string | null;
    followsJobAssignees?: boolean;
    clientOperationId?: string;
  }): Promise<string> {
    return this.database.$transaction(async (transaction) => {
      const department =
        await transaction.worksheetDepartment.findUniqueOrThrow({
          where: { id: input.departmentId },
          select: { name: true },
        });
      const worksheet = await transaction.worksheet.create({
        data: {
          customerId: input.customerId,
          departmentId: input.departmentId,
          createdById: input.actorUserId,
          // UGYANABBAN A TRANZAKCIOBAN, mint a lap maga es a felelosok: egy
          // kulon hivas elbukhatna, es epp az a jegy nelkuli lap keletkezne,
          // amit a felhasznalo nem keresne ott.
          serviceJobId: input.serviceJobId ?? null,
          followsJobAssignees: input.followsJobAssignees ?? false,
          clientOperationId: input.clientOperationId ?? null,
          versions: {
            create: {
              version: 1,
              status: "DRAFT",
              createdById: input.actorUserId,
              ...versionContentData(input.content, department.name),
            },
          },
        },
        select: { id: true, versions: { select: { id: true } } },
      });

      const versionId = worksheet.versions[0]?.id;
      if (!versionId) throw new Error("WORKSHEET_VERSION_NOT_CREATED");
      await this.writeLines(transaction, versionId, input.content);
      // AZ ÚJ LAP SORAI MIND ELSŐK: ha a lap jegy alá nyílik és van tétele, a
      // jegy a sorokkal egy tranzakcióban lép (lásd `first-line-ticket-step`).
      if (input.serviceJobId && input.content.lines.length > 0)
        await advanceTicketOnFirstLine(transaction, {
          versionId,
          actorUserId: input.actorUserId,
        });

      /**
       * AZ ESZKOZOK UGYANABBAN A TRANZAKCIOBAN, ugyanabbol az okbol, mint a
       * felelosok: egy kulon hivas elbukhatna, es epp az a lap keletkezne,
       * amirol a szerelo azt hinne, hogy tudja, mit kell megneznie.
       */
      if (input.assetIds && input.assetIds.length > 0)
        await transaction.worksheetAsset.createMany({
          data: input.assetIds.map((assetId) => ({
            worksheetId: worksheet.id,
            assetId,
          })),
        });

      // A felelősök ugyanabban a tranzakcióban: egy létrejött, de
      // kiosztatlanul maradt lap némán eltűnne a szerelő listájáról.
      if (input.assigneeIds && input.assigneeIds.length > 0)
        await transaction.worksheetAssignee.createMany({
          data: input.assigneeIds.map((userId) => ({
            worksheetId: worksheet.id,
            userId,
            assignedById: input.actorUserId,
          })),
          skipDuplicates: true,
        });

      return worksheet.id;
    });
  }

  /**
   * Piszkozat tartalmának cseréje. A sorokat teljes egészében újraírja: a
   * beküldött lista a lap tartalma, nem egy javaslat hozzá.
   */
  async replaceDraftContent(input: {
    versionId: string;
    content: NormalizedWorksheetContent;
    /** Aki ment: a jegy automatikus lépésének naplósorába kerül. */
    actorUserId?: string | null;
  }): Promise<boolean> {
    return this.database.$transaction(async (transaction) => {
      const version = await transaction.worksheetVersion.findUnique({
        where: { id: input.versionId },
        select: {
          worksheet: { select: { department: { select: { name: true } } } },
        },
      });
      if (!version) return false;

      const claimed = await transaction.worksheetVersion.updateMany({
        where: { id: input.versionId, status: "DRAFT" },
        data: versionContentData(
          input.content,
          version.worksheet.department.name,
        ),
      });
      if (claimed.count !== 1) return false;

      // A TÖRLÉS ELŐTTI SZÁM mondja meg, hogy az első sor most kerül-e fel: a
      // teljes cserénél a régi sorok eltűnnek, tehát utána már nem látszik.
      const hadLines = await transaction.worksheetLine.count({
        where: { worksheetVersionId: input.versionId },
      });
      await transaction.worksheetLine.deleteMany({
        where: { worksheetVersionId: input.versionId },
      });
      await this.writeLines(transaction, input.versionId, input.content);
      if (hadLines === 0 && input.content.lines.length > 0)
        await advanceTicketOnFirstLine(transaction, {
          versionId: input.versionId,
          actorUserId: input.actorUserId ?? null,
        });
      return true;
    });
  }

  /**
   * KIKULDES ALAIRASRA -- A LEZARAS UTANI, KULON LEPES.
   *
   * 2026-09-21-ig ilyen lepes NEM LETEZETT: a `close()` egyben alairhatova is
   * tette a lapot, tehat a portalon MINDEN lezart lap alairhatonak latszott --
   * akkor is, ha soha nem kuldtuk ki senkinek. Balazs ezt be is jelentette:
   * "van egy nyitott munkalap, amit ala tudna irni ha akarna".
   *
   * A CIMZETT NEM DISZ: Balazs 2026-09-21 14:00:58-i dontese szerint a lap
   * TETEJEN is latszodjon, KINEK kuldtuk el -- a szerelo nem a naplot olvassa,
   * amikor azt kerdezi, hogy ezzel most mi van.
   *
   * ES A CIMZETT ELLENORIZVE VAN, ugyanazzal a hatarral, mint az alairas: a
   * lap partnerenek nyilvantartott munkatarsa legyen. Enelkul a lap tetejere egy
   * IDEGEN ember neve kerulne, ugy, hogy a jelzes szerint a partner munkatarsa
   * varja az alairast.
   *
   * UJRAKULDES MEGENGEDETT, es ez nem mulasztas: a cimzett elgepelheto, es a
   * kikuldes tenye nem visszafordithatatlan. A mezo egyszeruen az UTOLSO
   * kikuldest hordozza; a tortenetet a naplo viszi.
   */
  async sendForSignature(input: {
    worksheetId: string;
    signerUserId: string;
    actorUserId: string;
    /** Belső kolléga útja: a hiányzó jegyet a rendszer nyitja meg (`worksheet-auto-ticket.ts`). */
    openTicketIfMissing: boolean;
    now: Date;
  }): Promise<WorksheetSendForSignatureResult> {
    return withAutoTicketRetry(() =>
      this.database.$transaction(async (transaction) => {
        const worksheet = await transaction.worksheet.findUnique({
          where: { id: input.worksheetId },
          select: {
            customerId: true,
            serviceJobId: true,
            linkedToJob: { select: { serviceJobId: true } },
          },
        });
        if (!worksheet) return { ok: false, reason: "NOT_FOUND" } as const;

        const signer = await transaction.user.findFirst({
          where: {
            id: input.signerUserId,
            customerId: worksheet.customerId,
            isActive: true,
          },
          select: { displayName: true, email: true },
        });
        if (!signer)
          return { ok: false, reason: "SIGNER_NOT_IN_PARTNER" } as const;

        const current = await transaction.worksheetVersion.findFirst({
          where: { worksheetId: input.worksheetId },
          orderBy: { version: "desc" },
          select: { id: true },
        });
        if (!current) return { ok: false, reason: "NOT_FOUND" } as const;

        /*
        FELTETELES IRAS, ugyanugy, mint a lezarasnal es az alairasnal: az
        allapotot a LEKERDEZES zarja le, nem egy elotte allo olvasas. Ket kulon
        lepes kozott a lapot alairhatnak vagy visszavehetnek piszkozatba.
      */
        const claimed = await transaction.worksheetVersion.updateMany({
          where: { id: current.id, status: "AWAITING_SIGNATURE" },
          data: {
            sentForSignatureAt: input.now,
            sentForSignatureToUserId: input.signerUserId,
          },
        });
        if (claimed.count !== 1)
          return { ok: false, reason: "NOT_AWAITING_SIGNATURE" } as const;

        // A KIKÜLDÉS UTÁN, ugyanebben a tranzakcióban: ha a feltételes írás elbukott, jegy sem keletkezett. A KT-hoz
        // kötött lap kiküldése változatlan (jegy nélkül megy, ahogy eddig).
        const autoTicket =
          input.openTicketIfMissing &&
          autoTicketDecision({
            serviceJobId: worksheet.serviceJobId,
            linkedJobId: worksheet.linkedToJob?.serviceJobId ?? null,
          }) === "open"
            ? await openTicketForWorksheet(transaction, {
                worksheetId: input.worksheetId,
                actorUserId: input.actorUserId,
                trigger: "send",
                now: input.now,
              })
            : null;

        return {
          ok: true,
          signerName: signer.displayName,
          signerEmail: signer.email,
          autoTicket: autoTicket
            ? { id: autoTicket.id, jobNumber: autoTicket.jobNumber }
            : null,
        } as const;
      }),
    );
  }

  /**
   * Lezárás: itt és csak itt kap sorszámot a lap. A verzió állapotát
   * feltételes írás foglalja le (`status: "DRAFT"`), így két egyszerre
   * indított lezárásból a második nem kap saját sorszámot, hanem elakad.
   */
  async close(
    worksheetId: string,
    actorUserId: string,
    now: Date,
  ): Promise<WorksheetCloseResult> {
    return this.database.$transaction(async (transaction) => {
      const worksheet = await transaction.worksheet.findUnique({
        where: { id: worksheetId },
        select: {
          id: true,
          number: true,
          customer: { select: { worksheetPartnerCode: true } },
          department: { select: { code: true } },
          versions: {
            orderBy: { version: "desc" },
            take: 1,
            select: {
              id: true,
              status: true,
              _count: { select: { lines: true } },
              createdBy: { select: { displayName: true } },
            },
          },
          // the names the sheet freezes at close (card f450672c): same order and same name as the live list
          assignees: {
            select: { user: { select: { displayName: true } } },
            orderBy: [{ assignedAt: "asc" }, { userId: "asc" }],
          },
        },
      });
      if (!worksheet) return { ok: false, reason: "NOT_FOUND" } as const;

      const current = worksheet.versions[0];
      if (!current) return { ok: false, reason: "NOT_FOUND" } as const;
      /**
       * A LEZÁRÁS FELTÉTELEI EGY HELYEN ÁLLNAK, nem itt egymás után.
       *
       * A lista VÁLTOZIK: az ár-feltétel 2026-09-17-én KIKERÜLT belőle
       * (Balázs döntése), és tudjuk, hogy jön a hibajegy-feltétel. Egy
       * beágyazott `if`
       * mellett minden új feltétel ezt a tranzakciót írná át; így egy sor a
       * `worksheet-close-blockers.ts` fájlban.
       *
       * A lekérdezés MARAD itt, mert tranzakció kell hozzá; a DÖNTÉS megy át,
       * mert ahhoz nem.
       */
      const partnerCode = worksheet.customer.worksheetPartnerCode;
      const departmentCode = worksheet.department.code;
      const blocker = worksheetCloseBlocker({
        status: current.status,
        lineCount: current._count.lines,
        partnerCode,
        departmentCode,
        hasNumber: Boolean(worksheet.number),
      });
      if (blocker) return { ok: false, reason: blocker } as const;

      const claimed = await transaction.worksheetVersion.updateMany({
        where: { id: current.id, status: "DRAFT" },
        data: {
          status: "AWAITING_SIGNATURE",
          closedAt: now,
          closedById: actorUserId,
          // Freeze the creator's name (card f450672c): the sheet PDF must not follow a later rename or a deleted account.
          createdByNameAtClose: current.createdBy?.displayName ?? null,
          assigneeNamesAtClose: worksheet.assignees.map(
            (assignee) => assignee.user.displayName,
          ),
        },
      });
      if (claimed.count !== 1)
        return { ok: false, reason: "NOT_DRAFT" } as const;

      if (!worksheet.number && partnerCode) {
        const year = worksheetYear(now);
        const sequence = await this.allocateSequence(transaction, year);
        const allocated = buildWorksheetNumber({
          partnerCode,
          departmentCode,
          year,
          sequence,
        });
        await transaction.worksheet.update({
          where: { id: worksheet.id },
          data: {
            number: allocated.number,
            numberYear: allocated.year,
            sequence: allocated.sequence,
          },
        });
      }

      /*
        A LAP ITT KESZUL EL, A SZAM-KIOSZTAS UTAN -- ES EZ A SORREND A LENYEG,
        NEM A HELY. A fajl neve a lap szamabol epul
        (`formatWorksheetVersionLabel` -> `worksheetSheetFileName`), es szam
        nelkul `munkalap-piszkozat.pdf` lesz belole. Aki a tranzakcio ELEJEN
        olvasott sorbol dolgozik, tehat PISZKOZAT-NEVET AD EGY SZAMOZOTT
        LAPNAK, es a hiba NEMA: a fajl elkeszul, a lezaras sikerul, es a vevo
        kap egy dokumentumot, aminek a neve nem az ove.
      */
      await this.writeGeneratedSheet(
        transaction,
        worksheet.id,
        current.id,
        actorUserId,
        "GENERATED_SHEET",
      );

      return { ok: true } as const;
    });
  }

  /**
   * A LEZARASKOR KELETKEZO LAP. A hivoja a `close()`, a tranzakcion belulrol.
   *
   * A SZAMOT NEM PARAMETERKENT VESSZUK AT, HANEM UJRAOLVASSUK. A kiosztas
   * ugyanebben a tranzakcioban mar megtortent, tehat a sor magatol a helyes
   * szamot hozza -- es igy nincs ket hely, ahol ugyanaz az ertek all. (A
   * tranzakcio elejen olvasott `worksheet.number` elso lezarasnal meg `null`.)
   *
   * ES HA A LAP NEM KESZUL EL, A LEZARAS SEM: a kivetel visszagorgeti a
   * tranzakciot. A masik irany CSENDBEN hagyna hibas allapotot -- egy
   * alairasra varo munkalap, aminek nincs hiteles dokumentuma --, es ugyanezt
   * a dontest hozza a `worksheetSheetDocument` is, amikor ervenytelen PDF-nel
   * inkabb dob, mint hogy a sort letrehozza.
   *
   * === EZ AZ IRAS SZANDEKOSAN NEM NEZ TAROLASI KERETET ===
   *
   * A feltoltesi ut (`prepareDocument`) a LEGELSO lepeskent ellenorzi a keretet,
   * es teli keret mellett 409-cel elutasit. Ez az ut NEM megy at rajta: nincs
   * `refuseIfOverQuota`, nincs `decideQuota`. Teli keret mellett is leirodik a
   * lap, es a lezaras nem hibazik.
   *
   * MIERT IGY, KET MERT SZAMMAL (nautilus, 2026-09-18):
   *
   *   egy lap merete   13,2 - 16,0 KiB, VALODI rendereléssel merve. A harom
   *                    eset (1 tetel naplo nelkul / 5 tetel 2 naplo-sorral /
   *                    30 tetel 10 naplo-sorral) HAROM KULONBOZO szamot adott
   *                    -- ez zarja ki, hogy egy allandot mertunk volna.
   *   egy 1 GiB keret  igy ~75 500 lapot tartana
   *
   * A MASIK IRANY ARA NAGYOBB: ha ez az ut keretet nezne, egy KOTELEZOEN
   * kiadando dokumentum akadna el azon, hogy a FENYKEP-tarhely betelt. Ket
   * kulonbozo dolog egy szamon.
   *
   * AMIT EZ MEGIS OKOZ, ES KIMONDVA ALL: a lap UTOLAG beleszamit a keretbe (a
   * `sumDocumentBytesInUse` a harom dokumentum-tabla `sizeBytes` osszege, es a
   * lap egy `WorksheetDocument` sor). Egy lezaras tehat ATLEPHETI a keretet, es
   * a koltseget a KOVETKEZO FELTOLTES fizeti meg: az kap 409-et. A tullepes
   * viszont a fenti meret miatt bounded es apro.
   *
   * === A FELTETEL, AMI A KERDEST VISSZAHOZZA: DOCUMENT_STORE_LIMIT_BYTES ===
   *
   * A valtozo NEVE azert all itt kiirva, mert egy "ha valaha bekapcsoljuk"
   * mondat nev nelkul nem talalhato meg attol, aki epp bekapcsolja.
   *
   * MA SEHOL NEM HAT (acrobot merese, 2026-09-18, az ELES api kontener sajat
   * kornyezetebol, nem a sablonbol): a `DOCUMENT_STORE_LIMIT_BYTES` nincs
   * beallitva, es a Coolify oldalan allo 91 valtozo kozott sem szerepel. A
   * `limitBytes <= 0` ag fut, tehat az ellenorzes visszater.
   *
   * HA EGYSZER BEKAPCSOL, ez a dontes UJRA KERDES lesz -- es akkor nem a
   * lezaras elutasitasa a valoszinu valasz, hanem az, hogy a 409 uzenete meg
   * tudja mondani, MI vitte el a helyet.
   */
  /**
   * A KIADOTT LAP ELOALLITASA EGY MAR LEZART VERZIOHOZ, A `close()`-ON KIVULROL.
   *
   * === MIERT KELL, ES MIERT UGYANEZ A TORZS ===
   *
   * A kepesseg 2026-09-18-ban erkezett (#847), es a lezaras EGYSZERI: a
   * korabban lezart lapok magatol SOHA nem kapnanak kiadott peldanyt. A
   * visszamenoleges generalas ezert a `worksheet-sheet-backfill.cli` dolga --
   * de a TORZS ugyanaz kell hogy legyen, kulonben ket helyen allna ugyanaz a
   * szabaly, es az egyik elobb-utobb elcsuszna.
   *
   * === A HAROM ORZO VALTOZATLAN, ES AZ ELSO MAS INDOKOT KAP ===
   *
   * A verzio-egyezes orzoje a `close()`-ban a parhuzamos lezaras ellen szol.
   * INNEN HIVVA MASERT KELL: a lap kaphatott ujabb verziot azota, es akkor a
   * REGI verzio tartalmabol keszulne fajl az UJ verzio melle. A parancs
   * ezert a LEZART verziot nevezi meg, es az orzo azt ellenorzi, hogy az MA IS
   * a jelenlegi -- kulonben nem ir, hanem dob.
   *
   * === A KLIENS PARAMETER, NEM TRANZAKCIO ===
   *
   * A `PrismaClient` kielegiti a `TransactionClient` alakot, tehat a parancs a
   * sima klienst adja at. Egy kulon tranzakcio itt nem adna tobbet: EGY sor
   * keletkezik, es a `@@unique([worksheetVersionId, type])` amugy is megvedi a
   * ketszer-irastol.
   */
  async writeGeneratedSheetFor(
    client: TransactionClient,
    worksheetId: string,
    versionId: string,
    actorUserId: string | null,
    /*
      AZ ALAPERTELMEZES A LEZARASKORI LAP, es ez nem kenyelmi dontes: a
      visszamenoleges parancs REGI alakja ezt a helpert hivja, negy
      argumentummal. Egy kotelezo otodik argumentum ott forditasi hibat adna --
      helyesen --, de egy alapertelmezes NELKULI valtozat azt is jelentene,
      hogy minden jovobeli hivo ujra eldonti a kerdest. A lezaraskori lap a
      GYAKORI eset; a vegleges a kivetel, es azt kimondva kell kerni.
    */
    type: "GENERATED_SHEET" | "SIGNED_SHEET" = "GENERATED_SHEET",
  ): Promise<void> {
    await this.writeGeneratedSheet(
      client,
      worksheetId,
      versionId,
      actorUserId,
      type,
    );
  }

  private async writeGeneratedSheet(
    transaction: TransactionClient,
    worksheetId: string,
    versionId: string,
    /*
      `null` IS ATMEHET, ES EZ NEM LAZITAS. A lezarasnal mindig van lezaro
      kollega; a VISSZAMENOLEGES generalasnal viszont NINCS -- azt a lapot nem
      egy ember allitotta elo. Egy kitalalt azonosito (vagy egy ures sztring)
      ott azt allitana, hogy valaki feltoltotte, es az ures sztring ezen felul
      az idegen kulcson is elhasalna. A `uploadedById` a semaban elhagyhato,
      tehat a `null` ERVENYES allapot, nem hianyzo adat.
    */
    actorUserId: string | null,
    /*
      MELYIK LAP KESZUL. A ket ertek ket KULONBOZO pillanatot jelol, es
      SZANDEKOSAN ket kulon sor lesz beloluk:

        GENERATED_SHEET   a LEZARASKOR, a lezarasi tranzakcioban
        SIGNED_SHEET      az ALAIRAS UTAN, az alairasi tranzakcioban

      A tartalom eloallitasa UGYANAZ -- a kulonbseget az adja, hogy mire a
      masodik lefut, a verzio allapota mar `SIGNED` es all mellette az alairas
      sora. Vagyis a piszkozat-felirat magatol marad el, es az alairas-blokk
      magatol kerul ra: EGY sorral sem kell a tartalomhoz nyulni.

      Az egyedi index a `(worksheetVersionId, type)` parosra szol, tehat a ket
      lap megfer egymas mellett, es egyik sem irja felul a masikat.
    */
    type: "GENERATED_SHEET" | "SIGNED_SHEET",
  ): Promise<void> {
    const row = await this.detailRow(worksheetId, transaction);
    if (!row)
      throw new Error(
        `A lezárt munkalap (${worksheetId}) nem olvasható vissza a lap előállításához.`,
      );

    const detail = toWorksheetDetail(row);
    /*
      A KET VERZIO-AZONOSITO EGYEZESE ORZO, NEM FORMASAG. A `close()` a
      lefoglalt verziot nevezi meg; a `currentVersion` a MOSTANI legmagasabbat.
      A ketto ma egybeesik, de a Prisma alapertelmezett izolacioja mellett egy
      parhuzamos tranzakcio kozben uj verziot vihet be -- es akkor egy MASIK
      verzio tartalmabol keszulne fajl, a REGI verzio azonositojara kotve. A
      sor letrejonne, a lezaras sikerulne, es semmi nem szolna.
    */
    if (detail.currentVersion.id !== versionId)
      throw new Error(
        `A lezárt verzió (${versionId}) közben megváltozott (${detail.currentVersion.id}); a lapot nem állítjuk elő.`,
      );

    /*
      A SZAM ELERHETOSEGE A FAJL ELOALLITASA ELOTT -- UTOFELTETEL, NEM UJ
      FELTETEL. Az indoklas a `requireClosedSheetLabel` fejlecen all: szam
      nelkul a fajl ELKESZULNE, piszkozat-nevvel, es a hiba nema maradna.
    */
    requireClosedSheetLabel(detail.currentVersion.label, worksheetId);

    const document = await this.buildSheetDocument(
      transaction,
      worksheetId,
      row,
      detail,
      {},
      type,
    );

    await transaction.worksheetDocument.create({
      data: {
        worksheetId,
        worksheetVersionId: versionId,
        type,
        fileName: document.fileName,
        contentType: document.contentType,
        sizeBytes: document.sizeBytes,
        sha256: document.sha256,
        // A bajtok masolva mennek be, ugyanugy, mint az `addDocument`-ben: a
        // Prisma `Uint8Array`-t var, es a `Buffer` alosztaly.
        content: Uint8Array.from(document.content),
        uploadedById: actorUserId,
      },
      select: { id: true },
    });
  }

  /**
   * A LAP BÁJTJAI A MOSTANI ELRENDEZÉSSEL: a lezáráskori út és az újragenerálás UGYANAZT a törzset használja (két helyen ugyanaz a szabály előbb-utóbb elcsúszna).
   */
  private async buildSheetDocument(
    transaction: TransactionClient,
    worksheetId: string,
    row: WorksheetDetailRow,
    detail: ReturnType<typeof toWorksheetDetail>,
    options: { creationDate?: Date } = {},
    /** a végleges (aláírt) lap `-alairt` utótagot kap a fájlnevén (`signedSheetFileName`) */
    type: "GENERATED_SHEET" | "SIGNED_SHEET" = "GENERATED_SHEET",
  ) {
    const entries = await this.entries(worksheetId, transaction);
    const document = await worksheetSheetDocument(
      worksheetSheetInput(
        detail,
        detail.currentVersion,
        entriesUpToClose(
          entries?.rows ?? [],
          detail.currentVersion.closedAt,
        ).map((entry) => ({
          body: entry.body,
          authorName: entry.authorName,
        })),
        sheetAssigneeNames(row),
        (row.documents ?? []).flatMap((document) =>
          document.thumbnail
            ? [
                {
                  thumbnail: document.thumbnail,
                  caption: document.caption,
                  phase: document.phase,
                },
              ]
            : [],
        ),
      ),
      options,
    );
    return type === "SIGNED_SHEET"
      ? { ...document, fileName: signedSheetFileName(document.fileName) }
      : document;
  }

  /**
   * A LEZÁRT LAP KIADOTT PDF-JE ÚJRA, A MOSTANI ELRENDEZÉSSEL (acrobot 56321; a döntés indoka: `worksheet-sheet-regeneration.ts`).
   *
   * EGY TRANZAKCIÓ, ÉS A SORREND SZÁMÍT: előbb az archív sor (a régi bájtok), aztán a feltételes csere (`updateMany` a régi hashre). Ha a csere nem talál sort (közben
   * más cserélt), a kivétel visszagörgeti az archívumot is, tehát egy dupla kattintás nem hagy árva archívumot. A készítési idő rögzített (a sor eredeti ideje), így az azonos
   * bájt azonos hash: ha az új hash egyezik a tároltal, nem írunk semmit (`changed: false`).
   */
  async regenerateIssuedSheet(
    worksheetId: string,
    input: {
      actorName: string;
      at: string;
      /**
       * A RÉGI PÉLDÁNY ARCHÍV SORA. Alapból igen (az elrendezés-csere régi példánya visszakereshető marad); a késve beérkező karbantartási
       * fotó utáni újrarajzolásnál nem: ott a régi példány ugyanannak a munkának a hiányos változata, nem korábbi elrendezés (acrobot 63878).
       */
      archive?: boolean;
    },
  ): Promise<RegenerateIssuedSheetResult> {
    try {
      return await this.database.$transaction(async (transaction) => {
        const row = await this.detailRow(worksheetId, transaction);
        if (!row) return { ok: false, reason: "NOT_FOUND" } as const;
        const detail = toWorksheetDetail(row);
        const versionId = detail.currentVersion.id;

        const stored = await transaction.worksheetDocument.findMany({
          where: {
            worksheetVersionId: versionId,
            type: { in: ["GENERATED_SHEET", "SIGNED_SHEET"] },
          },
          select: {
            id: true,
            type: true,
            fileName: true,
            contentType: true,
            sizeBytes: true,
            sha256: true,
            content: true,
            storageKey: true,
            createdAt: true,
            uploadedById: true,
          },
        });
        const target = sheetToRegenerate(
          {
            status: detail.currentVersion.status,
            closedAt: detail.currentVersion.closedAt,
          },
          stored.flatMap((sheet) =>
            sheet.type === "GENERATED_SHEET" || sheet.type === "SIGNED_SHEET"
              ? [{ ...sheet, type: sheet.type }]
              : [],
          ),
        );
        if (!target.ok) return target;
        const old = target.row;

        requireClosedSheetLabel(detail.currentVersion.label, worksheetId);
        const document = await this.buildSheetDocument(
          transaction,
          worksheetId,
          row,
          detail,
          { creationDate: old.createdAt },
          old.type,
        );
        if (document.sha256 === old.sha256)
          return { ok: true, changed: false } as const;

        const archive = archiveOfIssuedSheet(old, {
          at: input.at,
          byName: input.actorName,
        });
        if (input.archive !== false)
          await transaction.worksheetDocument.create({
            data: {
              worksheetId,
              worksheetVersionId: null,
              type: "OTHER",
              fileName: archive.fileName,
              contentType: old.contentType,
              sizeBytes: old.sizeBytes,
              sha256: old.sha256,
              content: old.content ? Uint8Array.from(old.content) : null,
              storageKey: old.storageKey,
              caption: archive.caption,
              uploadedById: old.uploadedById,
              createdAt: archive.createdAt,
            },
            select: { id: true },
          });
        const replaced = await transaction.worksheetDocument.updateMany({
          where: { id: old.id, sha256: old.sha256 },
          data: {
            content: Uint8Array.from(document.content),
            storageKey: null,
            thumbnail: null,
            sizeBytes: document.sizeBytes,
            sha256: document.sha256,
          },
        });
        if (replaced.count !== 1) throw new SheetReplaceLost();
        return { ok: true, changed: true } as const;
      });
    } catch (error) {
      if (error instanceof SheetReplaceLost)
        return { ok: false, reason: "CONFLICT" };
      throw error;
    }
  }

  /**
   * Lezárt lap módosítása: ÚJ verzió, a korábbi érintetlenül marad. A szám
   * nem változik, tehát itt sorszámot nem osztunk.
   */
  /**
   * The continuation of a signed sheet: a NEW worksheet for the same partner
   * and unit, pointing back at the one it continues.
   *
   * A draft, not a closed sheet, because the work has not been done yet. It
   * takes its own number when it is closed, from the same series -- two
   * documents signed separately must not share one number.
   */
  async continueFrom(input: {
    worksheetId: string;
    actorUserId: string;
  }): Promise<
    { ok: true; id: string } | { ok: false; reason: "NOT_FOUND" | "NOT_SIGNED" }
  > {
    return await this.database.$transaction(async (transaction) => {
      const source = await transaction.worksheet.findUnique({
        where: { id: input.worksheetId },
        select: {
          id: true,
          customerId: true,
          departmentId: true,
          versions: {
            orderBy: { version: "desc" },
            take: 1,
            select: { status: true, subject: true },
          },
        },
      });
      if (!source) return { ok: false, reason: "NOT_FOUND" } as const;
      const current = source.versions[0];
      // Only a signed sheet is final, so only a signed sheet needs a
      // continuation. On anything else the existing draft or a new version is
      // the right move, and offering this instead would fork a document that
      // nobody has committed to yet.
      if (!current || current.status !== "SIGNED")
        return { ok: false, reason: "NOT_SIGNED" } as const;

      const created = await transaction.worksheet.create({
        data: {
          customerId: source.customerId,
          departmentId: source.departmentId,
          createdById: input.actorUserId,
          continuesWorksheetId: source.id,
          versions: {
            create: {
              version: 1,
              status: "DRAFT",
              subject: current.subject,
            },
          },
        },
        select: { id: true },
      });
      return { ok: true, id: created.id } as const;
    });
  }

  async amend(input: {
    worksheetId: string;
    content: NormalizedWorksheetContent;
    changeReason: string;
    actorUserId: string;
  }): Promise<WorksheetAmendResult> {
    try {
      return await this.database.$transaction(async (transaction) => {
        const worksheet = await transaction.worksheet.findUnique({
          where: { id: input.worksheetId },
          select: {
            id: true,
            department: { select: { name: true } },
            versions: {
              orderBy: { version: "desc" },
              take: 1,
              select: { version: true, status: true },
            },
          },
        });
        if (!worksheet) return { ok: false, reason: "NOT_FOUND" } as const;

        const current = worksheet.versions[0];
        if (!current) return { ok: false, reason: "NOT_FOUND" } as const;
        const refusal = amendRefusal(current.status);
        if (refusal) return { ok: false, reason: refusal } as const;

        const version = current.version + 1;
        const created = await transaction.worksheetVersion.create({
          data: {
            worksheetId: worksheet.id,
            version,
            status: "DRAFT",
            changeReason: input.changeReason,
            createdById: input.actorUserId,
            ...versionContentData(input.content, worksheet.department.name),
          },
          select: { id: true },
        });
        await this.writeLines(transaction, created.id, input.content);
        return { ok: true, version } as const;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return { ok: false, reason: "CONCURRENT_VERSION" };
      }
      throw error;
    }
  }

  /**
   * Aláírás rögzítése egy VERZIÓRA. Csak a lap legutolsó, lezárt és még
   * aláíratlan verziója írható alá: egy korábbi verzió aláírása olyan
   * tartalmat igazolna, amit már felülírt egy újabb.
   */
  async sign(input: {
    worksheetId: string;
    decision: "ACCEPTED" | "REJECTED";
    signerName: string;
    /** A valasztott munkatars, ha listarol ment. `null` az "egyik sem" agon. */
    signerUserId: string | null;
    /** Honnan jott a nev. TAROLT allapot, nem kepernyo-szoveg. */
    /**
     * A HARMADIK ERTEK 2026-09-18-AN KERULT FEL (`INTERNAL`): a sajat
     * kollegank alairasa. A tipus a KOZOS `WorksheetSignerSource` unio, nem egy
     * kezzel ismetelt felsorolas -- ket masolatban a negyedik ertek az egyikbol
     * kimaradna, es a fordito a HIVAS helyen jelezne, nem itt.
     */
    signerSource: WorksheetSignerSource;
    note: string | null;
    actorUserId: string;
    /**
     * KELL-E A KIKULDES AHHOZ, HOGY ALA LEHESSEN IRNI.
     *
     * NEM MINDENKINEK, ES EZT EGY PIROS CI TANITOTTA MEG (2026-09-21). Az elso
     * valtozatom MINDEN alairashoz megkovetelte a kikuldest, es ezzel elzarta a
     * SZEMELYES alairast: azt a belso kollega rogziti a helyszinen, gepelt
     * nevvel (`signerSource: "TYPED"`, `signerUserId: null`), es hozza SOHA nem
     * tortenik kikuldes -- nincs is kinek, mert a `sendForSignature` cimzettje
     * kotelezoen a vevo AKTIV munkatarsa. Egy olyan vevonel, akinek nincs
     * portal-felhasznaloja, a lapot ezutan SOHA nem lehetett volna alairni.
     *
     * A ket integracios allitas, ami ezt megfogta (`refuses a new version once
     * the worksheet has been signed` es `reads the customer's own code from the
     * asset, even on a signed sheet`), HELYYESEN bukott el: nem a fixtura volt
     * elavult, hanem a kapum volt tul szeles. Postgres nelkul a blokk helyben
     * KIMARAD, tehat a helyi zold errol semmit nem allitott.
     */
    requireSent: boolean;
    /** Belső kolléga útja (gépelt név, saját aláírás, mobil): a hiányzó jegyet a rendszer nyitja meg. */
    openTicketIfMissing: boolean;
    now: Date;
  }): Promise<WorksheetSignResult> {
    return withAutoTicketRetry(() =>
      this.database.$transaction(async (transaction) => {
        const current = await transaction.worksheetVersion.findFirst({
          where: { worksheetId: input.worksheetId },
          orderBy: { version: "desc" },
          select: { id: true, status: true },
        });
        if (!current) return { ok: false, reason: "NOT_FOUND" } as const;

        /*
        A JEGY-KAPU A TRANZAKCIÓBAN IS, MINDEN ÍRÁS ELŐTT. A szolgáltatás a partnert már a kérés elején megállítja;
        itt a döntés a tranzakció saját olvasásán áll, és egy visszaadott (nem dobott) `NO_TICKET` így nem hagy maga
        után aláírt, jegy nélküli lapot.
      */
        const sheet = await transaction.worksheet.findUniqueOrThrow({
          where: { id: input.worksheetId },
          select: {
            serviceJobId: true,
            linkedToJob: { select: { serviceJobId: true } },
          },
        });
        const decision = autoTicketDecision({
          serviceJobId: sheet.serviceJobId,
          linkedJobId: sheet.linkedToJob?.serviceJobId ?? null,
        });
        /*
          A KT-HOZ KÖTÖTT LAP JEGY NÉLKÜL IS ALÁÍRHATÓ (Balázs, 2026-11-24 10:49 UTC, Luca KAR-2026-021 lapja; a 2026-11-18-i
          döntés, e2651523: a karbantartási lap munkalapként él, hibajegy NÉLKÜL). Eddig itt `maintenance-link` is NO_TICKET volt
          (6f374841, 2026-11-20: a KT-hoz kötött lap nem kap mellé javítási jegyet): a jegyet jól nem nyitotta, de az aláírást is
          megtagadta, és a kiküldés jegy nélkül ment, tehát egy lap kiküldhető volt, de aláírhatatlan. A jegy-kapu a jegy NÉLKÜLI,
          de KT-hez nem kötött lapon áll (a partner útján `open`, és nem nyithat).
        */
        if (decision === "open" && !input.openTicketIfMissing)
          return { ok: false, reason: "NO_TICKET" } as const;

        /*
        KET FELTETEL, ES A MASODIK 2026-09-21 OTA ALL ITT: a lap legyen
        KIALLITVA (`AWAITING_SIGNATURE`) ES KI IS KULDVE alairasra.

        A ket feltetel EGY felteteles irasban all, nem ket lepesben: igy a
        lekerdezes maga zarja ki a versenyt, ugyanugy, ahogy a lezarasnal a
        `status: "DRAFT"`. Ket kulon olvasas kozott a masodik kero atcsuszhatna.

        ES A KET BUKAS KET KULON OKOT KAP: a `status` es a kikuldes hianya MAS
        teendot ad, es a hivo mas mondatot mond rola. Ezert olvassuk vissza a
        sort a bukas utan -- nem azert, hogy "szebb" legyen az uzenet, hanem mert
        egy "nem irhato ala" mondat a ket esetre MAST jelent.
      */
        const claimed = await transaction.worksheetVersion.updateMany({
          where: {
            id: current.id,
            status: "AWAITING_SIGNATURE",
            ...(input.requireSent ? { sentForSignatureAt: { not: null } } : {}),
          },
          data: {
            status: input.decision === "ACCEPTED" ? "SIGNED" : "REJECTED",
          },
        });
        if (claimed.count !== 1) {
          const allapot = await transaction.worksheetVersion.findUnique({
            where: { id: current.id },
            select: { status: true, sentForSignatureAt: true },
          });
          return {
            ok: false,
            reason:
              input.requireSent && allapot?.status === "AWAITING_SIGNATURE"
                ? "NOT_SENT"
                : "NOT_AWAITING_SIGNATURE",
          } as const;
        }

        // A JEGY AZ ALÁÍRÁS SORA ÉS A VÉGLEGES LAP ELŐTT: a lap a jegy számával készül el.
        const autoTicket =
          decision === "open"
            ? await openTicketForWorksheet(transaction, {
                worksheetId: input.worksheetId,
                actorUserId: input.actorUserId,
                trigger: "sign",
                now: input.now,
              })
            : null;

        await transaction.worksheetVersionSignature.create({
          data: {
            worksheetVersionId: current.id,
            decision: input.decision,
            signerName: input.signerName,
            signerUserId: input.signerUserId,
            signerSource: input.signerSource,
            signedByUserId: input.actorUserId,
            signedAt: input.now,
            note: input.note,
          },
        });

        /*
          AZ ELFOGADOTT ALÁÍRÁS LÉPTETI AZ ESZKÖZ UTOLSÓ ELVÉGZÉSÉT (kártya c8f4ec0c): ha a lap fajtával rendelkező
          karbantartási laphoz tartozik, az eszközök esedékessége ugyanebben a tranzakcióban mozdul. Elutasított aláírás
          nem léptet. A lépés tartalma és az indoka: `advanceAssetMaintenance`.
        */
        if (input.decision === "ACCEPTED")
          await advanceAssetMaintenance(transaction, {
            worksheetId: input.worksheetId,
            jobIds: [
              sheet.serviceJobId,
              sheet.linkedToJob?.serviceJobId,
            ].filter((id): id is string => typeof id === "string"),
            signedAt: input.now,
          });

        /*
        A VEGLEGES LAP ITT KESZUL EL -- ES A SORREND A LENYEG, NEM A HELY.

        A lap tartalmat ugyanaz a fuggveny allitja elo, mint a lezaraskor. A
        kulonbseget KET dolog adja, es MIND A KETTO csak EZEN a ponton all fenn:

          a verzio allapota mar `SIGNED`  ->  a PISZKOZAT felirat magatol elmarad
          az alairas sora mar letezik     ->  az ALAIRAS blokk magatol felkerul

        Ezert all a `signature.create` UTAN: egy sorral feljebb a lap ugyanolyan
        lenne, mint a lezaraskori. Ugyanabban a tranzakcioban vagyunk, tehat a
        visszaolvasas latja a sajat irasainkat.

        CSAK ELFOGADASNAL, ES EZ AZ EN DONTESEM (nautilus, 2026-09-21):
        elutasitasnal az allapot `REJECTED`, tehat a felirat-feltetel
        (`status !== "SIGNED"`) IGAZ maradna -- vagyis egy "vegleges"-nek
        nevezett dokumentum PISZKOZAT felirattal kerulne a vevo ele. Az rosszabb
        lenne, mint ha nem keszul: a felirat epp azt a kerdest nyitna ujra, amit
        ez a tetel lezar. Es tartalmilag sem vegleges: elutasitas utan a munka
        folytatodik, uj lappal.
      */
        const vegleges = signedSheetTypeFor(input.decision);
        if (vegleges)
          await this.writeGeneratedSheet(
            transaction,
            input.worksheetId,
            current.id,
            input.actorUserId,
            vegleges,
          );

        return {
          ok: true,
          autoTicket: autoTicket
            ? { id: autoTicket.id, jobNumber: autoTicket.jobNumber }
            : null,
          ...(decision === "maintenance-link" && sheet.linkedToJob
            ? { maintenanceJobId: sheet.linkedToJob.serviceJobId }
            : {}),
        } as const;
      }),
    );
  }

  private async writeLines(
    transaction: TransactionClient,
    versionId: string,
    content: NormalizedWorksheetContent,
  ): Promise<void> {
    if (content.lines.length === 0) return;
    await transaction.worksheetLine.createMany({
      data: lineData(content, versionId),
    });
  }

  /**
   * Sorszám-kiosztás partner + részleg + év hármasra, egyetlen atomi
   * írással. Ugyanabban a tranzakcióban fut, mint a lezárás: ha a lezárás
   * elhasal, a sorszám sem vész el, tehát a sorozat hiánytalan marad.
   */
  /**
   * Egy sor hozzáadása a piszkozathoz, a lap többi sorának érintése nélkül.
   *
   * Ez az egyetlen ok, amiért ez a metódus létezik: a teljes tartalmat
   * cserélő mentés két szerelő mellett garantáltan adatot veszít - a második
   * mentés az első összes sorát törli. Nem versenyhelyzet, hanem biztos
   * következmény, mert egy lapnak több felelőse lehet.
   *
   * A sorszámot a szerver adja, a tranzakción belül. Ha a kliens küldené,
   * két egyszerre rögzítő telefon ugyanazt a számot kérné, és az egyedi
   * megszorítás egyiküket eldobná.
   */
  async addLine(input: {
    versionId: string;
    lineId: string;
    line: NormalizedWorksheetLine;
    /** Aki a sort felvette: a jegy automatikus lépésének naplósorába kerül. */
    actorUserId?: string | null;
  }): Promise<WorksheetLineWriteResult> {
    return this.database.$transaction(async (transaction) => {
      const claimable = await this.draftLines(transaction, input.versionId);
      if (!claimable) return { outcome: "version-gone" };

      // Ugyanaz az azonosító már bent van: a telefon újraküldött egy sort,
      // amit a szerver az első alkalommal felvett. Ilyenkor nem hiba
      // történt, csak nincs mit tenni.
      if (claimable.lines.some((line) => line.id === input.lineId)) {
        return { outcome: "ok", alreadyPresent: true };
      }

      const position =
        claimable.lines.reduce((max, line) => Math.max(max, line.position), 0) +
        1;

      await transaction.worksheetLine.create({
        data: {
          id: input.lineId,
          worksheetVersionId: input.versionId,
          position,
          description: input.line.description,
          detail: input.line.detail,
          assetId: input.line.assetId,
          quantity: input.line.quantity,
          unit: input.line.unit,
          kind: input.line.kind,
          workerCount: input.line.workerCount,
          unitNet: input.line.unitNet,
          vatRatePercent: input.line.vatRatePercent,
          netAmount: input.line.netAmount,
          vatAmount: input.line.vatAmount,
          grossAmount: input.line.grossAmount,
        },
      });

      await this.refreshTotals(transaction, input.versionId);
      if (claimable.lines.length === 0)
        await advanceTicketOnFirstLine(transaction, {
          versionId: input.versionId,
          actorUserId: input.actorUserId ?? null,
        });
      return { outcome: "ok", alreadyPresent: false };
    });
  }

  /** Egy sor teljes tartalmának cseréje. A sorszám nem változik: a sorrend
   * a lapé, nem a szerkesztésé. */
  async updateLine(input: {
    versionId: string;
    lineId: string;
    line: NormalizedWorksheetLine;
  }): Promise<WorksheetLineWriteResult> {
    return this.database.$transaction(async (transaction) => {
      const claimable = await this.draftLines(transaction, input.versionId);
      if (!claimable) return { outcome: "version-gone" };
      if (!claimable.lines.some((line) => line.id === input.lineId)) {
        return { outcome: "line-gone" };
      }

      await transaction.worksheetLine.update({
        where: { id: input.lineId },
        data: {
          description: input.line.description,
          detail: input.line.detail,
          assetId: input.line.assetId,
          quantity: input.line.quantity,
          unit: input.line.unit,
          kind: input.line.kind,
          workerCount: input.line.workerCount,
          unitNet: input.line.unitNet,
          vatRatePercent: input.line.vatRatePercent,
          netAmount: input.line.netAmount,
          vatAmount: input.line.vatAmount,
          grossAmount: input.line.grossAmount,
        },
      });

      await this.refreshTotals(transaction, input.versionId);
      return { outcome: "ok", alreadyPresent: false };
    });
  }

  /**
   * Egy sor törlése, a maradék újraszámozásával.
   *
   * Az újraszámozás nem kozmetika: a sorszám a kinyomtatott lapon látszik,
   * és egy lyuk a számozásban az ügyfélnek úgy néz ki, mintha eltűnt volna
   * egy tétel.
   *
   * Hiányzó sor esetén nem hibázik: a törlés újraküldése ugyanoda vezet,
   * mint az első - a sor nincs ott.
   */
  async removeLine(input: {
    versionId: string;
    lineId: string;
  }): Promise<WorksheetLineWriteResult> {
    return this.database.$transaction(async (transaction) => {
      const claimable = await this.draftLines(transaction, input.versionId);
      if (!claimable) return { outcome: "version-gone" };
      if (!claimable.lines.some((line) => line.id === input.lineId)) {
        return { outcome: "ok", alreadyPresent: true };
      }

      await transaction.worksheetLine.delete({ where: { id: input.lineId } });

      const remaining = claimable.lines
        .filter((line) => line.id !== input.lineId)
        .sort((a, b) => a.position - b.position);
      // EGY MENETBEN, NÖVEKVŐ SORSZÁM SZERINT, ÉS EZ NEM ÍZLÉS KÉRDÉSE.
      //
      // A (verzió, sorszám) páros EGYEDI, tehát a sorrend számít: rossz
      // sorrendben a második sor beleütközne az elsőbe, mielőtt az
      // elmozdulna. Ez a menet viszont soha nem ütközik, és az indoklás nem
      // a mai adatokon áll, hanem az indexen magán:
      //
      //   A sorszámok KÜLÖNBÖZŐ POZITÍV EGÉSZEK (az egyedi index és a
      //   `position >= 1` CHECK feltétel miatt), és növekvő rendben állnak.
      //   Ebből következik, hogy az index-edik sor sorszáma legalább
      //   index + 1 -- vagyis MINDEN sor célja legfeljebb akkora, mint ahol
      //   most áll. Amikor pedig az index-edik sor a maga index + 1 helyére
      //   lép, az a hely már üres: a nála korábbiak a saját, KISEBB helyükre
      //   mentek, a nála későbbiek pedig még a saját, NAGYOBB helyükön
      //   állnak.
      //
      // 2026-09-17 ELŐTT ez két menetben ment, ideiglenes NEGATÍV
      // sorszámokon át -- azokat viszont a `WorksheetLine_position_check`
      // feltétel visszautasítja (PostgresError 23514). A tranzakció
      // elhasalt, és a szerelő minden tételtörlésre 500-at kapott, iOS-en és
      // Androidon egyaránt. A feltétel helyes: nulla vagy negatív sorszám
      // egy kinyomtatott lapon nem létezik. A kód volt a hibás.
      for (const [index, line] of remaining.entries()) {
        if (line.position !== index + 1) {
          await transaction.worksheetLine.update({
            where: { id: line.id },
            data: { position: index + 1 },
          });
        }
      }

      await this.refreshTotals(transaction, input.versionId);
      return { outcome: "ok", alreadyPresent: false };
    });
  }

  /**
   * A VEVO NYILVANTARTOTT MUNKATARSAI -- akiket a lapja alairhat.
   *
   * A halmaz a `User.customerId` mezobol jon: azok a fiokok, amiket ehhez a
   * vevohoz kotottek (a felhasznalo adatlapjan). AKTIV fiokok, mert egy
   * inaktivalt kollega neve nem kerulhet uj alairasra -- a REGI alairasokon
   * ott marad, es ez helyes: az mar megtortent.
   */
  async customerContacts(
    customerId: string,
  ): Promise<{ id: string; name: string }[]> {
    const rows = await this.database.user.findMany({
      where: { customerId, isActive: true },
      select: { id: true, displayName: true },
      orderBy: { displayName: "asc" },
    });
    return rows.map((row) => ({ id: row.id, name: row.displayName }));
  }

  /**
   * VALASZTHATO SZERVIZPARTNER-E EZ A VEVO.
   *
   * UGYANAZ A FELTETEL-HALMAZ, mint a partner-valasztonal
   * (`selectablePartnerWhere`), es szandekosan onnan hivva: ket masolat
   * elcsuszna, es akkor a lap azt allitana, hogy a partner torzsadata rendben
   * van, mikozben a valasztobol hianyzik.
   *
   * A `customerId` a partner TUKOR-VEVO sorara mutat -- ugyanaz az azonosito,
   * amit a munkalap visel.
   */
  async isSelectablePartner(customerId: string): Promise<boolean> {
    const partner = await this.database.supplier.findFirst({
      where: {
        AND: [{ customerId }, WorksheetsRepository.selectablePartnerWhere()],
      },
      select: { id: true },
    });
    return partner !== null;
  }

  /**
   * A MUNKALAP MUNKANAPLOJA, IDOREND SZERINT.
   *
   * A szerzo neve a felhasznalo soraból jon, elo hivatkozassal -- NEM masoljuk
   * a bejegyzesre. Ha valaki nevet valt, a naplo is a mai nevet mutatja; egy
   * masolat ket kulon nevet adna ugyanarra az emberre, es a listan ket
   * kulonbozo embernek latszana.
   *
   * A LAP KESZITOJET ES A JEGY NYITOJAT IS ELHOZZUK, mert a szerkeszthetoseg
   * ebbol a kettobol dol el, es enelkul a hivo minden bejegyzesnel kulon
   * kerdezne ra ugyanarra a ket azonositora.
   */
  async entries(
    worksheetId: string,
    client: TransactionClient = this.database,
  ): Promise<{
    worksheetCreatedById: string | null;
    serviceJobOpenedById: string | null;
    serviceJobKind: "REPAIR" | "MAINTENANCE" | null;
    rows: {
      id: string;
      body: string;
      authorName: string | null;
      createdAt: Date;
      updatedAt: Date;
    }[];
  } | null> {
    const worksheet = await client.worksheet.findUnique({
      where: { id: worksheetId },
      select: {
        createdById: true,
        serviceJob: { select: { openedById: true, kind: true } },
        entries: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            body: true,
            createdAt: true,
            updatedAt: true,
            authorName: true,
            author: { select: { displayName: true } },
          },
        },
      },
    });
    if (!worksheet) return null;
    return {
      worksheetCreatedById: worksheet.createdById,
      serviceJobOpenedById: worksheet.serviceJob?.openedById ?? null,
      serviceJobKind: worksheet.serviceJob?.kind ?? null,
      rows: worksheet.entries.map((row) => ({
        id: row.id,
        body: row.body,
        authorName: entryAuthorName(row),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
    };
  }

  /**
   * A MUNKATARS ALAIROKODJANAK HASHE, vagy `null`, ha nincs.
   *
   * CSAK A HASH JON VISSZA, es a szolgaltatas hasonlit -- a nyers kod sehol nem
   * hagyja el az adatbazist, mert sehol nem is letezik nyersen.
   */
  /**
   * EGY FELHASZNALO NEVE ALAIRASHOZ, VAGY `null`, HA NINCS ILYEN SOR.
   *
   * A BELSOS ALAIRASHOZ KELL: a kliens nem kuld nevet, a szerver a
   * hitelesitett aktorbol veszi.
   *
   * === `personLegalName`, ES NEM `personDisplayName` ===
   *
   * A ket fuggveny kozott a kulonbseg a BECENEV, es a `person-name.ts` sajat
   * megjegyzese mondja ki, melyik hova valo: "The name for documents and
   * signatures: always the full one, never the nickname."
   *
   * Egy alairt munkalap dokumentum. Ha a becenev kerulne ra, a lap egy olyan
   * nevet allitana alairokent, ami sehol maskepp nem azonositja az embert --
   * es epp az alairas az a hely, ahol ez szamit.
   *
   * A `null` NEM ugyanaz, mint az ures nev: azt jelenti, hogy a sor nem letezik
   * (torolt felhasznalo, ervenytelen munkamenet). A hivo ezert hibaval all meg,
   * nem ir ala ures nevvel.
   */
  async userLegalName(userId: string): Promise<string | null> {
    const row = await this.database.user.findUnique({
      where: { id: userId },
      select: { displayName: true, nickname: true },
    });
    return row ? personLegalName(row) : null;
  }

  async signingCodeHash(userId: string): Promise<string | null> {
    const row = await this.database.user.findUnique({
      where: { id: userId },
      select: { signatureCodeHash: true },
    });
    return row?.signatureCodeHash ?? null;
  }

  /** Egy uj bejegyzes. A szerzo a bejelentkezett kollega. */
  async addEntry(input: {
    worksheetId: string;
    body: string;
    authorId: string;
  }): Promise<void> {
    const author = await this.database.user.findUnique({
      where: { id: input.authorId },
      select: { displayName: true },
    });
    await this.database.worksheetEntry.create({
      data: {
        worksheetId: input.worksheetId,
        body: input.body,
        authorId: input.authorId,
        // frozen at writing time (card f450672c)
        authorName: author?.displayName ?? null,
      },
    });
  }

  /**
   * EGY BEJEGYZES SZOVEGENEK ATIRASA.
   *
   * A `WHERE` A LAPRA IS SZUR, nem csak a bejegyzes azonositojara. Enelkul egy
   * masik lap bejegyzese is atirhato lenne annak, aki EZEN a lapon jogosult --
   * es a jogosultsagot epp a LAP keszitojebol szamoljuk. A `count` mondja meg,
   * tortent-e valami.
   */
  async updateEntry(input: {
    worksheetId: string;
    entryId: string;
    body: string;
  }): Promise<number> {
    const result = await this.database.worksheetEntry.updateMany({
      where: { id: input.entryId, worksheetId: input.worksheetId },
      data: { body: input.body },
    });
    return result.count;
  }

  /** A piszkozat sorai, zárolható állapotban. `null`, ha a verzió eltűnt
   * vagy már nem piszkozat - azt a hívó konfliktusnak fordítja. */
  private async draftLines(
    transaction: TransactionClient,
    versionId: string,
  ): Promise<{ lines: { id: string; position: number }[] } | null> {
    const version = await transaction.worksheetVersion.findFirst({
      where: { id: versionId, status: "DRAFT" },
      select: {
        lines: {
          select: { id: true, position: true },
          orderBy: { position: "asc" },
        },
      },
    });
    return version ?? null;
  }

  /** A lap összegei a sorokból jönnek, nem a kliensből. Minden sor-művelet
   * után újra kell számolni, különben a fejléc és a tételek elválnak. */
  private async refreshTotals(
    transaction: TransactionClient,
    versionId: string,
  ): Promise<void> {
    const lines = await transaction.worksheetLine.findMany({
      where: { worksheetVersionId: versionId },
      select: { netAmount: true, vatAmount: true, grossAmount: true },
    });
    // AZ ÁR NÉLKÜLI SOR KIMARAD AZ ÖSSZEGZÉSBŐL, nem nullaként számít bele.
    //
    // A különbség a lap alján látszik: egy nullával beszámított tétel azt
    // állítaná, hogy az összeg KÉSZ, csak épp ennyi. Kihagyva az összeg
    // annyit mond, amennyit tud - a hiányzó tételekről a lezárás szól, ami
    // ár nélkül nem is engedi tovább a lapot.
    const totals = sumWorksheetAmounts(
      lines.filter(
        (
          line,
        ): line is {
          [K in keyof typeof line]: NonNullable<(typeof line)[K]>;
        } =>
          line.netAmount !== null &&
          line.vatAmount !== null &&
          line.grossAmount !== null,
      ),
    );
    await transaction.worksheetVersion.update({
      where: { id: versionId },
      data: {
        netAmount: totals.netAmount,
        vatAmount: totals.vatAmount,
        grossAmount: totals.grossAmount,
      },
    });
  }

  /**
   * EGY SZÁMLÁLÓ ÉVENKÉNT, az egész cégre -- nem partner/részleg/év hármasonként.
   *
   * A szám 2026-08-27 óta nem hordozza a partner rövidítését, tehát az
   * egyediségét a SOROZAT adja, nem a kód megválasztása. Partnerenkénti
   * számlálóval két különböző partner azonos kódú egysége ugyanabban az évben
   * ugyanazt a számot kapná, és a második lap LEZÁRÁSA hasalna el a
   * `Worksheet.number` egyediségén -- a felhasználó előtt.
   *
   * AMI VÁLTOZATLAN: a sorszám a LEZÁRÁSKOR keletkezik és ugyanabban a
   * tranzakcióban nő, tehát az eldobott piszkozat nem használ el számot, és a
   * sorozat hézagmentes marad. A hiánytalanság EGY sorozatra vonatkozik, és
   * mostantól az az egy sorozat a cég éves sorozata.
   *
   * Az `updatedAt` itt is `(NOW() AT TIME ZONE 'utc')`, nem csupasz `NOW()`:
   * az oszlop időzóna nélküli, és a Prisma UTC-t ír bele, a csupasz `NOW()`
   * viszont a SZERVER időzónájában áll elő. Ezen az egy helyen csak
   * könyvelési időbélyeg múlik rajta (logika nem olvassa), de a két alak
   * együttélése az, amiből egy következő olvasó azt hinné, hogy a csupasz
   * `NOW()` itt rendben van.
   */
  private async allocateSequence(
    transaction: TransactionClient,
    year: number,
  ): Promise<number> {
    const rows = await transaction.$queryRaw<Array<{ lastValue: number }>>(
      Prisma.sql`
        INSERT INTO "WorksheetYearSequence"
          ("id", "year", "lastValue", "updatedAt")
        VALUES (${randomUUID()}, ${year}, 1, (NOW() AT TIME ZONE 'utc'))
        ON CONFLICT ("year")
        DO UPDATE SET
          "lastValue" = "WorksheetYearSequence"."lastValue" + 1,
          "updatedAt" = (NOW() AT TIME ZONE 'utc')
        RETURNING "lastValue"
      `,
    );
    const value = rows[0]?.lastValue;
    if (value === undefined) throw new Error("WORKSHEET_SEQUENCE_FAILED");
    return Number(value);
  }

  /**
   * A MUNKALAPHOZ CSATOLT FAJL SORA.
   *
   * A HIVO ADJA AZ AZONOSITOT, es ez nem stilus: a tarolo-kulcs ebbol all
   * ossze, tehat a bajtokat MEG A SOR ELOTT ki kell tudni irni. Ha az
   * azonosito csak a beszurasnal keletkezne, egy tarolo-hiba mar egy LETEZO,
   * tartalom nelkuli sort hagyna maga utan.
   */
  async addDocument(input: {
    id: string;
    worksheetId: string;
    type: "PHOTO" | "OTHER";
    fileName: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    content: Buffer | null;
    storageKey?: string | null;
    /**
     * A CSEMPE KEPE. KOTELEZO MEZO, NEM ELHAGYHATO: a feltoltes kozos utja
     * (`prepareDocument`) mindig ad erteket, es ha egy jovobeli hivo kihagyna,
     * az forditasi hiba legyen, ne egy csendben belyegkep nelkuli sor.
     */
    thumbnail: Buffer | null;
    caption: string | null;
    actorUserId: string;
    /** A karbantartási fázis, az eszköz és a telefon idempotencia-kulcsa (593d8014); a régi hívóknál hiányzik. */
    phase?: WorksheetPhotoPhase | null;
    assetId?: string | null;
    clientOperationId?: string | null;
  }) {
    return this.database.worksheetDocument.create({
      data: {
        id: input.id,
        worksheetId: input.worksheetId,
        type: input.type,
        fileName: input.fileName,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
        /**
         * A BAJTOK MASOLVA MENNEK BE, ugyanugy, mint az eszkoznel: a Prisma
         * `Uint8Array`-t var, es a `Buffer` alosztaly -- a ket tipus nem
         * cserelheto fel szigoru ellenorzes mellett.
         */
        content: input.content ? Uint8Array.from(input.content) : null,
        storageKey: input.storageKey ?? null,
        thumbnail: input.thumbnail ? Uint8Array.from(input.thumbnail) : null,
        caption: input.caption,
        uploadedById: input.actorUserId,
        phase: input.phase ?? null,
        assetId: input.assetId ?? null,
        clientOperationId: input.clientOperationId ?? null,
      },
      select: WORKSHEET_DOCUMENT_SUMMARY_SELECT,
    });
  }

  /** A telefon újraküldött feltöltése: a korábbi sor, a lapjával és a feltöltőjével (az idempotencia-ellenőrzéshez). */
  async documentByClientOperationId(clientOperationId: string) {
    const row = await this.database.worksheetDocument.findUnique({
      where: { clientOperationId },
      select: {
        ...WORKSHEET_DOCUMENT_SUMMARY_SELECT,
        worksheetId: true,
        uploadedById: true,
      },
    });
    if (!row) return null;
    const { worksheetId, uploadedById, ...document } = row;
    return { worksheetId, uploadedById, document };
  }

  /**
   * A KEZDÉS ÉS A BEFEJEZÉS ÍRÁSA, FELTÉTELESEN: csak az üres mezőt tölti ki (`updateMany` a `null`-ra). Egy sorból újraküldött kezdés így
   * nem írja felül az első időpontot; a visszatérés az érintett sorok száma, a hívó ebből tudja, hogy már megvolt.
   * A befejezés a piszkozat verzió leírását is írhatja, ugyanabban a tranzakcióban: a kötelező leírás a verzió `description` mezőjébe megy (acrobot 63878).
   * Ha a kezdés még hiányzik, a befejezés tölti ki (a telefon sorában a kettő sorrendje nem garantált).
   */
  async setWorkStarted(
    id: string,
    input: { at: Date; byUserId: string },
  ): Promise<number> {
    const result = await this.database.worksheet.updateMany({
      where: { id, workStartedAt: null },
      data: { workStartedAt: input.at, workStartedById: input.byUserId },
    });
    return result.count;
  }

  async setWorkFinished(
    id: string,
    input: {
      /** A kezdés ideje, ha a kezdés még nem ért be a sorból: csak az üres mezőt tölti ki. */
      startedAt: Date;
      at: Date;
      byUserId: string;
      draftVersion: { id: string; description: string } | null;
    },
  ): Promise<number> {
    return this.database.$transaction(async (transaction) => {
      await transaction.worksheet.updateMany({
        where: { id, workStartedAt: null },
        data: {
          workStartedAt: input.startedAt,
          workStartedById: input.byUserId,
        },
      });
      if (input.draftVersion)
        await transaction.worksheetVersion.updateMany({
          where: {
            id: input.draftVersion.id,
            worksheetId: id,
            status: "DRAFT",
            closedAt: null,
          },
          data: { description: input.draftVersion.description },
        });
      const result = await transaction.worksheet.updateMany({
        where: { id, workFinishedAt: null },
        data: { workFinishedAt: input.at, workFinishedById: input.byUserId },
      });
      return result.count;
    });
  }

  /**
   * A KERET SZAMITASA: MINDEN DOKUMENTUM, MINDHAROM TABLABOL.
   *
   * UGYANAZ A SZAM, mint az eszkoz-oldalon, es szandekosan: a hatar EGY
   * kotetrol szol. Ha a ket ut ket kulon osszeget hasznalna, mindketto a
   * sajatjat latna alatta maradni, mikozben a lemez betelik.
   *
   * 2026-09-14 OTA A KOZOS FUGGVENY ADJA. Addig ugyanaz a ket tag allt itt is
   * es az eszkoz-repositoryban is, kezzel -- es a harmadik gazda (a hibajegy)
   * felvetelekor az egyik lemaradasa NEMA hiba lett volna.
   */
  async documentBytesInUse(): Promise<number> {
    return sumDocumentBytesInUse();
  }

  /**
   * A CSEMPE KEPE -- KULON OLVASAS, ES EZ A LENYEG.
   *
   * MIERT NEM A `document()` EGY MEZOJE: az a `content` oszlopot is kiolvassa,
   * es az adatbazisban tarolt fajlnal az a TELJES MERETU kep. Ha a belyegkep
   * ugyanabbol a lekerdezesbol jonne, a szerver tovabbra is kiolvasna a
   * kilenc megabajtot -- csak nem kuldene el. A megtakaritas fele elveszne, es
   * eppen az a fele, amit nem latna senki.
   *
   * A VISSZAESES A HIVONAL VAN: ha nincs sor vagy nincs belyegkep, ez `null`-t
   * ad, es a hivo a rendes uton megy tovabb. Ket lekerdezes tehat CSAK a
   * visszaeses eseteben tortenik.
   */
  async documentThumbnail(worksheetId: string, documentId: string) {
    const row = await this.database.worksheetDocument.findFirst({
      where: { id: documentId, worksheetId },
      select: { fileName: true, thumbnail: true },
    });
    return row?.thumbnail
      ? { fileName: row.fileName, thumbnail: row.thumbnail }
      : null;
  }

  /** Egy csatolmany sora, a bajtokkal vagy a tarolo-kulccsal egyutt. */
  async document(worksheetId: string, documentId: string) {
    return this.database.worksheetDocument.findFirst({
      where: { id: documentId, worksheetId },
      select: {
        id: true,
        type: true,
        caption: true,
        fileName: true,
        contentType: true,
        sizeBytes: true,
        content: true,
        storageKey: true,
      },
    });
  }

  /** Egy lap csatolmanyai, tartalom nelkul: a lista nem tolt le bajtokat. */
  async documents(worksheetId: string) {
    return this.database.worksheetDocument.findMany({
      where: { worksheetId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        // a verzió: a lezáráskori lapot elrejti az ugyanahhoz a verzióhoz tartozó aláírt (`hideSupersededIssuedSheets`), a válaszba nem kerül
        worksheetVersionId: true,
        type: true,
        fileName: true,
        contentType: true,
        sizeBytes: true,
        sha256: true,
        caption: true,
        phase: true,
        assetId: true,
        createdAt: true,
      },
    });
  }

  /**
   * A FELIRAT ATIRASA -- ES A LAP AZONOSITOJA IS FELTETEL.
   *
   * `updateMany` es nem `update`: igy a lap azonositoja a feltetel resze lehet.
   * Egy `update({ where: { id } })` egy MASIK lap csatolmanyat is atirna, ha
   * valaki a sajat lapja utjara ir egy idegen dokumentum-azonositot.
   *
   * A VISSZATERES A TALALATOK SZAMA: egy `updateMany`, ami nulla sort erint,
   * NEM hibazik -- es a hiba nema lenne.
   */
  async setDocumentCaption(
    worksheetId: string,
    documentId: string,
    caption: string | null,
  ): Promise<number> {
    const result = await this.database.worksheetDocument.updateMany({
      where: { id: documentId, worksheetId },
      data: { caption },
    });
    return result.count;
  }
}
