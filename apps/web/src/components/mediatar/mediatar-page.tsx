"use client";
import Link from "next/link";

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
  formatMediaTagTerms,
  hasPermission,
  PERMISSIONS,
  type MediaCollectionView,
  type MediaLibraryAsset,
  type MediaLibrarySearchResult,
  type MediaLibraryStatus,
  type MediaTagVocabulary,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaCollectionEditor } from "./media-collection-editor";
import { MediaCollectionShareDialog } from "./media-collection-share-dialog";
import { MediaCollectionPanel } from "./media-collection-panel";
import { MediaCollectionsBar } from "./media-collections-bar";
import { collectionErrorMessage, ruleText } from "./media-collections-format";
import { useMediaCollections } from "./use-media-collections";
import { MediaTaggingStatus } from "./media-tagging-status";
import { MediaUploadPanel } from "./media-upload-panel";
import { MediaAssetLinks } from "./media-asset-links";
import { MediaImage } from "./media-image";
import { MediaTagExpressionEditor } from "./media-tag-expression-editor";
import { parseTagList } from "./media-tags-format";
import { MediaAlbumShareDialog } from "./media-album-share-dialog";
import { MediaDownloadPanel } from "./media-download-panel";
import { MediaSharePanel } from "./media-share-panel";
import { MediaTagsPanel } from "./media-tags-panel";
import { useMediaAlbums } from "./use-media-albums";
import {
  urlChoice,
  urlPage,
  useUrlQuery,
} from "@/lib/navigation/use-url-query";
import {
  MEDIA_PAGE_SIZE,
  MEDIA_SORT_CHOICES,
  MEDIA_TYPE_CHOICES,
  OWN_PICTURES,
  effectiveAlbum,
  formatDuration,
  formatFileSize,
  formatTaken,
  hasMediaFilters,
  isFreshUpload,
  mediaErrorMessage,
  mediaSearchParams,
  type MediaFilters,
} from "./mediatar-format";

export const MEDIATAR_PATH = "/mediatar";

