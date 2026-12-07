"use client";

import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  Alert,
  ConfirmDialog,
  EmptyState,
  Icon,
  PageHeader,
  Skeleton,
  PilotSelect,
  PAGE_GUTTER_X,
} from "@acropora/ui";
import {
  hasPermission,
  isFinishedServiceJob,
  MAINTENANCE_STEP_LABELS,
  PERMISSIONS,
  type ServiceJobDetail,
  type ServiceJobDocumentSummary,
  type ServiceJobHandoverMailPreview,
  type ServiceJobStatusValue,
  type ServiceJobTimelineEntry,
  type WorksheetAttachableItem,
  worksheetListLines,
  uploadAccept,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ServiceRecordMedia } from "@/components/mediatar/service-record-media-card";
import { useListHref } from "@/components/navigation-history";
import { ContextConversationButton } from "@/components/messages/context-conversation-button";
import { serviceJobsApi } from "@/lib/api/service-jobs";
import { worksheetsApi } from "@/lib/api/worksheets";
import {
  formatDateTime,
  formatLaborHours,
  worksheetDisplayLabel,
  worksheetDisplayPilotVariant,
} from "@/components/worksheets/worksheet-labels";
import { megjegyzesKuldheto } from "../megjegyzes-celja";
import { HandoverMailDialog } from "../handover-mail-dialog";
import { KULDES_KIHAGYAS_OKA } from "../handover-mail-skip-reason";
import { PartnerPicker } from "../partner-picker";
import {
  canOverrideRetention,
  DocumentDeleteReasonDialog,
  retentionOverrideOf,
} from "@/components/documents/document-delete-reason-dialog";
import { ServiceDocumentGallery } from "@/components/service/service-document-gallery";
import { ServiceOfflineNotice } from "@/components/service/service-offline-notice";
import {
  DROP_ZONE_ACTIVE,
  splitByKinds,
  useFileDrop,
} from "@/components/service/use-file-drop";
import { PilotDelegatedColleaguesCard } from "./pilot-delegated-colleagues-card";
import { PilotLinkedWorksheetsCard } from "./pilot-linked-worksheets-card";
import { ServiceJobPlacementEditor } from "../service-job-placement-editor";
import { GeneralMaintenanceCard } from "../general-maintenance-card";
import { MaintenanceKindControl } from "../maintenance-kind-control";
import { ServiceJobFieldsEditor } from "../service-job-fields-editor";
import { ServiceJobDelete } from "../service-job-delete";
import { CompletionCertificatePanel } from "../completion-certificate-panel";
import { MaintenanceInvoicePanel } from "../maintenance-invoice-panel";
import { MaintenancePackagePanel } from "../maintenance-package-panel";
import {
  MaintenanceProcessSteps,
  maintenanceProcessSteps,
  packageSendBlockedReason,
  type StepInputs,
} from "../maintenance-process-steps";
import {
  serviceJobNoteDescription,
  completionCertificateBlockedReason,
  serviceJobSourceText,
  serviceJobStatusLabel,
  serviceJobWorksheetLabel,
} from "../service-job-labels";
import { assigneeNames, NO_ASSIGNEE } from "./pilot-service-job-list-view";
import {
  closeBlockedSentence,
  commonLabel,
  commonPilotVariant,
  commonReasonText,
  commonStateOf,
  serviceJobStepLabel,
} from "../common-status-view";
import { PilotMoreMenu } from "@/components/pilot/pilot-more-menu";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotDataRow,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

/**
 * A FIGMA MAKE TERV ÁTÜLTETÉSE -- HIBAJEGY ADATLAP (2. kör a háromból).
 *
 * Acrobot kérése (msg 23137/23138/23139), forrás:
 * `exchange/figma-hibajegyek-make-6/src/HibajegyekScreen.tsx`
 * (`HibajegyDetail`, a delegálás-kártyával egyben, a 6. Make-export).
 *
 * === A VARRAT SZÁNDÉKOS, ÉS MÁR VOLT RÁ PRECEDENS -- EGY KIVÉTELLEL ===
 *
 * A lap SAJÁT kártyái (fejléc, "Mi a baj?", "Munkalapok", "Lezárás és
 * átadás", "Következő lépés", "Előzmények") Figma-stílust kapnak. A
 * legtöbb ÖSSZETETT, ma is működő beágyazott alrendszer (helyszín+eszköz-
 * szerkesztő, fénykép-galéria, átadás e-mail dialógus, partner-választó,
 * törlés-megerősítő) VÁLTOZATLAN kinézettel marad -- ugyanaz a minta, mint
 * a `pilot-aquarium-editor-page.tsx`-en (ott a `ConfirmDialog` és a
 * `CustomerPicker` is a régi `@acropora/ui` stílusban marad). Bejelentve
 * acrobotnak: murena, 2026-09-24 (msg 23166).
 *
 * === A DELEGÁLÁS KÁRTYÁJA KIVÉTEL A VARRAT ALÓL ===
 *
 * A fenti seam-javaslatra acrobot válasza (msg 23168, Balázs kérése
 * alapján): a "Delegált kollégák" kártya és a kollégaválasztó NEM
 * maradhat régi kinézetben, mert ezt Balázs KÜLÖN kérte a Figmában (az 5b
 * kiegészítés: kártya az adatlap tetején, avatar-lista, választó chipekkel
 * -- lásd `exchange/figma-leiras-5b-hibajegy-delegalas-2026-09-24.md`). A
 * régi `ServiceJobAssigneeEditor` helyett ezért a `PilotDelegatedColleaguesCard`
 * fut, ami a Figma `DegalaltKollegakCard`/`DelegalasPicker` mintáját
 * követi, a MEGLÉVŐ `serviceJobsApi.setAssignees` végpontra és
 * `useAssignableUsers` jelölt-listára építve -- ez tehát a VARRAT
 * kivétele, nem az általános szabály megszegése. A többi felsorolt
 * alrendszer (helyszín+eszköz, galéria, átadás, partner, törlés) marad a
 * varrat alatt, régi stílusban.
 *
 * === THE SERVICE REDESIGN (Figma 423:234, Balázs, 2026-10-04) ===
 *
 * The page follows the redesign's two columns. Left: the report, photos and
 * files, the worksheets behind the job, the asset card and "Ami történt".
 * Right: the next step as its own strong panel, the case data, the
 * assignees' card and "Kezelés". The assignees' card moved from the top of
 * the left column (its 2026-09-24 place) to the right, where the design keeps
 * the people; it is the same card inside. Nothing the page did before is
 * gone: the duplicate "Lezárás és átadás" card was dropped because its two
 * buttons stay in the header, where they already were.
 *
 * === "DELEGÁLTA: X" -- ÚJ MEZŐ, MEGLÉVŐ ADATBÓL ===
 *
 * A teljes Figma-hűséghez a delegálás-kártya soronként kiírja, ki és
 * mikor delegált. Ehhez a `ServiceJobAssignee.assignedByName` mező
 * felvéve (2026-09-24), a részletlap lekérdezése kibővítve -- lásd
 * `pilot-delegated-colleagues-card.tsx` fejlécét.
 *
 * === MUNKALAP-SOR: ÁLLAPOT ÉS MUNKAÓRA, 2026-10-04 ÓTA ===
 *
 * The link carries the sheet's current status, line count and labour hours
 * since the redesign's API change (E3), so each row shows the same display
 * status as the worksheet list and its hours. A technician per sheet is
 * still not shown: the link does not carry one, and nothing is invented.
 *
 * === AZ IDŐVONAL NÉGY VALÓS FORRÁSBÓL ÁLL, NEM ÖTBŐL ===
 *
 * A Figma minta öt eseménytípust ismer (létrehozás, munkalap, állapot,
 * e-mail, megjegyzés). A valódi `ServiceJobTimelineEntry` csak négyet
 * (status, worksheet, asset, document -- ez utóbbi kizárólag TÖRLÉS,
 * lásd `ServiceJobDocumentRemoval` fejlécét). "E-mail kiküldve" esemény
 * MA nincs a naplóban; a kiküldés ténye a "Lezárás és átadás" kártyán
 * látszik, nem az időrendben.
 *
 * === A ROUTE MAINTENANCE JEGYET IS KISZOLGÁL, NEM CSAK REPAIR-T ===
 *
 * TÉVES FELTEVÉS ÁLLT ITT KORÁBBAN, acrobot javította (msg 23174,
 * 2026-09-24): a `/szerviz/hibajegyek/[id]` útvonal NEM csak hibajegyeket
 * (REPAIR) szolgál ki. A karbantartás-lista (akkor a régi közös lista,
 * `kind="MAINTENANCE"`, 2026-11-26 óta törölve) MINDEN sorát erre az útvonalra viszi -- a
 * `/szerviz/karbantartas/` alatt NINCS saját `[id]/page.tsx`, csak
 * `page.tsx` (lista) és `uj/` (felvitel). A mai (nem-pilot)
 * `service-job-detail-page.tsx` ezért `job.kind === "MAINTENANCE"`
 * esetén megjeleníti a `CompletionCertificatePanel`-t (teljesítési
 * igazolás kiállítása) és a `MaintenancePackagePanel`-t (karbantartási
 * csomag összeállítás + kiküldés) -- ez a lap éles kiadás esetén
 * LEVETTE VOLNA ezt a két panelt minden karbantartási jegyről, amíg ezt
 * a hibát nem javítottuk. A két panel most a régi kinézetben, a jobb
 * hasábban áll, "Az ügy adatai" alatt -- ugyanott, ahol a mai lapon --,
 * mert mindkettő önálló, ma is működő alrendszer (saját `ServicePanel`,
 * saját adatlekérés), tehát a varrat alá tartozik, nem a lap saját
 * kártyái közé.
 */

