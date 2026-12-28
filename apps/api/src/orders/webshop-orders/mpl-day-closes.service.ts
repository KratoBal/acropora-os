import { randomUUID } from "node:crypto";

import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { WebshopMplDayCloseListResponse } from "@acropora/types";

import type { MplDayClose } from "../../integrations/carriers/mpl-api.client.js";
import {
  assertStorageKeyMatches,
  storageKeyFor,
} from "../../service-assets/document-store/document-storage-key.js";
import {
  documentUnavailableMessage,
  type DocumentStore,
} from "../../service-assets/document-store/document-store.js";
import { DOCUMENT_STORE } from "../../service-assets/document-store/document-store.provider.js";
import { MplDayClosesRepository } from "./mpl-day-closes.repository.js";

const OWNER = "mpl-day-close" as const;

/** The day of the close in Budapest, for the file's name. */
const dayOf = (at: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(at);

/**
 * THE MPL DAY CLOSES, KEPT (card 0588e52b; acrobot 84908): when, who, the parcels with the Posta's indicative price, and the handover
 * list, which has to be shown at the post office. The Posta gives it once, so it is saved the moment it arrives.
 */
@Injectable()
export class MplDayClosesService {
  private readonly logger = new Logger(MplDayClosesService.name);

  constructor(
    private readonly repository: MplDayClosesRepository,
    @Inject(DOCUMENT_STORE) private readonly store: DocumentStore,
  ) {}

  /**
   * Saves a close that ALREADY HAPPENED at the Posta, so it never throws: what could not be saved comes back as a sentence for the page,
   * null when everything is in. The row goes first, without the store: which parcels are closed is known even if the lists' store is down.
   */
  async save(
    closed: MplDayClose,
    userId: string,
    closedAt: Date,
  ): Promise<string | null> {
    let dayCloseId: string;
    try {
      dayCloseId = await this.repository.create({
        closedAt,
        closedByUserId: userId,
        refused: closed.refused,
        manifestCount: closed.manifests.length,
        parcels: closed.parcels,
      });
    } catch (error) {
      this.logger.error(`MPL day close not saved: ${nameOf(error)}`);
      return "A zárás a Postánál megtörtént, de az OS-be nem került be: a korábbi zárások között nem lesz ott.";
    }
    let missing = 0;
    for (const [index, pdf] of closed.manifests.entries()) {
      const position = index + 1;
      const key = {
        owner: OWNER,
        ownerId: dayCloseId,
        documentId: randomUUID(),
      };
      try {
        await this.store.put(key, pdf);
        try {
          await this.repository.addManifest({
            id: key.documentId,
            dayCloseId,
            position,
            sizeBytes: pdf.length,
            storageKey: storageKeyFor(key),
          });
        } catch (error) {
          // no row points at the file: it must not stay behind
          await this.store.delete(key).catch(() => false);
          throw error;
        }
      } catch (error) {
        missing += 1;
        this.logger.error(
          `MPL day close ${dayCloseId}: handover list ${position} not saved: ${nameOf(error)}`,
        );
      }
    }
    return missing
      ? `A zárás bekerült az OS-be, de ${missing} feladójegyzék mentése nem sikerült.`
      : null;
  }

  async list(
    page: number,
    pageSize: number,
  ): Promise<WebshopMplDayCloseListResponse> {
    const { total, rows } = await this.repository.page(page, pageSize);
    return {
      items: rows.map((row) => ({
        id: row.id,
        closedAt: row.closedAt.toISOString(),
        closedBy: row.closedBy?.displayName ?? null,
        parcels: row.parcels.map((parcel) => ({
          trackingNumber: parcel.trackingNumber,
          price: parcel.priceHuf === null ? null : Number(parcel.priceHuf),
        })),
        refused: row.refused,
        manifests: row.manifests,
        manifestsMissing: Math.max(0, row.manifestCount - row.manifests.length),
      })),
      total,
      page,
      pageSize,
    };
  }

  async manifest(dayCloseId: string, manifestId: string) {
    const row = await this.repository.manifest(dayCloseId, manifestId);
    if (!row) throw new NotFoundException("A feladójegyzék nem található.");
    const key = { owner: OWNER, ownerId: dayCloseId, documentId: row.id };
    assertStorageKeyMatches(row.storageKey, key);
    const bytes = await this.store.get(key);
    if (!bytes)
      throw new ServiceUnavailableException(documentUnavailableMessage());
    return {
      fileName: `mpl-feladojegyzek-${dayOf(row.dayClose.closedAt)}-${row.position}.pdf`,
      bytes: Buffer.from(bytes),
    };
  }
}

/** Only the error's kind goes to the log: a database message may quote the row. */
const nameOf = (error: unknown) =>
  error instanceof Error ? error.name : "unknown";
