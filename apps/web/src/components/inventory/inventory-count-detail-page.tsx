"use client";

import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  Alert,
  ConfirmDialog,
  PageHeader,
  Skeleton,
  PilotDataTable,
  PilotFileInput,
  type PilotTableColumn,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotInput,
  Pagination,
  Icon,
} from "@acropora/ui";
import {
  hasPermission,
  isOpenInventoryCount,
  PERMISSIONS,
  type InventoryCountDetail,
  type InventoryCountStatus,
} from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { inventoryApi } from "@/lib/api/inventory";
import { InventoryCountMovedNotice } from "./inventory-count-moved-lines";

const STATUS_LABEL: Record<InventoryCountStatus, string> = {
  DRAFT: "Piszkozat",
  UPLOADED: "Feltöltve",
  CORRECTED: "Korrigálva",
  DISCARDED: "Elvetve",
};

const STATUS_BADGE: Record<
  InventoryCountStatus,
  "amber" | "blue" | "success" | "grey"
> = {
  DRAFT: "amber",
  UPLOADED: "blue",
  CORRECTED: "success",
  DISCARDED: "grey",
};

type CountLine = InventoryCountDetail["lines"][number];

export const COUNT_LINE_TABLE_MIN_WIDTH = 1160;

/** A line the count has not reached yet: only an uploaded or corrected count has them. */
export function isPendingLine(
  status: InventoryCountStatus,
  line: CountLine,
): boolean {
  return status !== "DRAFT" && line.countedQty === null;
}

/*
  A SZÁMOLT TÉTEL IS JAVÍTHATÓ, FELTÖLTÉS NÉLKÜL IS (os-leltar-s1, a januári leltár átnézése, 6. pont): eddig csak a feltöltés után
  meg nem számolt sorba lehetett írni, tehát egy elszámolt tételt csak egy új XLSX javított, és a 0-val kitöltött lap után egy sem
  maradt beírható. A lezárásig minden sor szerkeszthető (az API ezt mindig is engedte).
*/
export function isEditableCount(status: InventoryCountStatus): boolean {
  // a discarded count is closed too (acrobot 75691)
  return isOpenInventoryCount(status);
}

/*
  A TÉTELEK LAPOZVA (picasso képernyő-leltára, 2026-11-25, kártya 8e09b177): egy 1922 tételes leltár egy lapon, soronként egy
  beviteli mezővel 139 000 px magas volt, és a böngészőt is lassította. A lista már teljesen megvan (a mentés soronként megy,
  a vázlat a `lineDrafts`-ban él, tehát egy lapról kikerülő sor semmit nem veszít), ezért a lapozás, a keresés és a "csak a
  meg nem számoltak" szűrő itt, a kliensen történik.
*/
export const COUNT_LINE_PAGE_SIZE = 50;

/*
  A SZKENNER (os-leltar-s4): a billentyűzetként viselkedő USB- vagy Bluetooth-olvasó a kódot gépeli és Entert küld. A kód a
  változat bármelyik vonalkódjára vagy a cikkszámra talál. Egy EAN/UPC alakú szám vezető nulla nélkül is ugyanaz a kód (a 12 jegyű
  UPC-A a 13 jegyű EAN 0-val), ezért 14 jegyre kiegészítve hasonlít; a szerver ugyanígy véd az ütközés ellen.
*/
export function barcodeKey(raw: string): string {
  const code = raw.replace(/[\s\u200b-\u200d\ufeff]/g, "").toUpperCase();
  return /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)
    ? code.padStart(14, "0")
    : code;
}

export function findScannedLine(
  lines: readonly CountLine[],
  raw: string,
): CountLine | null {
  const key = barcodeKey(raw);
  if (!key) return null;
  return (
    lines.find((line) =>
      (line.barcodes ?? []).some((code) => barcodeKey(code) === key),
    ) ??
    lines.find((line) => line.sku.toUpperCase() === raw.trim().toUpperCase()) ??
    null
  );
}

/*
  A LEZÁRÁS ELŐTT MEGERŐSÍTÉS, A LEGNAGYOBB ELTÉRÉSEKKEL (leltár-átnézés 16. pont): a „Korrekció indítása” eddig kérdés nélkül
  lezárt, tehát egy elírás (5000 az 50 helyett) átment. A megerősítés megmondja, hány tételnél változik a készlet, mennyi a
  többlet és a hiány összesen, és felsorolja a legnagyobb eltéréseket, ahol egy elírás szembeötlik. Az eltérés ugyanaz, mint a
  tábla „Eltérés” oszlopa: a leltározott szám a leltár indításakori készlethez képest.
*/
export const CLOSE_LARGEST_SHOWN = 10;

export function closeSummary(lines: readonly CountLine[]): {
  changed: number;
  plus: number;
  minus: number;
  largest: CountLine[];
} {
  const differing = lines.filter(
    (line) => line.differenceQty !== null && Number(line.differenceQty) !== 0,
  );
  const amount = (line: CountLine) => Number(line.differenceQty);
  return {
    changed: differing.length,
    plus: differing
      .filter((line) => amount(line) > 0)
      .reduce((sum, line) => sum + amount(line), 0),
    minus: differing
      .filter((line) => amount(line) < 0)
      .reduce((sum, line) => sum + amount(line), 0),
    largest: [...differing]
      .sort((left, right) => Math.abs(amount(right)) - Math.abs(amount(left)))
      .slice(0, CLOSE_LARGEST_SHOWN),
  };
}

