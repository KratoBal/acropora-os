import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { MplDayClosesQueryDto } from "./dto/mpl-day-closes-query.dto.js";
import { MplDayClosesService } from "./mpl-day-closes.service.js";

/**
 * THE EARLIER MPL DAY CLOSES AND THEIR HANDOVER LISTS (card 0588e52b), read only; the close itself is `POST webshop-orders/mpl/day-close`.
 * Behind `orders.manage`, like the parcel label: a handover list names the recipients.
 */
@Controller("webshop-orders/mpl/day-closes")
export class MplDayClosesController {
  constructor(private readonly closes: MplDayClosesService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  list(@Query() query: MplDayClosesQueryDto) {
    return this.closes.list(query.page, query.pageSize);
  }

  @Get(":closeId/manifests/:manifestId")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  @Header("Cache-Control", "private, no-store")
  async manifest(
    @Param("closeId") closeId: string,
    @Param("manifestId") manifestId: string,
  ) {
    const file = await this.closes.manifest(closeId, manifestId);
    return new StreamableFile(file.bytes, {
      type: "application/pdf",
      length: file.bytes.length,
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    });
  }
}
