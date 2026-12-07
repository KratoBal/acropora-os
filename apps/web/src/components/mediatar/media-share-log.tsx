"use client";

import {
  Alert,
  Pagination,
  PilotDateField,
  PilotPageHeader,
  PilotSelect,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type MediaShareLogActor,
  type MediaShareLogPage,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  MEDIA_SHARE_STATE_LABELS,
  formatShareTime,
} from "./media-share-format";
import {
  SHARE_EVENT_LABELS,
  budapestDayEndIso,
  budapestDayStartIso,
  shareLogSubject,
} from "./media-share-log-format";

const PAGE_SIZE = 50;

/**
 * A MEGOSZTÁSOK NAPLÓJA (mediatar-megosztas-naplo, acrobot 68293). Ki, mikor, mit osztott meg linkkel, és mikor vonta vissza; a link
 * állapota most. Csak olvas: a naplót a megosztás írja. A link CÍME nem látszik itt (a cím a titok, a megosztások listájáé), és a
 * nézet ugyanazt a szűk jogot kéri, mint a megosztás: mediatar.view és mediatar.share (OWNER és ADMIN a szerepéből).
 */
export function MediaShareLog() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canRead = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW) &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_SHARE),
  );
  const [kind, setKind] = useState("");
  const [actorId, setActorId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MediaShareLogPage | null>(null);
  const [actors, setActors] = useState<MediaShareLogActor[]>([]);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const q = new URLSearchParams({
      page: String(page),
      size: String(PAGE_SIZE),
    });
    if (kind) q.set("kind", kind);
    if (actorId) q.set("actorId", actorId);
    if (from) q.set("from", budapestDayStartIso(from));
    if (to) q.set("to", budapestDayEndIso(to));
    return q;
  }, [actorId, from, kind, page, to]);

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        setError(null);
        setData(await mediatarApi.shareLog(token, query, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError && cause.status === 400
            ? "A szűrés nem érvényes: a kezdő nap legyen a záró nap előtt vagy azzal azonos."
            : cause instanceof ApiError && cause.status === 403
              ? "A megosztások naplójához nincs jogod."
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

  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    mediatarApi
      .shareLogActors(token, controller.signal)
      .then(setActors)
      .catch(() => setActors([]));
    return () => controller.abort();
  }, [canRead, token]);

  const header = (
    <>
      <PilotBackLink href="/mediatar">Mediatár</PilotBackLink>
      <PilotPageHeader
        title="Megosztások naplója"
        description="Ki, mikor, mit osztott meg linkkel a Mediatárból, és mikor vonta vissza. A linkek címe itt nem látszik."
      />
    </>
  );

  if (!canRead)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        {header}
        <Alert variant="danger" title="A megosztások naplójához nincs jogod" />
      </PilotThemeRoot>
    );

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;
  const filtered = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setPage(1);
  };

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      {header}
      <section className="rounded-2xl border border-pilot-grey-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <PilotSelect
            chevron
            aria-label="Esemény"
            value={kind}
            onChange={filtered(setKind)}
            className="min-w-[160px] flex-[1_1_170px] [&_select]:h-10"
          >
            <option value="">Minden esemény</option>
            <option value="CREATED">{SHARE_EVENT_LABELS.CREATED}</option>
            <option value="REVOKED">{SHARE_EVENT_LABELS.REVOKED}</option>
          </PilotSelect>
          <PilotSelect
            chevron
            aria-label="Ki"
            value={actorId}
            onChange={filtered(setActorId)}
            className="min-w-[180px] flex-[1_1_200px] [&_select]:h-10"
          >
            <option value="">Mindenki</option>
            {actors.map((actor) => (
              <option key={actor.id} value={actor.id}>
                {actor.name ?? "(név nélkül)"}
              </option>
            ))}
          </PilotSelect>
          <div className="min-w-[150px] flex-[1_1_160px]">
            <PilotDateField
              aria-label="Ettől a naptól"
              value={from}
              onChange={filtered(setFrom)}
              placeholder="Ettől: ÉÉÉÉ. HH. NN."
            />
          </div>
          <div className="min-w-[150px] flex-[1_1_160px]">
            <PilotDateField
              aria-label="Eddig a napig"
              value={to}
              onChange={filtered(setTo)}
              placeholder="Eddig: ÉÉÉÉ. HH. NN."
            />
          </div>
        </div>
      </section>

      {error ? <Alert variant="danger" title={error} /> : null}

      {!data && !error ? (
        <Skeleton className="h-40 w-full" />
      ) : data && data.items.length === 0 ? (
        <p className="rounded-2xl border border-pilot-grey-200 bg-white p-5 text-sm text-pilot-grey-600">
          {kind || actorId || from || to
            ? "Ezekkel a szűrőkkel nincs bejegyzés."
            : "Még nem készült megosztás a Mediatárból."}
        </p>
      ) : data ? (
        <section className="space-y-3">
          <p className="text-sm text-pilot-grey-600">{data.total} bejegyzés</p>
          <ul
            className="divide-y divide-pilot-grey-200 rounded-2xl border border-pilot-grey-200 bg-white"
            aria-label="A megosztások naplója"
          >
            {data.items.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-4 gap-y-1 p-4 text-sm"
              >
                <span className="min-w-[150px] font-medium text-pilot-grey-900">
                  {formatShareTime(entry.at)}
                </span>
                <span className="min-w-[100px]">
                  {SHARE_EVENT_LABELS[entry.kind]}
                </span>
                <span className="min-w-[140px]">
                  {entry.actorName ?? "(törölt felhasználó)"}
                </span>
                <span className="min-w-[160px] flex-1">
                  {shareLogSubject(entry)}
                  {entry.link.hasPassword ? " · jelszóval" : ""}
                  {entry.link.allowDownload ? " · letölthető" : ""}
                </span>
                <span className="min-w-[160px] text-pilot-grey-600">
                  {entry.expiresAt
                    ? `lejár: ${formatShareTime(entry.expiresAt)}`
                    : ""}
                </span>
                <span className="min-w-[160px]">
                  most: {MEDIA_SHARE_STATE_LABELS[entry.link.state]}
                  {entry.link.state === "REVOKED" && entry.link.revokedByName
                    ? ` (${entry.link.revokedByName})`
                    : ""}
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
