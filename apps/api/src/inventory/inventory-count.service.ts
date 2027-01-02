import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  isOpenInventoryCount,
  isSuspiciousCount,
  stockQuantityRefusal,
  type InventoryCountApplyResult,
  type InventoryCountClosePreview,
  type InventoryCountDetail,
  type InventoryCountSuspiciousLine,
  type InventoryCountUploadResult,
  type UpdateInventoryCountLineInput,
} from "@acropora/types";

import type { InventoryCountListQueryDto } from "./dto/inventory-count-list-query.dto.js";
import { InventoryCountXlsx } from "./inventory-count-xlsx.js";
import { InventoryCountRepository } from "./inventory-count.repository.js";

function barcodeRowOf(
  request: { sku: string; row?: number },
  code: string,
): { sku: string; row: number; code: string } {
  return { sku: request.sku, row: request.row ?? 0, code };
}

function suspiciousLinesOf(
  lines: InventoryCountDetail["lines"],
): InventoryCountSuspiciousLine[] {
  return lines
    .flatMap((line) =>
      line.countedQty !== null &&
      isSuspiciousCount(Number(line.countedQty), Number(line.expectedQty))
        ? [
            {
              lineId: line.id,
              sku: line.sku,
              productName: line.productName,
              expectedQty: line.expectedQty,
              countedQty: line.countedQty,
            },
          ]
        : [],
    )
    .sort((left, right) => Number(right.countedQty) - Number(left.countedQty));
}

const DISCARDED_MESSAGE = "A leltár el lett vetve, nem módosítható.";

@Injectable()
export class InventoryCountService {
  constructor(
    private readonly counts: InventoryCountRepository,
    private readonly xlsx: InventoryCountXlsx,
  ) {}

  list(query: InventoryCountListQueryDto) {
    return this.counts.list(query);
  }

  async getDetail(id: string) {
    return this.requireCount(id);
  }

  /*
    EGYSZERRE EGY NYITOTT LELTÁR (leltár-átnézés 18. pont): egy raktár van, és a lezárás abszolút (minden tétel a leltározott
    mennyiségre áll, #3558), tehát két nyitott leltár egymás számait írná felül, és amelyik később zár, az nyer. Új leltár csak
    akkor indul, ha nincs lezáratlan; a hibaüzenet megnevezi a nyitottat, hogy azt lehessen folytatni vagy lezárni.
  */
  async createCount(actorUserId: string) {
    const open = await this.counts.openCountNumber();
    if (open)
      throw new ConflictException(
        `Már fut egy lezáratlan leltár (${open}). Előbb azt zárd le, vagy folytasd azt.`,
      );
    return this.counts.create(actorUserId);
  }

  async exportTemplate(
    id: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const detail = await this.requireCount(id);
    const buffer = await this.xlsx.buildTemplate(detail);
    return { filename: `${detail.countNumber}.xlsx`, buffer };
  }

