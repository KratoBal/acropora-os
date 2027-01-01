import { randomUUID } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  AuthenticatedUser,
  BillingDocumentDetail,
  BillingDocumentDraftInput,
  BillingDocumentFinalInvoiceNotice,
  BillingDocumentStatus,
  BillingDocumentType,
  BillingEmailStatus,
  BillingPosSale,
  BillingSourceType,
  InvoiceFormat,
} from "@acropora/types";
import { BillingDocumentListRepository } from "./billing-document-list.repository.js";
import {
  BILLING_NEW_DOCUMENT_TYPES,
  computeBillingDocumentAmounts,
  getDocumentCapabilities,
} from "@acropora/types";

import {
  normalizeBillingDraft,
  type NormalizedBillingDraft,
} from "./billing-document-draft.js";
import {
  FEED_CANCELLATION,
  withIssueAndDelivery,
} from "./billing-document-detail-read.js";
import {
  BillingDocumentsRepository,
  type BillingDocumentRow,
} from "./billing-documents.repository.js";
import { draftLinesOf, proformaRateSources } from "./billing-draft-lines.js";
import { budapestDayKey } from "../dashboard/budapest-day.js";
import {
  finalDraftLinesOf,
  finalInvoiceNoticeOf,
  quoteAmendedNotice,
  finalLinesSource,
  type QuoteBasis,
} from "./billing-final-lines.js";
import {
  billingPosSaleOf,
  posSaleDraftProblem,
  posSaleRefusal,
} from "./billing-pos-sale.js";
import { loyaltyInvoiceShapeOf } from "../orders/webshop-orders/webshop-order-credits.rules.js";
import type { BillingDocumentDraftDto } from "./dto/billing-document-draft.dto.js";

/**
 * A SZÁMLÁZÁSI VÁZLAT: LÉTREHOZÁS, MENTÉS, BETÖLTÉS (Számlázás v0.1).
 *
 * Külső hívás itt NINCS: a kiállítás és a kiküldés nautilusé, az adapterrel
 * együtt (acrobot határa, 2026-09-30). A szerződés:
 * `agents/murena/megosztas/szamlazas-vazlat-vegpontok.md`.
 */
@Injectable()
export class BillingDocumentsService {
  constructor(
    private readonly repository: BillingDocumentsRepository,
    // a lap fizetettsége a lista kiolvasásával (`twinPayment`); a tesztek nélküle építik, akkor a lap nem mutat fizetettséget. A token
    // KIMONDVA: a `X | null` típus tokenje Object lenne, és az @Optional() a hiányát csendes undefined-dá tenné (optional-di-tokens)
    @Optional()
    @Inject(BillingDocumentListRepository)
    private readonly payments: BillingDocumentListRepository | null = null,
  ) {}

  /** A végszámla-vázlat magyarázata: az előlegének díjbekérője alapján, a `finalFromAdvance` döntésével. */
  private async finalInvoiceNoticeOf(
    row: BillingDocumentRow,
  ): Promise<BillingDocumentFinalInvoiceNotice | null> {
    const advanceId = row.referencedInvoice?.id;
    if (!advanceId) return null;
    const advance = await this.repository.find(advanceId);
    if (!advance?.proformaInvoiceId) return null;
    const basis = await this.repository.quoteBasisOfProforma(
      advance.proformaInvoiceId,
    );
    // AZ AJÁNLATOT A VÁZLAT ÓTA MÓDOSÍTOTTÁK (2026-12-15): ez megelőz minden mást, mert a tételek egy régebbi verzióból valók
    if (basis && finalDraftStale(row, basis))
      return quoteAmendedNotice(basis.quoteNumber, basis.versionNumber);
    return finalInvoiceNoticeOf(finalLinesSource(basis));
  }

