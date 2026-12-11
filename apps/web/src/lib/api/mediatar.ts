import type {
  MediaAssetCollectionView,
  MediaAssetProjectView,
  MediaProjectAssetPage,
  MediaProjectCreateInput,
  MediaProjectCreateResult,
  MediaProjectList,
  MediaProjectNasFolder,
  MediaProjectUpdateInput,
  MediaProjectView,
  MediaCollectionCreateInput,
  MediaCollectionShareInput,
  MediaCollectionMemberMode,
  MediaCollectionUpdateInput,
  MediaCollectionView,
  MediaDownloadLogResponse,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
  MediaLinkCreateInput,
  MediaLinkSubjectType,
  MediaLibraryAlbum,
  MediaLinkView,
  MediaShareCreateInput,
  MediaShareLinkView,
  MediaShareLogActor,
  MediaShareLogPage,
  MediaTagAddInput,
  MediaTaggingBatchSummary,
  MediaTaggingAlbumSetInput,
  MediaTaggingAlbumSetting,
  MediaTaggingAlbumsResponse,
  MediaTaggingProgress,
  MediaTaggingUsageToday,
  MediaTagView,
  MediaTagVocabulary,
  MediaUploadResult,
  MediaVideoUploadStatus,
  MediaVideoUploadView,
  MediaUploadStatus,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";

/**
 * A letöltött fájl neve a `Content-Disposition` fejlécből: a `filename*` (RFC 5987, UTF-8) a pontos, az ASCII `filename` a tartalék; ha egyik sincs,
 * vagy a kódolás hibás, `kep`. Sosem ad vissza útvonalat: a szerver is megtisztítja, de a mentés neve itt sem lehet `../`.
 */
export function downloadFileNameOf(header: string | null): string {
  const pick = (raw: string | undefined): string | null => {
    if (!raw) return null;
    const cleaned = raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, "_")
      .replace(/^\.+/, "")
      .trim();
    return cleaned || null;
  };
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "")?.[1];
  if (extended) {
    try {
      const name = pick(decodeURIComponent(extended));
      if (name) return name;
    } catch {
      // a broken encoding: fall back to the ASCII name
    }
  }
  return pick(/filename="([^"]*)"/i.exec(header ?? "")?.[1]) ?? "kep";
}

/**
 * A MEDIATÁR (os-mediatar-menu, 2. szelet). A címek kiírva állnak, nem helperrel összerakva: a repó útvonal-mérője
 * (`mobile-api-routes.spec.ts`) a kliens-fájlokból olvassa ki őket. A képek bájtjai nem JSON-ként jönnek: a fejléces
 * hitelesítéssel töltjük be őket, és a hívó blob-címet készít belőlük (egy `<img src>` nem tud fejlécet küldeni).
 */
