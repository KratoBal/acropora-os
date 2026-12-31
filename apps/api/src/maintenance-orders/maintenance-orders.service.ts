import { randomUUID } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";
import { Prisma } from "@acropora/database";

import { partnerScopeOf } from "../auth/partner-scope.util.js";
import { missingAddressParts } from "../customers/address-parts.js";
import { renderMaintenanceOrderFormDocx } from "../maintenance-contracts/maintenance-order-form-docx.js";
import type { MaintenanceOrderFormInput } from "../maintenance-contracts/maintenance-order-form.types.js";
import { sumDocumentBytesInUse } from "../documents/document-bytes-in-use.js";
import { decideQuota } from "../service-assets/document-store/document-quota.js";
import { ServiceJobsService } from "../service-jobs/service-jobs.service.js";
import { WorksheetsService } from "../worksheets/worksheets.service.js";

import {
  CreateContractJobDto,
  IssueMaintenanceOrderDto,
  type IssueMaintenanceOrderLineDto,
  RevokeMaintenanceOrderDto,
  UploadCustomerFormDto,
} from "./dto.js";
import {
  contractJobTitle,
  separateContractJobTitle,
} from "./contract-job-title.js";
import {
  createJobFromContractItems,
  ensureOneSite,
  refuseInactiveSites,
  siteForContractItems,
} from "./job-from-contract-items.js";
import { maintenanceOrderOccasionYear } from "./maintenance-order-occasion-year.js";
import {
  maintenanceOrderNumberPrefix,
  nextMaintenanceOrderNumber,
} from "./maintenance-order-number.js";
import { MaintenanceOrdersRepository } from "./maintenance-orders.repository.js";

type SheetOrder = {
  items: ReadonlyArray<{
    contractItem: { id: string; departmentId: string | null };
    description: string;
    quantity: Prisma.Decimal;
    occasions: number;
  }>;
};
type SignedSheetOrder = SheetOrder & {
  id: string;
  number: string;
  contract: { id: string; customerId: string; title: string };
};

/** A hibajegy a közös helyszínre kerül, a munkalapok a tételek sajátjára; az aláírás utáni munkalap a megrendelőlap teljes alkalomszámát viszi. */
function sheetItems(order: SheetOrder) {
  return order.items.map((item) => ({
    id: item.contractItem.id,
    departmentId: item.contractItem.departmentId,
    description: item.description,
    quantity: item.quantity.toNumber(),
    occasions: item.occasions,
  }));
}

/** The web keeps the key at any 503; by this code it also knows that the outcome is not unknown (`contractJobPartlyDone`). */
const CONTRACT_JOB_PARTLY_DONE = "CONTRACT_JOB_PARTLY_DONE";
const SHEET_CANCELLED = "Ez a karbantartási lap le van mondva. Új lapot kezdj.";
const OCCASIONS_BUSY =
  "A szerződés alkalomkeretét most egy másik művelet foglalja. Próbáld újra.";

/**
 * A FOGLALÁS SIKERTELEN ÁGA, 409-KÉNT: elfogyott a keret (a tételek nevével),
 * vagy a zárra várás lejárt (torlódás, nem túllépés: próbáld újra).
 */
function reservationConflict(
  year: number,
  failed:
    | { ok: false; exhausted: string[]; short: string[] }
    | { ok: false; busy: true },
): ConflictException {
  if ("busy" in failed) return new ConflictException(OCCASIONS_BUSY);
  const parts: string[] = [];
  if (failed.exhausted.length)
    parts.push(
      `A következő tételeknél ${year}-ban elfogyott az évi alkalomkeret: ${failed.exhausted.join(", ")}.`,
    );
  if (failed.short.length)
    parts.push(
      `A következő tételeknél ${year}-ban nem fér bele a kért alkalom az évi keretbe: ${failed.short.join(", ")}.`,
    );
  return new ConflictException(parts.join(" "));
}

/**
 * THE SAME FOR A SHEET OPENED FROM THE CONTRACT, which has a request key: a busy lock is 503, so the web keeps the
 * key and the next press continues this request (card 7a4abe3a). Used-up occasions stay 409.
 */
function contractJobReservationError(
  year: number,
  failed: Parameters<typeof reservationConflict>[1],
): HttpException {
  return "busy" in failed
    ? new ServiceUnavailableException(OCCASIONS_BUSY)
    : reservationConflict(year, failed);
}

/** The key of one sheet: the request's own, or with "separate" one per item. */
function contractJobOperationId(key: string, itemId?: string): string {
  return itemId ? `contract-job-${key}-${itemId}` : `contract-job-${key}`;
}

/**
 * A KULCS ALATT TALÁLT LAP FOLYTATHATÓ-E (barracuda 31714): lemondott lapra
 * nem kerülhet tételsor (egy közben felszabadult alkalommal a hívás sikert
 * mondana egy lemondott lapról), és egy másik szerződés lapjához tartozó kulcs
 * hibás kliens jele.
 */
function assertContinuable(
  job: { status: string; contractId: string | null },
  contractId: string,
): void {
  if (job.status === "CANCELLED") throw new ConflictException(SHEET_CANCELLED);
  if (job.contractId !== contractId)
    throw new ConflictException(
      "Ez a kérés-azonosító egy másik szerződés karbantartási lapjához tartozik. Új lapot kezdj.",
    );
}

/**
 * A KIÁLLÍTÁS TÉTELENKÉNTI DARAB- ÉS ALKALOMSZÁMA (Luca, 2026-11-13). A kérés `lines` mezője felülírja az eddigi
 * alapot (a szerződés darabszáma, egy alkalom); ami nincs benne, az alap marad. Hibás kérés 400: egy sor, ami nem
 * a kiválasztott tételé, vagy kétszer szerepel, vagy nulla darabot kér, olyasmit rendelne, amit a felhasználó nem
 * látott.
 */
