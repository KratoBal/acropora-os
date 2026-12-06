import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";

import type { Prisma } from "@acropora/database";
import type { ContentChannel, ContentOrigin } from "@acropora/types";

import { ArticleStepError } from "./article.repository.js";
import { TeachingSourceStepError } from "./teaching-source.repository.js";
import { isApprovalOverdue } from "./content-approval-reminder.js";
import { claimApprovalRefusal } from "./content-claim-links.js";
import {
  agentItemSummary,
  agentItemView,
  type AgentItemSummary,
  type AgentItemView,
} from "./content-agent-view.js";
import { ContentRepository } from "./content.repository.js";
import {
  ROLES_THIS_VIEW_CANNOT_COVER,
  STATES_THAT_CAN_WAIT_FOR_IMAGE,
  waitingFor,
  waitingOnMe,
  type ContentViewerRole,
} from "./content-filter.js";
import {
  AGENT_REVISABLE_STATES,
  contentBlockers,
  moveOptions,
  planTransition,
  requiresApproval,
  type ContentState,
} from "./content-state.js";
import { scheduleStanding, scheduleTargetFor } from "./content-schedule.js";
import { assertNotMirrored, isMirrored } from "./content-origin.js";
import { POSSIBLE_OWN_STATES } from "./content-mirror.js";

/**
 * A TARTALOM-SOR SZOLGÁLTATÁSA.
 *
 * A DÖNTÉSEK TISZTA FÜGGVÉNYEKBEN ÁLLNAK (`content-state.ts`,
 * `content-schedule.ts`, `content-filter.ts`), ez az osztály pedig beköti őket
 * az adatbázisba. A szétválasztás nem stílus: a szabályok így mérhetők
 * adatbázis nélkül, és a mérésük nem függ attól, hogy a Prisma épp mit ad
 * vissza.
 */
@Injectable()
export class ContentService {
  constructor(private readonly repository: ContentRepository) {}

  /**
   * A TEST SEAM, a no-op in the app: it runs inside the approval's transaction, after the claims
   * were read and before the move. The integration spec puts a concurrent link or dispute here
   * to force the order the row lock must handle (barracuda, #2445).
   */
  approvalClaimProbe: (contentId: string) => Promise<void> = async () => {};

  /**
   * MINDEN SORHOZ ODAKERÜL, MIT LEHET BELŐLE LÉPNI.
   *
   * MIÉRT ITT, ÉS MIÉRT NEM A FELÜLETEN: az átmenetek zárt listája, a jóváhagyói
   * jog és a külső munka mind a szerver tudása, tiszta függvényekben mérve. Ha a
   * felület számolná ki ugyanezt, ugyanaz a szabály két helyen állna, és a
   * második egy nap csendben elavulna -- épp a kapunál.
   *
   * A SORRENDET NEM ÍRJA ÁT: a lista rendezése a lekérdezésé marad, ez csak
   * hozzátesz egy mezőt.
   */
  private withMoves<
    T extends {
      state: ContentState;
      channel: ContentChannel;
      origin: ContentOrigin;
    },
  >(items: T[]) {
    return items.map((item) => ({
      ...item,
      // A TÜKRÖZÖTT TÉTELEN NINCS LÉPÉS: a forrása a külső felület, nálunk csak látszik (content-origin.ts)
      moves: isMirrored(item.origin)
        ? []
        : moveOptions(item.state, item.channel),
    }));
  }

  /**
   * AMI RÁM VÁR. Ez a lista alapértelmezett nézete, és Balázs kérésének szó
   * szerinti fordítása: „minden felkerul ami rank var".
   */
  async waitingForMe(role: ContentViewerRole, userId: string) {
    const filter = waitingFor(role);
    return this.withMoves(
      await this.repository.list({
        // a mirrored item never waits for anyone (content-origin.ts)
        origin: "OWN",
        state: { in: filter.states },
        ...(filter.ownOnly
          ? {
              OR: [
                { authorId: userId },
                { reviewerId: userId },
                // A GAZDATLAN TETELEK, CSAK A LEKTOR SORABAN. Az allapotszuro
                // mar korlatoz (`AWAITING_REVIEW`), tehat ez nem hozza be sem a
                // vazlatokat, sem a javitasra varokat.
                ...(filter.includeUnassignedReviews
                  ? [{ reviewerId: null }]
                  : []),
              ],
            }
          : {}),
      }),
    );
  }

