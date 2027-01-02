import {
  Body,
  Controller,
  Inject,
  Get,
  NotFoundException,
  Param,
  Optional,
  Put,
  BadRequestException,
} from "@nestjs/common";
import {
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from "class-validator";
import {
  plainTextToRichHtml,
  richHtmlToText,
  richImageIds,
  sanitizeRichHtml,
} from "@acropora/rich-text";
import {
  MAIL_TEMPLATE_EVENTS,
  MAIL_TEMPLATE_VARIABLES,
  isMailTemplateEvent,
  misplacedBlockVariables,
  mailTemplateEventVariables,
  PERMISSIONS,
  splitTemplateVariables,
  unknownTemplateVariables,
  type AuthenticatedUser,
} from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  AQUARIUM_MEASUREMENT_RESULT,
  DEFAULT_AQUARIUM_MEASUREMENT_RESULT_TEMPLATE,
} from "./aquarium-measurement-mail.service.js";
import {
  BILLING_DOCUMENT_MANUAL,
  BILLING_DOCUMENT_MANUAL_EN,
  BILLING_DOCUMENT_WEBSHOP_ORDER,
  BILLING_DOCUMENT_WEBSHOP_ORDER_EN,
  DEFAULT_BILLING_DOCUMENT_MANUAL_TEMPLATE,
  DEFAULT_BILLING_DOCUMENT_MANUAL_EN_TEMPLATE,
  DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_EN_TEMPLATE,
  DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_TEMPLATE,
} from "./billing-document-mail.content.js";
import { internalWorksheetLink } from "../../material-requests/material-request-link.js";
import {
  DEFAULT_QUOTE_SEND_TEMPLATE,
  QUOTE_SEND,
} from "./quote-mail.content.js";
import { TICKET_MAIL_ENV } from "./gmail-mail.sender.js";
import { MailImageRepository } from "./mail-image.repository.js";
import { partnerWorksheetLink } from "./partner-portal-link.js";
import { internalTicketLink } from "./ticket-link.js";
import { TicketMailRepository } from "./ticket-mail.repository.js";
import { webshopDefaultTemplate } from "./webshop-mail.content.js";
import {
  DEFAULT_MATERIAL_REQUEST_CREATED_TEMPLATE,
  DEFAULT_MATERIAL_REQUEST_RECEIVED_TEMPLATE,
  DEFAULT_MATERIAL_REQUEST_ASSIGNED_TEMPLATE,
  DEFAULT_MATERIAL_REQUEST_CLAIMED_TEMPLATE,
  DEFAULT_MATERIAL_REQUEST_ORDERED_TEMPLATE,
  DEFAULT_MATERIAL_REQUEST_CANCELLED_TEMPLATE,
  DEFAULT_SERVICE_JOB_OPENED_TEMPLATE,
  DEFAULT_WORKSHEET_SEND_FOR_SIGNATURE_TEMPLATE,
  DEFAULT_WORKSHEET_SIGNED_TEMPLATE,
  MATERIAL_REQUEST_CREATED,
  MATERIAL_REQUEST_RECEIVED,
  MATERIAL_REQUEST_ASSIGNED,
  MATERIAL_REQUEST_CLAIMED,
  MATERIAL_REQUEST_ORDERED,
  MATERIAL_REQUEST_CANCELLED,
  SERVICE_JOB_OPENED,
  WORKSHEET_SEND_FOR_SIGNATURE,
  WORKSHEET_SIGNED,
} from "./ticket-mail.service.js";

/** A szoveges torzs felso hatara -- a HTML-bol generalt valtozatra is all. */
const BODY_MAX = 10_000;

export class SaveMailTemplateDto {
  @IsString() @MinLength(1) @MaxLength(300) subject!: string;
  /**
   * HTML MENTESENEL FIGYELMEN KIVUL MARAD: a szerver a HTML-bol generalja. A
   * mezo ettol meg kotelezo, hogy a mai, szoveges hivok valtozatlanul
   * mukodjenek -- nekik ez az egyetlen torzs.
   */
  @IsString() @MinLength(1) @MaxLength(BODY_MAX) body!: string;
  /**
   * A FORMAZOTT TORZS. Hianyzo vagy `null`: szoveges sablon, es a korabbi HTML
   * TORLODIK -- lasd `TicketMailRepository.saveTemplate`.
   *
   * 50 000, A SZOVEGES HATAR OTSZOROSE: a HTML jeloles a szovegnel
   * bobeszedubb (`<p>`, `<span data-variable="...">`). A valodi korlat a
   * generalt szovegen all (`BODY_MAX`), es azt a mentes kulon meri.
   */
  @IsOptional()
  @ValidateIf((_objektum, ertek) => ertek !== null)
  @IsString()
  @MaxLength(50_000)
  bodyHtml?: string | null;
}

