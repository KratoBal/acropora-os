"use client";
import {
  Alert,
  EmptyState,
  Icon,
  PilotDataTable,
  PilotPageHeader,
  Skeleton,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  type ExpectedArrivalListItem,
  type ExpectedArrivalSource,
  type SupplierDocumentUnread,
  type SupplierInvoiceMailSyncStatus,
} from "@acropora/types";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotBadge,
  PilotButton,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { sortRows, type RowGetters } from "@/lib/navigation/sort-rows";
import { urlChoice, useUrlQuery } from "@/lib/navigation/use-url-query";
import { useUrlSort } from "@/lib/navigation/use-url-sort";
import { expectedArrivalsApi } from "@/lib/api/expected-arrivals";

import {
  PilotFilterCard,
  PilotListCard,
  PurchasingTabs,
} from "./purchasing-pilot-shell";

/** A lista egy lapja (a terv lapoz; a szerver a teljes listát adja). */
const PAGE_SIZE = 25;

type Stage = ExpectedArrivalListItem["stage"];

const STAGE_LABEL: Record<Stage, string> = {
  INVOICE: "Bevételezhető",
  PROFORMA: "Csak proforma, a számla még nem érkezett meg",
  LATE_CORRECTION: "Bevételezés után javított számla érkezett",
};

const STAGE_BADGE: Record<Stage, "success" | "amber" | "danger"> = {
  INVOICE: "success",
  PROFORMA: "amber",
  LATE_CORRECTION: "danger",
};

/** A keresés a beszállító nevére, a rendelés- és a számlaszámra szűr. */
function matches(item: ExpectedArrivalListItem, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return [item.supplierName, item.orderReference, item.invoiceNumber].some(
    (value) => value?.toLowerCase().includes(needle),
  );
}

/** A kézi ellenőrzés eredménye egy mondatban. */
function syncSentence(run: {
  documentsRead: number;
  reminderCount: number;
}): string {
  const parts = [
    run.documentsRead > 0
      ? `${run.documentsRead} új dokumentum beolvasva.`
      : "Nincs új beszállítói levél.",
  ];
  // a felszólítás mellékletét (a régi számlát) nem olvassuk be: ez látszódjon
  if (run.reminderCount > 0)
    parts.push(
      `${run.reminderCount} fizetési felszólítás kihagyva, nem nyit várható beérkezést.`,
    );
  return parts.join(" ");
}

/** A "Nem kell" csak a levélből jött, még nyitott tételnek jár. */
/** Miért olvasatlan egy levélmelléklet, a kezelő nyelvén; az ismeretlen kód maga a kód. */
const UNREAD_REASONS: Record<string, string> = {
  PDF_LAYOUT_UNKNOWN: "ismeretlen PDF-elrendezés",
  NO_ARRIVAL_KEY: "nincs benne rendelésszám",
  NO_LINES: "nincs benne tételsor",
  PDF_INVALID: "a PDF nem olvasható",
};

/** Egy olvasható melléklet, ami egy meglévő mellett vár, mert a levél feladóját semmi nem igazolja. */
const waits = (document: SupplierDocumentUnread) =>
  document.errorCode === "SENDER_NOT_VERIFIED";