export function chosenOrderLines(
  dto: { itemIds: string[]; lines?: IssueMaintenanceOrderLineDto[] },
  items: readonly { id: string; quantity: Prisma.Decimal }[],
): Map<string, { quantity: Prisma.Decimal; occasions: number }> {
  const known = new Set(dto.itemIds);
  const byItem = new Map<string, IssueMaintenanceOrderLineDto>();
  for (const line of dto.lines ?? []) {
    if (!known.has(line.itemId))
      throw new BadRequestException(
        "A darab- és alkalomszám olyan tételhez tartozik, amely nincs a kiválasztottak között.",
      );
    if (byItem.has(line.itemId))
      throw new BadRequestException(
        "Egy tételhez csak egyszer adható meg darab- és alkalomszám.",
      );
    byItem.set(line.itemId, line);
  }
  return new Map(
    items.map((item) => {
      const line = byItem.get(item.id);
      const quantity = line?.quantity
        ? new Prisma.Decimal(line.quantity.replace(",", "."))
        : item.quantity;
      if (!quantity.gt(0))
        throw new BadRequestException("A darabszám nulla nem lehet.");
      return [item.id, { quantity, occasions: line?.occasions ?? 1 }];
    }),
  );
}

@Injectable()
export class MaintenanceOrdersService {
  constructor(
    private readonly repository: MaintenanceOrdersRepository,
    private readonly serviceJobs: ServiceJobsService,
    private readonly worksheets: WorksheetsService,
  ) {}

  async list(contractId: string) {
    const orders = await this.repository.list(contractId);
    return Promise.all(orders.map((order) => this.withSheetReason(order)));
  }

  async detail(id: string) {
    return this.withSheetReason(await this.orderOrThrow(id));
  }

  private async orderOrThrow(id: string) {
    const order = await this.repository.detail(id);
    if (!order) throw new NotFoundException("A megrendelőlap nem található.");
    return order;
  }

  /** A signed order without its sheet says why, in the words the continue button would be refused with. */
  private async withSheetReason<
    T extends SheetOrder & { status: string; serviceJobId: string | null },
  >(order: T): Promise<T & { missingSheetReason: string | null }> {
    if (order.status !== "SIGNED" || order.serviceJobId)
      return { ...order, missingSheetReason: null };
    const items = sheetItems(order);
    try {
      await siteForContractItems(this.repository, items);
      await refuseInactiveSites(this.repository, items);
    } catch (cause) {
      if (!(cause instanceof HttpException)) throw cause;
      return { ...order, missingSheetReason: cause.message };
    }
    return {
      ...order,
      // the uploader is not stored, so one sentence covers both ways a signed order gets here
      missingSheetReason:
        "Az aláírt példány megvan; a partner portálról feltöltött példánynál (vagy megszakadt lépés után) a lapot a gombbal kell elkészíteni.",
    };
  }

  async document(orderId: string, documentId: string) {
    const document = await this.repository.document(orderId, documentId);
    if (!document || !document.content)
      throw new NotFoundException("A dokumentum nem található.");
    return { ...document, bytes: document.content };
  }

