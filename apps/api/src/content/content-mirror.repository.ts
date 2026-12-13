import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";

import type {
  ExistingMirrorRow,
  MirrorChannel,
  MirrorFields,
  IdentifiedOwnCandidate,
} from "./content-mirror.js";
import {
  MIRROR_VANISHED_REASON,
  POSSIBLE_OWN_STATES,
} from "./content-mirror.js";
import type { ContentState } from "./content-state.js";

const rowSelect = {
  id: true,
  origin: true,
  state: true,
  title: true,
  body: true,
  externalUrl: true,
  plannedFor: true,
  scheduledFor: true,
  sentAt: true,
  externalPostId: true,
  mirrorImageId: true,
  mirrorImageSource: true,
} satisfies Prisma.ContentItemSelect;

/**
 * A TÜKÖR ÍRÁSAI (task tartalom-b-s2). Az EGYETLEN hely, ami `MIRROR` sort ír, és minden írása a tükrözött sorra szűkül: a frissítés és az
 * elvetés `where`-je `origin: "MIRROR"`-t kér, tehát egy saját sor soha nem íródik át, akkor sem, ha az azonosítóját valaki eltalálja.
 */
@Injectable()
export class ContentMirrorRepository {
  /** A (csatorna, külső azonosító) párok meglévő sorai, saját és tükrözött egyaránt: a saját sor jelzi, hogy a tükör kihagyja. */
  async existing(
    channel: MirrorChannel,
    externalPostIds: readonly string[],
  ): Promise<Map<string, ExistingMirrorRow>> {
    if (externalPostIds.length === 0) return new Map();
    const rows = await prisma.contentItem.findMany({
      where: { channel, externalPostId: { in: [...externalPostIds] } },
      select: rowSelect,
    });
    return new Map(rows.map((row) => [row.externalPostId!, row]));
  }

  /**
   * AZ AZONOSÍTÓ NÉLKÜLI SAJÁT TÉTELEK, amik egy poszt ikrei lehetnek (iker-szabály, `content-mirror.ts`): ugyanazon a csatornán, SENT, SCHEDULED
   * vagy READY_TO_SEND, `externalPostId` nélkül, és valamelyik dátumuk a megadott ablakban. Az ablak a posztok napjainál egy nappal tágabb (a
   * budapesti nap határa az UTC-ében eshet), a pontos napi egyezést a tiszta függvény dönti el. Csak olvas.
   */
  possibleOwn(
    channel: MirrorChannel,
    from: Date,
    to: Date,
  ): Promise<IdentifiedOwnCandidate[]> {
    return prisma.contentItem.findMany({
      where: {
        channel,
        origin: "OWN",
        externalPostId: null,
        state: { in: [...POSSIBLE_OWN_STATES] },
        OR: [
          { sentAt: { gte: from, lte: to } },
          { scheduledFor: { gte: from, lte: to } },
          { plannedFor: { gte: from, lte: to } },
        ],
      },
      select: { id: true, sentAt: true, scheduledFor: true, plannedFor: true },
    });
  }

  /** A megadott posztok meglévő javaslatai (S2b): melyik saját tételhez, milyen állapotban. */
  suggestionsFor(
    channel: MirrorChannel,
    externalPostIds: readonly string[],
  ): Promise<
    {
      contentId: string;
      externalPostId: string;
      status: "PENDING" | "DISMISSED";
    }[]
  > {
    if (externalPostIds.length === 0) return Promise.resolve([]);
    return prisma.contentPairingSuggestion.findMany({
      where: { channel, externalPostId: { in: [...externalPostIds] } },
      select: { contentId: true, externalPostId: true, status: true },
    });
  }

  /**
   * A VISSZATARTOTT POSZT JAVASLATA a saját tételhez: új sor, vagy a MÉG FÜGGŐ sor adatainak frissítése. Az ELUTASÍTOTT sort soha nem éleszti
   * újra (az `updateMany` csak a függőt írja, a létrehozás az egyedi kulcson kihagyja a meglévőt): amit egy ember elutasított, az elutasított marad.
   */
  async suggest(input: {
    contentId: string;
    channel: MirrorChannel;
    externalPostId: string;
    externalUrl: string | null;
    postTitle: string;
    postState: "SENT" | "SCHEDULED";
    postAt: Date;
  }): Promise<void> {
    const { contentId, channel, externalPostId, ...fields } = input;
    const updated = await prisma.contentPairingSuggestion.updateMany({
      where: { contentId, externalPostId, channel, status: "PENDING" },
      data: fields,
    });
    if (updated.count > 0) return;
    await prisma.contentPairingSuggestion.createMany({
      data: [{ contentId, channel, externalPostId, ...fields }],
      skipDuplicates: true,
    });
  }

