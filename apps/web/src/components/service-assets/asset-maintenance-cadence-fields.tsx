"use client";

import { PilotInput } from "@acropora/ui";
import {
  ASSET_MAINTENANCE_KIND_LABELS,
  ASSET_MAINTENANCE_KINDS,
  ASSET_MAINTENANCE_MAX_MONTHS,
  type AssetMaintenanceKind,
} from "@acropora/types";

import type {
  MaintenanceCadenceField,
  MaintenanceCadenceForm,
} from "./asset-maintenance-form";

/**
 * A KÉT KARBANTARTÁSI FAJTA KAPCSOLÓJA ÉS GYAKORISÁGA (kártya c8f4ec0c, Balázs 2026-11-30 21:20 UTC): megelőző
 * (alap: 1 hónap) és általános (alap: 12 hónap, szabadon 3, 6 stb.). A két eszköz-űrlap (felvitel és szerkesztés)
 * ugyanezt a komponenst használja, hogy a kettő ne csússzon szét.
 */
export function AssetMaintenanceCadenceFields({
  value,
  onChange,
  disabled = false,
}: {
  value: MaintenanceCadenceForm;
  onChange: (kind: AssetMaintenanceKind, next: MaintenanceCadenceField) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium text-pilot-grey-800">
        Karbantartás gyakorisága
      </legend>
      {ASSET_MAINTENANCE_KINDS.map((kind) => {
        const field = value[kind];
        const label = ASSET_MAINTENANCE_KIND_LABELS[kind];
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center gap-x-4 gap-y-2"
          >
            <label className="flex min-w-[15rem] items-center gap-2 text-sm text-pilot-grey-800">
              <input
                type="checkbox"
                aria-label={label}
                checked={field.enabled}
                onChange={(event) =>
                  onChange(kind, { ...field, enabled: event.target.checked })
                }
              />
              {label}
            </label>
            {field.enabled ? (
              <label className="flex items-center gap-2 text-sm text-pilot-grey-800">
                <PilotInput
                  type="number"
                  min={1}
                  max={ASSET_MAINTENANCE_MAX_MONTHS}
                  aria-label={`${label}: gyakoriság (hónap)`}
                  value={field.months}
                  onChange={(months) => onChange(kind, { ...field, months })}
                  className="w-24"
                />
                hónaponként
              </label>
            ) : null}
          </div>
        );
      })}
      <p className="text-xs text-pilot-grey-600">
        A következő esedékesség az utolsó aláírt, ilyen fajtájú karbantartás
        napjából és a gyakoriságból számolódik; ha még nem volt, azonnal
        esedékes.
        {value.PREVENTIVE.enabled || value.GENERAL.enabled
          ? " Ilyenkor a régi napos intervallum és a kézi következő dátum nem használható, ezért nincs a lapon."
          : ""}
      </p>
    </fieldset>
  );
}
