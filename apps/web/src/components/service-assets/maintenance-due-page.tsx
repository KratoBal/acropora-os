"use client";

import {
  Alert,
  PageHeader,
  PAGE_GUTTER_X,
  PilotField,
  PilotSelect,
} from "@acropora/ui";
import {
  ASSET_MAINTENANCE_KIND_LABELS,
  ASSET_MAINTENANCE_KINDS,
  hasPermission,
  PERMISSIONS,
  type AssetMaintenanceDueItem,
  type AssetMaintenanceKind,
  type WorksheetDepartmentSummary,
  type WorksheetSelectablePartner,
} from "@acropora/types";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { menuEyebrow } from "@/components/navigation";
import { PartnerPicker } from "@/components/service-jobs/partner-picker";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { ServiceOfflineNotice } from "@/components/service/service-offline-notice";
import { assetsApi } from "@/lib/api/assets";
import { worksheetsApi } from "@/lib/api/worksheets";
import { buildSiteOptions } from "@/lib/partners/site-tree";
import { startMaintenanceHref } from "./maintenance-due-url";

const dateFormat = new Intl.DateTimeFormat("hu-HU", { dateStyle: "medium" });
const formatDate = (value: string | null) =>
  value ? dateFormat.format(new Date(value)) : "Még nem volt";

/**
 * AZ ESEDÉKES KARBANTARTÁSOK (kártya c8f4ec0c, Balázs 2026-11-30 21:20 UTC): a Karbantartás menü alatt egy közös lista az eszközök bekapcsolt
 * karbantartási fajtáiról, amelyek esedékesek (vagy a kiválasztott napon belül azok lesznek), fajta, partner és helyszín szűrővel. Soronként egy
 * gomb indítja az előtöltött új karbantartási lapot; ha már nyitott ugyanilyen fajtájú lap van az eszközön, a sor arra mutat, és másodikat nem kínál.
 *
 * AZ ESEDÉKESSÉG A SZERVERTŐL JÖN (utolsó aláírt elvégzés plusz gyakoriság, ha még nem volt: azonnal), ugyanabból a szabályból, mint az eszköz lapja.
 */