/*
  A BE NEM MENTETT BEÍRÁS NEM VÉSZ EL (leltár-átnézés 9. pont): a sor csak Enterre vagy a mező elhagyásakor mentődik, tehát egy
  frissítés, egy elnavigálás vagy egy elbukott mentés eddig elvitte a beírt számot. A még nem mentett beírások leltáranként ebben
  a böngészőben is megmaradnak (localStorage), és a lap következő betöltésekor visszaállnak a mezőkbe; mentődni ugyanúgy a mező
  elhagyásával mennek. A tárolás hibája (privát ablak, tiltott tár) csak ezt a kényelmet veszi el, a lapot nem.
*/
const DRAFT_STORAGE_PREFIX = "acropora.leltar-piszkozat.v1.";

export function readStoredDrafts(countId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_PREFIX + countId);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function writeStoredDrafts(
  countId: string,
  drafts: Record<string, string>,
): void {
  try {
    if (Object.keys(drafts).length === 0)
      localStorage.removeItem(DRAFT_STORAGE_PREFIX + countId);
    else
      localStorage.setItem(
        DRAFT_STORAGE_PREFIX + countId,
        JSON.stringify(drafts),
      );
  } catch {
    // no storage: the drafts live only on the page, as before
  }
}

/** The stored drafts still worth restoring: an open count's existing lines, a value other than the saved one. */
export function restorableDrafts(
  detail: InventoryCountDetail,
  stored: Record<string, string>,
): Record<string, string> {
  if (!isEditableCount(detail.status)) return {};
  const byId = new Map(detail.lines.map((line) => [line.id, line]));
  return Object.fromEntries(
    Object.entries(stored).filter(([lineId, value]) => {
      const line = byId.get(lineId);
      return (
        line !== undefined &&
        value.trim() !== "" &&
        (line.countedQty === null || Number(line.countedQty) !== Number(value))
      );
    }),
  );
}

/*
  A SOR NEM UGRIK EL MENTÉSKOR (os-leltar-atnezes 10. pont): a szerver a meg nem számolt tételeket teszi előre, tehát eddig egy
  mentett sor a számlálás közben a meg nem számoltak közül a helyére ugrott, és a lista elcsúszott a számoló alatt. A sorrend a
  lap betöltésekor (és egy lap feltöltésekor) rögzül, a sor- és vonalkód-mentés után megmarad; egy addig nem látott tétel a végére
  kerül. Újratöltéskor a meg nem számoltak megint elöl állnak.
*/
export function keepLineOrder(
  order: readonly string[] | null,
  lines: readonly CountLine[],
): CountLine[] {
  if (!order) return [...lines];
  const position = new Map(order.map((id, index) => [id, index]));
  return lines
    .map((line, index) => ({
      line,
      key: position.get(line.id) ?? order.length + index,
    }))
    .sort((left, right) => left.key - right.key)
    .map(({ line }) => line);
}

/** The page the line is on in the unfiltered list (the list's own order), where the scanner jumps to. */
export function pageOfLine(
  lines: readonly CountLine[],
  lineId: string,
): number {
  const index = lines.findIndex((line) => line.id === lineId);
  return index < 0 ? 1 : Math.floor(index / COUNT_LINE_PAGE_SIZE) + 1;
}

export function countLinesView(
  status: InventoryCountStatus,
  lines: readonly CountLine[],
  view: { search: string; pendingOnly: boolean; page: number },
): { shown: number; totalPages: number; page: number; rows: CountLine[] } {
  const needle = view.search.trim().toLowerCase();
  const matching = lines.filter(
    (line) =>
      (!view.pendingOnly || isPendingLine(status, line)) &&
      (needle === "" ||
        line.sku.toLowerCase().includes(needle) ||
        line.productName.toLowerCase().includes(needle) ||
        (line.barcodes ?? []).some((code) =>
          code.toLowerCase().includes(needle),
        )),
  );
  const totalPages = Math.max(
    1,
    Math.ceil(matching.length / COUNT_LINE_PAGE_SIZE),
  );
  // a saved line can leave the "pending only" list, and the last page with it: stay on the last one there is
  const page = Math.min(Math.max(1, view.page), totalPages);
  return {
    shown: matching.length,
    totalPages,
    page,
    rows: matching.slice(
      (page - 1) * COUNT_LINE_PAGE_SIZE,
      page * COUNT_LINE_PAGE_SIZE,
    ),
  };
}

/**
 * The difference shown for a line. While the counter types into an editable line the figure
 * follows the draft, before it is saved; otherwise it is the stored difference.
 */
export function lineDifference(
  line: CountLine,
  draft: string | undefined,
  editable: boolean,
): { label: string; value: number } {
  const draftNumber =
    editable && draft !== undefined && draft.trim() !== ""
      ? Number(draft)
      : null;
  if (draftNumber !== null && Number.isFinite(draftNumber)) {
    const value = draftNumber - Number(line.expectedQty);
    return { label: String(value), value };
  }
  return {
    label: line.differenceQty ?? "—",
    value: line.differenceQty ? Number(line.differenceQty) : 0,
  };
}

/*
  KI ÉS MIKOR SZÁMOLTA (leltár-átnézés 7. pont): a sor utolsó beírójának neve és ideje, a számolt szám alatt. Több ember számol
  egyszerre, és eddig utólag nem derült ki, kitől van egy szám. Ha nincs adat (még nem számolták, vagy régebbi API), nincs felirat.
*/
export function countedByLabel(line: CountLine): string | null {
  if (!line.countedByName || !line.countedAt) return null;
  const at = new Date(line.countedAt).toLocaleString("hu-HU", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Budapest",
  });
  // the time first: in the one-line label a long name is what gets cut, not the time
  return `${at} · ${line.countedByName}`;
}

/** Who added the line during the count and when, its stock taken then (review point 18); null on a line from the start. */
export function addedDuringLabel(line: CountLine): string | null {
  if (!line.addedAt) return null;
  const at = new Date(line.addedAt).toLocaleString("hu-HU", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Budapest",
  });
  return `Felvette ${line.addedByName ?? "ismeretlen"} · ${at}; a Jelenlegi a felvételkori készlet`;
}