  /**
   * MI VÁR RÁM, SZEREP-VÁLASZTÁS NÉLKÜL.
   *
   * A HÁROM RÉSZ EGY LEKÉRDEZÉSBE MEGY, `OR`-ral, nem három hívásba: így a
   * rendezés a teljes halmazon érvényes. Három külön lista összefűzése azt
   * jelentené, hogy a legrégebbi tétel a második lista tetején állna, és a
   * sorrend -- ami ebben a nézetben a sürgősséget hordozza -- hazudna.
   *
   * A VÁLASZ MEGNEVEZI, MIT NEM FED LE. Ez nem óvatoskodás: a `sender` szerep ma
   * semmiből nem vezethető le, és egy „mi vár rám" nézet, ami erről hallgat,
   * pontosan azt a hamis megnyugvást adja, amit kerülni akarunk. Ugyanaz az elv,
   * mint a dokumentum-tároló állapotánál: a válasz mondja meg, miről nem tud
   * nyilatkozni.
   */
  async waitingOnMe(viewer: { userId: string; canApprove: boolean }) {
    const shards = waitingOnMe(viewer);
    const items = await this.repository.list({
      OR: shards.map((shard) => ({
        origin: "OWN" as const,
        state: { in: shard.states },
        ...(shard.scope === "own-author" ? { authorId: viewer.userId } : {}),
        ...(shard.scope === "own-reviewer"
          ? { reviewerId: viewer.userId }
          : {}),
      })),
    });

    return {
      items: this.withMoves(items),
      notCovered: ROLES_THIS_VIEW_CANNOT_COVER,
    };
  }

  /**
   * AMI KÉPRE VÁR. KÜLÖN lekérdezés, nem az állapotszűrő része, mert a kép a
   * szövegtől független feltétel -- ma NÉGY kész szövegű poszt áll pontosan itt,
   * 2026-08-18 óta (a szám és a határa a `content-state.ts` fejlécében).
   */
  async waitingForImage() {
    return this.withMoves(
      await this.repository.list({
        origin: "OWN",
        imageRequired: true,
        imageAttachedAt: null,
        state: { in: STATES_THAT_CAN_WAIT_FOR_IMAGE },
      }),
    );
  }

  /**
   * A JÓVÁHAGYÁSRA VÁRÓ TÉTELEK SZÁMA, a jóváhagyók kezdőlapjához és a Figyelmet igényel listához (T5.1 PR2, acrobot 45938).
   *
   * MINDEN ilyen tételt számol, nem a nézőét: a jóváhagyás az a lépés, amit EGY jóváhagyó sem hagyhat félre, és a „Rám vár"
   * jóváhagyói nézete sem szűr szerzőre. Egy szám és egy link, és az értesítés CSAK az OS-ben van (Balázs, 2026-11-10 17:43
   * UTC: levél vagy csatorna-üzenet nincs). AZ EMLÉKEZTETŐ: a tételek közül hány vár már legalább 48 órája (`overdue`), ugyanitt
   * és a Figyelmet igényel listán látszik; a "2 nap" 48 óra, nem két naptári nap (egy este beérkezett tétel másnap este
   * esedékes, nem másnap éjfélkor).
   */
  async awaitingApproval(
    now: Date = new Date(),
  ): Promise<{ total: number; overdue: number }> {
    const since = await this.repository.awaitingApprovalSince();
    return {
      total: since.length,
      overdue: since.filter((at) => isApprovalOverdue(at, now)).length,
    };
  }

  /**
   * A GÉPI ÁGENS SAJÁT BEADÁSAI (card c5a8e6d6): a hívó tételei, állapottal. CSAK a hívóéi: a szűrés a lekérdezésben áll, nem
   * a válasz szűrésében, tehát más szerző tétele nem is kerül a memóriába.
   */
  async agentItems(authorId: string): Promise<AgentItemSummary[]> {
    const items = await this.repository.list({ authorId });
    return items.map((item) => agentItemSummary(item));
  }

  /**
   * EGY BEADOTT TÉTEL VISSZAOLVASÁSA A SZERZŐNEK (card c5a8e6d6): szöveg, állapot, a jóváhagyási napló és a hozzászólások, amelyek
   * közt ott van a jóváhagyó visszaküldési megjegyzése. Más szerző tétele: "nem található" (404), nem "tiltott": a létezése
   * nem a hívó dolga. A nézet nevet ad, azonosítót nem (`content-agent-view.ts`).
   */
  async agentItem(contentId: string, agentId: string): Promise<AgentItemView> {
    const item = await this.repository.detail(contentId);
    if (!item || item.authorId !== agentId)
      throw new NotFoundException("A tartalom nem található.");
    const detail = await this.detail(contentId);
    const names = await this.repository.userNames([
      ...new Set(
        item.comments.flatMap((comment) =>
          comment.authorId ? [comment.authorId] : [],
        ),
      ),
    ]);
    return agentItemView(
      { ...item, history: detail.history, comments: item.comments },
      agentId,
      names,
    );
  }