/** A link fajtaju valtozok: csak ezek allhatnak `href`-ben. */
const LINK_VALTOZOK = MAIL_TEMPLATE_VARIABLES.filter(
  (v) => v.kind === "link",
).map((v) => v.name);

/**
 * A LINK-VALTOZOK MINTAJA AZ ELONEZETHEZ -- UGYANAZZAL A FUGGVENNYEL ES
 * UGYANABBOL A KORNYEZETBOL, AMIBOL A VALODI LEVEL EPUL.
 *
 * Balazs kerdese, 2026-09-28 08:35 UTC: „a minta adatokban ez van. a tenyleges
 * levelbe is ezzel a domainnal megy ki?" -- az elonezet `os.acropora.hu`-t
 * mutatott, a valodi level `app.acropora.hu`-t kuld. A minta a feluleten allt,
 * kezzel beirva, es a HJ-szamot tette az utvonalba, holott a valodi link a
 * hibajegy AZONOSITOJAT viszi.
 *
 * Ezert a mintat nem a felulet irja, hanem a szerver adja: a webcim a sajat
 * kornyezetebol jon (elesben `app.acropora.hu`, stagingen a staging cime), az
 * utvonal pedig ugyanabbol a fuggvenybol, amit a kuldes hiv. Ha a `WEB_URL`
 * vagy a `PARTNER_URL` nincs beallitva, a minta URES -- pontosan ugy, mint a
 * valodi levelben.
 *
 * AZ AZONOSITO MINTA, NEM VALODI: egy cuid alaku, olvashato ertek, hogy az
 * utvonal alakja latsszon, de egyetlen letezo hibajegyre se mutasson.
 */
export const SAMPLE_SERVICE_JOB_ID = "cmgmintahibajegy0000000001";
export const SAMPLE_WORKSHEET_ID = "cmgmintamunkalap0000000001";

export function sampleLinks(environment: NodeJS.ProcessEnv) {
  return {
    jegy_linkje: internalTicketLink({
      webUrl: environment.WEB_URL,
      serviceJobId: SAMPLE_SERVICE_JOB_ID,
    }),
    munkalap_linkje: partnerWorksheetLink({
      partnerUrl: environment.PARTNER_URL,
      worksheetId: SAMPLE_WORKSHEET_ID,
    }),
    munkalap_belso_linkje: internalWorksheetLink({
      webUrl: environment.WEB_URL,
      worksheetId: SAMPLE_WORKSHEET_ID,
    }),
  };
}

/**
 * AZ ESEMENYHEZ TARTOZO KEZDO SZOVEG.
 *
 * NINCS `default` AG, es ez szandekos: egy uj esemeny felvetele a kozos
 * listaba MEGALLITJA a forditot itt. Egy `default` mellett az uj esemeny
 * csendben a MASIK esemeny sablonjat adna vissza -- es az a fajta hiba, ami
 * csak akkor derul ki, amikor valaki mar at is irta.
 */
