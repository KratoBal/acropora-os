import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Logger,
  Optional,
  Post,
  UnprocessableEntityException,
  UseGuards,
} from "@nestjs/common";
import {
  WEBSHOP_MAIL_KEYS,
  parseWebshopMailFacts,
  WEBSHOP_LEGAL_TEST_VERSION,
  WEBSHOP_LEGAL_VERSIONS,
  webshopLegalSendRefusal,
  webshopLegalVersionKnown,
  webshopMailKey,
} from "@acropora/types";

import { Public } from "../../auth/decorators/public.decorator.js";
import { webshopDefaultTemplate } from "../../notifications/mail/webshop-mail.content.js";
import { renderWebshopMail } from "../../notifications/mail/webshop-mail.render.js";
import { TicketMailRepository } from "../../notifications/mail/ticket-mail.repository.js";
import {
  WEBSHOP_MAIL_ENVIRONMENT,
  WEBSHOP_MAIL_FACTS_VERSION,
  webshopMailUsageGuidesOn,
} from "./webshop-mail.config.js";
import { WebshopLegalRepository } from "../../webshop-legal/webshop-legal.repository.js";
import { WebshopMailGuard } from "./webshop-mail.guard.js";

/**
 * THE WEBSHOP ASKS, THE OS RENDERS (Balazs, 2026-10-05 20:11 UTC).
 *
 * The webshop posts `{ template, facts_version, facts }` with the facts it
 * builds for the mail; the answer is the mail as the customer gets it. The
 * webshop sends the HTML unchanged: sanitizing happens here, in one place.
 *
 * THE STATUS CODES TELL THE WEBSHOP WHAT TO DO (murena 26552):
 *   400  the request is wrong (template, version, a fact)  -> raise, do not retry
 *   422  the stored template cannot be rendered           -> raise, do not retry
 *   401  the token                                        -> raise
 *   5xx  anything else                                    -> retry
 * Every refusal carries a one-sentence Hungarian `message`; the OS shows it
 * next to the stuck mail.
 *
 * Read-only: it renders, it does not send and does not store anything.
 */
@Controller("integrations/webshop-mail")
@Public()
@UseGuards(WebshopMailGuard)
export class WebshopMailController {
  private readonly logger = new Logger(WebshopMailController.name);

  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    private readonly templates: TicketMailRepository,
    @Optional()
    @Inject(WEBSHOP_MAIL_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
    /*
      THE LEGAL TEXTS THE SETTINGS PAGE SAVES (acrobot 77757). Optional only so a test can build the controller without a database: with none
      every legal block is the code's marked placeholder, which holds a live confirmation (the safe side).
    */
    @Optional()
    private readonly legal?: WebshopLegalRepository,
  ) {
    this.environment = environment ?? process.env;
  }

  @Post("render")
  @HttpCode(200)
  async render(@Body() body: unknown) {
    const request =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};
    if (request.facts_version !== WEBSHOP_MAIL_FACTS_VERSION)
      throw new BadRequestException(
        `A facts_version ${WEBSHOP_MAIL_FACTS_VERSION} kell, a kérésben ${JSON.stringify(request.facts_version ?? null)} áll.`,
      );
    const parsed = parseWebshopMailFacts(request.template, request.facts);
    if (!parsed.ok)
      throw new BadRequestException(`Hibás kérés: ${parsed.error}.`);

