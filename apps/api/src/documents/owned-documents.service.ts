import { randomUUID } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Prisma } from "@acropora/database";
import type { OwnedDocumentSummary } from "@acropora/types";

import {
  discardStoredDocument,
  DocumentOverQuota,
  DocumentRejected,
  prepareDocument,
} from "./document-intake.js";
import { sumDocumentBytesInUse } from "./document-bytes-in-use.js";
import { normalizeDocumentCaption } from "./document-caption.js";
import { thumbnailResponse, wantsThumbnail } from "./document-thumbnail.js";
import { assertStorageKeyMatches } from "../service-assets/document-store/document-storage-key.js";
import {
  documentUnavailableMessage,
  type DocumentKey,
  type DocumentStore,
} from "../service-assets/document-store/document-store.js";
import { DOCUMENT_STORE } from "../service-assets/document-store/document-store.provider.js";
import {
  OwnedDocumentsRepository,
  type OwnedDocumentOwner,
} from "./owned-documents.repository.js";

/**
 * THE STORE'S OWN DOCUMENTS, FOR ANY OWNER (task t-20261204-dokumodell-tar, step 2, the shared layer).
 *
 * The owner's module (aquarium, partner, supplier) has its own thin controller with its own permission decorators, checks
 * that the owner exists and that the caller may see it, and then calls this service with `{ ownerType, ownerId }`. Everything
 * else is here once: the upload rules (type, quota, thumbnail, inline or volume, all through `prepareDocument`), the list, the
 * download, the caption, a second owner, and the last unlink.
 *
 * THE VOLUME KEY DOES NOT NAME AN OWNER: `{ owner: "document", ownerId: <id>, documentId: <id> }`. An own document can belong to
 * several owners, and a key under one of them would be wrong as soon as it gains a second, or loses the first.
 */
/**
 * WHETHER THE VOLUME IS ON, WHEN SOMEONE OTHER THAN THE ENVIRONMENT DECIDES. Production does not provide it (the intake reads
 * `DOCUMENT_STORE_ROOT`); the integration suite does, so it can measure the volume path without rewriting the global environment.
 */
export const OWNED_DOCUMENTS_STORE_ENABLED = Symbol(
  "OWNED_DOCUMENTS_STORE_ENABLED",
);

function storeKey(documentId: string): DocumentKey {
  return { owner: "document", ownerId: documentId, documentId };
}

@Injectable()
export class OwnedDocumentsService {
  private readonly logger = new Logger(OwnedDocumentsService.name);

  constructor(
    private readonly repository: OwnedDocumentsRepository,
    @Optional()
    @Inject(DOCUMENT_STORE)
    private readonly documentStore?: DocumentStore,
    @Optional()
    @Inject(OWNED_DOCUMENTS_STORE_ENABLED)
    private readonly storeEnabled?: boolean,
  ) {}

  async upload(
    owner: OwnedDocumentOwner,
    role: string,
    file: Express.Multer.File,
    actorUserId: string,
    caption?: string | null,
  ): Promise<OwnedDocumentSummary> {
    const felirat = normalizeDocumentCaption(caption);
    if (!this.documentStore)
      throw new ServiceUnavailableException(
        "A dokumentum-tároló nincs beállítva ebben a példányban.",
      );

    const documentId = randomUUID();
    let prepared;
    try {
      prepared = await prepareDocument(
        { ...storeKey(documentId), file },
        {
          store: this.documentStore,
          usedBytes: () => sumDocumentBytesInUse(),
          logger: this.logger,
          storeEnabled: this.storeEnabled,
        },
      );
    } catch (error) {
      if (error instanceof DocumentRejected)
        throw new BadRequestException(error.message);
      if (error instanceof DocumentOverQuota)
        throw new ConflictException(error.message);
      throw error;
    }

    const row = {
      ...prepared.common,
      role,
      caption: felirat,
      actorUserId,
    };
    if (prepared.placement === "database")
      return this.repository.create(owner, {
        ...row,
        content: prepared.content,
        storageKey: null,
      });

    try {
      return await this.repository.create(owner, {
        ...row,
        content: null,
        storageKey: prepared.storageKey,
      });
    } catch (error) {
      // the file is on the volume and the row did not make it: take the file back, the same as the original tables do
      await discardStoredDocument(storeKey(documentId), {
        store: this.documentStore,
      });
      throw error;
    }
  }

  list(owner: OwnedDocumentOwner): Promise<OwnedDocumentSummary[]> {
    return this.repository.list(owner);
  }

  listMany(
    ownerType: OwnedDocumentOwner["ownerType"],
    ownerIds: readonly string[],
  ): Promise<(OwnedDocumentSummary & { ownerId: string })[]> {
    return this.repository.listMany(ownerType, ownerIds);
  }

  async bytes(owner: OwnedDocumentOwner, documentId: string, variant?: string) {
    if (wantsThumbnail(variant)) {
      const small = await this.repository.thumbnail(owner, documentId);
      if (small) return thumbnailResponse(small);
    }
    const document = await this.repository.content(owner, documentId);
    if (!document) throw new NotFoundException("A dokumentum nem található.");
    if (document.content) return { ...document, bytes: document.content };
    if (!this.documentStore)
      throw new ServiceUnavailableException(
        "A dokumentum-tároló nincs beállítva ebben a példányban.",
      );
    if (!document.storageKey)
      throw new ServiceUnavailableException(
        "A dokumentumnak nincs tartalma egyik forrásban sem.",
      );
    const key = storeKey(documentId);
    assertStorageKeyMatches(document.storageKey, key);
    const bytes = await this.documentStore.get(key);
    if (!bytes)
      throw new ServiceUnavailableException(documentUnavailableMessage());
    return { ...document, bytes };
  }

  async setCaption(
    owner: OwnedDocumentOwner,
    documentId: string,
    caption: string | null | undefined,
  ): Promise<{ ok: true }> {
    const changed = await this.repository.setCaption(
      owner,
      documentId,
      normalizeDocumentCaption(caption),
    );
    if (changed === 0)
      throw new NotFoundException("A dokumentum nem található.");
    return { ok: true };
  }

  /** A second owner for an own document. The caller's module has checked that the caller may see BOTH owners. */
  async link(
    owner: OwnedDocumentOwner,
    documentId: string,
    role: string,
  ): Promise<{ linked: true }> {
    if (!(await this.repository.link(owner, documentId, role)))
      throw new NotFoundException("A dokumentum nem található.");
    return { linked: true };
  }

  async unlink(
    owner: OwnedDocumentOwner,
    documentId: string,
    inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<{ removed: true; documentDeleted: boolean }> {
    const result = await this.repository.unlink(
      owner,
      documentId,
      {},
      inTransaction,
    );
    if (!result.found)
      throw new NotFoundException("A dokumentum nem található.");
    /*
      THE FILE GOES AFTER THE COMMIT, AND ITS FAILURE IS NOT THE CALLER'S (barracuda 66312). The row is already gone, so from the
      caller's side the document is deleted. If the volume delete fails, the file stays as an orphan under `documents/`, and the
      store reconciliation (`store:reconcile`) lists it there: the `document` owner's rows are its input.
    */
    if (result.documentDeleted && result.storageKey && this.documentStore)
      await discardStoredDocument(storeKey(documentId), {
        store: this.documentStore,
      });
    return { removed: true, documentDeleted: result.documentDeleted };
  }
}
