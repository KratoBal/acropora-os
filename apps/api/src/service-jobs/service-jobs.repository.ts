import {
  SERVICE_JOB_FINISHED_STATUSES,
  serviceJobReporterName,
  type ServiceJobListFacets,
  type ServiceJobListSortField,
} from "@acropora/types";
import { Injectable } from "@nestjs/common";
import type {
  CommonJobWorksheetFacts,
  CommonServiceStatus,
  NamedPerson,
} from "@acropora/types";

import { NOT_HIDDEN } from "../common/hidden-rows.js";
import { listOrderBy, type SortDirection } from "../common/list-sort.js";
import {
  SERVICE_JOB_LIST_SORT,
  STATUS_SORT_WITHIN,
  statusSortOrder,
  statusSortSlices,
} from "./service-job-list-sort.js";
import { assignedUnitIdsFor } from "./assigned-units.query.js";
import { assetsOutsideDepartment } from "../common/assets-in-department.js";
import { isPrismaUniqueConstraintViolation } from "../common/prisma-error.util.js";
import { assignableUserWhere } from "../common/service-assignment.js";
import { DOCUMENT_DELETED_ACTION } from "./service-job-documents.repository.js";
import { lastServiceJobNumber } from "./service-job-last-number.js";
import {
  serviceJobScopeWhere,
  type ServiceJobListScope,
} from "./service-job-list-scope.js";
import { ALL_SERVICE_JOB_STATUSES } from "./service-job-status.js";
import {
  commonStatusesWhere,
  commonStatusWhere,
} from "./common-status-where.js";
import {
  MAINTENANCE_DONE,
  maintenanceStateWhere,
  type MaintenanceListState,
} from "./maintenance-done.js";
import {
  prisma,
  type Prisma,
  type ServiceJobStatus,
  type WorksheetVersionStatus,
  type NotificationRole,
} from "@acropora/database";
import { unitPathFor, unitPathsFor } from "../common/unit-path-lookup.js";
import { readCommonWorksheetFacts } from "./common-job-states.js";
import { advanceTicketOnAttach } from "../worksheets/first-line-ticket-step.js";

/**
 * A LISTA HATARA. Nevet kapott, mert ket helyen kell: a lekerdezesben es abban
 * a valaszban, ami megmondja, hogy a lista vagott-e. Ket helyen allo szam
 * elobb-utobb elcsuszik, es a kulonbseg itt NEMA lenne.
 */
const LIST_LIMIT = 200;

/** A lapozott lista alap oldalmérete (a `page` megadásakor, ha a `pageSize` hiányzik). */
export const LIST_PAGE_SIZE = 25;

/** A lista lapozása, rendezése és új szűrői; a `page` megadása kapcsolja be a lapozást (lásd a repository `list`-jét). */
export interface ServiceJobListOptions {
  statuses?: ServiceJobStatus[];
  /** A közös állapot szerinti fül (`common-status-where.ts`); a `statuses`-szal együtt mindkettő érvényes. */
  commonStatuses?: CommonServiceStatus[];
  customerId?: string;
  departmentId?: string;
  page?: number;
  pageSize?: number;
  sort?: ServiceJobListSortField;
  direction?: SortDirection;
}

/**
 * A SZABAD SZAVAS KERESES FELTETELE.
 *
 * KULON FUGGVENY, mert KET lekerdezes hasznalja: a lista es a szamlalo. Ha a
 * ketto kulon-kulon epitene fel, egyszer elcsuszna -- es a kulonbseg NEMA
 * lenne: a lista harom sort adna, a csempek folotte mast mondananak, es egyik
 * sem nezne ki hibasnak.
 *
 * A HAROM MEZO UGYANAZ, MINT A MUNKALAP-LISTAN: azonosito, partner neve, es a
 * sajat szoveg (ott a targy, itt a cim). Ket szerviz-lista, egy szabaly.
 */
export function serviceJobSearchWhere(
  search: string | undefined,
): Prisma.ServiceJobWhereInput {
  const trimmed = search?.trim();
  if (!trimmed) return {};
  return {
    OR: [
      { jobNumber: { contains: trimmed, mode: "insensitive" } },
      // a karbantartások régi (HJ) száma: az átszámozás után is megtalálható
      { previousNumber: { contains: trimmed, mode: "insensitive" } },
      { title: { contains: trimmed, mode: "insensitive" } },
      {
        customer: {
          displayName: { contains: trimmed, mode: "insensitive" },
        },
      },
    ],
  };
}

/** A fajta-átállítás kimenete: a zár alatt dőlt el, és a szolgáltatás ebből mond mondatot. */
/** A lépés-írás kimenete: `NOT_GENERAL` = a lap fajtáját közben átállították (a hívó 409-et mond). */
export type SetMaintenanceStepsOutcome = "OK" | "NOT_FOUND" | "NOT_GENERAL";

export type SetMaintenanceKindOutcome =
  "OK" | "NOT_FOUND" | "STEPS_RECORDED" | "SIGNED";

/** A lap (és a hozzá kapcsolt munkalapok) elfogadott aláírásai: egy helyen, hogy a számláló és a zár alatti ellenőrzés ugyanazt kérdezze. */
function acceptedSignatureWhere(
  serviceJobId: string,
): Prisma.WorksheetVersionSignatureWhereInput {
  return {
    decision: "ACCEPTED",
    worksheetVersion: {
      worksheet: {
        OR: [{ serviceJobId }, { linkedToJob: { serviceJobId } }],
      },
    },
  };
}

export interface ServiceJobRow {
  id: string;
  jobNumber: string;
  title: string;
  kind: "REPAIR" | "MAINTENANCE";
  /** A karbantartás fajtája (kártya c8f4ec0c); `null` hibajegyen és fajta nélküli lapon. */
  maintenanceKind?: "PREVENTIVE" | "GENERAL" | null;
  status: ServiceJobStatus;
  customerName: string | null;
  reporterPersonName?: string | null;
  reporterName?: string | null;
  /** A helyszin TELJES utja, a gyokertol lefele. `null`, ha nincs vagy nem epithető. */
  departmentPath: string[] | null;
  /**
   * A HELYSZIN SAJAT KODJA (a level, nem az ut eleje) -- a Figma-lista
   * "AKV · Akvárium ház" alakjahoz kell (murena, 2026-09-24, a Szerviz /
   * Hibajegyek Figma-kor). A kod es a nev csak TESTVEREK kozott egyedi
   * (`unit-path-lookup.ts` fejlece), tehat onmagaban NEM azonosit -- a
   * `departmentPath` MELLETT all, nem helyette.
   */
  departmentCode: string | null;
  createdAt: Date;
  worksheetCount: number;
  /** MAINTENANCE sornal: minden munkalap legutolso verzioja alairt (nincs munkalap: false); hibajegynel hianyzik. */
  maintenanceDone?: boolean;
  /** A rejtes idopontja, vagy `null`. A felulet ebbol csinal jelolot. */
  hiddenAt: Date | null;
  /**
   * A JEGYRE DELEGALT KOLLEGAK -- UGYANAZ A SOR-ALAK, MINT A RESZLETLAPON
   * (`detail()` `assignees` valasztasa), hogy a NEV-fordítás (`personDisplayName`)
   * egy helyen, a service retegben alljon, ne a repository ketszer.
   */
  assignees: { userId: string; assignedAt: Date; user: NamedPerson }[];
}

@Injectable()
export class ServiceJobsRepository {
  private readonly database = prisma;
  async openerDisplayName(id: string) {
    return (
      (
        await this.database.user.findUnique({
          where: { id },
          select: { displayName: true },
        })
      )?.displayName ?? null
    );
  }

  /**
   * A JEGY REJTESE VAGY VISSZAALLITASA -- ES A LAPJAIT NEM VISZI MAGAVAL.
   *
   * Egy jegy alatt allhat VALODI munkalap, es a lanc (jegy -> lap ->
   * teljesitesi igazolas -> szamla) ep marad. A rejtes PER SOR megy, mind a ket
   * modellen kulon.
   *
   * A VISSZAVONAS MIND A KET MEZOT NULLAZZA, ugyanugy, mint a munkalapnal: egy
   * mar nem rejtett soron alldogalo regi rejto-nev tenynek latszik.
   */
  async setHidden(
    id: string,
    hiddenAt: Date | null,
    hiddenById: string | null,
  ): Promise<void> {
    await this.database.serviceJob.update({
      where: { id },
      data: { hiddenAt, hiddenById: hiddenAt ? hiddenById : null },
    });
  }

  /**
   * A HELYSZIN A PARTNERE-E. Egy sor, egy kerdes: a `WorksheetDepartment`
   * `customerId` mezoje KOTELEZO, tehat a talalat hianya vagy azt jelenti,
   * hogy az egyseg nem letezik, vagy azt, hogy mas partnere. A ket eset a
   * hivonak ugyanaz a valasz, es szandekosan: a letezes sem szivaroghat ki egy
   * masik partner egysegerol.
   */
  async departmentBelongsToCustomer(
    departmentId: string,
    customerId: string,
  ): Promise<boolean> {
    const found = await this.database.worksheetDepartment.findFirst({
      where: { id: departmentId, customerId },
      select: { id: true },
    });
    return found !== null;
  }

  /**
   * A szerződés és a szervizmunka ugyanahhoz a `Customer` sorhoz kötődik.
   * Nem a partner-felület `supplierId` útvonala a tulajdonosi tengely: az
   * adatmodellben a munka és a szerződés is a vevőé.
   */
  /** A szerződés fajtája, ha ehhez a partnerhez tartozik; különben `null`. */
  async contractKindForCustomer(
    contractId: string,
    customerId: string,
  ): Promise<"MAINTENANCE" | "PURCHASE" | "REPAIR" | null> {
    const found = await this.database.contract.findFirst({
      where: { id: contractId, customerId },
      select: { kind: true },
    });
    return found?.kind ?? null;
  }

  /**
   * MELYIK MEGADOTT ESZKOZ NEM ALL A HELYSZIN RESZFAJABAN.
   *
   * A VALASZ A HIANYZOK LISTAJA, NEM EGY IGEN-NEM. Aki elutasitast kap, azt
   * akarja tudni, HANY eszkoz esett ki -- egy puszta "nem jo" ugyanolyan
   * hasznalhatatlan, mint a nema elfogadas.
   *
   * KET LEPES, mert a fa melysege nem korlatos, es a Prisma rekurziv
   * lekerdezest nem tud kifejezni: egy koteg sor, majd egy tiszta bejaras
   * (`collectUnitSubtreeIds`). Ugyanaz a minta, amit az eszkoz-lista szuroje
   * hasznal -- a ket helyen ugyanaz a fuggveny jar be, tehat a felajanlott es
   * az elfogadott halmaz nem tud elcsuszni egymastol.
   *
   * A NEM LETEZO HELYSZIN ONMAGARA SZUKUL, es akkor minden eszkoz "kivul" lesz.
   * Ez a helyes irany: a hivas elutasit, ahelyett hogy egy elgepelt azonositora
   * BARMIT atengedne.
   */
  /**
   * A SZABALY 2026-09-15 OTA KOZOS FUGGVENYBEN ALL
   * (`common/assets-in-department.ts`), mert a MUNKALAP felvitele is ugyanezt
   * kerdezi. Ez a metodus megmarad, hogy a hivoi ne valtozzanak -- de a
   * szabalybol csak EGY peldany van.
   */
  /**
   * HONNAN NYITOTTAK A JEGYET: az eszkoz elhelyezese, egy lekerdezessel.
   *
   * A SZALLITO TULAJDONOSNAL A TUKOR-SORT ADJA VISSZA, nem a szallito
   * azonositojat. A jegy partnere `Customer`, az eszkozé lehet `Supplier` -- es
   * a ketto kozott a `Supplier.customerId` tukor-sor all, amit a rendszer maga
   * tart szinkronban (`syncWorksheetMirror`). Ha a kliens a szallito
   * azonositojat kapna es azt kuldene vissza, egy NEM LETEZO partnerre nyitna
   * jegyet -- es a hiba csak a mentesnel latszana.
   *
   * A TUKOR HIANYOZHAT: csak szerviz-jelolt partnerre keletkezik. A `null` itt
   * nem hiba, hanem valasz: a jegy partner nelkul szuletik, es a felulet ezt ki
   * is mondja.
   */
  async placementOfAsset(assetId: string): Promise<{
    customerId: string | null;
    departmentId: string | null;
  } | null> {
    const asset = await prisma.asset.findUnique({
      where: { id: assetId },
      select: {
        customerId: true,
        departmentId: true,
        supplier: { select: { customerId: true } },
      },
    });
    if (!asset) return null;
    return {
      customerId: asset.customerId ?? asset.supplier?.customerId ?? null,
      departmentId: asset.departmentId,
    };
  }

