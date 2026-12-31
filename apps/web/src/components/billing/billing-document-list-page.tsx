"use client";

import {
  Alert,
  EmptyState,
  Icon,
  Pagination,
  PilotButton,
  PilotInput,
  PilotPageHeader,
  PilotSelect,
  Skeleton,
} from "@acropora/ui";
import {
  BILLING_DOCUMENT_LIST_PAGE_SIZE,
  BILLING_DOCUMENT_ORIGINS,
  BILLING_DOCUMENT_STATUS_LABELS,
  BILLING_DOCUMENT_STATUSES,
  BILLING_DOCUMENT_TYPES,
  BILLING_LIST_PAYMENT_FILTERS,
  getDocumentCapabilities,
  hasPermission,
  INVOICE_FORMAT_LABELS,
  INVOICE_FORMATS,
  PERMISSIONS,
  type BillingDocumentListItem,
  type BillingDocumentListResponse,
} from "@acropora/types";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { billingDocumentsApi } from "@/lib/api/billing-documents";
import {
  urlChoice,
  urlPage,
  useUrlQuery,
} from "@/lib/navigation/use-url-query";
import { useUrlSort } from "@/lib/navigation/use-url-sort";
import {
  BILLING_LIST_PATH,
  BILLING_SORT_COLUMNS,
  BillingDocumentTable,
  billingDocumentHref,
} from "./billing-document-table";
import { BILLING_SELECT_CLASS, BillingFilterBar } from "./billing-filter-bar";
import { BillingListTotals } from "./billing-list-totals";
import {
  BillingIncomingList,
  monthOptions,
  monthRange,
} from "./billing-incoming-list";
import { BillingReceiptsView } from "./billing-receipts-view";
import {
  BILLING_VIEWS,
  BillingViewTiles,
  type BillingView,
  BILLING_VIEW_PANEL_ID,
} from "./billing-view-tiles";

const PAGE_SIZE = String(BILLING_DOCUMENT_LIST_PAGE_SIZE.default);

function pageRange(pagination: BillingDocumentListResponse["pagination"]) {
  const total = pagination.totalItems;
  if (total === 0) return "0 / 0";
  const from = (pagination.page - 1) * pagination.pageSize + 1;
  const to = Math.min(pagination.page * pagination.pageSize, total);
  return `${from.toLocaleString("hu-HU")}–${to.toLocaleString("hu-HU")} / ${total.toLocaleString("hu-HU")}`;
}

/** Az oldal leírása nézetenként (Figma 330:355, 374:651, 374:1033). */
const VIEW_DESCRIPTIONS: Record<BillingView, string> = {
  kimeno:
    "Kiállított és előkészítés alatt lévő számlák, díjbekérők, előlegszámlák és szállítólevelek.",
  bejovo:
    "Beszállítói számlák a Számlázz.hu pénzügyi adatkapcsolatból, banki párosítási és fizetési állapotokkal.",
  nyugtak: "Pénztárgépes és Számlázz.hu-ból érkező nyugták.",
};

/**
 * A SZÁMLÁZÁS OLDALA (Balázs újraterv-promptja, acrobot 25869): közös fejléc,
 * a három nézet csempéje, alatta a választott nézet. A nézet az URL `nezet`
 * kulcsában áll; a kimenő az alap, az ő URL-je tiszta marad.
 *
 * A NÉZETVÁLTÁS MINDEN SZŰRŐT TÖRÖL: a három nézet szűrői mások, és egy
 * kimenő „Csak a külsők” vagy egy lapszám nem jelenthet semmit a bejövőn.
 */
