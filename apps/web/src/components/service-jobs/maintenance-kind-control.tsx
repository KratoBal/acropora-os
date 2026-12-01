"use client";

import { Alert, PilotSelect } from "@acropora/ui";
import {
  ASSET_MAINTENANCE_KIND_LABELS,
  ASSET_MAINTENANCE_KINDS,
  type AssetMaintenanceKind,
  type ServiceJobDetail,
} from "@acropora/types";
import { useState } from "react";

import { serviceJobsApi } from "@/lib/api/service-jobs";

/**
 * A KARBANTARTÁSI LAP FAJTÁJA A LAP ADATLAPJÁN (kártya c8f4ec0c, acrobot 63898): a szerződésből nyitott lap alapból megelőző, és az aláírás előtt itt
 * állítható általánosra (vagy vissza). A választás azonnal ment. Ha a lap munkalapját már aláírták, a szerver 409-cel utasítja el, és megnevezi az
 * okot: azt az üzenetet mutatjuk, nem egy saját mondatot.
 *
 * Szerkeszthetetlen lapon (lezárt, vagy nincs jog) a fajta csak szöveg.
 */
export function MaintenanceKindControl({
  jobId,
  token,
  value,
  editable,
  onSaved,
}: {
  jobId: string;
  token: string;
  value: AssetMaintenanceKind | null | undefined;
  editable: boolean;
  onSaved: (updated: ServiceJobDetail) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!editable)
    return (
      <p className="text-xs text-pilot-grey-500">
        Karbantartás fajtája:{" "}
        {value ? ASSET_MAINTENANCE_KIND_LABELS[value] : "nincs megadva"}
      </p>
    );

  const change = async (next: string) => {
    if (!next) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(
        await serviceJobsApi.setMaintenanceKind(
          token,
          jobId,
          next as AssetMaintenanceKind,
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A karbantartás fajtája nem módosítható.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <label
        className="block text-xs text-pilot-grey-500"
        htmlFor="karbantartas-fajta-lap"
      >
        Karbantartás fajtája
      </label>
      <PilotSelect
        id="karbantartas-fajta-lap"
        className="w-64"
        value={value ?? ""}
        disabled={saving}
        onChange={(next) => void change(next)}
        chevron
      >
        {value ? null : <option value="">Nincs megadva</option>}
        {ASSET_MAINTENANCE_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {ASSET_MAINTENANCE_KIND_LABELS[kind]}
          </option>
        ))}
      </PilotSelect>
      <p className="text-xs text-pilot-grey-500">
        Az aláírás előtt átállítható: az aláírt munkalap erre a fajtára lépteti
        az eszközök esedékességét.
      </p>
      {error ? (
        <Alert variant="danger" title="Nem sikerült" description={error} />
      ) : null}
    </div>
  );
}