/** A karbantartási lap naplójában a hibajegy-állapotváltások nem látszanak: ott nincs állapotgép, csak a létrejötte. */
/**
 * WHAT THE "+ FOTÓ" PICKER OFFERS, AND WHAT A DROPPED FILE IS CHECKED AGAINST (Balázs 2026-12-02, task
 * t-20261202-karbantartas-foto-behuzas: a colleague could only browse, not drag a photo onto the maintenance sheet). The
 * dialog filters by `accept`, a drop does not, so both paths go through `splitByKinds` before the upload.
 */
const DOCUMENT_KINDS = ["jpeg", "png", "pdf"] as const;

const visibleTimeline = (
  timeline: readonly ServiceJobTimelineEntry[],
  maintenance: boolean,
) =>
  maintenance
    ? timeline.filter(
        (entry) => entry.kind !== "status" || entry.event.fromStatus === null,
      )
    : timeline;

function timelineLine(
  entry: ServiceJobTimelineEntry,
  maintenance: boolean,
): string {
  if (entry.kind === "status") {
    const to = serviceJobStatusLabel[entry.event.toStatus];
    if (entry.event.fromStatus === null)
      return maintenance
        ? "A karbantartási lap létrejött."
        : `A hibajegy létrejött (${to}).`;
    const from = serviceJobStatusLabel[entry.event.fromStatus];
    return `${from} → ${to}`;
  }
  if (entry.kind === "worksheet")
    return `Munkalap a ${maintenance ? "karbantartási lap" : "jegy"} alatt: ${serviceJobWorksheetLabel(entry.worksheet)}`;
  // az általános karbantartás lépései (kártya e8d15fd8): Kiszerelve, Szervizben, Visszaszerelve, Beüzemelve
  if (entry.kind === "step")
    return `Az általános karbantartás lépése: ${MAINTENANCE_STEP_LABELS[entry.step].toLowerCase()}`;
  if (entry.kind === "document") {
    const mi =
      entry.removal.documentType === "PHOTO"
        ? `fényképet (${entry.removal.fileName})`
        : `csatolmányt (${entry.removal.fileName})`;
    return entry.removal.actorName
      ? `${entry.removal.actorName} törölt egy ${mi}`
      : `Törölt ${mi}`;
  }
  return `Eszköz a ${maintenance ? "karbantartási lapon" : "jegyen"}: ${entry.asset.assetNumber} (${entry.asset.assetName})`;
}

/** Where the maintenance job's items come from (karbantartási felmérés S7). */
function ServiceJobSourceValue({
  source,
}: {
  source: ServiceJobDetail["source"];
}) {
  const text = serviceJobSourceText(source);
  return (
    <>
      <span className="block">{text.headline}</span>
      {text.detail ? (
        <span className="block text-xs text-pilot-grey-400">{text.detail}</span>
      ) : null}
    </>
  );
}