    /*
      NO CONFIRMATION WITH PLACEHOLDER LEGAL TEXTS (card d3ccef2e): a 422, so
      the shop holds the mail and raises it instead of retrying. Logged here
      with the version only, no customer data: the shop's queue has the order.
    */
    const legalTexts =
      parsed.facts.template === "order-placed"
        ? ((await this.legal?.texts()) ?? {})
        : {};
    const legalVersions =
      parsed.facts.template === "order-placed"
        ? ((await this.legal?.versionLabels()) ?? {})
        : {};
    let renderTexts = legalTexts;
    if (parsed.facts.template === "order-placed") {
      const refusal = webshopLegalSendRefusal(
        parsed.facts.legal_version,
        legalTexts,
        undefined,
        legalVersions,
      );
      if (refusal) {
        this.logger.warn(
          `order-placed held: legal version ${JSON.stringify(parsed.facts.legal_version)} still has placeholders`,
        );
        throw new UnprocessableEntityException(refusal);
      }
      /*
        A LIVE CONFIRMATION IS GOING OUT WITH THIS VERSION: it is locked from now on (acrobot 77794, 2026-12-22), and the mail carries the texts READ UNDER THAT LOCK
        (barracuda, #3634): reading them before and stamping after would let a save land in between, and the mail would carry the old text while the version locks with
        the new one. The judgement above was on texts read without the lock, so it is made again on the locked ones; a version that is not complete then is not
        stamped (a held mail must not lock it). If the stamp cannot be written this throws (a 5xx: the shop retries): sending without it would leave a version that has
        gone out and is still editable. The test shop's version is never locked (it sends all day with marked placeholders).
      */
      const sent = parsed.facts.legal_version?.trim();
      /*
        Only a version the OS KNOWS is stamped: the refusal above leaves an unknown id to the renderer (a 422 there), and a stamp would CREATE a row for it.
      */
      if (
        this.legal &&
        sent &&
        sent !== WEBSHOP_LEGAL_TEST_VERSION &&
        webshopLegalVersionKnown(sent, legalVersions)
      ) {
        const locked = await this.legal.stampAndRead(
          sent,
          legalVersions[sent]?.label ??
            WEBSHOP_LEGAL_VERSIONS[sent]?.label ??
            sent,
          (texts) =>
            webshopLegalSendRefusal(sent, texts, undefined, legalVersions) ===
            null,
        );
        if (!locked.stamped) {
          this.logger.warn(
            `order-placed held: legal version ${JSON.stringify(sent)} changed to incomplete while it was being rendered`,
          );
          throw new UnprocessableEntityException(
            webshopLegalSendRefusal(
              sent,
              locked.texts,
              undefined,
              legalVersions,
            ) ?? "A jogi szövegek közben hiányossá váltak.",
          );
        }
        renderTexts = locked.texts;
      }
    }

    /*
      THE LANGUAGE PICKS THE KEY (card d5c6befd): an English order reads the
      English twin (`<KEY>_EN`), stored text first, then its English default.
      With neither, the Hungarian mail is rendered (a missing English text must
      not hold a customer's mail back), but then the facts are rendered as
      Hungarian too, so the page language and the words agree.
    */
    const lookup = async (key: string) => {
      const stored = await this.templates.template(key);
      return { stored, template: stored ?? webshopDefaultTemplate(key) };
    };
    const hungarianKey = WEBSHOP_MAIL_KEYS[parsed.facts.template];
    const englishKey = webshopMailKey(
      parsed.facts.template,
      parsed.facts.locale,
    );
    const english =
      englishKey === hungarianKey ? null : await lookup(englishKey);
    const useEnglish = english !== null && english.template !== null;
    const key = useEnglish ? englishKey : hungarianKey;
    const found = useEnglish && english ? english : await lookup(hungarianKey);
    const rendered = useEnglish
      ? parsed.facts
      : { ...parsed.facts, locale: "hu" as const };
    /*
      THE USAGE GUIDES (V3.3): only behind the switch, and only for an order
      placed in Hungarian. The ORDER's language decides, read before the
      fallback above: an English order rendered with the Hungarian template
      must not get the Hungarian-only section.
    */
    const facts =
      rendered.template === "order-shipped" &&
      rendered.shipped.usage_guides !== undefined &&
      !(
        webshopMailUsageGuidesOn(this.environment) &&
        parsed.facts.locale !== "en"
      )
        ? {
            ...rendered,
            shipped: { ...rendered.shipped, usage_guides: undefined },
          }
        : rendered;
    const { stored, template } = found;
    /* every webshop key has a default; a missing one is a code error, a 500 */
    if (!template) throw new Error(`No default template for ${key}`);

    const mail = renderWebshopMail(template, facts, renderTexts, legalVersions);
    if (!mail.ok) throw new UnprocessableEntityException(mail.reason);
    return {
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      customized: stored !== null,
    };
  }
}
