import { Injectable } from "@nestjs/common";
import { prisma, type Prisma } from "@acropora/database";

import { applyArticleStep } from "./article.repository.js";
import { applyTeachingSourceStep } from "./teaching-source.repository.js";
import { claimsOfContent } from "./content-claim-links.js";
import { lockContentItems } from "./content-row-lock.js";
import type { ContentState } from "./content-state.js";

/**
 * A LISTA MEZŐI, NEVESÍTVE.
 *
 * A `body` SZÁNDÉKOSAN HIÁNYZIK: egy lista sosem mutatja a teljes szöveget, egy
 * `include` viszont minden skalár mezőt visszahozna. Ugyanaz a döntés, mint az
 * eszköz-dokumentumoknál a `content` oszloppal, és ugyanabból az okból: ami egy
 * listában nem látszik, azt nem is kell lekérdezni.
 */
const contentListSelect = {
  id: true,
  title: true,
  channel: true,
  state: true,
  origin: true,
  imageRequired: true,
  imageAttachedAt: true,
  authorId: true,
  reviewerId: true,
  plannedFor: true,
  scheduledFor: true,
  scheduleAnchoredAt: true,
  sentAt: true,
  externalUrl: true,
  updatedAt: true,
  // the unverified research mark (R3); the row carries a flag, not the article
  article: { select: { unverifiedResearchDraftId: true } },
} satisfies Prisma.ContentItemSelect;

/** A lista sora: az ellenőrizetlen kutatási vázlat jelölése logikai jelzőként, a cikk-törzs nélkül (R3). */
function listRow<
  T extends { article: { unverifiedResearchDraftId: string | null } | null },
>({ article, ...row }: T) {
  return {
    ...row,
    unverifiedResearch: Boolean(article?.unverifiedResearchDraftId),
  };
}

@Injectable()
export class ContentRepository {
  async list(where: Prisma.ContentItemWhereInput) {
    const rows = await prisma.contentItem.findMany({
      where,
      select: contentListSelect,
      // A TERVEZETT DÁTUM SZERINT, ÉS A DÁTUM NÉLKÜLIEK A VÉGÉN. A naptár
      // nézet ezt a sorrendet kívánja; a `nulls: "last"` nélkül a dátum
      // nélküli ötletek kerülnének előre, épp azok, amikre senki nem vár.
      orderBy: [
        { plannedFor: { sort: "asc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
    });
    return rows.map(listRow);
  }

  /** How many items wait for an approver, all channels: the count the approvers' home page shows. */
  countAwaitingApproval() {
    return prisma.contentItem.count({
      where: { state: "AWAITING_APPROVAL", origin: "OWN" },
    });
  }

  /**
   * WHEN EACH ITEM THAT WAITS FOR AN APPROVER ENTERED THE STAGE (T5.1 reminder): the time of its LAST move into
   * `AWAITING_APPROVAL` from the state log, or, for an item whose entry predates the log, its last update (a floor: it cannot
   * have waited LESS than that). All channels, nobody's own: the approval is every approver's.
   */
  async awaitingApprovalSince(): Promise<Date[]> {
    const rows = await prisma.contentItem.findMany({
      where: { state: "AWAITING_APPROVAL", origin: "OWN" },
      select: {
        updatedAt: true,
        stateEvents: {
          where: { toState: "AWAITING_APPROVAL" },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { createdAt: true },
        },
      },
    });
    return rows.map((row) => row.stateEvents[0]?.createdAt ?? row.updatedAt);
  }

  /** The manufacturer claims the item stands on (T5.3), with their output rule. */
  claimsOf(id: string, tx?: Prisma.TransactionClient) {
    return claimsOfContent(id, tx);
  }

  /** The item's channel AND origin in one read (a move needs both), or `null` when there is no such item. */
  async headOf(id: string) {
    return prisma.contentItem.findUnique({
      where: { id },
      select: { channel: true, origin: true },
    });
  }

  /** The item's channel, or `null` when there is no such item. */
  async channelOf(id: string) {
    return (
      (
        await prisma.contentItem.findUnique({
          where: { id },
          select: { channel: true },
        })
      )?.channel ?? null
    );
  }

  detail(id: string) {
    return prisma.contentItem.findUnique({
      where: { id },
      include: {
        comments: { orderBy: { createdAt: "asc" } },
        // A NAPLÓ RÉGITŐL AZ ÚJIG; az azonos időbélyegű sorokat az azonosító rendezi, hogy a sorrend ne ingadozzon.
        stateEvents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        // a tükör által visszatartott Facebook-posztok javaslatai, amik erre a tételre várnak (S2b): csak a függők
        pairingSuggestions: {
          where: { status: "PENDING" },
          orderBy: [{ postAt: "asc" }, { id: "asc" }],
        },
      },
    });
  }

  /** A felhasználók hivatalos neve azonosító szerint, a napló „ki" oszlopához. Aki már nincs meg, kimarad. */
  async userNames(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await prisma.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, displayName: true },
    });
    return new Map(users.map((user) => [user.id, user.displayName]));
  }

