import { Body, Controller, Get, Param, Put } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { SetProductStoreCategoriesDto } from "./dto/set-product-store-categories.dto.js";
import { ProductStoreCategoryService } from "./product-store-category.service.js";

/** A webshop-kategóriafa a választóhoz, és az OS-ben felvett termék webshop-kategóriái (kártya 94f8e5d0, S2b). */
@Controller()
export class ProductStoreCategoryController {
  constructor(private readonly categories: ProductStoreCategoryService) {}

  @Get("store-categories")
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  options() {
    return this.categories.options();
  }

  @Get("products/:productId/store-categories")
  @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW)
  get(@Param("productId") productId: string) {
    return this.categories.get(productId);
  }

  @Put("products/:productId/store-categories")
  @RequirePermissions(PERMISSIONS.PRODUCTS_MANAGE)
  set(
    @Param("productId") productId: string,
    @Body() input: SetProductStoreCategoriesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.categories.set(productId, input.assignments, user.id);
  }
}