  /** Új tükrözött sor és a napló első sora egy tranzakcióban. Egyedi-index ütközésnél (két egyszerre futó behúzás) `null`: a hívó újraolvassa. */
  async create(input: {
    channel: MirrorChannel;
    externalPostId: string;
    fields: MirrorFields;
    actorUserId: string;
  }): Promise<string | null> {
    try {
      const row = await prisma.contentItem.create({
        data: {
          origin: "MIRROR",
          channel: input.channel,
          externalPostId: input.externalPostId,
          ...input.fields,
          imageRequired: false,
          stateEvents: {
            create: {
              fromState: null,
              toState: input.fields.state,
              actorUserId: input.actorUserId,
              note: "Tükrözve a külső felületről.",
            },
          },
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return null;
      throw error;
    }
  }

  /** Csak TÜKRÖZÖTT sor frissül; az állapotváltás a naplóba is megy. `false`, ha a sor közben megszűnt vagy nem tükrözött. */
  async update(input: {
    id: string;
    data: Partial<MirrorFields>;
    stateChange: { from: ContentState; to: ContentState } | null;
    actorUserId: string;
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const result = await tx.contentItem.updateMany({
        where: { id: input.id, origin: "MIRROR" },
        data: input.data,
      });
      if (result.count !== 1) return false;
      if (input.stateChange)
        await tx.contentStateEvent.create({
          data: {
            contentId: input.id,
            fromState: input.stateChange.from,
            toState: input.stateChange.to,
            actorUserId: input.actorUserId,
            note: "A külső felület szerint.",
          },
        });
      return true;
    });
  }

  /**
   * A TÜKRÖZÖTT POSZT KÉPE (os-friss-a-boltbol): a tárolt kép azonosítója és a forrás kulcsa, vagy mindkettő `null` (törlés). Csak tükrözött
   * sor; `false`, ha a sor közben megszűnt vagy nem tükrözött.
   */
  async setImage(input: {
    id: string;
    mirrorImageId: string | null;
    mirrorImageSource: string | null;
  }): Promise<boolean> {
    const result = await prisma.contentItem.updateMany({
      where: { id: input.id, origin: "MIRROR" },
      data: {
        mirrorImageId: input.mirrorImageId,
        mirrorImageSource: input.mirrorImageSource,
      },
    });
    return result.count === 1;
  }

  /** A csatorna ÜTEMEZETT tükrözött sorai: ezek közül esik ki, amit a teljes olvasás nem talált meg. */
  scheduledMirrors(channel: MirrorChannel) {
    return prisma.contentItem.findMany({
      where: { channel, origin: "MIRROR", state: "SCHEDULED" },
      select: { id: true, externalPostId: true },
    });
  }

  /** Az eltűnt ütemezett sorok elvetése: csak tükrözött ÉS még ütemezett sor, okkal és naplóval. A szám azt adja, hány sor ment át. */
  async discardVanished(input: {
    ids: readonly string[];
    actorUserId: string;
  }): Promise<number> {
    let discarded = 0;
    for (const id of input.ids)
      discarded += await prisma.$transaction(async (tx) => {
        const result = await tx.contentItem.updateMany({
          where: { id, origin: "MIRROR", state: "SCHEDULED" },
          data: { state: "DISCARDED", discardReason: MIRROR_VANISHED_REASON },
        });
        if (result.count !== 1) return 0;
        await tx.contentStateEvent.create({
          data: {
            contentId: id,
            fromState: "SCHEDULED",
            toState: "DISCARDED",
            actorUserId: input.actorUserId,
            note: MIRROR_VANISHED_REASON,
          },
        });
        return 1;
      });
    return discarded;
  }
}
