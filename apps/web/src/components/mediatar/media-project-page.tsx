"use client";

import {
  Alert,
  PilotButton,
  PilotInput,
  PilotPageHeader,
  PilotSelect,
  Skeleton,
} from "@acropora/ui";
import {
  MEDIA_PROJECT_STATUSES,
  hasPermission,
  PERMISSIONS,
  youtubeVideoId,
  type MediaLibraryAsset,
  type MediaProjectNasFolder,
  type MediaProjectStatus,
  type MediaProjectUpdateInput,
  type MediaTagVocabulary,
  type MediaProjectView,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaDetail } from "./media-detail";
import { MediaProjectAssets } from "./media-project-assets";
import { projectFolderZip } from "./media-project-zip";
import { MEDIATAR_PROJECTS_PATH } from "./media-projects-page";
import {
  NAS_FAILURE_TEXT,
  PROJECT_STATUS_LABELS,
  folderSteps,
  nasMissingText,
  monthLabel,
  projectErrorMessage,
} from "./media-projects-format";

/** A vágólapra másolás: ahol nem elérhető (nem biztonságos oldal, tiltott jog), az érték a mezőben kijelölhető marad. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const formatDay = (iso: string): string =>
  new Date(iso).toLocaleDateString("hu-HU", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

/**
 * EGY VIDEÓPROJEKT LAPJA (mediatar-projektek-s2): a cím és az állapot (kézzel választható), a NAS-út másolható alakban, a mappa kézi létrehozásának
 * lépései és a 11 almappa neve (egy gombbal másolható lista), a kézi „Luca vágása kész” jelölés és a YouTube-videó. AZ OS NEM ÍR A NAS-RA: amíg ez így
 * van, a mappát kézzel kell létrehozni, és ez a lap azt mondja meg, hogyan. A kép-kötés a következő szelet.
 *
 * A NAS-MAPPA (ac6f3a34): ha a szerveren be van kapcsolva a mappa-létrehozás, a lap lekéri, hogyan áll a mappa a NAS-on (semmit nem ír), és ha
 * hiányzik belőle, egy gombbal létrehozza. Ha a NAS nem érhető el vagy elutasít, kimondja, miért, és a kézi lépések meg a zip maradnak.
 */
