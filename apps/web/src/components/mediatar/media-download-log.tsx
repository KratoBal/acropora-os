"use client";

import { Alert, Pagination, PilotPageHeader, Skeleton } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type MediaDownloadLogResponse,
  type MediaDownloadVariant,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { formatShareTime } from "./media-share-format";
import { formatFileSize } from "./mediatar-format";

const PAGE_SIZE = 50;

export const DOWNLOAD_VARIANT_LABELS: Record<MediaDownloadVariant, string> = {
  CLEANED: "Tisztított másolat",
  ORIGINAL: "Eredeti, metaadattal",
  // a video played in the OS (os-mediatar-video-lejatszas): the bytes may be the original with its metadata
  PLAYBACK: "Videó lejátszása",
};

/**
 * A LETÖLTÉSEK NAPLÓJA (39bb3232). Ki, melyik képet, mikor, melyik másolatban és mekkorát vitt el az OS-ből. Csak olvas: a naplót a letöltés írja,
 * és a sikertelen letöltés nem hagy sort. A nézet ugyanazt a szűk jogot kéri, mint az eredeti letöltése: mediatar.view és mediatar.share
 * (OWNER és ADMIN a szerepéből). A képet az azonosítója első nyolc jegye jelöli (a naplósor nem őrzi a fájlnevet: a fájl az Immichben él).
 */
export function MediaDownloadLog() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canRead = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW) &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_SHARE),
  );
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MediaDownloadLogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(
    () => new URLSearchParams({ page: String(page), size: String(PAGE_SIZE) }),
    [page],
  );

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        setError(null);
        setData(await mediatarApi.downloadLog(token, query, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError && cause.status === 403
            ? "A letöltések naplójához nincs jogod."
            : "A napló most nem olvasható be. Próbáld újra.",
        );
      }
    },
    [query, token],
  );

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [canRead, load]);

  const header = (
    <>
      <PilotBackLink href="/mediatar">Mediatár</PilotBackLink>
      <PilotPageHeader
        title="Letöltések naplója"
        description="Ki, melyik képet, mikor és melyik másolatban vitte el a Mediatárból: a tisztított másolatot vagy az eredetit metaadattal."
      />
    </>
  );

  if (!canRead)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        {header}
        <Alert variant="danger" title="A letöltések naplójához nincs jogod" />
      </PilotThemeRoot>
    );

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      {header}
      {error ? <Alert variant="danger" title={error} /> : null}
      {!data && !error ? (
        <Skeleton className="h-40 w-full" />
      ) : data && data.items.length === 0 ? (
        <p className="rounded-2xl border border-pilot-grey-200 bg-white p-5 text-sm text-pilot-grey-600">
          Még nem töltött le senki képet a Mediatárból.
        </p>
      ) : data ? (
        <section className="space-y-3">
          <p className="text-sm text-pilot-grey-600">{data.total} bejegyzés</p>
          <ul
            className="divide-y divide-pilot-grey-200 rounded-2xl border border-pilot-grey-200 bg-white"
            aria-label="A letöltések naplója"
          >
            {data.items.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-4 gap-y-1 p-4 text-sm"
              >
                <span className="min-w-[150px] font-medium text-pilot-grey-900">
                  {formatShareTime(entry.at)}
                </span>
                <span className="min-w-[140px]">
                  {entry.actorName ?? "(törölt felhasználó)"}
                </span>
                <span className="min-w-[140px] text-pilot-grey-600">
                  kép {entry.assetId.slice(0, 8)}
                </span>
                <span className="min-w-[160px] flex-1">
                  {DOWNLOAD_VARIANT_LABELS[entry.variant]}
                </span>
                <span className="min-w-[80px] text-pilot-grey-600">
                  {formatFileSize(entry.bytes)}
                </span>
              </li>
            ))}
          </ul>
          {totalPages > 1 ? (
            <Pagination
              position="bottom"
              page={data.page}
              totalPages={totalPages}
              onPageChange={setPage}
            />
          ) : null}
        </section>
      ) : null}
    </PilotThemeRoot>
  );
}
