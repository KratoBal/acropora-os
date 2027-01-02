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
  INVENTORY_COUNT_MOVED_NOT_CONFIRMED,
  INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED,
  INVENTORY_COUNT_ZEROED_NOT_CONFIRMED,
  isOpenInventoryCount,
  PERMISSIONS,
  formatQuantity,
  type ApplyInventoryCountInput,
  type InventoryCountDetail,
  type InventoryCountStatus,
} from "@acropora/types";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { ApiError } from "@/lib/api/client";
import { inventoryApi } from "@/lib/api/inventory";

import {
  CountSaver,
  type CountSave,
  type CountSaverHooks,
} from "./count-saver";
import {
  InventoryCountChoiceDialog,
  addCounts,
  type CountAnswer,
  type CountChoice,
} from "./inventory-count-choice-dialog";
import { InventoryCountCloseDialog } from "./inventory-count-close-dialog";
import {
  findScannedLine,
  parseCount,
  readCountEntry,
  repairScan,
} from "./inventory-count-scan";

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
  A BE NEM MENTETT BEÍRÁS NEM VÉSZ EL (leltár-átnézés 9. pont): a sor csak Enterre vagy a mező elhagyásakor mentődik, tehát egy
  frissítés, egy elnavigálás vagy egy elbukott mentés eddig elvitte a beírt számot. A még nem mentett beírások leltáranként ebben
  a böngészőben is megmaradnak (localStorage), és a lap következő betöltésekor visszaállnak a mezőkbe; mentődni ugyanúgy a mező
  elhagyásával mennek. A tárolás hibája (privát ablak, tiltott tár) csak ezt a kényelmet veszi el, a lapot nem.
*/
const DRAFT_STORAGE_PREFIX = "acropora.leltar-piszkozat.v1.";
const UNSAVED_STORAGE_PREFIX = "acropora.leltar-nem-mentett.v1.";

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

/** Beside the not saved numbers, what the page knew when they were typed: a question after a reload is about the same number. */
export function readStoredUnsaved(
  countId: string,
): Record<string, UnsavedCount> {
  try {
    const raw = localStorage.getItem(UNSAVED_STORAGE_PREFIX + countId);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, UnsavedCount>)
      : {};
  } catch {
    return {};
  }
}

