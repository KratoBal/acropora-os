import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  StoreCategoryAdminDetail,
  StoreCategoryAdminInput,
  StoreCategoryAdminNode,
} from "@acropora/types";

import {
  normalizeInput,
  slugForCreate,
  slugProblem,
} from "./store-category-admin-rules.js";
import {
  StoreCategoryAdminError,
  StoreCategoryAdminRepository,
  type StoreCategoryWrite,
} from "./store-category-admin.repository.js";
import { StoreCategoryProjectionTrigger } from "./store-category-projection.js";

/** The refusals in the editor's words; the code stays in the answer for the screen. */
const MESSAGES: Record<StoreCategoryAdminError["code"], string> = {
  NOT_FOUND: "A kategória nem található.",
  PARENT_NOT_FOUND: "A választott szülő kategória nem található.",
  CYCLE: "Egy kategória nem kerülhet a saját alkategóriája alá.",
  SLUG_TAKEN:
    "Ez a keresőbarát URL már egy másik kategóriáé (vagy korábban az volt).",
  STALE:
    "A kategóriát közben valaki más módosította. Töltsd újra az oldalt, és ismételd meg a mentést.",
  HAS_CHILDREN: "Csak üres kategória törölhető: ennek alkategóriái vannak.",
  HAS_PRODUCTS: "Csak üres kategória törölhető: ebben termékek vannak.",
  PROJECTED:
    "Ez a kategória már kint van a webshopban, ezért nem törölhető: kapcsold ki (nem publikus).",
  REORDER:
    "A sorrend nem a szülő összes alkategóriáját sorolja fel pontosan egyszer.",
  HAS_SELLABLE_PRODUCTS:
    "Ez a kategória nem kapcsolható ki: vásárolható termékek csak ebben állnak, kategória nélkül maradnának a webshopban. Tedd át őket másik kategóriába, utána kapcsold ki.",
};

/**
 * THE CATEGORY MANAGER (card adf9ee85, task os-kategoria-kezelo; Balázs 2026-12-13): create, edit, order and delete the Acropora store
 * category tree. The rules are `store-category-admin-rules.ts`; the writes and the checks that need other rows are the repository's,
 * inside one transaction each.
 */
@Injectable()
export class StoreCategoryAdminService {
  constructor(
    private readonly repository: StoreCategoryAdminRepository,
    /** After a stored create, save or reorder: the tree to the shop where this environment projects on save (slice 3b). */
    private readonly projection: StoreCategoryProjectionTrigger,
  ) {}

  tree(): Promise<StoreCategoryAdminNode[]> {
    return this.repository.tree();
  }

  async detail(id: string): Promise<StoreCategoryAdminDetail> {
    const row = await this.repository.detail(id);
    if (!row) throw new NotFoundException(MESSAGES.NOT_FOUND);
    return row;
  }

  async create(
    input: StoreCategoryAdminInput,
  ): Promise<StoreCategoryAdminDetail> {
    const data = normalizeInput(input);
    if (!data.name) throw new BadRequestException("A kategória neve kötelező.");
    const slug = slugForCreate(data.name, data.slug);
    this.assertSlugShape(slug);
    const created = await this.run(() =>
      this.repository.create({
        ...this.writable(data),
        name: data.name!,
        slug,
      }),
    );
    this.projection.request();
    return created;
  }

  async update(
    id: string,
    input: StoreCategoryAdminInput & { expectedUpdatedAt: string },
    actorId: string,
  ): Promise<StoreCategoryAdminDetail> {
    const { expectedUpdatedAt, ...rest } = input;
    const data = normalizeInput(rest);
    if (data.name !== undefined && !data.name)
      throw new BadRequestException("A kategória neve nem lehet üres.");
    if (data.slug !== undefined) this.assertSlugShape(data.slug);
    if (data.parentId === id) throw new BadRequestException(MESSAGES.CYCLE);
    const updated = await this.run(() =>
      this.repository.update(
        id,
        this.writable(data),
        expectedUpdatedAt,
        actorId,
      ),
    );
    this.projection.request();
    return updated;
  }

  async reorder(parentId: string | null, orderedIds: string[]): Promise<void> {
    await this.run(() => this.repository.reorder(parentId, orderedIds));
    this.projection.request();
  }

  // no projection: only a category that was never projected can be deleted (PROJECTED), so the shop holds nothing of it
  remove(id: string): Promise<void> {
    return this.run(() => this.repository.remove(id));
  }

  private assertSlugShape(slug: string) {
    const problem = slugProblem(slug);
    if (problem === "empty")
      throw new BadRequestException(
        "A keresőbarát URL nem lehet üres (a névből sem készíthető).",
      );
    if (problem === "shape")
      throw new BadRequestException(
        "A keresőbarát URL csak ékezet nélküli kisbetűt, számot és egyszeres kötőjelet tartalmazhat (például: led-lampak).",
      );
  }

  /** Only the columns the repository writes; `undefined` keys are dropped, so an update touches only what was sent. */
  private writable(data: StoreCategoryAdminInput): StoreCategoryWrite {
    const out: StoreCategoryWrite = {};
    for (const key of [
      "name",
      "slug",
      "parentId",
      "seoTitle",
      "metaDescription",
      "intro",
      "descriptionBottom",
      "imageUrl",
      "sortOrder",
      "isActive",
      "showInMenu",
      "showOnHomepage",
    ] as const)
      if (data[key] !== undefined)
        (out as Record<string, unknown>)[key] = data[key];
    return out;
  }

  /** A repository refusal becomes the right HTTP answer; anything else stays an error. */
  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof StoreCategoryAdminError)) throw error;
      const message = MESSAGES[error.code];
      if (error.code === "NOT_FOUND") throw new NotFoundException(message);
      // the products it would leave without a category are named in the message itself (the editor shows the message), and in `affected` for the screen (card 94f8e5d0)
      if (error.code === "HAS_SELLABLE_PRODUCTS" && error.affected) {
        const { count, sample } = error.affected;
        const names = sample
          .map((product) =>
            product.sku ? `${product.name} (${product.sku})` : product.name,
          )
          .join(", ");
        const more =
          count > sample.length ? ` és még ${count - sample.length}` : "";
        throw new ConflictException({
          message: `${message} Érintett (${count}): ${names}${more}.`,
          code: error.code,
          affected: error.affected,
        });
      }
      if (error.code === "PARENT_NOT_FOUND" || error.code === "REORDER")
        throw new BadRequestException({
          message,
          code: error.code,
          detail: error.detail,
        });
      throw new ConflictException({ message, code: error.code });
    }
  }
}
