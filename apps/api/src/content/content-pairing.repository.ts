import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";

import { reconcileSent } from "./content-sent-reconciliation.js";
import {
  POSSIBLE_OWN_STATES,
  type MirrorChannel,
  type MirrorInputState,
} from "./content-mirror.js";
import { lockContentItems } from "./content-row-lock.js";
import type { ContentState } from "./content-state.js";

/** A Facebook-poszt, amit egy saját tételhez kötünk: a javaslatból, vagy egy hívó pontos párjából. */
export interface PairedPost {
  channel: MirrorChannel;
  externalPostId: string;
  externalUrl: string | null;
  state: MirrorInputState;
  at: Date;
}

export type PairingOutcome = "paired" | "already_paired";

/**
 * A PÁROSÍTÁS ÍRÁSA (Tartalom menüpont, B alak, S2b; task tartalom-b-s2b). EGY tranzakcióban, a tétel soron zárolva (`content-row-lock.ts`).
 *
 * A PÁROSÍTÁST A `reconcileSent` ÁLLAPÍTJA MEG (a fejléce szerint a pár a hívótól jön, nem szöveg vagy dátum alapján keresett): itt a hívó vagy egy
 * EMBER (a javaslat megerősítése), vagy egy eszköz, ami a tartalom-azonosítót pontosan ismeri. A függvény megmondja, mit jelöl meg, és azt, hogy ami
 * már párosítva van, azt nem írja újra.
 *
 *   - A tétel SAJÁT legyen, azonosító nélkül (vagy pontosan ugyanezzel az azonosítóval: ismételt pontos páros = `already_paired`), és a három
 *     állapot egyikében (SENT, SCHEDULED, READY_TO_SEND).
 *   - A TÜKRÖZÖTT IKER (ugyanaz a poszt tükörsorként) előbb törlődik, mert az egyedi kulcs (csatorna, külső azonosító) különben megakadályozná az
 *     írást (barracuda #3254: a párosítás P2002-vel bukna). Csak MIRROR sort töröl.
 *   - A KIKÜLDÖTT poszt a READY_TO_SEND vagy SCHEDULED tételt SENT-be viszi (a naplóban), a hiányzó `sentAt`-ot a poszt idejével tölti. Az ÜTEMEZETT
 *     poszt az állapotot NEM változtatja, és soha nem indítja a mi gyújtózsinórunkat (`scheduleAnchoredAt` érintetlen).
 *   - A poszt minden javaslata törlődik (a poszt párosítva van).
 */
@Injectable()
export class ContentPairingRepository {
  /** Egy függő javaslat a tétel azonosítójával; más (elutasított, másik tétel) javaslat nincs. */
  suggestion(contentId: string, suggestionId: string) {
    return prisma.contentPairingSuggestion.findFirst({
      where: { id: suggestionId, contentId },
    });
  }

  /** "Ez másik poszt": a függő javaslat elutasított lesz. `false`, ha nem volt függő. */
  async dismiss(input: {
    contentId: string;
    suggestionId: string;
    actorUserId: string;
  }): Promise<boolean> {
    const result = await prisma.contentPairingSuggestion.updateMany({
      where: {
        id: input.suggestionId,
        contentId: input.contentId,
        status: "PENDING",
      },
      data: {
        status: "DISMISSED",
        decidedById: input.actorUserId,
        decidedAt: new Date(),
      },
    });
    return result.count === 1;
  }