  /**
   * A NAPTÁR NÉZET: a tervezett kiküldési dátum szerint, egy időszakra.
   *
   * A dátum nélküli tételek NEM szerepelnek benne, és ez szándékos: egy naptár,
   * ami a dátum nélkülieket is mutatja, nem naptár, hanem lista.
   */
  /**
   * AZ OTLETEK ELOHELYE.
   *
   * NEM UJ FOLYAMAT, HANEM EGY HELY, AHOL MEGTALALHATO. Az otlet senkire nem
   * var, tehat a negy szerep-lista egyikeben sincs helye -- azok arra a
   * kerdesre valaszolnak, hogy mi var CSELEKVESRE, es egy otlet betolasa oda
   * pont attol tenne hasznalhatatlanna oket, amitol ma hasznosak.
   *
   * AMIT EZ A LISTA MEGOLD: az otlet MEGTALALHATO, es egy lepessel a rendes
   * folyamatba kerul. Az `IDEA -> DRAFTING` atmenet mar ma is letezik es nem
   * kivan jovahagyoi jogot (a `requiresApproval` csak `AWAITING_APPROVAL`
   * allapotbol igaz), tehat a lepes gombja magatol megjelenik a soron -- nem
   * kellett hozza uj ut.
   *
   * A SORREND A LEGREGEBBI ELOL: egy otlet, ami het ote all, tobbet mond
   * annal, ami tegnap keletkezett. A tobbi lista ugyanezt az elvet koveti.
   */
  async ideas() {
    return this.withMoves(
      await this.repository.list({ state: "IDEA", origin: "OWN" }),
    );
  }

  async calendar(from: Date, to: Date) {
    return this.withMoves(
      await this.repository.list({ plannedFor: { gte: from, lte: to } }),
    );
  }

  async detail(id: string) {
    const item = await this.repository.detail(id);
    if (!item) throw new NotFoundException("A tartalom nem található.");

    const blockers = contentBlockers({
      state: item.state,
      imageRequired: item.imageRequired,
      imageAttached: item.imageAttachedAt !== null,
    });

    // AZ ÜTEMEZÉS ÁLLÁSA A TÉTELLEL EGYÜTT JÖN, mert a felület naptára két
    // dátumot mutat: amikorra ütemezve van, és amikor a MI határidőnk lejár
    // rajta. Egy „ütemezve" felirat a lejárat nélkül eseménytelennek látszana,
    // holott ez az egyetlen állapotunk, amiben a semmittevésnek határideje van.
    // A tükrözött ütemezett poszt NEM a mi gyújtózsinórunk alatt áll: a külső felületen valaki más ütemezte, a határidő nem a miénk
    const schedule =
      item.state === "SCHEDULED" &&
      item.scheduleAnchoredAt &&
      !isMirrored(item.origin)
        ? scheduleStanding(
            { scheduleAnchoredAt: item.scheduleAnchoredAt },
            new Date(),
          )
        : null;

    // A NAPLÓ „KI" OSZLOPA NÉV, NEM AZONOSÍTÓ: egy lekérdezés az összes szereplőre. Az azonosító akkor is megmarad, ha a
    // felhasználó már nincs meg, hogy a sor ne maradjon üres.
    const { stateEvents, pairingSuggestions, ...rest } = item;
    const names = await this.repository.userNames([
      ...new Set(
        stateEvents.flatMap((event) =>
          event.actorUserId ? [event.actorUserId] : [],
        ),
      ),
    ]);
    const history = stateEvents.map((event) => ({
      id: event.id,
      fromState: event.fromState,
      toState: event.toState,
      actorUserId: event.actorUserId,
      actorName: event.actorUserId
        ? (names.get(event.actorUserId) ?? null)
        : null,
      note: event.note,
      createdAt: event.createdAt.toISOString(),
    }));

    // A RÉSZLET IS MEGKAPJA A LÉPÉSEKET, ugyanabból a forrásból, mint a lista.
    // Ha csak a lista kapná meg, egy részletről nyíló cselekvés megint a
    // felület találgatásán állna.
    // THE CLAIMS THE ITEM STANDS ON (T5.3), with what each allows: the approver sees an unchecked
    // or disputed claim before approving, not from the refusal.
    const claims = (await this.repository.claimsOf(id)).map((claim) => ({
      id: claim.id,
      productName: claim.productName,
      claimType: claim.claimType,
      claimText: claim.claimText,
      status: claim.status,
      output: claim.output,
    }));

    // A JAVASLAT CSAK A SAJÁT TÉTELEN, és csak az, amit a döntő lát: nem a belső mezők (ki döntött, mikor)
    // és csak olyan tételen, amihez még köthető poszt: azonosító nélküli, és a három állapot egyikében (egy párosított vagy elvetett tételen a javaslat elavult)
    const pairable =
      !isMirrored(item.origin) &&
      item.externalPostId === null &&
      (POSSIBLE_OWN_STATES as readonly string[]).includes(item.state);
    const pairings = !pairable
      ? []
      : (pairingSuggestions ?? []).map((suggestion) => ({
          id: suggestion.id,
          externalUrl: suggestion.externalUrl,
          title: suggestion.postTitle,
          state: suggestion.postState as "SENT" | "SCHEDULED",
          at: suggestion.postAt.toISOString(),
        }));

    return {
      ...rest,
      pairingSuggestions: pairings,
      history,
      blockers,
      schedule,
      moves: isMirrored(item.origin)
        ? []
        : moveOptions(item.state, item.channel),
      claims,
    };
  }