/*
  A TÉTELEK OSZLOPAI A KÖZÖS TÁBLÁN (UI-áttekintés, 3. csomag, 2026-11-03). Telefonon a tábla
  kártyalistává alakul: a cikkszám a kártya címe, a "Nincs megszámolva" jelzés mellette áll
  (külön "Figyelem" oszlop nem kell, a sor háttere is jelzi). A "UNAS szinkron" oszlop csak a
  korrigált leltárnál van, ezért az oszlopok függvényből jönnek.
*/
/*
  A VONALKÓD A TÉTELNÉL (os-leltar-s4, acrobot 75490): a vonalkód nélküli sor "Vonalkód hiányzik" jelet kap, és inventory.manage
  joggal a sorban beolvasható vagy beírható. Egy ismeretlen beolvasott kódnál minden sorban "Hozzárendelés" gomb áll: így kap egy
  már vonalkódos változat második kódot. Csak hozzáadás: a meglévő kódot itt semmi nem írja felül és nem törli.
*/
export interface CountLineBarcodeActions {
  drafts: Record<string, string>;
  savingLineId: string | null;
  /** an unknown scanned code waiting for its line */
  pendingCode: string | null;
  setDraft: (lineId: string, value: string) => void;
  add: (lineId: string, code: string) => void;
}