  async pair(input: {
    contentId: string;
    post: PairedPost;
    /**
     * A megerősített javaslat azonosítója: ha meg van adva, a függő állapotát a TRANZAKCIÓN BELÜL, a tétel zárja alatt olvassuk újra (egy egyidejű
     * elutasítás és megerősítés közül így az nyer, amelyik a zárat előbb kapta, nem mindig a megerősítés; barracuda a #3255-ön).
     */
    suggestionId?: string;
    actorUserId: string;
    /** A napló és az audit sorába: "megerősítette" vagy "pontos azonosítóval". */
    how: string;
  }): Promise<PairingOutcome> {
    try {
      return await prisma.$transaction(async (tx) => {
        await lockContentItems(tx, [input.contentId]);
        const item = await tx.contentItem.findUnique({
          where: { id: input.contentId },
          select: {
            channel: true,
            origin: true,
            state: true,
            externalPostId: true,
            externalUrl: true,
            sentAt: true,
          },
        });
        if (!item) throw new NotFoundException("A tartalom nem található.");
        if (input.suggestionId !== undefined) {
          const still = await tx.contentPairingSuggestion.findFirst({
            where: {
              id: input.suggestionId,
              contentId: input.contentId,
              status: "PENDING",
            },
            select: { id: true },
          });
          if (!still)
            throw new ConflictException(
              "Erről a javaslatról már döntöttek, vagy nem található.",
            );
        }
        if (item.origin !== "OWN")
          throw new ConflictException(
            "Ehhez a tételhez nem lehet posztot kötni: ez a Facebookról tükrözött tétel.",
          );
        if (item.channel !== input.post.channel)
          throw new ConflictException(
            "A tétel és a poszt csatornája nem egyezik.",
          );
        if (item.externalPostId === input.post.externalPostId)
          return "already_paired" as const;
        if (item.externalPostId !== null)
          throw new ConflictException(
            "Ehhez a tételhez már egy másik Facebook-poszt tartozik.",
          );
        if (!(POSSIBLE_OWN_STATES as readonly string[]).includes(item.state))
          throw new ConflictException(
            "Ebben az állapotban a tételhez nem köthető Facebook-poszt.",
          );

        const reconciled = reconcileSent({
          posts: [
            {
              id: input.post.externalPostId,
              createdAt: input.post.at,
              ...(input.post.externalUrl
                ? { url: input.post.externalUrl }
                : {}),
            },
          ],
          complete: true,
          pairings: [
            { itemId: input.contentId, postId: input.post.externalPostId },
          ],
          known: [{ id: input.contentId, externalPostId: null }],
        });
        if (reconciled.kind !== "ready" || reconciled.toMarkSent.length !== 1)
          throw new ConflictException("A párosítás nem hajtható végre.");

        // a tükrözött iker előbb: az egyedi kulcs (csatorna, külső azonosító) különben ütközne
        await tx.contentItem.deleteMany({
          where: {
            channel: input.post.channel,
            externalPostId: input.post.externalPostId,
            origin: "MIRROR",
          },
        });

        const goesSent =
          input.post.state === "SENT" &&
          (item.state === "READY_TO_SEND" || item.state === "SCHEDULED");
        const written = await tx.contentItem.updateMany({
          where: {
            id: input.contentId,
            origin: "OWN",
            externalPostId: null,
            state: item.state,
          },
          data: {
            externalPostId: input.post.externalPostId,
            ...(item.externalUrl === null && input.post.externalUrl
              ? { externalUrl: input.post.externalUrl }
              : {}),
            ...(input.post.state === "SENT" && item.sentAt === null
              ? { sentAt: input.post.at }
              : {}),
            ...(goesSent ? { state: "SENT" as ContentState } : {}),
          },
        });
        if (written.count !== 1)
          throw new ConflictException(
            "A tétel közben megváltozott. Töltsd újra.",
          );
        if (goesSent)
          await tx.contentStateEvent.create({
            data: {
              contentId: input.contentId,
              fromState: item.state,
              toState: "SENT",
              actorUserId: input.actorUserId,
              note: `A Facebook-poszt szerint kiment (${input.how}).`,
            },
          });
        // A POSZT minden javaslata törlődik (a poszt párosítva van), ÉS A TÉTEL minden függő javaslata is: a tételnek mostantól azonosítója van, tehát
        // egy másik poszt javaslata rajta elavult (megerősítésre 409-et adna). Az elutasított javaslatok megmaradnak: azok döntések, nem függők.
        await tx.contentPairingSuggestion.deleteMany({
          where: {
            OR: [
              {
                channel: input.post.channel,
                externalPostId: input.post.externalPostId,
              },
              { contentId: input.contentId, status: "PENDING" },
            ],
          },
        });
        await tx.auditLog.create({
          data: {
            userId: input.actorUserId,
            action: "content_pairing.paired",
            entityType: "ContentItem",
            entityId: input.contentId,
            metadata: {
              externalPostId: input.post.externalPostId,
              how: input.how,
              movedToSent: goesSent,
            },
          },
        });
        return "paired" as const;
      });
    } catch (error) {
      // a másik tételhez már kötött poszt: az egyedi kulcs mondja
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException(
          "Ezt a Facebook-posztot már egy másik tételhez kötötték.",
        );
      throw error;
    }
  }
}
