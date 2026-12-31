import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  CreateStoreCategoryDto,
  ReorderStoreCategoriesDto,
  UpdateStoreCategoryDto,
} from "./dto/store-category-admin.dto.js";
import { StoreCategoryAdminService } from "./store-category-admin.service.js";

/**
 * THE CATEGORY MANAGER'S ROUTES (card adf9ee85): Webshop → Kategóriák. Reading is `products.view`, writing `products.manage`, as for
 * the brands. The options list the product page uses (`GET /store-categories`) stays where it is (`ProductStoreCategoryController`).
 */
@Controller("store-categories")
export class StoreCategoryAdminController {
  constructor(private readonly service: StoreCategoryAdminService) {}

  // Must stay before ":id": a literal segment has to win over the parameter route
  @Get("tree") @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW) tree() {
    return this.service.tree();
  }

  @Put("order")
  @RequirePermissions(PERMISSIONS.PRODUCTS_MANAGE)
  @HttpCode(204)
  async reorder(@Body() input: ReorderStoreCategoriesDto) {
    await this.service.reorder(input.parentId ?? null, input.orderedIds);
  }

  @Get(":id") @RequirePermissions(PERMISSIONS.PRODUCTS_VIEW) detail(
    @Param("id") id: string,
  ) {
    return this.service.detail(id);
  }

  @Post() @RequirePermissions(PERMISSIONS.PRODUCTS_MANAGE) create(
    @Body() input: CreateStoreCategoryDto,
  ) {
    return this.service.create(input);
  }

  @Patch(":id") @RequirePermissions(PERMISSIONS.PRODUCTS_MANAGE) update(
    @Param("id") id: string,
    @Body() input: UpdateStoreCategoryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, input, user.id);
  }

  @Delete(":id")
  @RequirePermissions(PERMISSIONS.PRODUCTS_MANAGE)
  @HttpCode(204)
  async remove(@Param("id") id: string) {
    await this.service.remove(id);
  }
}