  async assetsOutsideDepartment(
    assetIds: readonly string[],
    departmentId: string,
  ): Promise<string[]> {
    return assetsOutsideDepartment(assetIds, departmentId);
  }

  /**
   * A MAR LETREJOTT JEGY, A HELYSZINI BEJELENTES KULCSA ALAPJAN.
   *
   * Ugyanazt az alakot adja vissza, mint a `create`, mert a hivo szamara a ket
   * eset UGYANAZ: a bejelentes EGY jegyet jelent, akkor is, ha ketszer erkezett
   * meg.
   */
  async byClientOperationId(clientOperationId: string) {
    return this.database.serviceJob.findUnique({
      where: { clientOperationId },
      select: { id: true, jobNumber: true },
    });
  }

  async create(input: {
    jobNumber: string;
    title: string;
    description: string | null;
    reporterPersonName?: string | null;
    customerId: string | null;
    departmentId: string | null;
    assetIds: readonly string[];
    actorUserId: string;
    assigneeIds: readonly string[];
    kind: "REPAIR" | "MAINTENANCE";
    maintenanceKind?: "PREVENTIVE" | "GENERAL" | null;
    contractId: string | null;
    /** A helyszini bejelentes idempotencia-kulcsa; a weben nincs ilyen. */
    clientOperationId?: string | null;
  }) {
    // A KELETKEZÉS IS ESEMÉNY, és a naplóba is bekerül - egy tranzakcióban.
    // Külön írva a kettő szétcsúszhatna: egy jegy, aminek nincs első sora a
    // naplóban, úgy néz ki, mintha a semmiből lépett volna tovább.
    try {
      return await this.insert(input);
    } catch (error) {
      /**
       * A KET PARHUZAMOS KERES ESETE, ES EZ NEM HIBA.
       *
       * A szolgaltatas eloszor RAKERES a kulcsra; a kereses es ez a beszuras
       * kozott viszont eltelik ido. Ha ugyanaz a bejelentes ketszer erkezik
       * egyszerre, a masodik itt hasal el az EGYEDI INDEXEN -- es ilyenkor a
       * hivo ugyanazt a valaszt kapja, mint az elso.
       *
       * A SZURES SZUK: kizarolag a `clientOperationId` utkozese. Egy
       * JEGYSZAM-utkozes VALODI hiba (ket kerés ugyanarra a sorszamra), es
       * hangosan kell elbuknia -- azt ez az ag nem nyeli el.
       */
      if (
        input.clientOperationId &&
        isPrismaUniqueConstraintViolation(error, "clientOperationId")
      ) {
        const meglevo = await this.byClientOperationId(input.clientOperationId);
        if (meglevo) return meglevo;
      }
      throw error;
    }
  }

  createInTransaction(
    input: Parameters<ServiceJobsRepository["create"]>[0],
    transaction: Prisma.TransactionClient,
  ) {
    return this.insert(input, transaction);
  }

  private insert(
    input: {
      jobNumber: string;
      title: string;
      description: string | null;
      reporterPersonName?: string | null;
      customerId: string | null;
      departmentId: string | null;
      assetIds: readonly string[];
      actorUserId: string;
      assigneeIds: readonly string[];
      kind: "REPAIR" | "MAINTENANCE";
      maintenanceKind?: "PREVENTIVE" | "GENERAL" | null;
      contractId: string | null;
      clientOperationId?: string | null;
    },
    database: Pick<Prisma.TransactionClient, "serviceJob"> = this.database,
  ) {
    return database.serviceJob.create({
      data: {
        jobNumber: input.jobNumber,
        clientOperationId: input.clientOperationId ?? null,
        title: input.title,
        description: input.description,
        customerId: input.customerId,
        /**
         * `!` -- MEG MINDIG ISMERT, NYITOTT KOCKAZAT, NEM GARANCIA -- DE A
         * DONTES, AMITOL FUGGOTT, MAR MEGVAN.
         *
         * A "partner nelkuli jegy" zart kor (a `customerId` SOHA nem tud
         * helyszint kapni, mert helyszin csak partnernek van) 2026-09-23-ig
         * NYITOTT kerdes volt: lehet-e egyaltalan partner nelkuli jegy. Balazs
         * dontese (06:53, "Kotelezo") ezt lezarta: NEM lehet. Innentol minden
         * jegynek lesz partnere, tehat a `departmentId` ELMELETBEN mindig
         * levezethetove valik.
         *
         * A KIKENYSZERITES VISZONT MEG HATRAVAN, ES EZ SZANDEKOS SORREND:
         * Balazs kerese szerint az API-szintu validacio (egy Asset-CUSTOMER_
         * OWNER-hez hasonlo `assetDepartmentPresenceRefusal`-szeru orzo a
         * ServiceJob-on) es a `department_required` migracio elettartama a
         * MOBIL KIADAS UTAN kezdodik, nem elotte -- lasd a
         * `CreateServiceJobDto` fejleceben.
         *
         * A `!` TEHAT MA IS CSAK A TIPUSHIBAT oldja fel, NEM VALTOZTAT a
         * futasideju viselkedesen: ha `input.departmentId` valoban `null`, ez
         * a hivas MA IS, EZUTAN IS a NOT NULL megkotesbe futna. Amint az
         * emlitett orzo bekerul, ez a sor -- es ez a jegyzet -- torlendo.
         */
        departmentId: input.departmentId!,
        kind: input.kind,
        maintenanceKind: input.maintenanceKind ?? null,
        contractId: input.contractId,
        // A NYITO A JEGYEN, NEM CSAK A NAPLOBAN. Ugyanaz az aktor kerul mindket
        // helyre, egy tranzakcioban -- de a naplo aktora `SetNull` egy kesobbi
        // felhasznalo-torlesnel, ez a mezo pedig megmarad. A ketto tehat nem
        // duplikacio: mas a feladatuk es mas a sorsuk.
        openedById: input.actorUserId,
        reporterPersonName: input.reporterPersonName?.trim() || null,
        events: {
          create: {
            // `fromStatus` nincs: a keletkezésnek nincs előzménye.
            toStatus: "NEW",
            actorUserId: input.actorUserId,
          },
        },
        // AZ ESZKOZOK UGYANEBBEN A TRANZAKCIOBAN. Kulon irva a ketto
        // szetcsuszhatna: egy jegy, aminek a kapcsolt eszkozei csak masodpercek
        // mulva jelennek meg, ugy nez ki, mintha nelkuluk nyitottak volna --
        // es egy megszakadt masodik iras eszrevetlenul hagyna a jegyet urest.
        assets: {
          create: input.assetIds.map((assetId) => ({ assetId })),
        },
        // A DELEGALAS UGYANEBBEN A TRANZAKCIOBAN, ugyanabbol az okbol, amiert
        // a naplo elso sora is itt keletkezik: kulon hivaskent a masodik fele
        // elbukhatna (halozat, jogosultsag, elgepelt azonosito), es epp az a
        // delegalatlan jegy maradna, amit a felvivo mar kiadottnak hisz.
        assignees: {
          create: input.assigneeIds.map((userId) => ({
            userId,
            assignedById: input.actorUserId,
          })),
        },
      },
      select: { id: true, jobNumber: true },
    });
  }

