"use client";
import { Alert, PAGE_GUTTER_X, PageHeader } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  type CustomerSummary,
  type SourcingRequestChannel,
} from "@acropora/types";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  PilotButton,
  PilotCard,
  PilotFormField,
  PilotInput,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { customersApi } from "@/lib/api/customers";
import { sourcingRequestsApi } from "@/lib/api/sourcing-requests";
import { SOURCING_LIST_PATH } from "./sourcing-list-page";
import { parseForint, sourcingCreateInput } from "./sourcing-view";

/**
 * ÚJ MEGKERESÉS, THE QUICK ENTRY (beszerzes-s2; Picasso's plan, uj-1440.png and uj-390.png). Three things are needed:
 * the customer (a name or a phone number; an existing customer is offered while typing), what they asked for (one
 * line), and where the request came (big buttons, one tap, the last one used chosen). The prices may wait. "Mentés és
 * új" keeps the channel for the next one, when Luca enters a row of them.
 */
const LAST_CHANNEL_KEY = "acropora.sourcing.lastChannel";

function readLastChannel(): SourcingRequestChannel {
  try {
    const stored = window.localStorage.getItem(LAST_CHANNEL_KEY);
    if (
      stored &&
      (SOURCING_REQUEST_CHANNELS as readonly string[]).includes(stored)
    )
      return stored as SourcingRequestChannel;
  } catch {
    // no storage (private window): the first channel stands
  }
  return "MESSENGER_COMPANY";
}

