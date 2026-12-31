"use client";

import {
  Alert,
  PilotButton,
  PilotCallout,
  PilotPageHeader,
  PilotSection,
  Skeleton,
} from "@acropora/ui";
import {
  billingEmailDelivery,
  billingEmailModeFor,
  BILLING_MAIL_NOT_SENT,
  BILLING_MAIL_OUTCOME_UNKNOWN,
  billingIssueConfirm,
  getDocumentCapabilities,
  hasAnyPermission,
  hasPermission,
  PERMISSIONS,
  type BillingDocumentDetail,
  type BillingDocumentType,
  type BillingIssueConfirmation,
  type BillingIssueSummary,
  type InvoiceFormat,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { UnsavedChangesGuard } from "@/components/common/unsaved-changes-guard";
import { useMailImages } from "@/components/settings/mail-image-picker";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { billingDocumentsApi } from "@/lib/api/billing-documents";
import {
  BillingDocumentEmailDrawer,
  defaultBillingEmail,
  billingEmailHtmlFromText,
  billingEmailText,
  splitAddresses,
  type BillingEmailDraft,
} from "./billing-document-email-drawer";
import { BillingDocumentFields } from "./billing-document-fields";
import { BillingIssueConfirmDialog } from "./billing-issue-confirm-dialog";
import { useBillingTestIssuer } from "./use-billing-test-issuer";
import {
  BillingCancellationNotice,
  BillingStornoButton,
  BillingStornoDialog,
  stornoOffered,
  useBillingStorno,
} from "./billing-document-storno";
import { BillingDocumentLineEditor } from "./billing-document-line-editor";
import { BillingDocumentSummary } from "./billing-document-summary";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { BILLING_LIST_PATH } from "./billing-document-table";
import { BillingDraftDelete, deleteOffered } from "./billing-draft-delete";
import { BillingDocumentTypeSelector } from "./billing-document-type-selector";
import {
  billingPreview,
  effectiveFormat,
  formatMoney,
  fromDetail,
  hiddenFilledFields,
  companyTaxNumberReason,
  missingForSave,
  newEditorState,
  toDraftInput,
  withCustomer,
  type EditorState,
} from "./billing-editor-state";
import {
  BillingPartnerCard,
  billingCustomerFromDetail,
} from "./billing-partner-card";
import {
  clearContractInvoiceHandoff,
  editorLinesFromContractHandoff,
  readContractInvoiceHandoff,
} from "./contract-invoice-handoff";
import { customersApi } from "@/lib/api/customers";
import { useBillingDocumentPdf } from "./use-billing-document-pdf";
import {
  clearPosInvoiceHandoff,
  editorLinesFromPosHandoff,
  readPosInvoiceHandoff,
} from "./pos-invoice-handoff";
import { withPosSale } from "./pos-sale-invoice";
import {
  takeSendResultHandoff,
  writeSendResultHandoff,
  type EditorSendResult,
} from "./send-result-handoff";

export const BILLING_EDITOR_PATH = "/penzugy/szamlazas";

const EDITABLE_STATUSES = ["DRAFT", "ISSUE_FAILED"];

const PDF_MISSING =
  "A hivatalos PDF még nem érhető el; a részletek oldalán később megnézhető.";

/** A sáv adata egy kiállított bizonylatból; minden más állapotban nincs sáv. */
function issuedOf(detail: BillingDocumentDetail) {
  return detail.status === "ISSUED" && detail.documentNumber
    ? {
        id: detail.id,
        number: detail.documentNumber,
        pdfAvailable: detail.pdf?.available === true,
      }
    : null;
}

function today(): string {
  // A helyi nap, nem az UTC-é: este tizenegykor a teljesítés ne a holnap legyen.
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

/**
 * DID THE LETTER GO, after the send failed? The status alone does not say (the server answers 502 and 503 both for "did not go" and,
 * 503, for "no answer"), so its code decides. A 4xx is refused before anything is sent. Everything else is a lost answer.
 */
function letterDoubt(cause: unknown): { unknown?: "answer-lost" | "server" } {
  if (cause instanceof ApiError) {
    if (cause.code === BILLING_MAIL_OUTCOME_UNKNOWN)
      return { unknown: "server" };
    if (cause.code === BILLING_MAIL_NOT_SENT) return {};
    if (cause.status >= 400 && cause.status < 500 && cause.status !== 408)
      return {};
  }
  return { unknown: "answer-lost" };
}

/**
 * A SZÁMLÁZÁS SZERKESZTŐJE (Számlázás v0.1): EGY oldal a négy bizonylattípusra
 * (brief 6. pont), a képesség-tábla szerint alkalmazkodva.
 *
 * AMI MŰKÖDIK: a vázlat létrehozása, mentése és betöltése (a saját
 * adatbázisunkba). AMI TILTOTT, AMÍG NINCS BEKÖTVE: a kiállítás és a kiküldés
 * (a Számlázz.hu adapterrel, nautilus). A két gomb felirata már a végleges.
 */
export function BillingDocumentEditor({
  documentId,
  initialType,
  posHandoffKey,
  posSaleId,
  contractHandoffKey,
}: {
  documentId?: string;
  initialType?: BillingDocumentType;
  /** A pénztár kosarának kulcsa (`pos-invoice-handoff`); csak új számlánál. */
  posHandoffKey?: string;
  /** A recorded till sale's id (`pos-sale-invoice`); only on a new invoice. */
  posSaleId?: string;
  /** A beszerzési szerződés csomagjának kulcsa (`contract-invoice-handoff`). */
  contractHandoffKey?: string;
}) {
  const { session } = useAuth();
  const router = useRouter();
  const token = session?.token ?? "";
  // A BILLING-JOGOK (#1276): a betöltés `billing.view`, a vázlat
  // létrehozása és mentése `billing.create` -- ugyanaz, amit a végpont kér.
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_CREATE),
  );
  const canIssue = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_ISSUE),
  );
  // AZ E-SZÁMLA KIÁLLÍTÁSA A KIKÜLDÉSSEL EGYÜTT MEGY, és a kiküldés végpontja
  // `billing.resend` jogot kér (nautilus #1288): mindkettő kell a gombhoz.
  const canSend = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_RESEND),
  );

  const [state, setState] = useState<EditorState | null>(() =>
    documentId
      ? null
      : newEditorState({
          id: crypto.randomUUID(),
          today: today(),
          documentType: initialType,
          // the source is the sale's from the first render: a failed load must not leave an ordinary invoice behind, which would
          // take the goods off the stock again (card 159ffef1)
          ...(posSaleId
            ? { sourceType: "POS_TRANSACTION", sourceId: posSaleId }
            : {}),
        }),
  );
  const [status, setStatus] =
    useState<BillingDocumentDetail["status"]>("DRAFT");
  /** Végszámlán a levonandó előleg (számlázási brief, 3. pont). */
  const [deductedAdvance, setDeductedAdvance] =
    useState<BillingDocumentDetail["deductedAdvance"]>(null);
  // a végszámla levonó sorai (2026-12-16): a szerver számolja az előleg saját összegéből, itt csak látszanak
  const [advanceDeduction, setAdvanceDeduction] =
    useState<BillingDocumentDetail["advanceDeduction"]>(null);
  /** Üresen indult végszámla-vázlaton a magyarázat (több előleg-mérföldkő; kártya 02fc4b7f). */
  const [finalNotice, setFinalNotice] =
    useState<BillingDocumentDetail["finalInvoiceNotice"]>(null);
  /** Díjbekérőből készült bizonylaton a díjbekérő (és hogy kifizették-e). */
  const [proforma, setProforma] =
    useState<BillingDocumentDetail["proforma"]>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // az előnézet SAJÁT hibája: a mentés sikerülhetett, az előnézet nem (Luca, 2026-11-16: a doboz címe tévesen azt mondta, a mentés bukott)
  const [previewError, setPreviewError] = useState<string | null>(null);
  /** Why the till sale could not fill the form (card 159ffef1): refused, or not loaded. */
  const [posSaleError, setPosSaleError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // the final draft's lines rebuilt from the quote (2026-12-15); a hook, so above the early return
  const [refreshing, setRefreshing] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  /*
    AZ ELMENTETLEN VÁLTOZÁS (acrobot 62936, barracuda #3034): a szerkesztőnek nincs automatikus mentése, ezért egy oldalsávos vagy nyilas kilépés a beírt
    tételeket jelzés nélkül elvitte. A `dirty` a mentés vagy betöltés utáni első állapotváltozástól igaz; a betöltés és a mentés a saját állapotcseréje
    előtt `skipDirty`-et emel, hogy a szerver állapota ne számítson változtatásnak. Az új, üres bizonylat az első állapotával tiszta.
  */
  const [dirty, setDirty] = useState(false);
  const skipDirty = useRef(!documentId);
  /*
    A MENTÉSEK SORBAN, A LEGFRISSEBB IDŐBÉLYEGGEL (éles kapu, barracuda 3.8, 2026-12-16; reprodukálva a teszt OS-en): az Előnézet
    elmenti a vázlatot, és ha a "Kiállítás" a mentés közben érkezett, a két mentés ugyanazzal a régi `updatedAt`-tal ment ki; a
    második 409 lett ("időközben más is mentette"), és a megerősítő ablak megállt. A mentések most egymás után futnak, és mindegyik
    a legutóbb kapott időbélyeget viszi (az állapot frissülése egy renderrel később érkezne).
  */
  const persistQueue = useRef<Promise<unknown>>(Promise.resolve());
  const lastSavedAt = useRef<string | null>(null);
  useEffect(() => {
    if (!state) return;
    if (skipDirty.current) {
      skipDirty.current = false;
      setDirty(false);
      return;
    }
    setDirty(true);
  }, [state]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /*
    A LEVÉL KÉPEI: olvasni számlaküldési vagy beállítás-kezelési joggal,
    feltölteni csak az utóbbival (acrobot 25433); csak nyitott drawernél
    töltődnek.
  */
  const canReadMailImages = Boolean(
    session &&
    hasAnyPermission(session.user, [
      PERMISSIONS.BILLING_RESEND,
      PERMISSIONS.SETTINGS_MANAGE,
    ]),
  );
  const canUploadMailImages = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const mailImages = useMailImages(token, {
    enabled: canReadMailImages && drawerOpen,
  });
  const [confirmIssue, setConfirmIssue] = useState(false);
  const testIssuer = useBillingTestIssuer(token, confirmIssue);
  /*
    A MEGERŐSÍTŐ ABLAK (kártya 7ba97e0d): a mentett vázlat, amit kiállítunk, a szerver összesítője róla, és hogy
    kimegy-e e-mailben. A vázlat az ablak NYITÁSAKOR mentődik, így az összesítő azt mutatja, amit a kiállítás küld.
  */
  const [pending, setPending] = useState<{
    detail: BillingDocumentDetail;
    created: boolean;
  } | null>(null);
  const [summary, setSummary] = useState<BillingIssueSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [sendChecked, setSendChecked] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  /*
    A KIÁLLÍTOTT BIZONYLAT, A SÁVHOZ (hétfői lista M2, Luca kérése): a szám és
    hogy a hivatalos PDF megvan-e. Betöltéskor is kitöltődik, mert egy új
    számla a kiállítás után a saját szerkesztő-útvonalára vált, és ott a lap
    újra betölt: a sáv nem csak a kiállító kattintás állapotában élhet.
  */
  const [issued, setIssued] = useState<{
    id: string;
    number: string;
    pdfAvailable: boolean;
  } | null>(null);
  const pdf = useBillingDocumentPdf(token);
  /** A kiállított bizonylat sztornója (számlázási brief, 1. pont). */
  const [cancellation, setCancellation] =
    useState<BillingDocumentDetail["cancellation"]>(null);
  const storno = useBillingStorno(token, (after) =>
    setCancellation(after.cancellation ?? null),
  );
  const [email, setEmail] = useState<BillingEmailDraft | null>(null);
  /** A kiállítás utáni kiküldés kimenete: a címzettek, vagy a hiba. */
  const [sent, setSent] = useState<EditorSendResult | null>(null);

  /*
    A PÉNZTÁR KOSARA (kártya cdc2771b): az új számla a kosár tételsoraival
    nyílik. Hatásban olvas, nem a kezdőállapotban, mert a munkamenet-tár a
    szerveren nem létezik, és a két render különbözne.
  */
  useEffect(() => {
    if (documentId || !posHandoffKey) return;
    const lines = readPosInvoiceHandoff(
      () => window.sessionStorage,
      posHandoffKey,
    );
    if (!lines || lines.length === 0) return;
    setState((current) =>
      current && current.lines.length === 0
        ? {
            ...current,
            lines: editorLinesFromPosHandoff(lines, current.currency),
          }
        : current,
    );
  }, [documentId, posHandoffKey]);

  /*
    A RECORDED TILL SALE (card 159ffef1): the lines at the paid price, the day and the payment of the sale, and its customer if it had
    one. The server says why an invoice cannot be made; then the form stays empty and cannot be saved.
  */
  useEffect(() => {
    if (documentId || !posSaleId || !canView) return;
    const controller = new AbortController();
    billingDocumentsApi
      .posSale(token, posSaleId, controller.signal)
      .then(async (sale) => {
        if (sale.refusal) {
          setPosSaleError(sale.refusal);
          return;
        }
        setState((current) =>
          current && current.lines.length === 0
            ? withPosSale(current, sale, today())
            : current,
        );
        if (!sale.customerId) return;
        try {
          const chosen = billingCustomerFromDetail(
            await customersApi.detail(
              token,
              sale.customerId,
              controller.signal,
            ),
          );
          setState((current) =>
            current && !current.customer
              ? withCustomer(
                  current,
                  chosen.customer,
                  chosen.terms.paymentDueDays,
                )
              : current,
          );
        } catch (cause) {
          // the lines are in: only the customer has to be picked by hand
          if (controller.signal.aborted) return;
          setSaveError(
            cause instanceof Error
              ? `Az eladás vevője nem tölthető be: ${cause.message}`
              : "Az eladás vevője nem tölthető be; válaszd ki kézzel.",
          );
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setPosSaleError(
          cause instanceof Error
            ? cause.message
            : "A pénztári eladás nem tölthető be.",
        );
      });
    return () => controller.abort();
  }, [canView, documentId, posSaleId, token]);

  /*
    A BESZERZÉSI SZERZŐDÉS (hétfői lista M4): az új számla a szerződés
    tételeivel, a szerződés számával hivatkozásként és a vevővel nyílik. A vevő
    a részletlapjáról jön, ugyanazzal a képzéssel, mint a kártya választásakor
    (`billingCustomerFromDetail`), tehát a fizetési határidő is a vevőé.
  */
  useEffect(() => {
    if (documentId || !contractHandoffKey) return;
    const handoff = readContractInvoiceHandoff(
      () => window.sessionStorage,
      contractHandoffKey,
    );
    if (!handoff) return;
    setState((current) =>
      current && current.lines.length === 0
        ? {
            ...current,
            reference: current.reference || handoff.contractNumber,
            sourceType: "CONTRACT",
            sourceId: handoff.contractId,
            lines: editorLinesFromContractHandoff(handoff),
          }
        : current,
    );
    const controller = new AbortController();
    customersApi
      .detail(token, handoff.customerId, controller.signal)
      .then((detail) => {
        const chosen = billingCustomerFromDetail(detail);
        setState((current) =>
          current && !current.customer
            ? withCustomer(
                current,
                chosen.customer,
                chosen.terms.paymentDueDays,
              )
            : current,
        );
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setSaveError(
          cause instanceof Error
            ? `A szerződés vevője nem tölthető be: ${cause.message}`
            : "A szerződés vevője nem tölthető be; válaszd ki kézzel.",
        );
      });
    return () => controller.abort();
  }, [contractHandoffKey, documentId, token]);

  useEffect(() => {
    if (!documentId || !canView) return;
    const controller = new AbortController();
    billingDocumentsApi
      .detail(token, documentId, controller.signal)
      .then((detail) => {
        skipDirty.current = true;
        lastSavedAt.current = detail.updatedAt;
        setState(fromDetail(detail));
        setStatus(detail.status);
        setDeductedAdvance(detail.deductedAdvance ?? null);
        setAdvanceDeduction(detail.advanceDeduction ?? null);
        setFinalNotice(detail.finalInvoiceNotice ?? null);
        setProforma(detail.proforma ?? null);
        setIssued(issuedOf(detail));
        setCancellation(detail.cancellation ?? null);
        // Az új számla kiállítása után a szerkesztő újra felépül: a régi
        // példány kiküldési eredményét a munkamenet-tár hozza át.
        const handedOver = takeSendResultHandoff(
          () => window.sessionStorage,
          detail.id,
        );
        if (handedOver) setSent(handedOver);
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setLoadError(
          cause instanceof Error
            ? cause.message
            : "A bizonylat nem tölthető be.",
        );
      });
    return () => controller.abort();
  }, [canView, documentId, token]);

  const preview = useMemo(
    () => (state ? billingPreview(state) : null),
    [state],
  );

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a számlázáshoz"
        description="billing.view jogosultság szükséges."
      />
    );
  if (loadError)
    return (
      <Alert
        variant="danger"
        title="A bizonylat nem tölthető be"
        description={loadError}
      />
    );
  if (!state)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <Skeleton className="h-72" />
      </PilotThemeRoot>
    );

  const capabilities = getDocumentCapabilities(state.documentType);
  const format = effectiveFormat(state);
  const editable = canManage && EDITABLE_STATUSES.includes(status);
  const delivery = billingEmailDelivery(state.documentType, format);
  const hidden = hiddenFilledFields(state);
  const missing = missingForSave(state);
  const change = (patch: Partial<EditorState>) =>
    setState((current) => (current ? { ...current, ...patch } : current));

  const emailDraft =
    email ??
    defaultBillingEmail(state.documentType, state.customer?.email ?? "");

  // Balázs kérdése a megerősítő ablakban (hétfői lista M1): e-számlánál a címzettel.
  const issueConfirm = billingIssueConfirm(
    state.documentType,
    format,
    splitAddresses(emailDraft.to),
  );

  /** A mentés maga: a tárolt bizonylat, vagy hiba. A kiállítás is ezzel kezd. Az előző mentés után fut (`persistQueue`). */
  const persist = () => {
    const run = persistQueue.current
      .catch(() => undefined)
      .then(() => persistNow());
    persistQueue.current = run;
    return run;
  };
  const persistNow = async () => {
    const savedAt = lastSavedAt.current ?? state.savedUpdatedAt;
    const created = savedAt === null;
    const detail = created
      ? await billingDocumentsApi.create(token, toDraftInput(state, "create"))
      : await billingDocumentsApi.update(token, state.id, {
          ...toDraftInput(state, "update"),
          expectedUpdatedAt: savedAt,
        });
    lastSavedAt.current = detail.updatedAt;
    // A PÉNZTÁR KOSARA EGYSZER LESZ VÁZLAT (barracuda, #1642): az első mentés
    // után a kulcs törlődik, különben egy visszalépés ugyanazokkal a sorokkal
    // nyitna, és a következő mentés egy második vázlatot hozna létre.
    if (created && posHandoffKey)
      clearPosInvoiceHandoff(() => window.sessionStorage, posHandoffKey);
    if (created && contractHandoffKey)
      clearContractInvoiceHandoff(
        () => window.sessionStorage,
        contractHandoffKey,
      );
    return { detail, created };
  };

  /** A végszámla-vázlat tételei újra az ajánlatból (2026-12-15): a szerver építi, a válasz az új állapot. */
  const refreshFinalLines = async (id: string) => {
    setRefreshing(true);
    setSaveError(null);
    try {
      const detail = await billingDocumentsApi.refreshFinalLines(
        token,
        id,
        lastSavedAt.current ?? state?.savedUpdatedAt ?? "",
      );
      skipDirty.current = true;
      lastSavedAt.current = detail.updatedAt;
      setState(fromDetail(detail));
      setFinalNotice(detail.finalInvoiceNotice ?? null);
    } catch (cause) {
      setSaveError(
        cause instanceof Error
          ? cause.message
          : "A tételek frissítése nem sikerült.",
      );
    } finally {
      setRefreshing(false);
    }
  };

  const save = async (): Promise<string | null> => {
    if (missing.length > 0) return null;
    setSaving(true);
    setSaveError(null);
    setPreviewError(null);
    try {
      const { detail, created } = await persist();
      // A TÁROLT ÁLLAPOT A MÉRVADÓ (a szerver számolt), a termék-sor alcíme
      // viszont csak a szerkesztőben él: sorrend szerint átvesszük.
      skipDirty.current = true;
      setState((previous) => {
        const next = fromDetail(detail);
        next.lines = next.lines.map((line, index) => ({
          ...line,
          productLabel: previous?.lines[index]?.productLabel ?? null,
        }));
        return next;
      });
      setStatus(detail.status);
      setSavedAt(
        new Date(detail.updatedAt).toLocaleTimeString("hu-HU", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      );
      if (created)
        router.replace(`${BILLING_EDITOR_PATH}/${detail.id}/szerkesztes`);
      return detail.id;
    } catch (cause) {
      setSaveError(
        cause instanceof Error
          ? cause.message
          : "A vázlat mentése nem sikerült.",
      );
      return null;
    } finally {
      setSaving(false);
    }
  };

  /**
   * AZ ELŐNÉZET KIÁLLÍTÁS ELŐTT (Luca kérése): a Számlázz.hu előnézeti PDF-je
   * új lapon. A szerver a TÁROLT vázlatból kéri, ezért előbb mentünk (ugyanúgy,
   * mint a kiállítás); a bizonylat DRAFT marad, számot nem kap, és a PDF-et
   * nem tároljuk. A lapot a kattintáskor, szinkron nyitjuk meg: a mentés és a
   * letöltés után nyitott lapot a böngésző felugró ablaknak vehetné.
   */
  const showPreview = async () => {
    const tab = window.open("", "_blank");
    setPreviewing(true);
    try {
      const savedId = await save();
      if (!savedId) {
        tab?.close();
        return;
      }
      const blob = await billingDocumentsApi.preview(token, savedId);
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url;
      else window.open(url, "_blank");
    } catch (cause) {
      tab?.close();
      // a mentés ekkor MÁR sikerült (a save() előbb lefutott): az előnézet hibája a saját címét kapja, nem a mentését
      setPreviewError(
        cause instanceof Error
          ? cause.message
          : "Az előnézet nem készíthető el.",
      );
    } finally {
      setPreviewing(false);
    }
  };

  /**
   * A MEGERŐSÍTÉS MEGNYITÁSA (kártya 7ba97e0d): előbb a mostani állapot mentése
   * (a szerver azt állítja ki, amit lát), aztán a szerver összesítője a mentett
   * vázlatról. Az ablak ezt mutatja; a kiállítás a megerősített dátumokkal megy.
   */
  const openIssueConfirm = async () => {
    setSaveError(null);
    setPreviewError(null);
    setSummary(null);
    setSummaryError(null);
    setPending(null);
    setSendChecked(delivery === "REQUIRED");
    setConfirmIssue(true);
    try {
      const saved = await persist();
      // A MENTÉS ÚJ IDŐBÉLYEGE AZ ÁLLAPOTBA IS (Luca díjbekérője, 2026-11-16): a mentés a sor `updatedAt`-ját léptette, és a
      // következő mentés ezt kéri vissza. Ha az állapot a régit tartja, egy elbukott kiállítás után minden mentés és az
      // előnézet is "időközben más is mentette" ütközést ad (és egy új bizonylat újrapróbája újra létrehozni próbálná).
      // a mentés időbélyege nem szerkesztés: a tárolt vázlat a mostani tartalom, nincs mit elveszíteni
      skipDirty.current = true;
      setState((previous) =>
        previous
          ? { ...previous, savedUpdatedAt: saved.detail.updatedAt }
          : previous,
      );
      setPending(saved);
      setSummary(
        await billingDocumentsApi.issueSummary(token, saved.detail.id),
      );
    } catch (cause) {
      setSummaryError(
        cause instanceof Error
          ? cause.message
          : "A számla adatai nem tölthetők be.",
      );
    }
  };

  /**
   * A KIÁLLÍTÁS a megerősítő ablak dátumaival, a mentett vázlat időbélyegével.
   * Siker után a bizonylat csak olvasható, a számot a Számlázz.hu adta. Ha az
   * ablakban az „Elküldöm e-mailben” be volt jelölve, a levél az ablakban álló
   * címre megy ki (Balázs, 2026-11-11 11:20).
   */
  const issue = async (
    confirmation: BillingIssueConfirmation,
    send: boolean,
  ) => {
    if (!pending) return;
    setIssuing(true);
    setSaveError(null);
    try {
      const { detail: saved, created } = pending;
      const issued = await billingDocumentsApi.issue(
        token,
        saved.id,
        saved.updatedAt,
        confirmation,
      );
      skipDirty.current = true;
      lastSavedAt.current = issued.updatedAt;
      setState(fromDetail(issued));
      setStatus(issued.status);
      setIssued(issuedOf(issued));
      // A KIKÜLDÉS ELŐBB, AZ ÚTVÁLTÁS UTÁNA: az új számla útváltásakor a
      // szerkesztő újra felépül, és a régi példányban befejeződő küldés
      // eredménye elveszne (kártya 7976970f).
      const result = send ? await sendAfterIssue(issued) : null;
      if (result) setSent(result);
      if (created) {
        if (result)
          writeSendResultHandoff(
            () => window.sessionStorage,
            issued.id,
            result,
          );
        router.replace(`${BILLING_EDITOR_PATH}/${issued.id}/szerkesztes`);
      }
    } catch (cause) {
      setSaveError(
        cause instanceof Error ? cause.message : "A kiállítás nem sikerült.",
      );
      // a kiállítási kísérlet (foglalás, elutasítás) is lépteti a sor időbélyegét. A bizonylatot TELJESEN visszaolvassuk (tartalom,
      // állapot és időbélyeg együtt, mint a betöltés): a kiállítás előtt minden el volt mentve, tehát nincs mit elveszíteni, és
      // a következő mentés arra épül, ami a szerveren van. Csak az időbélyeg átvétele a 409 védelmet kerülné meg: ha közben más
      // mentett, a mi régi tartalmunk csendben felülírná az övét (barracuda, #2633 review).
      try {
        const current = await billingDocumentsApi.detail(
          token,
          pending.detail.id,
        );
        setStatus(current.status);
        skipDirty.current = true;
        lastSavedAt.current = current.updatedAt;
        setState((previous) => {
          const next = fromDetail(current);
          // a termék-sor alcíme csak a szerkesztőben él: sorrend szerint átvesszük, mint a mentés
          next.lines = next.lines.map((line, index) => ({
            ...line,
            productLabel: previous?.lines[index]?.productLabel ?? null,
          }));
          return next;
        });
      } catch {
        // az olvasás hibája nem rontja a kiállítás hibaüzenetét; a következő mentés a szerver ütközésével jelez
      }
    } finally {
      setIssuing(false);
      setConfirmIssue(false);
      setPending(null);
    }
  };

  /**
   * A KIÁLLÍTÁS UTÁNI KIKÜLDÉS, a szerkesztett levéllel. A bizonylat ekkor MÁR
   * kiállított: ha a küldés elbukik, az nem a kiállítás hibája, és nem is
   * vonható vissza. A felület ezt kimondja, és a részletekre visz, ahol a
   * hiba utáni újrapróbálás ugyanazzal a levéllel megy.
   */
  const sendAfterIssue = async (
    issued: BillingDocumentDetail,
  ): Promise<EditorSendResult> => {
    const mode = billingEmailModeFor(
      issued.status,
      issued.delivery?.status ?? issued.emailStatus,
    );
    if (mode === null) {
      return {
        ok: false,
        error: "A bizonylat most nem küldhető ki.",
      };
    }
    // before the send itself nothing can have gone out, whatever fails
    let posted = false;
    try {
      // AMIHEZ NEM NYÚLTAK, AZ A LEVELEZÉS OLDAL SABLONJA (nautilus #1293): a
      // helyi alapszöveg csak a fiók előnézete, a kiküldés a szerver vázlatát
      // viszi. Ha az nem jön meg, a levél nem megy ki (a hiba alább).
      let letter: BillingEmailDraft;
      if (email !== null) letter = email;
      else {
        const draft = await billingDocumentsApi.templateDraft(token);
        letter = {
          ...emailDraft,
          subject: draft.subject,
          bodyHtml: draft.bodyHtml ?? billingEmailHtmlFromText(draft.body),
        };
      }
      posted = true;
      const after = await billingDocumentsApi.email(token, issued.id, {
        requestId: crypto.randomUUID(),
        mode,
        to: splitAddresses(letter.to),
        cc: splitAddresses(letter.cc),
        bcc: splitAddresses(letter.bcc),
        subject: letter.subject,
        body: billingEmailText(letter.bodyHtml),
        bodyHtml: letter.bodyHtml,
      });
      setStatus(after.status);
      return { ok: true, to: emailDraft.to };
    } catch (cause) {
      return {
        ok: false,
        error: cause instanceof Error ? cause.message : "A levél nem ment ki.",
        ...(posted ? letterDoubt(cause) : {}),
      };
    }
  };

  /**
   * A FIÓK MEGNYITÁSA: a Levelezés oldal sablonja tölti ki a levelet, amíg
   * senki nem írt bele, MENTÉSTŐL FÜGGETLENÜL (nautilus #1300, a bizonylat
   * nélküli vázlat). Balázs a stage-en (acrobot 25337): az új, még nem mentett
   * számla addig a beégetett alapszöveget mutatta, a kiküldés pedig már a
   * sablont vitte, tehát az előnézet és a kimenő levél eltért.
   */
  const openDrawer = () => {
    setDrawerOpen(true);
    if (email !== null || !canSend) return;
    billingDocumentsApi
      .templateDraft(token)
      .then((draft) =>
        setEmail(
          (current) =>
            current ?? {
              ...emailDraft,
              subject: draft.subject,
              bodyHtml: draft.bodyHtml ?? billingEmailHtmlFromText(draft.body),
            },
        ),
      )
      .catch(() => undefined);
  };

  // az előnézethez nem kell a kiküldés feltétele (jog, címzett): csak a vázlat
  const previewDisabledReason = !canIssue
    ? "Az előnézethez billing.issue jog kell."
    : !editable
      ? "Csak vázlatról kérhető előnézet."
      : missing.length > 0
        ? "Előnézet előtt töltsd ki a hiányzó adatokat."
        : null;

  const issueDisabledReason = !canIssue
    ? "A kiállításhoz billing.issue jog kell."
    : !editable
      ? "Ez a bizonylat már nem állítható ki."
      : missing.length > 0
        ? "Kiállítás előtt töltsd ki a hiányzó adatokat."
        : delivery === "REQUIRED" && !canSend
          ? "Az e-számla kiállítása a kiküldéssel együtt megy, ahhoz billing.resend jog is kell."
          : delivery === "REQUIRED" &&
              splitAddresses(emailDraft.to).length === 0
            ? "Add meg a kiküldési e-mail címzettjét."
            : companyTaxNumberReason(state.customer);

  // végszámlán a fizetendő (a tételek és a levonás együtt): ezt kéri a számla, ez megy a levélbe
  const deductionGross =
    state.documentType === "FINAL_INVOICE" && advanceDeduction
      ? advanceDeduction.lines.reduce(
          (sum, line) => sum + Number(line.grossAmount),
          0,
        )
      : 0;
  const grossLabel = preview
    ? formatMoney(
        (Number(preview.totals.grossAmount) + deductionGross).toString(),
        state.currency,
      )
    : "—";

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      {/* az oldalsávos és bármely belső hivatkozásos kilépés is rákérdez, ha van mentetlen változás (nincs automatikus mentés) */}
      <UnsavedChangesGuard when={dirty && editable} />
      <PilotBackLink href={BILLING_LIST_PATH} flush>
        Számlák
      </PilotBackLink>
      <PilotPageHeader
        title={capabilities.newTitle}
        description={`${format === "ELECTRONIC" && state.documentType === "INVOICE" ? "E-számla" : capabilities.label} kiállítása Számlázz.hu-n keresztül.`}
      />

      <BillingDocumentTypeSelector
        documentType={state.documentType}
        format={format}
        onTypeChange={(documentType) => change({ documentType })}
        onFormatChange={(preferredFormat: InvoiceFormat) =>
          change({ preferredFormat })
        }
        source={
          state.sourceType
            ? { type: state.sourceType, id: state.sourceId }
            : null
        }
        hiddenNote={
          hidden.length > 0
            ? `A(z) ${capabilities.label.toLowerCase()} nem használja: ${hidden.join(", ")}. Az értékük megmarad, ha visszaváltasz.`
            : null
        }
      />

      {posSaleError ? (
        <Alert
          variant="danger"
          title="Az eladás adatai nem kerültek a számlára"
          description={posSaleError}
        />
      ) : state.sourceType === "POS_TRANSACTION" && !issued ? (
        <PilotCallout
          tone="aqua"
          title="Pénztári eladás számlája"
          description="A készletet az eladás már levonta, ez a számla nem vonja le újra. Ezért új terméket ide ne vegyél fel: azt külön számlázd."
        />
      ) : null}

      {proforma?.paid === true && status !== "ISSUED" ? (
        // Autokassza (emlék 2141, számlázási brief, 2. pont): figyelmeztet,
        // nem tilt
        <Alert
          // az Alert két változata közül: egy második bizonylat kockázata
          variant="danger"
          title="A díjbekérőt már kifizették"
          description={`A(z) ${proforma.number ?? "díjbekérő"} kifizetett: a Számlázz.hu Autokasszája kiállíthatott belőle bizonylatot. Kiállítás előtt nézd meg a Számlázz.hu-n, hogy ne legyen kettő.`}
        />
      ) : null}

      {state.documentType === "FINAL_INVOICE" && finalNotice && !issued ? (
        <Alert
          // a túlszámlázás kockázata: egy kiállított végszámla csak sztornóval javítható
          variant="danger"
          title={
            finalNotice.code === "QUOTE_AMENDED"
              ? "Az ajánlat a vázlat óta módosult"
              : "Több előleg-mérföldkő az ajánlaton"
          }
          description={finalNotice.message}
          action={
            finalNotice.code === "QUOTE_AMENDED" && documentId ? (
              <PilotButton
                variant="secondary"
                size="regular"
                // a frissítés a tételeket cseréli: egy nem mentett módosítás elveszne, ezért előbb mentés
                disabled={dirty || saving || refreshing}
                title={dirty ? "Előbb mentsd a vázlatot." : undefined}
                onClick={() => void refreshFinalLines(documentId)}
              >
                Tételek frissítése az ajánlatból
              </PilotButton>
            ) : undefined
          }
        />
      ) : null}

      {state.documentType === "FINAL_INVOICE" ? (
        <Alert
          variant="info"
          title="Végszámla"
          description={`${
            finalNotice ? "" : "A tételek a TELJES ellenérték, nem a maradék. "
          }${
            deductedAdvance
              ? `A(z) ${deductedAdvance.number ?? "előlegszámla"} előleget${
                  deductedAdvance.grossAmount
                    ? ` (bruttó ${formatMoney(deductedAdvance.grossAmount, state.currency)})`
                    : ""
                } kiállításkor egy levonó sor vonja le a végszámlán (ÁFA-kulcsonként, az előleg saját összegével); a fizetendő a tételek összege mínusz az előleg.`
              : "A levonandó előleget kiállításkor egy levonó sor vonja le a végszámlán; a fizetendő a tételek összege mínusz az előleg."
          }`}
        />
      ) : null}

      {issued ? (
        <Alert
          variant="info"
          title={`Kiállítva: ${issued.number}`}
          description="A bizonylat számát a Számlázz.hu adta."
          action={
            <div className="flex flex-wrap gap-2">
              <div
                role="group"
                aria-label="A kiállított bizonylat PDF-je"
                className="flex flex-wrap gap-2"
              >
                <PilotButton
                  variant="secondary"
                  size="regular"
                  onClick={() => pdf.view(issued.id)}
                  disabled={!issued.pdfAvailable || pdf.busy}
                  title={issued.pdfAvailable ? undefined : PDF_MISSING}
                >
                  Számlakép megtekintése
                </PilotButton>
                <PilotButton
                  variant="secondary"
                  size="regular"
                  onClick={() => pdf.download(issued.id, issued.number)}
                  disabled={!issued.pdfAvailable || pdf.busy}
                  title={issued.pdfAvailable ? undefined : PDF_MISSING}
                >
                  PDF letöltése
                </PilotButton>
              </div>
              <Link
                href={BILLING_LIST_PATH}
                className="inline-flex items-center rounded-md bg-white px-3 py-2 text-sm font-medium text-pilot-grey-800 ring-1 ring-pilot-grey-200 hover:bg-pilot-grey-50"
              >
                Vissza a számlákhoz
              </Link>
              {canIssue &&
              stornoOffered({
                status,
                documentNumber: issued.number,
                documentType: state.documentType,
                cancellation,
              }) ? (
                <BillingStornoButton
                  disabled={storno.busy}
                  onClick={() => storno.setOpen(true)}
                />
              ) : null}
            </div>
          }
        />
      ) : null}
      {issued &&
      cancellation &&
      !(storno.error && cancellation.state === "ISSUE_FAILED") ? (
        <BillingCancellationNotice
          cancellation={cancellation}
          documentId={issued.id}
          token={token}
        />
      ) : null}
      {storno.error ? (
        <Alert
          variant="danger"
          title="A sztornó nem sikerült"
          description={storno.error}
        />
      ) : null}
      {pdf.error ? (
        <Alert
          variant="danger"
          title="A PDF nem érhető el"
          description={pdf.error}
        />
      ) : null}
      {sent?.ok ? (
        <Alert
          variant="info"
          title="Kiküldve"
          description={`Az értesítő levél elment: ${sent.to}.`}
        />
      ) : null}
      {sent && !sent.ok && sent.unknown ? (
        <Alert
          variant="danger"
          title="A bizonylat kiállítva, de nem tudni, kiment-e a levél"
          description={
            sent.unknown === "server"
              ? `${sent.error} A kiállítás ettől érvényes.`
              : `${sent.error} A kiállítás ettől érvényes. Mielőtt újra küldöd, a bizonylat lapján nézd meg, hogy elküldöttként áll-e.`
          }
          action={
            sent.unknown === "server" ? undefined : (
              <Link
                href={`${BILLING_LIST_PATH}/${state.id}`}
                className="text-sm font-semibold text-pilot-aqua-700 underline"
              >
                Megnézem a bizonylat lapján
              </Link>
            )
          }
        />
      ) : null}
      {sent && !sent.ok && !sent.unknown ? (
        <Alert
          variant="danger"
          title="A bizonylat kiállítva, de a levél nem ment ki"
          description={`${sent.error} A kiállítás ettől érvényes; a levél a részleteknél újrapróbálható.`}
          action={
            <Link
              href={`${BILLING_LIST_PATH}/${state.id}`}
              className="text-sm font-semibold text-pilot-aqua-700 underline"
            >
              Részletek és újrapróbálás
            </Link>
          }
        />
      ) : null}
      {!editable ? (
        <Alert
          variant="info"
          title="Csak olvasható"
          description={
            canManage
              ? "Ez a bizonylat már kiállítás alatt van vagy ki van állítva."
              : "A szerkesztéshez billing.create jogosultság szükséges."
          }
        />
      ) : null}
      {saveError ? (
        <Alert
          variant="danger"
          title="A mentés nem sikerült"
          description={saveError}
        />
      ) : null}
      {previewError ? (
        <Alert
          variant="danger"
          title="Az előnézet nem készült el"
          description={previewError}
        />
      ) : null}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <BillingPartnerCard
            token={token}
            customer={state.customer}
            onChange={(customer, terms) =>
              setState((current) =>
                current
                  ? withCustomer(current, customer, terms.paymentDueDays)
                  : current,
              )
            }
            disabled={!editable}
          />
          <BillingDocumentFields
            state={state}
            format={format}
            onChange={(key, value) =>
              change(
                key === "dueDate"
                  ? { dueDate: value, dueDateTouched: true }
                  : { [key]: value },
              )
            }
            disabled={!editable}
          />
          <BillingDocumentLineEditor
            token={token}
            lines={state.lines}
            amounts={preview?.lines ?? null}
            currency={state.currency}
            onChange={(lines) => change({ lines })}
            onLineUpdate={(key, update) =>
              setState((current) =>
                current
                  ? {
                      ...current,
                      lines: current.lines.map((line) =>
                        line.key === key ? update(line) : line,
                      ),
                    }
                  : current,
              )
            }
            disabled={!editable}
            // a végszámla levonó sorai a tételek UTÁN, a táblázatban (2026-12-16): a szerver számolja, nem szerkeszthetők
            trailingLines={
              state.documentType === "FINAL_INVOICE" && advanceDeduction
                ? advanceDeduction.lines.map((line) => ({
                    key: `levonas-${line.vatRatePercent}`,
                    description: line.description,
                    vatRatePercent: line.vatRatePercent,
                    grossAmount: line.grossAmount,
                  }))
                : []
            }
          />
        </div>

        <aside className="flex flex-col gap-6">
          <BillingDocumentSummary
            documentType={state.documentType}
            format={format}
            currency={state.currency}
            paymentMethod={state.paymentMethod || null}
            preview={preview}
            deduction={
              state.documentType === "FINAL_INVOICE"
                ? (advanceDeduction?.lines ?? null)
                : null
            }
            onSave={() => void save()}
            saving={saving}
            saveDisabledReason={
              !editable
                ? "szerkesztési jog vagy szerkeszthető állapot"
                : missing.length > 0
                  ? missing.join(", ")
                  : null
            }
            savedLabel={savedAt ? `Mentve ${savedAt}.` : null}
            invoicePreview={{
              onClick: () => void showPreview(),
              disabledReason: previewDisabledReason,
              busy: previewing,
            }}
            issue={{
              onClick: () => void openIssueConfirm(),
              disabledReason: issueDisabledReason,
              busy: issuing,
            }}
          />
          {delivery !== "NONE" ? (
            <PilotSection
              title="Kiküldési e-mail"
              subtitle={
                delivery === "REQUIRED"
                  ? "A kiállítás része; kiállítás előtt szerkeszthető."
                  : "Nem kötelező; kiállítás után is elküldhető."
              }
            >
              <p className="text-xs text-pilot-grey-500">Címzett</p>
              <p className="text-sm font-semibold text-pilot-grey-900">
                {emailDraft.to || "Nincs e-mail cím a partnernél"}
              </p>
              <div className="mt-3">
                <PilotButton
                  variant="secondary"
                  size="regular"
                  onClick={openDrawer}
                >
                  E-mail szerkesztése
                </PilotButton>
              </div>
            </PilotSection>
          ) : null}
          <PilotCallout
            tone="aqua"
            title="Mi történik véglegesítéskor?"
            description={
              <>
                1. Az Acropora OS elküldi az adatokat a Számlázz.hu-nak.
                <br />
                2. Siker esetén megkapjuk a bizonylat számát
                {format === "ELECTRONIC" ? " és az e-számlát" : ""}.
                {delivery === "REQUIRED" ? (
                  <>
                    <br />
                    3. Ezután megy ki a szerkesztett értesítő levél.
                  </>
                ) : null}
              </>
            }
          />
          {deleteOffered({
            documentId,
            status,
            savedUpdatedAt: state.savedUpdatedAt,
            issued: issued !== null,
            canManage,
          }) ? (
            <BillingDraftDelete
              token={token}
              id={state.id}
              updatedAt={state.savedUpdatedAt ?? ""}
              onDeleted={() => router.replace(BILLING_LIST_PATH)}
            />
          ) : null}
        </aside>
      </div>

      {delivery !== "NONE" ? (
        <BillingDocumentEmailDrawer
          images={canReadMailImages ? mailImages : undefined}
          imageUpload={canUploadMailImages}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          documentType={state.documentType}
          format={format}
          draft={emailDraft}
          onChange={setEmail}
          customerName={state.customer?.name ?? "Nincs kiválasztott partner"}
          grossLabel={grossLabel}
          meta={[
            capabilities.showsPaymentFields ? state.paymentMethod : null,
            capabilities.showsPaymentFields && state.dueDate
              ? `fizetési határidő: ${state.dueDate.replaceAll("-", ". ")}.`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          known={{
            customer_name: state.customer?.name ?? "{{customer_name}}",
            gross_total: grossLabel,
            due_date: state.dueDate
              ? `${state.dueDate.replaceAll("-", ". ")}.`
              : "{{due_date}}",
            order_number: state.reference || "{{order_number}}",
          }}
        />
      ) : null}
      <BillingIssueConfirmDialog
        open={confirmIssue}
        testIssuer={testIssuer}
        title={issueConfirm.question}
        consequence={`A kiállítással valódi ${capabilities.label.toLowerCase()} készül a Számlázz.hu-n, saját számmal. A bizonylat ezután nem szerkeszthető.`}
        confirmLabel={issueConfirm.confirmLabel}
        summary={summary}
        loadError={summaryError}
        customerHref={
          state.customer ? `/vevok/${state.customer.id}` : undefined
        }
        recipients={splitAddresses(emailDraft.to)}
        delivery={delivery}
        send={sendChecked}
        onSendChange={setSendChecked}
        busy={issuing}
        onConfirm={(confirmation, send) => void issue(confirmation, send)}
        onCancel={() => {
          setConfirmIssue(false);
          setPending(null);
        }}
      />
      {issued ? (
        <BillingStornoDialog
          number={issued.number}
          fromPosSale={state.sourceType === "POS_TRANSACTION"}
          open={storno.open}
          busy={storno.busy}
          onConfirm={() => void storno.confirm(issued.id)}
          onCancel={() => storno.setOpen(false)}
        />
      ) : null}
    </PilotThemeRoot>
  );
}
