import { randomUUID } from "node:crypto";

import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import {
  billingEmailModeFor,
  type AuthenticatedUser,
  type BillingDocumentDetail,
  type BillingEmailStatus,
} from "@acropora/types";

import { budapestDayKey } from "../../dashboard/budapest-day.js";
import { BillingDocumentEmailDraftService } from "../billing-document-email-draft.service.js";
import {
  BillingDocumentEmailService,
  isUnansweredLetter,
} from "../billing-document-email.service.js";
import { BillingDocumentIssueService } from "../billing-document-issue.service.js";
import { BillingDocumentsService } from "../billing-documents.service.js";
import { ProformaAutoAdvanceRepository } from "./proforma-auto-advance.repository.js";
import {
  autoAdvanceDecision,
  autoAdvanceLineText,
  autoAdvanceMode,
  autoAdvanceRoundText,
} from "./proforma-auto-advance.rules.js";

export const AUTO_ADVANCE_ENV = Symbol("AUTO_ADVANCE_ENV");

/** Egy díjbekérő kimenete egy körben (a napló és a teszt olvassa; ügyféladat nincs benne). */
export type AutoAdvanceLine =
  | { proformaId: string; outcome: "SKIPPED"; reason: string }
  | { proformaId: string; outcome: "WOULD_ISSUE"; paidOn: string }
  | { proformaId: string; outcome: "TAKEN" }
  | {
      proformaId: string;
      outcome: "ISSUED";
      advanceId: string;
      paidOn: string;
      /** a kiküldés hibája, ha a levél nem ment ki (a számla kész) */
      mailError: string | null;
    }
  | { proformaId: string; outcome: "FAILED"; error: string };

export type AutoAdvanceRun =
  | { kind: "disabled" }
  | { kind: "ran"; mode: "observe" | "on"; lines: AutoAdvanceLine[] };

/** The person-facing sentence of a failure: an HTTP refusal's own text, anything else named, not shown raw. */
function failureText(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const message =
      typeof body === "string" ? body : (body as { message?: unknown }).message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.join(" ");
  }
  return `váratlan hiba (${error instanceof Error ? error.name : "UNKNOWN"})`;
}

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJA, EGY KÖR (kártya ac1ac9b8; a szabály `proforma-auto-advance.rules.ts`, a terv
 * agents/nautilus/atadas/auto-eloleg/terv.md). Díjbekérőnként:
 *   1. a döntés a feed fizetési adatából (kifizetve, nem sztornózott, azonos pénznem és bruttó, az ablakon belül);
 *   2. observe módban csak a napló;
 *   3. a FOGLALÁS a kiállítás előtt (`ProformaAutoAdvance`, a díjbekérő a kulcs): egy másik futás vagy egy korábbi próbálkozás
 *      után nem foglal, tehát egy díjbekérőhöz legfeljebb egy kísérlet, és egy elbukott sem ismétlődik magától;
 *   4. az Autokassza-ellenőrzés: ha a Számlázz.hu-ban már áll erre a díjbekérőre nem saját számla, nem állít ki;
 *   5. az előleg a kézi gomb útján (`advanceFromProforma`: determinisztikus azonosító, a díjbekérő tételei), teljesítés és határidő
 *      a fizetés napja, és a meglévő kiállítás (ablak nélküli belső hívóként, a rendszer-szereplővel);
 *   6. a kiküldés a meglévő úton, a bizonylat nyelvén, a vevő címére. A kiküldés hibája a számlát nem vonja vissza: a jelölésre
 *      kerül (a díjbekérő lapján látszik), és a levél a bizonylat lapjáról kézzel kiküldhető. Magától nem ismétlődik.
 * A kör hibája díjbekérőnként marad: egy elbukott díjbekérő nem állítja meg a többit.
 */
@Injectable()
export class ProformaAutoAdvanceService {
  private readonly logger = new Logger(ProformaAutoAdvanceService.name);