function alapertelmezes(id: string): {
  subject: string;
  body: string;
  bodyHtml?: string;
} {
  /* the webshop's defaults are HTML, kept with their key (webshop-mail.content.ts) */
  const webshop = webshopDefaultTemplate(id);
  if (webshop) return webshop;
  switch (id) {
    case WORKSHEET_SIGNED:
      return DEFAULT_WORKSHEET_SIGNED_TEMPLATE;
    case SERVICE_JOB_OPENED:
      return DEFAULT_SERVICE_JOB_OPENED_TEMPLATE;
    case WORKSHEET_SEND_FOR_SIGNATURE:
      return DEFAULT_WORKSHEET_SEND_FOR_SIGNATURE_TEMPLATE;
    case MATERIAL_REQUEST_CREATED:
      return DEFAULT_MATERIAL_REQUEST_CREATED_TEMPLATE;
    case MATERIAL_REQUEST_RECEIVED:
      return DEFAULT_MATERIAL_REQUEST_RECEIVED_TEMPLATE;
    case MATERIAL_REQUEST_CLAIMED:
      return DEFAULT_MATERIAL_REQUEST_CLAIMED_TEMPLATE;
    case MATERIAL_REQUEST_ASSIGNED:
      return DEFAULT_MATERIAL_REQUEST_ASSIGNED_TEMPLATE;
    case MATERIAL_REQUEST_ORDERED:
      return DEFAULT_MATERIAL_REQUEST_ORDERED_TEMPLATE;
    case MATERIAL_REQUEST_CANCELLED:
      return DEFAULT_MATERIAL_REQUEST_CANCELLED_TEMPLATE;
    case AQUARIUM_MEASUREMENT_RESULT:
      return DEFAULT_AQUARIUM_MEASUREMENT_RESULT_TEMPLATE;
    case BILLING_DOCUMENT_MANUAL:
      return DEFAULT_BILLING_DOCUMENT_MANUAL_TEMPLATE;
    case BILLING_DOCUMENT_MANUAL_EN:
      return DEFAULT_BILLING_DOCUMENT_MANUAL_EN_TEMPLATE;
    case BILLING_DOCUMENT_WEBSHOP_ORDER:
      return DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_TEMPLATE;
    case BILLING_DOCUMENT_WEBSHOP_ORDER_EN:
      return DEFAULT_BILLING_DOCUMENT_WEBSHOP_ORDER_EN_TEMPLATE;
    case QUOTE_SEND:
      return DEFAULT_QUOTE_SEND_TEMPLATE;
    default:
      throw new NotFoundException("Nincs ilyen levélsablon.");
  }
}

/**
 * A SABLON OLVASASA ES IRASA -- A SZERKESZTO FELULET EZEN FOGJA MEGFOGNI.
 *
 * A FELULETET NEM EPITEM MEG (acrobot kikotese, 2026-09-21): az webes munka es
 * kulon kartyat kap.
 *
 * A VALTOZO-LISTA A SABLONNAL EGYUTT UTAZIK, es ez a fontos resz. acrobot
 * szerint a negy kikotese kozul ez a legfontosabb: "egy behelyettesito nyelv,
 * aminek a szotara nincs kiirva, hasznalhatatlan". Ha a felulet kezzel irt
 * listat mutatna, az elso uj valtozonal ketté valna a motortol -- igy
 * SZERKEZETILEG nem tud elcsuszni.
 */
