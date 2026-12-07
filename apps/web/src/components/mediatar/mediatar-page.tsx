"use client";

import {
  Alert,
  Icon,
  Pagination,
  PilotButton,
  PilotDateField,
  PilotInput,
  PilotPageHeader,
  PilotSelect,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type MediaLibraryAsset,
  type MediaLibrarySearchResult,
  type MediaLibraryStatus,
  type MediaLibraryThumbnailSize,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  urlChoice,
  urlPage,
  useUrlQuery,
} from "@/lib/navigation/use-url-query";
import {
  MEDIA_TYPE_CHOICES,
  formatDuration,
  formatFileSize,
  formatTaken,
  hasMediaFilters,
  mediaErrorMessage,
  mediaSearchParams,
  type MediaFilters,
} from "./mediatar-format";

export const MEDIATAR_PATH = "/mediatar";

const TYPE_VALUES = MEDIA_TYPE_CHOICES.map((choice) => choice.value);

const errorCode = (cause: unknown): string | undefined =>
  cause instanceof ApiError ? cause.code : undefined;

/**
 * A MEDIATÁR (os-mediatar-menu, 2. szelet): a bolt fotó- és videótárának keresése és megnyitása. A fájlok az Immichben (a NAS-on)
 * maradnak, az OS nem másol: a bélyegképet kérésenként az Immichtől hozza az API. A szűrők és a lap az URL-ben állnak, hogy egy
 * kép megnyitásából visszalépve a lista ugyanott legyen.
 */
