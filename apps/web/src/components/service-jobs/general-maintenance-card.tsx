"use client";

import { Alert, PilotFileInput, PilotSelect } from "@acropora/ui";
import {
  MAINTENANCE_STEP_LABELS,
  MAINTENANCE_STEPS,
  type MaintenanceStep,
  type MaintenanceStepTimes,
  type ServiceJobDetail,
  type ServiceJobServiceWorksheet,
  uploadAccept,
} from "@acropora/types";
import { useRef, useState } from "react";

import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
} from "@/components/pilot/pilot-ui";
import { assetsApi } from "@/lib/api/assets";
import { serviceJobsApi } from "@/lib/api/service-jobs";
import {
  DROP_ZONE_ACTIVE,
  singleDroppedFile,
  useFileDrop,
} from "@/components/service/use-file-drop";

const FIELD: Record<MaintenanceStep, keyof MaintenanceStepTimes> = {
  REMOVED: "removedAt",
  AT_SERVICE: "atServiceAt",
  REINSTALLED: "reinstalledAt",
  COMMISSIONED: "commissionedAt",
};

const dateTime = new Intl.DateTimeFormat("hu-HU", {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * AZ ÁLTALÁNOS KARBANTARTÁS MENETE A LAP ADATLAPJÁN (kártya e8d15fd8, Balázs 2026-11-30 21:27 UTC): az eszközt kiszerelik, szervizbe viszik, visszaszerelik, beüzemelik. A szervizben külső
 * munkalap keletkezik, amit az eszköz irataként fel kell tölteni a laphoz kötve; a cserélt alkatrészek és a visszaszerelés fotója a munkalapon van (a telefonos felvétel). A lépések idejét a szerver rögzíti
 * a gomb nyomásakor; egy későbbi lépés kitölti a hiányzó korábbiakat. Csak az általános fajtájú lapon áll, és csak a nyitott lapon szerkeszthető.
 */
export function GeneralMaintenanceCard({
  job,
  token,
  editable,
  onChanged,
}: {
  job: ServiceJobDetail;
  token: string;
  editable: boolean;
  onChanged: (updated: ServiceJobDetail) => void;
}) {
  const steps = job.maintenanceSteps;
  const worksheets: ServiceJobServiceWorksheet[] = job.serviceWorksheets ?? [];
  const assets = job.assets ?? [];
  const [busy, setBusy] = useState<MaintenanceStep | "upload" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assetId, setAssetId] = useState(assets[0]?.assetId ?? "");
  const fileInput = useRef<HTMLInputElement>(null);
  // the external worksheet takes a drop too (task t-20261202-karbantartas-foto-behuzas): one file, the picker's types
  const worksheetDrop = useFileDrop(
    (files) => {
      if (busy !== null) return;
      const picked = singleDroppedFile(
        files,
        ["pdf", "jpeg", "png"],
        "PDF, JPEG vagy PNG",
      );
      if ("error" in picked) setError(picked.error);
      else void upload(picked.file);
    },
    editable && assets.length > 0,
  );
  if (!steps) return null;

  const nextStep = MAINTENANCE_STEPS.find((step) => !steps[FIELD[step]]);

  const record = async (step: MaintenanceStep) => {
    setBusy(step);
    setError(null);
    try {
      onChanged(
        await serviceJobsApi.recordMaintenanceStep(token, job.id, step),
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A lépés nem rögzíthető.",
      );
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file: File | undefined) => {
    const target = assetId || assets[0]?.assetId;
    if (!file || !target) return;
    setBusy("upload");
    setError(null);
    try {
      await assetsApi.uploadDocument(
        token,
        target,
        "SERVICE_WORKSHEET",
        file,
        job.id,
      );
      onChanged(await serviceJobsApi.detail(token, job.id));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A szerviz munkalap nem tölthető fel.",
      );
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const download = async (item: ServiceJobServiceWorksheet) => {
    setError(null);
    try {
      const blob = await assetsApi.downloadDocument(
        token,
        item.assetId,
        item.documentId,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A munkalap nem tölthető le.",
      );
    }
  };

  return (
    <PilotCard>
      <PilotCardHeader title="Általános karbantartás menete" />
      <div className="space-y-4 px-5 py-4">
        <ol className="space-y-2">
          {MAINTENANCE_STEPS.map((step) => {
            const at = steps[FIELD[step]];
            return (
              <li
                key={step}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
              >
                <span
                  className={`min-w-[8rem] font-medium ${at ? "text-pilot-grey-900" : "text-pilot-grey-500"}`}
                >
                  {MAINTENANCE_STEP_LABELS[step]}
                </span>
                {at ? (
                  <span className="text-pilot-grey-600">
                    {dateTime.format(new Date(at))}
                  </span>
                ) : editable && step === nextStep ? (
                  <PilotButton
                    variant="secondary"
                    size="regular"
                    onClick={() => void record(step)}
                    disabled={busy !== null}
                  >
                    Rögzítem: {MAINTENANCE_STEP_LABELS[step].toLowerCase()}
                  </PilotButton>
                ) : (
                  <span className="text-pilot-grey-400">
                    még nem történt meg
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        <div
          className={`-mx-2 space-y-2 rounded-lg border-t border-pilot-grey-100 px-2 pt-4 pb-2 transition-colors ${
            worksheetDrop.dragging ? DROP_ZONE_ACTIVE : ""
          }`}
          {...worksheetDrop.handlers}
        >
          <p className="text-sm font-medium text-pilot-grey-900">
            Szerviz munkalap
          </p>
          <p className="text-xs text-pilot-grey-500">
            A szervizben keletkezett külső munkalap az eszköz irata, ehhez a
            laphoz kötve. Az eszköz adatlapján a partner nem látja, az aláírásra
            küldött dokumentumcsomagba bekerül.
            {editable && assets.length > 0
              ? worksheetDrop.dragging
                ? " Engedd el a feltöltéshez."
                : " Ide is húzhatod a fájlt."
              : null}
          </p>
          {worksheets.length === 0 ? (
            <p className="text-sm text-pilot-grey-500">
              Még nincs feltöltött szerviz munkalap.
            </p>
          ) : (
            <ul className="space-y-1">
              {worksheets.map((item) => (
                <li key={item.documentId} className="text-sm">
                  <button
                    type="button"
                    className="text-pilot-blue-700 hover:underline"
                    onClick={() => void download(item)}
                  >
                    {item.fileName}
                  </button>{" "}
                  <span className="text-xs text-pilot-grey-500">
                    {item.assetName} ·{" "}
                    {dateTime.format(new Date(item.createdAt))}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {editable && assets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              {assets.length > 1 ? (
                <PilotSelect
                  className="w-64"
                  value={assetId}
                  onChange={setAssetId}
                  chevron
                >
                  {assets.map((asset) => (
                    <option key={asset.assetId} value={asset.assetId}>
                      {asset.assetName ?? asset.assetNumber}
                    </option>
                  ))}
                </PilotSelect>
              ) : null}
              <PilotFileInput
                ref={fileInput}
                accept={uploadAccept(["pdf", "jpeg", "png"])}
                aria-label="Szerviz munkalap feltöltése"
                className="text-sm"
                disabled={busy !== null}
                onChange={(event) => void upload(event.target.files?.[0])}
              />
            </div>
          ) : null}
        </div>

        {error ? (
          <Alert variant="danger" title="Nem sikerült" description={error} />
        ) : null}
      </div>
    </PilotCard>
  );
}
