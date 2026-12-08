"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Alert,
  Icon,
  PilotButton,
  PilotPageHeader,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type MediaProjectList,
  type MediaProjectView,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaProjectCreateDialog } from "./media-project-create-dialog";
import {
  PROJECT_STATUS_LABELS,
  monthLabel,
  projectErrorMessage,
} from "./media-projects-format";

export const MEDIATAR_PROJECTS_PATH = "/mediatar/projektek";

const formatDay = (iso: string): string =>
  new Date(iso).toLocaleDateString("hu-HU", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

/**
 * A VIDEÓS PROJEKTEK LISTÁJA (mediatar-projektek-s2; Balázs 2026-12-08): egy videó egy NAS-mappa, mindig ugyanazzal a 11 almappával. A lista a legújabb
 * projekttel kezdődik; kártyánként a cím, az állapot, a „Luca vágása kész” jelölés és a YouTube-link. Az „Új videóprojekt” gomb mindenkinek van, akinek
 * Médiatár-joga van. Az OS nem ír a NAS-ra: a projektlap mutatja az utat és a mappák neveit.
 */
export function MediaProjectsPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW),
  );
  const router = useRouter();
  const [data, setData] = useState<MediaProjectList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // az archivált projekteket külön nézet mutatja: a lista alapból az aktívakat adja (mediatar-projekt-archivalas)
  const [archived, setArchived] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setError(null);
      try {
        setData(await mediatarApi.projects(token, archived, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? projectErrorMessage(cause.status, cause.code)
            : projectErrorMessage(null),
        );
      }
    },
    [archived, canView, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canView)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        <PilotPageHeader title="Projektek" />
        <Alert variant="danger" title="Nincs jogosultságod a Mediatárhoz" />
      </PilotThemeRoot>
    );

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      <PilotBackLink href="/mediatar">Mediatár</PilotBackLink>
      <PilotPageHeader
        title="Projektek"
        description="A videós projektek: egy videó egy NAS-mappa, mindig ugyanazzal a 11 almappával."
        actions={
          <PilotButton onClick={() => setCreating(true)}>
            Új videóprojekt
          </PilotButton>
        }
      />

      <div
        role="group"
        aria-label="Melyik projektek"
        className="flex flex-wrap gap-2"
      >
        {[
          { value: false, label: "Aktív" },
          { value: true, label: "Archivált" },
        ].map((choice) => (
          <button
            key={choice.label}
            type="button"
            aria-pressed={archived === choice.value}
            onClick={() => {
              if (archived === choice.value) return;
              setData(null);
              setArchived(choice.value);
            }}
            className={`rounded-full border px-4 py-1.5 text-sm ${
              archived === choice.value
                ? "border-pilot-grey-900 bg-pilot-grey-900 text-white"
                : "border-pilot-grey-200 bg-white text-pilot-grey-700 hover:border-pilot-grey-400"
            }`}
          >
            {choice.label}
          </button>
        ))}
      </div>

      {data && !data.rootConfigured ? (
        <Alert
          title="A NAS gyökere még nincs beállítva ezen a környezeten"
          description="A projektek útja ezért csak a tárhoz képest látszik (év/kód); a teljes NAS-címet a beállítás után mutatja az oldal."
        />
      ) : null}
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
      {!data && !error ? (
        <div aria-label="Projektek betöltése" className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : null}

      {data && data.projects.length === 0 ? (
        <section className="flex flex-col items-center gap-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-16 text-center">
          <Icon name="briefcase" size={24} className="text-pilot-grey-400" />
          <p className="text-base font-semibold text-pilot-grey-700">
            {archived ? "Nincs archivált projekt" : "Még nincs videóprojekt"}
          </p>
          <p className="text-sm text-pilot-grey-500">
            {archived
              ? "Egy projekt a lapján archiválható; az archivált projekt és a mappa neve megmarad, és onnan visszaállítható."
              : "Az „Új videóprojekt” gombbal indíthatod az elsőt: a cím és a hónap adja a mappa nevét."}
          </p>
        </section>
      ) : null}

      {data && data.projects.length > 0 ? (
        <ul
          aria-label="Videóprojektek"
          className="grid grid-cols-1 gap-3 md:grid-cols-2"
        >
          {data.projects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </ul>
      ) : null}

      {creating ? (
        <MediaProjectCreateDialog
          token={token}
          onClose={() => setCreating(false)}
          onOpen={(project) => {
            setCreating(false);
            router.push(`${MEDIATAR_PROJECTS_PATH}/${project.id}`);
          }}
        />
      ) : null}
    </PilotThemeRoot>
  );
}

function ProjectCard({ project }: { project: MediaProjectView }) {
  return (
    <li className="space-y-2 rounded-2xl border border-pilot-grey-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Link
          href={`${MEDIATAR_PROJECTS_PATH}/${project.id}`}
          className="min-w-0 text-base font-semibold text-pilot-grey-900 hover:underline"
        >
          {project.title}
        </Link>
        <span className="rounded-full border border-pilot-grey-200 bg-pilot-grey-50 px-3 py-0.5 text-xs text-pilot-grey-800">
          {PROJECT_STATUS_LABELS[project.status]}
        </span>
      </div>
      <p className="text-xs text-pilot-grey-500">
        {project.code} · {monthLabel(project.month)}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-pilot-grey-700">
        {project.archivedAt ? (
          <span>Archiválva: {formatDay(project.archivedAt)}</span>
        ) : null}
        {project.cutDone ? (
          <span>Luca vágása kész ({formatDay(project.cutDone.at)})</span>
        ) : (
          <span className="text-pilot-grey-500">
            Luca vágása még nincs kész
          </span>
        )}
        {project.youtubeUrl ? (
          <a
            href={project.youtubeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-pilot-accent-warm-text hover:underline"
          >
            YouTube-videó
          </a>
        ) : null}
      </div>
    </li>
  );
}