export function BillingDocumentListPage() {
  const { session } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_VIEW),
  );
  const canCreate = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_CREATE),
  );
  const { params } = useUrlQuery();
  const view = urlChoice(params, "nezet", BILLING_VIEWS, "kimeno");

  const selectView = (next: BillingView) => {
    if (next === view) return;
    router.replace(next === "kimeno" ? pathname : `${pathname}?nezet=${next}`, {
      scroll: false,
    });
  };
  const newDocument = () => router.push(`${BILLING_LIST_PATH}/uj`);

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a számlázáshoz"
        description="billing.view jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotPageHeader
        title="Számlázás"
        description={VIEW_DESCRIPTIONS[view]}
        actions={
          canCreate ? (
            <PilotButton size="regular" onClick={newDocument}>
              Új számla
            </PilotButton>
          ) : undefined
        }
      />
      <BillingViewTiles active={view} onSelect={selectView} />
      <div
        id={BILLING_VIEW_PANEL_ID}
        role="tabpanel"
        aria-labelledby={`billing-view-${view}`}
        className="space-y-6"
      >
        {view === "bejovo" ? (
          <BillingIncomingList token={token} />
        ) : view === "nyugtak" ? (
          <BillingReceiptsView token={token} />
        ) : (
          <OutgoingList
            token={token}
            canCreate={canCreate}
            onNew={newDocument}
          />
        )}
      </div>
    </PilotThemeRoot>
  );
}

/**
 * A KIMENŐ LISTA (Balázs briefje, 2026-09-30, "Dokumentumlista"): a négy
 * bizonylattípus és a vázlatok egy listán, nem típusonként külön oldalon.
 *
 * A SZŰRŐK ÉS A LAP AZ URL-BEN (`useUrlQuery`, #1271): egy bizonylatból
 * visszalépve a lista ugyanott áll. A keresés késleltetve íródik, a szűrő-
 * váltás a lapot nullázza, a "Szűrők törlése" mindent visszaállít.
 *
 * A SOR EGÉSZE KATTINTHATÓ (brief 7. pont); a vázlat a szerkesztőbe, minden
 * más a részletekre nyílik (a szerver `opens` mezője szerint).
 */