  /**
   * A VÉGSZÁMLA-VÁZLAT TÉTELEI ÚJRA AZ AJÁNLATBÓL (2026-12-15): egy módosítás után a vázlat a régi verzió tételeit viszi; ez ugyanazzal a
   * döntéssel (`finalLinesSource`) újraépíti, és megjegyzi az új verziót. A fejléc (vevő, dátumok, megjegyzés) marad; a tételek egészükben
   * cserélődnek, mint egy mentésnél, a feltételes mentés (`expectedUpdatedAt`) őrével.
   */
  async refreshFinalLines(
    id: string,
    expectedUpdatedAt: string,
  ): Promise<BillingDocumentDetail> {
    const row = await this.repository.find(id);
    if (!row) throw new NotFoundException("A bizonylat nem található.");
    if (row.documentType !== "FINAL_INVOICE" || row.status !== "DRAFT")
      throw new ConflictException(
        "Csak végszámla-vázlat tételei frissíthetők az ajánlatból.",
      );
    const advance = row.referencedInvoice?.id
      ? await this.repository.find(row.referencedInvoice.id)
      : null;
    const proforma = advance?.proformaInvoiceId
      ? await this.repository.find(advance.proformaInvoiceId)
      : null;
    const basis = proforma
      ? await this.repository.quoteBasisOfProforma(proforma.id)
      : null;
    if (!proforma || !basis || !row.customerId)
      throw new ConflictException(
        "Ez a végszámla nem ajánlathoz kötött, a tételei nem frissíthetők az ajánlatból.",
      );
    const source = finalLinesSource(basis, proformaRateSources(proforma));
    if (source.kind === "REFUSED") throw new ConflictException(source.message);
    const { draft, partner } = await this.prepare({
      documentType: "FINAL_INVOICE",
      invoiceFormat: row.invoiceFormat as InvoiceFormat | null,
      customerId: row.customerId,
      fulfillmentDate: day(row.fulfillmentDate),
      dueDate: day(row.dueDate),
      paymentMethod: row.paymentMethod,
      currency: row.currency,
      language: row.language ?? "hu",
      reference: row.reference,
      note: row.note,
      sourceType: row.sourceType as BillingSourceType | null,
      sourceId: row.sourceId,
      lines: finalDraftLinesOf(source, proforma),
    });
    const outcome = await this.repository.update({
      id,
      expectedUpdatedAt: new Date(expectedUpdatedAt),
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
      linesFromQuoteVersionId: basis.versionId,
    });
    if (outcome === "gone")
      throw new NotFoundException("A bizonylat nem található.");
    if (outcome === "not-editable")
      throw new ConflictException(
        "A bizonylat már kiállítás alatt van vagy ki van állítva, nem szerkeszthető.",
      );
    if (outcome === "stale")
      throw new ConflictException(
        "A bizonylatot időközben más is mentette. Töltsd újra, és nézd meg, mi változott.",
      );
    return this.detail(id);
  }

  async detail(id: string): Promise<BillingDocumentDetail> {
    const row = await this.repository.find(id);
    if (!row) throw new NotFoundException("A bizonylat nem található.");
    const detail = toBillingDocumentDetail(row);
    // the issue button's reason names a same-named partner's tax number (card aaf4f09d)
    if (detail.customer && row.customer)
      detail.customer.partnerTaxHint = await this.repository.partnerTaxHint(
        row.customer,
      );
    // a Számlázz.hu felületén sztornózott saját számla: a feed ikre mondja meg
    // (számlázási brief, 1. pont); az OS-ben kiállított sztornó elsőbb
    const siteCancelled =
      !detail.cancellation &&
      row.status === "ISSUED" &&
      row.invoiceNumber !== null &&
      (await this.repository.feedTwinCancelled(row.invoiceNumber));
    // a díjbekérő kifizetettsége a feedből: kifizetve a Számlázz.hu
    // Autokasszája már kiállíthatott belőle bizonylatot (brief, 2. pont)
    const proformaPaid = detail.proforma?.number
      ? await this.repository.feedPaid(detail.proforma.number)
      : null;
    // az előlegszámlán a belőle készült végszámla (brief, 3. pont). EGY SZTORNÓZOTT VÉGSZÁMLA NEM ÉLŐ (éles hiba, Luca 2026-12-16 10:35 UTC:
    // az E-CRPR-2026-37 sztornója után az előleg lapja még mindig azt mutatta, és a "Végszámla készítése" gomb hiányzott): az OS-ben
    // vagy a Számlázz.hu felületén (feed) sztornózott végszámla helyett nincs végszámla, és a gomb újat készít (`finalFromAdvance`, N4)
    const latestFinal =
      row.documentType === "ADVANCE_INVOICE"
        ? await this.repository.finalInvoiceOf(id)
        : null;
    const final =
      latestFinal &&
      latestFinal.correctionInvoices.length === 0 &&
      !(
        latestFinal.invoiceNumber !== null &&
        (await this.repository.feedTwinCancelled(latestFinal.invoiceNumber))
      )
        ? latestFinal
        : null;
    const related = await this.repository.related(id);
    // A VÉGSZÁMLA-VÁZLAT ÜRES TÉTELEINEK MAGYARÁZATA (kártya 02fc4b7f): olvasáskor számítjuk, ugyanabból a döntésből, amelyből a vázlat tételei
    // készültek (`finalLinesSource`); kiállított végszámlán nincs
    const finalInvoiceNotice =
      row.documentType === "FINAL_INVOICE" && row.status === "DRAFT"
        ? await this.finalInvoiceNoticeOf(row)
        : null;
    // a kiállított bizonylat fizetettsége, a lista feed-ikréből (acrobot 75381): a lap és a lista ugyanazt mondja
    const payment =
      this.payments && row.status === "ISSUED" && row.invoiceNumber
        ? await this.payments.twinPayment(row.invoiceNumber)
        : null;
    return {
      ...detail,
      ...(this.payments && row.status === "ISSUED" ? { payment } : {}),
      relatedDocuments: related.documents,
      relatedDocumentsTruncated: related.truncated,
      ...(row.documentType === "FINAL_INVOICE" ? { finalInvoiceNotice } : {}),
      ...(row.documentType === "ADVANCE_INVOICE"
        ? {
            finalInvoice: final
              ? {
                  id: final.id,
                  number: final.invoiceNumber,
                  status: final.status as BillingDocumentStatus,
                }
              : null,
          }
        : {}),
      ...(siteCancelled ? { cancellation: FEED_CANCELLATION } : {}),
      ...(detail.proforma
        ? { proforma: { ...detail.proforma, paid: proformaPaid } }
        : {}),
    };
  }