  async uploadCounts(
    id: string,
    file: Buffer,
    actorUserId: string,
  ): Promise<InventoryCountUploadResult> {
    const current = await this.requireCount(id);
    if (current.status === "DISCARDED")
      throw new ConflictException(DISCARDED_MESSAGE);
    if (current.status === "CORRECTED") {
      throw new ConflictException(
        "A leltár már le lett zárva, nem tölthető fel újra.",
      );
    }
    const { rows, summedRows, barcodeRows } = await this.xlsx.parseUpload(file);
    /*
      A LAP "VONALKÓD" OSZLOPA (os-leltar-s4): a beírt kód hozzáadás, soha nem csere (acrobot 75490). A mennyiségek ELŐTT íródik, így
      a visszaadott tétellista már a felvett kódokat mutatja; ismételt feltöltésnél a már felvett kód semmit nem ír újra. Az ismeretlen
      cikkszámú sor kimarad: az már az ismeretlen sorok között szerepel.
    */
    const lineBySku = new Map(
      current.lines.map((line) => [line.sku.toLowerCase(), line]),
    );
    const barcodeOutcomes = await this.counts.addBarcodes({
      inventoryCountId: id,
      userId: actorUserId,
      via: "upload",
      requests: barcodeRows.flatMap((row) => {
        const line = lineBySku.get(row.sku.toLowerCase());
        return line
          ? [
              {
                lineId: line.id,
                variantId: line.variantId,
                sku: line.sku,
                raw: row.code,
                row: row.sourceRowNumber,
              },
            ]
          : [];
      }),
    });
    const { detail, unmatchedSkus, keptSkus } = await this.counts.markUploaded(
      id,
      rows.map((row) => ({
        sku: row.sku,
        countedQty: row.countedQty,
        ...(row.exportedQty !== undefined
          ? { exportedQty: row.exportedQty }
          : {}),
      })),
      actorUserId,
    );
    const rowBySku = new Map(rows.map((row) => [row.sku, row.sourceRowNumber]));
    return {
      detail,
      unmatchedRows: unmatchedSkus.map((sku) => ({
        sku,
        row: rowBySku.get(sku) ?? 0,
      })),
      keptRows: keptSkus.map((sku) => ({ sku, row: rowBySku.get(sku) ?? 0 })),
      // a SKU on several rows (two shelves) was summed (stock-take review point 8)
      summedRows,
      addedBarcodes: barcodeOutcomes.flatMap((result) =>
        result.outcome === "ADDED"
          ? [barcodeRowOf(result.request, result.code)]
          : [],
      ),
      rejectedBarcodes: [
        ...barcodeRows.flatMap((row) =>
          row.rejection
            ? [
                {
                  sku: row.sku,
                  row: row.sourceRowNumber,
                  code: row.code,
                  reason: row.rejection,
                },
              ]
            : [],
        ),
        ...barcodeOutcomes.flatMap((result) =>
          result.outcome === "REJECTED"
            ? [
                {
                  ...barcodeRowOf(result.request, result.code),
                  reason: result.reason,
                },
              ]
            : [],
        ),
      ],
    };
  }

  /**
   * A barcode scanned or typed on a line (os-leltar-s4): added to the line's variant, never replacing one (acrobot 75490). A code
   * the variant already has changes nothing; a wrong one is a 400, another variant's a 409 naming its SKU (the reader has
   * inventory.manage, so is staff).
   */
  async addLineBarcode(
    id: string,
    lineId: string,
    code: string,
    actorUserId: string,
  ): Promise<InventoryCountDetail> {
    const { status, line } = await this.requireLine(id, lineId);
    if (status === "DISCARDED") throw new ConflictException(DISCARDED_MESSAGE);
    if (status === "CORRECTED") {
      throw new ConflictException(
        "A leltár már le lett zárva, a tételeihez nem vehető fel vonalkód.",
      );
    }
    const [result] = await this.counts.addBarcodes({
      inventoryCountId: id,
      userId: actorUserId,
      via: "line",
      requests: [
        { lineId, variantId: line.variantId, sku: line.sku, raw: code },
      ],
    });
    if (result?.outcome === "REJECTED") {
      throw result.cause === "OWNED_BY_OTHER"
        ? new ConflictException(result.reason)
        : new BadRequestException(result.reason);
    }
    return this.requireCount(id);
  }

  /** How many countable variants the open count has no line for (stock-take review point 18); read only. */
  async missingLineCount(id: string): Promise<{ count: number }> {
    const current = await this.requireCount(id);
    if (!isOpenInventoryCount(current.status)) return { count: 0 };
    return { count: await this.counts.missingLineCount(id) };
  }

  /**
   * Adds the variants the open count has no line for, with their stock now and who added them when (stock-take review point 18,
   * acrobot 75670). Only on the button's click; a second click adds only what is still missing.
   */
  async addMissingLines(
    id: string,
    actorUserId: string,
  ): Promise<{ count: number; detail: InventoryCountDetail }> {
    const current = await this.requireCount(id);
    if (current.status === "DISCARDED")
      throw new ConflictException(DISCARDED_MESSAGE);
    if (current.status === "CORRECTED") {
      throw new ConflictException(
        "A leltár már le lett zárva, új tétel nem vehető fel.",
      );
    }
    const count = await this.counts.addMissingLines(id, actorUserId);
    return { count, detail: await this.requireCount(id) };
  }