  /**
   * A KIÁLLÍTÁS: ELLENŐRZÉS, PDF, TÁROLÁS -- EBBEN A SORRENDBEN.
   *
   * Minden ellenőrzés a PDF előállítása ELŐTT fut, ugyanazért, amiért a
   * munkalap felvitele is így teszi: egy elkésett hiba egy MÁR legenerált,
   * de eldobott PDF-fel járna, feleslegesen.
   */
  async issue(dto: IssueMaintenanceOrderDto, actor: AuthenticatedUser) {
    const contract = await this.orderableContract(dto);
    const chosen = chosenOrderLines(dto, contract.items);

    const now = new Date();
    const occasionYear = maintenanceOrderOccasionYear(now);

    const address = await this.repository.defaultAddress(contract.customer.id);
    // A customer created at an aquarium may hold an address with blank parts (os-ugyfel-akvarium-hianyos):
    // the printed order form would show a hole where the zip, city or street belongs.
    const missingAddress = address ? missingAddressParts(address) : [];
    if (missingAddress.length > 0)
      throw new BadRequestException(
        `A vevő címe hiányos (hiányzik: ${missingAddress.join(", ")}). Egészítsd ki a partnernél, megrendelőlap enélkül nem állítható ki.`,
      );
    const orderFormInput: MaintenanceOrderFormInput = {
      customer: {
        name: contract.customer.displayName,
        address: address
          ? [
              address.line1,
              address.line2,
              `${address.postalCode} ${address.city}`,
            ]
              .filter((part): part is string => Boolean(part))
              .join(", ")
          : "",
        organizationalUnitName: contract.organizationalUnitName ?? undefined,
        contactPersonName: contract.contactPersonName ?? undefined,
      },
      contractNumber: contract.number,
      items: contract.items.map((item) => ({
        position: item.position,
        description: item.description,
        unitPricePerOccasion: item.unitNet,
        quantity: chosen.get(item.id)!.quantity,
        // A KIÁLLÍTÁS ALAPESETBEN EGY-EGY ALKALMAT VISZ TÉTELENKÉNT, de a felhasználó többet is kérhet
        // (Luca, 2026-11-13) -- a szerződés `occasionsPerYear`-je az ÉVES keret, nem ennek a lapnak a sora.
        occasionsPerYear: chosen.get(item.id)!.occasions,
        vatRatePercent: item.vatRatePercent,
      })),
      subject: contract.title,
      issuedAt: now.toISOString(),
      sequenceNumber: "",
    };

    const last = await this.repository.lastNumberOfYear(
      maintenanceOrderNumberPrefix(occasionYear),
    );
    const number = nextMaintenanceOrderNumber({
      year: occasionYear,
      lastNumber: last,
    });
    orderFormInput.sequenceNumber = number;

    /*
      AZ INTEGRITÁS-ELLENŐRZÉS ITT MÁR NEM `detectUploadedFileKind` --
      az egy FELTÖLTÖTT fájlok bájt-jel alapú felismerésére épült (lásd a
      saját fejlécét: "pdf" | "jpeg" | "png"), docx-et nem ismer, és ez a
      fájl amúgy sem feltöltés, hanem a szerveren ÁLLÍTJUK elő. A valódi
      integritás-kérdés itt az, amit Balázs is kért: a docx MEGNYÍLIK-e, és
      a tételek száma EGYEZIK-e a bemenettel -- ezt a `renderMaintenanceOrderFormDocx`
      saját `itemCount`-ja adja vissza (a `docxtemplater` maga dobna hibát,
      ha a sablon vagy a kitöltés eltört volna, tehát a sikeres visszatérés
      már önmagában bizonyítja, hogy a docx megnyitható).
    */
    const rendered = await renderMaintenanceOrderFormDocx(orderFormInput);
    if (rendered.itemCount !== orderFormInput.items.length)
      throw new Error(
        "A generált megrendelőlap tételszáma nem egyezik a bemenettel. A rendelés nem jött létre, mert épp ezt neveznénk hitelesnek.",
      );

    /*
      AZ ALKALOMKERET A BESZÚRÁSSAL EGY TRANZAKCIÓBAN, SZERZŐDÉSENKÉNTI ZÁRRAL
      (`reserveOccasions`): korábban a számlálás itt, a PDF előállítása előtt
      futott, a beszúrás pedig utána, tehát két egyidejű kiállítás ugyanazt a
      maradékot láthatta. A keret ma a megrendelőlap nélküli lapokat is
      számolja (felmérés S0/1).
    */
    let reserved;
    try {
      reserved = await this.repository.reserveOccasions(
        {
          contractId: contract.id,
          year: occasionYear,
          items: contract.items.map((item) => ({
            contractItemId: item.id,
            description: item.description,
            occasionsPerYear: item.occasionsPerYear,
            // A KIÁLLÍTÁS A KÉRT ÖSSZES ALKALMAT EGYSZERRE FOGLALJA, és az aláíráskor létrejövő EGY karbantartási
            // lap / munkalap fedi mind az N alkalmat (acrobot, 2026-11-14 01:20: „egy munkalap a tétel teljes kért
            // darab- és alkalomszámával"): az nem foglal külön (`occasionsUsed`: a megrendelőlapos lap sora nem
            // számít). A szerződésből közvetlenül indított munkalap viszont új alkalom, és önmagát foglalja.
            requested: chosen.get(item.id)!.occasions,
          })),
        },
        (tx) =>
          this.repository.issue(
            {
              contractId: contract.id,
              number,
              occasionYear,
              issuedByName: actor.displayName,
              items: contract.items.map((item) => ({
                contractItemId: item.id,
                description: item.description,
                unitNet: item.unitNet,
                quantity: chosen.get(item.id)!.quantity,
                occasions: chosen.get(item.id)!.occasions,
                vatRatePercent: item.vatRatePercent,
              })),
              document: {
                fileName: `megrendelolap-${number}.docx`,
                contentType:
                  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                sizeBytes: rendered.content.length,
                content: rendered.content,
              },
            },
            tx,
          ),
      );
    } catch (error) {
      /*
        A SZÁM ITT NEM FELHASZNÁLÓI BEVITEL, hanem a `nextMaintenanceOrderNumber`
        által számolt, sorban következő érték -- egy P2002 itt VERSENYHELYZETET
        jelent (két egyidejű kiállítás ugyanabból a "legutolsó szám"-ból
        indult), nem elgépelést. Ugyanaz a hibaosztály, amit acrobot a
        szerződésszámnál jelzett (31f8c5b4): a nyers P2002 helyett magyar,
        409-es üzenet kell, ami a helyes teendőt (újrapróbálás) mondja, nem
        azt, hogy "javítsd ki a mezőt" -- itt nincs mező, amit javítani lehetne.
      */
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException(
          `A(z) ${number} megrendelőlap-szám időközben már kiosztásra került. Próbáld újra.`,
        );
      throw error;
    }
    if (!reserved.ok) throw reservationConflict(occasionYear, reserved);
    return reserved.value;
  }