  async create(
    input: BillingDocumentDraftDto,
    user: AuthenticatedUser,
  ): Promise<BillingDocumentDetail> {
    if (
      !(BILLING_NEW_DOCUMENT_TYPES as readonly string[]).includes(
        input.documentType,
      )
    )
      throw new BadRequestException(FINAL_ONLY_FROM_ADVANCE);
    const { draft, partner } = await this.prepare(input);
    const id = input.id?.trim() || randomUUID();
    await this.repository.create({
      id,
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
      createdByUserId: user.id,
    });
    // UGYANAZ AZ ÚT AZ ÚJ ÉS A MÁR MEGLÉVŐ SORRA: az újraküldött létrehozás a
    // meglévő vázlatot kapja, változatlanul. Ha az azonosító egy nem ide
    // tartozó soré, az ütközés, nem siker.
    const row = await this.repository.find(id);
    if (!row)
      throw new ConflictException(
        "Ez az azonosító már foglalt egy másik bizonylathoz.",
      );
    return toBillingDocumentDetail(row);
  }

  /**
   * DÍJBEKÉRŐBŐL ELŐLEGSZÁMLA (számlázási brief, 2. pont; Balázs 2026-10-12
   * 09:44 UTC „Mehet”). Egy KIÁLLÍTOTT díjbekérőből kitöltött előleg-vázlat:
   * a vevő, a fizetési mód, a pénznem, a hivatkozás, a forrás és a tételek a
   * díjbekérőé, és a vázlat a díjbekérőhöz kötődik (`proformaInvoiceId`). A
   * kiállítás ebből küldi a `dijbekeroSzamlaszam`-ot a Számlázz.hu-nak.
   *
   * Díjbekérőnként EGY: az azonosító a díjbekérőből képződik, tehát a második
   * kattintás (vagy egy egyidejű) ugyanazt a vázlatot kapja, ahogy a vázlat
   * saját létrehozása is a meglévőt adja újraküldéskor.
   *
   * A vázlat a vázlat SAJÁT útján jön létre (`prepare`, `create`): a
   * normalizálás és az összegek ugyanazok, mint a kézi létrehozásé.
   */
  async advanceFromProforma(
    proformaId: string,
    user: AuthenticatedUser,
  ): Promise<BillingDocumentDetail> {
    const proforma = await this.repository.find(proformaId);
    if (!proforma) throw new NotFoundException("A díjbekérő nem található.");
    if (
      proforma.documentType !== "PROFORMA" ||
      proforma.status !== "ISSUED" ||
      !proforma.customerId
    )
      throw new ConflictException(
        "Előlegszámla csak kiállított díjbekérőből készíthető.",
      );
    const id = advanceIdFor(proformaId);
    const existing = await this.repository.find(id);
    if (existing) {
      // a sztornózott előleg helyére ugyanebből a díjbekérőből nem készül új
      // (díjbekérőnként egy), és ezt kimondjuk, nem a régit adjuk vissza
      // csendben (barracuda, #1670)
      if (stornoed(existing))
        throw new ConflictException(
          `Ennek a díjbekérőnek az előlegszámláját (${existing.invoiceNumber ?? existing.id}) sztornózták; ugyanebből a díjbekérőből új előleg nem készül. Új díjbekérőt állíts ki.`,
        );
      return this.detail(id);
    }
    const { draft, partner } = await this.prepare({
      id,
      documentType: "ADVANCE_INVOICE",
      invoiceFormat: getDocumentCapabilities("ADVANCE_INVOICE").defaultFormat,
      customerId: proforma.customerId,
      // az előleg teljesítése a jóváírás napja: azt a kezelő írja be
      fulfillmentDate: null,
      dueDate: null,
      paymentMethod: proforma.paymentMethod,
      currency: proforma.currency,
      language: proforma.language ?? "hu",
      reference: proforma.reference,
      note: proforma.note,
      sourceType: proforma.sourceType as BillingSourceType | null,
      sourceId: proforma.sourceId,
      lines: draftLinesOf(proforma),
    });
    await this.repository.create({
      id,
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
      createdByUserId: user.id,
      proformaInvoiceId: proformaId,
    });
    return this.detail(id);
  }

