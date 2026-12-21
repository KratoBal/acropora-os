"use client";

import {
  ConfirmDialog,
  Alert,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotDataTable,
  PilotPageHeader,
  Skeleton,
  type PilotTableColumn,
} from "@acropora/ui";
import {
  budapestDayKey,
  hasPermission,
  PERMISSIONS,
  type QuoteDetailDto,
  type QuoteInternalVersion,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { quotesApi } from "@/lib/api/quotes";

import {
  errorText,
  formatQuoteDay,
  formatQuoteMoney,
  signedQuoteMoney,
  isAbort,
  QUOTE_STATUS,
  QUOTE_VERSION_STATUS,
} from "./quote-format";
import { QUOTES_PATH } from "./quote-list-page";
import {
  QuoteOutcomeCard,
  QuoteOutcomeDrawer,
  type QuoteOutcomeAction,
} from "./quote-outcome";
import { quoteDeleteVerdict } from "./quote-delete-rule";
import { QuoteHandoffCard, QuoteHandoffDrawer } from "./quote-handoff";
import { QuoteEventsCard } from "./quote-events";
import { QuoteMilestonesCard } from "./quote-proforma";
import { QuoteVersionContentCard } from "./quote-version-content";
import { QuoteAcceptanceLinkCard } from "./quote-link";
import {
  QuoteDeliveryLog,
  quoteMailState,
  QuoteSendDrawer,
} from "./quote-send";
import {
  PilotMoreMenu,
  type PilotMoreMenuItem,
} from "@/components/pilot/pilot-more-menu";
import { QuotePartnerEditor } from "./quote-partner-editor";
import { canEditQuoteTitle, QuoteTitleEditor } from "./quote-title-editor";

/** A legújabb verzió (a verziók számuk szerint növekvő sorrendben jönnek). */
export function latestVersion(
  quote: QuoteDetailDto,
): QuoteInternalVersion | null {
  return quote.versions.at(-1) ?? null;
}

/**
 * EGY ÁRAJÁNLAT (#1582 P1; Figma 35 · OS / Offers / Detail, 569:504). A fej,
 * az összegek és a verziók; a szerkesztés és az új verzió innen indul. Az
 * ügyfélaktivitás, a workflow-idővonal, a „Következő javasolt lépés” és a
 * kiküldés a későbbi fázisoké (P2-P4): adat nélkül nem rajzoljuk ki.
 */
export function QuoteDetailPage({ quoteId }: { quoteId: string }) {
  // A LAP ÁLLAPOTA AZ AJÁNLATÉ, ÉS AZ AZONOSÍTÓVAL VÁLT (Luca 2026-12-02, acrobot 64914): a Másolat után a böngésző ugyanerre az
  // útvonalra lép az új azonosítóval, és a komponens nem épül újra: az előző ajánlat adatai és a `busy` jelző az új cím alatt maradtak,
  // és a Publikálás a RÉGI ajánlat piszkozatát publikálhatta volna. A `key` újraépíti, tehát minden állapot tiszta.
  return <QuoteDetailView key={quoteId} quoteId={quoteId} />;
}

function QuoteDetailView({ quoteId }: { quoteId: string }) {
  const { session } = useAuth();
  const router = useRouter();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.QUOTES_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.QUOTES_MANAGE),
  );
  const canRecord = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.QUOTES_ACCEPTANCE_RECORD),
  );
  const canSend = Boolean(
    session && hasPermission(session.user, PERMISSIONS.QUOTES_SEND),
  );
  const canPublish = Boolean(
    session && hasPermission(session.user, PERMISSIONS.QUOTES_PUBLISH),
  );
  const canLink = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.QUOTES_ACCEPTANCE_LINK_MANAGE),
  );
  const canHandoff = Boolean(
    session && hasPermission(session.user, PERMISSIONS.QUOTES_HANDOFF),
  );
  const [outcome, setOutcome] = useState<QuoteOutcomeAction | null>(null);
  const canBilling = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_CREATE),
  );
  const [handingOff, setHandingOff] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [quote, setQuote] = useState<QuoteDetailDto | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingPartner, setEditingPartner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        setQuote(await quotesApi.detail(token, quoteId, signal));
      } catch (cause) {
        if (!isAbort(cause))
          setError(errorText(cause, "Az ajánlat nem tölthető be."));
      }
    },
    [canView, quoteId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed az árajánlatokhoz"
        description="quotes.view jogosultság szükséges."
      />
    );
  if (error && !quote)
    return <Alert variant="danger" title="Hiba történt" description={error} />;
  if (!quote) return <Skeleton className="h-64 w-full" />;

  const latest = latestVersion(quote);
  const hasDraft = quote.versions.some((v) => v.status === "DRAFT");
  const editable = ["DRAFT", "SENT", "POSTPONED"].includes(quote.status);
  // the versions of an ACCEPTED quote too: an amendment, until its invoice (the API says when it no longer is)
  // an amendment is closed by an issued invoice or a partner order: the server says why (`amendmentBlock`)
  const versionsEditable =
    editable || (quote.status === "ACCEPTED" && !quote.amendmentBlock);
  const hasPublished = quote.versions.some((v) => v.status === "PUBLISHED");
  // P3: the version the customer gets is the one PUBLISHED now
  const {
    sendable,
    canMail,
    label: mailLabel,
  } = quoteMailState(quote, canSend);

  const newVersion = async () => {
    setBusy(true);
    setError(null);
    try {
      await quotesApi.newVersion(token, quote.id);
      router.push(`${QUOTES_PATH}/${quote.id}/szerkesztes`);
    } catch (cause) {
      setError(errorText(cause, "Az új verzió nem nyitható meg."));
      setBusy(false);
    }
  };

  // Luca (card 5937bdf2): a never-published draft can be deleted. Any quote can
  // be copied as a new quote (card 534b2de4: an open one too, to send a similar
  // one to the same customer in parallel). The server decides; the delete
  // flag only shows the button where it can work.
  // Luca 2026-12-02 (acrobot 64913): a publikált, de SOSEM kiküldött ajánlat is törölhető (a PDF-jével együtt); a szabály az `quote-delete-rule.ts`-ben
  const deleteVerdict = quoteDeleteVerdict(quote);
  const deletable = deleteVerdict.deletable;
  const deletePublished = deleteVerdict.deletable
    ? deleteVerdict.publishedVersions
    : 0;
  const deleteDraft = async () => {
    setBusy(true);
    setError(null);
    try {
      await quotesApi.deleteDraft(token, quote.id);
      router.push(QUOTES_PATH);
    } catch (cause) {
      setDeleting(false);
      setError(errorText(cause, "Az ajánlat nem törölhető."));
      setBusy(false);
    }
  };
  // The draft the primary "Publikálás" publishes (acrobot 61941): the same call and the same confirmation as the PDF page.
  const draftVersion = quote.versions.find((v) => v.status === "DRAFT") ?? null;
  const publishDraft = async () => {
    if (!draftVersion) return;
    setPublishing(false);
    setBusy(true);
    setError(null);
    try {
      setQuote(await quotesApi.publish(token, quote.id, draftVersion.id));
    } catch (cause) {
      setError(errorText(cause, "A publikálás nem sikerült."));
    } finally {
      setBusy(false);
    }
  };
  const copyAsNew = async () => {
    setBusy(true);
    setError(null);
    try {
      const copy = await quotesApi.copyAsNew(token, quote.id);
      router.push(`${QUOTES_PATH}/${copy.id}`);
    } catch (cause) {
      setError(errorText(cause, "A másolat nem készült el."));
      setBusy(false);
    }
  };

  // Picasso 3.4 (acrobot 61933): one primary button (Szerkesztés / Új verzió), the send next to it where a published
  // version exists, everything else behind "Továbbiak". The delete stays out of the menu, at the bottom of the page.
  const titleEditable = canEditQuoteTitle(quote, canManage);
  const moreItems: PilotMoreMenuItem[] = [
    ...(editable && canManage
      ? [
          {
            key: "reject",
            label: "Elutasítás",
            danger: true,
            onSelect: () => setOutcome("reject"),
          },
          {
            key: "postpone",
            label: "Halasztás",
            onSelect: () => setOutcome("postpone"),
          },
          {
            key: "cancel",
            label: "Visszavonás",
            danger: true,
            onSelect: () => setOutcome("cancel"),
          },
        ]
      : []),
    ...(canManage
      ? [
          {
            key: "copy",
            label: "Másolat új ajánlatként",
            disabled: busy,
            onSelect: () => void copyAsNew(),
          },
        ]
      : []),
    ...(titleEditable
      ? [
          {
            key: "title",
            label: "Cím szerkesztése",
            disabled: busy,
            onSelect: () => setEditingTitle(true),
          },
          {
            key: "partner",
            label: "Partner cseréje",
            disabled: busy,
            onSelect: () => setEditingPartner(true),
          },
        ]
      : []),
  ];
  // acrobot 61941: the send is the primary button where a version is published, else the Publikálás of the draft; the
  // Szerkesztés / Új verzió becomes the secondary one then. The order of the steps (Publikálás, then Küldés) is unchanged.
  // A DRAFT NEXT TO A PUBLISHED VERSION (card a105f221, barracuda's gate step 12): an accepted quote's amendment (v2 draft, v1
  // published) offered only the v1's send, and the publish was on the PDF page alone. The draft's Publikálás is now the primary
  // button whenever there is one to publish, the send stays next to it as a secondary one: sending first would send the old version.
  const canPublishDraft =
    canPublish && draftVersion !== null && versionsEditable;
  const sendOrPublishIsPrimary = canMail || canPublishDraft;
  const primaryActions =
    canPublishDraft ||
    canMail ||
    (versionsEditable && canManage) ||
    (editable && canRecord && hasPublished);

  const columns: PilotTableColumn<QuoteInternalVersion>[] = [
    {
      id: "v",
      header: "Verzió",
      width: "15%",
      cell: (v) => `v${v.versionNumber}`,
    },
    {
      id: "status",
      header: "Állapot",
      width: "20%",
      cell: (v) => (
        <PilotBadge variant={QUOTE_VERSION_STATUS[v.status].variant}>
          {QUOTE_VERSION_STATUS[v.status].label}
        </PilotBadge>
      ),
    },
    {
      id: "total",
      header: "Összeg",
      width: "25%",
      cell: (v) => (
        <span className="font-semibold">
          {formatQuoteMoney(v.netTotal, v.currency)}
        </span>
      ),
    },
    {
      id: "valid",
      header: "Érvényes",
      width: "16%",
      cell: (v) => formatQuoteDay(v.validUntil),
    },
    {
      id: "published",
      header: "Publikálva",
      width: "16%",
      cell: (v) => formatQuoteDay(v.publishedAt),
    },
    {
      id: "pdf",
      header: "PDF",
      width: "12%",
      cell: (v) => (
        <PilotButton
          variant="ghost"
          aria-label={`v${v.versionNumber} PDF`}
          onClick={() =>
            router.push(`${QUOTES_PATH}/${quote.id}/pdf?v=${v.id}`)
          }
        >
          {v.status === "DRAFT" ? "Előnézet" : "PDF"}
        </PilotButton>
      ),
    },
  ];

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      {quote.status === "CANCELLED" ? (
        // Luca (acrobot 64908, 2026-12-02): a visszavont ajánlat lapja felül mondja ki, hogy visszavont, és mi lett a helyette
        <div
          role="status"
          data-testid="quote-cancelled-band"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <span className="font-semibold">Visszavonva</span>
          {quote.replacedBy && quote.replacedBy.length > 0 ? (
            <>
              , helyette:{" "}
              {quote.replacedBy.map((copy, index) => (
                <span key={copy.id}>
                  {index > 0 ? ", " : ""}
                  <Link
                    href={`${QUOTES_PATH}/${copy.id}`}
                    className="font-semibold underline"
                    data-testid="quote-cancelled-band-link"
                  >
                    {copy.quoteNumber}
                  </Link>
                </span>
              ))}
            </>
          ) : (
            "."
          )}
        </div>
      ) : null}
      <PilotPageHeader
        eyebrow="Értékesítés / Árajánlatok"
        title={`${quote.quoteNumber} · ${quote.customerName ?? quote.title}`}
        description={quote.title}
        meta={
          <div className="flex flex-wrap items-center gap-3 text-xs text-pilot-grey-600">
            <PilotBadge variant={QUOTE_STATUS[quote.status].variant}>
              {QUOTE_STATUS[quote.status].label}
            </PilotBadge>
            {quote.isExpired ? (
              <PilotBadge variant="danger">Lejárt</PilotBadge>
            ) : null}
            {latest ? (
              <span>
                Aktuális verzió: v{latest.versionNumber} · érvényes{" "}
                {formatQuoteDay(latest.validUntil)}
              </span>
            ) : null}
            <span data-testid="quote-dates">
              Készítve {formatQuoteDay(budapestDayKey(quote.createdAt))} ·
              Utoljára módosítva{" "}
              {formatQuoteDay(budapestDayKey(quote.updatedAt))}
            </span>
            {quote.copiedFrom ? (
              <span data-testid="quote-copied-from">
                Másolat ebből:{" "}
                {quote.copiedFrom.quoteId ? (
                  <Link
                    href={`${QUOTES_PATH}/${quote.copiedFrom.quoteId}`}
                    className="font-semibold underline"
                  >
                    {quote.copiedFrom.quoteNumber}
                  </Link>
                ) : (
                  <span className="font-semibold">
                    {quote.copiedFrom.quoteNumber}
                  </span>
                )}
              </span>
            ) : null}
          </div>
        }
        actions={
          primaryActions || moreItems.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {canPublishDraft ? (
                <PilotButton
                  size="regular"
                  disabled={busy}
                  onClick={() => setPublishing(true)}
                >
                  Publikálás
                </PilotButton>
              ) : null}
              {canMail ? (
                <PilotButton
                  size="regular"
                  variant={canPublishDraft ? "secondary" : "primary"}
                  onClick={() => setSending(true)}
                >
                  {mailLabel}
                </PilotButton>
              ) : null}
              {editable && canRecord && hasPublished ? (
                <PilotButton
                  size="regular"
                  variant="secondary"
                  onClick={() => setOutcome("accept")}
                >
                  Elfogadás rögzítése
                </PilotButton>
              ) : null}
              {versionsEditable && canManage ? (
                hasDraft ? (
                  <PilotButton
                    size="regular"
                    variant={sendOrPublishIsPrimary ? "secondary" : "primary"}
                    onClick={() =>
                      router.push(`${QUOTES_PATH}/${quote.id}/szerkesztes`)
                    }
                  >
                    Szerkesztés
                  </PilotButton>
                ) : (
                  <PilotButton
                    size="regular"
                    variant={sendOrPublishIsPrimary ? "secondary" : "primary"}
                    disabled={busy}
                    onClick={() => void newVersion()}
                  >
                    Új verzió
                  </PilotButton>
                )
              ) : null}
              <PilotMoreMenu items={moreItems} />
            </div>
          ) : undefined
        }
      />

      {editingTitle && canEditQuoteTitle(quote, canManage) ? (
        <QuoteTitleEditor
          token={token}
          quote={quote}
          onClose={() => setEditingTitle(false)}
          onSaved={(title) => {
            setQuote({ ...quote, title });
            setEditingTitle(false);
          }}
        />
      ) : null}

      {editingPartner && canEditQuoteTitle(quote, canManage) ? (
        <QuotePartnerEditor
          token={token}
          quote={quote}
          canCreateCustomer={Boolean(
            session &&
            hasPermission(session.user, PERMISSIONS.CUSTOMERS_MANAGE),
          )}
          onClose={() => setEditingPartner(false)}
          onSaved={(customer) => {
            setQuote({
              ...quote,
              customerId: customer.id,
              customerName: customer.displayName,
            });
            setEditingPartner(false);
            // the send's recipient and the printed partner come from the quote's partner: read the page again
            void load();
          }}
        />
      ) : null}

      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}

      <PilotCard>
        <div className="grid grid-cols-1 gap-5 p-5 sm:grid-cols-3">
          <Fact label="Partner" value={quote.customerName ?? "—"} />
          <Fact
            label="Ajánlat összege (nettó)"
            value={
              latest ? formatQuoteMoney(latest.netTotal, latest.currency) : "—"
            }
          />
          <Fact
            label="Opciók"
            value={
              latest
                ? signedQuoteMoney(latest.optionalNetTotal, latest.currency)
                : "—"
            }
          />
          <Fact label="Készítő" value={quote.createdByName ?? "—"} />
          <Fact label="Felelős" value={quote.ownerName ?? "—"} />
          <Fact
            label="Érvényesség"
            value={latest ? formatQuoteDay(latest.validUntil) : "—"}
          />
        </div>
      </PilotCard>

      {quote.status === "ACCEPTED" && quote.amendmentBlock ? (
        <Alert
          variant="info"
          title="Az ajánlat már nem módosítható"
          description={quote.amendmentBlock}
        />
      ) : null}

      <QuoteVersionContentCard
        quote={quote}
        onOpenPdf={(versionId) =>
          router.push(`${QUOTES_PATH}/${quote.id}/pdf?v=${versionId}`)
        }
      />

      <QuoteDeliveryLog quote={quote} />

      <QuoteAcceptanceLinkCard
        token={token}
        quote={quote}
        canManage={canLink}
      />

      <QuoteHandoffCard
        quote={quote}
        canHandoff={canHandoff}
        onStart={() => setHandingOff(true)}
      />

      {notice ? <Alert title="Projekt elindítva" description={notice} /> : null}

      <QuoteMilestonesCard
        token={token}
        quote={quote}
        canPrepare={canHandoff && canBilling}
        onChanged={() => void load()}
      />

      <QuoteOutcomeCard
        quote={quote}
        canRecord={canRecord}
        onRevoke={() => setOutcome("revoke")}
      />

      <QuoteEventsCard quote={quote} />

      <PilotCard>
        <PilotCardHeader title="Verziók" />
        <div className="space-y-3 p-5">
          <p className="text-xs text-pilot-grey-600">
            Minden publikált verzió zárolva marad; a módosítás új verziót nyit.
          </p>
          <PilotDataTable
            columns={columns}
            rows={[...quote.versions].reverse()}
            rowKey={(v) => v.id}
            minWidth={640}
            dense
          />
        </div>
      </PilotCard>

      {canManage && deletable ? (
        <PilotCard>
          <PilotCardHeader title="Törlés" />
          <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-pilot-grey-600">
              {deletePublished > 0
                ? "Ez az ajánlat publikálva van, de még nem ment ki az ügyfélnek (nincs levél, elfogadási link, átadás), ezért törölhető: a rögzített PDF-jével együtt, véglegesen."
                : "Ez a tervezet még sosem lett publikálva, ezért törölhető. A törlés végleges."}
            </p>
            <PilotButton
              size="regular"
              variant="danger"
              disabled={busy}
              onClick={() => setDeleting(true)}
            >
              Törlés
            </PilotButton>
          </div>
        </PilotCard>
      ) : canManage && !deleteVerdict.deletable ? (
        // a hiányzó kártya hibának látszott (Luca): ahol nem törölhető, egy mondat mondja meg, miért, és mi a teendő
        <PilotCard>
          <PilotCardHeader title="Törlés" />
          <p
            className="p-5 text-sm text-pilot-grey-600"
            data-testid="quote-delete-blocked"
          >
            {deleteVerdict.reason}
          </p>
        </PilotCard>
      ) : null}

      <QuoteHandoffDrawer
        token={token}
        quote={quote}
        open={handingOff}
        canBilling={canBilling}
        onClose={() => setHandingOff(false)}
        onDone={(result) => {
          setHandingOff(false);
          setNotice(result.proforma?.skipped ?? null);
          void load();
        }}
      />

      <ConfirmDialog
        open={publishing}
        title={`v${draftVersion?.versionNumber ?? ""} publikálása`}
        consequence="A verzió zárolódik, a PDF-je rögzül a dokumentumtárban, és az előző publikált verzió felülírtnak számít. Ez még nem küld semmit az ügyfélnek."
        recovery="Publikált verzió nem szerkeszthető; módosításhoz új verziót kell nyitni az adatlapon."
        confirmLabel="Publikálás"
        busy={busy}
        onConfirm={() => void publishDraft()}
        onCancel={() => setPublishing(false)}
      />
      <ConfirmDialog
        open={deleting}
        title={`${quote.quoteNumber} törlése`}
        consequence={
          deletePublished > 0
            ? "Az ajánlat a publikált verziójával és a rögzített PDF-jével együtt végleg törlődik; a száma nem kerül újra kiadásra."
            : "Az ajánlat tervezete a tartalmával együtt végleg törlődik; a száma nem kerül újra kiadásra."
        }
        recovery="Csak sosem kiküldött ajánlat törölhető (levél, elfogadási link vagy átadás nélkül). A törölt ajánlat nem állítható vissza, újra fel kell venni."
        confirmLabel="Törlés"
        busy={busy}
        onConfirm={() => void deleteDraft()}
        onCancel={() => setDeleting(false)}
      />
      <QuoteSendDrawer
        token={token}
        quote={quote}
        version={sendable}
        open={sending}
        onClose={() => setSending(false)}
        onDone={(next) => {
          setQuote(next);
          setSending(false);
        }}
      />

      <QuoteOutcomeDrawer
        token={token}
        quote={quote}
        action={outcome}
        onClose={() => setOutcome(null)}
        onDone={(next) => {
          setQuote(next);
          setOutcome(null);
        }}
      />
    </PilotThemeRoot>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-pilot-grey-600">{label}</p>
      <p className="mt-1 font-semibold text-pilot-grey-900">{value}</p>
    </div>
  );
}
