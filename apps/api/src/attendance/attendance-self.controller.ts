import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
  Query,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { AttendanceService } from "./attendance.service.js";
import {
  AttendanceDayRangeQueryDto,
  AttendanceSheetQueryDto,
  SaveAttendanceDayNoteDto,
  SaveOwnAttendanceDayDto,
} from "./dto/attendance.dto.js";

/**
 * THE EMPLOYEE'S OWN SHEET (os-jelenleti-iv, S3; t-20261201-jelenleti-sajat-nap): read it, write and correct the own days
 * (other times, sick, leave, day off; back to the past and ahead) and their notes, until the month is printed for signature.
 * No right is asked, like the account's own settings: every route acts on the signed-in user only, and the service refuses
 * a partner or machine account (no sheet), a sick day ahead, a month printed for signature, and a day an admin marked.
 */
@Controller("attendance/me")
export class AttendanceSelfController {
  constructor(private readonly service: AttendanceService) {}

  @Get("sheet")
  sheet(
    @Query() query: AttendanceSheetQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.sheet(user.id, query.month, new Date());
  }

  /**
   * The own entries of a range, as stored: the sheet shows a later day empty (filled up to today only), so the editor reads
   * a planned day's other times from here instead of having them typed again.
   */
  @Get("days")
  days(
    @Query() query: AttendanceDayRangeQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.days(user.id, query.from, query.to);
  }

  @Put("days/:date")
  markDay(
    @Param("date") date: string,
    @Body() input: SaveOwnAttendanceDayDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.saveOwnDay(user.id, date, input, new Date());
  }

  @Delete("days/:date")
  @HttpCode(204)
  clearDay(
    @Param("date") date: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.clearOwnDay(user.id, date, new Date());
  }

  @Put("days/:date/note")
  saveDayNote(
    @Param("date") date: string,
    @Body() input: SaveAttendanceDayNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.saveOwnDayNote(user.id, date, input.note);
  }

  @Delete("days/:date/note")
  @HttpCode(204)
  clearDayNote(
    @Param("date") date: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.clearOwnDayNote(user.id, date);
  }
}