  /**
   * KIÁLLÍTOTT BIZONYLAT MÁSOLÁSA ÚJ VÁZLATBA (os-szamla-masolas; Luca kérése:
   * ugyanazokkal a beállításokkal szerkeszthesse, és új bizonylatként
   * állíthassa ki). A másolat a vázlat SAJÁT útján jön létre (`prepare`,
   * `create`), tehát az összegeket és a normalizálást ugyanaz a modul végzi,
   * mint a kézi létrehozásnál.
   *
   * AMIT VISZ: típus, formátum, partner, fizetési mód, pénznem, nyelv, hivatkozás,
   * megjegyzés és a tételek; a dátumok a MAI nappal indulnak (nem az eredetiéi:
   * egy régi dátum csendben nem utazik tovább). AMIT NEM: a számot, a forrást (a másolat KÉZI, `MANUAL`: egy szerződés- vagy webshop-rendeléshez
   * kötött másolat a forrás maradékát fogyasztaná, vagy a rendelést ismét
   * számlázottnak mutatná; kivétel a pénztári eladás, lent), a szerződés-tételre mutatást, a díjbekérőhöz és az
   * előleghez kötést, és a kiállítás eredményét (PDF, e-mail, készletmozgás).
   *
   * CSAK AMI ÜRES LAPRÓL IS KÉSZÍTHETŐ (`BILLING_NEW_DOCUMENT_TYPES`): a
   * végszámla az előlegéhez kötött, a sztornó (`STORNO`) negatív és az
   * eredetijéhez kötött, ezeket a másolat elveszítené, amihez tartoznak.
   * Másolatonként új azonosító: ugyanabból kettő is lehet, ez szándékos.
   */
  async copyFromIssued(
    sourceId: string,
    user: AuthenticatedUser,
    now: Date = new Date(),
  ): Promise<BillingDocumentDetail> {
    const source = await this.repository.find(sourceId);
    if (!source) throw new NotFoundException("A bizonylat nem található.");
    if (source.status !== "ISSUED")
      throw new ConflictException(
        "Csak kiállított bizonylat másolható; a vázlatot szerkeszd közvetlenül.",
      );
    if (
      !(BILLING_NEW_DOCUMENT_TYPES as readonly string[]).includes(
        source.documentType,
      )
    )
      throw new ConflictException(
        "Ez a bizonylattípus nem másolható: a végszámla az előlegszámlájához, a sztornó az eredetijéhez kötött.",
      );
    if (!source.customerId)
      throw new ConflictException(
        "A bizonylatnak nincs partnere, ezért nem másolható.",
      );
    const today = budapestDayKey(now);
    const { draft, partner } = await this.prepare({
      documentType: source.documentType as BillingDocumentType,
      invoiceFormat: source.invoiceFormat,
      customerId: source.customerId,
      // A DÁTUMOK A MAI NAPPAL INDULNAK, mint egy új számlánál (acrobot,
      // 2026-10-26, Luca kérése: kevesebb kattintás): a teljesítés ma, a
      // határidő a vevő fizetési napjaival, nyolc nap nélkülük. A kelte a
      // kiállítás pillanata, nem vázlat-mező.
      fulfillmentDate: today,
      dueDate: addDaysTo(
        today,
        (await this.repository.customerPaymentDueDays(source.customerId)) ??
          DEFAULT_PAYMENT_DAYS,
      ),
      paymentMethod: source.paymentMethod,
      currency: source.currency,
      language: source.language ?? "hu",
      reference: source.reference,
      note: source.note,
      // A TILL SALE'S INVOICE STAYS THE SALE'S (card 159ffef1): a corrected invoice copied from the cancelled one would otherwise take
      // the goods off the stock again. While the original is live, `prepare` refuses the copy and says so.
      ...(source.sourceType === "POS_TRANSACTION"
        ? {
            sourceType: "POS_TRANSACTION" as const,
            sourceId: source.sourceId,
          }
        : { sourceType: "MANUAL" as const, sourceId: null }),
      lines: draftLinesOf(source).map((line) => ({
        ...line,
        contractItemId: null,
      })),
    });
    const id = randomUUID();
    await this.repository.create({
      id,
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
      createdByUserId: user.id,
    });
    return this.detail(id);
  }

