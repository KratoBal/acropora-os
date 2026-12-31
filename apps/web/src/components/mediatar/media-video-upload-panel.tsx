"use client";
import {
  MEDIA_UPLOAD_VIDEO_ACCEPT,
  MEDIA_VIDEO_UPLOAD_LIMITS,
  type MediaVideoUploadStatus,
  type MediaVideoUploadView,
} from "@acropora/types";
import { ConfirmDialog } from "@acropora/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { formatFileSize } from "./mediatar-format";
import {
  VideoUploadBlocked,
  isSameFile,
  pollUntilFinished,
  uploadVideo,
  videoFailure,
  videoKindOf,
  type VideoCalls,
} from "./media-video-upload-flow";

type Phase =
  "idle" | "sending" | "processing" | "interrupted" | "done" | "failed";

const gigabytes = (bytes: number) =>
  `${new Intl.NumberFormat("hu-HU", { maximumFractionDigits: 1 }).format(bytes / 1024 ** 3)} GB`;

/**
 * VIDEÓK FELTÖLTÉSE A MEDIATÁRBA (kártya 3c51d89f, task os-mediatar-video-feltoltes, 3. szelet; a terv v2/2). Egy videó 8 MB-os darabokban megy fel, egyesével, az
 * API-n át (a kép útvonala 50 MB-nál megáll, a web proxy 64 MB-nál vág). A szerver tudja, mely darabokat tartja, ezért egy megszakadt kapcsolat, egy bezárt
 * lap vagy egy újranyitott oldal onnan folytatódik: a böngésző a fájlt nem őrzi meg, tehát a folytatáshoz ugyanazt a fájlt kell újra kiválasztani (a méretük
 * egyezik). A teljes feltöltés után a szerver összerakja, kitisztítja (helyadat, készülék, szerző) és a NAS-ra küldi: ez a háttérben fut, a lap addig nem kell
 * nyitva legyen. Egyszerre egy videó. Ha a funkció nincs bekapcsolva, a panel nem jelenik meg.
 */