export function countLineColumns({
  status,
  newShopOnly,
  canManage,
  lineDrafts,
  savingLineId,
  setDraft,
  saveLineCount,
  barcode,
}: {
  status: InventoryCountStatus;
  /** the count is kept out of the old (UNAS) shop: there is no sync to show */
  newShopOnly?: boolean;
  canManage: boolean;
  lineDrafts: Record<string, string>;
  savingLineId: string | null;
  setDraft: (lineId: string, value: string) => void;
  saveLineCount: (lineId: string, rawValue: string) => void;
  barcode?: CountLineBarcodeActions;
}): PilotTableColumn<CountLine>[] {
  const barcodeEditable = isEditableCount(status) && canManage && barcode;
  const columns: PilotTableColumn<CountLine>[] = [
    {
      id: "sku",
      header: "Cikkszám",
      width: "200px",
      cell: (line) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-dusk-700">{line.sku}</span>
          {isPendingLine(status, line) ? (
            <PilotBadge variant="amber">Nincs megszámolva</PilotBadge>
          ) : null}
          {addedDuringLabel(line) ? (
            // added during the count: its "Jelenlegi" is the stock at that moment, not at the start (review point 18)
            <span title={addedDuringLabel(line) ?? undefined}>
              <PilotBadge variant="blue">Leltár közben felvéve</PilotBadge>
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "product",
      header: "Termék",
      cell: (line) => (
        <span className="text-sm text-dusk-700">{line.productName}</span>
      ),
    },
    {
      id: "barcode",
      header: "Vonalkód",
      width: "200px",
      cell: (line) => {
        const codes = line.barcodes ?? [];
        const saving = barcode?.savingLineId === line.id;
        return (
          <div className="flex flex-col items-start gap-1">
            {codes.length > 0 ? (
              <span className="font-mono text-xs text-dusk-700">
                {codes[0]}
                {codes.length > 1 ? ` +${codes.length - 1}` : ""}
              </span>
            ) : line.barcodes ? (
              <PilotBadge variant="grey">Vonalkód hiányzik</PilotBadge>
            ) : null}
            {barcodeEditable && barcode.pendingCode ? (
              <PilotButton
                variant="secondary"
                disabled={saving}
                onClick={() => barcode.add(line.id, barcode.pendingCode!)}
              >
                Hozzárendelés
              </PilotButton>
            ) : barcodeEditable && line.barcodes && codes.length === 0 ? (
              <input
                type="text"
                aria-label={`Vonalkód – ${line.sku}`}
                placeholder="Olvasd be…"
                className="w-40 rounded border border-dusk-300 px-2 py-1 font-mono text-xs"
                value={barcode.drafts[line.id] ?? ""}
                disabled={saving}
                onChange={(event) =>
                  barcode.setDraft(line.id, event.target.value)
                }
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  if (event.currentTarget.value.trim())
                    barcode.add(line.id, event.currentTarget.value);
                }}
              />
            ) : null}
            {saving ? (
              <span className="text-[11px] text-dusk-500">Mentés…</span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "expected",
      header: "Jelenlegi",
      width: "110px",
      align: "right",
      cell: (line) => line.expectedQty,
    },
    {
      id: "counted",
      header: "Leltározott",
      width: "150px",
      align: "right",
      cell: (line) => {
        const countedBy = countedByLabel(line);
        if (!(isEditableCount(status) && canManage)) {
          return (
            <div className="flex flex-col items-end gap-1">
              <span>{line.countedQty ?? "—"}</span>
              {countedBy ? (
                <span
                  className="block max-w-full truncate whitespace-nowrap text-[11px] text-dusk-500"
                  title={countedBy}
                >
                  {countedBy}
                </span>
              ) : null}
            </div>
          );
        }
        return (
          <div className="flex flex-col items-end gap-1">
            <input
              type="number"
              inputMode="decimal"
              step="any"
              aria-label={`Leltározott mennyiség – ${line.sku}`}
              data-count-line={line.id}
              className="w-24 rounded border border-dusk-300 px-2 py-1 text-right text-sm"
              value={lineDrafts[line.id] ?? line.countedQty ?? ""}
              disabled={savingLineId === line.id}
              onChange={(event) => setDraft(line.id, event.target.value)}
              onBlur={(event) => saveLineCount(line.id, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
            {savingLineId === line.id ? (
              <span className="text-[11px] text-dusk-500">Mentés…</span>
            ) : countedBy ? (
              <span
                className="block max-w-full truncate whitespace-nowrap text-[11px] text-dusk-500"
                title={countedBy}
              >
                {countedBy}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "difference",
      header: "Eltérés",
      width: "110px",
      align: "right",
      cell: (line) => {
        const { label, value } = lineDifference(
          line,
          lineDrafts[line.id],
          isEditableCount(status),
        );
        return (
          <span
            className={`font-semibold ${
              value > 0
                ? "text-emerald-600"
                : value < 0
                  ? "text-rose-600"
                  : "text-dusk-500"
            }`}
          >
            {label}
          </span>
        );
      },
    },
  ];
  if (status === "CORRECTED" && !newShopOnly) {
    columns.push({
      id: "sync",
      header: "UNAS szinkron",
      width: "180px",
      cell: (line) => (
        <div>
          <PilotBadge
            variant={
              line.syncStatus === "OK"
                ? "success"
                : line.syncStatus === "FAILED"
                  ? "danger"
                  : "grey"
            }
          >
            {line.syncStatus === "OK"
              ? "OK"
              : line.syncStatus === "FAILED"
                ? "Hiba"
                : "Függőben"}
          </PilotBadge>
          {line.syncError ? (
            <p className="mt-1 text-xs text-rose-600">{line.syncError}</p>
          ) : null}
        </div>
      ),
    });
  }
  return columns;
}

export function InventoryCountDetailPage({ countId }: { countId: string }) {
  const { session } = useAuth();
  const backToList = useReturnTo("/raktar");
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.INVENTORY_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.INVENTORY_MANAGE),
  );

  const [detail, setDetail] = useState<InventoryCountDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [unmatchedRows, setUnmatchedRows] = useState<
    { sku: string; row: number }[]
  >([]);
  // a lap változatlan sora, amit közben más már beírt: a beírt szám maradt (os-leltar-s1)
  const [keptRows, setKeptRows] = useState<{ sku: string; row: number }[]>([]);
  // a SKU on several rows of the sheet (two shelves): summed (stock-take review point 8)
  const [summedRows, setSummedRows] = useState<
    { sku: string; rows: number[]; countedQty: string }[]
  >([]);
  const [applySummary, setApplySummary] = useState<{
    movementNumber: string;
    successCount: number;
    failedCount: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [lineDrafts, setLineDrafts] = useState<Record<string, string>>({});
  const [savingLineId, setSavingLineId] = useState<string | null>(null);
  const [lineSearch, setLineSearch] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [linePage, setLinePage] = useState(1);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // the countable variants the open count has no line for (review point 18): read with the page, added only on the click
  const [missingCount, setMissingCount] = useState(0);
  const [addingMissing, setAddingMissing] = useState(false);
  const [missingNotice, setMissingNotice] = useState<string | null>(null);
  // the unsaved entries are kept in this browser only after the stored ones were read back (so the first render does not wipe them)
  const [draftsRestored, setDraftsRestored] = useState(false);
  const [restoredCount, setRestoredCount] = useState(0);
  // the line order fixed at load (and at an upload); a save keeps it
  const [lineOrder, setLineOrder] = useState<string[] | null>(null);
  // os-leltar-s4: the scanner, the line it jumped to, an unknown code waiting for its line, and the barcodes typed on lines
  const [scanValue, setScanValue] = useState("");
  const [focusLineId, setFocusLineId] = useState<string | null>(null);
  /*
    EGY BEOLVASÁS, EGY FÓKUSZ-KÉRÉS (a teszten mérve 2026-12-17): ugyanazt a tételt kétszer egymás után beolvasva a `focusLineId` nem
    változott, a fókusz-effekt nem futott le, és a fókusz a szkenner mezőjében maradt, tehát a következő szám oda került. Minden
    ugrás új kérést ad.
  */
  const [focusRequest, setFocusRequest] = useState(0);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const [barcodeDrafts, setBarcodeDrafts] = useState<Record<string, string>>(
    {},
  );
  const [savingBarcodeLineId, setSavingBarcodeLineId] = useState<string | null>(
    null,
  );
  const [barcodeNotice, setBarcodeNotice] = useState<string | null>(null);
  const [sheetBarcodes, setSheetBarcodes] = useState<{
    added: number;
    rejected: { sku: string; row: number; code: string; reason: string }[];
  } | null>(null);

  const load = useCallback(() => {
    if (!canView) return;
    setError(null);
    setLoading(true);
    void inventoryApi
      .detail(token, countId)
      .then((loaded) => {
        setDetail(loaded);
        const restored = restorableDrafts(loaded, readStoredDrafts(countId));
        setLineDrafts((previous) => ({ ...restored, ...previous }));
        setRestoredCount(Object.keys(restored).length);
        setDraftsRestored(true);
        setLineOrder(loaded.lines.map((line) => line.id));
        // only the number: nothing is added until the button is clicked (acrobot 75670); its own chain, so a failed read only
        // leaves the button out and never puts an error on the page
        if (isEditableCount(loaded.status))
          void Promise.resolve()
            .then(() => inventoryApi.missingLines(token, countId))
            .then((result) => setMissingCount(result.count))
            .catch(() => setMissingCount(0));
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A leltár betöltése nem sikerült.",
        ),
      )
      .finally(() => setLoading(false));
  }, [canView, countId, token]);

  useEffect(() => {
    if (!canView) return;
    load();
  }, [canView, load]);

  useEffect(() => {
    if (draftsRestored) writeStoredDrafts(countId, lineDrafts);
  }, [countId, draftsRestored, lineDrafts]);

  // the scanned line's count input takes the focus, so the number can be typed straight after the scan
  useEffect(() => {
    if (!focusLineId) return;
    const input = document.querySelector<HTMLInputElement>(
      `input[data-count-line="${CSS.escape(focusLineId)}"]`,
    );
    if (input) {
      input.focus();
      input.select();
    }
  }, [focusLineId, focusRequest, linePage, detail]);

  if (!canView) {
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed ehhez a leltárhoz"
        description="A megnyitáshoz inventory.view jogosultság szükséges."
      />
    );
  }

  const lines = keepLineOrder(lineOrder, detail?.lines ?? []);

  const downloadTemplate = () => {
    // Matches the surrounding `isEditableCount(detail.status) && canManage`
    // rendering guard for this whole action block.
    if (!canManage || !detail || downloading) return;
    setDownloading(true);
    void inventoryApi
      .downloadTemplate(token, detail.id, `${detail.countNumber}.xlsx`)
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A sablon letöltése nem sikerült.",
        ),
      )
      .finally(() => setDownloading(false));
  };

  const uploadFile = () => {
    const file = fileInputRef.current?.files?.[0];
    if (!canManage || !detail || uploading) return;
    if (!file) {
      setError("Előbb válassz ki egy kitöltött XLSX fájlt a feltöltéshez.");
      return;
    }
    setUploading(true);
    setError(null);
    void inventoryApi
      .uploadCounts(token, detail.id, file)
      .then((result) => {
        setDetail(result.detail);
        setLineOrder(result.detail.lines.map((line) => line.id));
        setUnmatchedRows(result.unmatchedRows);
        setKeptRows(result.keptRows ?? []);
        setSummedRows(result.summedRows ?? []);
        setSheetBarcodes(
          result.addedBarcodes || result.rejectedBarcodes
            ? {
                added: result.addedBarcodes?.length ?? 0,
                rejected: result.rejectedBarcodes ?? [],
              }
            : null,
        );
        if (fileInputRef.current) fileInputRef.current.value = "";
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A feltöltött fájl feldolgozása nem sikerült.",
        ),
      )
      .finally(() => setUploading(false));
  };

  const saveLineCount = (lineId: string, rawValue: string) => {
    // Only reachable from the input rendered under `isEditableCount(status) && canManage`.
    if (!canManage || !detail) return;
    if (rawValue.trim() === "") return;
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value < 0) {
      setError("A leltározott mennyiség érvénytelen.");
      return;
    }
    // leaving a counted line without a change writes nothing
    const stored = detail.lines.find((line) => line.id === lineId)?.countedQty;
    if (stored !== null && stored !== undefined && Number(stored) === value) {
      setLineDrafts((previous) => {
        const next = { ...previous };
        delete next[lineId];
        return next;
      });
      return;
    }
    setSavingLineId(lineId);
    setError(null);
    void inventoryApi
      .updateLineCount(token, detail.id, lineId, value)
      .then((updated) => {
        setDetail(updated);
        setLineDrafts((previous) => {
          const next = { ...previous };
          delete next[lineId];
          return next;
        });
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A mennyiség mentése nem sikerült.",
        ),
      )
      .finally(() => setSavingLineId(null));
  };

  const jumpToLine = (lineId: string) => {
    if (!detail) return;
    setLineSearch("");
    setPendingOnly(false);
    setLinePage(pageOfLine(lines, lineId));
    setFocusLineId(lineId);
    setFocusRequest((previous) => previous + 1);
  };

  const scan = (raw: string) => {
    if (!detail || !raw.trim()) return;
    setScanValue("");
    setBarcodeNotice(null);
    const line = findScannedLine(detail.lines, raw);
    if (line) {
      setPendingCode(null);
      jumpToLine(line.id);
      return;
    }
    setFocusLineId(null);
    setPendingCode(
      canManage && isEditableCount(detail.status) ? raw.trim() : null,
    );
    if (!canManage || !isEditableCount(detail.status))
      setBarcodeNotice(`A(z) ${raw.trim()} kód egyik tételnél sincs.`);
  };

  const addLineBarcode = (lineId: string, code: string) => {
    // Only reachable from the column rendered under `isEditableCount(status) && canManage`.
    if (!canManage || !detail || savingBarcodeLineId) return;
    setSavingBarcodeLineId(lineId);
    setError(null);
    void inventoryApi
      .addLineBarcode(token, detail.id, lineId, code)
      .then((updated) => {
        setDetail(updated);
        setBarcodeDrafts((previous) => {
          const next = { ...previous };
          delete next[lineId];
          return next;
        });
        setPendingCode(null);
        const line = updated.lines.find((candidate) => candidate.id === lineId);
        setBarcodeNotice(
          `Vonalkód felvéve: ${code.trim()} – ${line?.sku ?? ""}`,
        );
        jumpToLine(lineId);
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A vonalkód felvétele nem sikerült.",
        ),
      )
      .finally(() => setSavingBarcodeLineId(null));
  };

  const addMissingLines = () => {
    if (!canManage || !detail || addingMissing) return;
    setAddingMissing(true);
    setError(null);
    void inventoryApi
      .addMissingLines(token, detail.id)
      .then((result) => {
        setDetail(result.detail);
        setMissingCount(0);
        setMissingNotice(
          result.count > 0
            ? `${result.count} tétel felvéve a leltárba, a mostani készlettel; a lista végén állnak.`
            : "Nincs hiányzó termék.",
        );
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error
            ? cause.message
            : "A hiányzó termékek felvétele nem sikerült.",
        ),
      )
      .finally(() => setAddingMissing(false));
  };

  const discardCount = () => {
    if (!canManage || !detail || discarding) return;
    setDiscarding(true);
    setError(null);
    void inventoryApi
      .discard(token, detail.id)
      // the discarded count is deleted (Balázs 2026-12-17, acrobot 75930): back to the list, where it is gone
      .then(() => {
        setConfirmingDiscard(false);
        backToList.goBack();
      })
      .catch((cause: unknown) => {
        setConfirmingDiscard(false);
        setError(
          cause instanceof Error
            ? cause.message
            : "A leltár elvetése nem sikerült.",
        );
      })
      .finally(() => setDiscarding(false));
  };

  const applyCorrection = () => {
    // Matches the rendering guard: an uploaded count, or a draft counted line by line in the UI.
    if (!canManage || !detail || applying) return;
    setApplying(true);
    setError(null);
    void inventoryApi
      .apply(token, detail.id)
      .then((result) => {
        setDetail(result.detail);
        setConfirmingClose(false);
        setApplySummary({
          movementNumber: result.movementNumber,
          successCount: result.successCount,
          failedCount: result.failedCount,
        });
      })
      .catch((cause: unknown) => {
        setConfirmingClose(false);
        setError(
          cause instanceof Error
            ? cause.message
            : "A korrekció indítása nem sikerült.",
        );
      })
      .finally(() => setApplying(false));
  };

  const lineView = countLinesView(detail?.status ?? "DRAFT", lines, {
    search: lineSearch,
    pendingOnly,
    page: linePage,
  });

  return (
    <div className="space-y-6">
      <div>
        <PilotBackLink href={backToList.href}>
          {backLinkLabel(backToList, "Raktár")}
        </PilotBackLink>
        <PageHeader
          title={detail ? detail.countNumber : "Leltár"}
          description={detail ? `Raktár: ${detail.warehouseName}` : undefined}
        />
      </div>

      {loading ? (
        <PilotCard className="p-5">
          <Skeleton className="h-4 w-1/3" />
        </PilotCard>
      ) : null}

      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}

      {detail ? (
        <>
          <PilotCard>
            <PilotCardHeader
              title="Állapot"
              action={
                <PilotBadge variant={STATUS_BADGE[detail.status]}>
                  {STATUS_LABEL[detail.status]}
                </PilotBadge>
              }
            />
            <div className="space-y-4 p-5">
              <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                <div>
                  <dt className="text-dusk-500">Indította</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.startedByName ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Létrehozva</dt>
                  <dd className="mt-1 text-dusk-700">
                    {new Date(detail.createdAt).toLocaleString("hu-HU")}
                  </dd>
                </div>
                <div>
                  <dt className="text-dusk-500">Feltöltve</dt>
                  <dd className="mt-1 text-dusk-700">
                    {detail.uploadedAt
                      ? new Date(detail.uploadedAt).toLocaleString("hu-HU")
                      : "—"}
                  </dd>
                </div>
                {detail.status === "DISCARDED" ? (
                  <div>
                    <dt className="text-dusk-500">Elvetette</dt>
                    <dd className="mt-1 text-dusk-700">
                      {detail.discardedByName ?? "—"}
                      {detail.discardedAt
                        ? ` · ${new Date(detail.discardedAt).toLocaleString("hu-HU")}`
                        : ""}
                    </dd>
                  </div>
                ) : null}
              </dl>

              {isEditableCount(detail.status) && canManage ? (
                <div className="flex flex-col gap-3 rounded-lg border border-dusk-200 bg-dusk-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1 text-xs text-dusk-700">
                    <p className="font-semibold text-dusk-900">
                      1. Töltsd le az Excel sablont, majd írd be a leltározott
                      mennyiségeket.
                    </p>
                    <p>
                      A leltározott oszlop 0-val indul: amit nem írsz át, az a
                      korrekció után nulla készlet lesz.
                    </p>
                    <p>
                      A Vonalkód oszlopba írt kód a termékhez kerül. A meglévő
                      vonalkódot nem írja felül.
                    </p>
                    <p>
                      2. Töltsd vissza a kitöltött fájlt, ellenőrizd az
                      eltéréseket, majd indítsd a korrekciót.
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
                    <PilotButton
                      variant="secondary"
                      onClick={downloadTemplate}
                      disabled={downloading}
                    >
                      {downloading ? "Letöltés…" : "Sablon letöltése"}
                    </PilotButton>
                    <div className="flex flex-col gap-1">
                      <PilotFileInput
                        ref={fileInputRef}
                        accept=".xlsx"
                        aria-label="Kitöltött leltár feltöltése"
                        className="text-xs"
                      />
                    </div>
                    <PilotButton onClick={uploadFile} disabled={uploading}>
                      {uploading ? "Feltöltés…" : "Feltöltés"}
                    </PilotButton>
                  </div>
                </div>
              ) : null}

              {summedRows.length > 0 ? (
                <Alert
                  variant="info"
                  title="Több sorban álló cikkszámok összeadva"
                  description={`Ugyanaz a cikkszám több sorban (például két polc): a számok összeadódtak, az üres sor kimaradt. Ezek a sorok mindig beíródnak, akkor is, ha a letöltés óta más is számolt rájuk. ${summedRows
                    .map(
                      (row) =>
                        `${row.sku} (${row.rows.join(", ")}. sor): ${row.countedQty}`,
                    )
                    .join(" · ")}`}
                />
              ) : null}

              {restoredCount > 0 &&
              Object.keys(lineDrafts).length > 0 &&
              isEditableCount(detail.status) ? (
                <Alert
                  variant="info"
                  title={`${restoredCount} tétel be nem mentett beírása visszaállt`}
                  description="A korábbi megnyitáskor beírt, de el nem mentett számok a mezőkben állnak. Mentéshez lépj be a mezőbe, és nyomj Entert (vagy lépj ki belőle)."
                />
              ) : null}

              {keptRows.length > 0 ? (
                <Alert
                  variant="info"
                  title="Néhány sort a lap nem írt felül"
                  description={`Ezekhez a sorokhoz a lapon nem nyúltak, de a letöltés óta valaki beírta a számukat; a beírt szám maradt: ${keptRows
                    .map((row) => `${row.sku} (${row.row}. sor)`)
                    .join(", ")}`}
                />
              ) : null}

              {sheetBarcodes && sheetBarcodes.added > 0 ? (
                <Alert
                  variant="info"
                  title={`${sheetBarcodes.added} vonalkód felvéve a lapról`}
                />
              ) : null}

              {sheetBarcodes && sheetBarcodes.rejected.length > 0 ? (
                <Alert
                  variant="danger"
                  title="Néhány vonalkód nem került fel"
                  description={sheetBarcodes.rejected
                    .map(
                      (row) =>
                        `${row.sku} (${row.row}. sor), ${row.code}: ${row.reason}`,
                    )
                    .join(" · ")}
                />
              ) : null}

              {unmatchedRows.length > 0 ? (
                <Alert
                  variant="danger"
                  title="Néhány sor cikkszáma nem található"
                  description={`Ismeretlen cikkszámok: ${unmatchedRows
                    .map((row) => `${row.sku} (${row.row}. sor)`)
                    .join(", ")}`}
                />
              ) : null}

              {detail.status !== "DRAFT" &&
              detail.lines.some((line) => line.countedQty === null) ? (
                <Alert
                  variant="danger"
                  title="Vannak még meg nem számolt tételek"
                  description={`${detail.lines.filter((line) => line.countedQty === null).length} tétel Leltározott mennyisége üres, ezek a lista tetején, sárgával vannak kiemelve. A mennyiség közvetlenül itt is beírható, az eltérés azonnal kiszámolódik. A korrekció csak akkor indítható, ha mindegyiknél meg van adva az érték.`}
                />
              ) : null}

              {canManage &&
              isEditableCount(detail.status) &&
              missingCount > 0 ? (
                <div className="flex flex-col gap-2 rounded-lg border border-dusk-200 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-dusk-700">
                    {missingCount.toLocaleString("hu-HU")} termék a leltár
                    indítása után került a rendszerbe, ezért nincs a tételek
                    között. Felvéve a mostani készlettel indulnak.
                  </p>
                  <PilotButton
                    variant="secondary"
                    onClick={addMissingLines}
                    disabled={addingMissing}
                  >
                    {addingMissing
                      ? "Felvétel…"
                      : `Hiányzó termékek felvétele (${missingCount.toLocaleString("hu-HU")})`}
                  </PilotButton>
                </div>
              ) : null}

              {missingNotice ? (
                <Alert variant="info" title={missingNotice} />
              ) : null}

              {applySummary ? (
                <Alert
                  variant="info"
                  title={`Korrekció mozgásszám: ${applySummary.movementNumber}`}
                  description={
                    detail.newShopOnly
                      ? `Készlet helyileg lekönyvelve ${applySummary.successCount} tételnél. A korrekció a régi (UNAS) webshopba nem megy.`
                      : `Készlet helyileg lekönyvelve ${applySummary.successCount} tételnél. A UNAS-szinkron a háttérben, ettől függetlenül fut - ennek állapota itt (lásd a UNAS szinkron oszlopot) frissül, ahogy lezajlik.`
                  }
                />
              ) : null}

              {canManage &&
              (detail.status === "UPLOADED" ||
                (detail.status === "DRAFT" &&
                  detail.lines.length > 0 &&
                  detail.lines.every((line) => line.countedQty !== null))) ? (
                <div className="flex flex-col items-end gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
                  {/* the close locks every counted line's stock for a few seconds (barracuda, #3558; acrobot 75488) */}
                  <p className="text-xs text-dusk-500">
                    Bolt zárása után zárd le: a lezárás néhány másodpercig
                    várakoztatja a pénztár és a webshop készletírását.
                  </p>
                  <PilotButton
                    onClick={() => setConfirmingClose(true)}
                    disabled={applying}
                  >
                    {applying ? "Korrekció folyamatban…" : "Korrekció indítása"}
                  </PilotButton>
                </div>
              ) : null}

              {/* an abandoned open count blocks a new start (#3572): it can be discarded without a close (acrobot 75691) */}
              {canManage && isEditableCount(detail.status) ? (
                <div className="flex justify-end">
                  <PilotButton
                    variant="ghost"
                    onClick={() => setConfirmingDiscard(true)}
                    disabled={discarding || applying}
                  >
                    Leltár elvetése
                  </PilotButton>
                </div>
              ) : null}

              <ConfirmDialog
                open={confirmingDiscard}
                title="Elveted a leltárt?"
                consequence="A leltár a beírt számokkal együtt törlődik, és eltűnik a listából. A készlethez és a mozgásokhoz nem nyúl, a beírt számok nem könyvelődnek. Utána új leltár indítható."
                recovery="Nem vonható vissza: a leltár és a tételei nem lesznek meg. A közben beolvasott vonalkódok a termékeknél maradnak."
                confirmLabel="Elvetés"
                busy={discarding}
                onConfirm={discardCount}
                onCancel={() => setConfirmingDiscard(false)}
              />

              {confirmingClose
                ? (() => {
                    const summary = closeSummary(detail.lines);
                    const quantity = (value: number) =>
                      value.toLocaleString("hu-HU", {
                        maximumFractionDigits: 3,
                      });
                    return (
                      <ConfirmDialog
                        open
                        title="Lezárod a leltárt?"
                        consequence={`Minden tétel készlete a leltározott mennyiségre áll. A leltár indításához képest ${summary.changed.toLocaleString("hu-HU")} tételnél van eltérés: többlet +${quantity(summary.plus)}, hiány ${quantity(summary.minus)}.${detail.newShopOnly ? " A korrekció a régi (UNAS) webshopba nem megy." : ""}`}
                        recovery="A lezárás nem vonható vissza, a leltár utána nem szerkeszthető. Egy hibás számot egy új leltár javít."
                        confirmLabel="Lezárás"
                        busy={applying}
                        onConfirm={applyCorrection}
                        onCancel={() => setConfirmingClose(false)}
                      >
                        {/* its own scroll: the dialog has no height limit, and a long list would push the buttons off the screen */}
                        <div className="max-h-[45vh] overflow-y-auto">
                          <InventoryCountMovedNotice
                            token={token}
                            countId={detail.id}
                          />
                          {summary.largest.length > 0 ? (
                            <div className="mt-3 text-sm">
                              <p className="font-semibold">
                                A legnagyobb eltérések (nézd meg, nincs-e
                                elírás):
                              </p>
                              <ul
                                className="mt-1 space-y-0.5"
                                data-testid="close-largest"
                              >
                                {summary.largest.map((line) => (
                                  <li key={line.id}>
                                    <span className="font-mono text-xs">
                                      {line.sku}
                                    </span>{" "}
                                    {line.productName}: {line.expectedQty} →{" "}
                                    {line.countedQty} (
                                    {Number(line.differenceQty) > 0 ? "+" : ""}
                                    {line.differenceQty})
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                        </div>
                      </ConfirmDialog>
                    );
                  })()
                : null}
            </div>
          </PilotCard>

          <PilotCard className="overflow-hidden">
            <PilotCardHeader
              title="Tételek"
              action={
                <span className="text-xs text-dusk-500">
                  {lineView.shown === detail.lines.length
                    ? `${detail.lines.length.toLocaleString("hu-HU")} tétel`
                    : `${lineView.shown.toLocaleString("hu-HU")} / ${detail.lines.length.toLocaleString("hu-HU")} tétel`}
                </span>
              }
            />
            <div className="space-y-3 border-b border-pilot-grey-200 px-5 py-3">
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-center"
                onSubmit={(event) => {
                  event.preventDefault();
                  scan(scanValue);
                }}
              >
                <div className="min-w-0 flex-1">
                  <PilotInput
                    aria-label="Vonalkód vagy cikkszám beolvasása"
                    value={scanValue}
                    onChange={setScanValue}
                    leadingIcon={<Icon name="search" size={17} />}
                    placeholder="Olvasd be a vonalkódot, a tételre ugrik…"
                    className="h-10"
                  />
                </div>
                <PilotButton type="submit" variant="secondary">
                  Ugrás
                </PilotButton>
              </form>
              {pendingCode ? (
                <Alert
                  variant="info"
                  title={`A(z) ${pendingCode} kód egyik tételnél sincs`}
                  description="Melyik termékhez tartozik? Keresd meg lent, és a sorában nyomd meg a Hozzárendelés gombot. A kód a termék vonalkódja lesz; a meglévőt nem írja felül."
                  action={
                    <PilotButton
                      variant="secondary"
                      onClick={() => setPendingCode(null)}
                    >
                      Mégse
                    </PilotButton>
                  }
                />
              ) : null}
              {barcodeNotice ? (
                <p className="text-xs text-dusk-600" role="status">
                  {barcodeNotice}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-3 border-b border-pilot-grey-200 px-5 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <PilotInput
                  aria-label="Keresés a tételek között"
                  value={lineSearch}
                  onChange={(value) => {
                    setLineSearch(value);
                    setLinePage(1);
                  }}
                  leadingIcon={<Icon name="search" size={17} />}
                  placeholder="Cikkszám, vonalkód vagy terméknév…"
                  className="h-10"
                />
              </div>
              {detail.status !== "DRAFT" ? (
                <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
                  <input
                    type="checkbox"
                    checked={pendingOnly}
                    onChange={(event) => {
                      setPendingOnly(event.target.checked);
                      setLinePage(1);
                    }}
                  />
                  Csak a meg nem számoltak
                </label>
              ) : null}
              <Pagination
                variant="directionF"
                position="top"
                page={lineView.page}
                totalPages={lineView.totalPages}
                onPageChange={setLinePage}
              />
            </div>
            <PilotDataTable
              columns={countLineColumns({
                status: detail.status,
                newShopOnly: detail.newShopOnly,
                canManage,
                lineDrafts,
                savingLineId,
                setDraft: (lineId, value) =>
                  setLineDrafts((previous) => ({
                    ...previous,
                    [lineId]: value,
                  })),
                saveLineCount,
                barcode: {
                  drafts: barcodeDrafts,
                  savingLineId: savingBarcodeLineId,
                  pendingCode,
                  setDraft: (lineId, value) =>
                    setBarcodeDrafts((previous) => ({
                      ...previous,
                      [lineId]: value,
                    })),
                  add: addLineBarcode,
                },
              })}
              rows={lineView.rows}
              rowKey={(line) => line.id}
              rowTestId="count-line-row"
              rowClassName={(line) =>
                line.id === focusLineId
                  ? "bg-sky-50"
                  : isPendingLine(detail.status, line)
                    ? "bg-amber-50"
                    : ""
              }
              minWidth={COUNT_LINE_TABLE_MIN_WIDTH}
            />
            {lineView.shown === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-pilot-grey-500">
                {pendingOnly && lineSearch.trim() === ""
                  ? "Minden tétel meg van számolva."
                  : "Nincs a keresésnek megfelelő tétel."}
              </p>
            ) : null}
            <div className="flex justify-end border-t border-pilot-grey-200 px-5 py-3">
              <Pagination
                variant="directionF"
                position="bottom"
                page={lineView.page}
                totalPages={lineView.totalPages}
                onPageChange={setLinePage}
              />
            </div>
          </PilotCard>
        </>
      ) : null}
    </div>
  );
}