/** Mi mellett vár a változat: beszállító, rendelés, számlaszám. */
function waitsBesideText(document: SupplierDocumentUnread): string {
  const arrival = document.waitsBeside;
  if (!arrival) return "—";
  return [
    arrival.supplierName,
    arrival.orderReference ? `rendelés ${arrival.orderReference}` : null,
    arrival.invoiceNumber ? `számla ${arrival.invoiceNumber}` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Az Újraolvasás eredménye egy mondatban: hová került, vagy miért maradt olvasatlan. */
export function rereadSentence(outcome: string): string {
  switch (outcome) {
    case "READ":
      return "A melléklet beolvasva: a rendeléséhez került, a várható beérkezések között látszik.";
    case "DUPLICATE":
      return "A melléklet beolvasva: egy már meglévő példány másolata, a rendeléséhez került.";
    case "SUPERSEDED":
    case "LATE_CORRECTION":
      return "A melléklet beolvasva: a rendelés egy korábbi vagy utólag javított változata, a rendeléséhez került.";
    case "SENDER_NOT_VERIFIED":
      return "A melléklet beolvasva, de a feladója nem igazolt, és a rendelésnek már van ilyen dokumentuma: mellette vár a döntésedre.";
    default:
      return `A melléklet most sem olvasható (${UNREAD_REASONS[outcome] ?? outcome}); olvasatlan maradt.`;
  }
}

function dismissable(item: ExpectedArrivalListItem): boolean {
  return item.source === "MAIL" && item.stage !== "LATE_CORRECTION";
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString("hu-HU") : "—";
}

/** A levél-behúzás állapota egy mondatban, a lap tetején. */
function mailPullSentence(status: SupplierInvoiceMailSyncStatus): string {
  switch (status.state) {
    case "ENABLED":
      return `A beszállítói levelek behúzása ${status.intervalMinutes} percenként fut magától.`;
    case "NO_KEY":
      return "A beszállítói levelek behúzása be van kapcsolva, de nincs hozzá Gmail-kulcs.";
    case "NO_SENDERS":
      return "A beszállítói levelek behúzása be van kapcsolva, de egy feladó sincs megadva.";
    default:
      return "A beszállítói levelek behúzása nem fut magától; a „Levelek ellenőrzése” gomb kézzel indítja.";
  }
}

/**
 * VÁRHATÓ BEÉRKEZÉSEK (Balázs, 2026-09-30): "a Beszerzés alatt található
 * Várható beérkezések menüpontban ott van a lista, miből kiválasztja, melyik
 * számlát akarja bevételezni, és utána megcsinálja a beszerzést".
 *
 * Egy lista, forrás szerint jelölve: a levélből jött rendelések (a proformáé
 * még nem bevételezhető) és a NAV-ból jött, még be nem vételezett számlák. Egy
 * sorra kattintva a szerkesztő előtöltve nyílik; a mentés után a tétel lekerül.
 */
export function ExpectedArrivalListPage() {
  const { session } = useAuth();
  const router = useRouter();
  const [items, setItems] = useState<ExpectedArrivalListItem[] | null>(null);
  const [dismissed, setDismissed] = useState<ExpectedArrivalListItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  // null: a lista nem töltődött be (nem azonos azzal, hogy nincs olvasatlan melléklet)
  const [unread, setUnread] = useState<SupplierDocumentUnread[] | null>([]);
  const [mailStatus, setMailStatus] =
    useState<SupplierInvoiceMailSyncStatus | null>(null);
  // A FORRÁS-SZŰRŐ AZ URL-BEN (Balázs kérése, 2026-09-30): a szerkesztőből
  // visszalépve a lista ugyanazt a forrást mutatja.
  const { params, update } = useUrlQuery();
  const source = urlChoice<"" | ExpectedArrivalSource>(
    params,
    "source",
    ["MAIL", "NAV"],
    "",
  );
  const setSource = (next: "" | ExpectedArrivalSource) => {
    update({ source: next || null });
    setPage(1);
  };
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<"" | Stage>("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PURCHASING_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PURCHASING_MANAGE),
  );
  const token = session?.token ?? "";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, status, unreadDocuments] = await Promise.all([
        expectedArrivalsApi.list(token),
        expectedArrivalsApi.syncStatus(token).catch(() => null),
        expectedArrivalsApi.unreadDocuments(token).catch(() => null),
      ]);
      setItems(list.items);
      setDismissed(list.dismissed ?? []);
      setMailStatus(status);
      setUnread(unreadDocuments);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A lista nem tölthető be.",
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const handleSync = async () => {
    setSyncing(true);
    setSyncNotice(null);
    setError(null);
    try {
      const run = await expectedArrivalsApi.sync(token);
      setSyncNotice(syncSentence(run));
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A levelek ellenőrzése nem sikerült.",
      );
    } finally {
      setSyncing(false);
    }
  };

  /** "Nem kell" és visszavétel: a szerver auditálja, a lista újratöltődik. */
  const handleMove = async (id: string, action: "dismiss" | "restore") => {
    setBusyId(id);
    setError(null);
    try {
      await expectedArrivalsApi[action](token, id);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusyId(null);
    }
  };

  /** Újraolvasás: a szerver dönt (csak a kezeletlen olvasatlan mellékletre), az eredmény egy mondat, a lista újratöltődik. */
  const handleReread = async (documentId: string) => {
    setBusyId(documentId);
    setError(null);
    setSyncNotice(null);
    try {
      const { outcome } = await expectedArrivalsApi.reread(token, documentId);
      setSyncNotice(rereadSentence(outcome));
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az újraolvasás nem sikerült.",
      );
    } finally {
      setBusyId(null);
    }
  };

  /** Egy váró változat elvetése: marad a meglévő. */
  const handleReject = async (documentId: string) => {
    setBusyId(documentId);
    setError(null);
    setSyncNotice(null);
    try {
      await expectedArrivalsApi.rejectDocument(token, documentId);
      setSyncNotice("A változat elvetve: a meglévő dokumentum marad.");
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az elvetés nem sikerült.",
      );
    } finally {
      setBusyId(null);
    }
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed ehhez a listához"
        description="A megtekintéshez purchasing.view jogosultság szükséges."
      />
    );

  return (
    <ExpectedArrivalView
      items={items}
      dismissed={dismissed}
      unread={unread}
      onReread={(id) => void handleReread(id)}
      onReject={(id) => void handleReject(id)}
      loading={loading}
      error={error}
      syncing={syncing}
      syncNotice={syncNotice}
      mailStatus={mailStatus}
      canManage={canManage}
      busyId={busyId}
      source={source}
      setSource={setSource}
      search={search}
      setSearch={(value) => {
        setSearch(value);
        setPage(1);
      }}
      stage={stage}
      setStage={(value) => {
        setStage(value);
        setPage(1);
      }}
      page={page}
      setPage={setPage}
      onSync={() => void handleSync()}
      onReload={() => void load()}
      onMove={(id, action) => void handleMove(id, action)}
      onOpen={(item) => router.push(item.editorPath!)}
      onNew={() => router.push("/beszerzes/uj")}
    />
  );
}