  /**
   * ÁLLAPOTVÁLTÁS, NÉGY KAPUVAL.
   *
   * 1. Az átmenet engedélyezett-e (`planTransition`).
   * 2. Van-e hozzá JOGA a hívónak (`requiresApproval`).
   * 3. Kíván-e KÜLSŐ munkát -- ilyenkor NEM írunk, hanem visszautasítunk. A
   *    Facebook-oldali visszavonás külön döntés, és amíg nincs megépítve, egy
   *    állapot-átírás azt hazudná, hogy a poszt nem megy ki.
   * 4. A tétel abban az állapotban van-e, amiben a hívó hitte (feltételes
   *    írás a repository-ban).
   *
   * A MÁSODIK KAPU ITT ÁLL, ÉS NEM A VÉGPONTON, ÉS EZ A LÉNYEGE.
   *
   * Korábban a jóváhagyási kapu KIZÁRÓLAG abból állt, hogy két végpont van: a
   * `/move` `content.manage` jogot kért, az `/approve-move` `content.approve`-ot.
   * Csakhogy mindkettő EZT a metódust hívta, ugyanazzal a törzzsel, és a `to`
   * mező mind a kilenc állapotot elfogadta. Vagyis a kaput a HÍVÓ választotta ki
   * azzal, hogy melyik URL-re küldött -- egy `content.manage` jogú szerkesztő a
   * `/move` végponton át kiadhatta a jóváhagyást is. A kapu nem volt kapu.
   *
   * A végpont-szintű jog MEGMARAD (a keret olcsóbban utasít el, mint mi), de a
   * döntő ellenőrzés itt van, ahol a CÉLÁLLAPOT is ismert. Egy jövendő harmadik
   * végpont így nem tudja megkerülni: aki ezt a metódust hívja, annak meg kell
   * mondania, hogy a hívó jóváhagyhat-e.
   *
   * AZ `actorCanApprove` KÖTELEZŐ MEZŐ, nem opcionális. Egy alapértelmezett
   * érték itt azt jelentené, hogy egy új hívó CSENDBEN elfelejtheti -- így
   * viszont a fordító szól, mielőtt bárki futtatná.
   */
  async move(input: {
    id: string;
    from: ContentState;
    to: ContentState;
    discardReason?: string;
    revisionNote?: string;
    actorCanApprove: boolean;
    actorUserId: string;
  }) {
    // the channel decides one move (a published article's correction), so it is read first; the origin with it (one read)
    const head = await this.repository.headOf(input.id);
    // a mirrored item is read only: refused here, with the reason, before any rule about the move (content-origin.ts)
    assertNotMirrored(head?.origin);
    const channel = head?.channel ?? null;
    const planned = planTransition(input.from, input.to, channel ?? undefined);

    if (planned.kind === "refused") {
      throw new BadRequestException(
        `Ez a lépés nem megengedett: ${input.from} -> ${input.to}.`,
      );
    }

    // A JOG A KÜLSŐ MUNKA ELŐTT DŐL EL. Akinek nincs joga a lépéshez, annak a
    // Facebook-oldali teendőről sem kell értesülnie: az már a lépés HOGYANJA,
    // és ő odáig nem jut el.
    if (requiresApproval(input.from) && !input.actorCanApprove) {
      throw new ForbiddenException(
        "Ehhez a lépéshez jóváhagyói jog kell (content.approve).",
      );
    }

    if (planned.kind === "needs-external") {
      throw new ConflictException(planned.external.reason);
    }

    // AZ ELVETÉS OKA KÖTELEZŐ. Ok nélkül az „elvetve" állapot annyit mond, hogy
    // valaki egyszer nemet mondott -- de nem azt, hogy MIÉRT, és a következő
    // ember ugyanazt a tételt fogja újra elkezdeni.
    if (input.to === "DISCARDED" && !input.discardReason?.trim()) {
      throw new BadRequestException("Az elvetés oka kötelező.");
    }

    // ÉS A VISSZAKÜLDÉS FELVETÉSE UGYANÚGY KÖTELEZŐ.
    //
    // A fenti mondat betűre áll erre a lépésre is, csak eddig nem alkalmaztuk:
    // egy javításra visszaadott tétel a szerzőnél áll, és ha nem derül ki,
    // MIT kell javítani, a szerző vagy találgat, vagy visszakérdez -- és a
    // lektor addigra már mással foglalkozik.
    //
    // MIÉRT KÖTELEZŐ, ÉS NEM CSAK LEHETSÉGES: ha választható lenne, pont a
    // sietős körökben maradna el, vagyis pont akkor, amikor a legtöbbet
    // számítana. Ugyanaz a döntés, mint az elvetésnél.
    //
    // ÉS MIÉRT HOZZÁSZÓLÁS, NEM ÚJ MEZŐ: így a felvetés ott áll, ahol a válasz
    // is lesz, és nem keletkezik második hely, ahol ugyanaz a szöveg állhat.
    // Egy tétel, aminek két helyen van „miért javítsam" szövege, egy nap két
    // különbözőt fog mondani.
    if (input.to === "AWAITING_REVISION" && !input.revisionNote?.trim()) {
      throw new BadRequestException(
        "A visszaküldéshez írd meg, mit kell javítani.",
      );
    }

    // THE MANUFACTURER CLAIMS (T5.3): approval goes only when every claim the item stands on may
    // go out as it stands (`claimApprovalRefusal`). A draft may hold unchecked claims; the
    // approver sees them on the item and here. The claims are read INSIDE the move's transaction,
    // under the item's row lock (barracuda, #2445): a claim linked or dropped at the same moment
    // either waits for this approval and then sees it, or is seen by it.
    //
    // Only the approval: SCHEDULED and SENT record what happened on Facebook, and refusing to
    // record it would make our state lie. An approved item whose claim drops out is stepped back
    // (`content-claim-stepback.ts`), and a scheduled one gets the comment.
    const claimGate =
      input.from === "AWAITING_APPROVAL" && input.to === "READY_TO_SEND"
        ? async (tx: Prisma.TransactionClient) => {
            const refusal = claimApprovalRefusal(
              await this.repository.claimsOf(input.id, tx),
            );
            if (refusal) throw new ConflictException(refusal);
            await this.approvalClaimProbe(input.id);
          }
        : undefined;

    let moved: boolean;
    try {
      moved = await this.repository.moveState({
        id: input.id,
        from: input.from,
        to: input.to,
        actorUserId: input.actorUserId,
        gate: claimGate,
        ...(input.to === "DISCARDED"
          ? { discardReason: input.discardReason?.trim() ?? null }
          : {}),
        ...(input.to === "SCHEDULED"
          ? {
              scheduleAnchoredAt: new Date(),
              scheduledFor: scheduleTargetFor(new Date()),
            }
          : {}),
        // A FELVETÉS A LÉPÉSSEL EGYÜTT SZÜLETIK MEG, egy tranzakcióban. Külön
        // hívásként mindkét sorrend hagyna egy rossz állapotot: vagy árva
        // hozzászólás egy elmozdult tételen, vagy indok nélküli visszaküldés.
        ...(input.to === "AWAITING_REVISION" && input.revisionNote?.trim()
          ? {
              note: {
                authorId: input.actorUserId,
                body: input.revisionNote.trim(),
              },
            }
          : {}),
      });
    } catch (error) {
      // A CIKK LÉPÉSE NEM LEHETETT (nincs törzs, nincs jóváhagyott változat):
      // az állapot sem mozdult, mert ugyanaz a tranzakció.
      if (
        error instanceof ArticleStepError ||
        error instanceof TeachingSourceStepError
      )
        throw new ConflictException(error.message);
      throw error;
    }

    if (!moved) {
      throw new ConflictException(
        "A tartalom időközben más állapotba került. Töltsd újra, mielőtt döntesz.",
      );
    }

    return { ok: true as const };
  }