const TYPE_VALUES = MEDIA_TYPE_CHOICES.map((choice) => choice.value);
const SORT_VALUES = MEDIA_SORT_CHOICES.map((choice) => choice.value);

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
  // a címkézés (hozzáadás, elutasítás, törlés) a saját jogát kéri; az olvasás a mediatar.view
  // a megosztás a saját, szűk jogát kéri (OWNER és ADMIN): a link címe a titok, amely kinyitja a képet
  const canShare = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_SHARE),
  );
  const canTag = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_TAG),
  );
  // a feltöltés a saját jogát kéri (56d7a410), és csak ott látszik, ahol a szerveren be van állítva a feltöltési kulcs és album
  const canUpload = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_UPLOAD),
  );
  // a kapcsoláshoz a termék kezelésének joga is kell (az API is ezt kéri)
  const canManageProducts = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );

  const { params, update } = useUrlQuery();
  const applied: MediaFilters = useMemo(
    () => ({
      text: params.get("q") ?? "",
      type: urlChoice(params, "type", TYPE_VALUES, ""),
      takenAfter: params.get("from") ?? "",
      takenBefore: params.get("to") ?? "",
      city: params.get("city") ?? "",
      album: params.get("album") ?? "",
      // a régi, egycímkés cím (`tag=`) is olvasható: az egy címkéből álló lista
      tags: params.get("tags") ?? params.get("tag") ?? "",
      match: params.get("match") === "any" ? "any" : "all",
      sort: urlChoice(params, "sort", SORT_VALUES, ""),
    }),
    [params],
  );
  const page = urlPage(params);
  // a gyűjtemény (b4058c7e) az URL-ben él: ha van, a lista az ő képeit mutatja, a szűrők nem látszanak
  const collectionId = params.get("collection") ?? "";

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
  // az album megosztása (a mediatar.share jogúnak): a képtől független, az album-választóval
  const [sharingAlbum, setSharingAlbum] = useState(false);
  // a gyűjtemény szerkesztője: új (`"new"`), egy meglévő, vagy zárva
  const [editing, setEditing] = useState<MediaCollectionView | "new" | null>(
    null,
  );
  // a gyűjtemény megosztása linkkel (93949ded; a mediatar.share jogúnak)
  const [sharingCollection, setSharingCollection] =
    useState<MediaCollectionView | null>(null);
  const [uploadEnabled, setUploadEnabled] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  // once opened, the panel stays mounted: hiding it must not stop the pictures still going up
  const [uploadMounted, setUploadMounted] = useState(false);
  // A címkék kapcsolója: a szerver szótár-végpontjának léte. Amíg nincs (404) vagy nem válaszol, a képernyő semmit nem mutat belőlük.
  const [vocabulary, setVocabulary] = useState<MediaTagVocabulary | null>(null);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    mediatarApi
      .status(token, controller.signal)
      .then(setStatus)
      .catch(() => setStatus(null));
    return () => controller.abort();
  }, [canView, token]);

  useEffect(() => {
    if (!canView || !canUpload) return;
    const controller = new AbortController();
    mediatarApi
      .uploadStatus(token, controller.signal)
      .then((upload) => setUploadEnabled(upload.enabled))
      .catch(() => setUploadEnabled(false));
    return () => controller.abort();
  }, [canView, canUpload, token]);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    mediatarApi
      .tagVocabulary(token, controller.signal)
      .then(setVocabulary)
      .catch(() => setVocabulary(null));
    return () => controller.abort();
  }, [canView, token]);

  // Az albumok a szűrő választójához és az alapértelmezett albumhoz: a keresés megvárja őket, ha a címben nincs album (lásd effectiveAlbum).
  const { albums, ready: albumsReady } = useMediaAlbums(token, canView);

  const {
    collections,
    ready: collectionsReady,
    reload: reloadCollections,
  } = useMediaCollections(token, canView);
  const selectedCollection =
    collections.find((item) => item.id === collectionId) ?? null;

  const tagTerms = parseTagList(applied.tags);
  const tagActive = tagTerms.length > 0;
  // a címkével az album csak akkor megy, ha ki van választva (a "bármelyik" az egész könyvtár); címke nélkül a választott album, vagy az alapértelmezett
  const album = tagActive
    ? applied.album === OWN_PICTURES
      ? ""
      : applied.album
    : effectiveAlbum(applied.album, albums);
  const searchReady =
    collectionId !== "" || tagActive || applied.album !== "" || albumsReady;
  const query = useMemo(
    () => mediaSearchParams({ ...applied, album }, page),
    [applied, album, page],
  );
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView || !searchReady) return;
      setLoading(true);
      setError(null);
      try {
        setData(
          collectionId
            ? await mediatarApi.collectionAssets(
                token,
                collectionId,
                new URLSearchParams({
                  page: String(page),
                  size: String(MEDIA_PAGE_SIZE),
                  ...(applied.sort ? { sort: applied.sort } : {}),
                }),
                signal,
              )
            : await mediatarApi.search(token, query, signal),
        );
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            collectionId && cause instanceof ApiError
              ? collectionErrorMessage(cause.status, cause.code)
              : mediaErrorMessage(errorCode(cause)),
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [applied.sort, canView, collectionId, page, query, searchReady, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // LAPOZÁS A NAGY ELŐNÉZETBŐL (5fe0bd74): a szűrt találatok sorrendjében; a lap szélén a szomszéd lap töltődik be, és onnan
  // az első (előre) vagy az utolsó (vissza) kép nyílik meg
  const [pendingPick, setPendingPick] = useState<{
    page: number;
    which: "first" | "last";
  } | null>(null);
  useEffect(() => {
    if (!pendingPick || loading || !data || data.page !== pendingPick.page)
      return;
    const pick =
      pendingPick.which === "first" ? data.items[0] : data.items.at(-1);
    setPendingPick(null);
    if (pick) setSelected(pick);
  }, [pendingPick, loading, data]);
  const items = data?.items ?? [];
  const selectedIndex = selected
    ? items.findIndex((item) => item.id === selected.id)
    : -1;
  const goPrevious =
    selectedIndex > 0
      ? () => setSelected(items[selectedIndex - 1]!)
      : selectedIndex === 0 && page > 1
        ? () => {
            setPendingPick({ page: page - 1, which: "last" });
            update({ page: String(page - 1) });
          }
        : undefined;
  const goNext =
    selectedIndex >= 0 && selectedIndex < items.length - 1
      ? () => setSelected(items[selectedIndex + 1]!)
      : selectedIndex === items.length - 1 && data?.nextPage
        ? () => {
            setPendingPick({ page: data.nextPage!, which: "first" });
            update({ page: String(data.nextPage) });
          }
        : undefined;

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
      album: null,
      tags: null,
      tag: null,
      match: null,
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
        actions={
          <div className="flex flex-wrap gap-2">
            {/* the recordings' teleprompter (os-sugo-hangkovetes): the same right as this page */}
            <Link href="/sugo">
              <PilotButton variant="secondary">Súgó</PilotButton>
            </Link>
            {canShare ? (
              <PilotButton
                variant="secondary"
                onClick={() => setSharingAlbum(true)}
              >
                Album megosztása
              </PilotButton>
            ) : null}
            {canUpload && uploadEnabled ? (
              <PilotButton
                variant={uploadOpen ? "primary" : "secondary"}
                aria-expanded={uploadOpen}
                onClick={() => {
                  setUploadMounted(true);
                  setUploadOpen((open) => !open);
                }}
              >
                Képek feltöltése
              </PilotButton>
            ) : null}
          </div>
        }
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

      {/* the upload into the library's upload album (56d7a410): hidden, not unmounted, when closed, so the uploads go on */}
      {canUpload && uploadEnabled && uploadMounted ? (
        <div hidden={!uploadOpen}>
          <MediaUploadPanel token={token} />
        </div>
      ) : null}

      {/* the AI tagging's state (mediatar-cimkezes-allapot): closed, its summary line shows today's calls and what is left */}
      <MediaTaggingStatus token={token} />

      {/* the collections (b4058c7e): virtual folders made of tags, with a hand override */}
      <MediaCollectionsBar
        collections={collections}
        selectedId={collectionId}
        canCreate={canTag && vocabulary !== null}
        onSelect={(id) => update({ collection: id || null, page: null })}
        onCreate={() => setEditing("new")}
      />

      {collectionId ? (
        <section
          aria-label="A gyűjtemény"
          className="space-y-1 rounded-2xl border border-pilot-grey-200 bg-white p-5"
        >
          {selectedCollection ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h2 className="text-base font-semibold text-pilot-grey-900">
                  {selectedCollection.name}
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <PilotSelect
                    chevron
                    aria-label="Rendezés"
                    value={applied.sort ?? ""}
                    onChange={(value) =>
                      update({ sort: value || null, page: null })
                    }
                    className="min-w-[170px] [&_select]:h-10"
                  >
                    {MEDIA_SORT_CHOICES.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </PilotSelect>
                  {canShare ? (
                    <PilotButton
                      variant="secondary"
                      onClick={() => setSharingCollection(selectedCollection)}
                    >
                      Megosztás linkkel
                    </PilotButton>
                  ) : null}
                  {canTag && vocabulary ? (
                    <PilotButton
                      variant="secondary"
                      onClick={() => setEditing(selectedCollection)}
                    >
                      Szerkesztés
                    </PilotButton>
                  ) : null}
                </div>
              </div>
              {selectedCollection.description ? (
                <p className="text-sm text-pilot-grey-700">
                  {selectedCollection.description}
                </p>
              ) : null}
              <p className="text-sm text-pilot-grey-600">
                Szabály: {ruleText(selectedCollection.expression, vocabulary)}
                {selectedCollection.included || selectedCollection.excluded
                  ? `. Kézzel betett: ${selectedCollection.included}, kézzel kivett: ${selectedCollection.excluded}.`
                  : "."}
              </p>
            </>
          ) : collectionsReady ? (
            <p className="text-sm text-pilot-grey-600">
              Ez a gyűjtemény már nincs meg. Válassz másikat, vagy menj vissza
              az összes képhez.
            </p>
          ) : (
            <Skeleton className="h-10" />
          )}
        </section>
      ) : (
        <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <div className="flex flex-wrap items-center gap-3">
            {tagActive ? (
              <p className="min-w-[240px] flex-[2_1_320px] text-sm text-pilot-grey-600">
                A címke-szűrő a szöveggel, a fajtával, a dátummal és a várossal
                nem kombinálható; az albummal igen.
              </p>
            ) : (
              <>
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
                  onChange={(value) =>
                    update({ type: value || null, page: null })
                  }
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
                    onChange={(value) =>
                      update({ from: value || null, page: null })
                    }
                    placeholder="Ettől: ÉÉÉÉ. HH. NN."
                  />
                </div>
                <div className="min-w-[150px] flex-[1_1_160px]">
                  <PilotDateField
                    aria-label="Eddig a napig"
                    value={applied.takenBefore}
                    onChange={(value) =>
                      update({ to: value || null, page: null })
                    }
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
              </>
            )}
            {albums.length ? (
              <PilotSelect
                chevron
                aria-label="Album"
                value={album}
                onChange={(value) =>
                  update({ album: value || null, page: null })
                }
                className="min-w-[170px] flex-[1_1_190px] [&_select]:h-10"
              >
                {tagActive ? <option value="">Album: bármelyik</option> : null}
                {albums.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.assetCount})
                  </option>
                ))}
                {tagActive ? null : (
                  <option value={OWN_PICTURES}>
                    Saját képek (albumon kívül)
                  </option>
                )}
                {album &&
                album !== OWN_PICTURES &&
                !albums.some((item) => item.id === album) ? (
                  <option value={album}>Album (már nem található)</option>
                ) : null}
              </PilotSelect>
            ) : null}
            {vocabulary ? (
              <div className="min-w-[240px] flex-[1_1_260px]">
                {/* the one tag chooser of the search and the collections (murena's, 68944): its value is the shared MediaTagExpression */}
                <MediaTagExpressionEditor
                  vocabulary={vocabulary}
                  value={{ match: applied.match ?? "all", terms: tagTerms }}
                  onChange={(next) => {
                    const added = next.terms.length > tagTerms.length;
                    const tags = formatMediaTagTerms(next.terms);
                    if (added) {
                      // adding a tag clears the text, type, date and city (they do not combine with it); the album stays: the tag searches
                      // inside what the screen showed (the own pictures are no album: then the whole library)
                      setText("");
                      setCity("");
                    }
                    update({
                      tags: tags || null,
                      tag: null,
                      // a match without tags is refused by the server (400): the last tag taken off takes the match with it
                      match: tags && next.match === "any" ? "any" : null,
                      ...(added
                        ? {
                            q: null,
                            type: null,
                            from: null,
                            to: null,
                            city: null,
                            album:
                              album && album !== OWN_PICTURES ? album : null,
                          }
                        : {}),
                      page: null,
                    });
                  }}
                />
              </div>
            ) : null}
            {/* a smart szöveges keresés a saját (jelentés szerinti) sorrendjében jön: ott a szerver nem fogad rendezést (5fe0bd74) */}
            {status?.smartSearch && !tagActive && applied.text.trim() ? null : (
              <PilotSelect
                chevron
                aria-label="Rendezés"
                value={applied.sort ?? ""}
                onChange={(value) =>
                  update({ sort: value || null, page: null })
                }
                className="min-w-[170px] flex-[1_1_190px] [&_select]:h-10"
              >
                {MEDIA_SORT_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </PilotSelect>
            )}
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
      )}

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
                      fresh={isFreshUpload(asset.fileName)}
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
                {data.total.toLocaleString("hu-HU")}{" "}
                {collectionId ? "kép" : "találat"}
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
              {data.page > 1
                ? "Ezen az oldalon nincs találat"
                : collectionId
                  ? "Ebben a gyűjteményben nincs kép"
                  : filtered || (album && album !== OWN_PICTURES)
                    ? "Nincs találat"
                    : albums.length
                      ? "A saját képek között nincs találat"
                      : "A fotótár üres"}
            </p>
            {data.page === 1 &&
            !collectionId &&
            album === OWN_PICTURES &&
            albums.length ? (
              <p className="text-sm text-pilot-grey-500">
                A könyvtár képei albumokban vannak: válassz egy albumot a
                szűrősávban.
              </p>
            ) : null}
            {data.page > 1 ? (
              // a page past the end (a page number left in the address): the earlier pages have results, so say that and offer the first
              <PilotButton
                variant="secondary"
                onClick={() => update({ page: null })}
              >
                Vissza az első oldalra
              </PilotButton>
            ) : filtered && !collectionId ? (
              <PilotButton variant="secondary" onClick={clearFilters}>
                Szűrők törlése
              </PilotButton>
            ) : null}
          </section>
        )
      ) : null}

      {sharingAlbum ? (
        <MediaAlbumShareDialog
          token={token}
          onClose={() => setSharingAlbum(false)}
        />
      ) : null}

      {selected ? (
        <MediaDetail
          token={token}
          asset={selected}
          canManage={canManageProducts}
          vocabulary={vocabulary}
          canTag={canTag}
          canShare={canShare}
          onCollectionsChanged={() => {
            reloadCollections();
            // a kézi jelölés a nyitott gyűjtemény listáját is mozdítja
            if (collectionId) void load();
          }}
          onClose={() => setSelected(null)}
          onPrevious={goPrevious}
          onNext={goNext}
        />
      ) : null}

      {sharingCollection ? (
        <MediaCollectionShareDialog
          token={token}
          collection={sharingCollection}
          onClose={() => setSharingCollection(null)}
        />
      ) : null}

      {editing && vocabulary ? (
        <MediaCollectionEditor
          token={token}
          vocabulary={vocabulary}
          collection={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            reloadCollections();
            update({ collection: saved.id, page: null });
          }}
          onRemoved={(id) => {
            setEditing(null);
            reloadCollections();
            if (id === collectionId) update({ collection: null, page: null });
          }}
        />
      ) : null}
    </PilotThemeRoot>
  );
}

