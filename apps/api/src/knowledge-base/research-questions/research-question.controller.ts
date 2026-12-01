import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import { ResearchQuestionService } from "./research-question.service.js";

/**
 * A KUTATÁSI KÉRDÉSEK (kártya 77f91576, R1). A felvétel és az indítás a felderítés joga (`knowledge.research.run`), mert felderítést
 * indít; a lista az Áttekintőé (`knowledge.view`).
 */
@Controller("knowledge-base/research-questions")
export class ResearchQuestionController {
  constructor(private readonly questions: ResearchQuestionService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_RESEARCH_RUN)
  create(
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.questions.create(body, user);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_VIEW)
  list() {
    return this.questions.list();
  }

  @Post(":id/discovery-runs")
  @RequirePermissions(PERMISSIONS.KNOWLEDGE_RESEARCH_RUN)
  startDiscovery(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.questions.startDiscovery(id, user);
  }
}
