import { Inject, Injectable, Optional } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { lockStoreCategoryTree } from "../../products/store-category/store-category-tree-lock.js";

import {
  MEDUSA_CATEGORY_REFERENCE,
  MEDUSA_STORE_CATEGORY_REFERENCE,
} from "./medusa-category.policy.js";

/**
 * A KATEGORIA-AZONOSSAG helye az Acropora OS es a Medusa kozott.
 *
 * Ugyanaz a szerkezet, mint a termekeknel (`MedusaProductLinkRepository`), es
 * ugyanaz, amit a UNAS import hasznal kategoriakra a masik rendszer fele: az
 * `ExternalReference` tabla ket egyedi kulcsa vedi MINDKET iranyt --
 * `[system, entityType, externalId]` es `[system, entityType, entityId]`.
 *
 * MIERT KELL EGYALTALAN, HOLOTT A MEDUSA IS HORDOZZA A MI AZONOSITONKAT. Mert
 * a ket iranyban MASRA kerdezunk. A betoltes megismetelhetosegehez a MEDUSABAN
 * keressuk a mi azonositonkat; a termek-vetiteshez viszont NALUNK kell
 * megtalalni a Medusa-azonositot, egy kategoria-azonositobol kiindulva. Ha
 * csak a Medusa oldal allna, minden vetites-futasnak vegig kellene kerdeznie a
 * teljes kategoria-listat.
 *
 * AMIT EZ A GARANCIA NEM FED LE, ugyanaz, mint a termekeknel: a LEKEPEZEST
 * vedi, nem a Medusa sort. Ket parhuzamos futas, ami nem talal lekepezest,
 * mindketto letrehozhat a Medusaban, es a kulcs csak a masodik lekepezes-irast
 * utasitja el -- akkorra viszont mar ket kategoria all. A betoltes verseneet
 * nem ez zarja ki, hanem az, hogy egyszerre egy iro fut.
 */

/**
 * A KERESESI KULCS A KOZOS KONSTANSBOL JON, NEM SAJAT LITERALBOL.
 *
 * Nautilus kerese, es az indok szerkezeti: a kulcs ket mezoje nem egyformán
 * vedett. A `system` a sema `ExternalSystem` ENUMJA, tehat egy elgepeles
 * forditasi hiba. Az `entityType` szabad `String` -- ott semmi nem szol, ha a
 * betoltes es a vetites ket irasmodot hasznal. Ha a ket vegunk elcsuszna, SEMMI
 * nem hibazna: en irnam a sorokat, o nem talalna oket, es minden termek
 * kategoria nelkul vetulne.
 */

export interface MedusaCategoryLink {
  /** Az Acropora OS `Category.id` erteke. */
  categoryId: string;
  /** A Medusa `product_category.id` erteke. */
  medusaCategoryId: string;
  lastSyncedAt: Date | null;
}

/** Ugyanarra a kategoriara MAS Medusa-azonosito all mar, vagy forditva. */
export class MedusaCategoryLinkConflictError extends Error {
  constructor(
    readonly categoryId: string,
    readonly medusaCategoryId: string,
    readonly existing: MedusaCategoryLink,
  ) {
    super("MEDUSA_CATEGORY_LINK_CONFLICT");
  }
}

interface ExternalReferenceRow {
  entityId: string;
  externalId: string;
  lastSyncedAt: Date | null;
}

export interface MedusaCategoryLinkDatabase {
  externalReference: {
    findUnique(args: unknown): Promise<ExternalReferenceRow | null>;
    findMany(args: unknown): Promise<ExternalReferenceRow[]>;
    create(args: unknown): Promise<ExternalReferenceRow>;
    update(args: unknown): Promise<ExternalReferenceRow>;
  };
}

export const MEDUSA_CATEGORY_LINK_DATABASE = Symbol(
  "MEDUSA_CATEGORY_LINK_DATABASE",
);

function toLink(row: ExternalReferenceRow): MedusaCategoryLink {
  return {
    categoryId: row.entityId,
    medusaCategoryId: row.externalId,
    lastSyncedAt: row.lastSyncedAt,
  };
}

@Injectable()
export class MedusaCategoryLinkRepository {
  protected readonly database: MedusaCategoryLinkDatabase;
  /** Which tree's links: the UNAS tree here, the Acropora tree in the subclass. */
  protected readonly reference: {
    system: string;
    entityType: string;
  } = MEDUSA_CATEGORY_REFERENCE;