  /**
   * ELŐLEGSZÁMLÁBÓL VÉGSZÁMLA (számlázási brief, 3. pont; Balázs 2026-10-12
   * 09:44 UTC „Mehet”). Egy KIÁLLÍTOTT előlegszámlából kitöltött végszámla-
   * vázlat, az előleghez kötve (`referencedInvoiceId`). A kiállítás ebből
   * küldi a `vegszamla` jelzőt és az `elolegSzamlaszam`-ot, és KULCSONKÉNT EGY
   * NEGATÍV LEVONÓ SORT az előleg saját összegével (`advanceDeductionLines`,
   * 2026-12-16): a Számlázz.hu ezek mellett magától NEM von le (az első éles
   * végszámla, E-CRPR-2026-37, a teljes összeget kérte). A vázlat tételei
   * ezért itt is a teljes ellenérték, a levonó sor csak a kiállításkor jön.
   *
   * A tételek a TELJES ellenérték: ha az előleg díjbekérőből készült, a
   * díjbekérő tételei. Díjbekérő nélkül ÜRESEN indul: egy kézi előleg tétele
   * jellemzően maga az előleg („Előleg, 30%”), és abból a Számlázz.hu ugyanazt
   * vonná le, nulla végszámlát adva (barracuda, #1672); a kezelő írja be a
   * teljes tételeket. A vevő, a pénznem, a fizetési mód, a formátum, a
   * hivatkozás és a forrás az előlegé.
   *
   * Előlegenként EGY ÉLŐ, ahogy a Számlázz.hu is egy végszámlát enged egy
   * előleghez (docs.szamlazz.hu, bizonylattípusok): az azonosító az előlegből
   * képződik, a második kattintás ugyanazt a vázlatot kapja. EGY SZTORNÓZOTT
   * VÉGSZÁMLA HELYÉRE ÚJ KÉSZÜLHET (acrobot 75022, barracuda N4; az
   * E-CRPR-2026-37 helyreállítása): a következő szabad azonosítón
   * (`<előleg>-vegszamla-2`, `-3`, ...), az előleg ugyanaz.
   */
  async finalFromAdvance(
    advanceId: string,
    user: AuthenticatedUser,
    /**
     * A webshop order's final invoice (card d31a66a3, S4): the whole order's lines, as its invoice would carry them. The
     * advance proforma's own line is the advance alone, so the default (the proforma's lines) would leave nothing to pay.
     * Used only when the draft is made; an existing draft is returned as it is (its caller updates it).
     */
    options: { lines?: BillingDocumentDraftInput["lines"] } = {},
  ): Promise<BillingDocumentDetail> {
    const advance = await this.repository.find(advanceId);
    if (!advance) throw new NotFoundException("Az előlegszámla nem található.");
    if (
      advance.documentType !== "ADVANCE_INVOICE" ||
      advance.status !== "ISSUED" ||
      !advance.invoiceNumber ||
      !advance.customerId
    )
      throw new ConflictException(
        "Végszámla csak kiállított előlegszámláról készíthető.",
      );
    // egy sztornózott előleget nincs mit levonni: az OS-ben vagy a Számlázz.hu
    // felületén sztornózott előleg egyaránt kizár, egy korábbi
    // vázlat visszaadását is (az a sztornózott előleget vonná le)
    if (
      stornoed(advance) ||
      (await this.repository.feedTwinCancelled(advance.invoiceNumber))
    )
      throw new ConflictException(
        `A(z) ${advance.invoiceNumber} előlegszámlát sztornózták, ezért nem készülhet belőle végszámla.`,
      );
    // az első nem sztornózott végszámla (vázlat vagy kiállított) visszajön; a sztornózottak után a következő szabad azonosító
    let id = finalIdFor(advanceId);
    for (let next = 2; ; next += 1) {
      const existing = await this.repository.find(id);
      if (!existing) break;
      const cancelled =
        stornoed(existing) ||
        (existing.invoiceNumber !== null &&
          (await this.repository.feedTwinCancelled(existing.invoiceNumber)));
      if (!cancelled) return this.detail(id);
      id = `${finalIdFor(advanceId)}-${next}`;
    }
    const proforma = advance.proformaInvoiceId
      ? await this.repository.find(advance.proformaInvoiceId)
      : null;
    // A TÉTELEK (kártya 2650d371): egy ajánlat MÉRFÖLDKŐ-díjbekérője a százalékos rész, tehát a végszámla az ajánlat teljes
    // tételeivel készül, különben a Számlázz.hu a levont előleg után nullát hagyna. A döntés a tiszta `finalLinesSource`-é (a több
    // előleg-mérföldkős ajánlat üres vázlatot ad, kézi kitöltésre); minden más díjbekérőnél a díjbekérő tételei.
    const basis = proforma
      ? await this.repository.quoteBasisOfProforma(proforma.id)
      : null;
    const source = finalLinesSource(
      basis,
      proforma ? proformaRateSources(proforma) : undefined,
    );
    if (source.kind === "REFUSED") throw new ConflictException(source.message);
    const finalLines:
      | ReturnType<typeof finalDraftLinesOf>
      | BillingDocumentDraftInput["lines"] =
      options.lines ?? finalDraftLinesOf(source, proforma);
    const { draft, partner } = await this.prepare({
      id,
      documentType: "FINAL_INVOICE",
      invoiceFormat:
        (advance.invoiceFormat as InvoiceFormat | null) ??
        getDocumentCapabilities("FINAL_INVOICE").defaultFormat,
      customerId: advance.customerId,
      // a teljesítés napja az áru átadása: azt a kezelő írja be
      fulfillmentDate: null,
      dueDate: null,
      paymentMethod: advance.paymentMethod,
      currency: advance.currency,
      language: advance.language ?? "hu",
      reference: advance.reference,
      // az előleg megjegyzése az előlegről szól; a végszámláé üresen indul
      note: null,
      sourceType: advance.sourceType as BillingSourceType | null,
      sourceId: advance.sourceId,
      lines: finalLines,
    });
    await this.repository.create({
      id,
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
      createdByUserId: user.id,
      referencedInvoiceId: advanceId,
    });
    // WHICH QUOTE VERSION THE LINES CAME FROM (2026-12-15): an amendment after this makes the draft stale, the page says so and the
    // issue refuses it until the lines are rebuilt (`refreshFinalLines`)
    if (basis && !options.lines)
      await this.repository.setLinesFromQuoteVersion(id, basis.versionId);
    return this.detail(id);
  }