export function SourcingCreatePage() {
  const { session } = useAuth();
  const router = useRouter();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SOURCING_MANAGE),
  );
  const canSeeCustomers = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CUSTOMERS_VIEW),
  );
  const [who, setWho] = useState("");
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [matches, setMatches] = useState<CustomerSummary[]>([]);
  const [what, setWhat] = useState("");
  const [channel, setChannel] =
    useState<SourcingRequestChannel>("MESSENGER_COMPANY");
  const [quoted, setQuoted] = useState("");
  const [purchase, setPurchase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  useEffect(() => setChannel(readLastChannel()), []);

  // an existing customer is offered while typing (a name or a phone, three characters on)
  useEffect(() => {
    const text = who.trim();
    if (!canSeeCustomers || customer || text.length < 3) {
      setMatches([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      customersApi
        .list(
          token,
          new URLSearchParams({
            search: text,
            status: "ACTIVE",
            page: "1",
            pageSize: "10",
          }),
          controller.signal,
        )
        .then((page) => setMatches(page.items.slice(0, 5)))
        // a failed suggestion is no suggestion: the typed name still saves
        .catch(() => setMatches([]));
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canSeeCustomers, customer, token, who]);

  const quotedPrice = parseForint(quoted);
  const purchasePrice = parseForint(purchase);
  const whoMissing = !customer && who.trim() === "";
  const whatMissing = what.trim() === "";
  const ready =
    !whoMissing &&
    !whatMissing &&
    quotedPrice !== undefined &&
    purchasePrice !== undefined;

  const save = async (andNew: boolean) => {
    setTried(true);
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const created = await sourcingRequestsApi.create(
        token,
        sourcingCreateInput({
          customer,
          who,
          what,
          channel,
          quotedPrice: quotedPrice ?? null,
          purchasePrice: purchasePrice ?? null,
        }),
      );
      try {
        window.localStorage.setItem(LAST_CHANNEL_KEY, channel);
      } catch {
        // no storage: next time the default stands
      }
      if (!andNew) {
        router.push(`${SOURCING_LIST_PATH}/${created.id}`);
        return;
      }
      setSaved(
        `Mentve: ${customer?.displayName ?? who.trim()}, ${what.trim()}.`,
      );
      setWho("");
      setCustomer(null);
      setWhat("");
      setQuoted("");
      setPurchase("");
      setTried(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs jogosultságod új megkeresést felvenni"
        description="sourcing.manage jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot
      bleed
      className={`flex min-h-screen flex-col gap-6 bg-pilot-grey-50 ${PAGE_GUTTER_X} py-8`}
    >
      <div>
        <PilotBackLink href={SOURCING_LIST_PATH}>
          Vevői megkeresések
        </PilotBackLink>
        <PageHeader
          title="Új megkeresés"
          description="Csak ami kell. A többit később is kitöltheted."
        />
      </div>

      <PilotCard className="flex max-w-3xl flex-col gap-6 p-6">
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            void save(false);
          }}
        >
          <PilotFormField
            label="Vevő"
            htmlFor="megkereses-vevo"
            help={
              customer
                ? undefined
                : canSeeCustomers
                  ? "Meglévő vevő esetén ajánlunk találatot gépelés közben."
                  : undefined
            }
            error={
              tried && whoMissing
                ? "Add meg a vevő nevét vagy telefonszámát."
                : undefined
            }
          >
            {customer ? (
              <div className="flex min-h-11 flex-wrap items-center gap-3 rounded-md bg-pilot-aqua-50 px-3 py-2 ring-1 ring-pilot-aqua-200">
                <span className="text-sm font-semibold text-pilot-grey-900">
                  {customer.displayName}
                </span>
                {customer.phone ? (
                  <span className="text-xs text-pilot-grey-600">
                    {customer.phone}
                  </span>
                ) : null}
                <PilotButton
                  variant="ghost"
                  onClick={() => {
                    setCustomer(null);
                    setWho("");
                  }}
                >
                  Másik vevő
                </PilotButton>
              </div>
            ) : (
              <>
                <PilotInput
                  id="megkereses-vevo"
                  value={who}
                  onChange={setWho}
                  placeholder="Név vagy telefonszám"
                  maxLength={200}
                  autoFocus
                  aria-invalid={tried && whoMissing}
                />
                {matches.length ? (
                  <ul
                    aria-label="Meglévő vevők"
                    className="mt-1 flex flex-col overflow-hidden rounded-md bg-white ring-1 ring-pilot-grey-200"
                  >
                    {matches.map((match) => (
                      <li key={match.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomer(match);
                            setMatches([]);
                          }}
                          className="flex min-h-11 w-full flex-wrap items-center gap-x-3 px-3 py-2 text-left text-sm text-pilot-grey-900 hover:bg-pilot-grey-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pilot-aqua-500"
                        >
                          <span className="font-medium">
                            {match.displayName}
                          </span>
                          <span className="text-xs text-pilot-grey-500">
                            {[match.phone, match.email]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </PilotFormField>

          <PilotFormField
            label="Mit keres?"
            htmlFor="megkereses-mit"
            error={tried && whatMissing ? "Írd le, mit kér a vevő." : undefined}
          >
            <PilotInput
              id="megkereses-mit"
              value={what}
              onChange={setWhat}
              placeholder="Termék vagy faj, méret"
              maxLength={500}
              aria-invalid={tried && whatMissing}
            />
          </PilotFormField>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium text-pilot-grey-700">
              Hol jött a kérés?
            </legend>
            <div className="flex flex-wrap gap-2">
              {SOURCING_REQUEST_CHANNELS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={channel === key}
                  onClick={() => setChannel(key)}
                  className={`min-h-11 rounded-full px-5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-pilot-aqua-500 focus-visible:ring-offset-2 ${
                    channel === key
                      ? "bg-pilot-grey-900 text-white"
                      : "bg-white text-pilot-grey-900 ring-1 ring-pilot-grey-300 hover:bg-pilot-grey-50"
                  }`}
                >
                  {SOURCING_REQUEST_CHANNEL_LABELS[key]}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <PilotFormField
              label="Vevőnek mondott ár (nem kötelező)"
              htmlFor="megkereses-ar"
              error={
                quotedPrice === undefined
                  ? "Egész forint összeget írj, például 24 000."
                  : undefined
              }
            >
              <PilotInput
                id="megkereses-ar"
                value={quoted}
                onChange={setQuoted}
                placeholder="Ft"
                inputMode="numeric"
                aria-invalid={quotedPrice === undefined}
              />
            </PilotFormField>
            <PilotFormField
              label="Beszerzési ár (nem kötelező)"
              htmlFor="megkereses-beszerzesi-ar"
              error={
                purchasePrice === undefined
                  ? "Egész forint összeget írj, például 14 000."
                  : undefined
              }
            >
              <PilotInput
                id="megkereses-beszerzesi-ar"
                value={purchase}
                onChange={setPurchase}
                placeholder="Ft"
                inputMode="numeric"
                aria-invalid={purchasePrice === undefined}
              />
            </PilotFormField>
          </div>

          {error ? (
            <Alert
              variant="danger"
              title="A mentés nem sikerült"
              description={error}
            />
          ) : null}
          {saved ? (
            <p
              role="status"
              className="text-sm font-medium text-pilot-aqua-700"
            >
              {saved}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3">
            <PilotButton
              type="submit"
              variant="primary"
              size="lg"
              disabled={busy}
            >
              Mentés
            </PilotButton>
            <PilotButton
              variant="secondary"
              size="lg"
              disabled={busy}
              onClick={() => void save(true)}
            >
              Mentés és új
            </PilotButton>
          </div>
        </form>
      </PilotCard>
    </PilotThemeRoot>
  );
}
