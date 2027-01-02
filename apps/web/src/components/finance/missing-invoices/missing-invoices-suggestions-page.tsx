"use client";

import {
  Alert,
  ConfirmDialog,
  PageHeader,
  PilotButton,
  PilotDataTable,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  SUGGESTION_NOT_INVOICE_LABELS,
  type InvoiceCollectionBeforeBankData,
  type InvoiceCollectionNotInvoice,
  type InvoiceCollectionSuggestion,
  type InvoiceCollectionSuggestionDebitPair,
  type InvoiceCollectionSuggestionPairNote,
  type SupplierRuleRefusalCode,
} from "@acropora/types";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { MISSING_INVOICES_PATH } from "@/components/navigation";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { missingInvoicesApi } from "@/lib/api/missing-invoices";
import { AssignToIncomingPanel } from "./missing-invoices-assign-incoming";
import { CollectionItemsSection } from "./missing-invoices-collection-items";
import {
  SupplierRulePanel,
  SupplierRulesSection,
} from "./missing-invoices-supplier-rules";
import { formatAmount, formatDay } from "./missing-invoices-model";

/**
 * MIÉRT MARADT EMBERRE, HA EGY SZÁLLÍTÓI SZABÁLY ILLESZKEDETT (kártya e09190c8, acrobot 58517): a sor alatt, hogy a döntő lássa,
 * a szabály látta-e a PDF-et, és mi tartotta vissza.
 */
export const RULE_REFUSAL_TEXT: Record<SupplierRuleRefusalCode, string> = {
  SENDER_MISMATCH: "más feladótól jött, mint a szabályé",
  UNTRUSTED_NAME_SENDER:
    "név-szabály, de továbbított levél (a szállító saját feladója kell)",
  NOT_AUTHENTICATED: "a feladó nem hitelesített",
  NEW_CURRENCY: "ebben a pénznemben még nem fogadott el számlát",
  OUTLIER: "kiugró összeg (az eddigi legnagyobb háromszorosa fölött)",
  NO_AMOUNT: "az összeg nem olvasható",
  SAME_NUMBER: "ilyen számú számla már tárolva van",
};

/** MIÉRT NINCS A JAVASLATNAK PÁRJA EGY NYITOTT TERHELÉSSEL (acrobot 64552): a sor megmondja, hogy ne a kereséssel kelljen kitalálni. */
export const PAIR_NOTE_TEXT: Record<
  InvoiceCollectionSuggestionPairNote,
  string
> = {
  NO_OPEN_DEBIT: "Nincs hozzá nyitott terhelés",
  AMOUNT_DIFFERS:
    "Ennek a szállítónak van nyitott terhelése, az összeg nem egyezik",
  SEVERAL_AMOUNTS:
    "Több nyitott terhelés összege is egyezik, a szállító nem ismerhető fel",
  NO_AMOUNT: "Az összeg nem olvasható, ezért nem párosítható",
};

/** An open debit, as a link to its month. */
function DebitLink({ debit }: { debit: InvoiceCollectionSuggestionDebitPair }) {
  return (
    <Link
      className="underline"
      href={`${MISSING_INVOICES_PATH}/${debit.month}`}
    >
      {debit.partner ?? "terhelés"} {formatDay(debit.bookingDate)},{" "}
      {formatAmount(debit.amount, debit.currency)}
    </Link>
  );
}

export function ruleRefusalLine(
  refusal: InvoiceCollectionSuggestion["ruleRefusal"],
): string | null {
  if (!refusal) return null;
  const rule = refusal.ruleLabel ? `Szabály (${refusal.ruleLabel})` : "Szabály";
  return `${rule}: ${RULE_REFUSAL_TEXT[refusal.reason] ?? refusal.reason}`;
}