  /**
   * EGY KIMENŐ VÁZLAT TÖRLÉSE (kártya 6a75f15c, Balázs kérdése): a szabály a `draftDeleteRefusal`-ban (csak sorszám nélküli vázlat, amire
   * nem hivatkozik másik bizonylat), az írás a tárolóban, egy tranzakcióban a kapcsolatok rendezésével. A `expectedUpdatedAt` a legutóbb
   * betöltött állapot: ha közben mentették, 409, ahogy a mentésnél.
   */
  async deleteDraft(
    id: string,
    expectedUpdatedAt: string | undefined,
    user: AuthenticatedUser,
  ): Promise<{ deleted: true }> {
    const expected = expectedUpdatedAt ? new Date(expectedUpdatedAt) : null;
    if (!expected || Number.isNaN(expected.getTime()))
      throw new BadRequestException(
        "A törléshez a legutóbb betöltött állapot időbélyege kell.",
      );
    const refusal = await this.repository.deleteDraft({
      id,
      expectedUpdatedAt: expected,
      actorUserId: user.id,
    });
    if (!refusal) return { deleted: true };
    if (refusal.code === "NOT_FOUND")
      throw new NotFoundException(refusal.message);
    throw new ConflictException(refusal.message);
  }

  async update(
    id: string,
    input: BillingDocumentDraftDto,
  ): Promise<BillingDocumentDetail> {
    if (!input.expectedUpdatedAt)
      throw new BadRequestException(
        "A mentéshez a legutóbb betöltött állapot időbélyege kell.",
      );
    // a végszámla az előlegéhez kötött: mentéskor sem lesz belőle más típus,
    // és más típusból sem lesz végszámla. A feltételes mentés (`updatedAt`)
    // garantálja, hogy a mért típus a mentett sor típusa.
    const current = await this.repository.find(id);
    if (
      current &&
      (current.documentType === "FINAL_INVOICE") !==
        (input.documentType === "FINAL_INVOICE")
    )
      throw new BadRequestException(
        current.documentType === "FINAL_INVOICE"
          ? "A végszámla típusa nem változtatható: az előlegszámlájához kötött."
          : FINAL_ONLY_FROM_ADVANCE,
      );
    // a till sale's draft stays the sale's (card 159ffef1): under another source its issue would take the goods off the stock again
    if (
      current?.sourceType === "POS_TRANSACTION" &&
      (input.sourceType !== "POS_TRANSACTION" ||
        input.sourceId !== current.sourceId)
    )
      throw new BadRequestException(
        "Ez a vázlat egy pénztári eladásé, a forrása nem változtatható.",
      );
    const { draft, partner } = await this.prepare(input, id);
    const outcome = await this.repository.update({
      id,
      expectedUpdatedAt: new Date(input.expectedUpdatedAt),
      draft,
      partnerName: partner.name,
      partnerTaxNumber: partner.taxNumber,
    });
    if (outcome === "gone")
      throw new NotFoundException("A bizonylat nem található.");
    if (outcome === "not-editable")
      throw new ConflictException(
        "A bizonylat már kiállítás alatt van vagy ki van állítva, nem szerkeszthető.",
      );
    if (outcome === "stale")
      throw new ConflictException(
        "A bizonylatot időközben más is mentette. Töltsd újra, és nézd meg, mi változott.",
      );
    return this.detail(id);
  }