export function MediaVideoUploadPanel({
  token,
  onFinished,
}: {
  token: string;
  /** Called once when an upload reaches DONE: the page refreshes its list and goes to the upload album. */
  onFinished?: () => void;
}) {
  const calls = useMemo<VideoCalls>(
    () => ({
      status: (signal) => mediatarApi.videoStatus(token, signal),
      init: (input, signal) => mediatarApi.videoInit(token, input, signal),
      get: (id, signal) => mediatarApi.videoGet(token, id, signal),
      putChunk: (id, n, chunk, signal) =>
        mediatarApi.videoPutChunk(token, id, n, chunk, signal),
      complete: (id, signal) => mediatarApi.videoComplete(token, id, signal),
      abort: (id, signal) => mediatarApi.videoAbort(token, id, signal),
    }),
    [token],
  );
  const [server, setServer] = useState<MediaVideoUploadStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [view, setView] = useState<MediaVideoUploadView | null>(null);
  const [bytesHeld, setBytesHeld] = useState(0);
  const [fileName, setFileName] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [asking, setAsking] = useState(false);
  const controller = useRef<AbortController | null>(null);
  // an upload reports its end once, whichever path (the upload, the poll after a reopening, the restart) saw it
  const reported = useRef(new Set<string>());
  const finishedHandler = useRef(onFinished);
  finishedHandler.current = onFinished;
  const ended = (last: MediaVideoUploadView) => {
    setView(last);
    if (last.state === "DONE") {
      setPhase("done");
      if (!reported.current.has(last.id)) {
        reported.current.add(last.id);
        finishedHandler.current?.();
      }
    } else if (last.state === "FAILED") setPhase("failed");
    else setPhase("idle");
  };

  const follow = (id: string, signal: AbortSignal) => {
    setPhase("processing");
    pollUntilFinished({ calls, id, signal, onView: setView })
      .then(ended)
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        setMessage(
          cause instanceof ApiError
            ? cause.message
            : "A feldolgozás állapota most nem olvasható. A feltöltés a szerveren fut tovább.",
        );
      });
  };

  // the first look: is it on here, and does this person have an upload that is running (a page opened again, a tab closed in the middle)
  useEffect(() => {
    const own = new AbortController();
    controller.current = own;
    calls
      .status(own.signal)
      .then((status) => {
        setServer(status);
        const current = status.current;
        if (!status.enabled) return;
        if (!current) {
          // a failed upload whose chunks the server still keeps (a page opened again): its reason, the restart where the failure allows it, the discard
          if (status.failed) {
            setView(status.failed);
            setPhase("failed");
          }
          return;
        }
        setView(current);
        setBytesHeld(
          current.receivedChunks.reduce(
            (sum, n) =>
              sum +
              Math.max(
                0,
                Math.min(
                  current.chunkBytes,
                  current.sizeBytes - n * current.chunkBytes,
                ),
              ),
            0,
          ),
        );
        if (current.state === "PROCESSING") follow(current.id, own.signal);
        else if (current.state === "UPLOADING") setPhase("interrupted");
      })
      .catch(() => setServer(null));
    // leaving the page stops what is still going up; the server keeps the chunks
    // (the upload started later has its own controller: it is the one in the ref now)
    return () => {
      own.abort();
      controller.current?.abort();
    };
    // `follow` closes over `calls` only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calls]);

  if (!server?.enabled) return null;

  const start = (file: File | undefined) => {
    if (!file) return;
    setMessage(null);
    const kind = videoKindOf(file);
    if (!kind) {
      setMessage("Csak mp4 vagy mov videó tölthető fel.");
      return;
    }
    if (file.size > MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes) {
      setMessage(
        `Nagyobb, mint ${gigabytes(MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes)}.`,
      );
      return;
    }
    // a failed upload is shown (its chunks are kept on the server): the SAME file chosen again goes on from those chunks where the failure allows it (no new upload
    // of gigabytes); another file replaces it, and the old one is discarded first so its chunks do not hold the disk next to the new upload
    const failedView =
      phase === "failed" && view?.state === "FAILED" ? view : null;
    if (
      failedView &&
      videoFailure(failedView.failureCode).restartable &&
      isSameFile(failedView, file, kind)
    ) {
      setMessage(null);
      setFileName(file.name);
      restart();
      return;
    }
    const own = new AbortController();
    controller.current?.abort();
    controller.current = own;
    setFileName(file.name);
    setPhase("sending");
    setBytesHeld(0);
    // a fresh look at the server: the status from the page's opening may be old
    (failedView
      ? calls.abort(failedView.id, own.signal).catch(() => undefined)
      : Promise.resolve()
    )
      .then(() => calls.status(own.signal))
      .then((status) =>
        uploadVideo({
          calls,
          file,
          kind,
          status,
          signal: own.signal,
          onStart: setView,
          onProgress: setBytesHeld,
          onView: (next) => {
            setView(next);
            if (next.state === "PROCESSING") setPhase("processing");
          },
        }),
      )
      .then(ended)
      .catch((cause: unknown) => {
        if (own.signal.aborted) return;
        if (cause instanceof VideoUploadBlocked) {
          setView(cause.view);
          if (cause.reason === "processing") {
            setMessage(
              "Egy videód még feldolgozás alatt van: várd meg a végét.",
            );
            follow(cause.view.id, own.signal);
          } else {
            setPhase("interrupted");
            setMessage(
              `Ez nem ugyanaz a fájl, mint a félbemaradt feltöltésé (${formatFileSize(cause.view.sizeBytes)}, ${cause.view.extension}). Válaszd ki újra azt a fájlt a folytatáshoz, vagy szakítsd meg.`,
            );
          }
          return;
        }
        setMessage(
          cause instanceof ApiError
            ? cause.message
            : "A feltöltés nem sikerült.",
        );
        // what went up stays on the server: choosing the same file again continues
        setPhase((current) =>
          current === "sending" ? "interrupted" : current,
        );
      });
  };

  const abort = () => {
    setAsking(false);
    const id = view?.id;
    controller.current?.abort();
    setMessage(null);
    setPhase("idle");
    setView(null);
    setBytesHeld(0);
    if (!id) return;
    calls.abort(id).catch((cause: unknown) => {
      setMessage(
        cause instanceof ApiError
          ? cause.message
          : "A megszakítás nem sikerült.",
      );
    });
  };

  const restart = () => {
    if (!view) return;
    const own = new AbortController();
    controller.current?.abort();
    controller.current = own;
    setMessage(null);
    calls
      .complete(view.id, own.signal)
      .then((next) => {
        setView(next);
        follow(next.id, own.signal);
      })
      .catch((cause: unknown) => {
        if (own.signal.aborted) return;
        setMessage(
          cause instanceof ApiError
            ? cause.message
            : "Az újraindítás nem sikerült.",
        );
      });
  };

  const busy = phase === "sending" || phase === "processing";
  const total = view?.sizeBytes ?? 0;
  const percent =
    total > 0 ? Math.min(100, Math.floor((bytesHeld / total) * 100)) : 0;
  const failure =
    phase === "failed" ? videoFailure(view?.failureCode ?? null) : null;

  return (
    <section
      aria-label="Videók feltöltése"
      className="space-y-4 rounded-2xl border border-pilot-grey-200 bg-white p-5"
    >
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Videók feltöltése a NAS-ra
        </h2>
        <p className="text-sm text-pilot-grey-600">
          A videó 8 MB-os darabokban megy fel, és a szerver a végén kivesz
          belőle minden helyadatot és készülék-adatot: a NAS-ra ez a tisztított
          változat kerül, nem az eredeti fájl. Egyszerre egy videót tölthetsz
          fel.
        </p>
        <p className="text-xs text-pilot-grey-500">
          mp4 vagy mov, legfeljebb{" "}
          {gigabytes(MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes)}. Amíg a darabok
          mennek, maradj ezen a lapon: ha elhagyod, a feltöltés megáll, és
          ugyanazt a fájlt újra kiválasztva onnan folytatódik, ahol abbamaradt.
          Ha minden darab fent van, a feldolgozás a háttérben fut, a lap
          bezárható.
        </p>
      </div>

      <label
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!busy) start(event.dataTransfer.files[0]);
        }}
        className={`flex min-h-24 items-center justify-center rounded-xl px-4 py-6 text-center text-sm ring-1 ${
          busy
            ? "cursor-not-allowed bg-pilot-grey-50 text-pilot-grey-400 ring-pilot-grey-200"
            : dragging
              ? "cursor-pointer bg-pilot-aqua-50 text-pilot-grey-600 ring-pilot-aqua-600"
              : "cursor-pointer bg-pilot-grey-100 text-pilot-grey-600 ring-pilot-grey-200"
        }`}
      >
        {phase === "interrupted"
          ? "Válaszd ki újra ugyanazt a videót a folytatáshoz"
          : "Húzd ide a videót, vagy kattints a tallózáshoz"}
        <input
          type="file"
          accept={MEDIA_UPLOAD_VIDEO_ACCEPT}
          aria-label="Videó kiválasztása"
          disabled={busy}
          className="sr-only"
          onChange={(event) => {
            start(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>

      {view && phase !== "idle" ? (
        <div className="space-y-2 text-sm" role="status">
          {fileName ? (
            <p className="break-all text-pilot-grey-900">{fileName}</p>
          ) : phase === "failed" ? (
            <p className="text-pilot-grey-700">
              Egy korábbi, sikertelen feltöltésed ({formatFileSize(total)},{" "}
              {view.extension}).
            </p>
          ) : null}
          {phase === "sending" || phase === "interrupted" ? (
            <>
              <progress
                aria-label="Feltöltés haladása"
                value={percent}
                max={100}
                className="h-2 w-full"
              />
              <p className="text-pilot-grey-700">
                {phase === "sending" ? "Feltöltés: " : "Félbemaradt: "}
                {formatFileSize(bytesHeld)} / {formatFileSize(total)} ({percent}
                %)
              </p>
            </>
          ) : null}
          {phase === "processing" ? (
            <p className="text-pilot-aqua-700">
              Feldolgozás a szerveren (összerakás, tisztítás, NAS-ra küldés). Ez
              a videó méretétől függően percekig tarthat, a lapot bezárhatod.
            </p>
          ) : null}
          {phase === "done" ? (
            <p className="text-emerald-700">
              Kész: a videó a NAS-on van, lent a feltöltési albumban látod. Az
              előnézete a NAS feldolgozása után készül el.
            </p>
          ) : null}
          {failure ? (
            <p className="text-red-700">
              {failure.text}
              {failure.restartable
                ? " A feltöltött darabok megvannak: az újraindítás onnan folytatja."
                : ""}
            </p>
          ) : null}
          <div className="flex gap-2">
            {failure?.restartable ? (
              <button
                type="button"
                onClick={restart}
                className="rounded-lg bg-pilot-aqua-600 px-3 py-1.5 text-sm font-medium text-white"
              >
                Újraindítás
              </button>
            ) : null}
            {phase === "sending" ||
            phase === "interrupted" ||
            phase === "failed" ? (
              <button
                type="button"
                onClick={() => setAsking(true)}
                className="rounded-lg border border-pilot-grey-300 px-3 py-1.5 text-sm text-pilot-grey-700"
              >
                {phase === "failed" ? "Elvetés" : "Megszakítás"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {message ? (
        <p role="alert" className="text-sm text-red-700">
          {message}
        </p>
      ) : null}

      <ConfirmDialog
        open={asking}
        // a failed upload is DISCARDED, a running one is ABORTED: the question says which (nautilus on #3383)
        title={
          phase === "failed"
            ? "Elveted a sikertelen feltöltést?"
            : "Megszakítod a videó feltöltését?"
        }
        consequence={
          phase === "failed"
            ? "A szerveren megtartott, már feltöltött darabok törlődnek, a feltöltés nem indítható újra. A lefoglalt méret a mai videó-keretedből nem tér vissza."
            : "A már feltöltött darabok törlődnek a szerverről, a feltöltés nem folytatható. A lefoglalt méret a mai videó-keretedből nem tér vissza."
        }
        recovery="Nem visszaállítható: a videót újra ki kell választani, és a feltöltés elölről indul."
        confirmLabel={
          phase === "failed" ? "Feltöltés elvetése" : "Feltöltés megszakítása"
        }
        onConfirm={abort}
        onCancel={() => setAsking(false)}
      />
    </section>
  );
}
