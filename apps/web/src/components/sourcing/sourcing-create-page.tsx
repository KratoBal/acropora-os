"use client";
import { Alert, PAGE_GUTTER_X, PageHeader } from "@acropora/ui";
import {
  DOCUMENT_UPLOAD_LIMITS,
  hasPermission,
  PERMISSIONS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  type CustomerSummary,
  type SourcingRequestChannel,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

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
import { SourcingPhotoPicker } from "./sourcing-photo-picker";
import {
  parseForint,
  parseQuantity,
  sourcingCreateInput,
} from "./sourcing-view";

/**
 * ÚJ MEGKERESÉS, THE QUICK ENTRY (beszerzes-s2; Picasso's plan, uj-1440.png and uj-390.png). Three things are needed:
 * the customer (a name or a phone number; an existing customer is offered while typing), what they asked for, and where
 * the request came (big buttons, one tap, the last one used chosen). The prices may wait. "Mentés és új" keeps the
 * channel for the next one, when Luca enters a row of them.
 *
 * SEVERAL ITEMS, EACH WITH ITS COUNT AND PHOTOS (beszerzes-kep, Luca 2026-12-15): a customer asks for several things at
 * once. "Tétel hozzáadása" adds a row; a row is what they ask for, how many (1 by default), the optional prices and the
 * photos they sent. The photos go after the create, to the created item of the same row; if one fails, the request is
 * already saved, and the form says which row's photos to add on the detail page.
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

interface ItemRow {
  key: number;
  what: string;
  quantity: string;
  quoted: string;
  purchase: string;
  photos: File[];
}

/** The server's bound on one request's items (`CreateSourcingRequestDto`). */
const MAX_ITEMS = 50;

function emptyRow(key: number): ItemRow {
  return { key, what: "", quantity: "1", quoted: "", purchase: "", photos: [] };
}

/** A saved request whose photos did not all get in: where to add them. */
interface PhotoProblem {
  requestId: string;
  name: string;
  lines: string[];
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
  const nextKey = useRef(1);
  const [rows, setRows] = useState<ItemRow[]>([emptyRow(0)]);
  const [channel, setChannel] =
    useState<SourcingRequestChannel>("MESSENGER_COMPANY");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [photoProblem, setPhotoProblem] = useState<PhotoProblem | null>(null);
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

  const parsed = rows.map((row) => ({
    row,
    whatMissing: row.what.trim() === "",
    quantity: parseQuantity(row.quantity),
    quotedPrice: parseForint(row.quoted),
    purchasePrice: parseForint(row.purchase),
  }));
  const whoMissing = !customer && who.trim() === "";
  const ready =
    !whoMissing &&
    parsed.every(
      (item) =>
        !item.whatMissing &&
        item.quantity !== undefined &&
        item.quotedPrice !== undefined &&
        item.purchasePrice !== undefined,
    );

  const updateRow = (key: number, change: Partial<ItemRow>) =>
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );

  const addRow = () => {
    const key = nextKey.current++;
    setRows((current) => [...current, emptyRow(key)]);
    // the new row's "Mit keres?" gets the focus once it is on the page
    requestAnimationFrame(() =>
      document.getElementById(`megkereses-mit-${key}`)?.focus(),
    );
  };

  const save = async (andNew: boolean) => {
    setTried(true);
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    setPhotoProblem(null);
    const name = customer?.displayName ?? who.trim();
    try {
      const created = await sourcingRequestsApi.create(
        token,
        sourcingCreateInput({
          customer,
          who,
          channel,
          items: parsed.map((item) => ({
            what: item.row.what,
            quantity: item.quantity ?? 1,
            quotedPrice: item.quotedPrice ?? null,
            purchasePrice: item.purchasePrice ?? null,
          })),
        }),
      );
      try {
        window.localStorage.setItem(LAST_CHANNEL_KEY, channel);
      } catch {
        // no storage: next time the default stands
      }
      // the photos, row by row, to the created item of the same row (the server keeps the form's order)
      const items = [...created.items].sort((a, b) => a.position - b.position);
      const lines: string[] = [];
      for (const [index, row] of rows.entries()) {
        if (!row.photos.length) continue;
        const item = items[index];
        try {
          if (!item) throw new Error("A tétel nem jött létre.");
          await sourcingRequestsApi.uploadItemPhotos(
            token,
            created.id,
            item.id,
            row.photos,
          );
        } catch (cause) {
          lines.push(
            `${index + 1}. tétel (${row.what.trim()}): ${
              cause instanceof Error
                ? cause.message
                : "a feltöltés nem sikerült"
            }`,
          );
        }
      }
      if (lines.length) {
        // the request is saved: the form empties (a second "Mentés" would make it twice), and says where to add the photos
        setPhotoProblem({ requestId: created.id, name, lines });
      } else if (!andNew) {
        router.push(`${SOURCING_LIST_PATH}/${created.id}`);
        return;
      } else {
        setSaved(
          `Mentve: ${name}, ${rows.map((row) => row.what.trim()).join(", ")}.`,
        );
      }
      setWho("");
      setCustomer(null);
      setRows([emptyRow(nextKey.current++)]);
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

          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-sm font-medium text-pilot-grey-700">
              Mit keres?
            </legend>
            {parsed.map((item, index) => (
              <div
                key={item.row.key}
                role="group"
                aria-label={`${index + 1}. tétel`}
                className="flex flex-col gap-4 rounded-lg bg-pilot-grey-50 p-4 ring-1 ring-pilot-grey-200"
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-pilot-grey-900">
                    {index + 1}. tétel
                  </span>
                  {rows.length > 1 ? (
                    <PilotButton
                      variant="ghost"
                      aria-label={`${index + 1}. tétel törlése`}
                      onClick={() =>
                        setRows((current) =>
                          current.filter((row) => row.key !== item.row.key),
                        )
                      }
                    >
                      Tétel törlése
                    </PilotButton>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <PilotFormField
                    label="Mit keres?"
                    htmlFor={`megkereses-mit-${item.row.key}`}
                    error={
                      tried && item.whatMissing
                        ? "Írd le, mit kér a vevő."
                        : undefined
                    }
                  >
                    <PilotInput
                      id={`megkereses-mit-${item.row.key}`}
                      value={item.row.what}
                      onChange={(value) =>
                        updateRow(item.row.key, { what: value })
                      }
                      placeholder="Termék vagy faj, méret"
                      maxLength={500}
                      aria-invalid={tried && item.whatMissing}
                    />
                  </PilotFormField>
                  <PilotFormField
                    label="Mennyiség"
                    htmlFor={`megkereses-db-${item.row.key}`}
                    error={
                      item.quantity === undefined
                        ? "Egész szám, legalább 1."
                        : undefined
                    }
                  >
                    <PilotInput
                      id={`megkereses-db-${item.row.key}`}
                      value={item.row.quantity}
                      onChange={(value) =>
                        updateRow(item.row.key, { quantity: value })
                      }
                      placeholder="db"
                      inputMode="numeric"
                      aria-invalid={item.quantity === undefined}
                    />
                  </PilotFormField>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <PilotFormField
                    label="Vevőnek mondott egységár (nem kötelező)"
                    htmlFor={`megkereses-ar-${item.row.key}`}
                    error={
                      item.quotedPrice === undefined
                        ? "Egész forint összeget írj, például 24 000."
                        : undefined
                    }
                  >
                    <PilotInput
                      id={`megkereses-ar-${item.row.key}`}
                      value={item.row.quoted}
                      onChange={(value) =>
                        updateRow(item.row.key, { quoted: value })
                      }
                      placeholder="Ft"
                      inputMode="numeric"
                      aria-invalid={item.quotedPrice === undefined}
                    />
                  </PilotFormField>
                  <PilotFormField
                    label="Beszerzési egységár (nem kötelező)"
                    htmlFor={`megkereses-beszerzesi-ar-${item.row.key}`}
                    error={
                      item.purchasePrice === undefined
                        ? "Egész forint összeget írj, például 14 000."
                        : undefined
                    }
                  >
                    <PilotInput
                      id={`megkereses-beszerzesi-ar-${item.row.key}`}
                      value={item.row.purchase}
                      onChange={(value) =>
                        updateRow(item.row.key, { purchase: value })
                      }
                      placeholder="Ft"
                      inputMode="numeric"
                      aria-invalid={item.purchasePrice === undefined}
                    />
                  </PilotFormField>
                </div>
                <SourcingPhotoPicker
                  label={`${index + 1}. tétel képei`}
                  files={item.row.photos}
                  max={DOCUMENT_UPLOAD_LIMITS.files}
                  maxBytes={DOCUMENT_UPLOAD_LIMITS.fileSizeBytes}
                  disabled={busy}
                  onChange={(photos) => updateRow(item.row.key, { photos })}
                />
              </div>
            ))}
            {rows.length < MAX_ITEMS ? (
              <div>
                <PilotButton variant="secondary" onClick={addRow}>
                  + Tétel hozzáadása
                </PilotButton>
              </div>
            ) : null}
          </fieldset>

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

          {error ? (
            <Alert
              variant="danger"
              title="A mentés nem sikerült"
              description={error}
            />
          ) : null}
          {photoProblem ? (
            <Alert
              variant="danger"
              title={`A megkeresés elmentve (${photoProblem.name}), de nem minden kép töltődött fel`}
            >
              <ul className="list-disc pl-5">
                {photoProblem.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <Link
                href={`${SOURCING_LIST_PATH}/${photoProblem.requestId}`}
                className="mt-2 inline-block font-semibold underline"
              >
                A képeket a megkeresés lapján pótolhatod
              </Link>
            </Alert>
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