  /**
   * `async`, ES NEM DISZ: a Prisma `create` nem sima Promise-t ad vissza, hanem
   * a sajat kliens-objektumat (`Prisma__ContentItemClient`), amin tovabbi
   * metodusok is ulnek. Amig ez szivargott ki a varraton, egy teszt-dupla NEM
   * volt tipizalhato ra -- a fordito szo szerint ezt mondta: "Property
   * 'comments' is missing in type 'Promise<...>'".
   *
   * Az `async` a visszateresi tipust arra szukiti, amit a hivo TENYLEG hasznal,
   * es ettol a varrat mockolhato lesz. Ez nem viselkedes-valtozas: a hivok
   * eddig is await-eltek.
   */
  async create(data: Prisma.ContentItemCreateInput) {
    const row = await prisma.contentItem.create({
      // A LÉTREHOZÁS A NAPLÓ ELSŐ SORA, ugyanabban az írásban (beágyazott create: egy tranzakció): nincs olyan tétel, aminek
      // a naplója nem a létrehozásával indul. `fromState` null: nincs honnan.
      data: {
        ...data,
        stateEvents: {
          create: {
            fromState: null,
            toState: data.state ?? "IDEA",
            actorUserId: data.authorId ?? null,
          },
        },
      },
      select: contentListSelect,
    });
    return listRow(row);
  }