  /**
   * AZ ALÁÍRT PÉLDÁNY VISSZAJÖTT -- ELLENŐRZÉS, MAJD TÁROLÁS, MAJD A
   * KARBANTARTÁSI LAP. IDEMPOTENS: EGY MEGSZAKADT PRÓBÁLKOZÁS
   * ÚJRAINDÍTVA A FÉLBEMARADT ÁLLAPOTBÓL FEJEZŐDIK BE, NEM DUPLIKÁL.
   *
   * Balázs éles hibája (2026-09-24 21:48, staging), acrobot kártyája
   * 8b1fd497: ma este élesben fut, tehát a folyamat NEM állhat félbe úgy,
   * hogy egy újrapróbálkozás kárt tesz. A négy lépés (dokumentum mentése,
   * állapotváltás, karbantartási lap, munkalapok) HÁROM különböző
   * szolgáltatáson (ez, `ServiceJobsService`, `WorksheetsService) megy át
   * -- egyetlen közös DB-tranzakcióba fogni mindet szélesebb refaktor
   * lenne, kockázatosabb, mint amit egy éles esti kiadás előtt vállalni
   * érdemes. A választott irány ehelyett IDEMPOTENCIA, lépésenként:
   *
   *   1. dokumentum + `SIGNED` állapot: EGY tranzakcióban
   *      (`saveSignedDocumentAndMarkSigned`) -- vagy mindkettő megtörténik,
   *      vagy egyik sem. Az `order.status` ezután MEGMONDJA, hogy ez a
   *      lépés kell-e még: ha már `SIGNED`, egy retry NEM fut le újra.
   *   2. karbantartási lap: `ServiceJobsService.create()`-nek MEGY egy
   *      determinisztikus `clientOperationId` (`maintenance-order-<id>-signed`)
   *      -- ez a mechanizmus MÁR LÉTEZIK (a helyszíni jegyfelvitel
   *      idempotenciája), csak eddig nem volt ide bekötve. Egy retry
   *      ugyanazt a sort kapja vissza, nem újat.
   *   3. munkalapok tételenként: ugyanígy, `maintenance-order-<id>-worksheet-<contractItemId>`
   *      kulccsal (`WorksheetsService.create()` ugyanezt a mintát ismeri).
   *   4. a lap hozzárendelése a rendeléshez (`attachServiceJob`): egy sima
   *      UPDATE, önmagában is ismételhető (ugyanazt az értéket írja be).
   *
   * A "MÁR TELJESEN KÉSZ" állapotot a `status === SIGNED && serviceJobId`
   * együttes megléte jelzi -- CSAK EZ utasítja el az újbóli feltöltést.
   * `SIGNED`, de `serviceJobId` NÉLKÜL azt jelenti, hogy egy KORÁBBI
   * próbálkozás az 1. lépésig jutott, és ezt a hívást FOLYTATÁSKÉNT kell
   * kezelni, nem elutasítani.
   */
  async uploadSignedDocument(
    id: string,
    file: Express.Multer.File,
    actor: AuthenticatedUser,
  ) {
    const order = await this.orderOrThrow(id);
    if (order.status === "REVOKED")
      throw new BadRequestException(
        "Ez a megrendelőlap vissza lett vonva, aláírt példány nem tölthető fel hozzá.",
      );
    if (order.status === "SIGNED" && order.serviceJobId)
      throw new BadRequestException("Ez a megrendelőlap már alá van írva.");

    /*
      A PARTNER'S UPLOAD ENDS WITH THE PAPER (card a6ae8266). Opening a sheet is staff's: the sheet and the worksheet
      gates refuse a partner, so trying it answered the partner with an error after the signed copy was already stored.
      The order stands signed without a sheet, and staff make it with the button (`createMissingSheet`).
    */
    if (partnerScopeOf(actor).kind !== "internal") {
      // a second file would be dropped without a word
      if (order.status !== "ISSUED")
        throw new BadRequestException("Ez a megrendelőlap már alá van írva.");
      await this.acceptPdf(file);
      await this.saveSigned(id, file);
      return this.detail(id);
    }

    /*
      A KARBANTARTÁSI LAP HELYSZÍNE MINDIG ELDŐL, MÉG A DOKUMENTUM MENTÉSE
      ELŐTT -- akkor is, ha ez a hívás valójában egy megszakadt próbálkozás
      folytatása. NEM VÁRT ÁLLAPOT, ha egy tételnek időközben (a kiállítás
      ÓTA) nincs helyszíne -- a kiállítás ezt már kizárta. Hangosan állunk
      meg: egy csendben kihagyott tétel egy vevő által aláírt lapról néma
      hiány lenne.
    */
    const items = sheetItems(order);
    const departmentId = await siteForContractItems(this.repository, items);

    if (order.status === "ISSUED") {
      await this.acceptPdf(file);
      await this.saveSigned(id, file);
    }

    // the signed paper is kept whatever happens to the sheet: a site archived since the issue holds the sheet back, not the upload
    const inactive = await this.repository.inactiveDepartments(
      items.flatMap((item) => item.departmentId ?? []),
    );
    if (inactive.size > 0) return this.detail(id);

    return this.openSignedSheet(order, departmentId, actor);
  }

  /** The signed copy, if the order still waits for one; a writer who came second gets a 409 and leaves nothing behind. */
  private async saveSigned(id: string, file: Express.Multer.File) {
    if (await this.repository.saveSignedDocumentAndMarkSigned(id, file)) return;
    const { status } = await this.orderOrThrow(id);
    throw new ConflictException(
      status === "REVOKED"
        ? "Ezt a megrendelőlapot közben visszavonták, az aláírt példány nem lett elmentve."
        : "Ezt a megrendelőlapot közben már aláírták, ez a példány nem lett elmentve.",
    );
  }

  /** The continue step of a signed order whose sheet was not made. A second press finds the sheet and makes nothing. */
  async createMissingSheet(id: string, actor: AuthenticatedUser) {
    const order = await this.orderOrThrow(id);
    if (order.status !== "SIGNED")
      throw new BadRequestException(
        "Csak aláírt megrendelőlaphoz készíthető így karbantartási lap.",
      );
    if (order.serviceJobId) return this.detail(id);
    const items = sheetItems(order);
    const departmentId = await siteForContractItems(this.repository, items);
    await refuseInactiveSites(this.repository, items);
    return this.openSignedSheet(order, departmentId, actor);
  }

  /*
    A LAP ÉS A MUNKALAPOK A KÖZÖS ÚTON (karbantartási felmérés S3): az
    eszközök a szerződésből jönnek, a lap a tételek eszközeinek uniója, a
    munkalap a saját tételéé (S1). A kulcsok a mai kulcsok, hogy egy
    újrafuttatás ugyanazt a sort találja.

    VISSZAMENŐLEG NEM PÓTOL: egy már aláírt megrendelőlap lapja egy
    újrahívásra is a meglévő sort adja vissza (`clientOperationId`), tehát
    az akkor eszköz nélkül létrejött lapok eszköz nélkül maradnak.
  */
  private async openSignedSheet(
    order: SignedSheetOrder,
    departmentId: string,
    actor: AuthenticatedUser,
  ) {
    const { serviceJobId } = await createJobFromContractItems(
      {
        repository: this.repository,
        serviceJobs: this.serviceJobs,
        worksheets: this.worksheets,
      },
      {
        title: `${order.contract.title} (${order.number})`,
        contract: {
          id: order.contract.id,
          customerId: order.contract.customerId,
        },
        departmentId,
        items: sheetItems(order),
        jobOperationId: `maintenance-order-${order.id}-signed`,
        worksheetOperationIdPrefix: `maintenance-order-${order.id}-worksheet-`,
        source: `maintenance-order ${order.id}`,
      },
      actor,
    );

    return this.repository.attachServiceJob(order.id, serviceJobId);
  }

