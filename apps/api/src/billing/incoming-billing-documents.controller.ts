import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { prisma } from "@acropora/database";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type IncomingClosedAsCopy,
  type IncomingDocumentDetail,
  type IncomingDocumentReview,
  type IncomingDocumentListResponse,
  type ReceiptsResponse,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { MissingInvoicesService } from "../missing-invoices/missing-invoices.service.js";
import { IncomingAssignDocumentDto } from "./dto/incoming-assign-document.dto.js";
import { IncomingNotBookableDto } from "./dto/incoming-not-bookable.dto.js";
import { IncomingNumberDto } from "./dto/incoming-number.dto.js";
import {
  correctIncomingNumber,
  IncomingNumberNotCorrectableError,
  IncomingNumberTakenError,
} from "./incoming-number-correction.js";
import { IncomingPaperOriginalDto } from "./dto/incoming-paper-original.dto.js";
import { IncomingDocumentListQueryDto } from "./dto/incoming-document-list-query.dto.js";
import {
  IncomingApprovalDto,
  IncomingReviewDto,
} from "./dto/incoming-review.dto.js";
import { IncomingReviewService } from "./foreign-invoice/incoming-review.service.js";
import {
  assignDocumentToIncomingRow,
  attachedPdfIds,
  attachIncomingPdf,
} from "./incoming-pdf-attach.js";
import {
  IncomingRowNotFoundError,
  setIncomingNotBookable,
} from "./incoming-not-bookable.js";
import { setIncomingPaperOriginal } from "./incoming-paper-original.js";
import { loadSetOffPayments } from "./incoming-set-off.loader.js";
import { setOffKeyOf } from "./incoming-set-off.js";
import { loadClosedCopies, reopenCopy } from "./incoming-closed-copy.js";
import { loadRelatedDocuments } from "./incoming-related-documents.js";
import {
  incomingListResponse,
  toIncomingDetail,
  MAILBOX_ITEM_PREFIX,
  mailboxOnlyPaidItems,
  mailboxPdfCandidates,
} from "./incoming-billing-documents.js";
import { loadCollectedPdfIndex } from "./incoming-collected-pdf.js";
import { incomingHasPdf, incomingPdfIds } from "./incoming-pdf-state.js";
import {
  incomingListItems,
  loadManualPurchasePayments,
  loadPurchaseSubjects,
  PURCHASE_ITEM_PREFIX,
} from "./purchase-incoming.js";

const PDF_MAGIC = Buffer.from("%PDF-");
/** a Hiányzó számlák feltöltésének határa, ugyanaz (`missing-invoices.controller.ts`) */
const ATTACH_MAX_BYTES = 15 * 1024 * 1024;

/** A PDF válasza, a számlaszámból képzett biztonságos fájlnévvel. */
function pdfFile(content: Buffer, documentNumber: string) {
  // a szám nélküli postafiókos rekordnak is legyen neve
  const base = documentNumber.replace(/[^\w.-]+/g, "_");
  return new StreamableFile(content, {
    type: "application/pdf",
    length: content.length,
    disposition: `inline; filename="${base || "szamla"}.pdf"`,
  });
}

/**
 * A SZÁMLÁZÁS „BEJÖVŐ SZÁMLÁK” ÉS „NYUGTÁK” NÉZETE, CSAK OLVASÁSRA (Balázs
 * újraterv-promptja, acrobot 25869 és 25879). A jog ugyanaz, mint a kimenő
 * listáé: `billing.view`. A banki párosítás a Hiányzó számlák számításából jön,
 * új párosító logika nélkül.
 */
@Controller("billing")
@RequirePermissions(PERMISSIONS.BILLING_VIEW)
export class IncomingBillingDocumentsController {
  private readonly database = prisma;

  constructor(
    private readonly missing: MissingInvoicesService,
    private readonly reviews: IncomingReviewService,
  ) {}