export function MediatarPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW),
  );

  const { params, update } = useUrlQuery();
  const applied: MediaFilters = useMemo(
    () => ({
      text: params.get("q") ?? "",
      type: urlChoice(params, "type", TYPE_VALUES, ""),
      takenAfter: params.get("from") ?? "",
      takenBefore: params.get("to") ?? "",
      city: params.get("city") ?? "",
    }),
    [params],
  );
  const page = urlPage(params);

  // a két szövegmező késleltetve írja az URL-t; a váltók és a dátumok azonnal
  const [text, setText] = useState(applied.text);
  const [city, setCity] = useState(applied.city);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (
        text.trim() === applied.text.trim() &&
        city.trim() === applied.city.trim()
      )
        return;
      update({ q: text.trim() || null, city: city.trim() || null, page: null });
    }, 300);
    return () => clearTimeout(timer);
  }, [applied.city, applied.text, city, text, update]);

  const [status, setStatus] = useState<MediaLibraryStatus | null>(null);
  const [data, setData] = useState<MediaLibrarySearchResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MediaLibraryAsset | null>(null);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    mediatarApi
      .status(token, controller.signal)
      .then(setStatus)
      .catch(() => setStatus(null));
    return () => controller.abort();
  }, [canView, token]);

  const query = useMemo(
    () => mediaSearchParams(applied, page),
    [applied, page],
  );
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setData(await mediatarApi.search(token, query, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(mediaErrorMessage(errorCode(cause)));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, query, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const filtered = hasMediaFilters(applied);
  const clearFilters = () => {
    setText("");
    setCity("");
    update({
      q: null,
      type: null,
      from: null,
      to: null,
      city: null,
      page: null,
    });
  };
  // the library does not say how many pictures a search has in all, only whether there is a next page: the pager shows the pages known
  // so far (the next one included), and the count says "több mint" until the last page
  const totalPages = data ? Math.max(1, data.nextPage ?? data.page) : 1;

  if (!canView)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotPageHeader title="Mediatár" />
        <Alert variant="danger" title="Nincs jogosultságod a Mediatárhoz" />
      </PilotThemeRoot>
    );

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotPageHeader
        title="Mediatár"
        description="A bolt fotó- és videótára. A fájlok az Immichben maradnak, itt keresheted és nyithatod meg őket."
      />

      {status?.mode === "stub" ? (
        <Alert
          title="Bemutató adatok"
          description="A fotótár kapcsolata még nincs bekötve ezen a környezeten: a képek kitalált mintaképek."
        />
      ) : null}
      {status && status.mode === "live" && !status.ok ? (
        <Alert
          variant="danger"
          title="A fotótár nem válaszol"
          description={mediaErrorMessage(status.errorCode)}
        />
      ) : null}

      <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[240px] flex-[2_1_320px]">
            <PilotInput
              aria-label={
                status?.smartSearch
                  ? "Keresés a képek tartalmában"
                  : "Keresés a fájlnévben"
              }
              value={text}
              onChange={setText}
              leadingIcon={<Icon name="search" size={17} />}
              placeholder={
                status?.smartSearch
                  ? "Keresés a képek tartalmában…"
                  : "Keresés a fájlnévben…"
              }
              className="h-10"
            />
          </div>
          <PilotSelect
            chevron
            aria-label="Fajta"
            value={applied.type}
            onChange={(value) => update({ type: value || null, page: null })}
            className="min-w-[160px] flex-[1_1_170px] [&_select]:h-10"
          >
            {MEDIA_TYPE_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </PilotSelect>
          <div className="min-w-[150px] flex-[1_1_160px]">
            <PilotDateField
              aria-label="Ettől a naptól"
              value={applied.takenAfter}
              onChange={(value) => update({ from: value || null, page: null })}
              placeholder="Ettől: ÉÉÉÉ. HH. NN."
            />
          </div>
          <div className="min-w-[150px] flex-[1_1_160px]">
            <PilotDateField
              aria-label="Eddig a napig"
              value={applied.takenBefore}
              onChange={(value) => update({ to: value || null, page: null })}
              placeholder="Eddig: ÉÉÉÉ. HH. NN."
            />
          </div>
          <div className="min-w-[140px] flex-[1_1_150px]">
            <PilotInput
              aria-label="Város"
              value={city}
              onChange={setCity}
              placeholder="Város"
              className="h-10"
            />
          </div>
          {filtered ? (
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto cursor-pointer whitespace-nowrap text-xs text-pilot-accent-warm-text hover:underline"
            >
              Szűrők törlése
            </button>
          ) : null}
        </div>
      </section>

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
        <div aria-label="Mediatár betöltése" className="space-y-3">
          <Skeleton className="h-64" />
        </div>
      ) : null}

      {data && !error ? (
        data.items.length ? (
          <section className="space-y-4">
            <ul
              aria-label="Találatok"
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6"
            >
              {data.items.map((asset) => (
                <li key={asset.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(asset)}
                    aria-label={`${asset.fileName}, megnyitás`}
                    className="group block w-full cursor-pointer overflow-hidden rounded-xl border border-pilot-grey-200 bg-white text-left hover:border-pilot-grey-400 focus-visible:outline focus-visible:outline-2"
                  >
                    <MediaImage
                      token={token}
                      assetId={asset.id}
                      size="thumbnail"
                      alt=""
                      className="aspect-[4/3] w-full object-cover"
                      badge={
                        asset.type === "VIDEO"
                          ? `▶ ${formatDuration(asset.durationMs)}`.trim()
                          : null
                      }
                    />
                    <div className="px-3 py-2">
                      <div className="truncate text-sm font-medium text-pilot-grey-900">
                        {asset.fileName}
                      </div>
                      <div className="text-xs text-pilot-grey-500">
                        {formatTaken(asset.takenAt)}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-pilot-grey-500">
                {data.totalIsExact ? "" : "több mint "}
                {data.total.toLocaleString("hu-HU")} találat
              </p>
              <Pagination
                position="bottom"
                page={data.page}
                totalPages={totalPages}
                onPageChange={(next) =>
                  update({ page: next > 1 ? String(next) : null })
                }
              />
            </div>
          </section>
        ) : (
          <section className="flex flex-col items-center gap-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-16 text-center">
            <Icon name="search" size={24} className="text-pilot-grey-400" />
            <p className="text-base font-semibold text-pilot-grey-700">
              {filtered ? "Nincs találat" : "A fotótár üres"}
            </p>
            {filtered ? (
              <PilotButton variant="secondary" onClick={clearFilters}>
                Szűrők törlése
              </PilotButton>
            ) : null}
          </section>
        )
      ) : null}

      {selected ? (
        <MediaDetail
          token={token}
          asset={selected}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </PilotThemeRoot>
  );
}

/**
 * EGY KÉP: a tartalmát a lap saját hitelesítésével tölti be blob-címbe (egy `<img src>` nem tud fejlécet küldeni), és csak akkor,
 * amikor a kép a képernyő közelébe ér, hogy egy 48 képes lap ne induljon el 48 kéréssel egyszerre. Ahol nincs
 * IntersectionObserver (teszt), azonnal tölt.
 */
function MediaImage({
  token,
  assetId,
  size,
  alt,
  className,
  badge,
}: {
  token: string;
  assetId: string;
  size: MediaLibraryThumbnailSize;
  alt: string;
  className?: string;
  badge?: string | null;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (near || !box.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    const controller = new AbortController();
    let made: string | null = null;
    // another picture (or size) starts blank: the address of the previous one was revoked by the cleanup, so showing it would be a broken image
    setUrl(null);
    setFailed(false);
    mediatarApi
      .thumbnail(token, assetId, size, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch((cause: unknown) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setFailed(true);
      });
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [assetId, near, size, token]);

  return (
    <div ref={box} className="relative bg-pilot-grey-100">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} className={className} />
      ) : (
        <div
          aria-busy={!failed}
          className={`${className ?? ""} flex items-center justify-center text-xs text-pilot-grey-500 ${failed ? "" : "animate-pulse"}`}
        >
          {failed ? "A kép nem tölthető be" : null}
        </div>
      )}
      {badge ? (
        <span className="absolute bottom-2 left-2 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white">
          {badge}
        </span>
      ) : null}
    </div>
  );
}

/** Egy kép megnyitva: nagyobb előnézet és az adatai. Esc és a háttér zár; a fájl az Immichben marad. */
function MediaDetail({
  token,
  asset,
  onClose,
}: {
  token: string;
  asset: MediaLibraryAsset;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows: [string, string][] = [
    ["Fájlnév", asset.fileName],
    ["Készült", formatTaken(asset.takenAt)],
    [
      "Méret",
      asset.width && asset.height ? `${asset.width} × ${asset.height}` : "",
    ],
    ["Fájlméret", formatFileSize(asset.fileSizeBytes)],
    ["Hossz", formatDuration(asset.durationMs)],
    ["Hely", [asset.city, asset.country].filter(Boolean).join(", ")],
    ["Leírás", asset.description ?? ""],
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={asset.fileName}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-5xl flex-col gap-4 overflow-auto rounded-2xl bg-white p-4 md:flex-row"
      >
        <div className="min-w-0 flex-[2_1_0%]">
          <MediaImage
            token={token}
            assetId={asset.id}
            size="preview"
            alt={asset.description ?? asset.fileName}
            className="max-h-[70vh] w-full rounded-lg object-contain"
          />
        </div>
        <div className="min-w-[240px] flex-[1_1_0%] space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-base font-semibold text-pilot-grey-900">
              {asset.type === "VIDEO" ? "Videó" : "Fotó"}
            </h2>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Bezárás"
              className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100"
            >
              <Icon name="x" size={18} />
            </button>
          </div>
          {asset.isOffline ? (
            <Alert
              variant="danger"
              title="A fájl most nem érhető el az Immichben"
              description="Az Immich felsorolja, de nem találja a lemezen (a NAS megosztása nincs csatolva, vagy a fájlt áthelyezték)."
            />
          ) : null}
          <dl className="space-y-2 text-sm">
            {rows
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-pilot-grey-500">{label}</dt>
                  <dd className="break-words text-pilot-grey-900">{value}</dd>
                </div>
              ))}
          </dl>
        </div>
      </div>
    </div>
  );
}