export function MaintenanceDuePage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_MANAGE),
  );
  const [kind, setKind] = useState<AssetMaintenanceKind | "">("");
  const [customer, setCustomer] = useState<WorksheetSelectablePartner | null>(
    null,
  );
  const [departments, setDepartments] = useState<WorksheetDepartmentSummary[]>(
    [],
  );
  const [departmentId, setDepartmentId] = useState("");
  const [withinDays, setWithinDays] = useState("0");
  const [items, setItems] = useState<AssetMaintenanceDueItem[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // a partner helyszínei a szűrőhöz; partnerváltáskor a helyszín esik
  useEffect(() => {
    setDepartmentId("");
    if (!customer) {
      setDepartments([]);
      return;
    }
    const controller = new AbortController();
    worksheetsApi
      .departments(token, customer.customerId, controller.signal)
      .then((response) =>
        setDepartments(response.items.filter((item) => item.isActive)),
      )
      .catch(() => undefined);
    return () => controller.abort();
  }, [token, customer]);
  const departmentOptions = useMemo(
    () => buildSiteOptions(departments),
    [departments],
  );

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (kind) query.set("kind", kind);
    if (customer) query.set("customerId", customer.customerId);
    if (departmentId) query.set("departmentId", departmentId);
    if (withinDays !== "0") query.set("withinDays", withinDays);
    setError(null);
    assetsApi
      .maintenanceDue(token, query, controller.signal)
      .then((response) => {
        setItems(response.items);
        setTruncated(response.truncated);
      })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError("Az esedékes karbantartások nem tölthetők be.");
      });
    return () => controller.abort();
  }, [token, kind, customer, departmentId, withinDays]);

  return (
    <PilotThemeRoot
      bleed
      className={`flex min-h-screen flex-col gap-6 bg-pilot-grey-50 ${PAGE_GUTTER_X} py-8`}
    >
      <ServiceOfflineNotice
        state={items ? { kind: "loaded" } : { kind: "empty" }}
        pilot
      />
      <PageHeader
        eyebrow={menuEyebrow("/szerviz/karbantartas") ?? undefined}
        title="Esedékes karbantartások"
        description="Az eszközök bekapcsolt karbantartási fajtái, amelyek esedékesek: az utolsó aláírt elvégzés plusz a gyakoriság. Ha még nem volt elvégezve, azonnal esedékes."
        actions={
          <Link href="/szerviz/karbantartas">
            <PilotButton variant="secondary" size="regular">
              Karbantartási lapok
            </PilotButton>
          </Link>
        }
      />

      <PilotCard className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <PilotField
          label="Fajta"
          requirement="optional"
          htmlFor="esedekes-fajta"
        >
          <PilotSelect
            id="esedekes-fajta"
            className="w-full"
            value={kind}
            onChange={(next) => setKind(next as AssetMaintenanceKind | "")}
            chevron
          >
            <option value="">Mindkét fajta</option>
            {ASSET_MAINTENANCE_KINDS.map((option) => (
              <option key={option} value={option}>
                {ASSET_MAINTENANCE_KIND_LABELS[option]}
              </option>
            ))}
          </PilotSelect>
        </PilotField>
        <PilotField
          label="Partner"
          requirement="optional"
          htmlFor="esedekes-partner"
        >
          <PartnerPicker
            variant="pilot"
            id="esedekes-partner"
            value={customer?.customerId}
            emptyLabel="Minden partner"
            onPick={setCustomer}
            onClear={() => setCustomer(null)}
          />
        </PilotField>
        <PilotField
          label="Helyszín"
          requirement="optional"
          htmlFor="esedekes-helyszin"
        >
          <PilotSelect
            id="esedekes-helyszin"
            className="w-full"
            value={departmentId}
            disabled={!customer}
            onChange={setDepartmentId}
            chevron
          >
            <option value="">
              {customer ? "Minden helyszín" : "Előbb válassz partnert"}
            </option>
            {departmentOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </PilotSelect>
        </PilotField>
        <PilotField
          label="Esedékesség"
          requirement="optional"
          htmlFor="esedekes-napok"
        >
          <PilotSelect
            id="esedekes-napok"
            className="w-full"
            value={withinDays}
            onChange={setWithinDays}
            chevron
          >
            <option value="0">Esedékes vagy lejárt</option>
            <option value="30">Közelgők is (30 napon belül)</option>
            <option value="90">Közelgők is (90 napon belül)</option>
          </PilotSelect>
        </PilotField>
      </PilotCard>

      {error ? <Alert variant="danger" title={error} /> : null}
      {truncated ? (
        <Alert
          variant="info"
          title="A lista csonkolt"
          description="Túl sok eszközt hozott a szűrés: szűkítsd a partnerre vagy a helyszínre, hogy ne maradjon ki esedékes karbantartás."
        />
      ) : null}

      <PilotCard>
        {items === null && !error ? (
          <p className="p-5 text-sm text-pilot-grey-500">Betöltés...</p>
        ) : items && items.length === 0 ? (
          <p className="p-5 text-sm text-pilot-grey-500">
            Nincs esedékes karbantartás a szűrés szerint.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="text-xs text-pilot-grey-500">
                <tr>
                  <th className="px-5 py-3 font-medium">Eszköz</th>
                  <th className="px-3 py-3 font-medium">Fajta</th>
                  <th className="px-3 py-3 font-medium">Partner</th>
                  <th className="px-3 py-3 font-medium">Helyszín</th>
                  <th className="px-3 py-3 font-medium">Utolsó elvégzés</th>
                  <th className="px-3 py-3 font-medium">Esedékes</th>
                  <th className="px-5 py-3 font-medium" />
                </tr>
              </thead>
              <tbody>
                {(items ?? []).map((item) => (
                  <tr
                    key={`${item.assetId}:${item.kind}`}
                    className="border-t border-pilot-grey-100"
                  >
                    <td className="px-5 py-3">
                      <Link
                        href={`/szerviz/eszkozok/${item.assetId}`}
                        className="font-medium text-pilot-blue-700 hover:underline"
                      >
                        {item.assetName}
                      </Link>
                      <div className="text-xs text-pilot-grey-500">
                        {item.assetNumber}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      {ASSET_MAINTENANCE_KIND_LABELS[item.kind]}
                      <div className="text-xs text-pilot-grey-500">
                        {item.intervalMonths} hónaponként
                      </div>
                    </td>
                    <td className="px-3 py-3">{item.customerName ?? "–"}</td>
                    <td className="px-3 py-3">
                      {item.departmentPath?.join(" / ") ?? "–"}
                    </td>
                    <td className="px-3 py-3">{formatDate(item.lastDoneAt)}</td>
                    <td className="px-3 py-3">
                      {formatDate(item.dueAt)}{" "}
                      {item.due ? (
                        <PilotBadge variant="danger">Esedékes</PilotBadge>
                      ) : null}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {item.openJob ? (
                        <Link
                          href={`/szerviz/karbantartas/${item.openJob.id}`}
                          className="text-sm text-pilot-blue-700 hover:underline"
                        >
                          Folyamatban: {item.openJob.jobNumber}
                        </Link>
                      ) : canManage ? (
                        <Link
                          href={startMaintenanceHref(item.assetId, item.kind)}
                        >
                          <PilotButton variant="primary" size="regular">
                            Új karbantartás
                          </PilotButton>
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PilotCard>
    </PilotThemeRoot>
  );
}
