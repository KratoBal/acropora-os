import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  ProductStoreCategories,
  ProductStoreCategoryAssignment,
  StoreCategoryOption,
} from "@acropora/types";
import { PRODUCT_STORE_CATEGORY_MAX } from "@acropora/types";

import { isPrismaErrorCode } from "../common/prisma-error.util.js";
import {
  ProductStoreCategoryRefused,
  ProductStoreCategoryRepository,
  type ProductStoreCategoryRefusal,
} from "./product-store-category.repository.js";

const MESSAGE: Record<ProductStoreCategoryRefusal, string> = {
  PRODUCT_NOT_FOUND: "A termék nem található.",
  NOT_LOCAL_PRODUCT:
    "A UNAS-ból átvett termék webshop-kategóriáit a betöltő parancs adja; itt csak az OS-ben felvett termékén állíthatók.",
  TOO_MANY: `Legfeljebb ${PRODUCT_STORE_CATEGORY_MAX} webshop-kategória adható egy termékhez.`,
  DUPLICATE: "Ugyanaz a kategória kétszer szerepel a listán.",
  NO_PRIMARY: "Jelöld ki az elsődleges kategóriát.",
  MANY_PRIMARY: "Csak egy kategória lehet az elsődleges.",
  UNKNOWN_CATEGORY: "Ilyen webshop-kategória nincs a kategóriafában.",
  INACTIVE_CATEGORY:
    "Az inaktív webshop-kategóriához nem rendelhető termék: a vevő nem látná.",
  SELLABLE_NEEDS_CATEGORY:
    "A vásárolható termék nem maradhat webshop-kategória nélkül. Előbb vedd le a Vásárolható jelölést, vagy válts másik kategóriára.",
};

@Injectable()
export class ProductStoreCategoryService {
  constructor(private readonly categories: ProductStoreCategoryRepository) {}

  options(): Promise<StoreCategoryOption[]> {
    return this.categories.options();
  }

  async get(productId: string): Promise<ProductStoreCategories> {
    const found = await this.categories.find(productId);
    if (!found) throw new NotFoundException(MESSAGE.PRODUCT_NOT_FOUND);
    return found;
  }

  async set(
    productId: string,
    assignments: readonly ProductStoreCategoryAssignment[],
    actorUserId: string,
  ): Promise<ProductStoreCategories> {
    try {
      return await this.categories.replace(productId, assignments, actorUserId);
    } catch (error) {
      // két mentés egyszerre: a Serializable tranzakció vesztese nem írt semmit, a mentés újra működik
      if (isPrismaErrorCode(error, "P2034"))
        throw new ConflictException(
          "Közben más is módosította a kategóriákat. Próbáld újra.",
        );
      if (!(error instanceof ProductStoreCategoryRefused)) throw error;
      if (error.refusal === "PRODUCT_NOT_FOUND")
        throw new NotFoundException(MESSAGE[error.refusal]);
      if (
        error.refusal === "NOT_LOCAL_PRODUCT" ||
        error.refusal === "SELLABLE_NEEDS_CATEGORY"
      )
        throw new ConflictException(MESSAGE[error.refusal]);
      throw new BadRequestException(MESSAGE[error.refusal]);
    }
  }
}
