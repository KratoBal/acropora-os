"use client";

import {
  Alert,
  PageHeader,
  PilotButton,
  PilotDataTable,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type InvoiceCollectionSuggestion,
  type SupplierRuleRefusalCode,
} from "@acropora/types";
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
 *   Elvet    a dokumentum törlődik; a levél többé nem jön elő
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
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        const response = await missingInvoicesApi.suggestions(token, signal);
        setItems(response.items);
        setStaleAfterDays(response.staleAfterDays);
        setRulesLive(response.supplierRules?.live === true);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A javaslatok nem tölthetők be.",
          );
      }
    },
    [canView, token],
  );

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
          {item.ruleRefusal ? (
            <span className="text-xs text-pilot-grey-600">
              {ruleRefusalLine(item.ruleRefusal)}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "confidence",
      header: "Bizonyosság",
      width: "110px",
      align: "right",
      cell: (item) =>
        item.confidence === null
          ? "—"
          : `${Math.round(item.confidence * 100)}%`,
    },
    {
      id: "actions",
      header: <span className="sr-only">Döntés</span>,
      width: rulesLive ? "560px" : "420px",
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
        description="A begyűjtés PDF-jei, amelyeket semmi nem kötött számlához vagy terheléshez, de számlának látszanak. Döntésig nem kerülnek a párosítás jelöltjei közé. Elfogadva jelöltek lesznek, elvetve törlődik a tartalmuk."
      />
      {items && items.some((item) => item.stale) ? (
        <Alert
          variant="info"
          title="Régóta döntésre váró fájlok"
          description={`${items.filter((item) => item.stale).length} nem párosodott fájl ${staleAfterDays} napnál régebben vár döntésre. Automatikusan nem törlődnek: elfogadva jelöltek lesznek, elvetve törlődik a tartalmuk.`}
        />
      ) : null}
      {actionError ? (
        <Alert
          variant="danger"
          title="Nem sikerült"
          description={actionError}
        />
      ) : null}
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
              item.documentId === highlighted ? "bg-pilot-amber-50" : ""
            }
            minWidth={rulesLive ? 1220 : 1080}
          />
        </>
      )}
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