  constructor(
    @Optional()
    @Inject(MEDUSA_CATEGORY_LINK_DATABASE)
    database?: MedusaCategoryLinkDatabase,
  ) {
    this.database =
      database ?? (prisma as unknown as MedusaCategoryLinkDatabase);
  }

  /**
   * MINDEN lekepezes-sor, egyben.
   *
   * A betoltes terve az EGESZ halmazt kapja, nem soronkent kerdez: 219
   * kategorianal a soronkenti kerdes 219 kor lenne, es a terv ugyis az egeszet
   * nezi vegig. Ez nem gyorsitasi finomsag -- a terv ot allapota csak akkor
   * dontheto el, ha a ket oldal TELJES kepe egyszerre all rendelkezesre.
   */
  async all(): Promise<MedusaCategoryLink[]> {
    const rows = await this.database.externalReference.findMany({
      where: {
        system: this.reference.system,
        entityType: this.reference.entityType,
      },
    });
    return rows.map(toLink);
  }

  async findByCategoryId(
    categoryId: string,
  ): Promise<MedusaCategoryLink | null> {
    const row = await this.database.externalReference.findUnique({
      where: {
        system_entityType_entityId: {
          system: this.reference.system,
          entityType: this.reference.entityType,
          entityId: categoryId,
        },
      },
    });
    return row ? toLink(row) : null;
  }

  async findByMedusaCategoryId(
    medusaCategoryId: string,
  ): Promise<MedusaCategoryLink | null> {
    const row = await this.database.externalReference.findUnique({
      where: {
        system_entityType_externalId: {
          system: this.reference.system,
          entityType: this.reference.entityType,
          externalId: medusaCategoryId,
        },
      },
    });
    return row ? toLink(row) : null;
  }

  /**
   * Rogziti vagy megerositi a lekepezest.
   *
   * Idempotens ugyanarra a parra: csak a `lastSyncedAt` frissul. AMI VISZONT
   * HIBA, ES HANGOSAN: ha ugyanahhoz a kategoriahoz MAS Medusa-azonosito all
   * mar, vagy ugyanahhoz a Medusa-azonositohoz mas kategoria. Ilyenkor NEM
   * irjuk felul -- a hivo tudja, honnan jott az utkozo ertek, a tarolo nem.
   */
  async link(
    categoryId: string,
    medusaCategoryId: string,
    syncedAt: Date,
  ): Promise<MedusaCategoryLink> {
    const [byCategory, byMedusa] = await Promise.all([
      this.findByCategoryId(categoryId),
      this.findByMedusaCategoryId(medusaCategoryId),
    ]);

    for (const existing of [byCategory, byMedusa]) {
      if (
        existing &&
        (existing.categoryId !== categoryId ||
          existing.medusaCategoryId !== medusaCategoryId)
      )
        throw new MedusaCategoryLinkConflictError(
          categoryId,
          medusaCategoryId,
          existing,
        );
    }

    if (byCategory)
      return toLink(
        await this.database.externalReference.update({
          where: {
            system_entityType_entityId: {
              system: this.reference.system,
              entityType: this.reference.entityType,
              entityId: categoryId,
            },
          },
          data: { lastSyncedAt: syncedAt },
        }),
      );

    return toLink(
      await this.database.externalReference.create({
        data: {
          system: this.reference.system,
          entityType: this.reference.entityType,
          entityId: categoryId,
          externalId: medusaCategoryId,
          lastSyncedAt: syncedAt,
        },
      }),
    );
  }

  /**
   * A TERV `staleMapping` AGA: a sor egy MAR NEM LETEZO Medusa-azonositora
   * mutat, es ujra letrehozott kategoriara kell atirni.
   *
   * KULON METODUS, ES EZ NEM STILUS. A `link` szandekosan MEGTAGADJA a
   * felulirast, mert ott nem tudni, melyik ertek a helyes. Itt viszont a terv
   * MERTE, hogy a regi azonosito nem all a Medusa kategoriai kozott -- nincs
   * mit arvan hagyni. Ha ez a `link`-en belul, egy jelzovel menne, akkor a
   * hivo egy `force: true` ertekkel barmikor kikapcsolhatna a vedelmet; igy
   * viszont a hivas NEVE mondja meg, milyen meresre hivatkozva ir felul.
   */
  async relink(
    categoryId: string,
    medusaCategoryId: string,
    syncedAt: Date,
  ): Promise<MedusaCategoryLink> {
    return toLink(
      await this.database.externalReference.update({
        where: {
          system_entityType_entityId: {
            system: this.reference.system,
            entityType: this.reference.entityType,
            entityId: categoryId,
          },
        },
        data: { externalId: medusaCategoryId, lastSyncedAt: syncedAt },
      }),
    );
  }
}