  constructor(
    private readonly repository: ProformaAutoAdvanceRepository,
    private readonly documents: BillingDocumentsService,
    private readonly issuing: BillingDocumentIssueService,
    private readonly email: BillingDocumentEmailService,
    private readonly drafts: BillingDocumentEmailDraftService,
    @Optional()
    @Inject(AUTO_ADVANCE_ENV)
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  async runOnce(
    now: Date = new Date(),
    proformaId?: string,
  ): Promise<AutoAdvanceRun> {
    const mode = autoAdvanceMode(this.environment);
    if (mode === "off") return { kind: "disabled" };
    const today = budapestDayKey(now);
    const lines: AutoAdvanceLine[] = [];
    const candidates = await this.repository.candidates(now, proformaId);
    let actor: AuthenticatedUser | null | undefined;
    for (const candidate of candidates) {
      const decision = autoAdvanceDecision(candidate, today);
      if (decision.kind === "skip") {
        lines.push({
          proformaId: candidate.proformaId,
          outcome: "SKIPPED",
          reason: decision.reason,
        });
        continue;
      }
      if (mode === "observe") {
        lines.push({
          proformaId: candidate.proformaId,
          outcome: "WOULD_ISSUE",
          paidOn: decision.paidOn,
        });
        continue;
      }
      if (
        !(await this.repository.claim(candidate.proformaId, decision.paidOn))
      ) {
        lines.push({ proformaId: candidate.proformaId, outcome: "TAKEN" });
        continue;
      }
      actor ??= await this.repository.actor();
      lines.push(
        await this.issueOne(candidate.proformaId, decision.paidOn, actor, now),
      );
    }
    // every proforma looked at, the skipped ones with their reason, and the round's summary (acrobot 75343: observe was blind)
    for (const line of lines) this.logger.log(autoAdvanceLineText(mode, line));
    this.logger.log(autoAdvanceRoundText(mode, lines));
    return { kind: "ran", mode, lines };
  }

  /** The claimed proforma's advance: issued, or the reason it is not, written on its claim row. */
  private async issueOne(
    proformaId: string,
    paidOn: string,
    actor: AuthenticatedUser | null,
    now: Date,
  ): Promise<AutoAdvanceLine> {
    const fail = async (error: string, advanceId: string | null = null) => {
      await this.repository.finish(proformaId, {
        state: "FAILED",
        advanceId,
        error,
      });
      return { proformaId, outcome: "FAILED" as const, error };
    };
    if (!actor)
      return fail(
        "Az automatikus számlázás szereplője hiányzik vagy ki van kapcsolva (system-auto-billing).",
      );
    const foreign = await this.repository.foreignInvoices(proformaId);
    if (foreign.length > 0)
      return fail(
        `A Számlázz.hu-ban már van számla erre a díjbekérőre (${foreign.join(", ")}): az OS nem állít ki mellé előleget.`,
      );
    let advance: BillingDocumentDetail | null = null;
    try {
      advance = await this.documents.advanceFromProforma(proformaId, actor);
      if (advance.status === "ISSUED") {
        // a concurrent issue from the button: it is there, it is the one advance of this proforma, and its sending is the person's
        await this.repository.finish(proformaId, {
          state: "ISSUED",
          advanceId: advance.id,
          error: null,
        });
        return {
          proformaId,
          outcome: "ISSUED",
          advanceId: advance.id,
          paidOn,
          mailError: null,
        };
      }
      if (advance.status !== "DRAFT")
        return fail(
          "Az előlegszámla már kiállítás alatt van vagy elutasítva maradt: nézd meg a Számlázásban.",
          advance.id,
        );
      await this.repository.setDraftDays(advance.id, paidOn);
      const draft = await this.documents.detail(advance.id);
      const issued = await this.issuing.issue(
        draft.id,
        draft.updatedAt,
        actor,
        undefined,
        now,
      );
      if (issued.status !== "ISSUED")
        return fail(
          issued.szamlazz?.lastError ??
            "A Számlázz.hu nem állította ki az előlegszámlát.",
          issued.id,
        );
      // the invoice stands from here on: a mail failure goes on the mark, it does not turn the issue into a failure
      await this.repository.finish(proformaId, {
        state: "ISSUED",
        advanceId: issued.id,
        error: null,
      });
      const mailError = await this.send(issued, actor);
      if (mailError)
        await this.repository.finish(proformaId, {
          state: "ISSUED",
          advanceId: issued.id,
          error: mailError,
        });
      return {
        proformaId,
        outcome: "ISSUED",
        advanceId: issued.id,
        paidOn,
        mailError,
      };
    } catch (error) {
      return fail(failureText(error), advance?.id ?? null);
    }
  }

  /** Az előleg kiküldése a vevőnek; `null`, ha kiment, különben a hiba mondata. */
  private async send(
    issued: BillingDocumentDetail,
    actor: AuthenticatedUser,
  ): Promise<string | null> {
    const to = issued.customer?.email?.trim();
    if (!to)
      return "Az előlegszámla kiállítva, de a vevőnek nincs e-mail címe: a levél nem ment ki. Küldd ki a bizonylat lapjáról.";
    const mode = billingEmailModeFor(
      "ISSUED",
      (issued.emailStatus ?? null) as BillingEmailStatus | null,
    );
    if (!mode)
      return "Az előlegszámla kiállítva, de a kiküldés most nem indítható: nézd meg a bizonylat lapján.";
    try {
      const letter = await this.drafts.draft(issued.id);
      await this.email.send(
        issued.id,
        {
          requestId: randomUUID(),
          mode,
          to: [to],
          cc: [],
          bcc: [],
          subject: letter.subject,
          body: letter.body,
          bodyHtml: letter.bodyHtml,
        },
        actor,
      );
      return null;
    } catch (error) {
      const outcome = isUnansweredLetter(error)
        ? "nem tudni, kiment-e a levél"
        : "a levél nem ment ki";
      return `Az előlegszámla kiállítva, de ${outcome}: ${failureText(error)}`;
    }
  }
}