  /** A till sale as the start of its invoice (card 159ffef1). */
  async posSale(saleId: string): Promise<BillingPosSale> {
    const sale = await this.repository.posSale(saleId);
    if (!sale || sale.channel !== "POS")
      throw new NotFoundException("A pénztári eladás nem található.");
    return billingPosSaleOf(
      sale,
      await this.repository.posSaleInvoices(saleId, null),
      await this.repository.posSaleDraft(saleId),
      loyaltyInvoiceShapeOf(),
    );
  }

  private async prepare(
    input: BillingDocumentDraftDto,
    documentId: string | null = null,
  ): Promise<{
    draft: NormalizedBillingDraft;
    partner: { name: string; taxNumber: string | null };
  }> {
    const normalized = normalizeBillingDraft(input, randomUUID);
    if (!normalized.ok) throw new BadRequestException(normalized.error.message);
    // A SZERZŐDÉS-TÉTEL CSAK A FORRÁS-SZERZŐDÉSÉ (feladat d510): egy sor nem
    // mutathat más szerződés tételére, mert annak a maradékát fogyasztaná.
    const contractLines = normalized.draft.lines.filter(
      (line) => line.contractItemId,
    );
    if (contractLines.length) {
      const own = normalized.draft.sourceId
        ? await this.repository.purchaseContractItemIds(
            normalized.draft.sourceId,
          )
        : new Set<string>();
      const stray = contractLines.find(
        (line) => !own.has(line.contractItemId!),
      );
      if (stray)
        throw new BadRequestException(
          `A(z) „${stray.description}” sor olyan szerződés-tételre mutat, ami nem a bizonylat forrás-szerződéséhez tartozik.`,
        );
    }
    // A TILL SALE'S INVOICE (card 159ffef1): this source switches the stock movement off, so the sale is checked, not believed
    if (normalized.draft.sourceType === "POS_TRANSACTION") {
      const saleId = normalized.draft.sourceId;
      const sale = saleId ? await this.repository.posSale(saleId) : null;
      const refusal = posSaleRefusal(
        sale,
        sale ? await this.repository.posSaleInvoices(sale.id, documentId) : [],
      );
      if (refusal || !sale) throw new ConflictException(refusal);
      const problem = posSaleDraftProblem(sale, normalized.draft);
      if (problem) throw new BadRequestException(problem);
    }
    const customer = await this.repository.customer(input.customerId);
    if (!customer)
      throw new BadRequestException("A kiválasztott partner nem található.");
    return {
      draft: normalized.draft,
      partner: {
        name: customer.companyName?.trim() || customer.displayName,
        taxNumber: customer.taxNumber,
      },
    };
  }
}

const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

function addressOf(row: BillingDocumentRow): string | null {
  const addresses = row.customer?.addresses ?? [];
  const chosen =
    addresses.find((a) => a.type === "BILLING" && a.isDefault) ??
    addresses.find((a) => a.type === "BILLING") ??
    addresses.find((a) => a.isDefault) ??
    addresses[0];
  if (!chosen) return null;
  const street = [chosen.line1, chosen.line2].filter(Boolean).join(" ");
  // hiányos cím (lásd az akvárium-ügyfél felvitelét): nincs árva szóköz vagy vessző
  return (
    [`${chosen.postalCode} ${chosen.city}`.trim(), street]
      .filter(Boolean)
      .join(", ") || null
  );
}

/** A tárolt sor a drótra. A pénz tizedes szöveg, a séma skáláján. */
export function toBillingDocumentDetail(
  row: BillingDocumentRow,
): BillingDocumentDetail {
  return withIssueAndDelivery(row, draftDetail(row));
}

