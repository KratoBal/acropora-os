import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { CustomersRepository } from "./customers.repository.js";
import { CustomerUnasPointsService } from "./customer-unas-points.service.js";
import { CustomersService } from "./customers.service.js";
import {
  CreateCustomerDto,
  CustomerListQueryDto,
  UpdateCustomerDto,
} from "./dto/customer.dto.js";

@Controller("customers")
export class CustomersController {
  constructor(
    private readonly service: CustomersService,
    private readonly repository: CustomersRepository,
    private readonly unasPoints: CustomerUnasPointsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  list(@Query() query: CustomerListQueryDto) {
    return this.service.list(query);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  detail(@Param("id") id: string) {
    return this.service.detail(id);
  }

  /** A vevő rendelései (kártya 5cb844bf), a legújabb elöl, az adatlapjuk útjával. */
  @Get(":id/orders")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW, PERMISSIONS.ORDERS_VIEW)
  async orders(@Param("id") id: string) {
    const found = await this.repository.orders(id);
    if (!found) throw new NotFoundException("Nincs ilyen vevő.");
    return found;
  }

  /** A vevő UNAS-pontegyenlegének frissítése egy vevőre (kártya 5cb844bf): olvas a UNAS-ból, a tükröt írja, a UNAS-ba nem. */
  @Post(":id/unas-points/refresh")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  refreshUnasPoints(@Param("id") id: string) {
    return this.unasPoints.refresh(id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  create(
    @Body() input: CreateCustomerDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(input, user.id);
  }

  @Patch(":id")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  update(
    @Param("id") id: string,
    @Body() input: UpdateCustomerDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, input, user.id);
  }
}
