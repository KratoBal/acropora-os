import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { Public } from "../auth/decorators/public.decorator.js";
import { ContentAgentGuard } from "./content-agent.guard.js";
import { ContentMirrorGuard } from "./content-mirror.guard.js";
import { ContentMirrorService } from "./content-mirror.service.js";
import { ContentService } from "./content.service.js";
import { ContentAgentReviseDto, ContentCreateDto } from "./dto/content.dto.js";
import {
  ContentMirrorDto,
  ContentMirrorPairDto,
  ContentMirrorReconcileDto,
} from "./dto/content-mirror.dto.js";
import { ContentPairingService } from "./content-pairing.service.js";

/**
 * A GÉPI ÁGENSEK BEJÁRATA. Külön vezérlő, külön őrző, ugyanaz a szolgáltatás.
 *
 * A `@Public()` CSAK annyit mond, hogy a globális `AuthGuard` álljon félre -- az
 * útvonal nem nyilvános. A `ContentAgentGuard` őrzi, és az ellenőrzést ő végzi,
 * beleértve a jogosultságot is, mert a `@Public()` a `PermissionGuard`-ot is
 * kiveszi az útból.
 *
 * MIÉRT KÜLÖN VEZÉRLŐ, ÉS NEM EGY ÚJABB METÓDUS A MEGLÉVŐBEN: a `@Public()` és
 * a `@UseGuards()` az egész osztályra szól. Egy vegyes vezérlőben egyetlen
 * elgépelés az emberi végpontokat is nyilvánossá tenné -- és a hiba
 * pontosan olyan csendes lenne, mint amilyen súlyos.
 *
 * MÁS SZOLGÁLTATÁS-METÓDUST HÍV, MINT AZ EMBERI ÚT, ÉS EZ A KÜLÖNBSÉG A LÉNYEG.
 * Az emberi űrlap `DRAFTING` állapotba teszi a tételt, és az helyes: egy ember
 * tényleg dolgozik még rajta. A gépi úton viszont a szerző maga a gép, tehát a
 * "vár a szerzőjére" állapot zsákutca -- a tétel az ágens listájában állna, és
 * a szerkesztőség képernyője üres maradna. Mérve 2026-09-02 este: a bejárat
 * HTTP 201-et adott, a tétel létrejött, és a gazda képernyője nullát mutatott.
 * Helyesen: a kézbesítés hiányzott, nem a bejárat.
 *
 * Ezért a gépi út `createForReview`-t hív, ami `AWAITING_REVIEW` állapotba tesz.
 * Balázs jóváhagyása erre, szó szerint: "jovahagyom" (2026-09-02 22:51, Discord),
 * acrobot közvetítésével.
 *
 * A szerző továbbra is a hívó -- az ágens saját fiókja --, mert az őrző azt
 * oldotta fel a tokenből, és egy tétel, aminek a szerzője valaki más, azonnal
 * az Ő listájában állna anélkül, hogy tudna róla.
 */
@Public()
@UseGuards(ContentAgentGuard)
@Controller("content/agent")
export class ContentAgentController {
  constructor(
    private readonly service: ContentService,
    private readonly mirror: ContentMirrorService,
    private readonly pairing: ContentPairingService,
  ) {}

  /**
   * A HÍVÓ SAJÁT BEADÁSAI (card c5a8e6d6): a gépi bejárat eddig egyirányú volt, beírni lehetett, a választ nem. CSAK olvas, ugyanaz
   * az őrző, és csak a hívó tételeit adja.
   */
  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.agentItems(user.id);
  }

  /** EGY SAJÁT BEADÁS: szöveg, állapot, jóváhagyási napló, hozzászólások. Más szerző tétele 404. */
  @Get(":id")
  read(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.agentItem(id, user.id);
  }

  /**
   * A TÜKÖR BEHÚZÁSA (task tartalom-b-s2): a külső felületen MÁR meglévő posztok létrehozása vagy frissítése tükrözött sorként, idempotensen.
   * Saját, másodikként a `ContentMirrorGuard` mögött (a token a tükör-engedélylistán is rajta kell legyen), és a `@Post("mirror")` a gyökér
   * `@Post()`-tól külön útvonal: egy vázlat-beadó token ide nem jut el.
   */
  @UseGuards(ContentMirrorGuard)
  @Post("mirror")
  syncMirror(
    @Body() input: ContentMirrorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.mirror.sync({
      channel: input.channel,
      actorUserId: user.id,
      items: input.items.map((item) => ({
        channel: input.channel,
        externalPostId: item.externalPostId,
        externalUrl: item.externalUrl ?? null,
        title: item.title,
        body: item.body ?? null,
        state: item.state,
        at: new Date(item.at),
        // absent stays absent (the sender's switch is off: nothing changes); null is "no usable image"
        ...(item.imageUrl !== undefined ? { imageUrl: item.imageUrl } : {}),
      })),
    });
  }

  /**
   * PONTOS PÁR megerősítés nélkül (S2b): egy eszköz, ami a tartalom-azonosítót és a poszt azonosítóját is pontosan ismeri. Ugyanaz a tükör-kapu
   * mögött, mint a többi tükör-útvonal. A javaslat megerősítése az EMBER útja (`ContentPairingController`), nem ez.
   */
  @UseGuards(ContentMirrorGuard)
  @Post("mirror/pair")
  pairExact(
    @Body() input: ContentMirrorPairDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pairing.pairExact({
      contentId: input.contentId,
      actorUserId: user.id,
      post: {
        channel: input.channel,
        externalPostId: input.externalPostId,
        externalUrl: input.externalUrl ?? null,
        state: input.state,
        at: new Date(input.at),
      },
    });
  }

  /** Az eltűnt ütemezett tükrözött posztok elvetése, CSAK teljes olvasás után (`complete`). */
  @UseGuards(ContentMirrorGuard)
  @Post("mirror/reconcile")
  reconcileMirror(
    @Body() input: ContentMirrorReconcileDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.mirror.reconcileScheduled({
      channel: input.channel,
      complete: input.complete,
      seenIds: input.seenIds,
      actorUserId: user.id,
    });
  }

  @Post()
  create(
    @Body() input: ContentCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.createForReview({ ...input, authorId: user.id });
  }

  /**
   * EGY MAR BEADOTT TETEL SZOVEGENEK JAVITASA.
   *
   * MIERT `PATCH` ES NEM UJABB `POST`: a mai allapot pontosan azert fajt, mert
   * az egyetlen gepi ut LETREHOZ. Egy javitas, ami uj tetelt szul, duplikatumot
   * csinal -- es arrol mar kulon kartya all. A `PATCH` a szerzodesben is
   * kimondja, hogy ugyanazt a tetelt irjuk at, nem ujat keszitunk.
   *
   * A SZERZO ITT IS A HIVO, ugyanabbol az okbol, mint a letrehozasnal: az orzo
   * a tokenbol oldotta fel, es a nyom-hozzaszolas az O neveben all -- a
   * jovahagyo igy latja, KI irta at a szoveget.
   */
  @Patch(":id")
  revise(
    @Param("id") id: string,
    @Body() input: ContentAgentReviseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.reviseFromAgent({
      ...input,
      contentId: id,
      authorId: user.id,
    });
  }
}