  async updateLineCount(
    id: string,
    lineId: string,
    countedQty: number,
    actorUserId: string,
    /** an older page says neither */
    page: Omit<UpdateInventoryCountLineInput, "countedQty"> = {},
  ): Promise<InventoryCountDetail> {
    const { status } = await this.requireLine(id, lineId);
    if (status === "DISCARDED") throw new ConflictException(DISCARDED_MESSAGE);
    if (status === "CORRECTED") {
      throw new ConflictException(
        "A leltár már le lett zárva, a mennyiségek nem módosíthatók.",
      );
    }
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      throw new BadRequestException("A leltározott mennyiség érvénytelen.");
    }
    // a barcode scanned into the field, from a page opened before the page itself refused it
    const refusal = stockQuantityRefusal(countedQty);
    if (refusal) throw new BadRequestException(refusal);
    return this.counts.updateLineCount(
      id,
      lineId,
      String(countedQty),
      actorUserId,
      page,
    );
  }

  /**
   * What a close now would do: how many stocked lines it would turn to zero (card ffe35453), the suspiciously large numbers, and the
   * lines whose stock moved since the count started (acrobot 88688); read only.
   */
  async closePreview(id: string): Promise<InventoryCountClosePreview> {
    const current = await this.requireCount(id);
    if (!isOpenInventoryCount(current.status))
      return { zeroedLines: 0, suspiciousLines: [], movedLines: [] };
    return {
      zeroedLines: await this.counts.zeroedLineCount(id, current.warehouseId),
      suspiciousLines: suspiciousLinesOf(current.lines),
      movedLines: await this.counts.movedLines(current),
    };
  }

  // A tényleges készletkönyvelés (StockMovement/StockItem/UnasStockSyncOutbox)
  // teljes egészében a repository egyetlen tranzakciójában, a közös
  // postInventoryMovement-en keresztül történik - lásd
  // inventory-count.repository.ts applyCorrection(). A UNAS-push innentől
  // MINDIG a háttér-worker feladata (lásd
  // unas-stock-sync-outbox.{service,scheduler}.ts), nem ez a szolgáltatás -
  // ezért ennek már nincs szüksége UnasApiClient/UnasAuthService
  // függőségre.
  async applyCorrection(
    id: string,
    actorUserId: string,
    confirmedZeroedLines = 0,
    confirmedSuspicious: readonly string[] = [],
    confirmedMoved: readonly string[] = [],
  ): Promise<InventoryCountApplyResult> {
    const current = await this.requireCount(id);
    // a count recorded line by line in the UI, with no sheet uploaded, closes too (os-leltar-s1): the guard is that every line is
    // counted, not how the numbers got in
    if (current.status === "DISCARDED")
      throw new ConflictException(DISCARDED_MESSAGE);
    if (current.status === "CORRECTED") {
      throw new ConflictException("A leltár korrekciója már megtörtént.");
    }
    if (current.lines.some((line) => line.countedQty === null)) {
      throw new BadRequestException(
        "Minden termékhez meg kell adni a leltározott mennyiséget a korrekció indítása előtt.",
      );
    }

    return this.counts.applyCorrection(
      id,
      actorUserId,
      confirmedZeroedLines,
      confirmedSuspicious,
      confirmedMoved,
    );
  }

  /** The count's status and the line, the light way (stock-take review point 11); the same 404s as the full load gave. */
  private async requireLine(id: string, lineId: string) {
    const state = await this.counts.lineState(id, lineId);
    if (!state) throw new NotFoundException("A leltár nem található.");
    if (!state.line)
      throw new NotFoundException("A leltár tétel nem található.");
    return { status: state.status, line: state.line };
  }

  /**
   * LELTÁR ELVETÉSE = TÖRLÉSE (acrobot 75691, majd Balázs 2026-12-17 09:24 UTC, acrobot 75930): a nyitott leltár a tételeivel együtt
   * törlődik, és eltűnik a listából; a készlethez és a mozgásokhoz nem nyúl (nyitott leltár még nem írt ilyet), egy auditsor marad
   * róla. Csak nyitott leltárt; a lezárt és a régi, elvetett állapotú 409.
   */
  async discard(
    id: string,
    actorUserId: string,
  ): Promise<{ deleted: true; countNumber: string }> {
    const current = await this.requireCount(id);
    if (current.status === "CORRECTED")
      throw new ConflictException(
        "Lezárt leltár nem vethető el: a korrekciója már lekönyvelődött.",
      );
    if (current.status === "DISCARDED")
      throw new ConflictException("A leltár már el van vetve.");
    const countNumber = await this.counts.discard(id, actorUserId);
    if (!countNumber)
      throw new ConflictException(
        "A leltárt közben lezárták vagy elvetették; frissítsd a lapot.",
      );
    return { deleted: true, countNumber };
  }

  private async requireCount(id: string) {
    const count = await this.counts.findById(id);
    if (!count) throw new NotFoundException("A leltár nem található.");
    return count;
  }
}
