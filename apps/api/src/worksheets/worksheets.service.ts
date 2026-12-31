import {
  partnerScopeOf,
  rowBelongsToScope,
  type PartnerScope,
} from "../auth/partner-scope.util.js";
import { assignedUnitIdsFor } from "../service-jobs/assigned-units.query.js";
import { worksheetUnitAllowed } from "./worksheet-unit-scope.js";
import { mayHideRows } from "../common/hidden-rows.js";
import { budapestDayKey } from "../dashboard/budapest-day.js";
import {
  canEditWorksheetEntry,
  describeEntryEditRefusal,
} from "./worksheet-entry-permission.js";
import {
  describeEmptySignerList,
  type WorksheetSignerSource,
} from "./worksheet-signer.js";
import {
  describeSigningCodeFailure,
  isWellFormedSigningCode,
} from "./worksheet-signing-code.js";
import { verifyPassword } from "../users/password.util.js";
import { requireInternalWriter } from "./worksheet-internal-write.js";
import {
  FINISH_NEEDS_DESCRIPTION,
  finishDecision,
  finishTime,
  photoAsset,
  redrawsIssuedSheet,
  workStepTime,
} from "./worksheet-maintenance-work.js";
import { isPrismaUniqueConstraintViolation } from "../common/prisma-error.util.js";
import { randomUUID } from "node:crypto";

import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import {
  discardStoredDocument,
  DocumentOverQuota,
  DocumentRejected,
  prepareDocument,
} from "../documents/document-intake.js";
import { assertStorageKeyMatches } from "../service-assets/document-store/document-storage-key.js";
import {
  documentUnavailableMessage,
  type DocumentStore,
} from "../service-assets/document-store/document-store.js";
import { DOCUMENT_STORE } from "../service-assets/document-store/document-store.provider.js";
import {
  hasPermission,
  PERMISSIONS,
  type WorksheetSignerCandidate,
} from "@acropora/types";
import type {
  AuthenticatedUser,
  WorksheetAttachableListResponse,
  WorksheetCopyResult,
  WorksheetDetail,
  WorksheetPhotoPhase,
  WorksheetVersionDiff,
} from "@acropora/types";

import type {
  AmendWorksheetDto,
  FinishWorksheetWorkDto,
  StartWorksheetWorkDto,
  CreateWorksheetDepartmentDto,
  CreateWorksheetDto,
  CreateWorksheetLineDto,
  SetWorksheetAssetsDto,
  SetWorksheetAssigneesDto,
  SetWorksheetPartnerCodeDto,
  SignWorksheetVersionDto,
  UpdateWorksheetDraftDto,
  UpdateWorksheetLineDto,
  WorksheetContentDto,
  WorksheetLineDto,
  WorksheetListQueryDto,
} from "./dto/worksheet.dto.js";
import { mayWorksheetJoinTicket } from "../common/worksheet-under-ticket.js";
import { mayWorksheetBeSigned } from "../common/worksheet-signature-gate.js";
import { normalizeDocumentCaption } from "../documents/document-caption.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { TicketMailService } from "../notifications/mail/ticket-mail.service.js";
import { normalizeAssigneeIds } from "./worksheet-assignment.js";
import {
  normalizeWorksheetContent,
  normalizeWorksheetLine,
  type NormalizedWorksheetContent,
  type NormalizedWorksheetLine,
} from "./worksheet-content.js";
import {
  BULK_SHEETS_MAX,
  mergeSheets,
  pickIssuedSheet,
  zipSheets,
} from "./worksheet-bulk-sheets.js";
import { isSheetArchive } from "./worksheet-sheet-regeneration.js";
import { diffWorksheetVersions } from "./worksheet-diff.js";
import {
  copyOperationId,
  WORKSHEET_COPY_MAX,
  worksheetCopyInput,
} from "./worksheet-copy.js";
import {
  WORKSHEET_NUMBER_ISSUE_MESSAGES,
  type WorksheetNumberIssue,
} from "./worksheet-number.js";
import {
  WorksheetsRepository,
  type WorksheetCloseFailure,
} from "./worksheets.repository.js";
import { hideSupersededIssuedSheets } from "./worksheet-sheet-document.js";
import type { WorksheetLineWriteResult } from "./worksheets.types.js";
import {
  currentVersionRow,
  toComparableVersion,
  toWorksheetDetail,
  type WorksheetDetailRow,
} from "./worksheets.types.js";
import {
  thumbnailResponse,
  wantsThumbnail,
} from "../documents/document-thumbnail.js";

function isNumberIssue(reason: string): reason is WorksheetNumberIssue {
  return reason in WORKSHEET_NUMBER_ISSUE_MESSAGES;
}

function regenerationFailure(
  reason: Extract<
    Awaited<ReturnType<WorksheetsRepository["regenerateIssuedSheet"]>>,
    { ok: false }
  >["reason"],
) {
  if (reason === "NOT_FOUND")
    return new NotFoundException("A munkalap nem található.");
  if (reason === "NOT_CLOSED")
    return new ConflictException(
      "A munkalap még nincs lezárva: a PDF a lezáráskor készül, addig nincs mit újragenerálni.",
    );
  if (reason === "NO_SHEET")
    return new ConflictException(
      "A lezárt laphoz nincs kiadott PDF, ezért nincs mit újragenerálni. A hiányzó PDF pótlása külön lépés.",
    );
  if (reason === "SIGNED_SHEET_MISSING")
    return new ConflictException(
      "Az aláírt laphoz nincs végleges PDF, ezért nincs mit újragenerálni. A lezáráskori példány az aláírás előtti állapotot rögzíti, azt nem írjuk át.",
    );
  return new ConflictException(
    "A PDF-et közben más is újragenerálta: töltsd újra a lapot.",
  );
}

function closeFailure(reason: WorksheetCloseFailure) {
  if (reason === "NOT_FOUND")
    return new NotFoundException("A munkalap nem található.");
  if (reason === "NOT_DRAFT")
    return new ConflictException("A munkalap már le van zárva.");
  if (reason === "NO_LINES")
    return new BadRequestException("Tétel nélküli munkalap nem zárható le.");
  if (isNumberIssue(reason))
    return new BadRequestException(WORKSHEET_NUMBER_ISSUE_MESSAGES[reason]);
  return new ConflictException("A munkalap lezárása nem sikerült.");
}

/** A partner (portál) mondata, ha a lapnak nincs jegye: neki nem nyílik jegy, és nincs mit tennie, csak szólni. */
const PARTNER_NO_TICKET_MESSAGE =
  "Ez a munkalap még nem írható alá: hiányzik hozzá a hibajegy. Szólj nekünk, és pótoljuk.";

/**
 * A LEZÁRT LAP KIOSZTÁSÁNAK TILTÁSA (acrobot, 2026-11-25, technikai döntés): a felelősök és az eszközök egy aláírt lapon nem módosíthatók (409). Ha
 * az irodának javítania kell, az a munkalap újranyitásán (új verzió, indoklással) át megy; admin kivétel nincs.
 */
const CLOSED_ASSIGNMENT_MESSAGE = (what: string) =>
  `A lezárt munkalap ${what} nem módosíthatók. Javításhoz nyisd újra a munkalapot új verzióban, indoklással.`;

/** Két azonosító-lista ugyanaz a HALMAZ-e (sorrend és ismétlés nélkül). */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

@Injectable()
export class WorksheetsService {
  /**
   * The notifier is optional so that every existing unit test - and any caller
   * that has no interest in phones - can build this service with the
   * repository alone. A worksheet is not worth less when nobody is notified,
   * and the assignment must not depend on it.
   */
  private readonly logger = new Logger(WorksheetsService.name);

  constructor(
    private readonly repository: WorksheetsRepository,
    @Optional() private readonly notifications?: NotificationsService,
    /**
     * A DOKUMENTUM-TAROLO ELHAGYHATO, es ez a meglevo tesztek miatt van igy:
     * a lap-tesztek tobb tucat helyen allitjak elo a szolgaltatast, es egyik
     * sem tolt fel fajlt. Ha kotelezo lenne, mindegyiket at kellene irni --
     * a feltoltesi ut viszont KIMONDJA, ha hianyzik, tehat nem nema.
     */
    @Optional()
    @Inject(DOCUMENT_STORE)
    private readonly documentStore?: DocumentStore,
    /**
     * A LEVELKULDO IS ELHAGYHATO, ugyanabbol az okbol, mint a push-ertesito: a
     * lap-tesztek tobb tucat helyen allitjak elo ezt a szolgaltatast, es egyik
     * sem var levelet. A hianya NEM nema: a `TicketMailService` sajat specje
     * meri, hogy mikor kuld es mikor nem.
     */
    @Optional() private readonly ticketMail?: TicketMailService,
  ) {}

  /**
   * FENYKEP (VAGY EGYEB FAJL) A MUNKALAPHOZ.
   *
   * === MIHEZ KOTODIK, ES MIERT NEM A VERZIOHOZ ===
   *
   * A kep BIZONYITEK a munkarol, nem a lap SZOVEGENEK resze. Egy alairt verzio
   * valtozatlan: ha a kep a verziohoz tartozna, egy kesobb erkezo fenykep vagy
   * nem ferne fel, vagy egy alairt rekordot irna at. ALAIRAS UTAN IS
   * felkerulhet -- a bizonyitek gyakran keson erkezik.
   *
   * A FELTOLTES SZABALYAI A KOZOS MAGBAN allnak, ugyanazok, mint az eszkoznel.
   */
  async addDocument(
    id: string,
    type: "PHOTO" | "OTHER",
    file: Express.Multer.File,
    actorUserId: string,
    scope: PartnerScope,
    caption?: string | null,
    /** A karbantartási fázis, az eszköz és a telefon idempotencia-kulcsa (593d8014); a régi hívóknál üres. */
    maintenance: {
      phase?: WorksheetPhotoPhase;
      assetId?: string;
      clientOperationId?: string;
    } = {},
  ) {
    // AZ ÚJRAKÜLDÉS ELŐBB: a sorból másodszor érkező kép a korábbi sort kapja vissza, nem egy másodikat (ugyanaz a minta, mint az üzemeltetési naplónál)
    const clientOperationId = maintenance.clientOperationId?.trim() || null;
    if (clientOperationId) {
      const existing =
        await this.repository.documentByClientOperationId(clientOperationId);
      if (existing) return replayedDocument(existing, id, actorUserId);
    }

    // A JOGOSULTSAG ITT DOL EL, nem a magban: a lap sajat hatokor-szabalya
    // vonatkozik ra, es azt egy kozos modul nem ismerheti.
    const lap = await this.repository.detail(id, scope);
    if (!lap) throw new NotFoundException("A munkalap nem található.");
    // A HIANY EGYFELE ALAKBAN ALL, es a szabaly KOZOS a harom gazdan.
    const felirat = normalizeDocumentCaption(caption);
    if (maintenance.phase && type !== "PHOTO")
      throw new BadRequestException("Fázis csak fényképhez adható meg.");
    // az eszközlistát csak a karbantartási kép kérdezi: a régi feltöltés útja változatlan
    const asset =
      maintenance.phase || maintenance.assetId
        ? photoAsset(
            lap.assets.map((link) => link.assetId),
            maintenance.assetId,
            maintenance.phase,
          )
        : ({ ok: true, assetId: null } as const);
    if (!asset.ok)
      throw new BadRequestException(
        "A választott eszköz nem szerepel ezen a munkalapon.",
      );

    if (!this.documentStore)
      throw new ServiceUnavailableException(
        "A dokumentum-tároló nincs beállítva ebben a példányban.",
      );

    const documentId = randomUUID();
    let prepared;
    try {
      prepared = await prepareDocument(
        { owner: "worksheet", ownerId: id, documentId, file },
        {
          store: this.documentStore,
          usedBytes: () => this.repository.documentBytesInUse(),
          logger: this.logger,
        },
      );
    } catch (error) {
      // A KET ELUTASITAS KET KULONBOZO HTTP VALASZ: a rossz fajl a KULDO
      // hibaja (400), a betelt keret a rendszere (409).
      if (error instanceof DocumentRejected)
        throw new BadRequestException(error.message);
      if (error instanceof DocumentOverQuota)
        throw new ConflictException(error.message);
      throw error;
    }

    const row = {
      ...prepared.common,
      worksheetId: id,
      type,
      caption: felirat,
      actorUserId,
      phase: maintenance.phase ?? null,
      assetId: asset.assetId,
      clientOperationId,
    };
    let created;
    try {
      created =
        prepared.placement === "database"
          ? await this.repository.addDocument({
              ...row,
              content: prepared.content,
            })
          : await this.repository.addDocument({
              ...row,
              content: null,
              storageKey: prepared.storageKey,
            });
    } catch (error) {
      // A SOR NEM JOTT LETRE, TEHAT A FAJL SEM MARADHAT.
      if (prepared.placement !== "database")
        await discardStoredDocument(
          { owner: "worksheet", ownerId: id, documentId },
          { store: this.documentStore },
        );
      // két párhuzamos újraküldés: a vesztes a nyertes sorát kapja
      if (
        clientOperationId &&
        isPrismaUniqueConstraintViolation(error, "clientOperationId")
      ) {
        const winner =
          await this.repository.documentByClientOperationId(clientOperationId);
        if (winner) return replayedDocument(winner, id, actorUserId);
      }
      throw error;
    }

    // a verziót csak a karbantartási kép olvassa: a régi feltöltés útja változatlan
    if (maintenance.phase) {
      const version = currentVersionRow(lap);
      if (redrawsIssuedSheet(maintenance.phase, version))
        // az aláírásra már kiküldött példányt a partner láthatta: annak archív sora megmarad (barracuda 63914)
        await this.redrawAfterLatePhoto(
          id,
          version.sentForSignatureAt !== null,
        );
    }
    return created;
  }