  /**
   * EGY UJ TETEL FELVETELE A SORBA.
   *
   * A MENU MA URES, ES NEM AZERT, MERT ELROMLOTT. A modul nyolc vegpontja
   * mind OLVAS vagy LEPTET; letrehozo ut nem volt, a taroloban allo `create`
   * fuggvenynek nem volt hivoja. Balazs panasza szo szerint az volt, hogy
   * "semmi nincs benne, vagyis nincs benne adat" -- a felulet a sor olvaso es
   * jovahagyo felet mutatta, a bemenet hianyzott.
   *
   * A KEZDO ALLAPOT `DRAFTING`, ES EZ NEM A SEMA ALAPERTELMEZESE. A Prisma
   * oszlop `@default(IDEA)`, es az elso valasztas az lett volna, hogy hagyjuk
   * ugy. Megmerve viszont: az `IDEA` a `STATES_BY_ROLE` tablazat EGYIK
   * szerepenel sem szerepel, es a modulnak nincs "minden tetel" listaja. Egy
   * IDEA allapotu tetel tehat SENKI listajaban nem jelenne meg -- vagyis a
   * letrehozas pontosan azt a panaszt termelne ujra, amiert keszult: az adat
   * ott van, es nem latszik.
   *
   * `DRAFTING` allapotban a tetel a SZERZOJERE var, es azonnal megjelenik a
   * sajat "mi var ram" listajaban. Az atmenet-tablazat szerint az `IDEA ->
   * DRAFTING` ut letezik, tehat a `DRAFTING` nem megkerules, hanem ugyanannak
   * az utnak a kezdopontja, egy lepessel kesobbrol.
   *
   * AMIT EZ NEM OLD MEG, ES KIMONDOM: az OTLET rogzitese. Aki csak egy temat
   * akar feljegyezni, annak ma nincs helye, mert az `IDEA` lathatatlan. Ez
   * kulon munka (vagy egy otlet-lista, vagy az `IDEA` felvetele valamelyik
   * nezetbe), es NEM azert maradt ki, mert nem vettem eszre.
   */
  async create(input: {
    title: string;
    channel: ContentChannel;
    authorId: string;
    body?: string;
    imageRequired?: boolean;
    plannedFor?: string;
  }) {
    return this.beveszSorba(input, "DRAFTING");
  }