/**
 * A LAP KINÉZETE (Figma 611:321, „OS / Purchasing / Expected / Desktop”):
 * fejléc a művelettel, a Beszerzés fülei, szűrőkártya, a lista kártyája a
 * darabszámmal és a lapozóval. A tartalom és a viselkedés a mai: a forrás-
 * szűrő, a „Nem kell”, a levél-behúzás és a kivett tételek megmaradnak, a
 * terv stílusában.
 */
/**
 * A RENDEZHETŐ OSZLOPOK (Balázs kérése, kártya 2f6369a4): a lista minden sort betölt (a lapozás is a böngészőben van), ezért a rendezés a
 * szűrt, teljes listán fut, a lapozás előtt (`sortRows`), az URL-ben álló `sort` és `direction` szerint. Az Állapot (felirat) és a
 * műveleti oszlop nem rendezhető. Az üres érték (nincs érkezés, nincs összeg, nincs tétel-szám) mindkét irányban a végén áll.
 */
const ARRIVAL_SORT_COLUMNS = {
  reference: "reference",
  supplier: "supplier",
  arrived: "arrived",
  amount: "amount",
  lines: "lines",
} as const;
const ARRIVAL_GETTERS: RowGetters<ExpectedArrivalListItem> = {
  reference: (item) =>
    [item.orderReference, item.invoiceNumber].filter(Boolean).join(" ") || null,
  supplier: (item) => item.supplierName,
  arrived: (item) => item.arrivedAt,
  amount: (item) => item.netTotal,
  lines: (item) => item.lineCount,
};