export function writeStoredUnsaved(
  countId: string,
  unsaved: Record<string, UnsavedCount>,
): void {
  try {
    const key = UNSAVED_STORAGE_PREFIX + countId;
    if (Object.keys(unsaved).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(unsaved));
  } catch {
    // no storage: see `writeStoredDrafts`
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
        parseCount(value) !== null &&
        (line.countedQty === null ||
          Number(line.countedQty) !== parseCount(value))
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
  lines: readonly CountLine[],
  view: { search: string; pendingOnly: boolean; page: number },
): { shown: number; totalPages: number; page: number; rows: CountLine[] } {
  const needle = view.search.trim().toLowerCase();
  const matching = lines.filter(
    (line) =>
      (!view.pendingOnly || line.countedQty === null) &&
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
    editable && draft !== undefined ? parseCount(draft) : null;
  if (draftNumber !== null) {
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
  savingLineIds,
  lineErrors,
  setDraft,
  onCountEnter,
  saveLineCount,
  barcode,
}: {
  status: InventoryCountStatus;
  /** the count is kept out of the old (UNAS) shop: there is no sync to show */
  newShopOnly?: boolean;
  canManage: boolean;
  lineDrafts: Record<string, string>;
  savingLineIds: readonly string[];
  /** why what was typed on a line was not taken, shown under its field */
  lineErrors?: Readonly<Record<string, string>>;
  setDraft: (lineId: string, value: string) => void;
  /** Enter in the field, before it is left: a scanned line then gives the focus back to the scanner */
  onCountEnter?: (lineId: string) => void;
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
              // text, not number: a barcode scanned in here has to be readable whole (`readCountEntry`)
              type="text"
              inputMode="decimal"
              autoComplete="off"
              aria-label={`Leltározott mennyiség – ${line.sku}`}
              data-count-line={line.id}
              className="w-24 rounded border border-dusk-300 px-2 py-1 text-right text-sm"
              value={lineDrafts[line.id] ?? line.countedQty ?? ""}
              // not disabled while it saves: the same product scanned again has to get the focus
              onChange={(event) => setDraft(line.id, event.target.value)}
              onBlur={(event) => saveLineCount(line.id, event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                onCountEnter?.(line.id);
                event.currentTarget.blur();
              }}
            />
            {lineErrors?.[line.id] ? (
              <span role="alert" className="text-[11px] text-rose-600">
                {lineErrors[line.id]}
              </span>
            ) : null}
            {lineDrafts[line.id] === "" && Number(line.countedQty) > 0 ? (
              // scanned again: the field is empty for the second number, and the first one stands here
              <span className="text-[11px] font-semibold text-amber-700">
                Már beírva: {formatQuantity(line.countedQty)}
              </span>
            ) : null}
            {savingLineIds.includes(line.id) ? (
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

function without<Value>(
  record: Record<string, Value>,
  key: string,
): Record<string, Value> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/** A number the server did not take, with what a later save of it needs. */
type UnsavedCount = Pick<
  CountSave,
  "value" | "seen" | "decidedOver" | "typed" | "overOwn"
> & { message: string };

interface OpenChoice extends CountChoice {
  seen: number | null;
  /** the standing number is the counter's own and not saved: how much of it is theirs (`CountSave.typed`) */
  ownTyped?: number;
  /** the colleague's number the server holds: "Mégsem" gives up the typed one */
  conflict: boolean;
  /** the product scanned right behind the number */
  jumpTo?: string;
}

/**
 * A question that is not open yet. A server's refusal brings its numbers with it. A product scanned again has only the new number: what it
 * is added to is read when the question opens, after the save of the number before it has ended one way or the other (acrobot 88708).
 */
type WaitingChoice = { id: number; lineId: string; typed: number } & (
  | {
      refused: OpenChoice;
      /** the refused number, as the field shows it: a sum, when `typed` is only the counter's part of it */
      shown: number;
    }
  | { refused?: undefined; jumpTo?: string }
);

/** A mouse, so a computer: a field can take the focus without a phone keyboard opening. */
function hasFinePointer(): boolean {
  return window.matchMedia?.("(pointer: fine)").matches ?? false;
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
  const [savingLineIds, setSavingLineIds] = useState<string[]>([]);
  // what was typed on a line and is not a number: named until the line gets one
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  // numbers the server did not take: the scanner's card names them until they are saved
  const [unsaved, setUnsaved] = useState<Record<string, UnsavedCount>>({});
  // the products that already have a number and got another one: asked one by one
  const [choices, setChoices] = useState<WaitingChoice[]>([]);
  // the question on the screen: its numbers do not change under the finger
  const [asking, setAsking] = useState<(OpenChoice & { id: number }) | null>(
    null,
  );
  const choiceId = useRef(0);
  // the line scanned again though it has a number: what is typed into it next is asked about
  const recountLine = useRef<string | null>(null);
  // a question that comes with a late answer waits while a number is being typed: opening it would save half of the number
  const [inCountField, setInCountField] = useState(false);
  // the answers come as whole counts: one overtaken by a later save must not put the later line back
  const shownOrder = useRef(0);
  const saverHooks = useRef<CountSaverHooks | null>(null);
  const [saver] = useState(() => new CountSaver(() => saverHooks.current!));
  // the line whose field is being left by Enter: read once by its save
  const enteredLine = useRef<string | null>(null);
  const scanForm = useRef<HTMLFormElement>(null);
  const [lineSearch, setLineSearch] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [linePage, setLinePage] = useState(1);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [closeRefusal, setCloseRefusal] = useState<{
    attempt: number;
    message: string;
  } | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [discardTicked, setDiscardTicked] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // the countable variants the open count has no line for (review point 18): read with the page, added only on the click
  const [missingCount, setMissingCount] = useState(0);
  const [addingMissing, setAddingMissing] = useState(false);
  const [missingNotice, setMissingNotice] = useState<string | null>(null);
  // the unsaved entries are kept in this browser only after the stored ones were read back (so the first render does not wipe them)
  const [draftsRestored, setDraftsRestored] = useState(false);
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
        const known = readStoredUnsaved(countId);
        setLineDrafts((previous) => ({ ...restored, ...previous }));
        // named by the scanner with the button that saves them: among two thousand lines nobody finds the field again
        setUnsaved((previous) => ({
          ...Object.fromEntries(
            Object.entries(restored).map(([lineId, draft]) => [
              lineId,
              {
                // typed but never sent: what the page saw then is not known, and a number that stands there now is asked about
                ...(known[lineId]?.value === parseCount(draft)
                  ? known[lineId]
                  : { value: parseCount(draft)!, seen: null }),
                message:
                  "Ezt a lap előző megnyitásakor írtad be, és nem mentődött el.",
              },
            ]),
          ),
          ...previous,
        }));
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
    if (!draftsRestored) return;
    const kept = Object.entries(unsaved).map(([lineId, { value }]) => [
      lineId,
      String(value),
    ]);
    // a number that was not saved is kept before what is being typed after it
    const typed = Object.entries(lineDrafts).filter(
      ([lineId, draft]) => draft.trim() && !(lineId in unsaved),
    );
    writeStoredDrafts(countId, Object.fromEntries([...kept, ...typed]));
    writeStoredUnsaved(countId, unsaved);
  }, [countId, draftsRestored, lineDrafts, unsaved]);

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
  }, [focusLineId, focusRequest]);

  const scannable = Boolean(
    detail && canManage && isEditableCount(detail.status),
  );
  // on a computer the reader can start at once; a phone would open its keyboard for nothing. In the same step as the fields appear:
  // a moment later it would take the focus back from a field somebody has already stepped into
  useLayoutEffect(() => {
    if (scannable && hasFinePointer())
      scanForm.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [scannable]);

  /*
    ONE QUESTION AT A TIME, THE REFUSED NUMBERS FIRST. A product scanned again is asked about only when no save of its line is on its way:
    the number under the new one is then surely saved, or surely not, and the sum takes both (barracuda, #3875: 5 not saved, a colleague's
    7, and 3 more end at 15, whichever answer comes first).
  */
  const nextChoice =
    asking || inCountField
      ? undefined
      : (choices.find((row) => row.refused) ??
        choices.find((row) => !savingLineIds.includes(row.lineId)));
  const openChoice = useRef(() => undefined as void);
  // once per question: what it shows is read when it opens
  useLayoutEffect(() => openChoice.current(), [nextChoice?.id]);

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

  /** `saved`: only while the field still holds what was saved, so a number typed meanwhile is kept */
  const dropDraft = (lineId: string, saved?: number) =>
    setLineDrafts((previous) => {
      const draft = previous[lineId];
      if (
        draft === undefined ||
        (saved !== undefined && parseCount(draft) !== saved)
      )
        return previous;
      return without(previous, lineId);
    });

  const setDraft = (lineId: string, value: string) =>
    setLineDrafts((previous) => ({ ...previous, [lineId]: value }));

  /** The field goes back to what the line has: a number not saved yet, else the stored one. */
  const resetDraft = (lineId: string) => {
    const waits = unsaved[lineId];
    if (waits) setDraft(lineId, String(waits.value));
    else dropDraft(lineId);
  };

  const focusLine = (lineId: string) => {
    setFocusLineId(lineId);
    setFocusRequest((previous) => previous + 1);
  };

  const focusScanner = (preventScroll = false) =>
    scanForm.current?.querySelector("input")?.focus({ preventScroll });

  const lineOf = (lineId: string) =>
    detail?.lines.find((candidate) => candidate.id === lineId);

  /** The number the counter has on a line: on its way, not saved, or stored. `own`: not known to be on the server. */
  const standingCount = (
    lineId: string,
  ): { value: number; own: boolean } | null => {
    const own = saver.pending(lineId) ?? unsaved[lineId]?.value;
    if (own !== undefined) return { value: own, own: true };
    const stored = lineOf(lineId)?.countedQty;
    return stored === null || stored === undefined
      ? null
      : { value: Number(stored), own: false };
  };

  const saveLineCount = (lineId: string, rawValue: string) => {
    // Only reachable from the input rendered under `isEditableCount(status) && canManage`.
    if (!canManage || !detail) return;
    const byEnter = enteredLine.current === lineId;
    enteredLine.current = null;
    const again = recountLine.current === lineId;
    recountLine.current = null;
    // a line closed with Enter: the next thing is the next scan. A line found by hand keeps the list where it is, and opens no
    // phone keyboard.
    const toScanner = () => {
      const scanned = lineId === focusLineId;
      if (byEnter && (scanned || hasFinePointer())) focusScanner(!scanned);
    };
    if (rawValue.trim() === "") {
      resetDraft(lineId);
      toScanner();
      return;
    }
    const entry = readCountEntry(rawValue, detail.lines);
    if (entry.kind === "refused") {
      resetDraft(lineId);
      setLineErrors((previous) => ({
        ...previous,
        [lineId]: `„${rawValue.trim()}” nem darabszám, nem mentettük. Ha vonalkód volt, olvasd be a lista feletti mezőbe.`,
      }));
      if (byEnter) {
        // what comes now is still the answer to the same scan
        if (again) {
          recountLine.current = lineId;
          setDraft(lineId, "");
        }
        focusLine(lineId);
      }
      return;
    }
    // the next product's barcode landed in this field: it is a scan, and the number before it is this line's count
    const jumpTo = entry.kind === "scan" ? entry.line.id : undefined;
    const value = entry.kind === "scan" ? entry.count : entry.value;
    // a refusal is put behind a number typed after it: the field shows that later one
    const waiting = choices.filter((row) => row.lineId === lineId);
    const waits = again
      ? undefined
      : (waiting.filter((row) => !row.refused).at(-1) ?? waiting.at(-1));
    if (value === null) resetDraft(lineId);
    else if (waits) {
      // the field holds the number of a question that has not opened yet: it is put right there, and nothing goes over the
      // number the question is about
      setDraft(lineId, String(value));
      setChoices((previous) =>
        previous.map((row) => {
          if (row.id !== waits.id) return row;
          if (!row.refused) return { ...row, typed: value };
          const typed = Math.max(0, addCounts(row.typed, value - row.shown));
          return {
            ...row,
            typed,
            shown: value,
            refused: { ...row.refused, typed },
          };
        }),
      );
    } else {
      setDraft(lineId, String(value));
      if (again && standingCount(lineId)) {
        const opens = saver.pending(lineId) === undefined;
        setChoices((previous) => [
          ...previous,
          {
            id: ++choiceId.current,
            lineId,
            typed: value,
            jumpTo: opens ? jumpTo : undefined,
          },
        ]);
        // while the number before it is on its way the counting goes on
        if (opens) return;
      } else storeLineCount(lineId, value, byEnter || jumpTo !== undefined);
    }
    if (jumpTo) jumpToLine(jumpTo);
    else toScanner();
  };

  /** What the page saw stored on the line: under a number that was not saved, what was there when it was typed. */
  const seenOn = (lineId: string): number | null => {
    const waits = unsaved[lineId];
    if (waits) return waits.seen;
    const stored = lineOf(lineId)?.countedQty;
    return stored === null || stored === undefined ? null : Number(stored);
  };

  const isOwn = (line: CountLine) =>
    line.countedByName === session?.user.displayName;

  const countedNotice = (lineId: string, value: number) =>
    `Megszámolva: ${lineOf(lineId)?.productName ?? ""} – ${value.toLocaleString("hu-HU")}`;

  const storeLineCount = (lineId: string, value: number, closed: boolean) => {
    const stored = lineOf(lineId)?.countedQty;
    setLineErrors((previous) => without(previous, lineId));
    // leaving a counted line without a change writes nothing
    if (
      saver.pending(lineId) === undefined &&
      !unsaved[lineId] &&
      stored !== null &&
      stored !== undefined &&
      Number(stored) === value
    ) {
      dropDraft(lineId, value);
      if (closed) setBarcodeNotice(countedNotice(lineId, value));
      return;
    }
    setBarcodeNotice(null);
    saver.save({
      lineId,
      value,
      seen: seenOn(lineId),
      decidedOver: unsaved[lineId]?.value,
    });
    setUnsaved((previous) => without(previous, lineId));
  };

  const saveAgain = () => {
    for (const row of unsavedLines) {
      const { line, value, seen, decidedOver, typed, overOwn } = row;
      saver.save({
        lineId: line.id,
        value,
        seen,
        decidedOver,
        typed,
        overOwn,
        repeat: true,
      });
      setUnsaved((previous) => without(previous, line.id));
    }
    focusScanner();
  };

  const answerChoice = (choice: OpenChoice, answer: CountAnswer) => {
    const { lineId } = choice;
    setAsking(null);
    if (answer === "cancel") {
      if (choice.conflict) dropDraft(lineId);
      else resetDraft(lineId);
    } else {
      const { base, typed, ownTyped } = choice;
      const add = answer === "add";
      const value = add ? addCounts(base, typed) : typed;
      setDraft(lineId, String(value));
      setLineErrors((previous) => without(previous, lineId));
      // the earlier number was not known to be saved when the question opened, and it turned out since that it is
      const line = lineOf(lineId);
      const arrived =
        ownTyped !== undefined &&
        line?.countedQty != null &&
        Number(line.countedQty) === base &&
        isOwn(line);
      const overUnsaved = ownTyped !== undefined && !arrived;
      // the sum itself goes, over the number it was made from: sent twice it is the same number
      saver.save({
        lineId,
        value,
        seen: arrived ? base : choice.seen,
        typed: add && overUnsaved ? addCounts(ownTyped, typed) : typed,
        ...(overUnsaved ? { decidedOver: base, overOwn: typed } : {}),
      });
      setUnsaved((previous) => without(previous, lineId));
    }
    if (choice.jumpTo) jumpToLine(choice.jumpTo);
    else focusScanner();
  };

  /** A whole count from an answer; one overtaken by a later answer gives only its own line. */
  const showDetail = (
    updated: InventoryCountDetail,
    order: number,
    lineId: string,
  ) => {
    if (order > shownOrder.current) {
      shownOrder.current = order;
      setDetail(updated);
      return;
    }
    const own = updated.lines.find((row) => row.id === lineId);
    setDetail((previous) =>
      previous && own
        ? {
            ...previous,
            lines: previous.lines.map((row) => (row.id === lineId ? own : row)),
          }
        : previous,
    );
  };

  saverHooks.current = {
    send: ({ lineId, value, seen, repeat }) =>
      inventoryApi.updateLineCount(token, countId, lineId, {
        countedQty: value,
        seenCountedQty: seen,
        ...(repeat ? { repeat } : {}),
      }),
    reload: () => inventoryApi.detail(token, countId),
    isOwn,
    onSaved: ({ lineId, value }, updated, order) => {
      showDetail(updated, order, lineId);
      dropDraft(lineId, value);
      setUnsaved((previous) => without(previous, lineId));
      setBarcodeNotice(countedNotice(lineId, value));
    },
    onFailed: ({ lineId, value, seen, decidedOver, typed, overOwn }, cause) =>
      setUnsaved((previous) => ({
        ...previous,
        [lineId]: {
          value,
          seen,
          decidedOver,
          typed,
          overOwn,
          message:
            cause instanceof Error
              ? cause.message
              : "A mennyiség mentése nem sikerült.",
        },
      })),
    onConflict: ({ lineId, value, typed }, line, fresh, order) => {
      showDetail(fresh, order, lineId);
      const base = Number(line.countedQty);
      const mine = typed ?? value;
      setChoices((previous) => [
        ...previous,
        {
          id: ++choiceId.current,
          lineId,
          typed: mine,
          shown: value,
          refused: {
            lineId,
            productName: line.productName,
            sku: line.sku,
            base,
            baseBy: countedByLabel(line),
            typed: mine,
            seen: base,
            conflict: true,
          },
        },
      ]);
    },
    onBusy: setSavingLineIds,
  };

  const openNextChoice = () => {
    if (!nextChoice) return;
    const { id, lineId, typed } = nextChoice;
    setChoices((previous) => previous.filter((row) => row.id !== id));
    // the window takes the keyboard: half a code must not stay in the scanner for the next scan to continue
    setScanValue("");
    if (nextChoice.refused) {
      setAsking({ id, ...nextChoice.refused });
      return;
    }
    const line = lineOf(lineId);
    const standing = standingCount(lineId);
    if (!line || !standing) {
      storeLineCount(lineId, typed, false);
      return;
    }
    const notSaved = unsaved[lineId];
    setAsking({
      id,
      lineId,
      productName: line.productName,
      sku: line.sku,
      base: standing.value,
      baseBy: notSaved ? "te, az imént" : countedByLabel(line),
      typed,
      seen: seenOn(lineId),
      ownTyped: notSaved ? (notSaved.typed ?? notSaved.value) : undefined,
      conflict: false,
      jumpTo: nextChoice.jumpTo,
    });
  };
  openChoice.current = openNextChoice;

  /** The line's page of the list, with nothing filtered away: only then is its field there to take the focus. */
  const showLine = (lineId: string) => {
    setLineSearch("");
    setPendingOnly(false);
    setLinePage(pageOfLine(lines, lineId));
    focusLine(lineId);
  };

  const jumpToLine = (lineId: string) => {
    if (!detail) return;
    // a number is there already: the field opens empty, and what is typed is asked about (5 more on the other shelf, or 5 instead)
    const standing = standingCount(lineId);
    if (canManage && isEditableCount(detail.status) && standing?.value) {
      recountLine.current = lineId;
      setDraft(lineId, "");
    } else recountLine.current = null;
    showLine(lineId);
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
    const code = repairScan(raw);
    setPendingCode(canManage && isEditableCount(detail.status) ? code : null);
    if (!canManage || !isEditableCount(detail.status))
      setBarcodeNotice(`A(z) ${code} kód egyik tételnél sincs.`);
  };

  const addLineBarcode = (lineId: string, typed: string) => {
    // Only reachable from the column rendered under `isEditableCount(status) && canManage`.
    if (!canManage || !detail || savingBarcodeLineId) return;
    const code = repairScan(typed);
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
        setBarcodeNotice(`Vonalkód felvéve: ${code} – ${line?.sku ?? ""}`);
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

  const applyCorrection = (input: ApplyInventoryCountInput) => {
    // Matches the rendering guard: an uploaded count, or a draft counted line by line in the UI.
    if (!canManage || !detail || applying) return;
    setApplying(true);
    setError(null);
    void inventoryApi
      .apply(token, detail.id, input)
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
        // more lines would turn to zero than what was ticked (the stock moved since): the window stays, with the new number
        if (
          cause instanceof ApiError &&
          (cause.code === INVENTORY_COUNT_ZEROED_NOT_CONFIRMED ||
            cause.code === INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED ||
            cause.code === INVENTORY_COUNT_MOVED_NOT_CONFIRMED)
        ) {
          setCloseRefusal((previous) => ({
            attempt: (previous?.attempt ?? 0) + 1,
            message: cause.message,
          }));
          return;
        }
        setConfirmingClose(false);
        setError(
          cause instanceof Error
            ? cause.message
            : "A korrekció indítása nem sikerült.",
        );
      })
      .finally(() => setApplying(false));
  };

  const unsavedLines = lines.flatMap((line) => {
    const failed = unsaved[line.id];
    return failed ? [{ line, ...failed }] : [];
  });
  const refusedLines = lines.flatMap((line) => {
    const message = lineErrors[line.id];
    return message ? [{ line, message }] : [];
  });
  // a close now would miss a number that is still on its way or was not saved
  const closeWaitsFor =
    savingLineIds.length > 0
      ? "Egy szám mentése még fut, utána zárható le."
      : unsavedLines.length > 0
        ? "Van el nem mentett szám (a beolvasó mellett látod), előbb azt mentsd el."
        : asking || choices.length > 0
          ? "Egy számról még döntened kell, utána zárható le."
          : null;
  const uncounted = lines.filter((line) => line.countedQty === null).length;
  const lineView = countLinesView(lines, {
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
                      Számolhatsz itt a lapon: lent olvasd be a vonalkódot, írd
                      be a darabot, és nyomj Entert.
                    </p>
                    <p className="font-semibold text-dusk-900">
                      Vagy Excelben: 1. Töltsd le a sablont, és írd be a
                      leltározott mennyiségeket.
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

              {isEditableCount(detail.status) && !canManage ? (
                <Alert
                  variant="info"
                  title="Ezt a leltárt csak nézni tudod"
                  description="Számolni, feltölteni és lezárni Raktár vagy Admin szerepkörrel lehet. Ha számolnod kell, kérd meg egy admint, hogy állítsa át a szerepkörödet."
                />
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
                    {closeWaitsFor ??
                      "Bolt zárása után zárd le: a lezárás néhány másodpercig várakoztatja a pénztár és a webshop készletírását."}
                  </p>
                  <PilotButton
                    onClick={() => {
                      setCloseRefusal(null);
                      setConfirmingClose(true);
                    }}
                    disabled={applying || closeWaitsFor !== null}
                  >
                    {applying ? "Korrekció folyamatban…" : "Korrekció indítása"}
                  </PilotButton>
                </div>
              ) : null}

              {canManage && detail.status === "DRAFT" && uncounted > 0 ? (
                <p className="text-right text-xs text-dusk-500">
                  {`A „Korrekció indítása” gomb akkor jelenik meg, ha minden tételnek van száma. Még ${uncounted.toLocaleString("hu-HU")} hiányzik: a „Csak a meg nem számoltak” jelölés mutatja őket.`}
                </p>
              ) : null}

              {/* an abandoned open count blocks a new start (#3572): it can be discarded without a close (acrobot 75691) */}
              {canManage && isEditableCount(detail.status) ? (
                <div className="flex justify-end">
                  <PilotButton
                    variant="ghost"
                    onClick={() => {
                      setDiscardTicked(false);
                      setConfirmingDiscard(true);
                    }}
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
                // a barcode scanned over the open window ends with an Enter: it must not throw the count away
                initialFocus="cancel"
                confirmDisabled={!discardTicked}
                beforeActions={
                  <label className="flex items-start gap-2 text-sm text-dusk-900">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={discardTicked}
                      disabled={discarding}
                      onChange={(event) =>
                        setDiscardTicked(event.target.checked)
                      }
                    />
                    Tudom, hogy a beírt számok végleg elvesznek.
                  </label>
                }
                onConfirm={discardCount}
                onCancel={() => setConfirmingDiscard(false)}
              />

              {confirmingClose ? (
                <InventoryCountCloseDialog
                  // a refused close reads the number again and asks for a new tick
                  key={closeRefusal?.attempt ?? 0}
                  token={token}
                  detail={detail}
                  busy={applying}
                  refusal={closeRefusal?.message ?? null}
                  onFresh={setDetail}
                  onRecount={(lineId) => {
                    setConfirmingClose(false);
                    // its own number stands in the field: what is typed over it replaces it, without the two-shelves question
                    recountLine.current = null;
                    showLine(lineId);
                  }}
                  onConfirm={applyCorrection}
                  onCancel={() => setConfirmingClose(false)}
                />
              ) : null}

              {asking ? (
                <InventoryCountChoiceDialog
                  key={asking.id}
                  choice={asking}
                  waiting={choices.length}
                  onAnswer={(answer) => answerChoice(asking, answer)}
                />
              ) : null}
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
                ref={scanForm}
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
              {isEditableCount(detail.status) && canManage ? (
                <details className="text-xs text-dusk-500">
                  <summary className="cursor-pointer">
                    Az olvasó beállítása
                  </summary>
                  <p className="mt-1">
                    Ha az olvasó magyar billentyűzeten a 0 helyére ö betűt ír, a
                    lap visszafordítja, nincs vele teendő. Az olvasó át is
                    állítható: a Zebra kézikönyvében, a „Country Codes” résznél
                    a „Hungarian” kódot kell beolvasni. Utána olvass be egy
                    terméket, és nézd meg, hogy a lap megtalálja-e.
                  </p>
                </details>
              ) : null}
              {unsavedLines.length > 0 ? (
                <Alert
                  variant="danger"
                  title={`${unsavedLines.length.toLocaleString("hu-HU")} tétel száma nincs elmentve`}
                  description={`${unsavedLines
                    .map(
                      ({ line, value }) =>
                        `${line.productName} (${line.sku}): ${value.toLocaleString("hu-HU")}${line.countedQty === null ? "" : ` (a leltárban most ${Number(line.countedQty).toLocaleString("hu-HU")})`}`,
                    )
                    .join(" · ")}. ${unsavedLines.at(-1)!.message}`}
                  action={
                    <PilotButton variant="secondary" onClick={saveAgain}>
                      Mentés újra
                    </PilotButton>
                  }
                />
              ) : null}
              {refusedLines.length > 0 ? (
                <Alert
                  variant="danger"
                  title="Amit beírtál, nem darabszám"
                  description={refusedLines
                    .map(
                      ({ line, message }) => `${line.productName}: ${message}`,
                    )
                    .join(" · ")}
                  action={
                    <PilotButton
                      variant="secondary"
                      onClick={() => {
                        setLineErrors({});
                        focusScanner();
                      }}
                    >
                      Rendben
                    </PilotButton>
                  }
                />
              ) : null}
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
              {isEditableCount(detail.status) ? (
                <p className="text-xs font-semibold text-dusk-700">
                  {`Megszámolva ${(detail.lines.length - uncounted).toLocaleString("hu-HU")} tétel, még ${uncounted.toLocaleString("hu-HU")} hiányzik.`}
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
              {isEditableCount(detail.status) || uncounted > 0 ? (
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
            <div
              onFocus={(event) =>
                setInCountField("countLine" in event.target.dataset)
              }
              onBlur={() => setInCountField(false)}
            >
              <PilotDataTable
                columns={countLineColumns({
                  status: detail.status,
                  newShopOnly: detail.newShopOnly,
                  canManage,
                  lineDrafts,
                  savingLineIds,
                  lineErrors,
                  onCountEnter: (lineId) => {
                    enteredLine.current = lineId;
                  },
                  setDraft,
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
            </div>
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