  @Get("incoming-documents")
  async list(
    @Query() query: IncomingDocumentListQueryDto,
  ): Promise<IncomingDocumentListResponse> {
    const [rows, pairings, collected, readings, purchases, attached] =
      await Promise.all([
        this.database.incomingBillingDocument.findMany(),
        this.missing.documentPairings(),
        this.collectedIndex(),
        this.reviews.pendingReadings(),
        loadPurchaseSubjects(this.database),
        attachedPdfIds(this.database),
      ]);
    const [manualPaid, setOff] = await Promise.all([
      loadManualPurchasePayments(this.database, rows),
      loadSetOffPayments(this.database, rows),
    ]);
    return incomingListResponse(
      incomingListItems({
        rows,
        pairings,
        hasCollectedPdf: (row) => incomingHasPdf(row, { attached, collected }),
        readings,
        purchases,
        manualPaid,
        setOff,
      }),
      query,
    );
  }

  /**
   * A POSTAFIÓKOS SOR ELLENŐRZÉSE (kártya e4c3b0fb). Az azonosító a lista
   * sorának azonosítója (`mailbox:<dokumentum>`). Az olvasás nem ír: ha még
   * nincs tárolt olvasat, a PDF-ből számol. A mentés és a jóváhagyás a
   * Pénzügy írási joga (`finance.manage`); a jóváhagyás után a sor rendes
   * bejövő számla, „Postafiókból” eredettel.
   *
   * NEM `billing.create`: az a KIMENŐ számla vázlatáé, és 2026-10-08 óta az
   * értékesítő is megkapja (Balázs döntése a kiállításról). A bejövő számla
   * rögzítése nem része annak a döntésnek. A `finance.manage` ma pontosan
   * ugyanazoknál a szerepköröknél áll, akiknél a `billing.create` addig.
   */
  @Get("incoming-documents/:id/review")
  review(@Param("id") id: string): Promise<IncomingDocumentReview> {
    return this.reviews.review(id);
  }

