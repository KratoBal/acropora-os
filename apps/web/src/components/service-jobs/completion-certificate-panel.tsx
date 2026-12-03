"use client";

import { uploadAccept } from "@acropora/types";
import { Alert, PilotButton } from "@acropora/ui";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  ServicePanel,
  ServicePanelHeading,
} from "@/components/service/service-detail-chrome";
import {
  completionCertificatesApi,
  type CompletionCertificateSummary,
} from "@/lib/api/completion-certificates";
import {
  DROP_ZONE_ACTIVE,
  singleDroppedFile,
  useFileDrop,
} from "@/components/service/use-file-drop";

/**
 * "GOMB A KARBANTARTÁSI LAPON" -- 679d4c04 kanban-kártya.
 *
 * SAJÁT, KÜLÖN KOMPONENS, NEM A `service-job-detail-page.tsx` RÉSZE: az a
 * fájl már 1471 sor, saját, 1382 soros teszttel -- egy különálló panel nem
 * kockáztatja azt a meglévő, nagy felületet, és a beillesztés a hívó oldalon
 * egyetlen feltételes sor.
 *
 * A SZERVER MÁR ELUTASÍTJA A NEM-MAINTENANCE LAPOT (`CompletionCertificatesService.
 * issue`), ez a komponens csak azért nem jelenik meg REPAIR lapon, hogy a
 * gomb ne kínáljon fel olyat, amit a szerver úgyis visszadobna -- a hívó
 * oldal dönti el a `job.kind` alapján, ez a fájl nem ismétli meg azt a
 * feltételt.
 */
export function CompletionCertificatePanel({
  serviceJobId,
  blockedReason = null,
  onChanged,
}: {
  serviceJobId: string;
  /** A kiállítás vagy az aláírt PDF feltöltése UTÁN hívódik: a testvér-panelek (a számla-kártya) ebből tudják, hogy újra kell tölteniük az igazolást. */
  onChanged?: () => void;
  /** Ha meg van adva, a kiállítás gombja tiltott, és az ok látszik mellette (nincs forrás: a szerver úgyis 400-zal utasítaná el). */
  blockedReason?: string | null;
}) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const [certificates, setCertificates] = useState<
    CompletionCertificateSummary[] | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);

  const load = async () => {
    try {
      setCertificates(
        await completionCertificatesApi.list(token, serviceJobId),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A teljesítési igazolások nem tölthetők be.",
      );
    }
  };
  /**
   * NEM `if (token)` -- ugyanaz a hibaosztály, mint a
   * `pilot-contract-detail-page.tsx`-en (Balázs éles hibája, 2026-09-24 17:39):
   * éles (jelszavas) bejelentkezésnél a `Session.token` üres (a httpOnly
   * süti hitelesít), tehát a feltétel a `load()`-ot SOHA nem futtatná le.
   */
  useEffect(() => {
    void load();
  }, [serviceJobId, token]); // eslint-disable-line react-hooks/exhaustive-deps

  const issue = async () => {
    setIssuing(true);
    setError(null);
    try {
      await completionCertificatesApi.issue(token, serviceJobId);
      await load();
      onChanged?.();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A teljesítési igazolás nem állítható ki.",
      );
    } finally {
      setIssuing(false);
    }
  };

  const uploadSigned = async (certificateId: string, file: File) => {
    setError(null);
    try {
      await completionCertificatesApi.uploadSignedDocument(
        token,
        certificateId,
        file,
      );
      await load();
      onChanged?.();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Az aláírt PDF nem tölthető fel.",
      );
    }
  };

  const download = async (
    certificateId: string,
    documentId: string,
    fileName: string,
  ) => {
    try {
      const blob = await completionCertificatesApi.downloadDocument(
        token,
        certificateId,
        documentId,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
    }
  };

  return (
    <ServicePanel>
      <ServicePanelHeading title="Teljesítési igazolás" />
      {error ? (
        <Alert variant="danger" title="Hiba" description={error} />
      ) : null}
      {certificates === null ? (
        <p className="text-sm text-muted">Betöltés…</p>
      ) : certificates.length === 0 ? (
        <>
          <PilotButton
            disabled={issuing || Boolean(blockedReason)}
            onClick={() => void issue()}
          >
            {issuing ? "Kiállítás…" : "Teljesítési igazolás kiállítása"}
          </PilotButton>
          {blockedReason ? (
            <p className="mt-2 text-sm text-muted">{blockedReason}</p>
          ) : null}
        </>
      ) : (
        certificates.map((certificate) => (
          <CertificateRow
            key={certificate.id}
            certificate={certificate}
            onUpload={(file) => void uploadSigned(certificate.id, file)}
            onRejected={setError}
            onDownload={(documentId, fileName) =>
              void download(certificate.id, documentId, fileName)
            }
          />
        ))
      )}
    </ServicePanel>
  );
}

/**
 * EGY IGAZOLÁS SORA. Saját komponens, mert a behúzás (task t-20261202-karbantartas-foto-behuzas) igazolásonként áll: a sorra
 * húzott PDF ennek az igazolásnak az aláírt lapja, ugyanazzal a feltöltéssel, mint az „Aláírt PDF feltöltése" tallózója.
 */
function CertificateRow({
  certificate,
  onUpload,
  onRejected,
  onDownload,
}: {
  certificate: CompletionCertificateSummary;
  onUpload: (file: File) => void;
  onRejected: (message: string) => void;
  onDownload: (documentId: string, fileName: string) => void;
}) {
  const drop = useFileDrop((files) => {
    const picked = singleDroppedFile(files, ["pdf"], "PDF");
    if ("error" in picked) onRejected(picked.error);
    else onUpload(picked.file);
  });
  return (
    <div
      className={`rounded-lg border p-3 text-sm transition-colors ${
        drop.dragging ? DROP_ZONE_ACTIVE : ""
      }`}
      {...drop.handlers}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{certificate.number}</span>
        <label className="cursor-pointer text-pilot-aqua-700 underline">
          Aláírt PDF feltöltése
          <input
            type="file"
            accept={uploadAccept(["pdf"])}
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onUpload(file);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      <p className="mt-1 text-xs text-pilot-grey-500">
        {drop.dragging
          ? "Engedd el a feltöltéshez."
          : "Az aláírt PDF ide is húzható."}
      </p>
      <ul className="mt-2 space-y-1">
        {certificate.documents.map((documentSummary) => (
          <li key={documentSummary.id}>
            <button
              type="button"
              className="text-pilot-aqua-700 underline"
              onClick={() =>
                onDownload(documentSummary.id, documentSummary.fileName)
              }
            >
              {documentSummary.type === "SIGNED_FORM"
                ? "Aláírt igazolás"
                : "Generált igazolás"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