export const mediatarApi = {
  status(token: string, signal?: AbortSignal) {
    return apiRequest<MediaLibraryStatus>("/mediatar/status", token, {
      signal,
    });
  },
  /** Is the upload into the library on here (its own key and album are set). */
  uploadStatus(token: string, signal?: AbortSignal) {
    return apiRequest<MediaUploadStatus>("/mediatar/upload", token, {
      signal,
    });
  },
  /** One picture into the library's upload album; the server checks and cleans it first. */
  upload(token: string, file: File, signal?: AbortSignal) {
    const form = new FormData();
    form.append("lastModified", String(file.lastModified));
    form.append("file", file);
    return apiRequest<MediaUploadResult>("/mediatar/upload", token, {
      method: "POST",
      body: form,
      signal,
    });
  },
  /** Is the VIDEO upload on here, and the running upload of this person (the screen resumes it). */
  videoStatus(token: string, signal?: AbortSignal) {
    return apiRequest<MediaVideoUploadStatus>("/mediatar/upload/video", token, {
      signal,
    });
  },
  /** A video upload is reserved (its size and kind); the chunks come next. */
  videoInit(
    token: string,
    input: { sizeBytes: number; extension: string; lastModified?: string },
    signal?: AbortSignal,
  ) {
    return apiRequest<MediaVideoUploadView>("/mediatar/upload/video", token, {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });
  },
  /** The state and the chunk numbers the server holds: where a resume starts. */
  videoGet(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<MediaVideoUploadView>(
      `/mediatar/upload/video/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  /** ONE chunk, raw bytes (not JSON, not a form): the same chunk twice is harmless. */
  videoPutChunk(
    token: string,
    id: string,
    n: number,
    chunk: Blob,
    signal?: AbortSignal,
  ) {
    return apiRequest<void>(
      `/mediatar/upload/video/${encodeURIComponent(id)}/chunks/${n}`,
      token,
      {
        method: "PUT",
        body: chunk,
        headers: { "Content-Type": "application/octet-stream" },
        signal,
      },
    );
  },
  /** All chunks are up: the server puts them together, cleans and sends them on (the answer is 202, poll `videoGet`). */
  videoComplete(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<MediaVideoUploadView>(
      `/mediatar/upload/video/${encodeURIComponent(id)}/complete`,
      token,
      { method: "POST", signal },
    );
  },
  videoAbort(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<MediaVideoUploadView>(
      `/mediatar/upload/video/${encodeURIComponent(id)}`,
      token,
      { method: "DELETE", signal },
    );
  },
  search(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<MediaLibrarySearchResult>(
      `/mediatar/search?${query}`,
      token,
      { signal },
    );
  },
  /** A rekord képei (a termék kapcsolt képei), legújabb elöl. */
  links(
    token: string,
    subjectType: MediaLinkSubjectType,
    subjectId: string,
    signal?: AbortSignal,
  ) {
    const query = new URLSearchParams({ subjectType, subjectId });
    return apiRequest<MediaLinkView[]>(`/mediatar/links?${query}`, token, {
      signal,
    });
  },
  /** Egy kép kapcsolatai: hova van már kapcsolva. */
  assetLinks(token: string, assetId: string, signal?: AbortSignal) {
    return apiRequest<MediaLinkView[]>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/links`,
      token,
      { signal },
    );
  },
  createLink(token: string, input: MediaLinkCreateInput) {
    return apiRequest<{ link: MediaLinkView; created: boolean }>(
      "/mediatar/links",
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  removeLink(token: string, linkId: string) {
    return apiRequest<{ ok: true }>(
      `/mediatar/links/${encodeURIComponent(linkId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /**
   * Egy KAPCSOLT kép bélyegképe a kapcsolaton át: a szerviz-kapcsolat képét a mediatar.view nélküli szervizes is látja (a könyvtár nem
   * nyílik meg neki). Csak a kis kép; a nagy előnézet a könyvtáré.
   */
  async linkThumbnail(
    token: string,
    linkId: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/links/${encodeURIComponent(linkId)}/thumbnail?size=thumbnail`,
      {
        credentials: "same-origin",
        headers: apiAuthHeaders(token),
        signal,
      },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  /** A fotótár albumai az album-választóhoz (a legutóbb változott elöl). */
  albums(token: string, signal?: AbortSignal) {
    return apiRequest<MediaLibraryAlbum[]>("/mediatar/albums", token, {
      signal,
    });
  },
  /** A mi ALBUM-linkjeink (a kép linkjei nem): a címük a titok, ezért csak a mediatar.share jogú kapja. */
  albumShares(token: string, signal?: AbortSignal) {
    return apiRequest<MediaShareLinkView[]>(
      "/mediatar/shares?kind=ALBUM",
      token,
      { signal },
    );
  },
  /** A mi megosztási linkjeink (egy képé, vagy mind): a címük a titok, ezért csak a mediatar.share jogú kapja. */
  shares(token: string, assetId?: string, signal?: AbortSignal) {
    const query = assetId ? `?assetId=${encodeURIComponent(assetId)}` : "";
    return apiRequest<MediaShareLinkView[]>(`/mediatar/shares${query}`, token, {
      signal,
    });
  },
  createShare(token: string, input: MediaShareCreateInput) {
    return apiRequest<MediaShareLinkView>("/mediatar/shares", token, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  /** Visszavonás: a sor megmarad (a napló), csak az állapota változik. */
  revokeShare(token: string, shareId: string) {
    return apiRequest<MediaShareLinkView>(
      `/mediatar/shares/${encodeURIComponent(shareId)}/revoke`,
      token,
      { method: "POST" },
    );
  },
  /** A mai (budapesti nap) fizetős címkéző hívások és tokenek, a napi kerettel (task mediatar-cimkezes-allapot). */
  taggingUsage(token: string, signal?: AbortSignal) {
    return apiRequest<MediaTaggingUsageToday>(
      "/mediatar/tagging/usage",
      token,
      {
        signal,
      },
    );
  },
  /** Az ütemezett címkéző körök, a legújabb elöl (30). */
  taggingBatches(token: string, signal?: AbortSignal) {
    return apiRequest<MediaTaggingBatchSummary[]>(
      "/mediatar/tagging/batches",
      token,
      { signal },
    );
  },
  /** A képtár albumai a címkézés kapcsolójával (task os-mediatar-cimkezes-albumok): mediatar.tag joggal olvasható. */
  taggingAlbums(token: string, signal?: AbortSignal) {
    return apiRequest<MediaTaggingAlbumsResponse>(
      "/mediatar/tagging/albums",
      token,
      { signal },
    );
  },
  /** Egy album címkézésének be- vagy kikapcsolása, indokkal (settings.manage); a szerver naplózza, ki, mikor és miért. */
  setTaggingAlbum(
    token: string,
    albumId: string,
    input: MediaTaggingAlbumSetInput,
  ) {
    return apiRequest<MediaTaggingAlbumSetting>(
      `/mediatar/tagging/albums/${encodeURIComponent(albumId)}`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /** Hol tart az album: a képei száma, a feldolgozottak, a becsült maradék. */
  taggingProgress(token: string, signal?: AbortSignal) {
    return apiRequest<MediaTaggingProgress>(
      "/mediatar/tagging/progress",
      token,
      { signal },
    );
  },
  /** A zárt címke-szótárak, magyar címkékkel. Ha a szerveren még nincs (404), a képernyő nem mutat címkét. */
  tagVocabulary(token: string, signal?: AbortSignal) {
    return apiRequest<MediaTagVocabulary>("/mediatar/tag-vocabulary", token, {
      signal,
    });
  },
  /** Egy kép címkéi, az elutasítottak is (rejected: true). */
  assetTags(token: string, assetId: string, signal?: AbortSignal) {
    return apiRequest<MediaTagView[]>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/tags`,
      token,
      { signal },
    );
  },
  /** Kézi címke. Ha már van ugyanilyen kézi címke, azt adja vissza (created: false). A válasz {tag, created}. */
  addTag(token: string, assetId: string, input: MediaTagAddInput) {
    return apiRequest<{ tag: MediaTagView; created: boolean }>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/tags`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** Egy AI-címke elutasítása (visszaállítható, a sor megmarad). */
  rejectTag(token: string, assetId: string, tagId: string) {
    return apiRequest<MediaTagView>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/tags/${encodeURIComponent(tagId)}/reject`,
      token,
      { method: "POST" },
    );
  },
  restoreTag(token: string, assetId: string, tagId: string) {
    return apiRequest<MediaTagView>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/tags/${encodeURIComponent(tagId)}/restore`,
      token,
      { method: "POST" },
    );
  },
  /** Csak kézi címke törlése (AI-címkére a szerver 400-at ad: azt elutasítani kell). */
  removeTag(token: string, assetId: string, tagId: string) {
    return apiRequest<{ ok: true }>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/tags/${encodeURIComponent(tagId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /** A megosztások naplója (mediatar-megosztas-naplo): szűrve és lapozva, a link címe nélkül. */
  shareLog(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<MediaShareLogPage>(
      `/mediatar/share-log?${query}`,
      token,
      {
        signal,
      },
    );
  },
  /** Akik a naplóban létrehozóként vagy visszavonóként szerepelnek: a szűrő választéka. */
  shareLogActors(token: string, signal?: AbortSignal) {
    return apiRequest<MediaShareLogActor[]>(
      "/mediatar/share-log/actors",
      token,
      {
        signal,
      },
    );
  },
  /**
   * A VIDEÓ LEJÁTSZÁSI CÍME (task os-mediatar-video-lejatszas): a `<video>` elem ezt kéri, a böngésző saját Range-kéréseivel (tekerés,
   * iPhone Safari is). A kérést élesben a munkamenet sütije hitelesíti (egy `<video src>` nem tud fejlécet küldeni).
   */
  videoUrl(assetId: string): string {
    return `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/video`;
  },
  /**
   * Lejátszható-e a videó most: két bájtot kér a lejátszási címről, és a törzset rögtön eldobja. `ready` (206/200), `not_transcoded` (409:
   * a fotótárnak még nincs böngészőben lejátszható változata), minden más `failed`.
   */
  async videoAvailability(
    token: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<"ready" | "not_transcoded" | "failed"> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/video`,
      {
        credentials: "same-origin",
        headers: { ...apiAuthHeaders(token), Range: "bytes=0-1" },
        signal,
      },
    );
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return "ready";
    return response.status === 409 ? "not_transcoded" : "failed";
  },
  /**
   * A kép letöltése eredeti méretben (39bb3232): a TISZTÍTOTT másolat (a helyadat, a készülék, a szerző és a szabad szöveg kikerül belőle, a
   * mediatar.view jog) vagy az eredeti metaadattal (a szűk jog: mediatar.view és mediatar.share). A bájtokat a hitelesítéssel
   * töltjük be, és a hívó menti el; egy elutasítás (pl. a kép nem tisztítható biztosan) a szerver magyar mondatával jön.
   */
  async download(
    token: string,
    assetId: string,
    variant: "CLEANED" | "ORIGINAL",
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; fileName: string }> {
    return variant === "ORIGINAL"
      ? mediatarApi.downloadOriginal(token, assetId, signal)
      : mediatarApi.downloadCleaned(token, assetId, signal);
  },
  /** A tisztított másolat (mediatar.view). Egy útvonal, egy kiírt cím: az útvonal-mérő (`mobile-api-routes.spec.ts`) csak így olvassa ki. */
  async downloadCleaned(
    token: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; fileName: string }> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/download`,
      { credentials: "same-origin", headers: apiAuthHeaders(token), signal },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return {
      blob: await response.blob(),
      fileName: downloadFileNameOf(response.headers.get("content-disposition")),
    };
  },
  /** Az eredeti metaadattal (mediatar.view és mediatar.share): külön útvonal, külön kiírt cím. */
  async downloadOriginal(
    token: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; fileName: string }> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/download-original`,
      { credentials: "same-origin", headers: apiAuthHeaders(token), signal },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return {
      blob: await response.blob(),
      fileName: downloadFileNameOf(response.headers.get("content-disposition")),
    };
  },
  /** A letöltések naplója (a szűk jog), legújabb elöl. */
  downloadLog(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<MediaDownloadLogResponse>(
      `/mediatar/downloads?${query.toString()}`,
      token,
      { signal },
    );
  },
  /**
   * A videós projektek (mediatar-projektek-s2), a legújabb elöl; a `rootConfigured` hamis, amíg a NAS gyökere nincs beállítva. Az aktívak, vagy
   * (`archived`) csak az archiváltak (mediatar-projekt-archivalas).
   */
  projects(token: string, archived = false, signal?: AbortSignal) {
    return apiRequest<MediaProjectList>(
      `/mediatar/projects?archived=${archived ? "true" : "false"}`,
      token,
      { signal },
    );
  },
  project(token: string, projectId: string, signal?: AbortSignal) {
    return apiRequest<MediaProjectView>(
      `/mediatar/projects/${encodeURIComponent(projectId)}`,
      token,
      { signal },
    );
  },
  /** 201 és `created: true` az új projektre; 200 és `created: false` a már meglévőre (ugyanaz a cím és hónap). */
  createProject(token: string, input: MediaProjectCreateInput) {
    return apiRequest<MediaProjectCreateResult>("/mediatar/projects", token, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  updateProject(
    token: string,
    projectId: string,
    input: MediaProjectUpdateInput,
  ) {
    return apiRequest<MediaProjectView>(
      `/mediatar/projects/${encodeURIComponent(projectId)}`,
      token,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },
  /** A projekt mappája a NAS-on, ahogy most áll (ac6f3a34): semmit nem ír; `off`, amíg az OS nem ír a NAS-ra. */
  projectNasFolder(token: string, projectId: string, signal?: AbortSignal) {
    return apiRequest<MediaProjectNasFolder>(
      `/mediatar/projects/${encodeURIComponent(projectId)}/nas-folder`,
      token,
      { signal },
    );
  },
  /** Létrehozza a projekt mappájából, ami a NAS-on hiányzik; ami megvan, azt nem érinti. */
  makeProjectNasFolder(token: string, projectId: string) {
    return apiRequest<MediaProjectNasFolder>(
      `/mediatar/projects/${encodeURIComponent(projectId)}/nas-folder`,
      token,
      { method: "POST" },
    );
  },
  /** Egy projekt egyik könyvtári mappájának képei (03_kepek, 08_render, 09_kozzetetel), a legújabb elöl; a `skipped` a kihagyott találatok száma. */
  projectAssets(
    token: string,
    projectId: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ) {
    return apiRequest<MediaProjectAssetPage>(
      `/mediatar/projects/${encodeURIComponent(projectId)}/assets?${query}`,
      token,
      { signal },
    );
  },
  /** Melyik projekthez tartozik egy könyvtári kép a mappája szerint; üres válasz (null), ha egyikhez sem. */
  assetProject(token: string, assetId: string, signal?: AbortSignal) {
    return apiRequest<MediaAssetProjectView | null>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/project`,
      token,
      { signal },
    );
  },
  /** A gyűjtemények (b4058c7e) név szerint, a pontos darabszámmal. */
  collections(token: string, signal?: AbortSignal) {
    return apiRequest<MediaCollectionView[]>("/mediatar/collections", token, {
      signal,
    });
  },
  createCollection(token: string, input: MediaCollectionCreateInput) {
    return apiRequest<MediaCollectionView>("/mediatar/collections", token, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  updateCollection(
    token: string,
    collectionId: string,
    input: MediaCollectionUpdateInput,
  ) {
    return apiRequest<MediaCollectionView>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}`,
      token,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },
  removeCollection(token: string, collectionId: string) {
    return apiRequest<{ ok: true }>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /** Megosztási link egy gyűjteményből (93949ded): a gyűjtemény MOSTANI képeinek pillanatképe; a mediatar.share jog kell hozzá. */
  createCollectionShare(
    token: string,
    collectionId: string,
    input: MediaCollectionShareInput,
  ) {
    return apiRequest<MediaShareLinkView>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}/shares`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** Egy gyűjtemény képei: ugyanaz az alak, mint a keresésé (oldal, találatszám). */
  collectionAssets(
    token: string,
    collectionId: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ) {
    return apiRequest<MediaLibrarySearchResult>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}/assets?${query}`,
      token,
      { signal },
    );
  },
  /** Hol áll EGY kép az összes gyűjteményhez képest (szabály, kézzel betett, kézzel kivett). */
  assetCollections(token: string, assetId: string, signal?: AbortSignal) {
    return apiRequest<MediaAssetCollectionView[]>(
      `/mediatar/assets/${encodeURIComponent(assetId)}/collections`,
      token,
      { signal },
    );
  },
  /** Kézzel betenni vagy kivenni; a válasz a kép új állapota az összes gyűjteményhez képest. */
  setCollectionMember(
    token: string,
    collectionId: string,
    assetId: string,
    mode: MediaCollectionMemberMode,
  ) {
    return apiRequest<MediaAssetCollectionView[]>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}/assets/${encodeURIComponent(assetId)}`,
      token,
      { method: "PUT", body: JSON.stringify({ mode }) },
    );
  },
  /** Vissza a szabályhoz: a kézi sor törlődik. */
  clearCollectionMember(token: string, collectionId: string, assetId: string) {
    return apiRequest<MediaAssetCollectionView[]>(
      `/mediatar/collections/${encodeURIComponent(collectionId)}/assets/${encodeURIComponent(assetId)}`,
      token,
      { method: "DELETE" },
    );
  },
  async thumbnail(
    token: string,
    assetId: string,
    size: MediaLibraryThumbnailSize,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/mediatar/assets/${encodeURIComponent(assetId)}/thumbnail?size=${size}`,
      {
        credentials: "same-origin",
        headers: apiAuthHeaders(token),
        signal,
      },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
};