  /**
   * MIRŐL KÉSZÜLHET MEGRENDELŐLAP: a kiállítás és a vevő saját megrendelőlapja
   * (S6) ugyanazokon a szabályokon megy át: aktív szerződés, nem beszerzési és
   * nem javítási, a tételek a szerződéséi, mindnek van helyszíne, és egy
   * helyszínre (vagy közös felső helyszínre) esnek.
   */
  private async orderableContract(dto: {
    contractId: string;
    itemIds: string[];
  }) {
    const itemIds = [...new Set(dto.itemIds)];
    const contract = await this.repository.contractForIssuance(
      dto.contractId,
      itemIds,
    );
    if (!contract) throw new NotFoundException("A szerződés nem található.");
    if (contract.status !== "ACTIVE")
      throw new BadRequestException(
        "Csak aktív szerződésre állítható ki megrendelőlap.",
      );
    // A beszerzési szerződésből számla készül, nem megrendelőlap (hétfői lista M4),
    // és a javításiból sem készül (karbantartási felmérés S0/3).
    if (contract.kind === "PURCHASE")
      throw new BadRequestException(
        "Beszerzési szerződésre nem állítható ki megrendelőlap.",
      );
    if (contract.kind === "REPAIR")
      throw new BadRequestException(
        "Javítási szerződésre nem állítható ki megrendelőlap.",
      );
    if (contract.items.length !== itemIds.length)
      throw new BadRequestException(
        "A megadott tételek között olyan van, ami nem ehhez a szerződéshez tartozik, vagy már nem létezik.",
      );

    /*
      A HELYSZÍN NÉLKÜLI TÉTELBŐL NEM LEHET MUNKALAP -- ezt itt, KIÁLLÍTÁSKOR
      kérjük számon, nem csak aláíráskor. Enélkül egy megrendelőlap kimenne,
      aláírva visszajönne, és csak AKKOR derülne ki, hogy a karbantartási
      lapot nem lehet belőle megcsinálni -- a legrosszabb pillanatban.
    */
    const helyszinNelkul = contract.items.filter((item) => !item.departmentId);
    if (helyszinNelkul.length)
      throw new BadRequestException(
        `A következő tételekhez nincs megadva helyszín a szerződésen, ezért nem állítható ki belőlük megrendelőlap: ${helyszinNelkul
          .map((item) => item.description)
          .join(", ")}.`,
      );

    /*
      EGY MEGRENDELŐLAP EGY HELYSZÍNRE KÉSZÜL, és ez a tételek KÖZÖS FELSŐ
      HELYSZÍNE is lehet (Balázs döntése, 2026-10-02 07:36 UTC, kártya
      1806e061; az éles eset a Capasuli és három medencéje). Tényleg
      független helyszíneknél itt, KIÁLLÍTÁSKOR állunk meg, és megnevezzük
      őket (`uploadSignedDocument` ugyanezt ellenőrzi).
    */
    await this.ensureOneSite(
      contract.items.map((item) => item.departmentId as string),
    );
    // an archived site would take no sheet after signing: refuse before anything is written
    await refuseInactiveSites(
      this.repository,
      contract.items,
      "Archivált helyszínre nem állítható ki megrendelőlap",
    );
    return contract;
  }