  /**
   * AZ ÁLLAPOTVÁLTÁS FELTÉTELES: a `where` tartalmazza a VÁRT mai állapotot is.
   *
   * MIÉRT: két ember egyszerre nyithatja meg ugyanazt a tételt. Ha az egyik
   * jóváhagyja, a másik pedig közben visszaküldi javításra, egy feltétel
   * nélküli írás a másodikat engedné nyerni -- csendben, és úgy, hogy az első
   * felhasználó azt hiszi, az ő döntése áll. A feltételes írás nulla sort
   * módosít, és a hívó ebből tudja, hogy közben történt valami.
   */
  /**
   * A LÉPÉS ÉS A HOZZÁ TARTOZÓ FELVETÉS EGY TRANZAKCIÓBAN MEGY.
   *
   * MIÉRT NEM KÉT HÍVÁS: mindkét sorrend hagy egy rossz állapotot. Ha előbb a
   * hozzászólás születik meg és az állapotváltás bukik (mert a tétel közben
   * elmozdult), egy árva felvetés marad egy olyan tételen, ami már máshol jár.
   * Ha előbb az állapot vált és a hozzászólás bukik, a tétel javításra vár --
   * indok nélkül, vagyis pontosan abban az állapotban, amit ez a mező meg akar
   * szüntetni.
   *
   * A FELTÉTELES ÍRÁS A TRANZAKCIÓN BELÜL IS FELTÉTELES: ha nulla sort módosít,
   * a hozzászólás létre sem jön, mert ezt az ágat előbb ellenőrizzük.
   */
  async moveState(input: {
    id: string;
    from: ContentState;
    to: ContentState;
    discardReason?: string | null;
    scheduleAnchoredAt?: Date | null;
    scheduledFor?: Date | null;
    /** A lépéshez tartozó felvetés, hozzászólásként. Csak együtt születik meg. */
    note?: { authorId: string; body: string };
    /** Aki lép: a cikk jóváhagyási pillanatképe az ő nevén születik. */
    actorUserId: string;
    /**
     * A check that runs UNDER THE ITEM'S ROW LOCK, before the move (T5.3: the manufacturer claims
     * at approval). It throws to refuse; the transaction then writes nothing.
     */
    gate?: (tx: Prisma.TransactionClient) => Promise<void>;
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      // THE ROW LOCK FIRST (`content-row-lock.ts`): a claim linked or dropped at the same moment
      // waits for this step, or this step waits for it and then reads what it did.
      await lockContentItems(tx, [input.id]);
      if (input.gate) await input.gate(tx);
      const result = await tx.contentItem.updateMany({
        // `origin: "OWN"`: a mirrored item is read only, whatever path got here (content-origin.ts)
        where: { id: input.id, state: input.from, origin: "OWN" },
        data: {
          state: input.to,
          ...(input.discardReason === undefined
            ? {}
            : { discardReason: input.discardReason }),
          ...(input.scheduleAnchoredAt === undefined
            ? {}
            : { scheduleAnchoredAt: input.scheduleAnchoredAt }),
          ...(input.scheduledFor === undefined
            ? {}
            : { scheduledFor: input.scheduledFor }),
        },
      });

      if (result.count !== 1) return false;

      // AZ ÁLLAPOT-NAPLÓ SORA UGYANABBAN A TRANZAKCIÓBAN: ha a váltás nem sikerül (a feltétel nem illeszkedik, a cikk lépése
      // nem lehetett), a sor sem születik meg, és fordítva nincs napló nélküli váltás. Az indok a visszaküldés felvetése
      // vagy az elvetés oka, ha volt.
      await tx.contentStateEvent.create({
        data: {
          contentId: input.id,
          fromState: input.from,
          toState: input.to,
          actorUserId: input.actorUserId,
          note:
            (input.to === "AWAITING_REVISION" ? input.note?.body : null) ??
            (input.to === "DISCARDED" ? (input.discardReason ?? null) : null),
        },
      });

      // A CIKK RÉSZE UGYANEBBEN A TRANZAKCIÓBAN: jóváhagyáskor pillanatkép,
      // publikáláskor a jóváhagyott változat; ha nem lehet, az egész lépés
      // visszagördül (`ArticleStepError`).
      await applyArticleStep(tx, {
        contentId: input.id,
        from: input.from,
        to: input.to,
        actorUserId: input.actorUserId,
      });
      // AZ OKTATÓANYAG-FORRÁS RÉSZE ugyanígy: nyitott kérdéssel nincs jóváhagyás
      // (`TeachingSourceStepError`), és a jóváhagyott verzió a lépéssel együtt rögzül.
      await applyTeachingSourceStep(tx, {
        contentId: input.id,
        from: input.from,
        to: input.to,
      });

      if (input.note)
        await tx.contentComment.create({
          data: {
            contentId: input.id,
            authorId: input.note.authorId,
            body: input.note.body,
          },
        });

      return true;
    });
  }

  /**
   * EGY BEADOTT TETEL SZOVEGENEK JAVITASA -- ALLAPOT-ORZOVEL, EGY TRANZAKCIOBAN.
   *
   * === MIERT `updateMany` EGY `update` HELYETT ===
   *
   * Ugyanaz a minta, mint a `moveState`-nel, es ugyanabbol az okbol: a `where`
   * feltetelbe bekerul az ALLAPOT is. Ha a hivo olvasasa ota barki elorevitte a
   * tetelt (peldaul Balazs jovahagyta), a feltetel nem illeszkedik, es a javitas
   * NEM tortenik meg -- ahelyett hogy rairna egy mar jovahagyott szovegre.
   *
   * Egy `update` id alapjan ezt nem tudna: az olvasas es az iras kozott eltelt
   * ido pontosan az az ablak, amiben a jovahagyas beleferne.
   *
   * === ES MIERT UGYANABBAN A TRANZAKCIOBAN A NYOM ===
   *
   * A hozzaszolas nem naplo-diszlet: az az EGYETLEN hely, ahol a jovahagyo
   * latja, hogy a szoveg megvaltozott azota, hogy elolvasta. Ha kulon irodna,
   * letezne olyan allapot, ahol a szoveg mar mas, es nyoma nincs -- es epp az a
   * nema feluliras, ami ellen az egesz keszul.
   */
  async reviseText(input: {
    id: string;
    allowedStates: readonly ContentState[];
    data: { title?: string; body?: string };
    note: { authorId: string; body: string };
  }): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const result = await tx.contentItem.updateMany({
        // `origin: "OWN"`: a mirrored item is read only, whatever path got here (content-origin.ts)
        where: {
          id: input.id,
          state: { in: [...input.allowedStates] },
          origin: "OWN",
        },
        data: input.data,
      });

      if (result.count !== 1) return false;

      await tx.contentComment.create({
        data: {
          contentId: input.id,
          authorId: input.note.authorId,
          body: input.note.body,
        },
      });

      return true;
    });
  }

  addComment(input: { contentId: string; authorId: string; body: string }) {
    return prisma.contentComment.create({ data: input });
  }
}