/**
 * A JEV JAVASLATAI A BEGYŰJTÉSBŐL (levél-válogatás terv, 4. szelet; acrobot
 * 25803). Balázs keretdöntése: a Jev csak javasol, ember hagyja jóvá. Egy
 * javaslat egy illesztő nélküli levél PDF-je, amit a Jev bejövő számlának látott;
 * amíg itt senki nem dönt róla, NEM jelölt a Hiányzó számlák között.
 *
 *   Elfogad  a dokumentum jelölt lesz (a párosító látja)
 *   Elvet    a dokumentum a "Nem számla" kupacba kerül, onnan visszaállítható; a levél többé nem jön elő
 *            (Balázs 2026-12-05, t-20261205-nem-szamla-kupac: eddig törlődött)
 */
export function MissingInvoicesSuggestionsPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.FINANCE_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.FINANCE_MANAGE),
  );
  const [items, setItems] = useState<InvoiceCollectionSuggestion[] | null>(
    null,
  );
  // a Hiányzó számlák soráról nyitva (kártya 3e166786): ez a dokumentum vár ott jóváhagyásra, a sora kiemelve
  const highlighted = useSearchParams()?.get("dokumentum") ?? null;
  const [staleAfterDays, setStaleAfterDays] = useState(60);
  // a "Nem számla" kupac (Balázs 2026-12-02): a fül száma a listával jön, a tartalma csak nyitáskor töltődik
  const [notInvoiceCount, setNotInvoiceCount] = useState(0);
  const [pileOpen, setPileOpen] = useState(false);
  const [pile, setPile] = useState<InvoiceCollectionNotInvoice[] | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [ruling, setRuling] = useState<InvoiceCollectionSuggestion | null>(
    null,
  );
  const [rulesReload, setRulesReload] = useState(0);
  const [ruleNotice, setRuleNotice] = useState<string | null>(null);
  // a szállítói szabályok kapcsolója (INVOICE_SUPPLIER_RULES, alapból KI): kikapcsolva a lap a szabályokat nem mutatja, és a
  // szerver is 409-cel utasítja el a szabályos elfogadást (murena 58021)
  const [rulesLive, setRulesLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a banki adat előtt érkezett javaslatok (task os-javaslat-tomeges-elvetes): ezekhez terhelés soha nem párosodhat, egy gombbal elvethetők
  const [beforeBank, setBeforeBank] =
    useState<InvoiceCollectionBeforeBankData | null>(null);
  const [confirmBefore, setConfirmBefore] = useState(false);
  const [beforeNotice, setBeforeNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        const response = await missingInvoicesApi.suggestions(token, signal);
        setItems(response.items);
        setNotInvoiceCount(response.notInvoiceCount ?? 0);
        setStaleAfterDays(response.staleAfterDays);
        setRulesLive(response.supplierRules?.live === true);
        // a gomb kiegészítés: ha a darabszám nem jön meg, a lista attól még áll, a gomb nem látszik
        setBeforeBank(
          canManage
            ? await missingInvoicesApi
                .suggestionsBeforeBankData(token, signal)
                .catch(() => null)
            : null,
        );
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A javaslatok nem tölthetők be.",
          );
      }
    },
    [canView, canManage, token],
  );

  const rejectBeforeBank = async () => {
    if (!beforeBank?.before) return;
    setBusy("before-bank-data");
    setActionError(null);
    try {
      const result = await missingInvoicesApi.rejectSuggestionsBefore(
        token,
        beforeBank.before,
      );
      setBeforeNotice(
        `${result.rejected} javaslat a Nem számla kupacba került${result.skipped ? `, ${result.skipped}-ről közben már döntöttek` : ""}. Onnan egyenként visszaállíthatók.`,
      );
      setConfirmBefore(false);
      await load();
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "Az elvetés nem ment át.",
      );
      setConfirmBefore(false);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const decide = async (
    item: InvoiceCollectionSuggestion,
    decision: "ACCEPT" | "REJECT",
  ) => {
    setBusy(item.documentId);
    setActionError(null);
    try {
      if (decision === "ACCEPT")
        await missingInvoicesApi.acceptSuggestion(token, item.documentId);
      else await missingInvoicesApi.rejectSuggestion(token, item.documentId);
      setItems(
        (current) =>
          current?.filter((row) => row.documentId !== item.documentId) ?? null,
      );
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A döntés nem ment át.",
      );
      await load();
    } finally {
      setBusy(null);
    }
  };

  const loadPile = useCallback(async () => {
    try {
      setPile((await missingInvoicesApi.suggestionsNotInvoice(token)).items);
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "A Nem számla kupac nem tölthető be.",
      );
    }
  }, [token]);

  const togglePile = () => {
    const next = !pileOpen;
    setPileOpen(next);
    if (next && pile === null) void loadPile();
  };

  const restore = async (item: InvoiceCollectionNotInvoice) => {
    setBusy(item.documentId);
    setActionError(null);
    try {
      await missingInvoicesApi.restoreSuggestion(token, item.documentId);
      setPile(
        (current) =>
          current?.filter((row) => row.documentId !== item.documentId) ?? null,
      );
      setNotInvoiceCount((count) => Math.max(0, count - 1));
      // a visszaállított sor újra a listán áll
      await load();
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A visszaállítás nem ment át.",
      );
      await loadPile();
    } finally {
      setBusy(null);
    }
  };

  const openPileFile = async (item: InvoiceCollectionNotInvoice) => {
    setActionError(null);
    try {
      const { blob } = await missingInvoicesApi.suggestionFile(
        token,
        item.documentId,
      );
      window.open(URL.createObjectURL(blob), "_blank", "noopener");
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető be.",
      );
    }
  };

  const pileColumns: PilotTableColumn<InvoiceCollectionNotInvoice>[] = [
    {
      id: "file",
      header: "Fájl",
      cell: (item) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold text-pilot-grey-900">
            {item.fileName}
          </span>
          <span className="truncate text-xs text-pilot-grey-500">
            {[item.sender, item.subject].filter(Boolean).join(" · ")}
          </span>
        </span>
      ),
    },
    {
      id: "reason",
      header: "Miért nem számla",
      width: "240px",
      cell: (item) => (
        <span data-testid="pile-reason">
          {SUGGESTION_NOT_INVOICE_LABELS[item.reason] ?? item.reason}
        </span>
      ),
    },
    {
      id: "invoice",
      header: "Olvasott adatok",
      width: "200px",
      cell: (item) => (
        <span className="flex flex-col text-sm">
          <span>{item.invoiceNumber ?? "—"}</span>
          <span className="text-xs text-pilot-grey-500">
            {item.gross && item.currency
              ? formatAmount(item.gross, item.currency)
              : "—"}
          </span>
        </span>
      ),
    },
    {
      id: "received",
      header: "Érkezett",
      nowrap: true,
      width: "120px",
      cell: (item) =>
        item.receivedAt ? formatDay(item.receivedAt.slice(0, 10)) : "—",
    },
    {
      id: "actions",
      header: <span className="sr-only">Művelet</span>,
      width: "260px",
      align: "right",
      cell: (item) => (
        <span className="flex justify-end gap-2">
          <PilotButton
            variant="secondary"
            size="action"
            onClick={() => void openPileFile(item)}
          >
            PDF
          </PilotButton>
          {canManage ? (
            <PilotButton
              size="action"
              disabled={busy !== null}
              aria-label={`${item.fileName} visszaállítása a listára`}
              onClick={() => void restore(item)}
            >
              Visszaállít
            </PilotButton>
          ) : null}
        </span>
      ),
    },
  ];

  const openPdf = async (item: InvoiceCollectionSuggestion) => {
    setActionError(null);
    try {
      const { blob } = await missingInvoicesApi.suggestionFile(
        token,
        item.documentId,
      );
      window.open(URL.createObjectURL(blob), "_blank", "noopener");
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető be.",
      );
    }
  };

  const showConfidence =
    items?.some((item) => item.confidence !== null) ?? false;
  const columns: PilotTableColumn<InvoiceCollectionSuggestion>[] = [
    {
      id: "file",
      header: "Fájl",
      cell: (item) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold text-pilot-grey-900">
            {item.fileName}
          </span>
          <span className="truncate text-xs text-pilot-grey-500">
            {[item.sender, item.subject].filter(Boolean).join(" · ")}
          </span>
          {item.debitPair ? (
            <span
              className="text-xs font-semibold text-pilot-green-700"
              data-testid="debit-pair"
            >
              Párja: <DebitLink debit={item.debitPair} />
            </span>
          ) : null}
          {item.copies.length > 0 || item.receipts.length > 0 ? (
            <span className="text-xs text-pilot-grey-500">
              {[
                item.copies.length > 0 ? `${item.copies.length} másolat` : null,
                item.receipts.length > 0
                  ? item.receipts.length === 1
                    ? "nyugtával"
                    : `${item.receipts.length} nyugtával`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "invoice",
      header: "Olvasott adatok",
      width: "220px",
      cell: (item) => (
        <span className="flex flex-col text-sm">
          <span>{item.invoiceNumber ?? "—"}</span>
          <span className="text-xs text-pilot-grey-500">
            {[
              item.supplierName,
              item.gross && item.currency
                ? formatAmount(item.gross, item.currency)
                : null,
            ]
              .filter(Boolean)
              .join(" · ") || "—"}
          </span>
        </span>
      ),
    },
    {
      id: "received",
      header: "Érkezett",
      nowrap: true,
      width: "120px",
      cell: (item) =>
        item.receivedAt ? formatDay(item.receivedAt.slice(0, 10)) : "—",
    },
    {
      id: "state",
      header: "Állapot",
      width: "200px",
      cell: (item) => (
        <span className="flex flex-col">
          <span>
            {item.state === "UNASSIGNED" ? "Nem párosodott" : "A Jev javasolta"}
          </span>
          {item.state === "UNASSIGNED" && item.stale ? (
            <span className="text-xs font-medium text-pilot-amber-700">
              {staleAfterDays} napnál régebben vár
            </span>
          ) : null}
          {item.senderNotVerified ? (
            <span className="text-xs font-medium text-pilot-amber-700">
              A feladót semmi nem igazolja, nézd meg, tényleg tőle jött-e
            </span>
          ) : null}
          {item.ruleRefusal ? (
            <span className="text-xs text-pilot-grey-600">
              {ruleRefusalLine(item.ruleRefusal)}
            </span>
          ) : null}
          {item.pairNote ? (
            <span className="text-xs text-pilot-grey-500">
              {PAIR_NOTE_TEXT[item.pairNote]}
            </span>
          ) : null}
          {item.amountPair ? (
            <span
              className="text-xs text-pilot-grey-600"
              data-testid="amount-pair"
            >
              Csak az összege egyezik ezzel, a szállítót nézd meg:{" "}
              <DebitLink debit={item.amountPair} />
            </span>
          ) : null}
        </span>
      ),
    },
    // a Bizonyosság oszlop csak akkor kell, ha van Jev-javaslat a listán: az üres „—” oszlop a Fájl oszlopot nyomta össze (1440 px mellett az oldalsávval, „Fact…”)
    ...(showConfidence
      ? [
          {
            id: "confidence",
            header: "Bizonyosság",
            width: "110px",
            align: "right" as const,
            cell: (item: InvoiceCollectionSuggestion) =>
              item.confidence === null
                ? "—"
                : `${Math.round(item.confidence * 100)}%`,
          },
        ]
      : []),
    {
      id: "actions",
      header: <span className="sr-only">Döntés</span>,
      width: rulesLive ? "520px" : "390px",
      align: "right",
      cell: (item) => (
        <span className="flex justify-end gap-2">
          <PilotButton
            variant="secondary"
            size="action"
            onClick={() => void openPdf(item)}
          >
            PDF
          </PilotButton>
          {canManage ? (
            <>
              {item.state === "UNASSIGNED" ? (
                <PilotButton
                  variant="secondary"
                  size="action"
                  disabled={busy !== null}
                  aria-label={`${item.fileName} bejövő számlához`}
                  onClick={() =>
                    setAssigning((current) =>
                      current === item.documentId ? null : item.documentId,
                    )
                  }
                >
                  Bejövő számlához
                </PilotButton>
              ) : null}
              {rulesLive ? (
                <PilotButton
                  variant="secondary"
                  size="action"
                  disabled={busy !== null}
                  aria-label={`${item.fileName} elfogadása szállítói szabállyal`}
                  onClick={() =>
                    setRuling((current) =>
                      current?.documentId === item.documentId ? null : item,
                    )
                  }
                >
                  Elfogad és szabály
                </PilotButton>
              ) : null}
              <PilotButton
                variant="secondary"
                size="action"
                disabled={busy !== null}
                onClick={() => void decide(item, "REJECT")}
              >
                Elvet
              </PilotButton>
              <PilotButton
                size="action"
                disabled={busy !== null}
                onClick={() => void decide(item, "ACCEPT")}
              >
                Elfogad
              </PilotButton>
            </>
          ) : null}
        </span>
      ),
    },
  ];

  if (!canView)
    return (
      <PilotThemeRoot className="space-y-6">
        <p className="text-sm text-pilot-grey-600">
          A Hiányzó számlákhoz finance.view jog kell.
        </p>
      </PilotThemeRoot>
    );

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotBackLink href={MISSING_INVOICES_PATH} flush>
        Hiányzó számlák
      </PilotBackLink>
      <PageHeader
        title="Javasolt számlák"
        description="A begyűjtés PDF-jei, amelyeket semmi nem kötött számlához vagy terheléshez, de számlának látszanak. Döntésig nem kerülnek a párosítás jelöltjei közé. Elfogadva jelöltek lesznek, elvetve a Nem számla kupacba kerülnek."
      />
      {items && items.some((item) => item.stale) ? (
        <Alert
          variant="info"
          title="Régóta döntésre váró fájlok"
          description={`${items.filter((item) => item.stale).length} nem párosodott fájl ${staleAfterDays} napnál régebben vár döntésre. Automatikusan nem törlődnek: elfogadva jelöltek lesznek, elvetve a Nem számla kupacba kerülnek.`}
        />
      ) : null}
      {actionError ? (
        <Alert
          variant="danger"
          title="Nem sikerült"
          description={actionError}
        />
      ) : null}
      {beforeNotice ? (
        <Alert variant="info" title="Elvetve" description={beforeNotice} />
      ) : null}
      {canManage && beforeBank?.before && beforeBank.count > 0 ? (
        <section
          aria-label="A banki adat előtti javaslatok"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-pilot-grey-200 p-4"
        >
          <p className="text-sm text-pilot-grey-700">
            {beforeBank.count} javaslat a banki adat kezdete (
            {formatDay(beforeBank.before)}) előtt érkezett: ezekhez terhelés nem
            párosodhat.
          </p>
          <PilotButton
            variant="secondary"
            size="action"
            disabled={busy !== null}
            onClick={() => setConfirmBefore(true)}
          >
            {beforeBank.count} javaslat elvetése
          </PilotButton>
        </section>
      ) : null}
      <ConfirmDialog
        open={confirmBefore && Boolean(beforeBank?.before)}
        title={`Elveted a ${beforeBank?.before ? formatDay(beforeBank.before) : ""} előtt érkezett ${beforeBank?.count ?? 0} javaslatot?`}
        consequence="A Nem számla kupacba kerülnek „elvetve” okkal, és nem lesznek a párosítás jelöltjei. A PDF-jük megmarad."
        recovery="A Nem számla kupacból egyenként visszaállíthatók a Javasolt számlák közé."
        confirmLabel="Elvetés"
        busy={busy === "before-bank-data"}
        onConfirm={() => void rejectBeforeBank()}
        onCancel={() => setConfirmBefore(false)}
      />
      {error ? (
        <Alert
          variant="danger"
          title="A javaslatok nem tölthetők be"
          description={error}
        />
      ) : items === null ? (
        <p role="status" className="text-sm text-pilot-grey-500">
          Betöltés…
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Nincs döntésre váró javaslat.
        </p>
      ) : (
        <>
          {highlighted &&
          !items.some((item) => item.documentId === highlighted) ? (
            <Alert
              variant="info"
              title="A keresett számla már nincs a listán"
              description="Közben elfogadták vagy elvetették. Ha elfogadták, a Hiányzó számlák soránál a jelöltek között párosítható."
            />
          ) : null}
          <PilotDataTable
            columns={columns}
            rows={items}
            rowKey={(item) => item.documentId}
            rowClassName={(item) =>
              item.documentId === highlighted
                ? "bg-pilot-amber-50"
                : item.debitPair
                  ? "bg-pilot-green-50"
                  : ""
            }
            minWidth={(rulesLive ? 1130 : 1000) + (showConfidence ? 110 : 0)}
          />
        </>
      )}
      {/* a "Nem számla" kupac: nem lista-sor, nem törölt; okkal, visszaállíthatóan (Balázs 2026-12-02) */}
      {notInvoiceCount > 0 || pileOpen ? (
        <section className="space-y-3" aria-label="Nem számla">
          <PilotButton
            variant="secondary"
            size="action"
            aria-expanded={pileOpen}
            onClick={togglePile}
          >
            {`Nem számla (${notInvoiceCount})`}
          </PilotButton>
          {pileOpen ? (
            pile === null ? (
              <p role="status" className="text-sm text-pilot-grey-500">
                Betöltés…
              </p>
            ) : pile.length === 0 ? (
              <p className="text-sm text-pilot-grey-500">
                A Nem számla kupac üres.
              </p>
            ) : (
              <>
                <p className="text-sm text-pilot-grey-600">
                  Ezeket nem kell nézni: nem olvasható számlák
                  (rendelés-visszaigazolás, díjbekérő, jogi tájékoztató,
                  ajánlat, vagy nincs számlaszám). A tartalmuk megmaradt, a
                  Visszaállít a listára teszi vissza.
                </p>
                <PilotDataTable
                  columns={pileColumns}
                  rows={pile}
                  rowKey={(item) => item.documentId}
                  minWidth={1000}
                />
              </>
            )
          ) : null}
        </section>
      ) : null}
      {ruleNotice ? (
        <Alert
          variant="info"
          title="Szállítói szabály"
          description={ruleNotice}
        />
      ) : null}
      {ruling && rulesLive ? (
        <SupplierRulePanel
          token={token}
          item={ruling}
          onClose={() => setRuling(null)}
          onAccepted={(result) => {
            setRuleNotice(
              result.alsoAccepted > 0
                ? `A szabály ${result.created ? "létrejött" : "már élt"}, és ${result.alsoAccepted} további függő PDF is elfogadva.`
                : `A szabály ${result.created ? "létrejött" : "már élt"}.`,
            );
            setRuling(null);
            setRulesReload((value) => value + 1);
            void load();
          }}
        />
      ) : null}
      {assigning ? (
        <AssignToIncomingPanel
          token={token}
          documentId={assigning}
          onClose={() => setAssigning(null)}
          onAssigned={() => {
            setItems(
              (current) =>
                current?.filter((row) => row.documentId !== assigning) ?? null,
            );
            setAssigning(null);
          }}
        />
      ) : null}
      {rulesLive ? (
        <SupplierRulesSection
          token={token}
          canManage={canManage}
          reloadKey={rulesReload}
          onChanged={() => void load()}
        />
      ) : null}
      <CollectionItemsSection token={token} />
    </PilotThemeRoot>
  );
}