  @Put("incoming-documents/:id/review")
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  saveReview(
    @Param("id") id: string,
    @Body() input: IncomingReviewDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentReview> {
    return this.reviews.save(id, input, user.id);
  }

  /** Üres törzzsel a tárolt (vagy kinyert) értékeket hagyja jóvá. */
  @Post("incoming-documents/:id/review/approve")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  approveReview(
    @Param("id") id: string,
    @Body() input: IncomingApprovalDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentReview> {
    const { confirmedNotDuplicate, ...values } = input ?? {};
    const given = Object.values(values).some((value) => value !== undefined);
    return this.reviews.approve(
      id,
      given ? values : null,
      user.id,
      confirmedNotDuplicate === true,
    );
  }

  /** A sor egy bent lévő számla másolata: lezárjuk, számla-sor nem lesz belőle (kártya 92b141d0). */
  @Post("incoming-documents/:id/review/close-as-copy")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  closeReviewAsCopy(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingClosedAsCopy> {
    return this.reviews.closeAsCopy(id, user.id);
  }

  /** A lezárás visszavonása a bent lévő számla adatlapjáról. */
  @Post("incoming-documents/:id/copies/:documentId/reopen")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  async reopenClosedCopy(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentDetail> {
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
      select: { id: true, documentNumber: true },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    if (
      !(await reopenCopy(this.database, {
        documentId,
        of: row,
        userId: user.id,
      }))
    )
      throw new ConflictException(
        "Ez a másolat már nincs lezárva. Töltsd újra a lapot.",
      );
    return this.detail(id);
  }

  /** A lezárt másolat saját PDF-je, a „Lezárt másolatok” sorából: más úton már nem nyitható meg. */
  @Get("incoming-documents/:id/copies/:documentId/pdf")
  @Header("Cache-Control", "private, no-store")
  async closedCopyPdf(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
  ) {
    const copy = (await loadClosedCopies(this.database, id)).find(
      (one) => one.id === documentId,
    );
    if (!copy) throw new NotFoundException("Nincs ilyen lezárt másolat.");
    return pdfFile(
      await this.firstPdf([copy.id]),
      copy.fileName.replace(/\.pdf$/i, ""),
    );
  }

  @Get("incoming-documents/:id")
  async detail(@Param("id") id: string): Promise<IncomingDocumentDetail> {
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    const [pairings, collected, manualPaid, attached, related, setOff, copies] =
      await Promise.all([
        this.missing.documentPairings(),
        this.collectedIndex(),
        loadManualPurchasePayments(this.database, [row]),
        attachedPdfIds(this.database, [row.id]),
        loadRelatedDocuments(this.database, row.sourceDocumentId),
        loadSetOffPayments(this.database, [row]),
        loadClosedCopies(this.database, row.id),
      ]);
    return {
      ...toIncomingDetail(
        row,
        pairings,
        incomingHasPdf(row, { attached, collected }),
        manualPaid.get(row.externalId) ?? null,
        related,
        setOff.get(setOffKeyOf(row)) ?? null,
      ),
      ...(copies.length && { closedCopies: copies }),
    };
  }

  /**
   * A számla PDF-je. ELŐSZÖR a Számlázz.hu-é, ha valódi PDF-et küldött (a
   * `pdfszamlabe` regisztrációnál; élesen 2026-10-04-én 85-ből 5). Ha nem, a
   * BEGYŰJTÖTT PDF, számlaszám és adószám-törzs szerint párosítva
   * (`incoming-collected-pdf.ts`).
   *
   * A KÉT KUDARC KÉT KÜLÖN VÁLASZ (kártya f7df5354, Sutyerák #16): nincs ilyen
   * számla: 404; a számla megvan, de PDF nem érkezett hozzá: 409. Korábban
   * mindkettő 404 volt, és egy hívó (Sutyerák) nem tudta megmondani, hogy a
   * PDF hiányzik, vagy rossz azonosítót kérdezett. A felület a `hasPdf`
   * alapján gombot sem mutat.
   *
   * A CSAK POSTAFIÓKOS SOR (`mailbox:<jelölt>`) is ide jön: annak nincs
   * feed-adatlapja, a lista a sorra kattintva a PDF-et nyitja meg (Balázs
   * jelzése, 2026-10-07: a „Postafiókból” sorok kattintásra nem csináltak
   * semmit). Ugyanaz a jog, ugyanaz a 404 és 409.
   */
  @Get("incoming-documents/:id/pdf")
  @Header("Cache-Control", "private, no-store")
  async pdf(@Param("id") id: string) {
    if (id.startsWith(MAILBOX_ITEM_PREFIX))
      return this.mailboxPdf(id.slice(MAILBOX_ITEM_PREFIX.length));
    if (id.startsWith(PURCHASE_ITEM_PREFIX)) {
      // csak a listán álló beszerzési sor, ugyanazzal a feltétellel
      const [subject] = await loadPurchaseSubjects(
        this.database,
        id.slice(PURCHASE_ITEM_PREFIX.length),
      );
      if (!subject) throw new NotFoundException("Nincs ilyen bejövő számla.");
      return pdfFile(
        await this.firstPdf(subject.scanIds),
        subject.supplierInvoiceNumber,
      );
    }
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
      select: {
        id: true,
        documentNumber: true,
        supplierTaxNumber: true,
        sourceDocumentId: true,
      },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    // the feed's own PDF first, then the one a person attached to this row, then the collected one
    const content = await this.firstPdf(
      incomingPdfIds(row, {
        attached: await attachedPdfIds(this.database, [row.id]),
        collected: await this.collectedIndex(),
      }),
    );
    return pdfFile(content, row.documentNumber);
  }

  /**
   * PDF CSATOLÁSA A SORHOZ (acrobot 34672; `incoming-pdf-attach.ts`): ahol a
   * feed nem hozott és begyűjtött sincs. Ugyanaz a jog és ugyanaz a fájlméret,
   * mint a Hiányzó számlák feltöltésénél; PDF-es sorra 409.
   */
  @Post("incoming-documents/:id/pdf")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      limits: { fileSize: ATTACH_MAX_BYTES },
    }),
  )
  async attachPdf(
    @Param("id") id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
    // multipart mező: a szöveg "true" a megerősítés (`PDF_NUMBER_MISMATCH` után)
    @Body("confirmNumberCheck") confirmNumberCheck?: string,
  ): Promise<IncomingDocumentDetail> {
    if (!file) throw new BadRequestException("A fájl kötelező.");
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
      select: {
        id: true,
        hasPdf: true,
        documentNumber: true,
        supplierTaxNumber: true,
        sourceDocumentId: true,
      },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    const [collected, attached] = await Promise.all([
      this.collectedIndex(),
      attachedPdfIds(this.database, [row.id]),
    ]);
    await attachIncomingPdf(this.database, {
      rowId: row.id,
      file,
      userId: user.id,
      hasPdf: incomingHasPdf(row, { attached, collected }),
      confirmNumberCheck: confirmNumberCheck === "true",
    });
    return this.detail(row.id);
  }

  /**
   * EGY NEM PÁROSODOTT, TÁROLT LEVÉL-PDF HOZZÁRENDELÉSE A SORHOZ (acrobot
   * 35522/35529; `assignDocumentToIncomingRow`). Ugyanaz a jog és ugyanaz a
   * feltétel, mint a csatolásnál: ahol a sornak már van PDF-je, 409.
   */
  @Post("incoming-documents/:id/assign-document")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  async assignDocument(
    @Param("id") id: string,
    @Body() input: IncomingAssignDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentDetail> {
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
      select: {
        id: true,
        hasPdf: true,
        documentNumber: true,
        supplierTaxNumber: true,
        sourceDocumentId: true,
      },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    const [collected, attached] = await Promise.all([
      this.collectedIndex(),
      attachedPdfIds(this.database, [row.id]),
    ]);
    await assignDocumentToIncomingRow(this.database, {
      rowId: row.id,
      documentId: input.documentId,
      userId: user.id,
      hasPdf: incomingHasPdf(row, { attached, collected }),
      confirmNumberCheck: input.confirmNumberCheck === true,
    });
    return this.detail(row.id);
  }

  /**
   * „NEM KÖNYVELENDŐ” be- vagy kikapcsolása (Balázs, 2026-10-26): kézi,
   * egyenkénti jelölés, a `finance.manage` jogával (mint a többi bejövő
   * írás). Csak a táblába írt soron lehet; a `mailbox:` és `purchase:`
   * előtagú, még jóvá nem hagyott sor 404. Lásd `setIncomingNotBookable`.
   */
  @Post("incoming-documents/:id/not-bookable")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  async setNotBookable(
    @Param("id") id: string,
    @Body() input: IncomingNotBookableDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentDetail> {
    const row = await this.database.incomingBillingDocument.findUnique({
      where: { id },
      select: { id: true, sourceDocumentId: true },
    });
    if (!row) throw new NotFoundException("Nincs ilyen bejövő számla.");
    const pairings = await this.missing.documentPairings();
    const pairedDebits = row.sourceDocumentId
      ? (pairings.get(row.sourceDocumentId)?.debits.length ?? 0)
      : 0;
    try {
      await setIncomingNotBookable(this.database, {
        rowId: row.id,
        notBookable: input.notBookable,
        userId: user.id,
        pairedDebits,
      });
    } catch (error) {
      if (error instanceof IncomingRowNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
    return this.detail(row.id);
  }

  /**
   * A JÓVÁHAGYOTT POSTAFIÓKOS SZÁMLA SZÁMÁNAK ÉS KELTÉNEK JAVÍTÁSA (acrobot 49617): a `finance.manage` jogával, mint a
   * többi bejövő írás, csak a táblába írt, MAILBOX forrású soron (más forrás 400, a még jóvá nem hagyott, előtagú sor
   * 404). Ha az új szám a szállítóval már egy másik sorhoz tartozik, 409. Lásd `correctIncomingNumber`.
   */
  @Post("incoming-documents/:id/number")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  async correctNumber(
    @Param("id") id: string,
    @Body() input: IncomingNumberDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentDetail> {
    const issueDate = new Date(`${input.issueDate}T00:00:00Z`);
    if (
      Number.isNaN(issueDate.getTime()) ||
      issueDate.toISOString().slice(0, 10) !== input.issueDate
    )
      throw new BadRequestException("A kelte nem valós dátum.");
    // the DTO lets a number of spaces through, and the helper trims it to nothing
    if (!input.documentNumber.trim())
      throw new BadRequestException("A számlaszám nem lehet üres.");
    try {
      await correctIncomingNumber(this.database, {
        rowId: id,
        documentNumber: input.documentNumber,
        issueDate,
        userId: user.id,
      });
    } catch (error) {
      if (error instanceof IncomingRowNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof IncomingNumberNotCorrectableError)
        throw new BadRequestException(error.message);
      if (error instanceof IncomingNumberTakenError)
        throw new ConflictException(error.message);
      throw error;
    }
    return this.detail(id);
  }

  /**
   * „PAPÍRON MEGVAN” be- vagy kikapcsolása a soron (Balázs, 2026-11-02): a
   * `finance.manage` jogával, mint a „nem könyvelendő”. Csak a táblába írt
   * soron lehet; a `mailbox:` és `purchase:` előtagú sor 404 (azon a Hiányzó
   * számlák jelölése áll). Lásd `setIncomingPaperOriginal`.
   */
  @Post("incoming-documents/:id/paper-original")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.FINANCE_MANAGE)
  async setPaperOriginal(
    @Param("id") id: string,
    @Body() input: IncomingPaperOriginalDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IncomingDocumentDetail> {
    try {
      await setIncomingPaperOriginal(this.database, {
        rowId: id,
        marked: input.marked,
        userId: user.id,
      });
    } catch (error) {
      if (error instanceof IncomingRowNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
    return this.detail(id);
  }

  /**
   * A csak postafiókos sor PDF-je. Sor CSAK abból a jelöltből van, amit a
   * lista is megmutat (`mailboxOnlyPaidItems`, ugyanazzal a feltétellel és a
   * feed-duplikáció kiszűrésével); minden más azonosító 404, akkor is, ha
   * egy alias vagy egy nem fizetett jelölt létezik. A fájl az összevont
   * jelöltben az eredetinél van (`mailboxPdfCandidates`).
   */
  private async mailboxPdf(documentId: string) {
    const [rows, pairings] = await Promise.all([
      this.database.incomingBillingDocument.findMany({
        select: { sourceDocumentId: true, documentNumber: true },
      }),
      this.missing.documentPairings(),
    ]);
    const pairing = pairings.get(documentId);
    // aliasra nem válaszol: a lista a fő azonosítóval adja a sort
    if (
      !pairing ||
      pairing.document.id !== documentId ||
      mailboxOnlyPaidItems(rows, new Map([[documentId, pairing]])).length === 0
    )
      throw new NotFoundException("Nincs ilyen bejövő számla.");
    const content = await this.firstPdf(mailboxPdfCandidates(pairing.document));
    return pdfFile(content, pairing.document.number);
  }

  /**
   * Az első valódi PDF a jelöltek közül, sorrendben; a nem PDF tartalom
   * (például a feed XML-je) kimarad. Ha egy sincs: 409.
   */
  private async firstPdf(candidates: readonly string[]): Promise<Buffer> {
    for (const documentId of candidates) {
      const document = await this.database.incomingSupplierDocument.findUnique({
        where: { id: documentId },
        select: { content: true },
      });
      const bytes = document ? Buffer.from(document.content) : null;
      if (bytes && bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC))
        return bytes;
    }
    throw new ConflictException("A számla megvan, de PDF nem érkezett hozzá.");
  }

  /**
   * A begyűjtött PDF-ek párosítási indexe, a tartalmuk nélkül: csak a kulcsok
   * (számlaszám, adószám) kellenek hozzá. A listánál egy lekérdezés az egész.
   */
  private async collectedIndex() {
    return loadCollectedPdfIndex(this.database);
  }

  /**
   * A NYUGTÁK a C szeletig: csak a beérkezett nyugták száma (különböző
   * azonosító, a változatok egyszer számítanak). A sorok mezőit az első valódi
   * köteg auditja után képezzük le; addig nem találunk ki mezőt.
   */
  @Get("receipts")
  async receipts(): Promise<ReceiptsResponse> {
    const received = await this.database.szamlazzFeedMessage.findMany({
      where: { kind: "NYUGTA" },
      distinct: ["externalId"],
      select: { externalId: true },
    });
    return { received: received.length, items: [] };
  }
}