@Controller("notifications/mail-templates")
export class MailTemplateController {
  constructor(
    private readonly repository: TicketMailRepository,
    /*
      A KEPEK TAROLOJA (2026-09-28). A mentes ezzel meri, hogy a HTML-ben
      hivatkozott kepek leteznek -- egy nem letezo kep a kuldest allitana meg.
    */
    @Inject(MailImageRepository)
    private readonly images: Pick<MailImageRepository, "existingIds">,
    /*
      UGYANAZ A KORNYEZET, AMIT A KULDO SZOLGALTATASOK LATNAK (`TICKET_MAIL_ENV`,
      hianyaban `process.env`) -- a minta-link ebbol epul.
    */
    @Optional()
    @Inject(TICKET_MAIL_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  /**
   * THE LIST'S STATUS: every event, whether its text is the default or a
   * stored one, and when that was saved. One call for the list, instead of
   * one read per template.
   */
  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async list() {
    const tarolt = new Map(
      (await this.repository.templateStates()).map((s) => [s.id, s.updatedAt]),
    );
    return MAIL_TEMPLATE_EVENTS.map((esemeny) => {
      const mentve = tarolt.get(esemeny.id);
      return {
        id: esemeny.id,
        source: mentve ? ("stored" as const) : ("default" as const),
        updatedAt: mentve ? mentve.toISOString() : null,
      };
    });
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async read(@Param("id") id: string) {
    /*
      AZ ISMERT ESEMENYEK LISTAJA A KOZOS CSOMAGBOL JON, NEM EGY ITTENI
      SZTRINGBOL.

      2026-09-22-ig pontosan EGY azonositot fogadott el ez a vegpont. Balazs
      tobb sablont kert, es a lista attol tobb, hogy VAN kuldesi ut hozza --
      ezert a vegpont ugyanazt a listat kerdezi, amit a felulet valasztoja
      mutat. Ket masolat pontosan ott csuszna szet, ahol senki nem nezi: egy
      felveheto nev, amire semmi nem kuld.
    */
    if (!isMailTemplateEvent(id))
      throw new NotFoundException("Nincs ilyen levélsablon.");
    const tarolt = await this.repository.template(id);
    const alap = alapertelmezes(id);
    return {
      id,
      /*
        A TAROLT SOR HIANYA NEM HIBA: amig senki nem irt sajatot, a kodban allo
        alapertelmezes el. A `source` mezo megmondja, MELYIKET latja a
        szerkeszto -- enelkul az elso mentes elott nem derulne ki, hogy amit
        olvas, azt meg senki nem irta.
      */
      source: tarolt ? "stored" : "default",
      ...(tarolt ?? alap),
      /*
        KIFEJEZETTEN `null`, HA NINCS. Az alapertelmezesnek nincs HTML-je, es a
        szerkesztonek tudnia kell, hogy a `body`-t kell-e atalakitania -- egy
        hianyzo kulcs es egy `null` itt ugyanazt jelenti, de a `null` kiirva all.
      */
      bodyHtml: tarolt ? (tarolt.bodyHtml ?? null) : (alap.bodyHtml ?? null),
      /*
        AZ ALAPERTELMEZES A TAROLT ERTEK MELLE MEGY, NEM HELYETTE.

        2026-09-21-ig a valasz a kettot EGYMAST KIZAROAN adta: vagy a tarolt
        sort, vagy a kodban allot. Az elso mentes utan tehat az alapertelmezes
        ELERHETETLENNE valt -- nem azert, mert eltunt (ott all a kodban), hanem
        mert semmi nem adta oda a szerkesztonek.

        EGYIRANYU AJTO VOLT: aki atirta a sablont, es vissza akart terni, nem
        tudott. Es a kar nem hangos -- a lap tovabbra is mukodik, csak egy
        lehetoseg nincs.

        MIERT NEM TORLO VEGPONT: egy `DELETE` a tarolt sort szuntetne meg, es
        ezzel a "ki es mikor irta at" nyomat is. A visszaallitas igy MENTES
        marad: lathato, szerzos, visszakereseheto -- es a szerkeszto latja, mit
        ment, mielott megnyomja.
      */
      defaultTemplate: alap,
      /** A link-valtozok mintaja: a valodi level webcimevel es utvonalaval. */
      sampleLinks: sampleLinks(this.environment),
      // only what THIS event's send path fills in (2026-09-29)
      variables: mailTemplateEventVariables(id),
    };
  }

  @Put(":id")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  async save(
    @Param("id") id: string,
    @Body() input: SaveMailTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!isMailTemplateEvent(id))
      throw new NotFoundException("Nincs ilyen levélsablon.");

    /*
      AZ ELGEPELT VALTOZO ITT DERUL KI, NEM A VEVO LEVELEBEN.

      Ugyanaz a motor meri, ami kuldeskor helyettesit, tehat a ket valasz nem
      tud elcsuszni. Enelkul egy elgepelt nev csak a kovetkezo valodi kuldeskor
      bukna ki, amikor mar senki nem emlekszik ra, hogy a sablont atirtak.
    */
    const torzs = input.bodyHtml
      ? formazottTorzs(input.bodyHtml)
      : { body: input.body, bodyHtml: null };

    /*
      A HIVATKOZOTT KEP LETEZIK -- ITT DERUL KI, NEM A KULDESKOR. A kuldo burok
      egy hianyzo kepnel megallitja a levelet (lasd `inline-image.mail-sender.ts`),
      tehat egy ilyen sablon MINDEN levele elmaradna.
    */
    const kepek = torzs.bodyHtml ? richImageIds(torzs.bodyHtml) : [];
    if (kepek.length) {
      const letezo = await this.images.existingIds(kepek);
      const hianyzo = kepek.filter((id) => !letezo.has(id));
      if (hianyzo.length)
        throw new BadRequestException(
          `A sablon olyan képre hivatkozik, ami nem létezik: ${hianyzo.join(", ")}. Töltsd fel újra, és illeszd be a listából.`,
        );
    }

    /*
      AZ ESEMENY VALTOZOI, NEM A KOZOS LISTA. 2026-09-29-ig a kozos listahoz
      mert, igy a `{{kuldo_neve}}` (a vizmeres-level valtozoja) atment az
      alairasi es az "anyag beerkezett" sablon menteSEN, es mindket level
      kimaradt elesen: a kuldesi ut nem adta.
    */
    const esemenyValtozok = mailTemplateEventVariables(id);
    const hasznalhato = esemenyValtozok.map((v) => v.name);
    const ismeretlen = [
      ...unknownTemplateVariables(input.subject, hasznalhato),
      ...unknownTemplateVariables(torzs.bodyHtml ?? torzs.body, hasznalhato),
    ];
    if (ismeretlen.length)
      throw new BadRequestException(
        `Ebben a levélben nem használható változó: ${[...new Set(ismeretlen)].join(", ")}. Ennél a levélnél használható: ${hasznalhato.join(", ")}.`,
      );

    /*
      A BLOCK IS SYSTEM-BUILT MARKUP: it stands alone in a paragraph, and never
      in the subject (a header line). Checked here, so the webshop's mail is
      not the place it turns out.
    */
    const blokkok = esemenyValtozok
      .filter((v) => v.kind === "block")
      .map((v) => v.name);
    const targyBlokk = blokkok.filter((n) =>
      new RegExp(`\\{\\{\\s*${n}\\s*\\}\\}`).test(input.subject),
    );
    if (targyBlokk.length)
      throw new BadRequestException(
        `A tárgyban nem állhat blokk: ${targyBlokk.map((n) => `{{${n}}}`).join(", ")}.`,
      );
    const rosszHelyen = misplacedBlockVariables(
      torzs.bodyHtml ??
        plainTextToRichHtml(torzs.body, { variables: hasznalhato }),
      blokkok,
    );
    if (rosszHelyen.length)
      throw new BadRequestException(
        `A blokk csak külön bekezdésben állhat: ${rosszHelyen.map((n) => `{{${n}}}`).join(", ")}. Tedd egy üres sorba, szöveg nélkül.`,
      );

    await this.repository.saveTemplate({
      id,
      subject: input.subject,
      ...torzs,
      updatedByUserId: user.id,
    });
    return { ok: true };
  }
}

/**
 * A FORMAZOTT TORZS MENTESE: TISZTITAS, KET ELLENORZES, ES A SZOVEGES VALTOZAT.
 *
 * A TISZTITAS ITT IS FUT, NEM CSAK KULDESKOR. A szerkeszto semaja nem kontroll
 * (a vegpont kozvetlenul is hivhato), es a tarolt HTML-t a felulet vissza is
 * tolti -- egy tisztitatlan sor a szerkesztoben is megjelenne.
 *
 * A LINK-VALTOZO MENTESKOR MEG HELYORZO (`href="{{jegy_linkje}}"`), tehat a
 * tisztito nevesitve engedi at a link fajtajuakat. Kuldeskor mar nem: ott a
 * helyorzo ki van cserelve.
 */
function formazottTorzs(nyers: string): { body: string; bodyHtml: string } {
  const bodyHtml = sanitizeRichHtml(nyers, { hrefPlaceholders: LINK_VALTOZOK });

  /*
    A FORMAZAS ALTAL KETTEVAGOTT VALTOZO NEM MEHET AT. A HTML-en a minta nem
    illeszkedik ra, tehat kuldeskor NYERSEN menne ki, es az ismeretlen-nev
    ellenorzes sem latna -- a nevet ezert itt nevezzuk meg, nem a vevo
    levelebol derul ki.
  */
  const kettevagott = splitTemplateVariables(bodyHtml);
  if (kettevagott.length)
    throw new BadRequestException(
      `A formázás kettévágta ezt a változót: ${kettevagott.map((n) => `{{${n}}}`).join(", ")}. Töröld és illeszd be újra a változót.`,
    );

  const body = richHtmlToText(bodyHtml, { hrefPlaceholders: LINK_VALTOZOK });
  if (!body.trim()) throw new BadRequestException("A levél törzse üres.");
  if (body.length > BODY_MAX)
    throw new BadRequestException(
      `A levél szövege túl hosszú: ${body.length} karakter, a határ ${BODY_MAX}.`,
    );
  return { body, bodyHtml };
}