  /**
   * KIT LEHET A JEGYRE DELEGALNI -- a bekuldott halmazbol azok, akik szabad.
   *
   * A szabaly nem itt all, hanem a `common/service-assignment.js` fajlban,
   * ugyanaz, amit a munkalap felelos-kiosztasa hasznal. Ket felteteltol fugg:
   * a kollega AKTIV legyen, es a szerepkore engedje a szerviz kezeleset.
   *
   * URES BEMENETRE URES HALMAZ, lekerdezes NELKUL: egy `in: []` szuro minden
   * sort kizarna, tehat ugyanaz jonne vissza -- csak egy felesleges korrel.
   */
  /**
   * A MÁR RAJTA LÉVŐ FELELŐSÖK (a jelenlegi sorok azonosítói): a mentés ezeket NEM kérdőjelezi meg újra. Egy gépi fiók
   * (`isServiceAccount`) ma már nem osztható újra, de a rá korábban kiosztott sor megmarad, és nem akadályozza a többi felelős mentését.
   */
  async currentAssigneeIds(id: string): Promise<Set<string>> {
    const rows = await this.database.serviceJobAssignee.findMany({
      where: { serviceJobId: id },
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
   * A JEGY DELEGALTJAINAK BEALLITASA. A bekuldott lista a teljes nevsor: aki
   * nincs rajta, lekerul.
   *
   * A MAR FENT LEVO SOROKHOZ NEM NYULUNK (`skipDuplicates`), es ez nem
   * takarekossag: az `assignedAt` az egyetlen jel arrol, ki KERULT UJONNAN a
   * jegyre. Ha minden mentes ujrairna az osszes sort, az ertesites ("uj
   * hibajegyed van") minden szerkesztesnel mindenkinek ujra kimenne.
   *
   * AZT JELENTI VISSZA, KI UJ A JEGYEN, nem azt, ki all rajta. A hivo ez
   * alapjan ertesit, es a kulonbseg dont arrol, hallgat-e a telefon: ugyanazt a
   * jegyet ketszer mentve, vagy egy masodik kollegat hozzaadva nem szabad
   * megrezegtetni azt, aki mar rajta volt. Az osszevetes a TRANZAKCION BELUL
   * tortenik, az iras elotti sorokhoz kepest.
   */
  async setAssignees(input: {
    serviceJobId: string;
    userIds: readonly string[];
    actorUserId: string;
  }): Promise<{ ok: boolean; added: string[] }> {
    return this.database.$transaction(async (transaction) => {
      const job = await transaction.serviceJob.findUnique({
        where: { id: input.serviceJobId },
        select: { id: true, kind: true },
      });
      if (!job) return { ok: false, added: [] };

      const before = await transaction.serviceJobAssignee.findMany({
        where: { serviceJobId: input.serviceJobId },
        select: { userId: true },
      });
      const alreadyAssigned = new Set(before.map((row) => row.userId));

      await transaction.serviceJobAssignee.deleteMany({
        where: {
          serviceJobId: input.serviceJobId,
          ...(input.userIds.length > 0
            ? { userId: { notIn: [...input.userIds] } }
            : {}),
        },
      });

      if (input.userIds.length > 0) {
        await transaction.serviceJobAssignee.createMany({
          data: input.userIds.map((userId) => ({
            serviceJobId: input.serviceJobId,
            userId,
            assignedById: input.actorUserId,
          })),
          skipDuplicates: true,
        });
      }

      // A KARBANTARTÁSI LAP FELELŐSEI ÁTMENNEK A MUNKALAPJAIRA, amelyek követik őket (kártya d91005e9, Luca 2026-11-19):
      // ugyanabban a tranzakcióban, hogy a lap és a munkalapjai ne mutassanak két különböző kiosztást. Csak a követő
      // munkalapok (a `followsJobAssignees` igaz: a nyitáskor a lap felelősei voltak, és senki nem írta át őket), a
      // többi, köztük minden már meglévő munkalap érintetlen. Értesítést ez nem küld: a lap új felelősei a lap saját
      // értesítését kapják, a munkalapé másodszor ugyanazt zörgetné.
      if (job.kind === "MAINTENANCE") {
        // SORZÁR, HOGY EGY EGYIDEJŰ KÉZI MENTÉS NE VESZHESSEN EL (barracuda, #2743 B): a munkalap kézi mentése először a
        // `followsJobAssignees` mezőt állítja hamisra (sorzárat vesz), a követők kiválasztása pedig megvárja azt, és az
        // ELKÖTÖTT állapotot olvassa: a már felülbírált munkalap nem követő többé, a lap nem ír a kézi kiosztás fölé.
        const following = await transaction.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Worksheet"
          WHERE "serviceJobId" = ${input.serviceJobId} AND "followsJobAssignees" = true
          ORDER BY "id"
          FOR UPDATE
        `;
        for (const worksheet of following) {
          await transaction.worksheetAssignee.deleteMany({
            where: {
              worksheetId: worksheet.id,
              ...(input.userIds.length > 0
                ? { userId: { notIn: [...input.userIds] } }
                : {}),
            },
          });
          if (input.userIds.length > 0)
            await transaction.worksheetAssignee.createMany({
              data: input.userIds.map((userId) => ({
                worksheetId: worksheet.id,
                userId,
                assignedById: input.actorUserId,
              })),
              skipDuplicates: true,
            });
        }
      }

      return {
        ok: true,
        added: input.userIds.filter((userId) => !alreadyAssigned.has(userId)),
      };
    });
  }

  /**
   * EGYSEGEK TELJES UTJA, KOTEGBEN.
   *
   * Azert kell, mert egy utkozes-uzenet csak akkor hasznalhato, ha MEGMONDJA,
   * hol all ma az eszkoz -- a puszta egyseg-nev ket tavoli ag alatt ugyanaz
   * lehet (ADR-010). Egy kozos hivas, nem eszkozonkent egy.
   */
  async unitPathsOf(
    departmentIds: (string | null | undefined)[],
  ): Promise<Map<string, string[]>> {
    return unitPathsFor(this.database, departmentIds);
  }

  /**
   * A JEGYHEZ KOTOTT MUNKALAPOK, A HELYSZIN ATVEZETESEHEZ.
   *
   * MIERT KELL A `number`, ES MIERT AZ A HATAR: a munkalap-szamot a lezaras
   * osztja ki, es az ELSO TAGJA A HELYSZIN KODJA (`buildWorksheetNumber`; a
   * sema jegyzete szerint "csak lezart lapnal"). Egy MAR SZAMOZOTT lapot tehat
   * nem mozgathatunk: a szama olyan helyszint nevezne meg, ahol a lap mar nem
   * all -- es a szam a lap azonossaga, kinyomtatva es atadva.
   *
   * A hatar ezert ADAT (van-e szam), nem ALLAPOT-nev. Az elso valtozat a
   * SIGNED verziora szurt volna; az az AWAITING_SIGNATURE es a REJECTED lapokat
   * mozgatta volna, holott azok mar szamozottak (merve 2026-09-16).
   *
   * AZ ESZKOZ SAJAT HELYSZINE IS JON: enelkul a hivo eszkozonkent kerdezne
   * vissza, hogy MEGNEVEZHESSE, hol all ma az, ami az uj reszfan kivul esne.
   */
  async worksheetsForPlacement(serviceJobId: string): Promise<
    {
      id: string;
      number: string | null;
      subject: string | null;
      departmentId: string;
      assets: {
        assetId: string;
        assetNumber: string;
        assetName: string;
        assetDepartmentId: string | null;
      }[];
    }[]
  > {
    const rows = await this.database.worksheet.findMany({
      /**
       * A REJTETT LAP A JEGY ALATT SEM JELENIK MEG, ES ITT NINCS KAPCSOLO.
       *
       * Ez lista, csak egy reszletlapon belul -- es pont az a hely, ahol a
       * probalapok a legjobban zavarnak. A lap SAJAT reszletlapja tovabbra is
       * elerheto azonositoval; az egyedi lekeresre a rejtes nem szol.
       *
       * AMIT EZ JELENT, KIMONDVA: egy rejtett lapot a jegy alatt nem lehet
       * visszahozni kapcsoloval. Elo kell venni a munkalap-listabol, a
       * "Rejtettek is" jelolovel -- ott van az egyetlen hely, ahol a rejtes
       * visszavonhato, es ez szandekos: EGY hely, ahol a visszavonas tortenik.
       */
      where: { ...NOT_HIDDEN, serviceJobId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        number: true,
        departmentId: true,
        // A LAP NEVE A LEGFRISSEBB VERZIOJAROL JON, ugyanugy, ahogy a jegy
        // reszletlapjan: a nev a verzion lakik, nem a lapon.
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { subject: true },
        },
        assets: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            assetId: true,
            asset: {
              select: {
                assetNumber: true,
                name: true,
                departmentId: true,
              },
            },
          },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      subject: row.versions[0]?.subject ?? null,
      departmentId: row.departmentId,
      assets: row.assets.map((link) => ({
        assetId: link.assetId,
        assetNumber: link.asset.assetNumber,
        assetName: link.asset.name,
        assetDepartmentId: link.asset.departmentId,
      })),
    }));
  }

  /**
   * A JEGY HELYSZINE ES AZ OTT ALLO ESZKOZOK, EGY TRANZAKCIOBAN.
   *
   * === MIERT EGY TRANZAKCIO, ES NEM KET IRAS ===
   *
   * A ketto kozott a jegy egy OLYAN allapotban allna, amit a felvitel sosem
   * enged meg: uj helyszin a regi eszkozokkel (vagy forditva). Ha a masodik
   * iras elhasal (halozat, egyedi kulcs, leallas), az az allapot ITT MARAD --
   * es semmi nem hibas rajta ranezesre, tehat senki nem keresne.
   *
   * === A MAR FENT LEVO SOROKHOZ NEM NYULUNK (`skipDuplicates`) ===
   *
   * Ugyanaz az indok, mint a delegalasnal: a `createdAt` az egyetlen jel arrol,
   * mikor KERULT a jegyre egy eszkoz, es azt a felulet ki is irja
   * (`attachedAt`). Ha minden mentes ujrairna az osszes sort, minden
   * helyszin-modositas "ma csatoltnak" mutatna egy honapja rajta allo eszkozt.
   *
   * === A BEKULDOTT LISTA A TELJES HALMAZ ===
   *
   * Aki nincs rajta, lekerul. Ures listat kuldeni SZABAD -- az kimondott
   * szandek (a `notIn` ilyenkor elmarad, tehat MINDET leveszi).
   *
   * A HIANYZO JEGY `false`-t ad, nem kivetelt: a hivo dolga eldonteni, mit mond
   * rola -- es a szolgaltatas ugyanazt a 404-et adja, mint a tobbi uton.
   */
  /**
   * VAN-E A JEGYEN MUNKALAP -- A PARTNER-HATARHOZ.
   *
   * REJTETT LAPOT IS SZAMOL, ES EZ SZANDEKOS. A fajl tobb helyen szur a
   * `NOT_HIDDEN` feltetellel (a jegy alatti LISTA is), de az MAS kerdesre
   * valaszol: hogy mit MUTATUNK. A hatar a lap LETEZESEROL szol -- egy rejtett
   * lap is lap, es ha nem szamolna, a partner egy olyan jegy leirasat irhatna
   * at, amin mar all munka.
   *
   * ES AZERT NEM A RESZLETLAPBOL JON: a `ServiceJobDetail` NEM visel
   * `worksheets` mezot (merve 2026-09-22: a lapjai a `timeline`-ba olvadnak),
   * tehat egy onnan vett darabszam nem is letezik.
   */
  /**
   * KINEL VAN BEJELOLVE EGY ERTESITESI SZEREP.
   *
   * EGY HELYEN ALL, ES A HIVO ADJA TOVABB. Ugyanez a halmaz kell a PUSH-hoz es
   * a LEVELHEZ is; ket kulon lekerdezes kozott a halmaz meg is valtozhatna, es
   * akkor a push egy embernek menne ki, a level egy masiknak -- ugyanarrol a
   * jegyrol.
   *
   * CSAK AKTIV FELHASZNALO. Egy kilepett kollega sora megmaradhat (a szerep
   * beallitas, nem esemeny), de kuldes nem mehet neki -- ugyanaz a szabaly,
   * amit a nyito-ertesites is alkalmaz (`opener.isActive`).
   *
   * A RENDEZES DETERMINALT: azonos nev mellett az azonosito dont. A kuldesnek
   * mindegy, a meresnek nem -- enelkul ugyanaz a hivas ket sorrendet adhatna.
   */
  async notificationRoleRecipients(role: NotificationRole): Promise<
    {
      id: string;
      email: string;
      displayName: string;
    }[]
  > {
    const sorok = await this.database.userNotificationRole.findMany({
      where: { role, user: { isActive: true } },
      select: {
        user: { select: { id: true, email: true, displayName: true } },
      },
      orderBy: [{ user: { displayName: "asc" } }, { userId: "asc" }],
    });
    return sorok.map((sor) => sor.user);
  }

  /** Az ugyfel rovidítése a jegyrol -- a push cimehez es a levelhez. */
  async partnerCodeOf(serviceJobId: string): Promise<string | null> {
    const sor = await this.database.serviceJob.findUnique({
      where: { id: serviceJobId },
      select: { customer: { select: { worksheetPartnerCode: true } } },
    });
    return sor?.customer?.worksheetPartnerCode ?? null;
  }

  /**
   * VAN-E A LAPNAK ELFOGADOTT ALÁÍRÁSA (kártya c8f4ec0c): a lap saját munkalapjai és a hozzá kapcsoltak közül bármelyiké. Az elfogadott aláírás már
   * léptette az eszközök esedékességét a lap fajtájára, tehát a fajta utána nem írható át: a léptetett dátum nem vonódna vissza.
   */
  async hasAcceptedSignature(serviceJobId: string): Promise<boolean> {
    const count = await this.database.worksheetVersionSignature.count({
      where: acceptedSignatureWhere(serviceJobId),
    });
    return count > 0;
  }

  /** A lap lépései és a létrehozás ideje (kártya e8d15fd8): a rögzítés a mostani állapotból számol. */
  async maintenanceStepState(serviceJobId: string) {
    const row = await this.database.serviceJob.findUnique({
      where: { id: serviceJobId },
      select: {
        createdAt: true,
        removedAt: true,
        atServiceAt: true,
        reinstalledAt: true,
        commissionedAt: true,
      },
    });
    if (!row) return null;
    return {
      createdAt: row.createdAt,
      steps: {
        REMOVED: row.removedAt,
        AT_SERVICE: row.atServiceAt,
        REINSTALLED: row.reinstalledAt,
        COMMISSIONED: row.commissionedAt,
      },
    };
  }

  /**
   * A LÉPÉSEK ÍRÁSA A NAPLÓSORRAL EGY TRANZAKCIÓBAN, A LAP SORÁNAK ZÁRA ALATT (barracuda, #3101 maradék; acrobot 64063). A fajtát a zár alatt olvassuk újra, ugyanazt a sort
   * zárolva, mint a fajta-átállítás: egy közben átállított lapra nem írunk lépést, és ennek külön neve van (`NOT_GENERAL`), hogy a hívó 409-et mondjon, ne a 404-et, ami
   * "nincs ilyen lap"-ot jelentene.
   */
  async setMaintenanceSteps(input: {
    serviceJobId: string;
    data: {
      removedAt?: Date;
      atServiceAt?: Date;
      reinstalledAt?: Date;
      commissionedAt?: Date;
    };
    note: string;
    actorUserId: string | null;
  }): Promise<SetMaintenanceStepsOutcome> {
    return this.database.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<
        { kind: string; maintenanceKind: string | null }[]
      >`
        SELECT "kind", "maintenanceKind" FROM "ServiceJob"
        WHERE "id" = ${input.serviceJobId}
        FOR UPDATE`;
      const current = locked[0];
      if (!current || current.kind !== "MAINTENANCE") return "NOT_FOUND";
      if (current.maintenanceKind !== "GENERAL") return "NOT_GENERAL";
      await transaction.serviceJob.update({
        where: { id: input.serviceJobId },
        data: input.data,
      });
      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.serviceJobId,
          kind: "FIELDS_EDITED",
          note: input.note,
          actorUserId: input.actorUserId,
        },
      });
      return "OK";
    });
  }

  /** A szervizben keletkezett külső munkalapok: az eszközök iratai, a laphoz kötve (kártya e8d15fd8). */
  async serviceWorksheetsOf(serviceJobId: string) {
    return this.database.assetDocument.findMany({
      where: { serviceJobId, type: "SERVICE_WORKSHEET" },
      select: {
        id: true,
        assetId: true,
        fileName: true,
        contentType: true,
        sizeBytes: true,
        createdAt: true,
        asset: { select: { assetNumber: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * A FAJTA ÍRÁSA A NAPLÓSORRAL, A LAP SORÁNAK ZÁRA ALATT (barracuda, #3086; acrobot 64045). A határt itt, a zár alatt döntjük el, nem előtte: az elfogadott aláírás és a
   * rögzített lépések ellenőrzése és az írás UGYANABBAN a tranzakcióban áll, és a munkalap aláírása ugyanezt a sort zárolja (`advanceAssetMaintenance`), tehát egy pont akkor
   * beérkező aláírás nem léptetheti az eszközöket a régi fajtára egy már átállított lapon.
   */
  async setMaintenanceKind(input: {
    serviceJobId: string;
    maintenanceKind: "PREVENTIVE" | "GENERAL";
    note: string;
    actorUserId: string | null;
  }): Promise<SetMaintenanceKindOutcome> {
    return this.database.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "ServiceJob"
        WHERE "id" = ${input.serviceJobId} AND "kind" = 'MAINTENANCE'
        FOR UPDATE`;
      if (locked.length !== 1) return "NOT_FOUND";
      const row = await transaction.serviceJob.findUniqueOrThrow({
        where: { id: input.serviceJobId },
        select: {
          removedAt: true,
          atServiceAt: true,
          reinstalledAt: true,
          commissionedAt: true,
        },
      });
      if (
        row.removedAt ||
        row.atServiceAt ||
        row.reinstalledAt ||
        row.commissionedAt
      )
        return "STEPS_RECORDED";
      const signed = await transaction.worksheetVersionSignature.count({
        where: acceptedSignatureWhere(input.serviceJobId),
      });
      if (signed > 0) return "SIGNED";
      await transaction.serviceJob.update({
        where: { id: input.serviceJobId },
        data: { maintenanceKind: input.maintenanceKind },
      });
      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.serviceJobId,
          kind: "FIELDS_EDITED",
          note: input.note,
          actorUserId: input.actorUserId,
        },
      });
      return "OK";
    });
  }

  async hasWorksheet(serviceJobId: string): Promise<boolean> {
    const darab = await this.database.worksheet.count({
      where: { serviceJobId },
    });
    return darab > 0;
  }

  /**
   * A JEGY MEZOINEK IRASA, A NAPLOSORRAL EGY TRANZAKCIOBAN.
   *
   * A HATART NEM ITT DONTJUK EL: azt a `descriptionEditBlocker` mondja meg, a
   * szolgaltatasban. Ez a metodus AZT irja, amit kapott -- egy masodik
   * hatar-ellenorzes itt csak azt jelentene, hogy a szabaly ket helyen all.
   */
  async updateFields(input: {
    serviceJobId: string;
    /**
     * CSAK AZ ERKEZETT MEZOK IRODNAK. A `title` es a `description` kulon
     * elhagyhato: a hianyuk azt jelenti, hogy NE NYULJ hozzajuk. A
     * `description` `null` erteke viszont ERVENYES -- az az urites.
     */
    fields: { title?: string; description?: string | null };
    /** A naplosor szovegehez: MI valtozott. A hivo allitja ossze. */
    note: string;
    actorUserId: string | null;
  }): Promise<boolean> {
    return this.database.$transaction(async (transaction) => {
      const frissitett = await transaction.serviceJob.updateMany({
        where: { id: input.serviceJobId },
        data: input.fields,
      });
      if (frissitett.count !== 1) return false;

      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.serviceJobId,
          kind: "FIELDS_EDITED",
          note: input.note,
          actorUserId: input.actorUserId,
        },
      });
      return true;
    });
  }

  async setPlacement(input: {
    serviceJobId: string;
    departmentId: string;
    assetIds: readonly string[];
    /**
     * A JEGYHEZ KOTOTT, MOZGATHATO LAPOK -- azok, amiknek MEG NINCS SZAMUK.
     *
     * A hivo valogatja ki oket (`worksheetsForPlacement`), es nem ez a metodus:
     * a hatar indoka ott all leirva, es egy masodik peldany ITT pontosan ott
     * csuszna el, ahol senki nem nezi. Ures lista ervenyes: a jegynek nem kell
     * lapja.
     */
    worksheetIds: readonly string[];
    /** A naplosorhoz. Nullazhato: a naplo aktora `SetNull` a torlesnel. */
    actorUserId: string | null;
  }): Promise<boolean> {
    return this.database.$transaction(async (transaction) => {
      const job = await transaction.serviceJob.findUnique({
        where: { id: input.serviceJobId },
        select: { id: true },
      });
      if (!job) return false;

      await transaction.serviceJob.update({
        where: { id: input.serviceJobId },
        data: { departmentId: input.departmentId },
      });

      /**
       * A NAPLO EDDIG HALLGATOTT EROL, ES EZ RES VOLT.
       *
       * Merve 2026-09-22: a helyszin-atvezetes NULLA naplosort irt, pozitiv
       * kontrollal (a `move` ag ugyanebben a fajlban ir esemenyt). Egy jegy
       * helyszine es eszkozei tehat csendben atirhatoak voltak, es a lap azt
       * allitotta, hogy mindig ez volt.
       *
       * UGYANABBAN A KORBEN KERULT BE, MINT A MEZO-SZERKESZTES naplosora, es
       * ez nem kenyelem: egy naplo, ami a KISEBB valtozast rogziti es a
       * NAGYOBBAT nem, rosszabb a naplo hianyanal -- teljesseget sugall.
       *
       * A `kind` KIIRVA ALL. Az alapertelmezese `STATUS_CHANGE`, tehat egy
       * kihagyott mezo nem hianykent jelenne meg, hanem ALLAPOTVALTASKENT --
       * es azt a `ServiceJobEvent_status_change_has_to_status` megkotes is
       * elutasitana, mert `toStatus` nelkul allna.
       */
      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.serviceJobId,
          kind: "FIELDS_EDITED",
          note: "A helyszín és az érintett eszközök módosultak.",
          actorUserId: input.actorUserId,
        },
      });

      await transaction.serviceJobAsset.deleteMany({
        where: {
          serviceJobId: input.serviceJobId,
          ...(input.assetIds.length > 0
            ? { assetId: { notIn: [...input.assetIds] } }
            : {}),
        },
      });

      if (input.assetIds.length > 0) {
        await transaction.serviceJobAsset.createMany({
          data: input.assetIds.map((assetId) => ({
            serviceJobId: input.serviceJobId,
            assetId,
          })),
          skipDuplicates: true,
        });
      }

      /**
       * ES A HELYSZIN ATMEGY A MOZGATHATO LAPOKRA IS, UGYANEBBEN A
       * TRANZAKCIOBAN.
       *
       * Balazs merese, 2026-09-16: "a hibajegynel meg tudtam valtoztatni a
       * helyszint. de a mar hozzakotott munkalapnal nem valtozott meg".
       *
       * KET IRAS, ES A MASODIK NEM ELHAGYHATO: a lap `departmentId` mezoje
       * MELLETT a PISZKOZAT-VERZIO `unitName` mezoje is atall. Az a nev a
       * verzio KIIRASAKOR fagy be (lasd `versionContentData` jegyzetet), tehat
       * egyedul a mezot atirva a lap UJ helyszinen allna, REGI helyszin-nevvel
       * a lapjan -- es ez a mezo a verzio-elteresben is szerepel ("Egyseg"),
       * vagyis a kovetkezo verzio ugy mutatna valtozast, hogy senki nem irt at
       * semmit.
       *
       * CSAK A DRAFT VERZIOKAT irjuk at. Egy szam nelkuli lapnak ma csak ilyen
       * verzioja lehet (a szamot a lezaras osztja), de a szures ITT all, nem a
       * hivo bizalmaban.
       */
      if (input.worksheetIds.length > 0) {
        const egyseg = await transaction.worksheetDepartment.findUnique({
          where: { id: input.departmentId },
          select: { name: true },
        });
        await transaction.worksheet.updateMany({
          where: { id: { in: [...input.worksheetIds] } },
          data: { departmentId: input.departmentId },
        });
        if (egyseg) {
          await transaction.worksheetVersion.updateMany({
            where: {
              worksheetId: { in: [...input.worksheetIds] },
              status: "DRAFT",
            },
            data: { unitName: egyseg.name },
          });
        }
      }

      return true;
    });
  }

  /**
   * EGY FELHASZNALO LATHATOSAGI EGYSEGEI, A RESZFAVAL EGYUTT.
   *
   * KET LEPES, es a masodik tiszta fuggveny: a Prisma rekurziv lekerdezest nem
   * tud kifejezni, a fa melysege viszont nem korlatos. Ugyanaz az alak, mint a
   * `service-assets` oldalan -- ket kulonbozo bejaras ugyanarra a fara ket
   * kulonbozo valaszt tudna adni.
   *
   * URES HALMAZ IS ERVENYES VALASZ, es nem hiba: aki meg nem kapott
   * hozzarendelest -- vagy akinek a partnere alatt nincs alegyseg, mert nincs
   * tukor-vevo sora -- csak a SAJAT nyitott jegyeit latja. A szuro erre az agra
   * kulon fel van keszitve.
   */
  async assignedUnitIds(userId: string): Promise<string[]> {
    return assignedUnitIdsFor(userId);
  }

  /**
   * A HOZZARENDELESHEZ SZUKSEGES HAROM ADAT, EGY KORBEN.
   *
   * Kulon lekerdezesekkel ugyanez harom kor lenne, es a kozottuk eltelt idoben a
   * partner tukor-sora megvaltozhatna -- egy ellenorzes, ami mas allapoton dont,
   * mint amin ir, nem ellenorzes.
   */
  async assignmentContext(userId: string, departmentId: string) {
    const [user, unit] = await Promise.all([
      this.database.user.findUnique({
        where: { id: userId },
        // A VEVO-KOTES IS KELL: a mai partner-fiokok tobbsege vevohoz kotott,
        // es az orzo azon az agon dont.
        select: { supplierId: true, customerId: true },
      }),
      this.database.worksheetDepartment.findUnique({
        where: { id: departmentId },
        select: { customerId: true },
      }),
    ]);
    if (!user || !unit) return null;
    const supplier = user.supplierId
      ? await this.database.supplier.findUnique({
          where: { id: user.supplierId },
          select: { customerId: true },
        })
      : null;
    return {
      userSupplierId: user.supplierId,
      userCustomerId: user.customerId,
      supplierMirrorCustomerId: supplier?.customerId ?? null,
      unitCustomerId: unit.customerId,
    };
  }

  /**
   * A FELHASZNALOHOZ VALASZTHATO ALEGYSEGEK.
   *
   * MIERT A SZERVER RAKJA OSSZE, ES NEM A FELULET. A lanc harom lepes:
   * felhasznalo -> szallito -> tukor-vevo sor -> annak alegysegei. A felulet
   * ebbol CSAK az elsot latja (a `UserDetail` a `supplierId` mezot adja), es a
   * masodikhoz nincs utja: a `selectable-partners` valasza `customerId`-t ad,
   * `supplierId`-t nem -- a ketto nem parosithato. Merve, nem feltetelezve.
   *
   * ES HA A FELULET MEGIS OSSZERAKNA, ket forras keletkezne ugyanarra a
   * szabalyra: a `mayAssignUnit` epp ezt a lancot jarja be a MASIK oldalon. Egy
   * kesobbi szigoritas az egyiket javitana, a masikat nem.
   *
   * URES LISTA HAROM KULONBOZO OKBOL JOHET, es mind a harom RENDES allapot:
   * a fiok belsos (nincs szallitoja), a partnernek nincs tukor-vevo sora, vagy
   * a tukor alatt nincs alegyseg. A HIANYZO felhasznalo viszont `null` -- azt
   * a hivo 404-re forditja, mert az elgepelt azonosito nem ugyanaz.
   */
  async selectableUnits(userId: string) {
    const user = await this.database.user.findUnique({
      where: { id: userId },
      select: { supplierId: true, customerId: true },
    });
    if (!user) return null;

    /**
     * A VEVOHOZ KOTOTT FIOK A SAJAT VEVOJE ALEGYSEGEIT VALASZTHATJA -- EGY
     * LEPESBEN, TUKOR NELKUL.
     *
     * MIERT KELL KULON AG: a mai partner-fiokok TOBBSEGE ilyen. A
     * `PARTNER_SERVICE` szerepkor kikotese a `customerId` mezore all, tehat az
     * ujonnan felvett partner-fiokok `supplierId` mezoje NULL -- es a lenti
     * szallitos lancnak EZ az elso feltetele. A valaszto ezert SOHA nem kinalt
     * semmit egy partner-fioknak, akarhany aktiv alegyseg allt a vevo alatt.
     * (Merve 2026-09-17, eles akadaskent: a kepernyo azt irta, hogy "Ehhez a
     * fiokhoz nincs valaszthato alegyseg", miközben a fiok neve mellett ott
     * allt a partner.)
     *
     * A TUKOR-VEVO IT NEM KELL, es ez nem rovidites: a szallitos ag azert jar
     * be harom lepest, mert ott a felhasznalo egy SZALLITOHOZ kotodik, es az
     * alegysegek egy VEVO alatt allnak -- a tukor-sor koti ossze a kettot. Itt
     * a felhasznalo MAR a vevohoz kotodik, tehat nincs mit athidalni.
     *
     * A KET KOTES KIZARJA EGYMAST (`User_at_most_one_partner_check`), tehat ez
     * az ag nem vesz el semmit a szallitostol.
     */
    if (user.customerId !== null) return this.activeUnitsOf(user.customerId);

    if (user.supplierId === null) return [];

    const supplier = await this.database.supplier.findUnique({
      where: { id: user.supplierId },
      select: { customerId: true },
    });
    if (!supplier?.customerId) return [];

    return this.activeUnitsOf(supplier.customerId);
  }

  /**
   * EGY VEVO AKTIV ALEGYSEGEI, EGY HELYEN.
   *
   * KET AG hasznalja (a vevohoz kotott es a szallitohoz kotott fiok), es a
   * KERDES ugyanaz: mi all ez alatt a vevo alatt. Ket masolat eloszor egyezne,
   * aztan az egyikbe bekerulne egy szures, a masikba nem -- es a ket
   * partner-fajta CSENDBEN mast latna.
   */
  private activeUnitsOf(customerId: string) {
    return this.database.worksheetDepartment.findMany({
      where: { customerId, isActive: true },
      orderBy: [{ parentId: "asc" }, { code: "asc" }],
      select: { id: true, name: true, code: true, parentId: true },
    });
  }

  async listAssignments(userId: string) {
    return this.database.userWorksheetDepartment.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: {
        departmentId: true,
        createdAt: true,
        department: { select: { name: true, code: true } },
      },
    });
  }

  /**
   * `createMany` + `skipDuplicates` HELYETT `create`, es ez szandekos: a
   * duplikatum NEM csendes atlepes, hanem hiba. Aki ketszer rendeli hozza
   * ugyanazt, valoszinuleg mast akart -- es egy nema siker elrejtene.
   */
  async addAssignment(userId: string, departmentId: string) {
    return this.database.userWorksheetDepartment.create({
      data: { userId, departmentId },
      select: { departmentId: true },
    });
  }

  async removeAssignment(userId: string, departmentId: string) {
    const result = await this.database.userWorksheetDepartment.deleteMany({
      where: { userId, departmentId },
    });
    return result.count > 0;
  }

  async list(
    scope: ServiceJobListScope,
    visibility: Prisma.ServiceJobWhereInput,
    search: string | undefined,
    kind: "REPAIR" | "MAINTENANCE" | "ALL",
    /**
     * A NEZO AZONOSITOJA, ES KOTELEZO ARGUMENTUM, NEM ELHAGYHATO.
     *
     * A `mine` hatokor ezen all. Ha elhagyhato lenne, egy hivo, aki elfelejti
     * atadni, NEM hibat kapna, hanem egy CSENDBEN URES listat -- ami pontosan
     * ugy nez ki, mint "nincs rad kiosztva semmi".
     */
    viewerUserId: string,
    /**
     * A KARBANTARTÁS FÜLE (f4590db6): csak a még nem kész vagy csak a kész lapok. A SZERVEREN szűr, mert a lista a legújabb kétszázat adja,
     * és a karbantartási lap sosem zárul: kliensoldali szűrésnél épp a régi, beragadt "Folyamatban" lap esne ki elsőként (barracuda, #2710).
     */
    maintenanceState?: MaintenanceListState,
    /**
     * A LAPOZAS, A RENDEZES ES A SZUROK (picasso, f0b70dbd). A `page` MEGADASA kapcsolja be a lapozast: nelkule a regi alak (a legujabb
     * ketszaz sor es a `truncated`) marad valtozatlanul, mert a mobil es a regi lista azt varja.
     */
    options: ServiceJobListOptions = {},
  ): Promise<{
    rows: ServiceJobRow[];
    truncated: boolean;
    totalItems?: number;
  }> {
    const where = this.listWhere(
      scope,
      visibility,
      search,
      kind,
      viewerUserId,
      maintenanceState,
      options,
    );
    const paged = options.page !== undefined;
    const pageSize = options.pageSize ?? LIST_PAGE_SIZE;
    /**
     * A LATHATOSAGI SZURO `AND` AGBAN ALL, nem kulcskent. Ugyanaz az indok, mint
     * a partner-hatokornel: a felso szintu objektum implicit ES, es egy kesobbi
     * azonos kulcsu spread FELULIRNA a jogosultsagit. A `visibility` sajat
     * `OR`-t is hordozhat -- egy szinten a statusz-szurovel az `OR` mindent
     * atengedne, ami az egyik agara illik.
     *
     * ES A HATOKOR UGYANIGY TOVABBI `AND` TAG, nem egy masik `OR` ag: a
     * "ram kiosztva" SZUKIT a lathatoon belul, nem nyit meg semmit, amit a
     * nezo amugy nem lathatna.
     */
    /**
     * EGGYEL TOBBET KERUNK, MINT AMENNYIT ADUNK.
     *
     * Igy a "van-e tobb" kerdesre nem talalgatni kell: ha a hatar+1-edik sor
     * megjott, akkor van tobb. A pontosan hatarnyi talalatot ez
     * megkulonbozteti a levagott listatol -- egy sima `length === LIMIT`
     * osszehasonlitas a ket esetet EGYFORMAN vagottnak mondana.
     */
    const window = paged
      ? { skip: ((options.page ?? 1) - 1) * pageSize, take: pageSize }
      : { take: LIST_LIMIT + 1 };
    const findRows = (
      args: Pick<
        Prisma.ServiceJobFindManyArgs,
        "where" | "orderBy" | "skip" | "take"
      >,
    ) =>
      this.database.serviceJob.findMany({
        ...args,
        select: {
          id: true,
          jobNumber: true,
          title: true,
          kind: true,
          maintenanceKind: true,
          status: true,
          createdAt: true,
          hiddenAt: true,
          openedById: true,
          reporterPersonName: true,
          customer: { select: { displayName: true } },
          // A HELYSZIN AZONOSITOJA A LISTARA IS. A nevet nem kerjuk el: a listan
          // a TELJES ut all majd, azt pedig egy kotegelt lekerdezes epiti fel,
          // nem ez a `select`.
          departmentId: true,
          // A DARABSZÁM A LISTÁN LÁTSZIK, mert a jegy értéke abból derül ki,
          // hány munka áll mögötte. Egy külön lekérdezés soronként N+1 lenne.
          _count: { select: { worksheets: true } },
        },
      });
    const sort = options.sort;
    const [rows, totalItems] = await Promise.all([
      sort === "status"
        ? this.rowsByCommonStatus(where, options.direction, window, findRows)
        : findRows({
            where,
            orderBy: listOrderBy(
              SERVICE_JOB_LIST_SORT,
              sort,
              options.direction,
            ),
            ...window,
          }),
      // a lapozott kérésnél a szűrt halmaz összes találata (az oldalszámhoz); a régi alaknál nincs rá szükség
      paged
        ? this.database.serviceJob.count({ where })
        : Promise.resolve(undefined),
    ]);

    const lap = paged ? rows : rows.slice(0, LIST_LIMIT);
    /**
     * A TELJES UTAK EGY KOTEGBEN. Ket lekerdezes, fuggetlenul attol, hany sor
     * jott: a `unitPathFor` soronkent ketto lenne, ami ezen a listan
     * negyszazat is jelenthet.
     */
    const utak = await unitPathsFor(
      this.database,
      lap.map((row) => row.departmentId),
    );

    /**
     * A HELYSZIN KODJA ES A DELEGALTAK, SZINTEN KOTEGBEN -- a Figma-lista
     * "AKV · Akvárium ház" oszlopahoz es a "Delegálva" avatar-oszlopahoz
     * (murena, 2026-09-24, Szerviz / Hibajegyek Figma-kor). Ugyanaz az erv,
     * mint az utaknal: N sor, ket lekerdezes, nem N+N.
     */
    const departmentIds = [
      ...new Set(
        lap.flatMap((row) => (row.departmentId ? [row.departmentId] : [])),
      ),
    ];
    const kodok = departmentIds.length
      ? await this.database.worksheetDepartment.findMany({
          where: { id: { in: departmentIds } },
          select: { id: true, code: true },
        })
      : [];
    const kodTerkep = new Map(kodok.map((egyseg) => [egyseg.id, egyseg.code]));

    const jobIds = lap.map((row) => row.id);
    const delegaltSorok = jobIds.length
      ? await this.database.serviceJobAssignee.findMany({
          where: { serviceJobId: { in: jobIds } },
          // UGYANAZ A SORREND, MINT A RESZLETLAPON: a kiosztas sorrendje, nem
          // a legutobbi elol -- lasd a `detail()` `assignees` kommentjet.
          orderBy: [{ assignedAt: "asc" }, { userId: "asc" }],
          select: {
            serviceJobId: true,
            userId: true,
            assignedAt: true,
            user: { select: { displayName: true, nickname: true } },
          },
        })
      : [];
    const delegaltTerkep = new Map<
      string,
      { userId: string; assignedAt: Date; user: NamedPerson }[]
    >();
    for (const sor of delegaltSorok) {
      const lista = delegaltTerkep.get(sor.serviceJobId) ?? [];
      lista.push({
        userId: sor.userId,
        assignedAt: sor.assignedAt,
        user: sor.user,
      });
      delegaltTerkep.set(sor.serviceJobId, lista);
    }

    // A KARBANTARTAS ALLAPOTA: minden munkalap LEGUTOLSO verzioja alairt (a lista ebbol nem tud hibajegy-allapotot mutatni:
    // a karbantartasnak nincs allapotgepe). Egy kotegelt lekerdezes csak a MAINTENANCE sorok munkalapjaira.
    const maintenanceIds = lap
      .filter((row) => row.kind === "MAINTENANCE" && row._count.worksheets > 0)
      .map((row) => row.id);
    // the page's ids only (at most LIST_LIMIT), with the same rule as the tabs
    const doneMaintenance = new Set(
      maintenanceIds.length === 0
        ? []
        : (
            await this.database.serviceJob.findMany({
              where: {
                AND: [{ id: { in: maintenanceIds } }, MAINTENANCE_DONE],
              },
              select: { id: true },
            })
          ).map((job) => job.id),
    );

    const openerIds = [
      ...new Set(
        lap.map((r) => r.openedById).filter((id): id is string => !!id),
      ),
    ];
    const openers = await this.database.user.findMany({
      where: { id: { in: openerIds } },
      select: { id: true, displayName: true },
    });
    const openerNames = new Map(openers.map((u) => [u.id, u.displayName]));
    return {
      rows: lap.map((row) => ({
        id: row.id,
        jobNumber: row.jobNumber,
        title: row.title,
        kind: row.kind,
        maintenanceKind: row.maintenanceKind,
        status: row.status,
        reporterPersonName: row.reporterPersonName,
        reporterName: serviceJobReporterName(
          row.openedById ? openerNames.get(row.openedById) : null,
          row.reporterPersonName,
        ),
        customerName: row.customer?.displayName ?? null,
        departmentPath: row.departmentId
          ? (utak.get(row.departmentId) ?? null)
          : null,
        departmentCode: row.departmentId
          ? (kodTerkep.get(row.departmentId) ?? null)
          : null,
        assignees: delegaltTerkep.get(row.id) ?? [],
        createdAt: row.createdAt,
        worksheetCount: row._count.worksheets,
        ...(row.kind === "MAINTENANCE"
          ? {
              maintenanceDone: doneMaintenance.has(row.id),
            }
          : {}),
        hiddenAt: row.hiddenAt,
      })),
      // lapozva a lista nem "vágott": az oldalak adják a többit
      truncated: paged ? false : rows.length > LIST_LIMIT,
      ...(totalItems !== undefined ? { totalItems } : {}),
    };
  }

  /**
   * A LISTA FELTÉTELE EGY HELYEN, A LISTA ÉS A SZŰRŐ-LEHETŐSÉGEK KÖZÖSEN (barracuda, #2710 szelleme: ket lekerdezes, egy `where`): a
   * lathatosag, a fajta, a hatokor, a kereses, a karbantartas fule, es az uj allapot-, partner- es helyszin-szuro. A szuro-lehetosegek
   * (`listFacets`) ugyanezt kapjak a partner- es helyszin-szuro NELKUL.
   */
  private listWhere(
    scope: ServiceJobListScope,
    visibility: Prisma.ServiceJobWhereInput,
    search: string | undefined,
    kind: "REPAIR" | "MAINTENANCE" | "ALL",
    viewerUserId: string,
    maintenanceState: MaintenanceListState | undefined,
    filters: Pick<
      ServiceJobListOptions,
      "statuses" | "commonStatuses" | "customerId" | "departmentId"
    >,
  ): Prisma.ServiceJobWhereInput {
    const where: Prisma.ServiceJobWhereInput = {
      AND: [
        visibility,
        // Az `ALL` nem Prisma-érték: ilyenkor nincs fajta-szűkítés. Az üres
        // ág szándékosan az `AND` tömbben marad, hogy a jogosultsági és scope
        // feltételek szerkezete mindkét kérésnél azonos legyen.
        kind === "ALL" ? {} : { kind },
        serviceJobScopeWhere(scope, viewerUserId),
        serviceJobSearchWhere(search),
        ...(filters.statuses && filters.statuses.length > 0
          ? [{ status: { in: filters.statuses } }]
          : []),
        ...(filters.commonStatuses && filters.commonStatuses.length > 0
          ? [commonStatusesWhere(filters.commonStatuses)]
          : []),
        ...(filters.customerId ? [{ customerId: filters.customerId }] : []),
        ...(filters.departmentId
          ? [{ departmentId: filters.departmentId }]
          : []),
      ],
    };
    // the tab is one more `AND` part: EXISTS / NOT EXISTS subqueries in the same query, no id list (a9db2779)
    if (maintenanceState && kind === "MAINTENANCE") {
      (where.AND as Prisma.ServiceJobWhereInput[]).push(
        maintenanceStateWhere(maintenanceState),
      );
    }
    return where;
  }

  /**
   * A SZŰRŐ-LEHETŐSÉGEK: a szűrt halmaz (kereső, fül, hatókör) partnerei és helyszínei, a PARTNER- ÉS HELYSZÍN-SZŰRŐ NÉLKÜL. Két
   * csoportosítás és két névkeresés, egy-egy kötegben: nem soronként. A helyszín felirata ugyanaz, mint a listán: a kódja és a levele.
   */
  async listFacets(
    scope: ServiceJobListScope,
    visibility: Prisma.ServiceJobWhereInput,
    search: string | undefined,
    kind: "REPAIR" | "MAINTENANCE" | "ALL",
    viewerUserId: string,
    maintenanceState: MaintenanceListState | undefined,
    statuses: ServiceJobStatus[] | undefined,
    commonStatuses?: CommonServiceStatus[],
  ): Promise<ServiceJobListFacets> {
    const where = this.listWhere(
      scope,
      visibility,
      search,
      kind,
      viewerUserId,
      maintenanceState,
      { statuses, commonStatuses },
    );
    const [byCustomer, byDepartment] = await Promise.all([
      this.database.serviceJob.groupBy({
        by: ["customerId"],
        where: { AND: [where, { customerId: { not: null } }] },
      }),
      this.database.serviceJob.groupBy({ by: ["departmentId"], where }),
    ]);
    const customerIds = byCustomer
      .map((row) => row.customerId)
      .filter((id): id is string => id !== null);
    const departmentIds = byDepartment.map((row) => row.departmentId);
    const [customers, paths, departments] = await Promise.all([
      customerIds.length
        ? this.database.customer.findMany({
            where: { id: { in: customerIds } },
            select: { id: true, displayName: true },
          })
        : Promise.resolve([]),
      unitPathsFor(this.database, departmentIds),
      departmentIds.length
        ? this.database.worksheetDepartment.findMany({
            where: { id: { in: departmentIds } },
            select: { id: true, code: true },
          })
        : Promise.resolve([]),
    ]);
    const codes = new Map(departments.map((unit) => [unit.id, unit.code]));
    return {
      partners: customers
        .map((customer) => ({ id: customer.id, name: customer.displayName }))
        .sort((a, b) => a.name.localeCompare(b.name, "hu")),
      locations: departmentIds
        .flatMap((id) => {
          const path = paths.get(id);
          if (!path?.length) return [];
          const leaf = path[path.length - 1]!;
          const code = codes.get(id);
          return [{ id, label: code ? `${code} · ${leaf}` : leaf }];
        })
        .sort((a, b) => a.label.localeCompare(b.label, "hu")),
    };
  }

  /**
   * ALLAPOTONKENTI DARABSZAM, A TELJES LATHATO HALMAZBOL.
   *
   * UGYANAZT a lathatosagi szurot kapja, mint a lista, es SZANDEKOSAN nem kap
   * `scope`-ot: a szamlalok epp azt mondjak meg, mi van a scope-on KIVUL is.
   * Ha a scope ide is beszivarogna, a "lezart ugy" doboz nullat mutatna egy
   * nyitott listan -- ugy, mintha nem lenne lezart jegy.
   *
   * A `groupBy` a HATARTOL FUGGETLEN: a ketszazas vagas a lapozasra vonatkozik,
   * nem a szamolasra.
   */
  /**
   * THE MENU NUMBER (navigation counters, card 4a6813db): repair tickets
   * assigned to the user and not finished, inside the same visibility as the
   * list. Repair only: the Hibajegyek menu lists repairs, maintenance has its
   * own.
   */
  async countAssignedOpen(
    visibility: Prisma.ServiceJobWhereInput,
    userId: string,
  ): Promise<number> {
    return this.database.serviceJob.count({
      where: {
        AND: [
          visibility,
          { kind: "REPAIR" },
          {
            status: {
              notIn: [...SERVICE_JOB_FINISHED_STATUSES] as ServiceJobStatus[],
            },
          },
          { assignees: { some: { userId } } },
        ],
      },
    });
  }

  /**
   * A KARBANTARTÁS FÜLEINEK SZÁMA (f4590db6): a látható, a keresésnek megfelelő karbantartási lapok közül hány van folyamatban és hány
   * kész. Ugyanaz a szabály, mint a jelvényé; a scope nem számít bele, ugyanúgy, mint a `countsByStatus`-nál.
   */
  async maintenanceStateCounts(
    visibility: Prisma.ServiceJobWhereInput,
    search?: string,
  ): Promise<{ progress: number; done: number }> {
    const where: Prisma.ServiceJobWhereInput[] = [
      visibility,
      { kind: "MAINTENANCE" },
      serviceJobSearchWhere(search),
    ];
    // two counts, no id list (a9db2779): all the matching sheets, and those the rule calls done
    const [all, done] = await Promise.all([
      this.database.serviceJob.count({ where: { AND: where } }),
      this.database.serviceJob.count({
        where: { AND: [...where, MAINTENANCE_DONE] },
      }),
    ]);
    return { progress: all - done, done };
  }

  async countsByStatus(
    visibility: Prisma.ServiceJobWhereInput,
    search?: string,
    kind: "REPAIR" | "MAINTENANCE" | "ALL" = "REPAIR",
  ): Promise<Record<ServiceJobStatus, number>> {
    /**
     * A KERESES BESZAMIT, A SCOPE NEM -- ES A KETTO KULONBSEGE SZANDEKOS.
     *
     * A csempek azt mondjak meg, mi van a SCOPE-on kivul is (ezert latszik a
     * "lezart ugy" szam egy nyitott listan). A KERESES viszont a felhasznalo
     * sajat szukitese: ha az nem szamitana bele, a csempek a keresestol
     * fuggetlen szamot mutatnanak a talalatok folott, es a ketto ellentmondana
     * egymasnak a kepernyon.
     */
    const rows = await this.database.serviceJob.groupBy({
      by: ["status"],
      where: {
        AND: [
          visibility,
          kind === "ALL" ? {} : { kind },
          serviceJobSearchWhere(search),
        ],
      },
      _count: { _all: true },
    });

    /**
     * MINDEN ALLAPOT SZEREPEL, A NULLAS IS. A `groupBy` csak a letezo sorokat
     * adja vissza, tehat egy ma ures allapot KULCS NELKUL erkezne -- a kliensen
     * az `undefined` az osszeadasban csendben eltunne, es a hianyzo kulcs
     * pontosan ugy nezne ki, mint a nulla.
     */
    const counts = Object.fromEntries(
      ALL_SERVICE_JOB_STATUSES.map((status) => [status, 0]),
    ) as Record<ServiceJobStatus, number>;
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
  }

  /**
   * A LISTA ÁLLAPOT SZERINT, LAPOZVA (picasso lista-terv 9. pont, D1). Az öt közös állapot felosztja a jegyeket (minden jegy pontosan
   * egybe esik), tehát az állapot szerint rendezett lista az állapotok egymás után, a folyamat sorrendjében (`desc`-nél fordítva). A lap
   * az állapotonkénti darabszámokból vágódik ki (`statusSortSlices`), és szeletenként EGY lekérdezés megy, ugyanazzal a feltétellel,
   * mint a felirat, a számláló és a fül (`commonStatusWhere`). Nyers SQL és új nézet nem kell; egy állapoton belül a legújabb elöl.
   */
  private async rowsByCommonStatus<Row>(
    where: Prisma.ServiceJobWhereInput,
    direction: SortDirection | undefined,
    window: { skip?: number; take: number },
    findRows: (
      args: Pick<
        Prisma.ServiceJobFindManyArgs,
        "where" | "orderBy" | "skip" | "take"
      >,
    ) => Promise<Row[]>,
  ): Promise<Row[]> {
    const buckets = statusSortOrder(direction).map(
      (status): Prisma.ServiceJobWhereInput => ({
        AND: [where, commonStatusWhere(status)],
      }),
    );
    const counts = await Promise.all(
      buckets.map((bucket) =>
        this.database.serviceJob.count({ where: bucket }),
      ),
    );
    const slices = statusSortSlices(counts, window.skip ?? 0, window.take);
    const parts = await Promise.all(
      slices.map((slice) =>
        findRows({
          where: buckets[slice.bucket],
          orderBy: STATUS_SORT_WITHIN,
          skip: slice.skip,
          take: slice.take,
        }),
      ),
    );
    return parts.flat();
  }

  /**
   * A KÖZÖS ÖT ÁLLAPOT DARABSZÁMA a csempékhez és a fülekhez: ugyanaz a láthatóság, fajta és keresés, mint a `countsByStatus`-nál, és
   * MINDEN állapot ugyanazzal a feltétellel, mint a fül szűrője (`commonStatusWhere`). Öt `count`, nem a tárolt számokból összeadva:
   * a karbantartás szabálya a tárolt állapottól független (2c, stage-mérés 2026-11-25), tehát csak a szűrő maga adhat egyező számot.
   */
  async commonCounts(
    visibility: Prisma.ServiceJobWhereInput,
    search?: string,
    kind: "REPAIR" | "MAINTENANCE" | "ALL" = "REPAIR",
  ): Promise<Record<CommonServiceStatus, number>> {
    const base: Prisma.ServiceJobWhereInput[] = [
      visibility,
      kind === "ALL" ? {} : { kind },
      serviceJobSearchWhere(search),
    ];
    const statuses: CommonServiceStatus[] = [
      "NEW",
      "IN_PROGRESS",
      "WAITING",
      "DONE",
      "CLOSED",
    ];
    const counts = await Promise.all(
      statuses.map((status) =>
        this.database.serviceJob.count({
          where: { AND: [...base, commonStatusWhere(status)] },
        }),
      ),
    );
    return Object.fromEntries(
      statuses.map((status, index) => [status, counts[index]!]),
    ) as Record<CommonServiceStatus, number>;
  }

  /**
   * A JEGYEK MUNKALAP-TÉNYEI A KÖZÖS ÁLLAPOTHOZ, EGY KÖTEGBEN (a lista egy lapjára vagy egy adatlapra).
   *
   * UGYANAZ A TÉNY, MINT A SZŰRŐÉ: a legutolsó verzió a `WorksheetLatestVersion` nézetből, a rejtett lap is (ahogy a lezárás kapujánál,
   * `worksheetSignatureStates`). A hívó csak az IN_PROGRESS jegyek azonosítóit adja: a levezetés a többire nem fut.
   */
  async commonWorksheetFacts(
    serviceJobIds: readonly string[],
  ): Promise<Map<string, CommonJobWorksheetFacts[]>> {
    return readCommonWorksheetFacts(this.database, serviceJobIds);
  }

  /** Az idei legnagyobb sorszám (élő ÉS törölt/felszabadított szám), a következő szám kiosztásához. */
  async lastNumberOfYear(prefix: string): Promise<string | null> {
    return lastServiceJobNumber(this.database, prefix);
  }

  /**
   * A LÉPÉS ÉS A NAPLÓSOR EGY TRANZAKCIÓBAN.
   *
   * Ha külön mennének, egy megszakadt kérés után a jegy már az új állapotban
   * állna, a napló pedig hallgatna róla - és a részletlap azt mutatná, hogy a
   * jegy magától mozdult.
   */
  async move(input: {
    id: string;
    from: ServiceJobStatus;
    to: ServiceJobStatus;
    note: string | null;
    actorUserId: string;
  }) {
    return this.database.$transaction(async (transaction) => {
      // A `from` FELTÉTEL A WHERE-BEN, nem csak az olvasásnál: két egyszerre
      // lépő ember közül a második így nem írja felül az elsőt csendben.
      const moved = await transaction.serviceJob.updateMany({
        where: { id: input.id, status: input.from },
        data: { status: input.to },
      });
      if (moved.count !== 1) return { ok: false as const };

      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.id,
          fromStatus: input.from,
          toStatus: input.to,
          note: input.note,
          actorUserId: input.actorUserId,
        },
      });
      return { ok: true as const };
    });
  }

  /**
   * A SIKERTELEN LÉTREHOZÁS VISSZAVONÁSA (kártya f1c14dcb): a lap LEMONDVA marad (a napló megjegyzéssel mutatja, mi történt), és a hozzá tartozó ÉRINTETLEN munkalapok
   * (nem lezártak, nem átadottak, nincs bejegyzésük és dokumentumuk, a lap létrehozása közben készült piszkozatok) el vannak rejtve, hogy ne maradjanak árván a listán.
   * Egy tranzakció, és a `NEW` feltétel a WHERE-ben: egy közben más állapotba lépett lapot nem ír át (`ok: false`).
   */
  async cancelFailedCreation(input: {
    id: string;
    note: string;
    actorUserId: string;
  }) {
    return this.database.$transaction(async (transaction) => {
      const moved = await transaction.serviceJob.updateMany({
        where: { id: input.id, status: "NEW" },
        data: { status: "CANCELLED" },
      });
      if (moved.count !== 1) return { ok: false as const };
      await transaction.serviceJobEvent.create({
        data: {
          serviceJobId: input.id,
          fromStatus: "NEW",
          toStatus: "CANCELLED",
          note: input.note,
          actorUserId: input.actorUserId,
        },
      });
      const hidden = await transaction.worksheet.updateMany({
        where: {
          serviceJobId: input.id,
          hiddenAt: null,
          handedOverAt: null,
          entries: { none: {} },
          documents: { none: {} },
          versions: { every: { closedAt: null } },
        },
        data: { hiddenAt: new Date(), hiddenById: input.actorUserId },
      });
      return { ok: true as const, hiddenSheets: hidden.count };
    });
  }

  /**
   * A RÉSZLETLAP HÁROM FORRÁSA, EGY LEKÉRDEZÉSBEN.
   *
   * Külön hívásokban N+1 lenne, és ami rosszabb: a három lista MÁS
   * pillanatképet mutatna. Egy napló, amiben a lépés már benne van, de a
   * hozzá tartozó munkalap még nem, olvasás közben keletkezett hazugság.
   *
   * A `null` visszatérés a NINCS ILYEN JEGY esetet jelenti, nem az üreset -
   * a hívó ebből tud 404-et mondani. Egy üres részletlap ugyanúgy nézne ki,
   * mint egy létező, még üres jegy.
   */
  /**
   * A RESZLETLAP IS SZUR, es ez nem masolas: egy azonositot ki lehet talalni vagy
   * megkapni egy linkbol. Ha csak a lista szurne, a jegy tartalma egy kozvetlen
   * lekeressel elerheto maradna -- es az a fajta szivargas NEMA.
   *
   * `findFirst` es nem `findUnique`: az utobbi csak egyedi kulcsra szur, tehat a
   * hatokort nem lehetne melle tenni.
   */
  /**
   * A JEGYROL TOROLT CSATOLMANYOK, IDORENDBEN.
   *
   * KULON LEKERDEZES, es nem a `detail` `select`-jenek a resze: az `AuditLog`
   * nem all relacioban a jeggyel -- altalanos tabla, `entityType` es `entityId`
   * parossal hivatkozik barmire. Prisma `include` tehat nincs ra, es ez nem
   * hianyossag: epp ettol tud egyetlen tabla minden modell nyomat vinni.
   *
   * A MEGLEVO `@@index([entityType, entityId, createdAt])` szolgalja ki, tehat
   * nem kell uj index sem.
   *
   * A `fileName` a `metadata`-bol jon, es NEM a dokumentum sorabol -- az
   * addigra nincs meg. Ez a masolat a lenyeg, nem keruloút.
   */
  async documentRemovals(serviceJobId: string) {
    return this.database.auditLog.findMany({
      where: {
        entityType: "ServiceJob",
        entityId: serviceJobId,
        action: DOCUMENT_DELETED_ACTION,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        createdAt: true,
        metadata: true,
        user: { select: { displayName: true } },
      },
    });
  }

  /**
   * A JEGY ADATLAPJA, ES VELE A HELYSZIN TELJES UTJA.
   *
   * AZ UT KULON LEKERDEZESBOL JON, nem az `select` melyitesevel: a helyszin-fa
   * melysege NEM korlatos, tehat egy `parent: { parent: { ... } }` lanc mindig
   * csak addig latna, ameddig valaki megirta -- es a hianyzo szint CSENDBEN
   * maradna ki, ugyanugy helyesnek latszo eredmennyel.
   *
   * ES ITT, A TAROLOBAN, nem a szolgaltatasban: a szolgaltatasok hamis
   * tarolokkal futnak az egyseg-tesztekben, tehat egy ottani adatbazis-hivas
   * kivezetne oket a fedes alol. (Merve: huszonhat teszt bukott el, amikor
   * eloszb odatettem.)
   */
  async detail(id: string, visibility: Prisma.ServiceJobWhereInput) {
    const sor = await this.detailRow(id, visibility);
    if (!sor) return sor;
    return {
      ...sor,
      departmentPath: await unitPathFor(this.database, sor.departmentId),
    };
  }

  private async detailRow(id: string, visibility: Prisma.ServiceJobWhereInput) {
    return this.database.serviceJob.findFirst({
      where: { AND: [{ id }, visibility] },
      select: {
        id: true,
        jobNumber: true,
        previousNumber: true,
        kind: true,
        maintenanceKind: true,
        removedAt: true,
        atServiceAt: true,
        reinstalledAt: true,
        commissionedAt: true,
        title: true,
        description: true,
        openedById: true,
        reporterPersonName: true,
        status: true,
        createdAt: true,
        scheduledAt: true,
        hiddenAt: true,
        startedAt: true,
        completedAt: true,
        // AZ AZONOSITO A NEV MELLE: a nev megjelenitesre jo, szuresre nem. A
        // csatolhato lapok listaja a jegy partnerere szukul, es ahhoz a
        // feluletnek az AZONOSITO kell.
        customerId: true,
        customer: { select: { displayName: true } },
        /**
         * A HELYSZIN NEVE A RESZLETLAPRA. A `departmentId` onmagaban tarolas,
         * nem megjelenites: egy azonosito a kepernyon semmit nem mond, es a
         * kliens sem tudna feloldani egy kulon lekerdezes nelkul.
         *
         * A SZULO IS KELL, egy szinttel: a kod es a nev csak TESTVEREK kozott
         * egyedi, tehat "Biodom" onmagaban ket kulonbozo helyet is jelenthet. A
         * TELJES ut itt nem fer el (tetszoleges melyseg, rekurziv lekerdezes
         * lenne), de az egy szint mar megkulonboztet -- es a felvitelen amugy is
         * a teljes utas valaszto all.
         */
        departmentId: true,
        department: {
          select: {
            name: true,
            code: true,
            parent: { select: { name: true } },
          },
        },
        events: {
          // CSAK AZ ALLAPOTVALTASOK, KIMONDVA (ADR-013). A naplo tablaja
          // 2026-09-02 ota tobbfajta sort hordoz, es ennek az olvasonak az
          // ERTELME VALTOZATLAN: allapotvaltasokat fesul ossze. A szures
          // ezert nem szukites, hanem a mai jelentes megtartasa -- enelkul
          // egy munkalap-esemeny cel-allapot nelkul kerulne az idovonalra.
          where: { kind: "STATUS_CHANGE" },
          // A napló legújabb felül; a végleges sorrendet a közös
          // `serviceJobTimeline` adja, de a lekérdezés se adjon vaktában.
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            fromStatus: true,
            toStatus: true,
            note: true,
            createdAt: true,
            actor: { select: { displayName: true } },
          },
        },
        worksheets: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            number: true,
            createdAt: true,
            handedOverAt: true,
            // A LAP NEVE A LEGFRISSEBB VERZIOJAROL JON, ugyanugy, ahogy a
            // csatolo valaszto is veszi (`attachableWorksheets`). A nev a
            // verzion lakik, nem a lapon: egy javitott targy uj verziot ir, es
            // a jegy alatt a MAI nevnek kell allnia, nem az elsonek.
            versions: {
              orderBy: { version: "desc" },
              take: 1,
              select: {
                subject: true,
                // The card's state and hours (service redesign E3): the
                // status, the line count for the draft's "Új"/"Folyamatban",
                // and only the three inputs of the shared labour rule.
                status: true,
                _count: { select: { lines: true } },
                lines: {
                  select: { kind: true, quantity: true, workerCount: true },
                },
              },
            },
          },
        },
        assets: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            id: true,
            assetId: true,
            createdAt: true,
            /*
              A KATEGORIA-NEV A RESZLETLAP "Eszköz" kártyájának olvasó
              nézetéhez kell (Figma-igazítás, 2026-09-25) -- csak olvasás,
              egy plusz relációs ugrás a mar futó lekérdezésen, nem új
              végpont. Az eszköznek NEM MINDIG van kategóriája
              (`Asset.categoryId` nullázható), ezért `categoryRef` is
              lehet `null`.
            */
            asset: {
              select: {
                assetNumber: true,
                name: true,
                categoryRef: { select: { name: true } },
              },
            },
          },
        },
        // A DELEGALTAK A KIOSZTAS SORRENDJEBEN, a regebbi elol -- forditva,
        // mint a naplo es a lapok. Ez nem elnezes: ott a LEGUJABB esemeny a
        // kerdes, itt viszont egy NEVSOR, aminek a sorrendje ne ugraljon
        // amiatt, hogy kit vettek fel utoljara. A masodik rendezo a `userId`,
        // mert egy tranzakcioban felvitt sorok `assignedAt` erteke azonos.
        assignees: {
          orderBy: [{ assignedAt: "asc" }, { userId: "asc" }],
          select: {
            userId: true,
            assignedAt: true,
            user: { select: { displayName: true, nickname: true } },
            // A DELEGALO NEVE -- felveve a Figma-adatlap "Delegált kollégák"
            // kartyajahoz (murena, 2026-09-24, Balazs kerese acrobot
            // kozvetitesevel): a Figma-terv soronkent kiirja, ki es mikor
            // delegalt. Az azonosito (`assignedById`) MAR a semaban allt,
            // csak a valasz eddig nem hozta a nevet.
            assignedBy: { select: { displayName: true, nickname: true } },
          },
        },
        // The item source (karbantartási felmérés S7, `serviceJobSource`):
        // numbers and descriptions only, no price -- a service user sees none.
        contract: { select: { id: true, number: true, title: true } },
        maintenanceOrder: { select: { id: true, number: true, source: true } },
        contractItems: {
          orderBy: { contractItem: { position: "asc" } },
          select: { description: true },
        },
      },
    });
  }

  /**
   * EGY MEGLEVO LAP A JEGY ALA.
   *
   * A `serviceJobId: null` FELTETEL A `WHERE`-BEN VAN, nem egy elozetes
   * olvasasban: ket egyszerre csatolo ember kozul a masodik igy nem veszi el
   * csendben a lapot az elsotol, hanem nem talal sort, es a hivo utkozest mond.
   *
   * MASODIK JEGY ALA NEM KERULHET at egy lap. Nem azert, mert technikailag nem
   * menne, hanem mert az ATSOROLAS mas muvelet, mas kerdesekkel (mi tortenjen a
   * regi jegy naplojaval, latja-e a partner) - es azokra ma nincs dontes.
   */
  async attachWorksheet(input: {
    serviceJobId: string;
    worksheetId: string;
    actorUserId: string;
  }) {
    // a jegy léptetése a csatolással egy tranzakcióban (`advanceTicketOnAttach`, közös állapot-lista 8/a)
    return this.database.$transaction(async (transaction) => {
      const attached = await transaction.worksheet.updateMany({
        where: { id: input.worksheetId, serviceJobId: null },
        data: { serviceJobId: input.serviceJobId },
      });
      if (attached.count !== 1) return { ok: false };
      await advanceTicketOnAttach(transaction, input);
      return { ok: true };
    });
  }

  /**
   * A LAP LEVALASZTASA A JEGYROL.
   *
   * A FELTETEL ITT IS A `WHERE`-BEN ALL: csak akkor ir, ha a lap EPP EHHEZ a
   * jegyhez tartozik. Ket egyszerre dolgozo ember kozul a masodik igy nem
   * valaszt le olyat, amit kozben mar athelyeztek vagy levalasztottak.
   *
   * ES AMI EZ NEM: atsorolas. A lap a jegy NELKULI allapotba kerul vissza, ami
   * a modellben amugy is letezik es rendes -- a masik jegy ala helyezes mas
   * muvelet, mas kerdesekkel, es azokra nincs dontes.
   */
  async detachWorksheet(input: { serviceJobId: string; worksheetId: string }) {
    const detached = await this.database.worksheet.updateMany({
      where: { id: input.worksheetId, serviceJobId: input.serviceJobId },
      data: { serviceJobId: null },
    });
    return { ok: detached.count === 1 };
  }

  /**
   * Letezik-e a lap, all-e mar jegy alatt, es KIE.
   *
   * A partner azert jon ide, mert a csatolas feltetele: a lap es a jegy
   * ugyanahhoz a partnerhez tartozzon. Kulon lekerdezes nelkul, ugyanabbol a
   * sorbol -- egy masodik korben a ket ertek mar ket kulonbozo pillanate lenne.
   */
  async worksheetAttachState(
    id: string,
  ): Promise<{ serviceJobId: string | null; customerId: string } | null> {
    return this.database.worksheet.findUnique({
      where: { id },
      select: { serviceJobId: true, customerId: true },
    });
  }

  /**
   * A JEGY MUNKALAPJAI, ANNYI ALLAPOTTAL, AMENNYI A LEZARASI KAPUHOZ KELL.
   *
   * A REJTETT LAPOT SZANDEKOSAN NEM SZURI KI, es ezert nem hasznalja a
   * `NOT_HIDDEN` feltetelt, amit a `worksheetsForPlacement` igen. A ketto ket
   * kulonbozo kerdesre valaszol: ott MEGJELENITES a tet (a probalapok
   * zavarnak), itt DONTES. Ha a rejtes itt is szurne, egy aláiratlan lap
   * elrejtesevel csendben lezarhato lenne a jegy -- a rejtes nezet-kapcsolobol
   * jogosultsagi eszkozze valna.
   *
   * A `hidden` MEZOT EZERT ADJA VISSZA: a hivo mondata ki tudja mondani, hogy
   * a lap rejtett. A jegy alatti lista nem mutatja, tehat a kezelo hiaba
   * keresi ott -- enelkul a hibauzenet helyes lenne es hasznalhatatlan.
   *
   * A VERZIOBOL EGY KELL, A LEGMAGASABB: a "jelenlegi verzio" ugyanaz a fogalom,
   * mint a modul tobbi lekerdezeseben (`orderBy: { version: "desc" }, take: 1`).
   */
  async worksheetSignatureStates(serviceJobId: string): Promise<
    {
      id: string;
      number: string | null;
      hiddenAt: Date | null;
      handedOverAt: Date | null;
      versions: { status: WorksheetVersionStatus }[];
    }[]
  > {
    return this.database.worksheet.findMany({
      where: { serviceJobId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        number: true,
        hiddenAt: true,
        handedOverAt: true,
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { status: true },
        },
      },
    });
  }

  /**
   * A PARTNER BEALLITASA EGY MEG PARTNER NELKULI JEGYRE.
   *
   * A `customerId: null` FELTETEL A `WHERE`-BEN, nem elozetes olvasasban: ket
   * egyszerre allito ember kozul a masodik nem irja felul csendben az elsot.
   *
   * ES AMI EZ NEM: ATSOROLAS. Egy jegy, aminek MAR van partnere, ezen az uton
   * nem valtoztathato meg -- az mas muvelet, mas kerdesekkel (mi legyen a mar
   * csatolt lapokkal, mit lat a regi partner), es azokra ma nincs dontes.
   */
  async setPartner(input: { id: string; customerId: string }) {
    const updated = await this.database.serviceJob.updateMany({
      where: { id: input.id, customerId: null },
      data: { customerId: input.customerId },
    });
    return { ok: updated.count === 1 };
  }

  /** Letezik-e ez a vevo. A hibauzenet igy megnevezheti, MI a baj. */
  async customerExists(id: string): Promise<boolean> {
    const row = await this.database.customer.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * A JEGY LETEZESE ES PARTNERE, egy lekerdezesben.
   *
   * A `customerId` NULLAZHATO a jegyen (a lape nem), es epp ez a kulonbseg
   * teszi a csatolast dontesse: partner nelkuli jegy ala nem mehet lap
   * (acrobot dontese, 2026-09-02 -- NEM a gazdae: az a kerdes ma meg a sorban
   * all) -- kulonben a jegy CSENDBEN megkapna egy partner tulajdonat, esemeny
   * nelkul.
   */
  async jobAttachState(
    id: string,
  ): Promise<{ customerId: string | null } | null> {
    return this.database.serviceJob.findUnique({
      where: { id },
      select: { customerId: true },
    });
  }

  /** A jegy fajtája, a karbantartás-őrhöz (`maintenance-guard.ts`); `null`, ha nincs ilyen jegy. */
  async kindOf(id: string): Promise<"REPAIR" | "MAINTENANCE" | null> {
    const row = await this.database.serviceJob.findUnique({
      where: { id },
      select: { kind: true },
    });
    return row?.kind ?? null;
  }

  async statusOf(id: string): Promise<ServiceJobStatus | null> {
    const row = await this.database.serviceJob.findUnique({
      where: { id },
      select: { status: true },
    });
    return row?.status ?? null;
  }
}
