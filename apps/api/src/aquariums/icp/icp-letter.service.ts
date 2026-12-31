import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import {
  hasAllPermissions,
  PERMISSIONS,
  type AuthenticatedUser,
  type IcpLetterView,
} from "@acropora/types";

import { partnerScopeOf } from "../../auth/partner-scope.util.js";
import { requireInternalWriter } from "../../worksheets/worksheet-internal-write.js";
import { AquariumsService } from "../aquariums.service.js";
import {
  LAB_LETTER_AI_CLIENT,
  type LabLetterAiClient,
} from "./lab-letter.ai-client.js";
import { maskLetter } from "./lab-letter-mask.js";

export const ICP_LETTER_SELECT = {
  text: true,
  aiInput: true,
  draftText: true,
  approvedText: true,
  approvedAt: true,
  updatedAt: true,
  approvedBy: { select: { displayName: true } },
} satisfies Prisma.IcpLabLetterSelect;

export type IcpLetterRow = Prisma.IcpLabLetterGetPayload<{
  select: typeof ICP_LETTER_SELECT;
}>;

/**
 * WHAT A CALLER GETS OF THE LETTER. The draft, the model's input and the approver's name never leave the staff side: anyone else gets the English letter
 * and, once a person approved one, the Hungarian summary. A ReefClub aquarium takes no write, so nothing can be edited there.
 */
export function icpLetterView(
  row: IcpLetterRow,
  user: AuthenticatedUser,
  aquarium: { ownerAccountId: string | null },
): IcpLetterView {
  const internal = partnerScopeOf(user).kind === "internal";
  return {
    original: row.text,
    approvedText: row.approvedText,
    // a colleague's name is not the outside viewer's business
    approvedByName: internal ? (row.approvedBy?.displayName ?? null) : null,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    staff: internal
      ? {
          draftText: row.draftText,
          aiInput: row.aiInput,
          updatedAt: row.updatedAt.toISOString(),
          canEdit:
            aquarium.ownerAccountId === null &&
            hasAllPermissions(user, [PERMISSIONS.AQUARIUMS_MANAGE]),
        }
      : null,
  };
}

/**
 * THE HUNGARIAN SUMMARY OF THE LABORATORY'S LETTER (card d9f9761f), the way of the measurement recommendation: asked from the AI by
 * a colleague, edited by a colleague, and shown outside only what a colleague approved. The model is given the masked letter alone.
 */
@Injectable()
export class IcpLetterService {
  constructor(
    private readonly aquariums: AquariumsService,
    @Inject(LAB_LETTER_AI_CLIENT) private readonly ai: LabLetterAiClient,
  ) {}

  async request(
    reportId: string,
    user: AuthenticatedUser,
  ): Promise<IcpLetterView> {
    const { row, aquarium } = await this.writableLetter(
      reportId,
      user,
      "Vázlat kérése",
    );
    const names = await prisma.aquarium.findUniqueOrThrow({
      where: { id: aquarium.id },
      select: {
        name: true,
        customer: { select: { displayName: true, companyName: true } },
      },
    });
    const aiInput = maskLetter(row.text, {
      people: [names.customer?.displayName, names.customer?.companyName],
      places: [names.name],
    });
    const answer = await this.ai.summarize(aiInput);
    // the letter read again while the model worked is another letter: its summary is not written
    const written = await prisma.icpLabLetter.updateMany({
      where: { reportId, text: row.text },
      data: {
        aiInput,
        aiDraft: answer.text,
        aiModel: answer.model,
        aiRequestedAt: new Date(),
        draftText: answer.text,
        requestedById: user.id,
      },
    });
    if (written.count !== 1) throw changed();
    return this.view(reportId, user);
  }

  async saveDraft(
    reportId: string,
    input: { text: string; expectedUpdatedAt: string },
    user: AuthenticatedUser,
  ): Promise<IcpLetterView> {
    await this.writableLetter(reportId, user, "Az összefoglaló szerkesztése");
    const text = input.text.trim();
    if (!text) throw new BadRequestException("Az összefoglaló nem lehet üres.");
    await this.write(reportId, input.expectedUpdatedAt, { draftText: text });
    return this.view(reportId, user);
  }

  async approve(
    reportId: string,
    input: { expectedUpdatedAt: string },
    user: AuthenticatedUser,
  ): Promise<IcpLetterView> {
    const { row, aquarium } = await this.writableLetter(
      reportId,
      user,
      "Az összefoglaló jóváhagyása",
    );
    const text = row.draftText?.trim();
    if (!text)
      throw new BadRequestException("Nincs vázlat, amit jóvá lehetne hagyni.");
    await this.write(reportId, input.expectedUpdatedAt, {
      approvedText: text,
      approvedById: user.id,
      approvedAt: new Date(),
    });
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: "aquarium.icp-lab-letter.approved",
        entityType: "IcpReport",
        entityId: reportId,
        metadata: { aquariumId: aquarium.id },
      },
    });
    return this.view(reportId, user);
  }

  /** The letter of a report whose aquarium the caller may WRITE; one 404 for every way it is not there. */
  private async writableLetter(
    reportId: string,
    user: AuthenticatedUser,
    action: string,
  ) {
    requireInternalWriter(user, action);
    const report = await prisma.icpReport.findUnique({
      where: { id: reportId },
      select: { aquariumId: true, letter: { select: ICP_LETTER_SELECT } },
    });
    if (!report?.aquariumId || !report.letter)
      throw new NotFoundException("Ehhez a jelentéshez nincs labor-levél.");
    const aquarium = await this.aquariums.writable(report.aquariumId, user);
    return { row: report.letter, aquarium };
  }

  private async write(
    reportId: string,
    expectedUpdatedAt: string,
    data: Prisma.IcpLabLetterUncheckedUpdateManyInput,
  ): Promise<void> {
    const written = await prisma.icpLabLetter.updateMany({
      where: { reportId, updatedAt: new Date(expectedUpdatedAt) },
      data,
    });
    if (written.count !== 1) throw changed();
  }

  private async view(
    reportId: string,
    user: AuthenticatedUser,
  ): Promise<IcpLetterView> {
    const row = await prisma.icpLabLetter.findUniqueOrThrow({
      where: { reportId },
      select: ICP_LETTER_SELECT,
    });
    // a writable aquarium is never a ReefClub one
    return icpLetterView(row, user, { ownerAccountId: null });
  }
}

const changed = () =>
  new ConflictException(
    "Az összefoglaló közben megváltozott. Töltsd újra, és próbáld újra.",
  );