/**
 * THE ACROPORA TREE'S LINKS (SEO P0 PR 10b): `MEDUSA/StoreCategory`, apart
 * from the UNAS tree's `MEDUSA/Category`. Two trees, two link sets: an id from
 * one never resolves in the other, and neither run can overwrite the other's.
 */
@Injectable()
export class MedusaStoreCategoryLinkRepository extends MedusaCategoryLinkRepository {
  protected override readonly reference = MEDUSA_STORE_CATEGORY_REFERENCE;

  /**
   * THE LINK, UNDER THE STORE TREE'S WRITE LOCK (barracuda, #3479 review 71746; card adf9ee85).
   *
   * The manager's delete refuses a category that has this link (`PROJECTED`), and reads it under the same lock. Without the
   * lock here the projection could create the Medusa category, the delete could see no link yet and remove our row, and the
   * link would then be written for a row that is gone, leaving an active category in the shop. So the write is a short
   * transaction: the lock, our row still there, then the link. The Medusa call stays OUTSIDE it, so the lock is never held
   * across the network. `false` means our row was deleted in between and nothing was written: the caller switches the Medusa
   * category off.
   */
  async linkUnderTreeLock(
    kind: "link" | "relink",
    categoryId: string,
    medusaCategoryId: string,
    syncedAt: Date,
  ): Promise<boolean> {
    const database = this.database as unknown as StoreCategoryLinkTxDatabase;
    return database.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      const row = await tx.storeCategory.findUnique({
        where: { id: categoryId },
        select: { id: true },
      });
      if (!row) return false;
      const inTx = new MedusaStoreCategoryLinkRepository(tx);
      if (kind === "link")
        await inTx.link(categoryId, medusaCategoryId, syncedAt);
      else await inTx.relink(categoryId, medusaCategoryId, syncedAt);
      return true;
    });
  }

  /**
   * THE PLAN'S `adopt` BRANCH, THE DATABASE HALF, FIRST (card adf9ee85; barracuda, #3486 review). Under the tree lock: our row still
   * exists, and OUR link row for the shop category names a row of ours that is gone (or already names our row: a take-over whose shop
   * write failed last time). Then the link row moves to our row and the answer is `claimed`; only then does the run write our id into
   * the shop category. The link row is the proof the category was ours: a holder with no link row of ours, one linked to a row that
   * still exists, or our row linked to another shop category is `refused`, and the shop category is not touched at all. `gone`: our
   * row was deleted meanwhile, nothing written.
   */
  async claimOrphanUnderTreeLock(
    categoryId: string,
    medusaCategoryId: string,
    syncedAt: Date,
  ): Promise<"claimed" | "refused" | "gone"> {
    const database = this.database as unknown as StoreCategoryLinkTxDatabase;
    return database.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      const exists = async (id: string) =>
        (await tx.storeCategory.findUnique({
          where: { id },
          select: { id: true },
        })) !== null;
      if (!(await exists(categoryId))) return "gone";
      return new MedusaStoreCategoryLinkRepository(tx).claimOrphan(
        categoryId,
        medusaCategoryId,
        syncedAt,
        exists,
      );
    });
  }

  /** The rule of `claimOrphanUnderTreeLock` on its own, for the transaction's repository (and the unit test). */
  async claimOrphan(
    categoryId: string,
    medusaCategoryId: string,
    syncedAt: Date,
    rowExists: (id: string) => Promise<boolean>,
  ): Promise<"claimed" | "refused"> {
    const [byCategory, byMedusa] = await Promise.all([
      this.findByCategoryId(categoryId),
      this.findByMedusaCategoryId(medusaCategoryId),
    ]);
    if (!byMedusa) return "refused";
    if (byCategory && byCategory.medusaCategoryId !== medusaCategoryId)
      return "refused";
    if (byMedusa.categoryId !== categoryId) {
      if (await rowExists(byMedusa.categoryId)) return "refused";
    }
    await this.database.externalReference.update({
      where: {
        system_entityType_externalId: {
          system: this.reference.system,
          entityType: this.reference.entityType,
          externalId: medusaCategoryId,
        },
      },
      data: { entityId: categoryId, lastSyncedAt: syncedAt },
    });
    return "claimed";
  }
}

type StoreCategoryLinkTx = MedusaCategoryLinkDatabase & {
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
  storeCategory: {
    findUnique(args: {
      where: { id: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
};

interface StoreCategoryLinkTxDatabase {
  $transaction<T>(fn: (tx: StoreCategoryLinkTx) => Promise<T>): Promise<T>;
}