/** Egy kép megnyitva: nagyobb előnézet és az adatai. Esc és a háttér zár; a fájl az Immichben marad. */
function MediaDetail({
  token,
  asset,
  canManage,
  vocabulary,
  canTag,
  canShare,
  onCollectionsChanged,
  onClose,
  onPrevious,
  onNext,
}: {
  token: string;
  asset: MediaLibraryAsset;
  canManage: boolean;
  vocabulary: MediaTagVocabulary | null;
  canTag: boolean;
  canShare: boolean;
  onCollectionsChanged: () => void;
  onClose: () => void;
  /** Az előző és a következő kép a szűrt találatok sorrendjében; hiányzik, ha nincs ilyen. */
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // a question opened over this dialog (detaching a link) answers its own keys: only the topmost dialog acts
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      if (event.key === "Escape") onClose();
      // the arrows page the pictures, except while typing (a tag field, a note)
      // the target can be the document itself (no element was focused), which has no closest()
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft" && onPrevious) {
        event.preventDefault();
        onPrevious();
      } else if (event.key === "ArrowRight" && onNext) {
        event.preventDefault();
        onNext();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, onPrevious, onNext]);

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
            fresh={isFreshUpload(asset.fileName)}
            className="max-h-[70vh] w-full rounded-lg object-contain"
          />
        </div>
        <div className="min-w-[240px] flex-[1_1_0%] space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-base font-semibold text-pilot-grey-900">
              {asset.type === "VIDEO" ? "Videó" : "Fotó"}
            </h2>
            <div className="ml-auto flex gap-1">
              <button
                type="button"
                onClick={onPrevious}
                disabled={!onPrevious}
                aria-label="Előző kép"
                className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100 disabled:cursor-default disabled:opacity-40"
              >
                <Icon name="chevron-left" size={18} />
              </button>
              <button
                type="button"
                onClick={onNext}
                disabled={!onNext}
                aria-label="Következő kép"
                className="cursor-pointer rounded-md p-1 text-pilot-grey-600 hover:bg-pilot-grey-100 disabled:cursor-default disabled:opacity-40"
              >
                <Icon name="chevron-left" size={18} className="rotate-180" />
              </button>
            </div>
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
          <MediaDownloadPanel
            token={token}
            assetId={asset.id}
            assetType={asset.type}
            canShare={canShare}
            checkFace={vocabulary !== null}
          />
          {vocabulary ? (
            <MediaTagsPanel
              token={token}
              assetId={asset.id}
              vocabulary={vocabulary}
              canTag={canTag}
            />
          ) : null}
          {vocabulary ? (
            <MediaCollectionPanel
              token={token}
              assetId={asset.id}
              canTag={canTag}
              onChanged={onCollectionsChanged}
            />
          ) : null}
          {canShare ? (
            <MediaSharePanel token={token} assetId={asset.id} />
          ) : null}
          <MediaAssetLinks
            token={token}
            assetId={asset.id}
            canManage={canManage}
          />
        </div>
      </div>
    </div>
  );
}