  /**
   * EGY OTLET FELJEGYZESE, ES EZ SAJAT NEVESITETT LEPES, NEM EGY PARAMETER.
   *
   * Ket ok, es a masodik a fontosabb:
   *
   * EGY: az allapotot a hivo nem valaszthatja meg. Ha a `create` kapna egy
   * `state` mezot, a jovahagyasi kapu az elso kenyelmes pillanatban
   * megkerulheto lenne egy "mar kesz" ertekkel. Ket kulon metodus (es ket kulon
   * vegpont) ugyanezt a ket lehetoseget adja, valasztas nelkul.
   *
   * KETTO: az otlet MAS DOLOG, nem egy hianyos vazlat. Egy vazlat a szerzojere
   * var; egy otlet SENKIRE nem var, es epp ettol nincs helye a "mi var ram"
   * listakban. A ket lepes kulon neve ezt a kulonbseget tartja fenn a kodban is.
   */
  async createIdea(input: {
    title: string;
    channel: ContentChannel;
    authorId: string;
  }) {
    return this.beveszSorba(input, "IDEA");
  }

  /**
   * EGY GEPI AGENS ALTAL BEADOTT TETEL, ES EZ IS SAJAT NEVESITETT LEPES.
   *
   * MIERT NEM A `create` KAPOTT EGY ALLAPOT-PARAMETERT: ugyanaz a ket ok, ami a
   * `createIdea`-nal all. Az allapotot a hivo nem valaszthatja meg -- egy
   * `state` mezovel a jovahagyasi kapu az elso kenyelmes pillanatban
   * megkerulheto lenne egy "mar kesz" ertekkel --, es a gepi beadas MAS DOLOG,
   * nem egy ember vazlata.
   *
   * MIERT `AWAITING_REVIEW` ES NEM `DRAFTING`: a `DRAFTING` a SZERZOJERE var, a
   * gepi uton pedig a szerzo maga a gep. A tetel ilyenkor az agens sajat
   * listajaban all, es a szerkesztoseg kepernyoje ures marad -- pontosan az a
   * panasz, amiert a bejarat keszult. Merve 2026-09-02 este: a bejarat HTTP
   * 201-et adott, a tetel letrejott, es a gazda kepernyoje nullat mutatott.
   * Helyesen.
   *
   * A LETREHOZAS NEM ATMENET, tehat a `canMove` tablazat nem all utban: a
   * tarolo kozvetlenul ir. Ettol viszont a kezdoallapot MEGVALASZTASA a mi
   * felelossegunk, es ezert all ra kulon allitas: az `AWAITING_REVIEW` a
   * `TRANSITIONS` ismert kulcsa, ket kimeno uttal -- nem zsakutca.
   *
   * AMIT EZ NEM OLD MEG, ES KIMONDOM, MERT MERTEM (2026-09-02, f2be6a55):
   * a `reviewerId` mezot ma SEMMI nem irja az egesz API-ban, a "mi var ram"
   * nezetek lektor-resze pedig arra a mezore szur. Egy lektor NELKULI
   * `AWAITING_REVIEW` tetel tehat egyik ilyen listaban sem jelenik meg. Ez az
   * allapot ettol MEGIS helyesebb a `DRAFTING`-nal: az igazat mondja (a tetel
   * lektoralasra var, nem a gep dolgozik rajta), es abban a pillanatban
   * lathatova valik, amint a tetel lektort kap. A lathatosag hianya kulon
   * hianyzo lepes, nem ennek a metodusnak a hibaja -- de nem is szabad
   * elhallgatni, mert enelkul valaki megoldottnak hinne.
   */
  async createForReview(input: {
    title: string;
    channel: ContentChannel;
    authorId: string;
    body?: string;
    imageRequired?: boolean;
    plannedFor?: string;
  }) {
    return this.beveszSorba(input, "AWAITING_REVIEW");
  }