/** Az időrend-ikon négy valós forrásra -- ugyanaz a forma, mint a Figma tervé, a saját négy kindünkre igazítva. */
function TimelineIcon({ kind }: { kind: ServiceJobTimelineEntry["kind"] }) {
  const cfg: Record<
    ServiceJobTimelineEntry["kind"],
    { bg: string; stroke: string; path: string }
  > = {
    status: {
      bg: "bg-pilot-amber-100",
      stroke: "#b45309",
      path: "M8 4v4l2.5 2.5",
    },
    worksheet: {
      bg: "bg-pilot-grey-100",
      stroke: "#6b7583",
      path: "M4 8h8M4 5h8M4 11h5",
    },
    asset: {
      bg: "bg-pilot-aqua-100",
      stroke: "#0b7a6e",
      path: "M8 2l5 3v6l-5 3-5-3V5l5-3z",
    },
    document: {
      bg: "bg-pilot-grey-100",
      stroke: "#6b7583",
      path: "M4 6h8M4 9h6",
    },
    // az általános karbantartás lépése (kártya e8d15fd8): az eszköz-ikon rokona, nyíl a szerviz felé
    step: {
      bg: "bg-pilot-aqua-100",
      stroke: "#0b7a6e",
      path: "M3 8h9M9 5l3 3-3 3",
    },
  };
  const { bg, stroke, path } = cfg[kind];
  return (
    <span
      className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full ring-2 ring-white ${bg}`}
    >
      <svg
        width={12}
        height={12}
        viewBox="0 0 16 16"
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={path} />
      </svg>
    </span>
  );
}

/**
 * THE NEXT STEP'S BUTTONS (Picasso 3.2): the first allowed step is the one primary button, the rest sit behind "További lépések".
 * A blocked Lezárás is dimmed wherever it stands, and the sentence under it says what is missing.
 */
function NextStepButtons({
  status,
  steps,
  stepping,
  closeBlocked,
  onChoose,
}: {
  status: ServiceJobStatusValue;
  steps: readonly ServiceJobStatusValue[];
  stepping: boolean;
  closeBlocked: string | null;
  onChoose: (to: ServiceJobStatusValue) => void;
}) {
  const [main, ...rest] = steps;
  const blockedOf = (to: ServiceJobStatusValue) =>
    to === "COMPLETED" ? closeBlocked : null;
  const blocked =
    (main ? blockedOf(main) : null) ??
    rest.map(blockedOf).find((reason) => reason) ??
    null;
  return (
    <>
      {main ? (
        <PilotButton
          variant={main === "CANCELLED" ? "danger" : "primary"}
          size="regular"
          fullWidth
          disabled={stepping || blockedOf(main) !== null}
          aria-describedby={blocked ? "pilot-lezaras-akadaly" : undefined}
          onClick={() => onChoose(main)}
        >
          {serviceJobStepLabel(status, main)}
        </PilotButton>
      ) : null}
      {blocked ? (
        <p id="pilot-lezaras-akadaly" className="text-xs text-pilot-grey-600">
          {blocked}
        </p>
      ) : null}
      <PilotMoreMenu
        label="További lépések"
        groupLabel="A többi megengedett lépés"
        items={rest.map((to) => ({
          key: to,
          label: serviceJobStepLabel(status, to),
          danger: to === "CANCELLED",
          disabled: stepping || blockedOf(to) !== null,
          onSelect: () => onChoose(to),
        }))}
      />
    </>
  );
}

/**
 * A KARBANTARTÁSI LAP NEM HIBAJEGY (Balázs és Luca, 2026-11-18, Luca-Balázs-Acrobot szál; acrobot 55781-55787): ugyanez az adatlap
 * szolgálja ki a háttérben ServiceJob(MAINTENANCE)-ként élő karbantartási lapot is, de a felhasználó SEHOL nem láthatja hibajegyként.
 * `route`: melyik útvonalon áll a lap (`/szerviz/hibajegyek/[id]` vagy `/szerviz/karbantartas/[id]`); ha a jegy fajtája nem ehhez az
 * útvonalhoz tartozik, a lap átvált a sajátjára (minden régi link, levél, keresési találat így működik tovább). Elhagyva: nincs átváltás.
 *
 * A karbantartási lapon NINCS hibajegy-állapotgép (a Következő lépés), partner-állapot, Kezelés blokk (Helyszín, Elrejtés), meglévő
 * munkalap csatolása/leválasztása, és a partner felé szóló beszélgetés: az állapot a munkalapok aláírásából jön (minden aláírva = Kész,
 * különben Folyamatban), és a munkalapok az első blokk.
 */
export type ServiceJobRoute = "hibajegyek" | "karbantartas";

const routeOfKind = (kind: ServiceJobDetail["kind"]): ServiceJobRoute =>
  kind === "MAINTENANCE" ? "karbantartas" : "hibajegyek";

export function PilotServiceJobDetailPage({
  jobId,
  route,
}: {
  jobId: string;
  route?: ServiceJobRoute;
}) {
  const { session } = useAuth();
  const router = useRouter();
  const listHref = useListHref("/szerviz/hibajegyek");
  const maintenanceListHref = useListHref("/szerviz/karbantartas");
  const [job, setJob] = useState<ServiceJobDetail | null>(null);
  // A teljesítési igazolás panel változása (kiállítás, aláírt PDF) újratölti a mellette álló számla-kártyát (stage-végigjárás, 2026-11-18).
  const [certificateVersion, setCertificateVersion] = useState(0);
  // a számla-panel változása (piszkozat, kiállítás, törlés): a lépéssor újraolvas (a panelek maguktól nem szólnak egymásnak)
  const [invoiceVersion, setInvoiceVersion] = useState(0);
  // what the maintenance step strip read (certificates, invoice): the page decides from the same data which step's panel can act
  const [processData, setProcessData] = useState<
    Pick<StepInputs, "certificates" | "invoice">
  >({ certificates: null, invoice: undefined });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
    A KET SZERKESZTO-VALTO (Figma-igazitas, 2026-09-25): a "Mi a baj?" es az
    "Eszköz" kartya fejleceben all egy "Szerkesztés"/"Bezárás" hivatkozas,
    nem a kartya torzseben egy sajat gomb -- lasd a `ServiceJobFieldsEditor`
    `open`/`onOpenChange` fejlecet a masodikhoz, es az uj, olvaso "Eszköz"
    osszefoglalot a harmadikhoz.
  */
  const [editingDescription, setEditingDescription] = useState(false);
  const [editingPlacement, setEditingPlacement] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [stepping, setStepping] = useState(false);
  // a két végállapot-lépés (Lezárás, Meghiúsultnak jelölés) megerősítő ablaka: a lépés célja, amíg nyitva van
  const [confirmStep, setConfirmStep] = useState<
    "COMPLETED" | "CANCELLED" | null
  >(null);
  const [note, setNote] = useState("");
  const [noteCelja, setNoteCelja] = useState<ServiceJobStatusValue | null>(
    null,
  );
  const [attachable, setAttachable] = useState<WorksheetAttachableItem[]>([]);
  const [chosenSheet, setChosenSheet] = useState("");
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [sheetToDetach, setSheetToDetach] = useState<string | null>(null);
  const [partnerError, setPartnerError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<ServiceJobDocumentSummary[]>([]);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // its own state, not `documentsError`: the reload after the upload clears that one, and the notice must stay
  const [skippedFiles, setSkippedFiles] = useState<string[]>([]);
  const [documentToDelete, setDocumentToDelete] =
    useState<ServiceJobDocumentSummary | null>(null);
  // the second step: the server refused the deletion for retention, and an administrator may give a reason
  const [retainedDocument, setRetainedDocument] = useState<{
    document: ServiceJobDocumentSummary;
    message: string;
  } | null>(null);
  const [deletingDocument, setDeletingDocument] = useState(false);
  const [downloadingPackage, setDownloadingPackage] = useState(false);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [mailPreview, setMailPreview] =
    useState<ServiceJobHandoverMailPreview | null>(null);
  const [mailPreviewError, setMailPreviewError] = useState<string | null>(null);
  const [mailSendError, setMailSendError] = useState<string | null>(null);
  const [mailSending, setMailSending] = useState(false);
  const [mailResult, setMailResult] = useState<string | null>(null);
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_MANAGE),
  );
  const canHide = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_HIDE),
  );
  const canDelete = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_JOB_DELETE),
  );
  const token = session?.token ?? "";

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setJob(await serviceJobsApi.detail(token, jobId, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A hibajegy nem tölthető be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, jobId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // a lap a saját fajtájának útvonalára tér át (a régi hibajegy-linkek a karbantartási lapot is idehozzák)
  const wrongRoute = job && route && route !== routeOfKind(job.kind);
  useEffect(() => {
    if (job && route && route !== routeOfKind(job.kind))
      router.replace(`/szerviz/${routeOfKind(job.kind)}/${jobId}`);
  }, [job, route, jobId, router]);

  const jobCustomerId = job?.customerId ?? null;
  useEffect(() => {
    if (!canManage || jobCustomerId === null) return;
    const controller = new AbortController();
    worksheetsApi
      .attachable(token, jobCustomerId, controller.signal)
      .then((response) => setAttachable(response.items))
      .catch(() => undefined);
    return () => controller.abort();
  }, [canManage, jobCustomerId, token]);

  const step = async (to: ServiceJobStatusValue) => {
    const ellenorzes = megjegyzesKuldheto({
      szoveg: note,
      celzott: noteCelja,
      most: to,
      cimke: (lepes) =>
        job
          ? serviceJobStepLabel(job.status, lepes)
          : serviceJobStatusLabel[lepes],
    });
    if (!ellenorzes.rendben) {
      setStepError(ellenorzes.uzenet);
      // the confirm dialog closes too: the reason is in the panel, under the buttons
      setConfirmStep(null);
      return;
    }

    setStepping(true);
    setStepError(null);
    try {
      await serviceJobsApi.move(token, jobId, {
        to,
        note: note.trim() || null,
      });
      setNote("");
      setNoteCelja(null);
      await load();
    } catch (cause) {
      setStepError(
        cause instanceof Error ? cause.message : "A lépés nem sikerült.",
      );
      setNoteCelja(note.trim() === "" ? null : to);
    } finally {
      setStepping(false);
      setConfirmStep(null);
    }
  };

  const refreshAttachable = async () => {
    if (jobCustomerId === null) return;
    const response = await worksheetsApi.attachable(token, jobCustomerId);
    setAttachable(response.items);
  };

  const setPartner = async (customerId: string) => {
    setPartnerError(null);
    try {
      await serviceJobsApi.setPartner(token, jobId, customerId);
      await load();
    } catch (cause) {
      setPartnerError(
        cause instanceof Error
          ? cause.message
          : "A partner beállítása nem sikerült.",
      );
    }
  };

  const loadDocuments = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      try {
        const response = await serviceJobsApi.documents(token, jobId, signal);
        setDocuments(response.items);
        setDocumentsError(null);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setDocumentsError(
          cause instanceof Error
            ? cause.message
            : "A csatolmányok nem tölthetők be.",
        );
      }
    },
    [canView, jobId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDocuments(controller.signal);
    return () => controller.abort();
  }, [loadDocuments]);

  /*
    A FELIRAT MEZO ELTUNT INNEN (Figma-igazitas, 2026-09-25): a feltoltes a
    "+ fotó" csempere kerul, felirat nelkul -- Balazs kerese szerint a
    felirat a feltoltes UTANI lepesbe kerult, ami mar MEGVAN es MUKODIK (lasd
    a `ServiceDocumentGallery` `onSaveCaption`/"Felirat" gombjat lejjebb). A
    hivas ezert innentol kozvetlenul a kivalasztott fajlokat kapja, nem egy
    kozbenso `documentFiles` allapotot -- a valasztas es a feltoltes EGY
    lepes, a felhasznalo nem kattint kulon "Feltöltés" gombra.
  */
  const uploadDocuments = async (picked: File[]) => {
    if (picked.length === 0 || uploading) return;
    const { accepted: files, skipped } = splitByKinds(picked, DOCUMENT_KINDS);
    setSkippedFiles(skipped.map((file) => file.name));
    if (files.length === 0) return;
    setUploading(true);
    setDocumentsError(null);
    try {
      const kepek = files.filter((file) => file.type.startsWith("image/"));
      const egyeb = files.filter((file) => !file.type.startsWith("image/"));
      if (kepek.length)
        await serviceJobsApi.uploadDocument(token, jobId, "PHOTO", kepek);
      if (egyeb.length)
        await serviceJobsApi.uploadDocument(token, jobId, "OTHER", egyeb);
      await loadDocuments();
    } catch (cause) {
      setDocumentsError(
        cause instanceof Error ? cause.message : "A feltöltés nem sikerült.",
      );
    } finally {
      setUploading(false);
    }
  };
  // the whole card body takes a drop (several files at once), the same `uploadDocuments` as the picker; only with the
  // manage permission, and `uploadDocuments` itself ignores a drop while an upload runs
  const documentDrop = useFileDrop(
    (files) => void uploadDocuments(files),
    canManage,
  );

  const downloadDocument = async (item: ServiceJobDocumentSummary) => {
    setDocumentsError(null);
    try {
      const blob = await serviceJobsApi.downloadDocument(token, jobId, item.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setDocumentsError(
        cause instanceof Error ? cause.message : "A letöltés nem sikerült.",
      );
    }
  };

  const downloadPackage = async () => {
    setDownloadingPackage(true);
    setPackageError(null);
    try {
      const blob = await serviceJobsApi.downloadPackage(token, jobId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${job?.jobNumber ?? "hibajegy"}-dokumentumcsomag.zip`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setPackageError(
        cause instanceof Error
          ? cause.message
          : "A dokumentumcsomag nem tölthető le.",
      );
    } finally {
      setDownloadingPackage(false);
    }
  };

  const openHandoverMail = async () => {
    setMailOpen(true);
    setMailPreview(null);
    setMailPreviewError(null);
    setMailSendError(null);
    setMailResult(null);
    try {
      setMailPreview(await serviceJobsApi.handoverMailPreview(token, jobId));
    } catch (cause) {
      setMailPreviewError(
        cause instanceof Error
          ? cause.message
          : "A címzettek nem tölthetők be.",
      );
    }
  };

  const sendHandoverMail = async (input: {
    subject: string;
    message: string;
  }) => {
    setMailSending(true);
    setMailSendError(null);
    try {
      const eredmeny = await serviceJobsApi.sendHandoverMail(token, jobId, {
        subject: input.subject.trim() || undefined,
        message: input.message,
      });
      if (eredmeny.kind === "sent") {
        setMailOpen(false);
        setMailResult(`A hibajegy kiküldve ${eredmeny.recipients} címzettnek.`);
        await load();
        return;
      }
      setMailSendError(
        eredmeny.kind === "refused"
          ? eredmeny.message
          : KULDES_KIHAGYAS_OKA[eredmeny.reason],
      );
    } catch (cause) {
      setMailSendError(
        cause instanceof Error ? cause.message : "A kiküldés nem sikerült.",
      );
    } finally {
      setMailSending(false);
    }
  };

  const deleteDocument = async (
    target: ServiceJobDocumentSummary,
    reason?: string,
  ) => {
    setDocumentToDelete(null);
    setDocumentsError(null);
    setDeletingDocument(true);
    try {
      await serviceJobsApi.deleteDocument(token, jobId, target.id, reason);
      setRetainedDocument(null);
      await loadDocuments();
    } catch (cause) {
      const overridable = retentionOverrideOf(cause);
      if (overridable && !reason && canOverrideRetention(session?.user))
        setRetainedDocument({ document: target, message: overridable });
      else {
        setRetainedDocument(null);
        setDocumentsError(
          cause instanceof Error ? cause.message : "A törlés nem sikerült.",
        );
      }
    } finally {
      setDeletingDocument(false);
    }
  };

  const detach = async (worksheetId: string) => {
    setSheetToDetach(null);
    setAttaching(true);
    setAttachError(null);
    try {
      await serviceJobsApi.detachWorksheet(token, jobId, worksheetId);
      await Promise.all([load(), refreshAttachable()]);
    } catch (cause) {
      setAttachError(
        cause instanceof Error ? cause.message : "A leválasztás nem sikerült.",
      );
    } finally {
      setAttaching(false);
    }
  };

  const attach = async () => {
    if (!chosenSheet) return;
    setAttaching(true);
    setAttachError(null);
    try {
      await serviceJobsApi.attachWorksheet(token, jobId, chosenSheet);
      setChosenSheet("");
      await Promise.all([load(), refreshAttachable()]);
    } catch (cause) {
      setAttachError(
        cause instanceof Error ? cause.message : "A csatolás nem sikerült.",
      );
    } finally {
      setAttaching(false);
    }
  };

  const offlineSav = (
    <ServiceOfflineNotice
      state={job ? { kind: "loaded" } : { kind: "empty" }}
      pilot
    />
  );

  if (!canView)
    return (
      <Alert
        variant="danger"
        title={
          // the sheet is not loaded yet: the route tells which list it belongs to (a maintenance sheet is no ticket, Balázs 2026-11-18)
          route === "karbantartas"
            ? "Nincs hozzáférésed a karbantartási lapokhoz"
            : "Nincs hozzáférésed a hibajegyekhez"
        }
        description="service.view jogosultság szükséges."
      />
    );

  if ((loading && !job) || wrongRoute)
    return (
      <PilotThemeRoot bleed className="min-h-screen bg-pilot-grey-50 p-8">
        {offlineSav}
        <div className="space-y-3" aria-label="Hibajegy betöltése">
          <Skeleton className="h-16" />
          <Skeleton className="h-64" />
        </div>
      </PilotThemeRoot>
    );

  if (error && !job)
    return (
      <PilotThemeRoot bleed className="min-h-screen bg-pilot-grey-50 p-8">
        {offlineSav}
        <Alert
          variant="danger"
          title="Betöltési hiba"
          description={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újrapróbálás
            </PilotButton>
          }
        />
      </PilotThemeRoot>
    );

  if (!job) return offlineSav;

  const worksheets = job.timeline.flatMap((entry) =>
    entry.kind === "worksheet" ? [entry.worksheet] : [],
  );
  const maintenance = job.kind === "MAINTENANCE";
  // a közös állapot a szerveré (kártya 7f23785c): a karbantartásé is, a jelvény szabályával (Lezárt = minden munkalap aláírva)
  const common = commonStateOf(job);
  const commonReason = common ? commonReasonText(common, job.kind) : null;
  const closeBlocked = common ? closeBlockedSentence(common, worksheets) : null;
  const finished = !maintenance && isFinishedServiceJob(job.status);
  /*
    A KARBANTARTÁS LÉPÉSEI A PANELEKHEZ (Picasso 3.3, acrobot 62195): ugyanabból az adatból, amit a lépéssor olvasott. Egy lépés panelje akkor áll a lapon, ha a
    lépés nem "várakozik" (a szerver ma elutasítaná); ilyenkor a lépéssor mondja meg, mire vár. Ismeretlen állapotnál (betöltés, hiba) a panel marad: a felület
    nem találgat, a kapu a szerveren van.
  */
  const processSteps = maintenance
    ? maintenanceProcessSteps({
        worksheets,
        ...processData,
        certificateBlockedReason: completionCertificateBlockedReason(
          job.source,
        ),
      })
    : [];
  const processStep = (key: "certificate" | "invoice") =>
    processSteps.find((step) => step.key === key)?.tone !== "waiting";

  const creation = job.timeline.find(
    (entry) => entry.kind === "status" && entry.event.fromStatus === null,
  );
  const reporter = job.reporterPersonName
    ? job.reporterName
    : creation?.kind === "status"
      ? creation.event.actorName
      : null;
  const photoCount = documents.filter((item) => item.type === "PHOTO").length;
  const fileCount = documents.length - photoCount;
  const names = assigneeNames(job.assignees);

  return (
    <PilotThemeRoot
      bleed
      className={`flex min-h-screen flex-col gap-6 bg-pilot-grey-50 ${PAGE_GUTTER_X} py-8`}
    >
      {offlineSav}
      {/*
        THE HEADER OF THE SERVICE REDESIGN (Figma 423:234): back to the list
        (with its last filters), the number, the title, and the internal and
        the partner's status as two separate badges (the brief, point 3).
      */}
      <div>
        <PilotBackLink href={maintenance ? maintenanceListHref : listHref}>
          {maintenance ? "Karbantartás" : "Hibajegyek"}
        </PilotBackLink>
        <PageHeader
          eyebrow={
            job.previousNumber
              ? `${job.jobNumber} (régi szám: ${job.previousNumber})`
              : job.jobNumber
          }
          title={job.title}
          meta={
            <>
              {/*
                A KÖZÖS ÁLLAPOT ÉS MELLETTE AZ OKA (picasso 1. pont): „Elkészült · aláírásra vár", „Lezárt · meghiúsult". A
                szerver hiányzó mezőjénél (régi válasz) a tárolt állapot neve áll, szín nélkül.
              */}
              <span
                data-testid={maintenance ? "maintenance-status" : "job-status"}
                className="inline-flex flex-wrap items-center gap-1.5"
              >
                {common ? (
                  <>
                    <PilotBadge variant={commonPilotVariant(common)}>
                      {commonLabel(common)}
                    </PilotBadge>
                    {commonReason ? (
                      <span className="text-xs text-pilot-grey-600">
                        {commonReason}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <PilotBadge variant="grey">
                    {serviceJobStatusLabel[job.status]}
                  </PilotBadge>
                )}
              </span>
              {/* A PARTNER ÁLLAPOTA EGYSZER, KIS BETŰVEL (picasso leltár 3.2): nem második jelvény, hanem a jelvény melletti megjegyzés */}
              {maintenance ? null : (
                <span className="text-xs text-pilot-grey-500">
                  A partner ezt látja: {job.partnerStatusLabel}
                </span>
              )}
              {job.hidden ? (
                <PilotBadge variant="amber">Rejtett</PilotBadge>
              ) : null}
            </>
          }
          actions={
            <>
              <ContextConversationButton kind="service-job" objectId={job.id} />
              {maintenance ? null : (
                <ContextConversationButton
                  kind="service-job"
                  objectId={job.id}
                  partner
                />
              )}
              {/* a lezárt jegy csomagja: a tárolt COMPLETED, nem a partner szava (a partner Elkészültje 2026-11-25 óta még aláírásra vár) */}
              {!maintenance && job.status === "COMPLETED" ? (
                <div className="flex flex-wrap gap-2">
                  <PilotButton
                    variant="secondary"
                    size="regular"
                    onClick={() => void downloadPackage()}
                    disabled={downloadingPackage}
                  >
                    {downloadingPackage
                      ? "Dokumentumcsomag letöltése…"
                      : "Csomag letöltése (.zip)"}
                  </PilotButton>
                  {canManage ? (
                    <PilotButton
                      variant="primary"
                      size="regular"
                      onClick={() => void openHandoverMail()}
                    >
                      Küldés e-mailben
                    </PilotButton>
                  ) : null}
                </div>
              ) : null}
            </>
          }
        />
      </div>

      {packageError ? (
        <Alert
          variant="danger"
          title="Letöltési hiba"
          description={packageError}
        />
      ) : null}
      {mailResult ? (
        <Alert variant="info" title="Kiküldés" description={mailResult} />
      ) : null}
      {error ? (
        <Alert
          variant="danger"
          title="Betöltési hiba"
          description={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újrapróbálás
            </PilotButton>
          }
        />
      ) : null}

      <HandoverMailDialog
        open={mailOpen}
        jobNumber={job.jobNumber}
        preview={mailPreview}
        previewError={mailPreviewError}
        sendError={mailSendError}
        busy={mailSending}
        onSend={(input) => void sendHandoverMail(input)}
        onCancel={() => setMailOpen(false)}
      />

      {/* A FOLYAMAT LÉPÉSSORA (Picasso 3.3, acrobot 62058, 62195): a kapu a szerveren marad; a lap a sor adatából csak azt dönti el, melyik lépés panelje áll (`processStep`) */}
      {maintenance ? (
        <MaintenanceProcessSteps
          serviceJobId={job.id}
          worksheets={worksheets}
          certificateBlockedReason={completionCertificateBlockedReason(
            job.source,
          )}
          refreshKey={certificateVersion + invoiceVersion}
          onData={setProcessData}
        />
      ) : null}

      <div className="grid flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_368px]">
        <div className="flex min-w-0 flex-col gap-5">
          <PilotCard>
            <PilotCardHeader
              title={maintenance ? "Leírás" : "A bejelentés"}
              action={
                finished ? (
                  <span className="text-xs italic text-pilot-grey-400">
                    Lezárt hibajegy nem szerkeszthető
                  </span>
                ) : canManage ? (
                  <button
                    type="button"
                    onClick={() => setEditingDescription((v) => !v)}
                    className="cursor-pointer text-xs font-medium text-pilot-aqua-600 transition-colors hover:text-pilot-aqua-800"
                  >
                    {editingDescription ? "Bezárás" : "Szerkesztés"}
                  </button>
                ) : undefined
              }
            />
            <div className="space-y-3 px-5 py-4">
              {job.description ? (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-pilot-grey-800">
                  {job.description}
                </p>
              ) : (
                <p className="text-sm italic text-pilot-grey-400">
                  {maintenance
                    ? "A karbantartási laphoz nem írtak leírást."
                    : "A bejelentéshez nem írtak leírást."}
                </p>
              )}
              {/*
                WHO REPORTED IT AND WHEN: the creation entry of the job's own
                log, not a new field. The design's "Sürgős" badge is left out
                (decision E1): a job has no priority.
              */}
              <p className="text-xs text-pilot-grey-500">
                {maintenance ? "Létrehozta" : "Bejelentette"}:{" "}
                {reporter ?? "ismeretlen"} · {formatDateTime(job.createdAt)}
              </p>
              {maintenance ? (
                <MaintenanceKindControl
                  jobId={jobId}
                  token={token}
                  value={job.maintenanceKind}
                  editable={canManage && !finished}
                  onSaved={setJob}
                />
              ) : null}
              {canManage && !finished ? (
                <ServiceJobFieldsEditor
                  jobId={jobId}
                  token={token}
                  maintenance={maintenance}
                  title={job.title}
                  description={job.description}
                  onSaved={() => load()}
                  open={editingDescription}
                  onOpenChange={setEditingDescription}
                />
              ) : null}
            </div>
          </PilotCard>

          {maintenance && job.maintenanceKind === "GENERAL" ? (
            <GeneralMaintenanceCard
              job={job}
              token={token}
              editable={canManage && !finished}
              onChanged={setJob}
            />
          ) : null}

          <PilotCard>
            <PilotCardHeader title="Fényképek és fájlok" />
            {/*
              THE WHOLE CARD BODY IS THE DROP ZONE, not only the 80 px tile: a file dragged from the desktop lands anywhere on
              the gallery, several at once, and goes through the same `uploadDocuments` as the picker. Only a drag that carries
              files lights it up (a thumbnail dragged inside the page does not).
            */}
            <div
              className={`space-y-3 rounded-b-xl px-5 py-4 transition-colors ${
                documentDrop.dragging ? DROP_ZONE_ACTIVE : ""
              }`}
              {...documentDrop.handlers}
            >
              <p className="text-xs text-pilot-grey-500">
                {photoCount} fénykép · {fileCount} fájl. JPEG, PNG vagy PDF,
                fájlonként legfeljebb 10 MB.
                {canManage
                  ? documentDrop.dragging
                    ? " Engedd el a feltöltéshez."
                    : " Ide is húzhatod a fájlokat, egyszerre többet is."
                  : null}
              </p>
              {documentsError ? (
                <Alert
                  variant="danger"
                  title="A csatolmányokkal baj van"
                  description={documentsError}
                />
              ) : null}
              {skippedFiles.length ? (
                <Alert
                  variant="info"
                  title="Csak JPEG, PNG vagy PDF tölthető fel"
                  description={`Kimaradt: ${skippedFiles.join(", ")}.`}
                />
              ) : null}
              <ServiceDocumentGallery
                items={documents}
                loadBlob={(documentId) =>
                  serviceJobsApi.downloadDocumentThumbnail(
                    token,
                    jobId,
                    documentId,
                  )
                }
                onDownload={(item) => void downloadDocument(item)}
                onDelete={canManage ? setDocumentToDelete : undefined}
                onSaveCaption={
                  canManage
                    ? async (item, caption) => {
                        await serviceJobsApi.setDocumentCaption(
                          token,
                          jobId,
                          item.id,
                          caption,
                        );
                        await loadDocuments();
                      }
                    : undefined
                }
                emptyText={
                  maintenance
                    ? "Ehhez a karbantartási laphoz még nincs fénykép vagy fájl csatolva."
                    : "Ehhez a jegyhez még nincs fénykép vagy fájl csatolva."
                }
              />
              {/*
                THE "+ FOTÓ" TILE STAYS THE UPLOAD TRIGGER (Balázs, 2026-09-25:
                its size, border and type are the design's, exactly): a click
                uploads at once, and the caption is the gallery's own later
                step (`onSaveCaption` above).
              */}
              {canManage ? (
                <label
                  className="flex h-20 w-20 cursor-pointer items-center justify-center rounded-lg border-2 border-dashed border-pilot-grey-200 text-xs text-pilot-grey-300 transition-all hover:border-pilot-aqua-400 hover:text-pilot-aqua-500"
                  aria-disabled={uploading}
                >
                  {uploading ? "Feltöltés…" : "+ fotó"}
                  <input
                    type="file"
                    multiple
                    accept={uploadAccept(["jpeg", "png", "pdf"])}
                    className="sr-only"
                    disabled={uploading}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      if (files.length) void uploadDocuments(files);
                    }}
                  />
                </label>
              ) : null}
            </div>
          </PilotCard>

          {/* A Mediatárból kapcsolt képek (os-mediatar-szerviz-foto): csak belső felhasználónak; a kártya maga oldja fel a jogokat. */}
          <ServiceRecordMedia subjectType="SERVICE_JOB" subjectId={jobId} />

          <PilotCard className={maintenance ? "order-first" : ""}>
            <PilotCardHeader
              title={maintenance ? "Munkalapok" : "Munkalapok a jegy mögött"}
              action={
                canManage && job.customerId !== null ? (
                  <Link
                    href={`/szerviz/munkalapok/uj?hibajegy=${encodeURIComponent(jobId)}`}
                  >
                    <PilotButton variant="secondary">Új munkalap</PilotButton>
                  </Link>
                ) : undefined
              }
            />
            {worksheets.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-pilot-grey-400">
                {maintenance
                  ? "Még nincs munkalap ehhez a karbantartási laphoz."
                  : "Még nincs munkalap ehhez a hibajegyhez."}
              </p>
            ) : (
              <div className="divide-y divide-pilot-grey-50">
                {worksheets.map((worksheet) => (
                  <div
                    key={worksheet.id}
                    className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3"
                  >
                    {/*
                      TELEFONON A TÁRGY SAJÁT SORT KAP, az állapot, a munkaóra és a leválasztás alá tör (teszt OS, 390 px,
                      2026-11-20: a `flex-1` 0-s alapja miatt a sor sosem tört, és a hosszú tárgy betűnként tördelődött egy keskeny
                      oszlopban). `sm`-től a régi elrendezés: a tárgy kitölti, ami a többiek mellett marad.
                    */}
                    <div className="min-w-0 grow basis-full sm:basis-0">
                      {/*
                        A FŐ SOR A MUNKALAP TÁRGYA, ALATTA A SZÁM (Balázs,
                        2026-10-26 12:48 UTC, msg 1564259312728150148), mint
                        a munkalap-listában. Üres tárgynál a szám áll elöl.
                      */}
                      <Link
                        href={`/szerviz/munkalapok/${worksheet.id}`}
                        className="break-words text-sm font-semibold text-pilot-grey-900 hover:text-pilot-aqua-700"
                      >
                        {worksheetListLines(worksheet).main}
                      </Link>
                      {worksheetListLines(worksheet).detail ? (
                        <p
                          className={`text-xs ${worksheet.number ? "font-mono text-pilot-grey-600" : "text-pilot-grey-500"}`}
                        >
                          {worksheetListLines(worksheet).detail}
                        </p>
                      ) : null}
                    </div>
                    {/*
                      THE SHEET'S STATE AND HOURS (redesign E3): the same
                      display status as the worksheet list, from the
                      server's status and line count, and its total hours.
                    */}
                    <PilotBadge
                      variant={worksheetDisplayPilotVariant(
                        worksheet.status,
                        worksheet.lineCount,
                      )}
                    >
                      {worksheetDisplayLabel(
                        worksheet.status,
                        worksheet.lineCount,
                      )}
                    </PilotBadge>
                    <span className="text-xs text-pilot-grey-600">
                      {formatLaborHours(worksheet.laborHours)} munkaóra
                    </span>
                    <div className="flex items-center gap-3 text-xs text-pilot-grey-400">
                      {worksheet.handedOverAt ? (
                        <span>
                          Átadva: {formatDateTime(worksheet.handedOverAt)}
                        </span>
                      ) : null}
                      {canManage && !maintenance ? (
                        <button
                          type="button"
                          className="cursor-pointer underline hover:text-pilot-aqua-700"
                          disabled={attaching}
                          onClick={() => setSheetToDetach(worksheet.id)}
                        >
                          Leválasztás
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {canManage && !maintenance ? (
              <div className="space-y-2 border-t border-pilot-grey-100 px-5 py-4">
                <label
                  className="block text-xs font-medium text-pilot-grey-700"
                  htmlFor="pilot-csatolando-munkalap"
                >
                  Meglévő munkalap csatolása
                </label>
                {attachError ? (
                  <Alert
                    variant="danger"
                    title="A csatolás nem ment"
                    description={attachError}
                  />
                ) : null}
                {attachable.length ? (
                  <div className="flex flex-wrap gap-2">
                    <PilotSelect
                      id="pilot-csatolando-munkalap"
                      value={chosenSheet}
                      onChange={(nextValue) => setChosenSheet(nextValue)}
                      chevron
                    >
                      <option value="">Válassz munkalapot</option>
                      {attachable.map((sheet) => (
                        <option key={sheet.id} value={sheet.id}>
                          {sheet.number ?? "Piszkozat"} - {sheet.customerName} -{" "}
                          {sheet.subject}
                        </option>
                      ))}
                    </PilotSelect>
                    <PilotButton
                      variant="secondary"
                      disabled={!chosenSheet || attaching}
                      onClick={() => void attach()}
                    >
                      Csatolás
                    </PilotButton>
                  </div>
                ) : (
                  <p className="text-sm text-pilot-grey-400">
                    Ehhez a partnerhez nincs olyan munkalap, ami még egyik
                    hibajegyhez sem tartozik.
                  </p>
                )}
              </div>
            ) : null}
            {/* a saját és a hozzákapcsolt munkalapok EGY szakaszban (Picasso 3.3): a kapcsolódó lapok a kártya alsó része, nem külön kártya */}
            {maintenance ? (
              <PilotLinkedWorksheetsCard
                token={token}
                jobId={jobId}
                canManage={canManage}
                embedded
              />
            ) : null}
          </PilotCard>

          <div id="hibajegy-eszkoz" className="scroll-mt-6">
            <PilotCard>
              <PilotCardHeader
                title="Eszköz"
                action={
                  canManage ? (
                    <button
                      type="button"
                      onClick={() => setEditingPlacement((v) => !v)}
                      className="cursor-pointer text-xs font-medium text-pilot-aqua-600 transition-colors hover:text-pilot-aqua-800"
                    >
                      {editingPlacement ? "Bezárás" : "Szerkesztés"}
                    </button>
                  ) : undefined
                }
              />
              {editingPlacement ? (
                <div className="px-5 py-4">
                  <ServiceJobPlacementEditor
                    jobId={jobId}
                    token={token}
                    maintenance={maintenance}
                    customerId={job.customerId}
                    departmentId={job.departmentId}
                    departmentPath={job.departmentPath}
                    assets={job.assets}
                    worksheets={worksheets}
                    canManage={canManage}
                    onSaved={(updated) => {
                      setJob(updated);
                      setEditingPlacement(false);
                    }}
                  />
                </div>
              ) : job.assets.length === 0 ? (
                <p className="px-5 py-4 text-sm italic text-pilot-grey-400">
                  {maintenance
                    ? "Ehhez a karbantartási laphoz nincs eszköz rendelve."
                    : "Ehhez a jegyhez nincs eszköz rendelve."}
                </p>
              ) : (
                <div className="divide-y divide-pilot-grey-50">
                  {job.assets.map((asset) => (
                    <div
                      key={asset.id}
                      className="flex items-center gap-4 px-5 py-4"
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-pilot-grey-100">
                        <Icon
                          name="box"
                          size={18}
                          className="text-pilot-grey-500"
                        />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-pilot-grey-800">
                          {asset.assetName}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-pilot-grey-400">
                          {asset.assetNumber}
                        </p>
                        {asset.assetCategoryName ? (
                          <p className="text-xs text-pilot-grey-400">
                            {asset.assetCategoryName}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </PilotCard>
          </div>

          {/*
            "AMI TÖRTÉNT": the job's log, newest first, as the server orders
            it. It holds the four real sources (status steps with their note,
            worksheets, assets, removed attachments); the design's e-mail and
            comment rows have no source and are not drawn.
          */}
          <PilotCard>
            <PilotCardHeader title="Ami történt" />
            <div className="px-5 py-4">
              <p className="mb-2 text-xs text-pilot-grey-500">
                {maintenance
                  ? "A karbantartási lap, a munkalapok és a csatolmányok közös naplója."
                  : "A jegy, a munkalapok és a csatolmányok közös naplója."}
              </p>
              {visibleTimeline(job.timeline, maintenance).length ? (
                <ol className="flex flex-col">
                  {visibleTimeline(job.timeline, maintenance).map((entry) => (
                    <li
                      key={`${entry.kind}-${entry.sortKey}`}
                      className="grid grid-cols-[24px_96px_minmax(0,1fr)] gap-x-3 border-b border-pilot-grey-50 py-3 last:border-0 xl:grid-cols-[24px_96px_minmax(0,1fr)_minmax(0,1fr)]"
                    >
                      <TimelineIcon kind={entry.kind} />
                      <span className="pt-1 text-xs text-pilot-grey-500">
                        {formatDateTime(entry.at)}
                      </span>
                      <span className="text-sm font-medium text-pilot-grey-900">
                        {timelineLine(entry, maintenance)}
                      </span>
                      <span className="col-start-3 text-xs text-pilot-grey-600 xl:col-start-4">
                        {entry.kind === "status" && entry.event.actorName
                          ? entry.event.actorName
                          : ""}
                        {entry.kind === "status" && entry.event.note ? (
                          <span className="block whitespace-pre-wrap break-words text-sm text-pilot-grey-700">
                            {entry.event.note}
                          </span>
                        ) : null}
                        {entry.kind === "document" &&
                        entry.removal.uploadedAt !== null ? (
                          <span className="block">
                            Feltöltve:{" "}
                            {formatDateTime(entry.removal.uploadedAt)}
                            {entry.removal.uploadedByName
                              ? ` · ${entry.removal.uploadedByName}`
                              : ""}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <EmptyState
                  title="Nincs bejegyzés"
                  description={
                    maintenance
                      ? "Ezen a karbantartási lapon még nem történt semmi."
                      : "Ezen a jegyen még nem történt semmi."
                  }
                />
              )}
            </div>
          </PilotCard>
        </div>

        <div className="flex flex-col gap-5">
          {/*
            THE NEXT STEP, AS ITS OWN STRONG PANEL (the brief, point 3). Only
            the steps the server allows are drawn (`allowedSteps`); the page
            decides nothing about which step comes next.
          */}
          {canManage && !maintenance ? (
            <section
              aria-label="Következő lépés"
              className="rounded-xl bg-pilot-aqua-50 px-5 py-5 ring-1 ring-pilot-aqua-200"
            >
              <h2 className="text-base font-semibold text-pilot-grey-900">
                Következő lépés
              </h2>
              <p className="mt-1 text-xs text-pilot-grey-600">
                Csak a megengedett átmenetek jelennek meg.
              </p>
              {/*
                AZ ELKÉSZÜLT MAGÁTÓL ÁLL BE, NINCS RÁ GOMB (picasso 2. pont): a lap kimondja, hogy a munka kész, és mi
                a hátralévő lépés.
              */}
              {common?.status === "DONE" ? (
                <p className="mt-1 text-xs text-pilot-grey-600">
                  A munkalapok elkészültek. A hibajegy az aláírás és az átadás
                  után zárható le.
                </p>
              ) : null}
              <div className="mt-4 space-y-3">
                {stepError ? (
                  <Alert
                    variant="danger"
                    title="A lépés nem ment"
                    description={stepError}
                  />
                ) : null}
                {job.allowedSteps.length ? (
                  <>
                    <div className="space-y-1">
                      <label
                        className="block text-xs font-medium text-pilot-grey-700"
                        htmlFor="pilot-jegy-megjegyzes"
                      >
                        Megjegyzés
                      </label>
                      <textarea
                        id="pilot-jegy-megjegyzes"
                        aria-label="Megjegyzés a lépéshez"
                        rows={3}
                        value={note}
                        placeholder="Mi érkezett meg, mi változott?"
                        onChange={(event) => setNote(event.target.value)}
                        maxLength={2000}
                        className="w-full resize-none rounded-md bg-white px-3 py-2 text-sm text-pilot-grey-800 ring-1 ring-pilot-grey-200 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
                      />
                      <p className="text-xs text-pilot-grey-500">
                        {serviceJobNoteDescription(job.allowedSteps)}
                      </p>
                    </div>
                    <div className="flex flex-col gap-2">
                      {/*
                        EGY ELSŐDLEGES GOMB, A TÖBBI LENYÍLÓBAN (picasso képernyő-leltár 3.2; f0b70dbd): az első megengedett lépés
                        a menet fő iránya (`service-job-transitions.ts`: előre áll elöl, a várakozás és a meghiúsulás utána), ez az
                        egyetlen gomb. A többi megengedett lépés ugyanúgy megvan, a "További lépések" mögött (`PilotMoreMenu`), a
                        meghiúsulás pirossal.

                        A FELIRAT IGE (kártya 7f23785c, picasso 3. pont), és a két végállapot (Lezárás, Meghiúsultnak
                        jelölés) megerősítő ablakon át megy, mert belőlük nincs visszaút (`service-job-transitions.ts`). A
                        Lezárás halvány, ahol a közös állapotból biztos, hogy a kapu nem engedi, és alatta a mondat
                        mondja meg, mi hiányzik (`closeBlockedSentence`).
                      */}
                      <NextStepButtons
                        status={job.status}
                        steps={job.allowedSteps}
                        stepping={stepping}
                        closeBlocked={closeBlocked}
                        onChoose={(to) =>
                          to === "COMPLETED" || to === "CANCELLED"
                            ? setConfirmStep(to)
                            : void step(to)
                        }
                      />
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-pilot-grey-600">
                    Ez a hibajegy lezárult, nincs több lépése.
                  </p>
                )}
              </div>
            </section>
          ) : null}

          <PilotCard>
            <PilotCardHeader title="Az ügy adatai" />
            <div className="px-5 py-2">
              <PilotDataRow
                label="Partner"
                labelWidth="110px"
                value={job.customerName}
              />
              <PilotDataRow
                label="Helyszín"
                labelWidth="110px"
                value={
                  job.departmentPath?.length
                    ? job.departmentPath.join(" / ")
                    : job.departmentName
                }
              />
              {job.kind === "MAINTENANCE" ? (
                <PilotDataRow
                  label="Forrás"
                  labelWidth="110px"
                  value={<ServiceJobSourceValue source={job.source} />}
                />
              ) : null}
              <PilotDataRow
                label="Felelős"
                labelWidth="110px"
                value={names ?? NO_ASSIGNEE}
              />
              <PilotDataRow
                label="Létrehozva"
                labelWidth="110px"
                value={formatDateTime(job.createdAt)}
              />
              {/* AZ IDŐPONT SOR, NEM ÁLLAPOT (terv 3. pont): az Ütemezve állapot kivezetve, a dátum megmarad */}
              {job.scheduledAt ? (
                <PilotDataRow
                  label="Ütemezve"
                  labelWidth="110px"
                  value={formatDateTime(job.scheduledAt)}
                />
              ) : null}
            </div>
          </PilotCard>

          {/*
            THE ASSIGNEES' OWN CARD, unchanged inside (Balázs asked for it in
            the pilot style, 2026-09-24): it moved from the top of the left
            column to the right, under the case data, where the design keeps
            the people.
          */}
          <PilotDelegatedColleaguesCard
            jobId={jobId}
            token={token}
            assignees={job.assignees}
            canManage={canManage}
            onSaved={setJob}
          />

          {/*
            KEZELÉS: what the design folds under "Helyszín" and "…": the
            location and assets editor, hiding and restoring, and setting a
            partner on a job without one. Each keeps its own permission.
          */}
          {(canManage || canHide) && !maintenance ? (
            <PilotCard>
              <PilotCardHeader title="Kezelés" />
              <div className="space-y-4 px-5 py-4">
                <div className="flex flex-wrap gap-2">
                  {canManage ? (
                    <PilotButton
                      variant="secondary"
                      size="regular"
                      onClick={() => {
                        setEditingPlacement(true);
                        document
                          .getElementById("hibajegy-eszkoz")
                          ?.scrollIntoView?.({ behavior: "smooth" });
                      }}
                    >
                      Helyszín
                    </PilotButton>
                  ) : null}
                  {canHide ? (
                    <PilotButton
                      variant="secondary"
                      size="regular"
                      onClick={() =>
                        void serviceJobsApi
                          .setHidden(token, jobId, !job.hidden)
                          .then(() => load())
                      }
                    >
                      {job.hidden ? "Visszaállítás" : "Elrejtés"}
                    </PilotButton>
                  ) : null}
                </div>
                {canHide ? (
                  <p className="text-xs text-pilot-grey-400">
                    {job.hidden
                      ? "Ez a jegy nincs benne a listákban. A visszaállítás után újra megjelenik."
                      : "Az elrejtett jegy kikerül a listákból, de megmarad, és a munkalapjai változatlanul látszanak."}
                  </p>
                ) : null}
                {canManage && job.customerName === null ? (
                  <div className="space-y-2 border-t border-pilot-grey-100 pt-4">
                    <label
                      className="block text-sm font-semibold text-pilot-grey-900"
                      htmlFor="pilot-jegy-partner"
                    >
                      Partner beállítása
                    </label>
                    <p className="text-xs text-pilot-grey-400">
                      Ehhez a hibajegyhez még nincs partner, ezért munkalapot
                      sem lehet alá csatolni.
                    </p>
                    {partnerError ? (
                      <Alert
                        variant="danger"
                        title="Nem sikerült"
                        description={partnerError}
                      />
                    ) : null}
                    <PartnerPicker
                      variant="pilot"
                      id="pilot-jegy-partner"
                      onPick={(picked) => void setPartner(picked.customerId)}
                    />
                  </div>
                ) : null}
              </div>
            </PilotCard>
          ) : null}

          {/*
            A KARBANTARTÁS-PANELEK, MERT EZ A ROUTE MAINTENANCE JEGYET IS
            KISZOLGÁL -- lásd a fejléc "A ROUTE MAINTENANCE JEGYET IS
            KISZOLGÁL" szakaszát.
          */}
          {job.kind === "MAINTENANCE" && processStep("certificate") ? (
            <CompletionCertificatePanel
              serviceJobId={job.id}
              blockedReason={completionCertificateBlockedReason(job.source)}
              onChanged={() => setCertificateVersion((value) => value + 1)}
            />
          ) : null}
          {/*
            A PISZKOZAT-SZÁMLA (ADR-014, 4. szelet), VISSZAHOZVA (kártya 0baba3b9, acrobot 44712): a régi részletlapon
            állt, és a pilot lapra váltáskor csendben kimaradt. Ugyanaz a hely, mint ott: a teljesítési igazolás után.
          */}
          {job.kind === "MAINTENANCE" && processStep("invoice") ? (
            <MaintenanceInvoicePanel
              serviceJobId={job.id}
              refreshKey={certificateVersion}
              onChanged={() => setInvoiceVersion((value) => value + 1)}
            />
          ) : null}
          {job.kind === "MAINTENANCE" ? (
            <MaintenancePackagePanel
              serviceJobId={job.id}
              jobNumber={job.jobNumber}
              sendBlockedReason={packageSendBlockedReason({
                worksheets,
                ...processData,
              })}
            />
          ) : null}
          {/*
            A VÉGLEGES TÖRLÉS (Balázs, 2026-11-18; acrobot 55766): mindkét fajtán, a Kezelés blokktól külön (az a karbantartási lapon nincs). A jog szigorúbb a
            kezelésnél (`service.job.delete`); a gomb előnézetet kér, és megerősítés után töröl; a lista a törlés után nyílik.
          */}
          {canDelete ? (
            <PilotCard>
              <PilotCardHeader title="Törlés" />
              <div className="space-y-3 px-5 py-4">
                <p className="text-xs text-pilot-grey-500">
                  {maintenance
                    ? "A karbantartási lap a munkalapjaival együtt véglegesen törölhető, amíg nincs lezárva vagy aláírva."
                    : "A hibajegy a munkalapjaival együtt véglegesen törölhető, amíg nincs lezárva vagy aláírva."}
                </p>
                <ServiceJobDelete
                  token={token}
                  jobId={jobId}
                  onDeleted={() =>
                    router.push(maintenance ? maintenanceListHref : listHref)
                  }
                />
              </div>
            </PilotCard>
          ) : null}
        </div>
      </div>

      {/*
        A KÉT VÉGÁLLAPOT ELÉ MEGERŐSÍTŐ ABLAK (terv 9. pont, picasso D minta): a cím a műveletet nevezi, a szöveg a
        következményt, a visszaút helyén kimondva, hogy nincs. A lépés megjegyzése (a mező a panelen) ugyanúgy megy vele.
      */}
      <ConfirmDialog
        open={confirmStep === "COMPLETED"}
        title="Lezárod a hibajegyet?"
        consequence={`A ${job.jobNumber} hibajegy lezárul, és nem nyitható újra. A partner is lezártként látja.`}
        recovery="Ez nem vonható vissza."
        confirmLabel="Lezárás"
        busy={stepping}
        onConfirm={() => void step("COMPLETED")}
        onCancel={() => setConfirmStep(null)}
      />
      <ConfirmDialog
        open={confirmStep === "CANCELLED"}
        title="Meghiúsultnak jelölöd a hibajegyet?"
        consequence={`A ${job.jobNumber} hibajegy meghiúsultként lezárul, és nem nyitható újra. A partner lezártként látja. Ha az okot a megjegyzésbe írtad, a naplóban ott marad.`}
        recovery="Ez nem vonható vissza."
        confirmLabel="Meghiúsultnak jelölés"
        busy={stepping}
        onConfirm={() => void step("CANCELLED")}
        onCancel={() => setConfirmStep(null)}
      />
      <ConfirmDialog
        open={sheetToDetach !== null}
        title="Leválasztod ezt a munkalapot a hibajegyről?"
        consequence="A lap kikerül a jegy alól, és a jegy naplójából is eltűnik a sora."
        recovery="Visszatehető: a lap újra szabaddá válik, és ugyanitt bármikor visszacsatolható."
        confirmLabel="Leválasztás"
        busy={attaching}
        onConfirm={() => {
          if (sheetToDetach !== null) void detach(sheetToDetach);
        }}
        onCancel={() => setSheetToDetach(null)}
      />
      <ConfirmDialog
        open={documentToDelete !== null}
        title="Törlöd ezt a csatolmányt?"
        consequence={
          documentToDelete
            ? `A(z) ${documentToDelete.fileName} végleg törlődik a ${maintenance ? "karbantartási lapról" : "hibajegyről"}.`
            : ""
        }
        recovery="Nem állítható vissza: csak úgy kerül vissza, ha újra feltöltöd."
        confirmLabel="Törlés"
        onConfirm={() => {
          if (documentToDelete) void deleteDocument(documentToDelete);
        }}
        onCancel={() => setDocumentToDelete(null)}
      />
      <DocumentDeleteReasonDialog
        fileName={retainedDocument?.document.fileName ?? null}
        serverMessage={retainedDocument?.message ?? ""}
        busy={deletingDocument}
        onConfirm={(reason) => {
          if (retainedDocument)
            void deleteDocument(retainedDocument.document, reason);
        }}
        onCancel={() => setRetainedDocument(null)}
      />
    </PilotThemeRoot>
  );
}