  /**
   * A KIADOTT PDF ÚJRARAJZOLÁSA EGY KÉSVE BEÉRKEZETT KARBANTARTÁSI KÉP UTÁN (acrobot 63878). A feltöltés ettől NEM bukik el: a kép a
   * lapon van, és a hiba a naplóba kerül; a lap kézi újragenerálása (`POST :id/sheet/regenerate`) ugyanezt pótolja. Archív sor csak a már
   * kiküldött lapnál marad (`archive`): a ki nem küldött példányt senki nem látta, az csak ugyanannak a munkának a hiányos változata.
   */
  private async redrawAfterLatePhoto(
    id: string,
    archive: boolean,
  ): Promise<void> {
    try {
      const result = await this.repository.regenerateIssuedSheet(id, {
        actorName: "rendszer (késve beérkezett karbantartási fotó)",
        at: new Date()
          .toLocaleString("sv-SE", { timeZone: "Europe/Budapest" })
          .slice(0, 16),
        archive,
      });
      if (!result.ok)
        this.logger.warn(
          `worksheet ${id}: the issued sheet was not redrawn after a late maintenance photo (${result.reason})`,
        );
    } catch (error) {
      this.logger.error(
        `worksheet ${id}: redrawing the issued sheet after a late maintenance photo failed`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * A KARBANTARTÁS KEZDÉSE A HELYSZÍNEN (593d8014). Belsős lépés, mint az átadás. Az Előtte fényképet a telefon kéri meg (lásd `worksheet-maintenance-work.ts`).
   * Egy sorból újraküldött kezdés nem írja felül az első időpontot: a már elkezdett lap változatlanul jön vissza.
   */
  async startWork(
    id: string,
    input: StartWorksheetWorkDto,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<WorksheetDetail> {
    requireInternalWriter(actor, "A karbantartás kezdése");
    const lap = await this.requireWorksheet(id, { kind: "internal" });
    if (lap.workStartedAt) return this.detailAfterWrite(id);
    // az Előtte fotót a telefon kéri, nem itt: a képek a sorból később is beérhetnek (`worksheet-maintenance-work.ts` fejléce)
    await this.repository.setWorkStarted(id, {
      at: workStepTime(input.at, now),
      byUserId: actor.id,
    });
    return this.detailAfterWrite(id);
  }

  /**
   * A KARBANTARTÁS BEFEJEZÉSE (593d8014): leírás kell, ami a verzió `description` mezőjébe megy (acrobot 63878); az Utána fényképet a telefon kéri meg.
   * Ugyanúgy újraküldhető, mint a kezdés. A lezárás külön lépés marad: az osztja a számot, és térerőt kér.
   */
  async finishWork(
    id: string,
    input: FinishWorksheetWorkDto,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<WorksheetDetail> {
    requireInternalWriter(actor, "A karbantartás befejezése");
    const lap = await this.requireWorksheet(id, { kind: "internal" });
    if (lap.workFinishedAt) return this.detailAfterWrite(id);
    const decision = finishDecision({
      requestedDescription: input.description,
      version: toWorksheetDetail(lap).currentVersion,
    });
    if (!decision.ok) throw new ConflictException(FINISH_NEEDS_DESCRIPTION);
    // ha a kezdés még nem ért be a sorból, a befejezés hozza (a telefon a kezdés idejét is küldi)
    const startedAt = lap.workStartedAt ?? workStepTime(input.startedAt, now);
    await this.repository.setWorkFinished(id, {
      startedAt,
      at: finishTime(input.at, startedAt, now),
      byUserId: actor.id,
      draftVersion: decision.draftVersion,
    });
    return this.detailAfterWrite(id);
  }

  /**
   * A FELIRAT ATIRASA EGY MAR FELTOLTOTT CSATOLMANYON.
   *
   * MIERT KELL A FELTOLTESKORI MELLE: a bizonyitek gyakran elobb keszul el,
   * mint a magyarazata. A szerelo a helyszinen fenykepez, es az iroda az, aki
   * utolag megnevezi, mit latunk rajta.
   *
   * UGYANAZ A HATOKOR-SZABALY, mint a feltoltesnel: a lapot eloszor a hivo
   * hatokorevel kell megtalalni.
   */
  async setDocumentCaption(
    id: string,
    documentId: string,
    caption: string | null | undefined,
    scope: PartnerScope,
  ): Promise<{ ok: true }> {
    const lap = await this.repository.detail(id, scope);
    if (!lap) throw new NotFoundException("A munkalap nem található.");
    const erintett = await this.repository.setDocumentCaption(
      id,
      documentId,
      normalizeDocumentCaption(caption),
    );
    // A NULLA ERINTETT SOR NEM SIKER: a felulet a sajat begepelt szoveget
    // mutatna tovabb, mintha mentve lenne.
    if (erintett === 0)
      throw new NotFoundException("A csatolmány nem található.");
    return { ok: true };
  }

  /** Egy lap csatolmanyai, tartalom nelkul. */
  /**
   * A KIJELÖLT LAPOK KIADOTT PDF-JEI EGY FÁJLBAN (kártya a785e580). Minden lapra a SAJÁT hatókör-ellenőrzés
   * fut (ugyanaz a `detail`, mint az egy csatolmány letöltésénél): a hatókörön kívüli és a nem létező azonosító
   * UGYANAZ a kihagyott, nem derül ki belőle, melyik volt. A kihagyott lap nem hiba: a hívó kimondja a
   * felhasználónak, hányat és melyiket (a sorszámukkal) hagytuk ki. Ha egyetlen lapnak sincs kiadott PDF-je,
   * a válasz 400, nem üres fájl.
   */
  async bulkIssuedSheets(
    ids: readonly string[],
    format: "zip" | "merged",
    scope: PartnerScope,
    now: Date = new Date(),
  ) {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || unique.length > BULK_SHEETS_MAX)
      throw new BadRequestException(
        `Egyszerre legfeljebb ${BULK_SHEETS_MAX} munkalapot lehet kijelölni.`,
      );
    const files: { fileName: string; bytes: Uint8Array }[] = [];
    const skipped: { id: string; number: string | null }[] = [];
    for (const id of unique) {
      const lap = await this.repository.detail(id, scope);
      if (!lap) {
        skipped.push({ id, number: null });
        continue;
      }
      const documents = await this.repository.documents(id);
      // the current version's sheet, not any version's (c410bac8): a reopened sheet's old signed copy must not go out
      const sheet = pickIssuedSheet(documents, currentVersionRow(lap).id);
      if (!sheet) {
        skipped.push({ id, number: lap.number ?? null });
        continue;
      }
      const document = await this.documentBytes(id, sheet.id, scope);
      files.push({ fileName: document.fileName, bytes: document.bytes });
    }
    if (files.length === 0)
      throw new BadRequestException(
        "A kijelölt munkalapok egyikének sincs még kiadott PDF-je (lezáratlanok).",
      );
    const day = budapestDayKey(now);
    const body = format === "zip" ? zipSheets(files) : await mergeSheets(files);
    return {
      bytes: body,
      fileName: `munkalapok-${day}.${format === "zip" ? "zip" : "pdf"}`,
      contentType: format === "zip" ? "application/zip" : "application/pdf",
      included: files.length,
      skipped,
    };
  }

  async documents(id: string, scope: PartnerScope) {
    const lap = await this.repository.detail(id, scope);
    if (!lap) throw new NotFoundException("A munkalap nem található.");
    // a verzió azonosítója csak a rejtéshez kell (`hideSupersededIssuedSheets`), a válaszba nem kerül
    const items = hideSupersededIssuedSheets(
      await this.repository.documents(id),
    ).map(({ worksheetVersionId: _version, ...item }) => item);
    // A régi elrendezésű (archív) példány belső előzmény: a partner portál a lap összes csatolmányát listázza, ezért itt szűrünk (és a letöltésben is, lásd `documentBytes`)
    return {
      items:
        scope.kind === "internal"
          ? items
          : items.filter((item) => !isSheetArchive(item)),
    };
  }

  /**
   * EGY CSATOLMANY BAJTJAI.
   *
   * A KET FORRAS KULON AG, es a tarolo-kulcs EGYEZESET ellenorizzuk: ha a sor
   * mas elrendezessel keszult, a helyes viselkedes a MEGALLAS, nem az, hogy a
   * mai elrendezes szerint keresunk egy fajlt, ami nincs ott.
   */
  async documentBytes(
    id: string,
    documentId: string,
    scope: PartnerScope,
    variant?: string,
  ) {
    const lap = await this.repository.detail(id, scope);
    if (!lap) throw new NotFoundException("A munkalap nem található.");

    /*
      A CSEMPE KEPE ELOSZOR, ES CSAK AKKOR, HA A HIVO AZT KERTE.

      A HATOKOR-ELLENORZES MAR MEGTORTENT FELETTE: ez az ag ugyanazon a kapun
      belul all, tehat egy belyegkep sem erheto el olyannak, aki a csatolmanyt
      magat nem lathatja.

      A VISSZAESES HALLGATOLAGOS, ES EZ MEGKOTES (acrobot, 2026-09-18): ha nincs
      belyegkep -- mert regi a sor, mert PDF, vagy mert az eloallitas elhasalt --,
      a valasz az EREDETI. Egy hibauzenet itt azt jelentene, hogy a csempe
      eltorik olyan sorokon, amik ma hibatlanul mukodnek.
    */
    if (wantsThumbnail(variant)) {
      const kicsi = await this.repository.documentThumbnail(id, documentId);
      if (kicsi) return thumbnailResponse(kicsi);
    }

    const document = await this.repository.document(id, documentId);
    if (!document) throw new NotFoundException("A csatolmány nem található.");
    // az archív példány a partner elől rejtett: azonosítóval sem érhető el (ugyanaz a 404, mint a nem létezőé)
    if (scope.kind !== "internal" && isSheetArchive(document))
      throw new NotFoundException("A csatolmány nem található.");

    if (document.content) return { ...document, bytes: document.content };

    /**
     * INNENTOL A SOR LETEZIK, ES A TARTALMA NINCS A SORBAN. Harom kulonbozo ok
     * vezet ide, es 2026-09-09-ig MIND A HAROM ugyanazt a 404-et adta -- vagyis
     * ugy neztek ki, mintha a csatolmany nem letezne.
     *
     * MA ez az ag szinte sosem fut: a `content` ott all a soron. A regi sorok
     * TAROLORA HELYEZESE utan viszont ez lesz az EGYETLEN olvasasi ut, es akkor
     * egy tarolo-hiba vagy egy hianyzo beallitas TOMEGES "nincs ilyen
     * csatolmany" alakban jelenne meg. Aki azt latja, ADATOT fog keresni, nem
     * beallitast.
     *
     * A feltoltesi ut ugyanezen a szolgaltatason MAR 503-at ad a be nem kotott
     * tarolora, sajat uzenettel. A letoltes ettol tert el: ugyanaz a feltetel
     * ott 503, itt 404 volt.
     */
    if (!this.documentStore)
      throw new ServiceUnavailableException(
        "A dokumentum-tároló nincs beállítva ebben a példányban.",
      );

    if (!document.storageKey)
      throw new ServiceUnavailableException(
        "A csatolmánynak nincs tartalma egyik forrásban sem.",
      );

    const key = { owner: "worksheet" as const, ownerId: id, documentId };
    assertStorageKeyMatches(document.storageKey, key);
    const bytes = await this.documentStore.get(key);
    if (!bytes)
      throw new ServiceUnavailableException(documentUnavailableMessage());
    return { ...document, bytes };
  }

  /**
   * A LISTA HIVOJA MOSTANTOL A FELHASZNALO, NEM A KESZ HATOKOR (2026-09-22).
   *
   * Balazs, 07:46:59 UTC: egy partner-felhasznalo CSAK a hozza rendelt
   * helyszinek dolgait lassa. A szabaly KETTOBOL all (kie a sor, ES hol all),
   * es mind a kettot ugyanabbol a felhasznalobol kell feloldani -- ugyanaz az
   * alak, mint a `serviceJobVisibilityFor` a hibajegyeknel.
   *
   * A BELSOS AGON A MASODIK LEKERDEZEST EL SEM INDITJUK: ott a szuro ures,
   * tehat a hozzarendelt helyszinek nem szamitanak.
   */
  /** The menu number: see `WorksheetsRepository.countAssignedDrafts`. */
  async navigationCount(user: AuthenticatedUser): Promise<number> {
    const scope = partnerScopeOf(user);
    const assignedUnitIds =
      scope.kind === "internal"
        ? []
        : await this.repository.assignedUnitIds(user.id);
    return this.repository.countAssignedDrafts(scope, assignedUnitIds, user.id);
  }

  async list(
    query: WorksheetListQueryDto,
    user: AuthenticatedUser,
    mayHide = false,
  ) {
    const scope = partnerScopeOf(user);
    const assignedUnitIds =
      scope.kind === "internal"
        ? []
        : await this.repository.assignedUnitIds(user.id);
    return this.repository.list(query, scope, assignedUnitIds, mayHide);
  }

  /**
   * A FRISSEN IRT LAP VISSZAADASA, BELSOS HATOKORREL -- es azert kulon nev,
   * mert tiz irasi metodus vegen all ugyanez.
   *
   * === AZ INDOK 2026-09-21-IG HAMIS VOLT, ES EZERT AT VAN IRVA ===
   *
   * Itt az allt, hogy "mindegyik SERVICE_MANAGE jog alatt fut, amit
   * partner-oldali felhasznalo nem kap meg". A masodik fele NEM IGAZ: a
   * `PARTNER_SERVICE` szerep VISELI a `SERVICE_MANAGE` jogot (`auth.ts`), tehat
   * a jog onmagaban SOHA nem zarta ki a partnert.
   *
   * === AMI MA TENYLEG VED, ES AMI NEM ===
   *
   * HAROM irasi uton a hivo hatokore MOSTANTOL ellenorzott
   * (`requireInternalWriter`): `updateDraft`, `setAssignees`, `setAssets`. Ott
   * ez a fuggveny bizonyitottan belsos kerot szolgal ki.
   *
   * EZ A BEKEZDES 2026-09-23-IG AZT ALLITOTTA, HOGY A SOR- ES BEJEGYZES-
   * VEGPONTOK NEM ELLENORZOTTEK, ES A 4f1f92db KARTYA TARTJA SZAMON OKET.
   * VISSZAMERVE MA MAR NEM IGAZ: a sor-vegpontok (`addLine`, `updateLine`,
   * `removeLine`) a kozos `requireDraftVersionId`-n keresztul, a bejegyzes-
   * vegpontok (`addEntry`, `updateEntry`) pedig kozvetlenul hivjak a
   * `requireInternalWriter`-t. A 4f1f92db kartya ezt a resz-allitast lezarta;
   * a tobbi irasi metodus vedelmet ez a bekezdes nem allitja, mert nem is azt
   * merte.
   *
   * MIERT MARAD MEGIS BELSOS A VISSZAADAS: a FRISSEN IRT lapot adja vissza
   * annak, aki epp irta. Egy szukites itt azt jelentene, hogy a sikeres iras
   * utan a valasz ures -- a hiba a hatokor-kapunal all meg, nem itt.
   */
  private detailAfterWrite(id: string): Promise<WorksheetDetail> {
    return this.detail(id, { kind: "internal" });
  }

  async detail(id: string, scope: PartnerScope): Promise<WorksheetDetail> {
    const detail = toWorksheetDetail(await this.requireWorksheet(id, scope));
    if (scope.kind === "internal") return detail;
    const [seen] = await this.repository.ticketsSeenBy([detail], scope);
    return seen!;
  }

  async departments(
    customerId: string,
    scope: PartnerScope,
    actorUserId: string,
  ) {
    // AZ UTVONALBAN ALLO PARTNER EGYEZZEN A KEROEVEL. Itt nincs betoltott sor,
    // amin ellenorizni lehetne: maga az utvonal-parameter a tulajdonos. A nem
    // egyezo keres 404, nem 403 -- ugyanabbol az okbol, mint mashol.
    if (!rowBelongsToScope({ customerId }, scope)) {
      throw new NotFoundException("A partner nem található.");
    }
    await this.requireCustomer(customerId);
    /**
     * A KIOSZTOTT HELYSZINEK A KERO SAJAT LISTAJA, NEM AZ UTVONALBOL JON.
     * Az utvonalban csak az ugyfel all; hogy a keronek MELYIK helyszinei
     * vannak, azt egyedul a munkamenet dontheti el.
     */
    const assignedUnitIds = await assignedUnitIdsFor(actorUserId);
    return this.repository.departments(customerId, scope, assignedUnitIds);
  }

  async createDepartment(
    actor: AuthenticatedUser,
    customerId: string,
    input: CreateWorksheetDepartmentDto,
  ) {
    /*
      A HATOKOR A KEROBOL JON. Az alegyseg a vevo torzsadata: egy partner-fiok
      BARMELYIK vevo ala vehetett fel alegyseget, mert a `customerId` az
      UTVONALBOL jott, es a kero sehonnan.
    */
    requireInternalWriter(actor, "Alegység létrehozása");
    await this.requireCustomer(customerId);
    try {
      return await this.repository.createDepartment(customerId, input);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "Ehhez a partnerhez már tartozik ilyen kódú alegység.",
        );
      }
      // a szülő nem ennek a vevőnek a helyszíne: a hívó hibája, nem a szerveré (eddig 500 lett belőle; a
      // `suppliers.service.ts` ugyanezt a hibát ugyanígy fordítja; mérve 2026-11-15, acrobot 53389)
      if (
        error instanceof Error &&
        error.message === "WORKSHEET_DEPARTMENT_PARENT_NOT_FOUND"
      )
        throw new BadRequestException(
          "A megadott szülő helyszín nem ehhez a partnerhez tartozik. Frissítsd az oldalt, és válaszd ki újra.",
        );
      throw error;
    }
  }

  async setPartnerCode(
    actor: AuthenticatedUser,
    customerId: string,
    input: SetWorksheetPartnerCodeDto,
  ) {
    /*
      A JOG HELYES, A HATOKOR HIANYZOTT -- es ezt acrobot merese dontotte el
      (2026-09-21), nem jogkor-valtas.

      A 866fd6cd kartya ugy allt, mintha a kerdes az lenne, hogy
      `SERVICE_MANAGE` vagy `PARTNERS_MANAGE`. A ket kor nem esik egybe: a
      `SERVICE` szerep SZANDEKOSAN nem kap `PARTNERS_MANAGE` jogot ("a
      szervizesek csak lassak egyelore", 2026-08-21). Ha atallnank ra, a SAJAT
      szerelo kollegainktol vennenk el -- es a mezo nelkul a munkalap LEZARASA
      sem megy.

      A mezo a munkalap miatt letezik, nem partner-torzsadat. Tehat ugyanaz az
      eset, mint a masik negy: `customerId` az utvonalbol, kero SEHOL.
    */
    requireInternalWriter(actor, "A partnerkód beállítása");
    await this.requireCustomer(customerId);
    const partnerCode = input.partnerCode.trim().toUpperCase();
    try {
      return await this.repository.setPartnerCode(customerId, partnerCode);
    } catch (error) {
      // Ugyanaz a két szabály, mint a partner képernyőn, ugyanazokkal a
      // mondatokkal: ez a végpont ugyanazt az oszlopot írja.
      if (
        error instanceof Error &&
        error.message === "PARTNER_CODE_USED_IN_NUMBERS"
      )
        throw new ConflictException(
          "Ezt a partnerkódot korábban már munkalapszám viselte, ezért nem adható ki újra. Válassz másikat.",
        );
      if (error instanceof Error && error.message === "PARTNER_CODE_LOCKED")
        throw new ConflictException(
          "Ehhez a partnerkódhoz már készült munkalapszám, ezért a kód nem módosítható és nem törölhető.",
        );
      // A név ÉS AZ OLDAL is utazik az üzenetben. "Ez a kód foglalt"
      // végigkerestetné a listát azzal, aki épp beírta; a puszta név pedig a
      // rossz képernyőre küldené, mert a partnerek és a vevők külön listák.
      const named = (prefix: string) =>
        error instanceof Error && error.message.startsWith(prefix)
          ? error.message.slice(prefix.length)
          : null;

      const takenByCustomer = named("PARTNER_CODE_TAKEN_BY_CUSTOMER:");
      if (takenByCustomer)
        throw new ConflictException(
          `Ezt a partnerkódot már viseli egy vevő: ${takenByCustomer}. Válassz másikat.`,
        );

      const takenBySupplier = named("PARTNER_CODE_TAKEN_BY_SUPPLIER:");
      if (takenBySupplier)
        throw new ConflictException(
          `Ezt a partnerkódot már viseli egy szállító partner: ${takenBySupplier}. Válassz másikat.`,
        );

      const mirrorOf = named("PARTNER_CODE_MIRROR_ROW:");
      if (mirrorOf)
        throw new ConflictException(
          `Ez a sor egy szerviz partner munkalapjait hordozza (${mirrorOf}), a kódja onnan származik. Állítsd be a partner adatlapján, a Partnerek menüben.`,
        );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        // AZ ADATBÁZIS EGYEDI INDEXE AZ UTOLSÓ FÉK, és a fentiek után ritkán
        // fut: a kód-ellenőrzések előbb kapják el az ütközést. Nem SOHA
        // viszont, mert két párhuzamos írás között ez marad az egyetlen.
        //
        // A mondat második fele korábban azt indokolta, hogy a szám
        // egyértelműen azonosítsa a partnert. Az indoklás a #182 óta NEM
        // ÁLL: a szám nem hordozza a rövidítést. A tiltás viszont áll, ezért
        // az indoklás ment ki, nem az ág. Egy ritkán futó ág hibás üzenete a
        // legrosszabb fajta: épp akkor vezet félre, amikor valaki először
        // találkozik vele.
        throw new ConflictException(
          "Ez a rövidítés már egy másik partnerhez tartozik. Válassz másikat.",
        );
      }
      throw error;
    }
  }

  assignableUsers(scope: PartnerScope) {
    return this.repository.assignableUsers(scope);
  }

  selectablePartners(scope: PartnerScope) {
    return this.repository.selectablePartners(scope);
  }

  async continueFrom(id: string, actor: AuthenticatedUser) {
    const actorUserId = actor.id;
    /*
      A KAPU A SZOLGALTATASBAN ALL, ES EZ MERESEN NYUGSZIK: a
      `repository.continueFrom` EGYETLEN hivoja ez a metodus (merve 2026-09-21).
      Egy tarolo-szintu szuro itt nem adna tobbet, csak egy masodik helyet, ahol
      ugyanaz a szabaly allhat -- es ket helyen allo szabaly elcsuszik.

      HA VALAHA MASIK HIVO IS LESZ, a kapu helye ujra kerdes: akkor a tarolo az
      egyetlen pont, amit mindenki erint.
    */
    requireInternalWriter(actor, "A munkalap folytatása");
    const result = await this.repository.continueFrom({
      worksheetId: id,
      actorUserId,
    });
    if (!result.ok) {
      if (result.reason === "NOT_FOUND")
        throw new NotFoundException("A munkalap nem található.");
      // Only a signed sheet is final, so only a signed sheet needs a
      // continuation; on anything else the existing draft or a new version is
      // the right move, and the message says which.
      throw new ConflictException(
        "Csak aláírt munkalapot lehet új lapon folytatni. Ez a lap még nincs aláírva: szerkeszd a piszkozatot, vagy adj ki új verziót.",
      );
    }
    return this.detailAfterWrite(result.id);
  }

  /**
   * A lap felelőseinek beállítása.
   *
   * Lezárt lapon is megengedett, és ez szándékos: a kiosztás nem a
   * dokumentum tartalma, hanem munkaszervezés. Egy tévesen kiosztott lapot a
   * lezárás pillanatában sem szabad javíthatatlanul otthagyni, és a lezárt
   * verzió szövegéhez ez akkor sem nyúl hozzá.
   */
  /**
   * A hibajegy alá csatolható lapok.
   *
   * A HIBAJEGY OLDALÁRÓL CSATOLUNK, ÉS EZ TUDATOS VÁLASZTÁS. A másik alak (a
   * lap oldaláról választani hibajegyet) SZÁNDÉKOSAN nincs megépítve: Balázs
   * leírása szerint még a "lap előbb, hibajegy utána" úton is a FELELŐS az,
   * aki a hibajegyet létrehozza, és ő ott áll, amikor a már meglévő lapot alá
   * húzza. Egy felület, két eset.
   *
   * Ha egyszer mégis kell a lap felőli út, ez a lista változatlanul jó hozzá -
   * csak a hívó lesz más. Ezért nem "hiányzó darab", hanem meg nem épített út.
   */
  // A VISSZATERESI TIPUS KI VAN IRVA: a felulet ugyanezt importalja a kozos
  // csomagbol, es kiiras nelkul a ket oldal csak VELETLENUL egyezne - egy
  // atnevezett mezo mindkettoben lefordulna, es a kepernyon `undefined`
  // jelenne meg, hibauzenet nelkul.
  async attachableWorksheets(
    customerId: string,
    scope: PartnerScope,
  ): Promise<WorksheetAttachableListResponse> {
    return this.repository.attachableWorksheets(customerId, scope);
  }

  async setAssignees(
    id: string,
    input: SetWorksheetAssigneesDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const actorUserId = actor.id;
    /*
      A HATOKOR A KEROBOL JON. A korabbi komment a `SERVICE_MANAGE` jogra
      hivatkozott ugy, mintha az kizarna a partnert -- nem zarja ki.
    */
    const scope = requireInternalWriter(
      actor,
      "A munkalap felelőseinek beállítása",
    );
    const worksheet = await this.requireWorksheet(id, scope);
    const userIds = normalizeAssigneeIds(input.userIds);
    // egy lezárt (aláírt) lap felelősei nem módosíthatók; a VÁLTOZATLAN lista maradhat 200, írás nélkül (acrobot, 2026-11-25)
    if (this.isClosed(worksheet)) {
      if (
        sameIds(
          worksheet.assignees.map((row) => row.userId),
          userIds,
        )
      )
        return this.detailAfterWrite(id);
      throw new ConflictException(CLOSED_ASSIGNMENT_MESSAGE("felelősei"));
    }
    // a már rajta lévők maradhatnak (egy rájuk kiosztott gépi fiók sem akadályoz), csak az ÚJAK mennek át a szűrőn
    await this.requireAssignableUsers(
      userIds,
      await this.repository.currentAssigneeIds(id),
    );

    const updated = await this.repository.setAssignees({
      worksheetId: id,
      userIds,
      actorUserId,
    });
    if (!updated.ok) throw new NotFoundException("A munkalap nem található.");

    const detail = await this.detailAfterWrite(id);

    // Only the colleagues who were not already on the sheet, and only after it
    // is stored. Sending to everyone on every save would buzz a technician
    // each time the office corrects a line; sending before the write would
    // announce an assignment that might not survive it.
    if (updated.added.length > 0)
      this.notifications?.notifyWorksheetAssignment({
        worksheetId: id,
        subject: detail.currentVersion.subject,
        userIds: updated.added,
      });

    return detail;
  }

  /**
   * A FELELŐSÖK MÁR ITT KIOSZTHATÓK, és ez nem kényelmi rövidítés.
   *
   * Az iroda nyit lapot a szerelőnek: a kiosztás abban a pillanatban ismert,
   * amikor a lap megszületik. Külön lépésre bízva a felvivő azt hiszi, kiadta a
   * munkát, közben a lap senki listáján nem jelenik meg -- és erről semmi nem
   * szól, mert a kiosztatlan lap nem hibás állapot.
   *
   * EGY TRANZAKCIÓBAN ÍRÓDIK a lappal. Külön hívásként a második fele
   * elbukhatna (hálózat, jogosultság, elgépelt azonosító), és pont az a
   * kiosztatlan lap keletkezne, amit el akarunk kerülni. A kollégák
   * ellenőrzése ezért a létrehozás ELŐTT fut: egy ismeretlen azonosító így nem
   * hoz létre semmit, ahelyett hogy egy már meglévő lapot hagyna félkészen.
   */
  /**
   * A MEGNEVEZETT ESZKOZOK A LAP HELYSZINE ALATT ALLNAK-E.
   *
   * UGYANAZ A SZABALY, AMIT A JEGY FELVITELE HASZNAL, es 2026-09-15 ota
   * UGYANAZ A FUGGVENY (`common/assets-in-department.ts`) -- nem masolat. Enelkul
   * egy IDEGEN partner eszkoze kerulhetne a lapra: a felulet a helyszin
   * reszfajara szur, de a vegpontot barmi hivhatja.
   *
   * A HIBAUZENET MEGNEVEZI A DARABSZAMOT, nem csak elutasit. Egy puszta "nem
   * lehet" arra kenyszeritene a felhasznalot, hogy egyesevel probalgassa.
   *
   * AZ ISMETLODES ITT ESIK KI, nem az adatbazisban: a `@@unique` megfogna, de
   * hibaval -- a felulet tobbszoros valasztast enged, es egy ketszer bekuldott
   * azonosito nem a felhasznalo hibaja.
   */
  private async requireAssetsInDepartment(
    requested: readonly string[] | undefined,
    departmentId: string,
  ): Promise<string[]> {
    const assetIds = [...new Set(requested ?? [])]
      .map((id) => id.trim())
      .filter(Boolean);
    if (assetIds.length === 0) return [];

    const missing = await this.repository.assetsOutsideDepartment(
      assetIds,
      departmentId,
    );
    if (missing.length > 0)
      throw new BadRequestException(
        missing.length === 1
          ? "A megadott eszköz nem ezen a helyszínen áll."
          : `${missing.length} megadott eszköz nem ezen a helyszínen áll.`,
      );
    return assetIds;
  }

  /**
   * A KIJELÖLT MUNKALAPOK MÁSOLÁSA (kártya a785e580, 2. szelet): laponként egy új piszkozat a kézi nyitás útján
   * (`create`), a forrás adataival (`worksheetCopyInput`: mi jön át, mi nem). Laponként sorban (a sorszám sorban adódik),
   * és laponként eredménnyel: egy lap, amit a szülője már nem fogad (lezárt hibajegy), nem állítja meg a többit, hanem a
   * saját sorában mondja meg, miért nem lett belőle másolat. A forrás a hívó hatókörében olvasódik, mint a megnyitásnál.
   */
  async copyWorksheets(
    ids: readonly string[],
    actor: AuthenticatedUser,
    requestId?: string,
  ): Promise<WorksheetCopyResult> {
    requireInternalWriter(actor, "Munkalap másolása");
    const unique = [...new Set(ids)];
    if (unique.length === 0 || unique.length > WORKSHEET_COPY_MAX)
      throw new BadRequestException(
        `Egyszerre 1 és ${WORKSHEET_COPY_MAX} közötti munkalap másolható.`,
      );
    const scope = partnerScopeOf(actor);
    const results: WorksheetCopyResult["results"] = [];
    for (const sourceId of unique) {
      try {
        const source = await this.detail(sourceId, scope);
        const copy = await this.create(
          worksheetCopyInput(source, copyOperationId(requestId, sourceId)),
          actor,
        );
        results.push({ sourceId, ok: true, id: copy.id, number: copy.number });
      } catch (error) {
        results.push({
          sourceId,
          ok: false,
          message:
            error instanceof HttpException
              ? error.message
              : "A munkalap másolása nem sikerült.",
        });
        if (!(error instanceof HttpException))
          this.logger.error(
            `Munkalap másolása (${sourceId}) váratlan hibával: ${error instanceof Error ? error.message : String(error)}`,
          );
      }
    }
    return { results };
  }

  async create(
    input: CreateWorksheetDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const actorUserId = actor.id;
    /*
      A `requireCustomer` LETEZEST ellenoriz, nem hatokort -- es a kettot konnyu
      osszekeverni, mert az elso is "ellenorzesnek" nez ki. Enelkul egy
      partner-fiok BARMELYIK vevore nyithatott lapot: a `customerId` a TORZSBOL
      jott, es a kero sehonnan.
    */
    requireInternalWriter(actor, "Munkalap létrehozása");
    await this.requireCustomer(input.customerId);
    await this.requireDepartment(input.departmentId, input.customerId);
    const serviceJobId = input.serviceJobId?.trim() || null;
    // MINDEN ELLENORZES A LETREHOZAS ELOTT FUT, ahogy a felelosoknel is: egy
    // ismeretlen jegyazonosito igy nem hoz letre semmit, ahelyett hogy egy mar
    // megirt lapot hagyna felkeszen.
    if (serviceJobId !== null)
      await this.requireTicketFor(serviceJobId, input.customerId);
    const content = this.normalize(input);
    await this.requireAssets(content);
    const assigneeIds = normalizeAssigneeIds(input.assigneeIds ?? []);
    await this.requireAssignableUsers(assigneeIds);
    const assetIds = await this.requireAssetsInDepartment(
      input.assetIds,
      input.departmentId,
    );

    // A munkalap a karbantartási lap felelőseit követi, ha a nyitáskor pontosan azok a felelősei (kártya d91005e9):
    // az előtöltött és érintetlenül hagyott lista, és a rendszer által a lap alá nyitott (még kiosztatlan) munkalap is
    // ilyen. Egy másképp kiosztott lap önálló.
    const followsJobAssignees =
      serviceJobId !== null &&
      (await this.followsJobAssignees(serviceJobId, assigneeIds));
    const id = await this.repository.createDraft({
      customerId: input.customerId,
      departmentId: input.departmentId,
      content,
      actorUserId,
      assigneeIds,
      assetIds,
      serviceJobId,
      followsJobAssignees,
      clientOperationId: input.clientOperationId,
    });
    const detail = await this.detailAfterWrite(id);

    // Ugyanaz a sorrend, mint a `setAssignees` esetén: értesítés csak azután,
    // hogy a lap tárolva van. Felvitelkor minden felelős új, tehát a lista
    // maga a különbség.
    if (assigneeIds.length > 0)
      this.notifications?.notifyWorksheetAssignment({
        worksheetId: id,
        subject: detail.currentVersion.subject,
        userIds: assigneeIds,
      });

    return detail;
  }

  /**
   * A LAP ESZKOZEI, A FELVITEL UTAN.
   *
   * Balazs kerese, 2026-09-16: "munkalapnal is jo lenne ha lehetne a
   * helyszinhez rogzitett eszkozoket csatolni".
   *
   * === MIERT NEM SZAMIT A LAP ALLAPOTA ===
   *
   * Mert a `WorksheetAsset` a MUNKALAPHOZ kotodik, nem a VERZIOHOZ (a
   * kapcsolotabla a lapra mutat). Ugyanaz a fajta adat, mint a felelosok: a lap
   * AZONOSSAGAHOZ tartozik, lezart lapon is javithato, es a verzio-eltéresben
   * nem jelenik meg. A `setAssignees` ma is enged barmilyen allapotu lapon, es
   * ez a kettonek KOZOS szabalya, nem ketto.
   *
   * === ES A DONTES LEJARATA, KIMONDVA (acrobot merese, 2026-09-16) ===
   *
   * A mai allapot HAROM mert tenyen all:
   *   - az alairas a VERZION ul (`WorksheetVersionSignature`), es a verzio
   *     tartalma a targy, a leiras, a datumok, a sorok es az osszegek;
   *   - a `WorksheetAsset` NEM ott ul, hanem a `Worksheet`-hez kotodik, mint a
   *     `WorksheetAssignee` es a `WorksheetEntry`;
   *   - nyomtathato munkalap NINCS: a repoban nulla lap-generalo ut all (a
   *     "worksheet-document" a FELTOLTOTT allomany, nem general lapot).
   *
   * Vagyis amit a partner alair, szerkezetileg nem tartalmazza az
   * eszkoz-listat, es nincs olyan papir sem, amire raszaladna.
   *
   * EZ A DONTES UJRA KELL, HA valaha generalunk nyomtathato vagy a partnernek
   * atadott munkalapot, ES azon az eszkoz-lista is rajta van. Nem azert, mert a
   * modell megvaltozik, hanem mert onnantol egy LAP-SZINTU adat egy ALAIRT
   * dokumentumban jelenik meg -- es az alairas utani valtozas ott CSENDES.
   * Egy megjegyzes, ami csak a mai allapotot indokolja, a kovetkezo olvasonak
   * mar hamis biztonsag.
   *
   * === A HELYSZIN A LAPE, NEM A KERESE ===
   *
   * A bekuldott eszkozoknek a LAP SAJAT helyszinenek reszfajan kell allniuk. A
   * hivo nem adhat meg masik helyszint: a lape a felvitelkor eldolt, es nincs
   * ra ut, hogy megvaltozzon. Ez elter a hibajegytol, ahol a helyszin es az
   * eszkozok EGY muveletben mozognak, epp azert, mert ott a helyszin valtozhat.
   */
  async setAssets(
    id: string,
    input: SetWorksheetAssetsDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    /*
      A HATOKOR A KEROBOL JON. Ez a vegpont 2026-09-21-ig egyaltalan NEM kapta
      meg a kerot -- tehat szerkezetileg nem is tudott hatokort szukiteni.
    */
    const scope = requireInternalWriter(
      actor,
      "A munkalap eszközeinek beállítása",
    );
    const worksheet = await this.requireWorksheet(id, scope);
    // egy lezárt (aláírt) lap eszközei sem módosíthatók; a VÁLTOZATLAN lista maradhat 200, írás nélkül (acrobot, 2026-11-25)
    if (this.isClosed(worksheet)) {
      if (
        sameIds(
          worksheet.assets.map((row) => row.assetId),
          input.assetIds,
        )
      )
        return this.detailAfterWrite(id);
      throw new ConflictException(CLOSED_ASSIGNMENT_MESSAGE("eszközei"));
    }
    const assetIds = await this.requireAssetsInDepartment(
      input.assetIds,
      worksheet.departmentId,
    );

    const ok = await this.repository.setAssets({
      worksheetId: id,
      assetIds,
    });
    if (!ok) throw new NotFoundException("A munkalap nem található.");

    return this.detailAfterWrite(id);
  }

  async updateDraft(
    id: string,
    input: UpdateWorksheetDraftDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    /*
      A HATOKOR A KEROBOL JON, ES NEM BEEGETVE.

      Itt allt 2026-09-21-ig, hogy "a vegpont SERVICE_MANAGE jog alatt all, amit
      partner-oldali felhasznalo nem kap meg". A masodik fele HAMIS: a
      `PARTNER_SERVICE` szerep VISELI a `SERVICE_MANAGE` jogot. A beegetett
      internal hatokor pedig nem szukit semmit -- `rowBelongsToScope` internal
      eseten feltetel nelkul igazat ad.
    */
    const scope = requireInternalWriter(actor, "A munkalap szerkesztése");
    const worksheet = await this.requireWorksheet(id, scope);
    const current = worksheet.versions[0];
    if (!current) throw new NotFoundException("A munkalap nem található.");
    if (current.status !== "DRAFT") {
      throw new ConflictException(
        "A lezárt munkalap nem szerkeszthető. Módosításhoz új verziót kell készíteni, indoklással.",
      );
    }

    const content = this.normalize(input);
    await this.requireAssets(content);

    const updated = await this.repository.replaceDraftContent({
      versionId: current.id,
      content,
      actorUserId: actor.id,
    });
    if (!updated) {
      throw new ConflictException(
        "A munkalapot időközben lezárták, ezért a piszkozat nem menthető.",
      );
    }
    return this.detailAfterWrite(id);
  }

  /**
   * A LAP ELREJTESE VAGY VISSZAALLITASA.
   *
   * EGY METODUS KET IRANYRA, torzsben kapott jeloloval -- nem ket ut. A ket
   * muvelet ugyanazt a ket mezot irja es ugyanaz a joga; ket kulon uton a
   * visszaallitas konnyen kapna eltero ellenorzest, es az elteres NEMA lenne.
   *
   * A HATOKOR-ELLENORZES ITT ALL, nem a kontrolleren: a `SERVICE_MANAGE` jog
   * arra valaszol, hogy szabad-e szerkeszteni, a hatokor arra, hogy melyik
   * oldalrol jott a keres. A ketto nem helyettesiti egymast.
   */
  async setHidden(
    id: string,
    hidden: boolean,
    user: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const scope = partnerScopeOf(user);
    /**
     * A KONTROLLEREN IS ALL `SERVICE_HIDE` KAPU, ES EZ MEGIS KELL.
     *
     * A dekorator a HTTP utat vedi; ez a sort magat. Ha valaha egy masodik hivo
     * keletkezik (utemezett feladat, import, egy masik vegpont), az a
     * dekoratort megkeruli, ezt nem. Es a ketto egyutt mondja ki a teljes
     * szabalyt: a hatokor a partnert zarja ki, a jog a sajat szereloinket.
     */
    if (!mayHideRows(scope, hasPermission(user, PERMISSIONS.SERVICE_HIDE)))
      throw new ForbiddenException(
        "A munkalap elrejtése admin jogkör: ehhez a művelethez nincs jogosultságod.",
      );
    /**
     * A LETEZES ELLENORZESE A SAJAT HATOKORBEN. Enelkul egy ismeretlen
     * azonositora a Prisma `update` dobna, es a hivo egy nyers
     * adatbazis-hibat kapna a "nem talalhato" helyett.
     */
    await this.requireWorksheet(id, scope);
    await this.repository.setHidden(id, hidden ? new Date() : null, user.id);
    return this.detailAfterWrite(id);
  }

  /**
   * AZ ATADAS JELOLESE: VISSZAKERULT-E AZ UGYFEL ESZKOZE.
   *
   * === MIERT KULON MEZO, ES MIERT NEM A LEZARAS MELLEKE ===
   *
   * Balazs dontese, 2026-09-21 11:10 UTC. A helyszini munkanal a ketto
   * egybeesik (a gep nem is mozdult), a MUHELYBEN javitott gepnel viszont nem:
   * ott az alairas megtortenhet hetekkel a visszaszallitas elott. Egy
   * osszekotott mezo tehat a lapok egyik feleen igazat mondana, a masikon
   * hazudna -- es epp a hazug felen szamit, mert ott van meg nalunk az eszkoz.
   *
   * === A HATOKOR-KAPU, ES MIERT NEM A JOG VEDI ===
   *
   * A kontrolleren `SERVICE_MANAGE` all, es azt a `PARTNER_SERVICE` szerep
   * MEGKAPJA (merve 2026-09-21: `ROLE_PERMISSIONS.PARTNER_SERVICE` a
   * `SERVICE_VIEW` mellett a `SERVICE_MANAGE` jogot is tartalmazza). A jog
   * tehat NEM zarja ki a partnert; a hatokor igen.
   *
   * AZ ATADAS BELSOS ALLITAS: mi mondjuk ki, hogy visszaadtuk az eszkozt. Ha a
   * partner allithatna, a sajat jegyet tehetne lezarhatova -- es epp az a kapu
   * szunne meg, amiert ez a mezo egyaltalan iródik.
   *
   * A VALASZ 404, NEM 403, ugyanugy, mint a hibajegy irasi kapujanal: egy
   * idegen hatokorbol nezve az a lap nem letezik. A 403 elarulna, hogy letezik.
   *
   * === A LETEZES ELLENORZESE KULON LEPES ===
   *
   * Enelkul egy ismeretlen azonositora a Prisma `update` dobna, es a hivo egy
   * nyers adatbazis-hibat kapna a "nem talalhato" helyett.
   */
  async setHandedOver(
    id: string,
    handedOver: boolean,
    user: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    if (partnerScopeOf(user).kind !== "internal")
      throw new NotFoundException("A munkalap nem található.");
    await this.requireWorksheet(id, { kind: "internal" });
    await this.repository.setHandedOver(
      id,
      handedOver
        ? { handedOver: true, at: new Date(), byUserId: user.id }
        : { handedOver: false },
    );
    return this.detailAfterWrite(id);
  }

  async close(
    id: string,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<WorksheetDetail> {
    const actorUserId = actor.id;
    /*
      Ugyanaz, mint a `continueFrom`-nal: a `repository.close` EGYETLEN hivoja
      ez a metodus (merve 2026-09-21), tehat a szolgaltatas-szintu kapu teljes.
    */
    requireInternalWriter(actor, "A munkalap lezárása");
    const result = await this.repository.close(id, actorUserId, now);
    if (!result.ok) throw closeFailure(result.reason);
    return this.detailAfterWrite(id);
  }

  /**
   * KIKULDES ALAIRASRA. BELSOS LEPES, es ezt a hatokor mondja ki, nem a szerep.
   *
   * A partner nem kuldhet ki: neki a lap MEGERKEZIK. Ha egy partner-hatokoru
   * kero mégis ide jutna, az nem "kevesebb jog" kerdese, hanem ertelmetlen
   * muvelet -- sajat maganak kuldene ki.
   */
  /**
   * A LEZÁRT LAP KIADOTT PDF-JE ÚJRA, A MOSTANI ELRENDEZÉSSEL (Balázs 2026-11-18 19:17 UTC, kártya 47e07a53; acrobot 56321). BELSŐS LÉPÉS: a partner a saját lapját nem generálja újra
   * (a `PARTNER_SERVICE` viseli a `SERVICE_MANAGE` jogot, ezért a jog nem elég: a hatókör dönt). A régi bájtok a lap csatolmányai közé kerülnek, lásd `worksheet-sheet-regeneration.ts`.
   */
  async regenerateIssuedSheet(
    id: string,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<{ changed: boolean }> {
    requireInternalWriter(actor, "A kiadott PDF újragenerálása");
    await this.requireWorksheet(id, { kind: "internal" });
    const result = await this.repository.regenerateIssuedSheet(id, {
      actorName: actor.displayName,
      at: now
        .toLocaleString("sv-SE", { timeZone: "Europe/Budapest" })
        .slice(0, 16),
    });
    if (!result.ok) throw regenerationFailure(result.reason);
    return { changed: result.changed };
  }

  async sendForSignature(
    id: string,
    signerUserId: string,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<WorksheetDetail> {
    const scope = partnerScopeOf(actor);
    if (scope.kind !== "internal")
      throw new ForbiddenException(
        "A munkalap kiküldése aláírásra belsős lépés: partnerként nem küldhető ki.",
      );
    /*
      A `worksheet`-et MEGTARTJUK: a lenti ertesites a partner nevehez, a
      kapcsolt hibajegy szamahoz es a lap sajat szamahoz ebbol az EGY,
      valasz elotti lekerdezesbol jut hozza. Egy MASODIK, a `sendForSignature`
      UTAN futo lekerdezes ugyanezt a sort olvasna ujra, es a ketto kozott a
      lap allapota elmozdulhatna.
    */
    const worksheet = await this.requireWorksheet(id, scope);

    const result = await this.repository.sendForSignature({
      worksheetId: id,
      signerUserId,
      actorUserId: actor.id,
      // belsős lépés (a hatókört fent már megnéztük): a hiányzó jegyet a rendszer nyitja meg (Luca és Balázs, 2026-11-20)
      openTicketIfMissing: true,
      now,
    });
    if (!result.ok) {
      if (result.reason === "NOT_FOUND")
        throw new NotFoundException("A munkalap nem található.");
      if (result.reason === "SIGNER_NOT_IN_PARTNER")
        throw new BadRequestException(
          "A választott aláíró nem a munkalap partnerének munkatársa, ezért nem küldhető ki neki.",
        );
      throw new ConflictException(
        "Csak kiállított munkalap küldhető ki aláírásra: ez még piszkozat, vagy már megszületett róla a döntés.",
      );
    }

    /*
      FIRE AND FORGET, a haz mintaja szerint: a kikuldes valasza NEM fugghet
      attol, hogy a levelezo eppen elerheto-e.
    */
    this.ticketMail?.notifyWorksheetSendForSignature({
      worksheetId: id,
      // a most nyitott jegy is jegy: a levél a számát viszi, nem a kérés előtti `null`-t
      serviceJobId: result.autoTicket?.id ?? worksheet.serviceJob?.id ?? null,
      worksheetNumber: worksheet.number,
      jobNumber:
        result.autoTicket?.jobNumber ?? worksheet.serviceJob?.jobNumber ?? null,
      partnerName: worksheet.customer.displayName,
      signerName: result.signerName,
      signerEmail: result.signerEmail,
      senderName: actor.displayName,
      actorUserId: actor.id,
    });

    return this.detailAfterWrite(id);
  }

  async amend(
    id: string,
    input: AmendWorksheetDto,
    actorUserId: string,
  ): Promise<WorksheetDetail> {
    const changeReason = input.changeReason.trim();
    if (!changeReason) {
      throw new BadRequestException(
        "A módosítás indoklása kötelező: enélkül nem derül ki, miért változott egy már kiadott munkalap.",
      );
    }

    const content = this.normalize(input);
    await this.requireAssets(content);

    const result = await this.repository.amend({
      worksheetId: id,
      content,
      changeReason,
      actorUserId,
    });
    if (!result.ok) {
      if (result.reason === "NOT_FOUND")
        throw new NotFoundException("A munkalap nem található.");
      // The message has to say what to do instead. "Nem módosítható" leaves
      // somebody holding a finished job and no way to record it.
      if (result.reason === "SIGNED")
        throw new ConflictException(
          "Az aláírt munkalap végleges, nem módosítható. A munka folytatása új munkalap, ami erre hivatkozik: nyisd meg a lapot, és válaszd a folytatást.",
        );
      if (result.reason === "NOT_CLOSED")
        throw new ConflictException(
          "A munkalap még piszkozat: szerkeszd a meglévő verziót, új verzió csak lezárt lapból készül.",
        );
      throw new ConflictException(
        "Időközben új verzió készült a munkalapról. Nyisd meg újra, és arra add ki a módosítást.",
      );
    }
    return this.detailAfterWrite(id);
  }

  async sign(
    id: string,
    input: SignWorksheetVersionDto,
    actor: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<WorksheetDetail> {
    const actorUserId = actor.id;
    const scope = partnerScopeOf(actor);
    const worksheet = await this.requireWorksheet(id, scope);

    /**
     * HIBAJEGY NÉLKÜL A LAP NEM ÍRHATÓ ALÁ.
     *
     * NEM ÚJ DÖNTÉS: Balázs 2026-09-02 08:08-kor már kimondta („ha egy
     * Munkalapnak nincs hibajegye, akkor nem lehet alairni, lezarni es nem
     * keszulhet rola TIG, Szamla"), és 2026-09-18 18:06-kor újra, ugyanabban a
     * szerkezetben. Három hét, két megfogalmazás, egy szabály.
     *
     * A HIVÁS INGYEN VAN: a részletlap már hordozza a hibajegyet
     * (`worksheetDetailInclude`), tehát ez nem új lekérdezés.
     *
     * A BELSŐ KOLLÉGA ÚTJÁN A JEGYET A RENDSZER NYITJA MEG (Luca és Balázs, 2026-11-20; `worksheet-auto-ticket.ts`):
     * a gépelt névvel rögzített, a saját és a mobilról jövő aláírás is ide fut. A kapu ott a tranzakcióban áll, és
     * csak a partner útján állít meg (`NO_TICKET`, lent); a karbantartási laphoz kötött lap jegy nélkül is aláírható
     * (Balázs, 2026-11-24: Luca KAR-2026-021 lapja). A PARTNER útja változatlan: neki egy
     * „nyiss hibajegyet" mondat olyan teendőt adna, amihez nincs jogosultsága, és jegyet sem nyit.
     */
    const gate = mayWorksheetBeSigned({
      serviceJobId: worksheet.serviceJob?.id ?? null,
    });
    if (!gate.ok && scope.kind !== "internal")
      throw new BadRequestException(PARTNER_NO_TICKET_MESSAGE);

    /**
     * AZ ELUTASÍTÁS OKA KÖTELEZŐ (Balázs döntése, 2026-08-26).
     *
     * Indok nélkül a visszautasítás annyit mond, hogy „nem", és sem a lapon
     * dolgozó szerelő, sem a hibajegy kezelője nem tudja, mit kell javítani.
     *
     * A szabály ITT áll, és nem a DTO dekorátorain, mert KÉT mezőt köt össze: a
     * döntést és az indokot. A dekorátoros alak megtévesztő lett volna -- két
     * `ValidateIf` ugyanazon a mezőn nem összeadódik, hanem felülírja egymást,
     * és az indok nélküli elutasítás csendben átment volna.
     *
     * A levágott hosszt nézzük, mert a csupa szóközből álló indok pontosan
     * annyit mond, mint a hiányzó.
     */
    if (input.decision === "REJECTED" && (input.note?.trim().length ?? 0) < 3)
      throw new BadRequestException(
        "Az elutasítás okát meg kell adni, legalább három karakterrel: enélkül nem derül ki, mit kell javítani.",
      );

    const signer = await this.resolveSigner(id, input, actorUserId, scope);
    const result = await this.repository.sign({
      worksheetId: id,
      decision: input.decision,
      signerName: signer.signerName,
      signerUserId: signer.signerUserId,
      signerSource: signer.signerSource,
      note: input.note?.trim() || null,
      actorUserId,
      /*
        A KIKULDES CSAK A KULSOS KERONEK FELTETEL.

        Balazs bejelentese a PORTALROL szolt ("van egy nyitott munkalap, amit
        ala tudna irni ha akarna"), es a kapu is oda valo. A belso kollega
        SZEMELYESEN vetet ala lapot a helyszinen, gepelt nevvel -- ahhoz nincs
        kikuldes, es nem is lehet: a cimzett kotelezoen a vevo aktiv
        munkatarsa, portal-felhasznalo nelkuli vevonel pedig ilyen nincs.
      */
      requireSent: scope.kind !== "internal",
      openTicketIfMissing: scope.kind === "internal",
      now,
    });
    if (!result.ok) {
      if (result.reason === "NOT_FOUND")
        throw new NotFoundException("A munkalap nem található.");
      // a belső út jegyet nyit, vagy karbantartási lapon jegy nélkül is aláír: ide csak a partner jut el (a kapu lent a kérés elején megállítja)
      if (result.reason === "NO_TICKET")
        throw new BadRequestException(PARTNER_NO_TICKET_MESSAGE);
      /*
        KET OK, KET MONDAT, MERT KET KULONBOZO TEENDOT AD.

        A `NOT_SENT` 2026-09-21-en szuletett: addig a lezaras MAGA tette
        alairhatova a lapot, tehat ez az eset elo sem allhatott. Ha ugyanazt a
        mondatot kapna ("vagy piszkozat, vagy mar dontottek"), az MINDKET
        olvasot rossz helyre kuldene -- a lap se nem piszkozat, se nem doltek
        rola, csak nem kuldtuk ki.

        ES EGY MONDAT VAN, NEM KETTO, mert a `NOT_SENT` CSAK a kulsos kerohoz
        jut el (`requireSent`). Irtam ide eloszor egy belsos agat is ("kuldd ki
        az alaironak"), de az ELERHETETLEN volt: egy ag, ami sosem fut, ugyanaz,
        mint egy allitas, ami nem tud elbukni -- ugy nez ki, mintha kezelne egy
        esetet.
      */
      if (result.reason === "NOT_SENT")
        throw new ConflictException(
          "Ez a munkalap még nem érkezett meg aláírásra. Szólj nekünk, és kiküldjük.",
        );
      throw new ConflictException(
        "Ez a verzió nem írható alá: vagy még piszkozat, vagy már megszületett róla a döntés.",
      );
    }

    /**
     * A JEGY NYITOJA LEVELET KAP -- CSAK ALAIRASNAL, ELUTASITASNAL NEM.
     *
     * Balazs dontese, 2026-09-21 11:25:35 UTC (message_id 1551554987992289302):
     * "igen ertesitsuk, de a ticket@acropora.hu cimet hasznaljuk".
     *
     * AZ ELUTASITAS SZANDEKOSAN NEM KULD: a kartya az ALAIRASROL szol, es egy
     * elutasitas BELSO munkafolyamat -- a lap visszamegy javitasra. Ha errol is
     * ertesitenenk, a nyito egy olyan lepesrol kapna levelet, ami meg nem
     * eredmeny. Ha kell, az KULON dontes es egy sor.
     *
     * A KERES ELOTTI JEGY ERTESIT: a most, automatikusan nyitott jegy nyitoja
     * maga az alairo kollega, neki nincs mirol levelet kapnia.
     *
     * FIRE AND FORGET, a haz mintaja szerint: az alairas valasza NEM fugghet
     * attol, hogy a levelezo eppen elerheto-e.
     */
    /*
      A JEGY NÉLKÜLI, KT-HEZ KÖTÖTT LAP ÉRTESÍTÉSE A KT FELADAT NYITÓJÁHOZ MEGY (Balázs, 2026-11-24: az aláírás, a lap és az
      értesítés ugyanúgy, mint a jegyes lapnál): a levél a feladat fajtájához igazodik (`ticketTemplateForKind`), a címzett
      a feladat nyitója (a döntés az aláíróra nem néz, ahogy a jegyes lapnál sem).
    */
    const jegyId = worksheet.serviceJob?.id ?? result.maintenanceJobId ?? null;
    /*
      AZ ERTEK `ACCEPTED`, NEM `SIGNED` -- es ezt a fordito javitotta ki.
      A VERZIO allapota lesz `SIGNED`, a DONTES bemenete viszont
      `ACCEPTED | REJECTED`. Ket szokincs ugyanarrol a lepesrol, es kivulrol
      egyformanak latszanak.
    */
    if (input.decision === "ACCEPTED" && jegyId)
      this.ticketMail?.notifyWorksheetSigned({
        serviceJobId: jegyId,
        actorUserId,
      });

    // a partner signs too: the answer is what a read of the sheet would give them
    return this.detail(id, scope);
  }

  /**
   * Egy verzió és az előzője közötti mezőnkénti eltérés. Nem tárolt napló,
   * hanem a két megváltoztathatatlan verzióból számolt tény.
   */
  async diff(
    id: string,
    version: number,
    scope: PartnerScope,
  ): Promise<WorksheetVersionDiff> {
    const worksheet = await this.requireWorksheet(id, scope);
    const current = worksheet.versions.find(
      (candidate) => candidate.version === version,
    );
    if (!current)
      throw new NotFoundException("A munkalapnak nincs ilyen verziója.");
    if (version <= 1) {
      throw new BadRequestException(
        "Az első verzióhoz nincs mit hasonlítani: ez a munkalap eredeti tartalma.",
      );
    }
    const previous = worksheet.versions.find(
      (candidate) => candidate.version === version - 1,
    );
    if (!previous)
      throw new NotFoundException("A megelőző verzió nem található.");

    return {
      worksheetId: worksheet.id,
      fromVersion: previous.version,
      toVersion: current.version,
      changeReason: current.changeReason,
      changedByName: current.createdBy?.displayName ?? null,
      changedAt: current.createdAt.toISOString(),
      changes: diffWorksheetVersions(
        toComparableVersion(previous),
        toComparableVersion(current),
      ),
    };
  }

  /**
   * Egy sor hozzáadása a piszkozathoz.
   *
   * A teljes tartalmat cserélő mentés mellé azért kell ez, mert egy lapnak
   * több felelőse lehet: két szerelő közül a második mentése az első összes
   * sorát törölné. Sor-szintű művelettel mindenki a saját sorát írja, és
   * nincs mit felülírni.
   */
  async addLine(
    id: string,
    input: CreateWorksheetLineDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const versionId = await this.requireDraftVersionId(id, actor);
    const line = this.normalizeLine(input);
    await this.requireLineAsset(line);

    const result = await this.repository.addLine({
      versionId,
      lineId: input.id ?? randomUUID(),
      line,
      actorUserId: actor.id,
    });
    this.assertLineWritten(result);
    return this.detailAfterWrite(id);
  }

  async updateLine(
    id: string,
    lineId: string,
    input: UpdateWorksheetLineDto,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const versionId = await this.requireDraftVersionId(id, actor);
    const line = this.normalizeLine(input);
    await this.requireLineAsset(line);

    const result = await this.repository.updateLine({
      versionId,
      lineId,
      line,
    });
    this.assertLineWritten(result);
    return this.detailAfterWrite(id);
  }

  async removeLine(
    id: string,
    lineId: string,
    actor: AuthenticatedUser,
  ): Promise<WorksheetDetail> {
    const versionId = await this.requireDraftVersionId(id, actor);
    const result = await this.repository.removeLine({ versionId, lineId });
    this.assertLineWritten(result);
    return this.detailAfterWrite(id);
  }

  /**
   * A sorszám a tárolórétegtől jön, a tranzakción belül - itt csak
   * helykitöltő. Két egyszerre rögzítő telefon különben ugyanazt a számot
   * kérné, és az egyedi megszorítás egyiküket eldobná.
   */
  private normalizeLine(input: WorksheetLineDto): NormalizedWorksheetLine {
    return { position: 0, ...normalizeWorksheetLine(input) };
  }

  /** Ugyanaz az eszköz-ellenőrzés, mint a teljes tartalomnál, egy sorra. */
  private async requireLineAsset(line: NormalizedWorksheetLine) {
    if (!line.assetId) return;
    const existing = await this.repository.existingAssetIds([line.assetId]);
    if (!existing.has(line.assetId)) {
      throw new BadRequestException(
        "A tételen hivatkozott eszköz nem található.",
      );
    }
  }

  /**
   * AKI ALAIRHATJA A LAPOT: a lap partnerenek nyilvantartott munkatarsai.
   *
   * A HALMAZ A `User.customerId` MEZOBOL JON -- azok a fiokok, amiket a lap
   * vevojehez kotottek. Ugyanaz az azonosito-ter, amit a lap visel: a
   * munkalap partneret a szervizpartner-valaszto adja, es az a partner
   * TUKOR-VEVO soranak azonositojat adja vissza. Vagyis ez EGYENES egyezes,
   * nem join a partneren keresztul.
   *
   * BELSOS UT, mint a tobbi sor-vegpont: a valaszto a szerelo eszkoze.
   */
  async signerCandidates(
    id: string,
    scope: PartnerScope,
    actorUserId?: string,
  ) {
    const worksheet = await this.requireWorksheet(id, scope);
    const mind = await this.repository.customerContacts(worksheet.customerId);
    const partnerSelectable = await this.repository.isSelectablePartner(
      worksheet.customerId,
    );
    /**
     * KULSOS KERONEK CSAK ONMAGA -- ES NEM URES LISTA.
     *
     * acrobot masodik kikotese: ha a partner csak magat irhatja ala, a valaszto
     * NE adja oda a kollegai nevsorat. Az ma egy olyan lista, amit nem
     * hasznalhat, es kozben megmutatja, ki dolgozik a cegnel.
     *
     * URES LISTA VISZONT NEM A HELYES SZUKITES: a portal a listarol valaszt, es
     * a gombja a lista hosszara van kotve (merve: `worksheet-detail.tsx`).
     * Ures halmaz mellett a partner EGYALTALAN nem tudna alairni -- egy tul
     * szigoru javitas pontosan azt a munkat allitana le, amit vedeni akarunk.
     *
     * A SZURES UGYANAZT A FELTETELT HASZNALJA, mint az alairas kapuja: a kero
     * SAJAT azonositoja. Igy a valaszto es az alairas nem tud elcsuszni --
     * amit a lista felkinal, azt a `sign` elfogadja, es forditva.
     */
    const kulsos = scope.kind !== "internal";
    const szurt =
      kulsos && actorUserId
        ? mind.filter((contact) => contact.id === actorUserId)
        : mind;
    /*
      LÁTJA-E A JELÖLT A LAP HELYSZÍNÉT (kártya 6e2d07b0; Balázs 2026-11-30 19:35 UTC: a KOM-2026-020-at kiküldte, a partner nem
      látta a portálon, mert a helyszín nem volt a hozzá rendelt egységek között). A portál csak a hozzárendelt egységek lapjait adja
      (`worksheetUnitAllowed`, ugyanaz a szabály, amit a lap részletes nézete használ), ezért a belsős választó EBBŐL számolja a jelzést,
      jelöltenként a jelölt SAJÁT hozzárendeléséből. A külsős kérő saját, egy elemű listáján nincs jelzés: ott a kérdés nem merül fel
      (a lapot ő már látja, különben nem is kérdezné). NEM TILT: a kiküldés rákérdez, a döntés a belsősé.
    */
    const items: WorksheetSignerCandidate[] = kulsos
      ? szurt
      : await Promise.all(
          szurt.map(async (contact) => ({
            ...contact,
            seesLocation: worksheetUnitAllowed(
              worksheet.department.id,
              {
                kind: "customer",
                customerId: worksheet.customerId,
                userId: contact.id,
              },
              await this.repository.assignedUnitIds(contact.id),
            ),
          })),
        );
    return {
      items,
      emptyReason: describeEmptySignerList({
        partnerSelectable,
        count: items.length,
        /*
          A KULSOS URES ESET MAS OKBOL URES, ES MAS A TEENDO IS. A "nincs
          hozzakotott munkatars" mondat az IRODAHOZ kuld -- itt viszont a
          partner sajat fiokja nem all a lap partnerenek munkatarsai kozott,
          es azt nem o oldja fel.
        */
        kulsoKero: kulsos,
      }),
    };
  }

  /**
   * KI IRJA ALA, ES HONNAN JON A NEVE.
   *
   * A FORRAST A SZERVER SZAMOLJA, NEM A KLIENS KERDI: ha a hivo kuldene egy
   * "forras" mezot, az ellentmondhatna a valasztott szemelynek, es akkor a
   * lapon egy HAMIS jelzes allna. Igy a ketto nem tud elcsuszni.
   *
   * ES A NEVET A VALASZTOTT SOR ADJA, nem a kliens: egy klienstol jovo nev
   * ilyenkor azt jelentene, hogy a lapra MAS nev kerul, mint akit valasztottak.
   */
  private async resolveSigner(
    worksheetId: string,
    input: SignWorksheetVersionDto,
    actorUserId: string,
    scope: PartnerScope = { kind: "internal" },
  ): Promise<{
    signerName: string;
    signerUserId: string | null;
    signerSource: WorksheetSignerSource;
  }> {
    /**
     * KULSOS KERO CSAK SAJAT MAGAT IRHATJA ALA.
     *
     * Balazs merese, 2026-09-21 14:25:28 UTC (Discord, Munkalap folyamatok),
     * szo szerint: "masodszor is ki tudja valasztani hogy ki irja ala. ez nem
     * jo. minden kulsos partner csak a sajat neveben irhat ala".
     *
     * === MIERT ITT ALL, ES NEM A FELULETEN ===
     *
     * A valaszto elrejtese semmit nem zarna le: a `POST /worksheets/:id/sign`
     * torzsben veszi at az alairo azonositojat, es a `PARTNER_SERVICE` szerep
     * viseli a `SERVICE_MANAGE` jogot (`auth.ts`). A keres tehat a felulet
     * nelkul is elkuldheto barmelyik munkatars azonositojaval.
     *
     * === EGY FELTETEL, HAROM AG ===
     *
     * A `resolveSigner` harom agra fut, es kulsos keroval MINDHAROM elerheto
     * volt. A kartya csak az elsot nevezte meg:
     *
     *   signerUserId: <kollega>   a kollegat irja ala. Kodot ker.
     *   signerName: "barki"       TYPED ag: SZABAD SZOVEG, es KOD SEM KELL.
     *   signSelf: true            sajat nevben -- DE a lapra `INTERNAL` forras
     *                             kerul, vagyis a dokumentum azt allitja, hogy
     *                             a MI kollegank irta ala, es kod sem kell.
     *
     * A masodik a legtagabb (nem kell hozza egyetlen letezo azonosito sem), a
     * harmadik a legalattomosabb: a szabaly betujet teljesiti ("sajat nevben"),
     * es kozben HAMISAT allit egy dokumentumon, ami bizonyitekkent all.
     *
     * Ez az EGY feltetel mind a hármat lezarja: a `signSelf` es a TYPED agon
     * nincs `signerUserId`, a kollegae pedig elter. Az ELLENORZOTT ut valtozik
     * a legkevesbé: a kero ugyanugy a listarol valaszt es kodot ad -- csak a
     * lista egy elemu.
     *
     * === A HATOKOR DONT, NEM A SZEREP (acrobot kikotese) ===
     *
     * Es a kapu TELJES: egy `PARTNER_SERVICE` fiok KOTES NELKUL belsos
     * hatokort kapna, de ilyen fiok 2026-09-17 ota LETRE SEM JON -- a
     * `users.service.ts` elutasitja, es a hibauzenete pontosan ezt az okot
     * nevezi meg. Tehat minden partner-fioknak van kotese, es egyik sem esik
     * at ezen a feltetelen.
     */
    if (scope.kind !== "internal" && input.signerUserId !== actorUserId)
      throw new BadRequestException(
        "Külsős partnerként csak a saját nevedben írhatod alá a munkalapot. " +
          "Válaszd ki magad a listából, és add meg az aláírókódodat.",
      );

    /**
     * A BELSOS AG ALL ELOL, ES EZ NEM SORREND-IZLES.
     *
     * Ha hatrebb allna, egy olyan keres, ami MIND A KETTOT kuldi, csendben a
     * partner-agra futna -- vagyis a kliens a `signerUserId` mezovel felul
     * tudna irni azt, hogy "en irom ala". A ket ag ezert kizarja egymast, es
     * az utkozes HIBA, nem valasztas: egy keres, ami ket kulonbozo dolgot
     * mond, nem talalgatas targya.
     */
    if (input.signSelf) {
      if (input.signerUserId || input.signerName?.trim())
        throw new BadRequestException(
          "A saját aláírás mellé nem adható meg másik aláíró: döntsd el, ki írja alá.",
        );
      const alairo = await this.repository.userLegalName(actorUserId);
      if (!alairo)
        throw new BadRequestException(
          "A bejelentkezett felhasználó nem található, ezért nem tud aláírni.",
        );
      /**
       * ALAIROKOD NINCS EZEN AZ AGON (acrobot dontese, 2026-09-18 13:22): a
       * vedelem ugyanaz a munkamenet, ami a lapot lezarja es a teteleit atirja.
       * Egy masodik titok kizarolag itt azt allitana, hogy ez a lepes erosebben
       * vedett, mint a tobbi.
       */
      return {
        signerName: alairo,
        signerUserId: actorUserId,
        signerSource: "INTERNAL",
      };
    }

    if (input.signerUserId) {
      const worksheet = await this.requireWorksheet(worksheetId, {
        kind: "internal",
      });
      const contacts = await this.repository.customerContacts(
        worksheet.customerId,
      );
      const picked = contacts.find((c) => c.id === input.signerUserId);
      /**
       * A VALASZTOTT SZEMELY A LAP PARTNEREHEZ TARTOZZON. Enelkul a hivo
       * BARMELYIK felhasznalo azonositojat kuldhetne, es a lapra egy idegen
       * ember neve kerulne -- ugy, hogy a jelzes szerint a partner
       * nyilvantartott munkatarsa irta ala.
       */
      if (!picked)
        throw new BadRequestException(
          "A választott aláíró nem a munkalap partnerének munkatársa, ezért nem írhatja alá.",
        );
      /**
       * A KOD ITT DOL EL, ES A HIANYZO TAROLT KOD SOHA NEM ENGED AT.
       *
       * Egy "nincs kod, tehat atengedjuk" ag pontosan azt a bizonyito erot
       * venne el, amiert az egesz keszul -- es a lapon UGYANUGY nezne ki, mint
       * egy ellenorzott alairas. A harom bukasi mod harom kulon mondatot kap,
       * mert a teendojuk mas.
       */
      await this.requireSigningCode(picked.id, input.signatureCode);
      return {
        signerName: picked.name,
        signerUserId: picked.id,
        signerSource: "SELECTED",
      };
    }
    /**
     * "EGYIK SEM": a szerelo irja be a nevet, es a lap ezt KIMONDJA. A
     * kotelezoseg ITT all, nem a DTO dekoratorain, mert KET mezot kot ossze.
     */
    const typed = input.signerName?.trim() ?? "";
    if (typed.length < 2)
      throw new BadRequestException(
        "Válassz aláírót a listáról, vagy add meg a nevét legalább két karakterrel.",
      );
    return { signerName: typed, signerUserId: null, signerSource: "TYPED" };
  }

  /**
   * AZ ALAIROKOD ELLENORZESE.
   *
   * HAROM BUKASI MOD, HAROM KULON MONDAT, mert a teendojuk MAS: az alak-hiba a
   * beirasrol szol, a hianyzo TAROLT kod a fiokrol, az elteres pedig arrol,
   * hogy az ott allo ember nem tudja a kodot.
   *
   * ZAROLAS NINCS (Balazs dontese, 2026-09-04: "nem kell zarolas"). Negy
   * szamjegy tizezer lehetoseg, tehat ez a kapu kitalalhato -- a hianya
   * DONTES, nem elfelejtett resz, es azert all itt kiirva, hogy a kovetkezo
   * olvaso ne hianynak nezze.
   */
  private async requireSigningCode(
    signerUserId: string,
    code: string | undefined,
  ): Promise<void> {
    if (!code || !isWellFormedSigningCode(code))
      throw new BadRequestException(describeSigningCodeFailure("malformed"));
    const stored = await this.repository.signingCodeHash(signerUserId);
    if (!stored)
      throw new BadRequestException(describeSigningCodeFailure("missing-code"));
    if (!(await verifyPassword(code.trim(), stored)))
      throw new BadRequestException(describeSigningCodeFailure("mismatch"));
  }

  /**
   * A MUNKANAPLO EGY LAPON.
   *
   * BELSOS UT, ES EZ DONTES. A bejegyzes a MI munkanaplonk: arrol szol, mit
   * csinalt a szerelo, sajat szavaival. Balazs nem mondta ki, hogy a partner
   * lassa, es a ket tevedes ara nem egyforma -- egy elmaradt lathatosag
   * PANASZT szul (valaki keri), egy keretlen viszont a partner ele visz belso
   * jegyzetet, es arrol soha nem tudunk meg.
   *
   * Ugyanaz a szukites, mint a sor-vegpontoknal, es ugyanabban az alakban: a
   * hatokort a hivo helyen irjuk ki, hogy latszodjon.
   */
  async entries(id: string, actor: AuthenticatedUser) {
    // an empty log rather than a refusal: the mobile app asks for it on every
    // worksheet it opens
    if (partnerScopeOf(actor).kind !== "internal") return { items: [] };
    const actorUserId = actor.id;
    const data = await this.repository.entries(id);
    if (!data) throw new NotFoundException("A munkalap nem található.");
    const context = {
      userId: actorUserId,
      worksheetCreatedById: data.worksheetCreatedById,
      serviceJobOpenedById: data.serviceJobOpenedById,
      serviceJobKind: data.serviceJobKind,
    };
    const canEdit = canEditWorksheetEntry(context);
    const editRefusal = describeEntryEditRefusal(context);
    return {
      items: data.rows.map((row) => ({
        id: row.id,
        body: row.body,
        authorName: row.authorName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        /**
         * A JOG A LAPRA SZOL, NEM A SORRA: a szabaly a lap keszitojet es a jegy
         * nyitojat nezi, tehat MINDEN bejegyzesre ugyanaz az eredmeny. Megis
         * soronkent all a valaszban, mert a felulet soronkent rajzol gombot --
         * es ha egyszer a szabaly a szerzot is bevonna, a valasz alakja nem
         * valtozna.
         */
        canEdit,
        editRefusal,
      })),
    };
  }

  /**
   * UJ BEJEGYZES. A SZERZO A BEJELENTKEZETT KOLLEGA, es a hivo nem adhatja meg:
   * egy kliens-oldali szerzo-mezo azt jelentene, hogy barki barki neveben irhat
   * a naploba.
   *
   * A LAP ALLAPOTA NEM SZAMIT, es ez szandekos. Egy alairt lapra is lehet
   * bejegyzest irni: a naplo arrol szol, mi tortent, es a tiltas NEMAN
   * veszitene el egy jegyzetet. Az engedes LATSZIK, mert a bejegyzesen ott az
   * idopont -- az alairas utani darabok utana allnak a listaban.
   */
  async addEntry(id: string, body: string, actor: AuthenticatedUser) {
    const actorUserId = actor.id;
    /*
      A MUNKANAPLO BELSOS -- ES EZT KET FUGGETLEN JEL MONDJA, NEM EGY.

      1. A `:id/entries` vegpont sajat megjegyzese szerint a bejegyzes a MI
         munkanaplonk.
      2. A PARTNER-PORTAL nem is nyul hozza, es ezt nem megfigyeles tartja:
         `apps/partner/src/lib/portal-wiring.spec.ts` ALLITJA, hogy sem a lap,
         sem a kliens nem hiv `/entries` vegpontot.

      A SZERZOSEG-ELLENORZES MELLE KERUL, NEM HELYETTE. A szerzoseg jo kerdesre
      valaszol (a sajat sorat szerkessze az ember), csak eddig EGYEDUL allt -- es
      a partner ATFERT alatta, mert a jegy nyitojakent o is "szerzo".

      MITOL AVUL EL (acrobot kikotese, 2026-09-21): ez a dontes azon all, hogy a
      partner-portal ma nem ir munkanaplot. Ha a ticket.acropora.hu oldal valaha
      ir, ez UJRA dontes lesz -- nem marad csendben ervenyes.
    */
    const scope = requireInternalWriter(actor, "A munkanapló írása");
    await this.requireWorksheet(id, scope);
    await this.repository.addEntry({
      worksheetId: id,
      body: body.trim(),
      authorId: actorUserId,
    });
    return this.entries(id, actor);
  }

  /**
   * EGY BEJEGYZES ATIRASA.
   *
   * A JOGOSULTSAG ITT DOL EL, ES NEM A KEPERNYON. A valasz `canEdit` mezoje
   * ugyanebbol a fuggvenybol szuletik, tehat a ket oldal nem tud elcsuszni --
   * de ha csak a kepernyo szurne, a vegpontot barki hivhatna kozvetlenul.
   */
  async updateEntry(
    id: string,
    entryId: string,
    body: string,
    actor: AuthenticatedUser,
  ) {
    const actorUserId = actor.id;
    /*
      A MUNKANAPLO BELSOS -- ES EZT KET FUGGETLEN JEL MONDJA, NEM EGY.

      1. A `:id/entries` vegpont sajat megjegyzese szerint a bejegyzes a MI
         munkanaplonk.
      2. A PARTNER-PORTAL nem is nyul hozza, es ezt nem megfigyeles tartja:
         `apps/partner/src/lib/portal-wiring.spec.ts` ALLITJA, hogy sem a lap,
         sem a kliens nem hiv `/entries` vegpontot.

      A SZERZOSEG-ELLENORZES MELLE KERUL, NEM HELYETTE. A szerzoseg jo kerdesre
      valaszol (a sajat sorat szerkessze az ember), csak eddig EGYEDUL allt -- es
      a partner ATFERT alatta, mert a jegy nyitojakent o is "szerzo".

      MITOL AVUL EL (acrobot kikotese, 2026-09-21): ez a dontes azon all, hogy a
      partner-portal ma nem ir munkanaplot. Ha a ticket.acropora.hu oldal valaha
      ir, ez UJRA dontes lesz -- nem marad csendben ervenyes.
    */
    requireInternalWriter(actor, "A munkanapló szerkesztése");
    const data = await this.repository.entries(id);
    if (!data) throw new NotFoundException("A munkalap nem található.");
    const context = {
      userId: actorUserId,
      worksheetCreatedById: data.worksheetCreatedById,
      serviceJobOpenedById: data.serviceJobOpenedById,
      serviceJobKind: data.serviceJobKind,
    };
    if (!canEditWorksheetEntry(context))
      throw new ForbiddenException(
        describeEntryEditRefusal(context) ??
          "Ezt a bejegyzést nem szerkesztheted.",
      );
    const changed = await this.repository.updateEntry({
      worksheetId: id,
      entryId,
      body: body.trim(),
    });
    /**
     * A NULLA MOZDULT SOR NEM SIKER. Vagy nincs ilyen bejegyzes, vagy MASIK
     * lapé -- a `WHERE` a lapra is szur. A ketto a hivo szamara ugyanaz a
     * teendo: rossz azonositot adott.
     */
    if (changed !== 1)
      throw new NotFoundException("Ezen a munkalapon nincs ilyen bejegyzés.");
    return this.entries(id, actor);
  }

  private async requireDraftVersionId(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<string> {
    /*
      A HATOKOR A KEROBOL JON -- 2026-09-21 ota.

      Itt allt korabban, hogy a `SERVICE_MANAGE` jog kizarja a partnert. NEM
      zarja ki: a `PARTNER_SERVICE` szerep viseli a jogot. Ez a fuggveny HAROM
      sor-vegpont kozos kapuja (`addLine`, `updateLine`, `removeLine`), tehat
      egy helyen zarodik mind a harom.
    */
    const scope = requireInternalWriter(
      actor,
      "A munkalap tételsorainak írása",
    );
    const worksheet = await this.requireWorksheet(id, scope);
    const current = worksheet.versions[0];
    if (!current) throw new NotFoundException("A munkalap nem található.");
    if (current.status !== "DRAFT") {
      throw new ConflictException(
        "A lezárt munkalap nem szerkeszthető. Módosításhoz új verziót kell készíteni, indoklással.",
      );
    }
    return current.id;
  }

  /**
   * Az `alreadyPresent` NEM hiba, ezért nincs is ága: a telefon újraküldött
   * egy műveletet, ami már megtörtént, és a lap attól ugyanabban az
   * állapotban van, mint amit a hívó kért.
   */
  private assertLineWritten(result: WorksheetLineWriteResult): void {
    if (result.outcome === "version-gone") {
      throw new ConflictException(
        "A munkalapot időközben lezárták, ezért a tétel nem menthető.",
      );
    }
    if (result.outcome === "line-gone") {
      throw new NotFoundException("A munkalapon nincs ilyen tétel.");
    }
  }

  private normalize(input: WorksheetContentDto): NormalizedWorksheetContent {
    try {
      return normalizeWorksheetContent(input);
    } catch {
      throw new BadRequestException(
        "A megadott dátum érvénytelen. Használj éééé-hh-nn alakot.",
      );
    }
  }

  /** A lap LEZÁRT, ha a jelenlegi verziója aláírt (felirat: "Lezárva"). */
  private isClosed(worksheet: WorksheetDetailRow): boolean {
    return worksheet.versions[0]?.status === "SIGNED";
  }

  private async requireWorksheet(
    id: string,
    scope: PartnerScope,
  ): Promise<WorksheetDetailRow> {
    const worksheet = await this.repository.detail(id, scope);
    if (!worksheet) throw new NotFoundException("A munkalap nem található.");
    return worksheet;
  }

  /**
   * A hiányzó és a nem jogosult kolléga ugyanazt a választ kapja, mert a
   * hívó számára ugyanaz a teendő: mást kell választani. A kettő
   * szétválasztása annyit árulna el, hogy egy adott azonosító létezik-e.
   */
  private async requireAssignableUsers(
    userIds: readonly string[],
    keep: ReadonlySet<string> = new Set(),
  ) {
    const asked = userIds.filter((userId) => !keep.has(userId));
    if (asked.length === 0) return;
    const assignable = await this.repository.assignableUserIds(asked);
    const rejected = asked.filter((userId) => !assignable.has(userId));
    if (rejected.length > 0) {
      throw new BadRequestException(
        "A felelősnek jelölt kolléga nem található, vagy a szerepköre nem engedi a munkalap szerkesztését.",
      );
    }
  }

  /**
   * A `customerId` a partner tükör vevő-sorára mutat, és a felhasználó
   * partnert választott, nem vevőt: minden hívó út a partner adatlapjáról
   * vagy a munkalap partnerválasztójából indul. Ezért az üzenet partnert
   * mond - a vevő szó itt a tárolás nyelve, nem azé, aki olvassa.
   */
  /**
   * A JEGY LETEZIK-E, ES FOGADHATJA-E EZT A LAPOT.
   *
   * A SZABALY KOZOS A CSATOLASSAL (`common/worksheet-under-ticket.ts`), a
   * MONDAT viszont ezé az uté: itt a lap MOST keletkezne, tehat a felhasznalo
   * nem masik lapot valaszt, hanem vagy a jegyet, vagy a partnert javitja.
   */
  /**
   * KÖVETI-E A MUNKALAP A LAP FELELŐSEIT (kártya d91005e9): csak karbantartási lap alatt, és csak ha a megadott lista
   * a lap felelőseinek pontosan az egyezése (sorrendtől függetlenül). Hibajegy alatt a munkalap önálló marad.
   */
  private async followsJobAssignees(
    serviceJobId: string,
    assigneeIds: readonly string[],
  ): Promise<boolean> {
    const ticket = await this.repository.ticketPartner(serviceJobId);
    if (!ticket || ticket.kind !== "MAINTENANCE") return false;
    const job = new Set((ticket.assignees ?? []).map((row) => row.userId));
    const mine = new Set(assigneeIds);
    return job.size === mine.size && [...job].every((id) => mine.has(id));
  }

  private async requireTicketFor(serviceJobId: string, customerId: string) {
    const ticket = await this.repository.ticketPartner(serviceJobId);
    if (!ticket)
      throw new NotFoundException(
        "A megadott hibajegy vagy karbantartási lap nem található.",
      );

    const check = mayWorksheetJoinTicket({
      ticketCustomerId: ticket.customerId,
      worksheetCustomerId: customerId,
    });
    if (!check.ok)
      throw new BadRequestException(
        ticket.kind === "MAINTENANCE"
          ? // a karbantartási lap nem hibajegy, és a partnere nem cserélhető (maintenance-guard, acrobot 56118)
            check.reason === "ticket-has-no-partner"
            ? "Ehhez a karbantartási laphoz nincs partner, ezért munkalap sem nyitható alá."
            : "A munkalap partnere nem egyezik a karbantartási lapéval. Javítsd a munkalap partnerét."
          : check.reason === "ticket-has-no-partner"
            ? "Ehhez a hibajegyhez még nincs partner. Először állítsd be a hibajegy partnerét, és utána nyiss alá munkalapot."
            : "A munkalap partnere nem egyezik a hibajegyével. Válassz másik hibajegyet, vagy javítsd a lap partnerét.",
      );
  }

  private async requireCustomer(customerId: string) {
    const customer = await this.repository.customer(customerId);
    if (!customer)
      throw new NotFoundException("A megadott partner nem található.");
    return customer;
  }

  private async requireDepartment(departmentId: string, customerId: string) {
    const department = await this.repository.department(departmentId);
    if (!department || department.customerId !== customerId) {
      throw new BadRequestException(
        "A megadott alegység nem ehhez a partnerhez tartozik.",
      );
    }
    if (!department.isActive) {
      throw new BadRequestException("A megadott alegység már nem aktív.");
    }
    return department;
  }

  private async requireAssets(content: NormalizedWorksheetContent) {
    const assetIds = [
      ...new Set(
        content.lines
          .map((line) => line.assetId)
          .filter((assetId): assetId is string => Boolean(assetId)),
      ),
    ];
    if (assetIds.length === 0) return;
    const existing = await this.repository.existingAssetIds(assetIds);
    const missing = assetIds.filter((assetId) => !existing.has(assetId));
    if (missing.length > 0) {
      throw new BadRequestException(
        "A tételen hivatkozott eszköz nem található.",
      );
    }
  }
}

/**
 * AZ ÚJRAKÜLDÖTT FELTÖLTÉS VÁLASZA: a korábbi sor. Ha a kulcs egy MÁSIK lapé vagy egy másik feltöltőé, az nem újraküldés, hanem ütközés
 * (ugyanaz a szabály, mint az üzemeltetési napló képeinél).
 */
function replayedDocument<T>(
  existing: { worksheetId: string; uploadedById: string | null; document: T },
  worksheetId: string,
  actorUserId: string,
): T {
  if (
    existing.worksheetId !== worksheetId ||
    existing.uploadedById !== actorUserId
  )
    throw new ConflictException(
      "Ez a művelet-azonosító már egy másik feltöltésé.",
    );
  return existing.document;
}