  private async beveszSorba(
    input: {
      title: string;
      channel: ContentChannel;
      authorId: string;
      body?: string;
      imageRequired?: boolean;
      plannedFor?: string;
    },
    state: "DRAFTING" | "IDEA" | "AWAITING_REVIEW",
  ) {
    const title = input.title.trim();
    if (!title) throw new BadRequestException("A cim nem lehet ures.");

    return this.repository.create({
      title,
      channel: input.channel,
      // A SZERZO A LETREHOZO, es nem valaszthato: egy tetel, aminek a szerzoje
      // valaki mas, azonnal az O listajaban allna, anelkul hogy tudna rola.
      authorId: input.authorId,
      state,
      ...(input.body?.trim() ? { body: input.body.trim() } : {}),
      ...(input.imageRequired === undefined
        ? {}
        : { imageRequired: input.imageRequired }),
      ...(input.plannedFor ? { plannedFor: new Date(input.plannedFor) } : {}),
    });
  }

  /**
   * A GEPI UT JAVITASA: EGY BEADOTT TETEL SZOVEGE ATIRHATO, UJ TETEL NELKUL.
   *
   * === MIERT LETEZIK ===
   *
   * A gepi bejarat 2026-09-04-ig CSAK letrehozni tudott. Ha egy beadott
   * szovegben hiba maradt (peldaul belso jegyzet a vevonek szant cellaban), a
   * flotta semmilyen uton nem tudta javitani: az ujra-beadas duplikatumot csinal.
   * Merve ugyanaznap: modosito metodus SEHOL nem allt -- sem a gepi, sem az
   * EMBERI uton. Ez tehat az elso szoveg-modosito ut a Tartalom menuben.
   *
   * === MEDDIG SZABAD, ES MIERT MEGALLAS, NEM JELZES ===
   *
   * Az allapotletra: DRAFTING 1, AWAITING_REVISION 2, AWAITING_REVIEW 3,
   * AWAITING_APPROVAL 4, READY_TO_SEND 5, SCHEDULED 6, SENT 7. A javitas a
   * harmadikig megy at, folotte MEGALL.
   *
   * Az indok nem szimmetria, hanem az, hogy MELYIK TEVEDES MARAD REJTVE:
   *   - felesleges megallas  -> HANGOS: a hivo hibat kap, es szol;
   *   - csendben atirt, mar jovahagyott szoveg -> NEMA: senki nem keresi, es a
   *     kikuldott tartalomban jelenik meg.
   * Negyes szinttol felfele MAR EMBER mozditotta elore a tetelt, tehat amit
   * jovahagyott, nem az lenne, ami kimegy.
   *
   * Az AWAITING_REVISION SZANDEKOSAN benne van: az epp az az allapot, amikor
   * valaki VISSZAKULDTE javitasra -- ott a gepi javitas nem megkerules, hanem a
   * kert lepes.
   */
  async reviseFromAgent(input: {
    contentId: string;
    authorId: string;
    title?: string;
    body?: string;
  }) {
    const title = input.title?.trim();
    const body = input.body?.trim();
    if (title === undefined && body === undefined)
      throw new BadRequestException(
        "Adj meg legalább egy javítandó mezőt (cím vagy törzs).",
      );
    if (title !== undefined && !title)
      throw new BadRequestException("A cim nem lehet ures.");

    const item = await this.repository.detail(input.contentId);
    /*
      CSAK A SAJAT TETEL (barracuda a #2381 jovahagyasan): a gepi token azt a fiokot jelenti, amelyik a tetelt BEADTA. Egy masik
      szerzo (egy ember) tetelet atirni nem szabad, akkor sem, ha az azonositot ismeri: a tetel "nem talalhato", ugyanaz a 404, amit a
      visszaolvaso ad, es az ELSO ellenorzes, hogy a tetel allapota (409) se szivarogjon egy idegen tetelrol.
    */
    if (!item || item.authorId !== input.authorId)
      throw new NotFoundException("A tartalom nem található.");
    assertNotMirrored(item.origin);

    if (!AGENT_REVISABLE_STATES.includes(item.state))
      throw new ConflictException(
        `A tétel már a(z) ${item.state} állapotban van: gépi javítás csak ` +
          `${AGENT_REVISABLE_STATES.join(", ")} állapotban indulhat. ` +
          `Feljebb ember döntött róla, és azt egy gépi átírás elmosná.`,
      );

    /**
     * A NYOM A VALTOZAS ELOTT keszul, mert a REGI ertekekre is szuksege van --
     * es ugyanabban a tranzakcioban irodik, mint maga a javitas.
     *
     * HOSSZAKAT ir, nem szoveget: a teljes regi torzs ide masolva a
     * hozzaszolas-listat olvashatatlanna tenne, es a jovahagyo ugysem a
     * kulonbseget akarja itt elolvasni, hanem AZT TUDNI, hogy valtozott.
     */
    const valtozasok: string[] = [];
    if (title !== undefined && title !== item.title)
      valtozasok.push(`cím: "${item.title}" -> "${title}"`);
    if (body !== undefined && body !== (item.body ?? ""))
      valtozasok.push(
        `törzs: ${(item.body ?? "").length} karakterről ${body.length} karakterre`,
      );

    if (!valtozasok.length)
      throw new BadRequestException(
        "A megadott szöveg azonos a mostanival: nincs mit javítani.",
      );

    const sikerult = await this.repository.reviseText({
      id: input.contentId,
      allowedStates: AGENT_REVISABLE_STATES,
      data: {
        ...(title === undefined ? {} : { title }),
        ...(body === undefined ? {} : { body }),
      },
      note: {
        authorId: input.authorId,
        body: `Gépi javítás: ${valtozasok.join("; ")}.`,
      },
    });

    /**
     * A HAMIS VISSZATERES NEM "nem talaltuk": az allapot valtozott meg a
     * lekerdezesunk ota. Ugyanaz a 409, mint fent -- a hivonak ugyanaz a
     * teendoje.
     */
    if (!sikerult)
      throw new ConflictException(
        "A tétel állapota közben megváltozott, ezért a javítás nem indult el.",
      );

    return this.repository.detail(input.contentId);
  }

  async comment(input: { contentId: string; authorId: string; body: string }) {
    if (!input.body.trim())
      throw new BadRequestException("Az üres hozzászólás nem menthető.");
    await this.repository.detail(input.contentId).then((item) => {
      if (!item) throw new NotFoundException("A tartalom nem található.");
      assertNotMirrored(item.origin);
    });
    return this.repository.addComment({ ...input, body: input.body.trim() });
  }
}
