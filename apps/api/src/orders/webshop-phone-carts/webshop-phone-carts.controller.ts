import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  PhoneCartContactDto,
  PhoneCartCreateDto,
  PhoneCartItemDto,
  PhoneCartLineDto,
} from "./webshop-phone-carts.dto.js";
import { WebshopPhoneCartsService } from "./webshop-phone-carts.service.js";

/** Telephone orders (card 551c792e). The one who did it always comes from the signed-in user, never from the request's body. */
@Controller("webshop-phone-carts")
@RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
export class WebshopPhoneCartsController {
  constructor(private readonly carts: WebshopPhoneCartsService) {}

  @Get()
  list() {
    return this.carts.list();
  }

  // these three stand before `:id`, so that it does not take their names for a cart
  @Get("ready")
  ready() {
    return this.carts.ready();
  }

  @Get("customers")
  customers(@Query("q") q = "") {
    return this.carts.searchCustomers(q);
  }

  @Get("variants")
  variants(@Query("q") q = "") {
    return this.carts.searchVariants(q);
  }

  @Get(":id")
  get(@Param("id") id: string) {
    return this.carts.get(id);
  }

  @Post()
  create(
    @Body() body: PhoneCartCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carts.create(body, user);
  }

  @Post(":id/lines")
  @HttpCode(200)
  addItem(
    @Param("id") id: string,
    @Body() body: PhoneCartItemDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carts.addItem(id, body, user);
  }

  @Put(":id/lines/:lineId")
  setLine(
    @Param("id") id: string,
    @Param("lineId") lineId: string,
    @Body() body: PhoneCartLineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carts.setLine(id, lineId, body.quantity, user);
  }

  @Put(":id/contact")
  changeContact(
    @Param("id") id: string,
    @Body() body: PhoneCartContactDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.carts.changeContact(id, body, user);
  }

  @Post(":id/link")
  @HttpCode(200)
  sendLink(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.carts.sendLink(id, user);
  }
}