function OutgoingList({
  token,
  canCreate,
  onNew,
}: {
  token: string;
  canCreate: boolean;
  onNew: () => void;
}) {
  const router = useRouter();

  const { params, update } = useUrlQuery();
  const { sort, onSort, apiSort } = useUrlSort(BILLING_SORT_COLUMNS);
  const documentType = urlChoice(
    params,
    "documentType",
    ["", ...BILLING_DOCUMENT_TYPES],
    "",
  );
  const status = urlChoice(
    params,
    "status",
    ["", ...BILLING_DOCUMENT_STATUSES],
    "",
  );
  const invoiceFormat = urlChoice(
    params,
    "invoiceFormat",
    ["", ...INVOICE_FORMATS],
    "",
  );
  // a forrás (acrobot 25812): a mieink, a Számlázz.hu-ból kapott külsők, vagy mind
  const origin = urlChoice(
    params,
    "origin",
    ["", ...BILLING_DOCUMENT_ORIGINS],
    "",
  );
  // az időszak a kelt szerint, a bejövő lista hónap-választékával (Luca, 2026-11-04); a fizetési mód a bizonylaton álló szöveg
  const months = useMemo(() => monthOptions(), []);
  const period = urlChoice(
    params,
    "idoszak",
    ["", ...months.map((m) => m.value)],
    "",
  );
  const paymentMethod = params.get("fizmod") ?? "";
  // a számlaszám előtagja (Luca, 2026-12-16): többes választás, vesszővel az URL-ben (`?elotag=ACRW,E-CRPR`); csak betűcsoport kötőjellel fogadható el
  const numberPrefixes = useMemo(
    () =>
      (params.get("elotag") ?? "")
        .split(",")
        .map((part) => part.trim().toUpperCase())
        .filter(
          (part, index, all) =>
            /^[A-Z]+(-[A-Z]+)*$/.test(part) && all.indexOf(part) === index,
        ),
    [params],
  );
  // Fizetve / Nincs fizetve (Balázs, 2026-11-04); a részben fizetett a Nincs fizetve alá esik
  const paymentState = urlChoice(
    params,
    "fizetes",
    ["", ...BILLING_LIST_PAYMENT_FILTERS],
    "",
  );
  const page = urlPage(params);
  const appliedSearch = params.get("q") ?? "";
  const [search, setSearch] = useState(appliedSearch);
  const hasFilters = Boolean(
    appliedSearch ||
    documentType ||
    status ||
    invoiceFormat ||
    origin ||
    period ||
    paymentMethod ||
    numberPrefixes.length > 0 ||
    paymentState,
  );

  const [data, setData] = useState<BillingDocumentListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(
      () =>
        update({
          q: search.trim() || null,
          ...(search.trim() !== appliedSearch ? { page: null } : {}),
        }),
      300,
    );
    return () => clearTimeout(timer);
  }, [appliedSearch, search, update]);

  const query = useMemo(() => {
    const value = new URLSearchParams();
    value.set("page", String(page));
    value.set("pageSize", PAGE_SIZE);
    if (appliedSearch) value.set("q", appliedSearch);
    if (documentType) value.set("documentType", documentType);
    if (status) value.set("status", status);
    if (invoiceFormat) value.set("invoiceFormat", invoiceFormat);
    if (origin) value.set("origin", origin);
    if (period) {
      const range = monthRange(period);
      value.set("from", range.from);
      value.set("to", range.to);
    }
    if (paymentMethod) value.set("paymentMethod", paymentMethod);
    if (numberPrefixes.length)
      value.set("numberPrefix", numberPrefixes.join(","));
    if (paymentState) value.set("paymentState", paymentState);
    if (apiSort) {
      value.set("sort", apiSort.sort);
      value.set("direction", apiSort.direction);
    }
    return value;
  }, [
    appliedSearch,
    documentType,
    invoiceFormat,
    origin,
    page,
    paymentMethod,
    numberPrefixes,
    paymentState,
    period,
    status,
    apiSort,
  ]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        setData(await billingDocumentsApi.list(token, query, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A bizonylatok nem tölthetők be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [query, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const setFilter = (key: string, value: string) =>
    update({ [key]: value || null, page: null });
  const clearFilters = () => {
    setSearch("");
    update({
      q: null,
      documentType: null,
      status: null,
      invoiceFormat: null,
      origin: null,
      idoszak: null,
      fizmod: null,
      elotag: null,
      fizetes: null,
      page: null,
    });
  };
  const togglePrefix = (prefix: string) =>
    update({
      elotag:
        (numberPrefixes.includes(prefix)
          ? numberPrefixes.filter((value) => value !== prefix)
          : [...numberPrefixes, prefix]
        ).join(",") || null,
      page: null,
    });
  const goToPage = (next: number) =>
    update({ page: next === 1 ? null : String(next) });
  const open = (item: BillingDocumentListItem) =>
    router.push(billingDocumentHref(item));

  return (
    <>
      <BillingFilterBar
        search={
          <PilotInput
            aria-label="Bizonylat keresése"
            value={search}
            onChange={setSearch}
            leadingIcon={<Icon name="search" size={17} />}
            placeholder="Bizonylatszám, partner, hivatkozás…"
            className="h-10"
          />
        }
        primary={
          <>
            <PilotSelect
              chevron
              aria-label="Dokumentumtípus"
              value={documentType}
              onChange={(value) => setFilter("documentType", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Minden típus</option>
              {BILLING_DOCUMENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {getDocumentCapabilities(type).label}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Állapot"
              value={status}
              onChange={(value) => setFilter("status", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Minden állapot</option>
              {BILLING_DOCUMENT_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {BILLING_DOCUMENT_STATUS_LABELS[value]}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Fizetés"
              value={paymentState}
              onChange={(value) => setFilter("fizetes", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Fizetés: mind</option>
              <option value="PAID">Fizetve</option>
              <option value="UNPAID">Nincs fizetve</option>
            </PilotSelect>
          </>
        }
        more={
          <>
            <PilotSelect
              chevron
              aria-label="Időszak"
              value={period}
              onChange={(value) => setFilter("idoszak", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Időszak: mind</option>
              {months.map((month) => (
                <option key={month.value} value={month.value}>
                  Időszak: {month.label}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Formátum"
              value={invoiceFormat}
              onChange={(value) => setFilter("invoiceFormat", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Minden formátum</option>
              {INVOICE_FORMATS.map((value) => (
                <option key={value} value={value}>
                  {INVOICE_FORMAT_LABELS[value]}
                </option>
              ))}
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Forrás"
              value={origin}
              onChange={(value) => setFilter("origin", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Minden forrás</option>
              <option value="OWN">Csak a mieink</option>
              <option value="EXTERNAL">Csak a külsők</option>
            </PilotSelect>
            <PilotSelect
              chevron
              aria-label="Fizetési mód"
              value={paymentMethod}
              onChange={(value) => setFilter("fizmod", value)}
              className={`${BILLING_SELECT_CLASS} [&_select]:h-10`}
            >
              <option value="">Minden fizetési mód</option>
              {/* a választott érték akkor is áll, ha a választék még nem jött meg */}
              {[
                ...new Set([
                  ...(data?.facets?.paymentMethods ?? []),
                  ...(paymentMethod ? [paymentMethod] : []),
                ]),
              ].map((method) => (
                <option key={method} value={method}>
                  {method}
                </option>
              ))}
            </PilotSelect>
            <div
              role="group"
              aria-label="Számlaszám előtagja"
              className="flex w-full flex-wrap items-center gap-2"
            >
              <span className="text-xs font-medium text-pilot-grey-500">
                Számlaszám előtagja
              </span>
              {/* a választék a meglévő számokból jön; a választott előtag akkor is áll, ha a választék még nem jött meg */}
              {[
                ...new Set([
                  ...(data?.facets?.numberPrefixes ?? []).map((f) => f.prefix),
                  ...numberPrefixes,
                ]),
              ].map((prefix) => {
                const active = numberPrefixes.includes(prefix);
                const count = data?.facets?.numberPrefixes?.find(
                  (f) => f.prefix === prefix,
                )?.count;
                return (
                  <button
                    key={prefix}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePrefix(prefix)}
                    className={`h-8 cursor-pointer rounded-full px-3 text-xs font-semibold ring-1 transition-colors ${
                      active
                        ? "bg-pilot-aqua-50 text-pilot-aqua-700 ring-pilot-aqua-200"
                        : "bg-white text-pilot-grey-900 ring-pilot-grey-200 hover:bg-pilot-grey-50"
                    }`}
                  >
                    {prefix}
                    {count !== undefined ? (
                      <span className="ml-1 font-normal text-pilot-grey-500">
                        {count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </>
        }
        primaryCount={
          (documentType ? 1 : 0) + (status ? 1 : 0) + (paymentState ? 1 : 0)
        }
        moreCount={
          (period ? 1 : 0) +
          (invoiceFormat ? 1 : 0) +
          (origin ? 1 : 0) +
          (paymentMethod ? 1 : 0) +
          (numberPrefixes.length ? 1 : 0)
        }
        hasFilters={hasFilters}
        onClear={clearFilters}
      />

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
      {loading && !data ? (
        <div aria-label="Bizonylatok betöltése" className="space-y-3">
          <Skeleton className="h-16" />
          <Skeleton className="h-64" />
        </div>
      ) : null}

      {data && !error ? (
        data.items.length ? (
          <section className="relative overflow-hidden rounded-2xl border border-pilot-grey-200 bg-white">
            <span
              aria-hidden="true"
              className="absolute inset-x-4 top-0 h-0.5 bg-pilot-accent-warm"
            />
            {/* EGY LAPOZÓ, ALUL (Picasso 3.12, acrobot 61971): felül csak a darabszám áll */}
            <div className="px-5 py-4">
              <p className="text-sm text-pilot-accent-warm-text">
                {data.pagination.totalItems.toLocaleString("hu-HU")} bizonylat
              </p>
            </div>
            <BillingDocumentTable
              items={data.items}
              onOpen={open}
              sort={sort}
              onSort={onSort}
            />
            <BillingListTotals totals={data.totals} noun="bizonylat" />
            <div className="flex flex-col gap-3 border-t border-pilot-grey-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-pilot-grey-500">
                {pageRange(data.pagination)}
              </p>
              <Pagination
                variant="directionF"
                position="bottom"
                page={data.pagination.page}
                totalPages={data.pagination.totalPages}
                onPageChange={goToPage}
              />
            </div>
          </section>
        ) : (
          <EmptyState
            title={hasFilters ? "Nincs találat" : "Még nincs bizonylat"}
            description={
              hasFilters
                ? "Módosítsd a keresést vagy töröld a szűrőket."
                : "Az első számlát az Új számla gombbal lehet elkészíteni."
            }
            action={
              hasFilters ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  onClick={clearFilters}
                >
                  Szűrők törlése
                </PilotButton>
              ) : canCreate ? (
                <PilotButton size="regular" onClick={onNew}>
                  Új számla
                </PilotButton>
              ) : undefined
            }
          />
        )
      ) : null}
    </>
  );
}