function ExpectedArrivalView(props: {
  items: ExpectedArrivalListItem[] | null;
  dismissed: ExpectedArrivalListItem[];
  unread: SupplierDocumentUnread[] | null;
  onReread: (documentId: string) => void;
  onReject: (documentId: string) => void;
  loading: boolean;
  error: string | null;
  syncing: boolean;
  syncNotice: string | null;
  mailStatus: SupplierInvoiceMailSyncStatus | null;
  canManage: boolean;
  busyId: string | null;
  source: "" | ExpectedArrivalSource;
  setSource: (value: "" | ExpectedArrivalSource) => void;
  search: string;
  setSearch: (value: string) => void;
  stage: "" | Stage;
  setStage: (value: "" | Stage) => void;
  page: number;
  setPage: (page: number) => void;
  onSync: () => void;
  onReload: () => void;
  onMove: (id: string, action: "dismiss" | "restore") => void;
  onOpen: (item: ExpectedArrivalListItem) => void;
  onNew: () => void;
}) {
  const { items, canManage, busyId } = props;
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (item) =>
          (!props.source || item.source === props.source) &&
          (!props.stage || item.stage === props.stage) &&
          matches(item, props.search),
      ),
    [items, props.source, props.stage, props.search],
  );
  // a rendezés a szűrt, TELJES listán fut, a lapozás ELŐTT (a lista minden sort betölt, a lapozás is a böngészőben van)
  const { sort, onSort } = useUrlSort(ARRIVAL_SORT_COLUMNS);
  // a rendezés váltása az 1. oldalra áll (a lapozás itt helyi állapot, nem az URL kulcsa)
  const sortKey = sort ? `${sort.id}:${sort.direction}` : "";
  const { setPage } = props;
  useEffect(() => {
    setPage(1);
  }, [sortKey, setPage]);
  const sorted = useMemo(
    () => sortRows(shown, sort, ARRIVAL_GETTERS),
    [shown, sort],
  );
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const page = Math.min(props.page, totalPages);
  const pageItems = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const hasFilters = Boolean(props.source || props.stage || props.search);

  const columns: PilotTableColumn<ExpectedArrivalListItem>[] = [
    {
      id: "reference",
      header: "Rendelés / számla",
      sortable: true,
      width: "19%",
      cell: (item) => (
        <div className="min-w-0">
          <p className="truncate text-xs text-pilot-grey-600">
            {[
              item.orderReference ? `rendelés ${item.orderReference}` : null,
              item.invoiceNumber,
            ]
              .filter(Boolean)
              .join(" · ") || "—"}
          </p>
          <PilotBadge variant={item.source === "MAIL" ? "blue" : "grey"}>
            {item.source === "MAIL" ? "Levél" : "NAV"}
          </PilotBadge>
        </div>
      ),
    },
    {
      id: "supplier",
      header: "Beszállító",
      sortable: true,
      width: "22%",
      cell: (item) => (
        <span className="font-semibold text-pilot-grey-900">
          {item.supplierName}
        </span>
      ),
    },
    {
      id: "arrived",
      header: "Érkezett",
      sortable: true,
      nowrap: true,
      width: "12%",
      cell: (item) => (
        <span className="text-pilot-grey-600">
          {formatDate(item.arrivedAt)}
        </span>
      ),
    },
    {
      id: "amount",
      header: "Nettó összeg",
      sortable: true,
      align: "right",
      width: "14%",
      cell: (item) => (
        <span className="font-semibold text-pilot-grey-900">
          {formatMoney(item.netTotal, item.currency, { fractionDigits: 2 })}
        </span>
      ),
    },
    {
      id: "stage",
      header: "Állapot",
      width: "18%",
      cell: (item) => (
        <div className="flex flex-col items-start gap-1">
          <PilotBadge variant={STAGE_BADGE[item.stage]}>
            {STAGE_LABEL[item.stage]}
          </PilotBadge>
          {item.senderNotVerified ? (
            <PilotBadge variant="amber">A feladó nem igazolt</PilotBadge>
          ) : null}
          {item.waitingVersions ? (
            <PilotBadge variant="danger">
              {item.waitingVersions} változat vár döntésre
            </PilotBadge>
          ) : null}
        </div>
      ),
    },
    {
      id: "lines",
      header: "Tételek",
      sortable: true,
      align: "right",
      width: "13%",
      cell: (item) => (
        <span className="text-sm text-pilot-blue-700">
          {item.lineCount === null
            ? "—"
            : item.suggestedLineCount
              ? `${item.lineCount} tétel (${item.suggestedLineCount} javaslattal)`
              : `${item.lineCount} tétel`}
        </span>
      ),
    },
    ...(canManage
      ? [
          {
            id: "actions",
            header: "",
            align: "right" as const,
            width: "9%",
            cell: (item: ExpectedArrivalListItem) =>
              dismissable(item) ? (
                // a sor kattintása és Enterje a szerkesztőt nyitná
                <span
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <PilotButton
                    variant="ghost"
                    disabled={busyId === item.id}
                    onClick={() => props.onMove(item.id, "dismiss")}
                  >
                    Nem kell
                  </PilotButton>
                </span>
              ) : null,
          },
        ]
      : []),
  ];

  const waiting = (props.unread ?? []).filter(waits);
  const unreadable = (props.unread ?? []).filter((row) => !waits(row));

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader
        title="Várható beérkezések"
        description="A beérkezett, de még be nem vételezett beszállítói számlák. Válassz egyet a bevételezéshez: a szerkesztő előtöltve nyílik."
        actions={
          canManage ? (
            <>
              {props.mailStatus?.canRunNow ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  onClick={props.onSync}
                  disabled={props.syncing}
                >
                  {props.syncing ? "Ellenőrzés..." : "Levelek ellenőrzése"}
                </PilotButton>
              ) : null}
              <PilotButton size="regular" onClick={props.onNew}>
                Új beszerzés
              </PilotButton>
            </>
          ) : undefined
        }
      />
      <PurchasingTabs active="/beszerzes/varhato" />
      {props.mailStatus ? (
        <p
          className="text-xs text-pilot-grey-500"
          data-testid="levelbehuzas-allapot"
        >
          {mailPullSentence(props.mailStatus)}
        </p>
      ) : null}
      {props.syncNotice ? (
        <Alert variant="info" title="Kész" description={props.syncNotice} />
      ) : null}
      {props.error ? (
        <Alert
          variant="danger"
          title="Hiba történt"
          description={props.error}
          action={
            <PilotButton variant="secondary" onClick={props.onReload}>
              Újrapróbálás
            </PilotButton>
          }
        />
      ) : null}
      <PilotFilterCard
        onClear={
          hasFilters
            ? () => {
                props.setSearch("");
                props.setStage("");
                props.setSource("");
              }
            : undefined
        }
      >
        <div className="min-w-[240px] flex-[2_1_360px]">
          <PilotInput
            aria-label="Keresés a várható beérkezések között"
            value={props.search}
            onChange={props.setSearch}
            leadingIcon={<Icon name="search" size={17} />}
            placeholder="Beszállító, rendelésazonosító, számlaszám…"
            className="h-10"
          />
        </div>
        <PilotSelect
          chevron
          aria-label="Forrás"
          value={props.source}
          onChange={(value) =>
            props.setSource(value as "" | ExpectedArrivalSource)
          }
          className="min-w-[160px] flex-[1_1_180px] [&_select]:h-10"
        >
          <option value="">Minden forrás</option>
          <option value="MAIL">Levélből</option>
          <option value="NAV">NAV</option>
        </PilotSelect>
        <PilotSelect
          chevron
          aria-label="Állapot"
          value={props.stage}
          onChange={(value) => props.setStage(value as "" | Stage)}
          className="min-w-[180px] flex-[1_1_200px] [&_select]:h-10"
        >
          <option value="">Minden állapot</option>
          <option value="INVOICE">Bevételezhető</option>
          <option value="PROFORMA">Csak proforma</option>
          <option value="LATE_CORRECTION">Javított számla érkezett</option>
        </PilotSelect>
      </PilotFilterCard>
      {props.loading && !items ? (
        <div aria-label="Várható beérkezések betöltése" className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-64" />
        </div>
      ) : null}
      {items ? (
        shown.length ? (
          <PilotListCard
            count={`${shown.length.toLocaleString("hu-HU")} várható beérkezés`}
            pagination={{
              page,
              pageSize: PAGE_SIZE,
              totalItems: shown.length,
              totalPages,
            }}
            onPageChange={props.setPage}
          >
            <PilotDataTable
              columns={columns}
              rows={pageItems}
              sort={sort}
              onSort={onSort}
              rowKey={(item) => `${item.source}-${item.id}`}
              rowTestId="varhato-sor"
              onRowActivate={props.onOpen}
              rowCanActivate={(item) => item.editorPath !== null}
              rowLabel={(item) => `${item.supplierName} bevételezése`}
              minWidth={900}
            />
          </PilotListCard>
        ) : (
          <EmptyState
            title={hasFilters ? "Nincs találat" : "Nincs várható beérkezés"}
            description={
              hasFilters
                ? "Módosítsd a keresést vagy a szűrőket."
                : "Minden beérkezett számla be van vételezve."
            }
          />
        )
      ) : null}
      {props.unread === null ? (
        <p
          className="text-sm text-pilot-grey-600"
          data-testid="olvasatlan-hiba"
        >
          Az olvasatlan levélmellékletek listája most nem tölthető be.
        </p>
      ) : null}
      {waiting.length ? (
        <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-pilot-grey-900">
            Döntésre váró változatok ({waiting.length})
          </h2>
          <p className="mt-2 text-xs text-pilot-grey-600">
            Ezeket a fájlokat be tudtuk olvasni, de a levél feladója nem
            igazolt, és a rendelésnek már van ilyen dokumentuma. Ellenőrizd a
            beszállítónál; amíg nem döntesz, a meglévő marad érvényben.
          </p>
          <ul className="mt-3 space-y-2 text-sm">
            {waiting.map((document) => (
              <li
                key={document.id}
                data-testid="varo-valtozat"
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  <span className="font-semibold text-pilot-grey-900">
                    {document.fileName}
                  </span>{" "}
                  <span className="text-xs text-pilot-grey-600">
                    {document.sender ?? "—"} · {formatDate(document.receivedAt)}{" "}
                    · {waitsBesideText(document)}
                  </span>
                </span>
                {canManage ? (
                  <span className="flex gap-2">
                    <PilotButton
                      variant="secondary"
                      disabled={busyId === document.id}
                      onClick={() => props.onReread(document.id)}
                    >
                      Elfogadom
                    </PilotButton>
                    <PilotButton
                      variant="ghost"
                      disabled={busyId === document.id}
                      onClick={() => props.onReject(document.id)}
                    >
                      Elvetem
                    </PilotButton>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {unreadable.length ? (
        <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <details data-testid="olvasatlan-mellekletek" open>
            <summary className="cursor-pointer text-sm font-semibold text-pilot-grey-900">
              Olvasatlan levélmellékletek ({unreadable.length})
            </summary>
            <p className="mt-2 text-xs text-pilot-grey-600">
              Ezeket a PDF-eket egyik beszállítói illesztő sem tudta beolvasni.
              Ha az illesztőt azóta javítottuk, az Újraolvasás oda viszi őket,
              ahová egy friss beolvasás tenné.
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {unreadable.map((document) => (
                <li
                  key={document.id}
                  data-testid="olvasatlan-sor"
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    <span className="font-semibold text-pilot-grey-900">
                      {document.fileName}
                    </span>{" "}
                    <span className="text-xs text-pilot-grey-600">
                      {document.sender ?? "—"} ·{" "}
                      {formatDate(document.receivedAt)} ·{" "}
                      {UNREAD_REASONS[document.errorCode ?? ""] ??
                        document.errorCode ??
                        "—"}
                    </span>
                  </span>
                  {canManage ? (
                    <PilotButton
                      variant="secondary"
                      disabled={busyId === document.id}
                      onClick={() => props.onReread(document.id)}
                    >
                      Újraolvasás
                    </PilotButton>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}
      {props.dismissed.length ? (
        <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <details data-testid="kivett-tetelek">
            <summary className="cursor-pointer text-sm font-semibold text-pilot-grey-900">
              Kivett tételek ({props.dismissed.length})
            </summary>
            <ul className="mt-3 space-y-2 text-sm">
              {props.dismissed.map((item) => (
                <li
                  key={item.id}
                  data-testid="kivett-sor"
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    <span className="font-semibold text-pilot-grey-900">
                      {item.supplierName}
                    </span>{" "}
                    <span className="text-xs text-pilot-grey-600">
                      {item.invoiceNumber ?? item.orderReference ?? "—"}
                    </span>{" "}
                    ·{" "}
                    {formatMoney(item.netTotal, item.currency, {
                      fractionDigits: 2,
                    })}
                  </span>
                  {canManage ? (
                    <PilotButton
                      variant="secondary"
                      disabled={busyId === item.id}
                      onClick={() => props.onMove(item.id, "restore")}
                    >
                      Visszavétel
                    </PilotButton>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}
    </PilotThemeRoot>
  );
}