  /** Csak valódi PDF, és csak ha a dokumentum-tárban van még hely. */
  private async acceptPdf(file: Express.Multer.File) {
    if (
      file.mimetype !== "application/pdf" ||
      !file.buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))
    )
      throw new BadRequestException("Csak valódi PDF-fájl tölthető fel.");
    const limitBytes = Number(process.env.DOCUMENT_STORE_LIMIT_BYTES ?? 0);
    if (Number.isFinite(limitBytes) && limitBytes > 0) {
      const quota = decideQuota({
        usedBytes: await sumDocumentBytesInUse(),
        incomingBytes: file.buffer.length,
        limitBytes,
      });
      if (quota.state === "reject") throw new ConflictException(quota.reason);
    }
  }

  /** A helyszín-szabály a közös úton áll (`job-from-contract-items.ts`). */
  private ensureOneSite(departmentIds: readonly string[]): Promise<string> {
    return ensureOneSite(this.repository, departmentIds);
  }

  /**
   * A VEVŐ SAJÁT MEGRENDELŐLAPJA, FELTÖLTVE (karbantartási felmérés S6).
   *
   * Ugyanaz a rendelés, mint egy kiállított és aláírt megrendelőlap, csak a
   * dokumentumot a vevő adja: a szerződés-szabályok, a számozás és az
   * alkalomkeret ugyanaz (`orderableContract`, `reserveOccasions`), a sor
   * `CUSTOMER_FORM` forrással, rögtön `SIGNED` állapotban jön létre. A tételek
   * és az ár a szerződésből jönnek, a PDF-ből semmit nem olvasunk ki (S0/2):
   * ha a vevő lapja más árat mond, az a szerződés módosítása.
   *
   * A LAP ÉS A MUNKALAPOK UGYANAZON AZ ÚTON, mint az aláírásnál: a rendelés
   * `SIGNED`, lap nélkül jön létre, és az `uploadSignedDocument` folytatási
   * ága (SIGNED, `serviceJobId` nélkül) készíti el őket, ugyanazokkal a
   * kulcsokkal. Ha ez a lépés megszakad, az aláírt-dokumentum végpont
   * ugyanerre a rendelésre folytatja, ahogy egy megszakadt aláírást.
   */
  async uploadCustomerForm(
    dto: UploadCustomerFormDto,
    file: Express.Multer.File,
    actor: AuthenticatedUser,
  ) {
    const contract = await this.orderableContract(dto);
    await this.acceptPdf(file);

    const occasionYear = maintenanceOrderOccasionYear(new Date());
    const number = nextMaintenanceOrderNumber({
      year: occasionYear,
      lastNumber: await this.repository.lastNumberOfYear(
        maintenanceOrderNumberPrefix(occasionYear),
      ),
    });

    let reserved;
    try {
      reserved = await this.repository.reserveOccasions(
        {
          contractId: contract.id,
          year: occasionYear,
          items: contract.items.map((item) => ({
            contractItemId: item.id,
            description: item.description,
            occasionsPerYear: item.occasionsPerYear,
          })),
        },
        async (tx) => {
          const duplicate = await this.repository.customerFormDuplicate(
            {
              contractId: contract.id,
              itemIds: contract.items.map((item) => item.id),
              content: file.buffer,
            },
            tx,
          );
          if (duplicate) return { duplicate };
          const order = await this.repository.createCustomerForm(
            {
              contractId: contract.id,
              number,
              occasionYear,
              issuedByName: actor.displayName,
              items: contract.items.map((item) => ({
                contractItemId: item.id,
                description: item.description,
                unitNet: item.unitNet,
                quantity: item.quantity,
                // a vevő saját lapja egy alkalmat vesz fel tételenként (mint eddig)
                occasions: 1,
                vatRatePercent: item.vatRatePercent,
              })),
              document: {
                fileName: file.originalname,
                contentType: file.mimetype,
                content: file.buffer,
              },
            },
            tx,
          );
          return { order };
        },
      );
    } catch (error) {
      // a kiállítással azonos versenyhelyzet: a számot közben más kapta meg
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException(
          `A(z) ${number} megrendelőlap-szám időközben már kiosztásra került. Próbáld újra.`,
        );
      throw error;
    }
    if (!reserved.ok) throw reservationConflict(occasionYear, reserved);
    const { duplicate, order } = reserved.value;
    if (duplicate) {
      /*
        AZ ÚJRAKÜLDÉS ÖNMAGÁT GYÓGYÍTJA (barracuda, #1708): ha az első
        próbálkozás a sort már létrehozta, de a lap közben elhasalt, ugyanez a
        hívás a meglévő rendelésre folytat, ahogy egy megszakadt aláírás. Ha a
        lap már megvan, ez valódi kettős beküldés: 409, a meglévő számmal.
      */
      if (!duplicate.serviceJobId)
        return this.uploadSignedDocument(duplicate.id, file, actor);
      throw new ConflictException(
        `Ez a vevői megrendelőlap ugyanezekkel a tételekkel már fel van töltve (${duplicate.number}).`,
      );
    }
    if (!order) throw new Error("A vevői megrendelőlap sora nem jött létre.");
    return this.uploadSignedDocument(order.id, file, actor);
  }

  async revoke(
    id: string,
    dto: RevokeMaintenanceOrderDto,
    actor: AuthenticatedUser,
  ) {
    const order = await this.detail(id);
    if (order.status !== "ISSUED")
      throw new BadRequestException(
        order.status === "SIGNED"
          ? "Ez a megrendelőlap már alá van írva, nem vonható vissza."
          : "Ez a megrendelőlap már vissza van vonva.",
      );
    const revoked = await this.repository.markRevoked(
      id,
      actor.displayName,
      dto.reason?.trim() || null,
    );
    if (!revoked)
      throw new ConflictException(
        "Ez a megrendelőlap közben megváltozott (aláírták vagy visszavonták), most nem lett visszavonva. Töltsd újra.",
      );
    return revoked;
  }

  /**
   * KARBANTARTÁSI LAP A SZERZŐDÉSBŐL, MEGRENDELŐLAP NÉLKÜL (karbantartási
   * felmérés S4, B út; Balázs 2026-10-15). A helyszín és az eszközök a
   * szerződésből jönnek (a közös S3 út), a lap fedett tételei a
   * `ServiceJobContractItem` sorokba kerülnek árrögzítéssel, és az éves
   * alkalomkeretet ugyanaz a zár védi, mint a kiállítást. Ár a lapra nem kerül.
   *
   * A SORREND, ÉS MIÉRT ILYEN: a lapot és a munkalapokat a meglévő
   * szolgáltatások hozzák létre, saját adatbázis-kapcsolattal, tehát a lap nem
   * kerülhet a foglalás tranzakciójába. Ezért:
   *   1. ELŐELLENŐRZÉS a zár alatt, írás nélkül: a szokásos túllépés így lap
   *      létrehozása NÉLKÜL ad 409-et;
   *   2. a lap és a munkalapok, idempotens kulccsal (`contract-job-<kulcs>`);
   *   3. a tételsorok beszúrása, ÚJRA a zár alatt. Ha közben egy párhuzamos
   *      foglalás elvitte az utolsó alkalmat, a friss lapot LEMONDJUK (a
   *      napló megmarad, a keret nem lép túl), és 409 jön. Ha a zár foglalt,
   *      a lap marad, és 503 jön: ugyanaz a kulcs folytatja.
   * Egy újrahívás ugyanazzal a kulccsal a meglévő lapot kapja vissza; ha annak
   * már vannak tételsorai, a foglalás nem fut újra.
   *
   * A REFUSAL MEANS "NOTHING STANDS" (card 7a4abe3a). The web drops the key
   * after 400, 409 and 422, and the next press is a new request. So when one
   * of these comes while a sheet of this key is alive, the answer is 503.
   */
  async createJobFromContract(
    dto: CreateContractJobDto,
    actor: AuthenticatedUser,
  ) {
    const itemIds = [...new Set(dto.itemIds)];
    const key = dto.clientOperationId?.trim() || randomUUID();
    const contract = await this.repository.contractForIssuance(
      dto.contractId,
      itemIds,
    );
    try {
      return await this.openContractJobs(contract, itemIds, key, dto, actor);
    } catch (cause) {
      throw (await this.partlyDone(cause, contract, key, dto)) ?? cause;
    }
  }

  /** The 503 of a refusal that came while a sheet of this request is alive; null when the refusal is true. */
  private async partlyDone(
    cause: unknown,
    contract: Awaited<
      ReturnType<MaintenanceOrdersRepository["contractForIssuance"]>
    >,
    key: string,
    dto: CreateContractJobDto,
  ): Promise<ServiceUnavailableException | null> {
    if (!(cause instanceof HttpException) || !contract) return null;
    if (![400, 409, 422].includes(cause.getStatus())) return null;
    const separate = dto.separate && contract.items.length > 1;
    const named = (items: readonly { description: string }[]) =>
      items.map((item) => `„${item.description}”`).join(", ");
    const ready: string[] = [];
    const unfinished: string[] = [];
    const cancelled: string[] = [];
    const missing: typeof contract.items = [];
    /** What a new request would have to ask for: an unfinished sheet has no item row, so its item is among them. */
    const open: typeof contract.items = [];
    for (const items of separate
      ? contract.items.map((item) => [item])
      : [contract.items]) {
      const job = await this.repository.serviceJobContractItemState({
        clientOperationId: contractJobOperationId(
          key,
          separate ? items[0]!.id : undefined,
        ),
      });
      // a cancelled sheet and another contract's sheet are not this request's work
      const own = job?.contractId === contract.id ? job : null;
      const alive = own && own.status !== "CANCELLED";
      if (alive && own.itemCount > 0) {
        ready.push(own.jobNumber);
        continue;
      }
      open.push(...items);
      if (alive) unfinished.push(`${own.jobNumber} (${named(items)})`);
      else missing.push(...items);
      if (own && !alive) cancelled.push(own.jobNumber);
    }
    if (ready.length + unfinished.length === 0) return null;
    const advice = !open.length
      ? ["Minden tételnek van lapja: frissítsd az oldalt."]
      : [
          cancelled.length
            ? `Ez a kérés nem folytatható, mert egy lapja le van mondva: ${cancelled.join(", ")}.`
            : `Próbáld újra: ugyanez a kérés ${unfinished.length ? "a félbemaradt lapot befejezi" : "a hiányzó lapokat nyitja meg"}${ready.length ? ", a készekből nem nyit másikat" : ""}. Ha megint ezt kapod, előbb az okot kell megszüntetni.`,
          `${cancelled.length ? "Új kéréshez" : "Ha inkább új kérést indítasz,"} frissítsd az oldalt, ${unfinished.length ? "távolítsd el a félbemaradt lapot, " : ""}és csak ezt jelöld ki: ${named(open)}.`,
        ];
    return new ServiceUnavailableException({
      code: CONTRACT_JOB_PARTLY_DONE,
      message: [
        ...(ready.length ? [`Létrejött: ${ready.join(", ")}.`] : []),
        ...(unfinished.length
          ? [`Félbemaradt, tétel nélkül áll: ${unfinished.join(", ")}.`]
          : []),
        ...(missing.length ? [`Nincs lapja: ${named(missing)}.`] : []),
        // "start a new sheet" would stand beside the advice below and say something else
        ...(cause.message === SHEET_CANCELLED ? [] : [cause.message]),
        ...advice,
      ].join(" "),
    });
  }

  private async openContractJobs(
    contract: Awaited<
      ReturnType<MaintenanceOrdersRepository["contractForIssuance"]>
    >,
    itemIds: string[],
    key: string,
    dto: CreateContractJobDto,
    actor: AuthenticatedUser,
  ) {
    if (!contract) throw new NotFoundException("A szerződés nem található.");
    if (contract.status !== "ACTIVE")
      throw new BadRequestException(
        "Csak aktív szerződésből készíthető karbantartási lap.",
      );
    // a beszerzésiből számla, a javításiból (felmérés S0/3) semmilyen karbantartási lap nem készül
    if (contract.kind !== "MAINTENANCE")
      throw new BadRequestException(
        "Csak karbantartási szerződésből készíthető karbantartási lap.",
      );
    if (contract.items.length !== itemIds.length)
      throw new BadRequestException(
        "A megadott tételek között olyan van, ami nem ehhez a szerződéshez tartozik, vagy már nem létezik.",
      );
    // a kért darab- és alkalomszám (a hiányzó: a szerződés darabszáma, egy alkalom)
    const chosen = chosenOrderLines(dto, contract.items);
    const explicitTitle = dto.title?.trim() || null;

    if (!dto.separate || contract.items.length === 1)
      return this.createOneContractJob(
        contract,
        contract.items,
        chosen,
        key,
        contractJobTitle({
          explicit: explicitTitle,
          contractTitle: contract.title,
          items: contract.items,
        }),
        actor,
      );

    /*
      TÉTELENKÉNT KÜLÖN LAP ÉS MUNKALAP (Luca, 2026-11-13): minden kijelölt tételből önálló lap, a saját
      munkalapjával. ELŐBB MINDEN ELLENŐRZÉS MINDEN TÉTELRE, írás nélkül: a helyszín-szabály (a tételnek van
      helyszíne, és az nem archivált) és a keret (egyszer, a kért alkalmakkal). Ha bármelyik tételen elbukik, nem jön létre az első lap
      sem, ugyanúgy, mint az egy-lapos módban. Utána tételenként a megszokott út, saját kulccsal
      (`<kulcs>-<tétel>`), tehát egy újrahívás ugyanazt a lapot kapja vissza, nem újat. A helyszínszabály
      tételenként érvényes: a külön lapoknak nem kell közös helyszín.
      A MARADÉK HATÁR, kimondva: egy PÁRHUZAMOS foglalás az előellenőrzés és a ciklus között még elvihet egy
      alkalmat, és akkor az addig létrejött lapok megmaradnak (a hibás tétel lapja lemondva, lásd
      `createOneContractJob`), a válasz pedig 503 (`partlyDone`): az ugyanazzal a kulccsal küldött újrapróbálás onnan
      folytatja, a kész lapokat visszakapja, nem újakat nyit. Ha már áll lap a kulcs alatt, az előellenőrzés kimarad.
    */
    for (const item of contract.items)
      await siteForContractItems(this.repository, [
        {
          id: item.id,
          departmentId: item.departmentId,
          description: item.description,
          quantity: chosen.get(item.id)!.quantity.toNumber(),
        },
      ]);
    const nowYear = maintenanceOrderOccasionYear(new Date());
    const existing = await this.repository.serviceJobContractItemState({
      clientOperationId: contractJobOperationId(key, contract.items[0]!.id),
    });
    if (!existing) {
      await refuseInactiveSites(this.repository, contract.items);
      const precheck = await this.repository.reserveOccasions(
        {
          contractId: contract.id,
          year: nowYear,
          items: contract.items.map((item) => ({
            contractItemId: item.id,
            description: item.description,
            occasionsPerYear: item.occasionsPerYear,
            requested: chosen.get(item.id)!.occasions,
          })),
        },
        async () => null,
      );
      if (!precheck.ok) throw contractJobReservationError(nowYear, precheck);
    }
    const serviceJobIds: string[] = [];
    for (const item of contract.items) {
      const { serviceJobId } = await this.createOneContractJob(
        contract,
        [item],
        chosen,
        `${key}-${item.id}`,
        separateContractJobTitle({
          explicit: explicitTitle,
          contractTitle: contract.title,
          item,
        }),
        actor,
      );
      serviceJobIds.push(serviceJobId);
    }
    return { serviceJobId: serviceJobIds[0]!, serviceJobIds };
  }

  /** EGY LAP A KIVÁLASZTOTT TÉTELEKBŐL: a korábbi `createJobFromContract` törzse, a kért darab- és alkalomszámmal. */
  private async createOneContractJob(
    contract: NonNullable<
      Awaited<ReturnType<MaintenanceOrdersRepository["contractForIssuance"]>>
    >,
    contractItems: typeof contract.items,
    chosen: ReturnType<typeof chosenOrderLines>,
    key: string,
    title: string,
    actor: AuthenticatedUser,
  ): Promise<{ serviceJobId: string; serviceJobIds: string[] }> {
    const items = contractItems.map((item) => ({
      id: item.id,
      departmentId: item.departmentId,
      description: item.description,
      quantity: chosen.get(item.id)!.quantity.toNumber(),
      occasions: chosen.get(item.id)!.occasions,
    }));
    const departmentId = await siteForContractItems(this.repository, items);
    const reservation = {
      contractId: contract.id,
      items: contractItems.map((item) => ({
        contractItemId: item.id,
        description: item.description,
        occasionsPerYear: item.occasionsPerYear,
        requested: chosen.get(item.id)!.occasions,
      })),
    };
    const nowYear = maintenanceOrderOccasionYear(new Date());
    /*
      A KULCS ALATTI LAP, MÉG A LÉTREHOZÁS ELŐTT (barracuda 31714, 31720).
      Lemondott lapot nem folytatunk, és egy másik szerződés lapja alá nem
      teszünk munkalapot (az új kérés tételeinek munkalap-kulcsai újak
      lennének, tehát a 409 előtt idegen munkalapok keletkeznének). Ha a lap már
      áll, az előellenőrzés kimarad: a saját tételsorait felhasználásnak látná,
      egy félbemaradt lapot pedig élve hagyna egy 409 mögött. Annak a kerete a
      végső foglaláskor dől el, és ha elfogyott, a lap lemondva marad.
    */
    const existing = await this.repository.serviceJobContractItemState({
      clientOperationId: contractJobOperationId(key),
    });
    if (existing) assertContinuable(existing, contract.id);

    if (!existing) {
      await refuseInactiveSites(this.repository, contractItems);
      const precheck = await this.repository.reserveOccasions(
        { ...reservation, year: nowYear },
        async () => null,
      );
      if (!precheck.ok) throw contractJobReservationError(nowYear, precheck);
    }

    const { serviceJobId } = await createJobFromContractItems(
      {
        repository: this.repository,
        serviceJobs: this.serviceJobs,
        worksheets: this.worksheets,
      },
      {
        title,
        contract: { id: contract.id, customerId: contract.customer.id },
        departmentId,
        items,
        jobOperationId: contractJobOperationId(key),
        worksheetOperationIdPrefix: `${contractJobOperationId(key)}-worksheet-`,
        source: `contract-job ${key}`,
      },
      actor,
    );

    const state = await this.repository.serviceJobContractItemState({
      id: serviceJobId,
    });
    if (!state)
      throw new Error(
        `A most létrehozott ${serviceJobId} karbantartási lap nem található.`,
      );
    // ugyanaz az ellenőrzés a létrehozás után is: egy párhuzamos kérés
    // ugyanazzal a kulccsal közben hozhatta létre a lapot
    assertContinuable(state, contract.id);
    if (state.itemCount > 0)
      return { serviceJobId, serviceJobIds: [serviceJobId] };

    const year = maintenanceOrderOccasionYear(state.createdAt);
    const reserved = await this.repository.reserveOccasions(
      { ...reservation, year },
      (tx) =>
        this.repository.insertServiceJobContractItems(
          tx,
          serviceJobId,
          contractItems.map((item) => ({
            contractItemId: item.id,
            description: item.description,
            unitNet: item.unitNet,
            quantity: chosen.get(item.id)!.quantity,
            occasions: chosen.get(item.id)!.occasions,
            vatRatePercent: item.vatRatePercent,
          })),
        ),
    );
    // a busy lock leaves the sheet as it is: a cancelled one could not be continued under the kept key
    if (!reserved.ok && "busy" in reserved)
      throw contractJobReservationError(year, reserved);
    if (!reserved.ok) {
      // a rendszer saját visszavonása, nem a felhasználói lezárási kapun át (kártya f1c14dcb): a lap lemondva marad, a hívó a keret 409-ét kapja
      await this.serviceJobs.cancelFailedCreation(
        serviceJobId,
        "A szerződés alkalomkeretét a lap létrehozása közben egy párhuzamos foglalás elvitte; a lap tételek nélkül lemondva.",
        actor.id,
      );
      throw reservationConflict(year, reserved);
    }
    return { serviceJobId, serviceJobIds: [serviceJobId] };
  }
}