export function MediaProjectPage({ projectId }: { projectId: string }) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW),
  );
  const [project, setProject] = useState<MediaProjectView | null>(null);
  const [rootConfigured, setRootConfigured] = useState(true);
  // a mappa a NAS-on: null, amíg a válasz nem jött meg (vagy a kérés elbukott: akkor a lap úgy beszél, mint kikapcsolt írásnál)
  const [nas, setNas] = useState<MediaProjectNasFolder | null>(null);
  const [nasBusy, setNasBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [youtube, setYoutube] = useState("");
  // a nagy nézethez: a megnyitott kép és a címke-szótár (a Mediatár lapjával azonos darabok); a szótár nélkül a címke-szakaszok nem látszanak
  const [opened, setOpened] = useState<MediaLibraryAsset | null>(null);
  const [vocabulary, setVocabulary] = useState<MediaTagVocabulary | null>(null);
  const canTag = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_TAG),
  );
  const canShare = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_SHARE),
  );
  const canManageProducts = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoadFailed(null);
      try {
        const loaded = await mediatarApi.project(token, projectId, signal);
        setProject(loaded);
        setYoutube(loaded.youtubeUrl ?? "");
        // a gyökér állapota a lista válaszából jön, de az út maga is elárulja: null, ha nincs beállítva
        setRootConfigured(loaded.nasUrl !== null);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setLoadFailed(
          cause instanceof ApiError
            ? projectErrorMessage(cause.status, cause.code)
            : projectErrorMessage(null),
        );
      }
    },
    [canView, projectId, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    mediatarApi
      .tagVocabulary(token, controller.signal)
      .then(setVocabulary)
      .catch(() => setVocabulary(null));
    return () => controller.abort();
  }, [canView, token]);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    mediatarApi
      .projectNasFolder(token, projectId, controller.signal)
      .then(setNas)
      .catch(() => setNas(null));
    return () => controller.abort();
  }, [canView, projectId, token]);

  const makeNasFolder = async () => {
    setNasBusy(true);
    try {
      setNas(await mediatarApi.makeProjectNasFolder(token, projectId));
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? projectErrorMessage(cause.status, cause.code)
          : projectErrorMessage(null),
      );
    } finally {
      setNasBusy(false);
    }
  };

  const patch = async (input: MediaProjectUpdateInput) => {
    setBusy(true);
    setError(null);
    try {
      const saved = await mediatarApi.updateProject(token, projectId, input);
      setProject(saved);
      setYoutube(saved.youtubeUrl ?? "");
      setRootConfigured(saved.nasUrl !== null);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? // a 404 a jelölésnél a KÉP hiánya (az erased vagy elveszett kép), nem a projekté
            cause.status === 404 && input.publishedRender !== undefined
            ? "Ez a fájl már nincs meg a könyvtárban."
            : projectErrorMessage(cause.status, cause.code)
          : projectErrorMessage(null),
      );
    } finally {
      setBusy(false);
    }
  };

  const copy = async (key: string, text: string) =>
    setCopied((await copyText(text)) ? key : null);

  if (!canView)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotPageHeader title="Projekt" />
        <Alert variant="danger" title="Nincs jogosultságod a Mediatárhoz" />
      </PilotThemeRoot>
    );

  if (loadFailed)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotBackLink href={MEDIATAR_PROJECTS_PATH}>Projektek</PilotBackLink>
        <PilotPageHeader title="Projekt" />
        <Alert
          variant="danger"
          title={loadFailed}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újrapróbálás
            </PilotButton>
          }
        />
      </PilotThemeRoot>
    );

  if (!project)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotPageHeader title="Projekt" />
        <div aria-label="A projekt betöltése" className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </div>
      </PilotThemeRoot>
    );

  const typedYoutubeId = youtube.trim() === "" ? null : youtubeVideoId(youtube);
  const youtubeChanged = youtube.trim() !== (project.youtubeUrl ?? "");
  const paths: { key: string; label: string; value: string | null }[] = [
    {
      key: "relative",
      label: "Út a tárhoz képest",
      value: project.relativePath,
    },
    {
      key: "nas",
      label: "NAS-cím (Finder: Kapcsolódás szerverhez)",
      value: project.nasUrl,
    },
    {
      key: "finder",
      label: "A mappa a Finderben (kapcsolódás után)",
      value: project.finderPath,
    },
  ];

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href={MEDIATAR_PROJECTS_PATH}>Projektek</PilotBackLink>
      <PilotPageHeader
        title={project.title}
        description={`${project.code} · ${monthLabel(project.month)}`}
        actions={
          <PilotButton
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void patch({ archived: project.archivedAt === null })
            }
          >
            {project.archivedAt ? "Visszaállítás" : "Archiválás"}
          </PilotButton>
        }
      />
      {project.archivedAt ? (
        <Alert
          title={`A projekt archivált (${formatDay(project.archivedAt)})`}
          description="Nincs törölve: a kódja és a mappája neve foglalt marad, és a Visszaállítással újra az aktív projektek között lesz."
        />
      ) : null}
      {error ? <Alert variant="danger" title={error} /> : null}

      <section
        aria-label="A projekt állapota"
        className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white p-5"
      >
        <div className="flex flex-wrap items-center gap-3">
          <PilotSelect
            chevron
            aria-label="Állapot"
            value={project.status}
            disabled={busy}
            onChange={(value) =>
              void patch({ status: value as MediaProjectStatus })
            }
            className="min-w-[180px] [&_select]:h-10"
          >
            {MEDIA_PROJECT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {PROJECT_STATUS_LABELS[status]}
              </option>
            ))}
          </PilotSelect>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-pilot-grey-900">
            <input
              type="checkbox"
              checked={project.cutDone !== null}
              disabled={busy}
              onChange={(event) =>
                void patch({ cutDone: event.target.checked })
              }
            />
            Luca vágása kész
          </label>
          {project.cutDone ? (
            <span className="text-xs text-pilot-grey-500">
              {formatDay(project.cutDone.at)}
              {project.cutDone.byName
                ? `, jelölte: ${project.cutDone.byName}`
                : ""}
            </span>
          ) : null}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[240px] flex-1">
              <PilotInput
                aria-label="YouTube-videó (link vagy azonosító)"
                value={youtube}
                onChange={setYoutube}
                placeholder="YouTube-link vagy 11 karakteres azonosító"
                className="h-10"
              />
            </div>
            <PilotButton
              variant="secondary"
              disabled={
                busy ||
                !youtubeChanged ||
                (youtube.trim() !== "" && typedYoutubeId === null)
              }
              onClick={() =>
                void patch({
                  youtube: youtube.trim() === "" ? null : youtube.trim(),
                })
              }
            >
              {youtube.trim() === "" && project.youtubeVideoId
                ? "YouTube-link törlése"
                : "YouTube mentése"}
            </PilotButton>
            {project.youtubeUrl ? (
              <a
                href={project.youtubeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-pilot-accent-warm-text hover:underline"
              >
                Megnyitás a YouTube-on
              </a>
            ) : null}
          </div>
          {youtube.trim() !== "" && typedYoutubeId === null ? (
            <p className="text-xs text-red-700">
              Ez nem YouTube-azonosító és nem YouTube-link
              (youtube.com/watch?v=, youtu.be, shorts, live vagy embed).
            </p>
          ) : null}
          {typedYoutubeId && youtubeChanged ? (
            <p className="text-xs text-pilot-grey-500">
              Az azonosító: {typedYoutubeId}
            </p>
          ) : null}
        </div>
      </section>

      <section
        aria-label="A mappa a NAS-on"
        className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white p-5"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">
          A mappa a NAS-on
        </h2>
        {!rootConfigured ? (
          <Alert
            title="A NAS gyökere még nincs beállítva ezen a környezeten"
            description="Addig csak a tárhoz képesti út látszik; a teljes NAS-címet és a Finder-utat a beállítás után mutatja az oldal."
          />
        ) : null}
        <ul className="space-y-2">
          {paths
            .filter((path) => path.value !== null)
            .map((path) => (
              <li key={path.key} className="space-y-1">
                <div className="text-xs text-pilot-grey-500">{path.label}</div>
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    aria-label={path.label}
                    value={path.value ?? ""}
                    onFocus={(event) => event.currentTarget.select()}
                    className="min-w-0 flex-1 rounded-md border border-pilot-grey-200 bg-pilot-grey-50 px-2 py-1 font-mono text-xs"
                  />
                  <PilotButton
                    variant="secondary"
                    aria-label={`Másolás: ${path.label}`}
                    onClick={() => void copy(path.key, path.value ?? "")}
                  >
                    {copied === path.key ? "Átmásolva" : "Másolás"}
                  </PilotButton>
                </div>
              </li>
            ))}
        </ul>
      </section>

      <MediaProjectAssets
        token={token}
        projectId={projectId}
        folder="08_render"
        title="Renderek"
        description="A 08_render mappa kész renderei a könyvtárból. A közzétett renderet kézzel jelölöd (nem a fájlnév alapján)."
        publishedAssetId={project.publishedRenderAssetId}
        busy={busy}
        onOpen={setOpened}
        onMarkPublished={(assetId) => void patch({ publishedRender: assetId })}
      />
      <MediaProjectAssets
        token={token}
        projectId={projectId}
        folder="03_kepek"
        title="Képek"
        description="A 03_kepek mappa fotói és állóképei a könyvtárból."
        onOpen={setOpened}
      />
      <MediaProjectAssets
        token={token}
        projectId={projectId}
        folder="09_kozzetetel"
        title="Közzététel (borító)"
        description="A 09_kozzetetel mappából a borító és a képek; a többi fájl (leírás, fejezetek, felirat) csak a NAS-on van."
        onOpen={setOpened}
      />

      <section
        aria-label="A mappa létrehozása"
        className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white p-5"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">
          A mappa létrehozása
        </h2>
        {nas && nas.state !== "off" ? (
          <NasFolderState
            folder={nas}
            archived={project.archivedAt !== null}
            busy={nasBusy}
            onMake={() => void makeNasFolder()}
          />
        ) : null}
        <p className="text-sm text-pilot-grey-700">
          {nas && nas.state !== "off"
            ? "Kézzel, mindig ugyanezekkel a nevekkel:"
            : "Az OS nem ír a NAS-ra, ezért a mappát kézzel kell létrehozni, mindig ugyanezekkel a nevekkel:"}
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-pilot-grey-800">
          {folderSteps(project).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {/* the same folders as a zip (card 763fc725): unpacked in the year's folder, it is the project's folder with its eleven */}
        <div className="flex flex-wrap items-center gap-3">
          <PilotButton
            variant="secondary"
            onClick={() => downloadFolderZip(project.code)}
          >
            Mappa letöltése (zip)
          </PilotButton>
          <p className="text-xs text-pilot-grey-600">
            Vagy egyben: a zipet csomagold ki a(z){" "}
            {project.relativePath.split("/")[0]} mappába, és kész a(z){" "}
            {project.code} mappa a {project.folders.length} almappával.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-pilot-grey-500">
            A {project.folders.length} almappa
          </h3>
          <PilotButton
            variant="secondary"
            onClick={() => void copy("folders", project.folders.join("\n"))}
          >
            {copied === "folders" ? "Átmásolva" : "A mappák neveinek másolása"}
          </PilotButton>
        </div>
        <ul
          aria-label="Az almappák"
          className="grid grid-cols-1 gap-1 font-mono text-sm text-pilot-grey-900 sm:grid-cols-2"
        >
          {project.folders.map((folder) => (
            <li key={folder} className="rounded-md bg-pilot-grey-50 px-2 py-1">
              {folder}
            </li>
          ))}
        </ul>
      </section>
      {opened ? (
        <MediaDetail
          token={token}
          asset={opened}
          canManage={canManageProducts}
          vocabulary={vocabulary}
          canTag={canTag}
          canShare={canShare}
          onCollectionsChanged={() => undefined}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </PilotThemeRoot>
  );
}

/** The project folder's template as a zip, saved by the browser (nothing goes to the server or the NAS). */
/** A mappa állapota a NAS-on: kész, hiányos (gombbal pótolható), vagy nem sikerült (az ok, és újrapróbálás). */
function NasFolderState({
  folder,
  archived,
  busy,
  onMake,
}: {
  folder: MediaProjectNasFolder;
  archived: boolean;
  busy: boolean;
  onMake: () => void;
}) {
  if (folder.state === "complete")
    return (
      <Alert
        title="A mappa megvan a NAS-on"
        description={
          folder.made.length > 0
            ? `Az OS most hozta létre: ${folder.made.length} mappa.`
            : "A projekt mappája és mind a 11 almappa megvan."
        }
      />
    );
  const action = archived ? undefined : (
    <PilotButton variant="secondary" disabled={busy} onClick={onMake}>
      {folder.state === "failed" ? "Újrapróbálás" : "Létrehozás a NAS-on"}
    </PilotButton>
  );
  if (folder.state === "failed")
    return (
      <Alert
        variant="danger"
        title="A mappát az OS most nem tudta létrehozni a NAS-on"
        description={`${folder.reason ? NAS_FAILURE_TEXT[folder.reason] : NAS_FAILURE_TEXT.write_failed} Hozd létre kézzel az alábbi lépésekkel, vagy a zippel.`}
        action={action}
      />
    );
  return (
    <Alert
      title={nasMissingText(folder)}
      description={
        archived
          ? "Archivált projekt mappáját az OS nem hozza létre: előbb állítsd vissza, vagy hozd létre kézzel."
          : "Az OS létrehozza, ami hiányzik; ami megvan, azt nem érinti."
      }
      action={action}
    />
  );
}

function downloadFolderZip(code: string): void {
  const { fileName, bytes } = projectFolderZip(code);
  const url = URL.createObjectURL(
    new Blob([bytes as BlobPart], { type: "application/zip" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