function draftDetail(row: BillingDocumentRow): BillingDocumentDetail {
  const items = row.lines.map((line) => ({
    id: line.id,
    kind: line.kind,
    parentLineId: line.parentLineId,
    productId: line.productId,
    variantId: line.variantId,
    contractItemId: line.contractItemId,
    description: line.description,
    quantity: line.quantity.toFixed(6),
    unit: line.unit,
    unitNet: line.unitNet.toFixed(4),
    vatRatePercent: line.vatRatePercent.toFixed(2),
    discountPercent: line.discountPercent?.toFixed(2) ?? null,
    netAmount: line.netAmount.toFixed(4),
    vatAmount: line.vatAmount.toFixed(4),
    grossAmount: line.grossAmount.toFixed(4),
    comment: line.comment,
  }));
  /*
    A KULCSONKÉNTI BONTÁS a tárolt tételekből, ugyanazzal a modullal, amivel a
    mentés számolt: a fejléc összegei és a bontás így egy forrásból jönnek.
  */
  const recomputed = computeBillingDocumentAmounts(
    items
      .filter((line) => line.kind === "ITEM")
      .map((line) => ({
        quantity: line.quantity,
        unitNet: line.unitNet,
        vatRatePercent: line.vatRatePercent,
        discountPercent: line.discountPercent,
      })),
  );
  const byVatRate = recomputed.ok ? recomputed.amounts.byVatRate : [];

  return {
    id: row.id,
    status: row.status as BillingDocumentStatus,
    emailStatus: row.emailStatus as BillingEmailStatus | null,
    documentNumber: row.invoiceNumber,
    documentType: row.documentType as BillingDocumentType,
    invoiceFormat: row.invoiceFormat as InvoiceFormat | null,
    customer: row.customer
      ? {
          id: row.customer.id,
          name: row.customer.companyName?.trim() || row.customer.displayName,
          address: addressOf(row),
          taxNumber: row.customer.taxNumber,
          euTaxNumber: row.customer.euTaxNumber,
          type: row.customer.type,
          partnerMirror: Boolean(row.customer.partner),
          contactName: null,
          // the recipient of the invoice: the billing address, else the ordering one (Balázs, 2026-10-26)
          email: row.customer.billingEmail?.trim() || row.customer.email,
          internalCode: row.customer.customerNumber,
        }
      : null,
    fulfillmentDate: day(row.fulfillmentDate),
    dueDate: day(row.dueDate),
    paymentMethod: row.paymentMethod,
    currency: row.currency,
    language: row.language ?? "hu",
    reference: row.reference,
    note: row.note,
    sourceType: row.sourceType as BillingSourceType | null,
    sourceId: row.sourceId,
    lines: items,
    totals: {
      netAmount: row.netAmount?.toFixed(4) ?? "0.0000",
      vatAmount: row.vatAmount?.toFixed(4) ?? "0.0000",
      grossAmount: row.grossAmount?.toFixed(4) ?? "0.0000",
      byVatRate,
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A díjbekérő előlegszámlájának azonosítója: díjbekérőnként egy. */
export const advanceIdFor = (proformaId: string) => `${proformaId}-eloleg`;

/** Az előlegszámla végszámlájának azonosítója: előlegenként egy. */
export const finalIdFor = (advanceId: string) => `${advanceId}-vegszamla`;

/** A fizetési határidő alapértéke: a teljesítés után nyolc nappal (mint a szerkesztőben). */
export const DEFAULT_PAYMENT_DAYS = 8;

/** `yyyy-MM-dd` + napok, naptári számolással (nincs időzóna-eltolás). */
function addDaysTo(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const FINAL_ONLY_FROM_ADVANCE =
  "Végszámla csak kiállított előlegszámláról készíthető (Végszámla készítése).";

/** Az OS-ben kiállított sztornója van-e (a kapcsolat előtti sorokon hiányzik). */
const stornoed = (row: BillingDocumentRow) =>
  (row.correctionInvoices ?? []).some((storno) => storno.status === "ISSUED");

/**
 * EGY VÉGSZÁMLA-VÁZLAT ELAVULT-E AZ AJÁNLATHOZ KÉPEST: a tételei egy régebbi verzióból valók (`linesFromQuoteVersionId`), vagy (egy e
 * mező előtti vázlatnál, barracuda #3514) a létrehozása UTÁN módosították az ajánlatot. Ugyanez a szabály áll a kiállítás foglalásán.
 */
export function finalDraftStale(
  row: { linesFromQuoteVersionId: string | null; createdAt: Date },
  basis: Pick<QuoteBasis, "versionId" | "lastAmendedAt">,
): boolean {
  if (row.linesFromQuoteVersionId)
    return row.linesFromQuoteVersionId !== basis.versionId;
  return Boolean(basis.lastAmendedAt && basis.lastAmendedAt > row.createdAt);
}
