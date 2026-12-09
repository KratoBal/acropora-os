"use client";
import {
  MEDIA_UPLOAD_ACCEPT,
  MEDIA_UPLOAD_LIMITS,
  type MediaUploadResult,
} from "@acropora/types";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { formatFileSize } from "./mediatar-format";

/** How many pictures go up at once: the server processes two at a time too. */
const AT_ONCE = 2;

type ItemState = "waiting" | "uploading" | "done" | "duplicate" | "error";

interface Item {
  id: number;
  file: File;
  state: ItemState;
  message?: string;
  result?: MediaUploadResult;
}

const STATE_TEXT: Record<ItemState, string> = {
  waiting: "Vár",
  uploading: "Feltöltés…",
  done: "Feltöltve",
  duplicate: "Már fent van",
  error: "Hiba",
};

const STATE_CLASS: Record<ItemState, string> = {
  waiting: "text-pilot-grey-500",
  uploading: "text-pilot-aqua-700",
  done: "text-emerald-700",
  duplicate: "text-pilot-grey-700",
  error: "text-red-700",
};

const megabytes = (bytes: number) =>
  `${new Intl.NumberFormat("hu-HU", { maximumFractionDigits: 1 }).format(bytes / 1024 / 1024)} MB`;

/**
 * FELTÖLTÉS A MEDIATÁRBA (kártya 56d7a410): képek a gépről a NAS feltöltési albumába. Húzd és ejtsd vagy tallózás, több fájl; a
 * képek a háttérben, kettesével mennek fel, és mindegyik sora mutatja a saját állapotát. A dupla (ugyanaz a kép még egyszer) „már
 * fent van”, nem hiba. Amit a szerver elutasít (típus, méret, pixelszám, olvashatatlan adat), annak a sora a szerver szavával mondja
 * meg, miért. A NAS-ra a metaadat-tisztított változat kerül (barracuda 68813): ezt a panel egy mondatban kimondja, eredeti
 * megőrzését nem ígéri.
 *
 * VISSZAJELZÉS (Balázs 2026-12-09: a „Kész” után nem találta a képet): a sor kiírja, milyen néven került a kép a fotótárba (a név
 * generált, nem a fájl saját neve, ezért arra keresni nem lehet), és amikor egy sor feltöltés végigért, az `onFinished` megkapja a
 * fent lévő képeket (az újakat és a már fent voltakat), egyszer: a lap ebből frissít és a feltöltési albumra vált.
 */
export function MediaUploadPanel({
  token,
  onFinished,
}: {
  token: string;
  onFinished?: (uploaded: MediaUploadResult[]) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const nextId = useRef(1);
  const controllers = useRef(new Map<number, AbortController>());
  // an item starts once, whatever re-renders the page does in between
  const started = useRef(new Set<number>());
  // what onFinished already got: a later batch reports only its own pictures
  const reported = useRef(new Set<number>());
  const finishedHandler = useRef(onFinished);
  finishedHandler.current = onFinished;

  // leaving the page stops what is still going up
  useEffect(() => {
    const running = controllers.current;
    return () => running.forEach((controller) => controller.abort());
  }, []);

  const add = (files: FileList | File[] | null | undefined) => {
    if (!files) return;
    const added = [...files].map((file): Item => {
      const id = nextId.current++;
      // a file over the limit is refused here and not sent at all; the server's check stays the authority for everything else
      return file.size > MEDIA_UPLOAD_LIMITS.maxBytes
        ? {
            id,
            file,
            state: "error",
            message: `Nagyobb, mint ${megabytes(MEDIA_UPLOAD_LIMITS.maxBytes)}.`,
          }
        : { id, file, state: "waiting" };
    });
    setItems((current) => [...current, ...added]);
  };

  // the queue: as long as fewer than two are going up, the next waiting one starts
  useEffect(() => {
    const going = items.filter((item) => item.state === "uploading").length;
    const next = items
      .filter(
        (item) => item.state === "waiting" && !started.current.has(item.id),
      )
      .slice(0, Math.max(0, AT_ONCE - going));
    if (next.length === 0) return;
    const ids = new Set(next.map((item) => item.id));
    setItems((current) =>
      current.map((item) =>
        ids.has(item.id) ? { ...item, state: "uploading" } : item,
      ),
    );
    for (const item of next) {
      started.current.add(item.id);
      const controller = new AbortController();
      controllers.current.set(item.id, controller);
      mediatarApi
        .upload(token, item.file, controller.signal)
        .then((result) => {
          setItems((current) =>
            current.map((row) =>
              row.id === item.id
                ? {
                    ...row,
                    result,
                    state: result.status === "duplicate" ? "duplicate" : "done",
                  }
                : row,
            ),
          );
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setItems((current) =>
            current.map((row) =>
              row.id === item.id
                ? {
                    ...row,
                    state: "error",
                    message:
                      cause instanceof ApiError
                        ? cause.message
                        : "A feltöltés nem sikerült.",
                  }
                : row,
            ),
          );
        })
        .finally(() => controllers.current.delete(item.id));
    }
  }, [items, token]);

  const count = (state: ItemState) =>
    items.filter((item) => item.state === state).length;
  const left = count("waiting") + count("uploading");
  const finished = items.length > 0 && left === 0;

  useEffect(() => {
    if (!finished) return;
    const fresh = items.filter(
      (item) => item.result && !reported.current.has(item.id),
    );
    if (fresh.length === 0) return;
    for (const item of fresh) reported.current.add(item.id);
    finishedHandler.current?.(fresh.map((item) => item.result!));
  }, [finished, items]);

  return (
    <section
      aria-label="Képek feltöltése"
      className="space-y-4 rounded-2xl border border-pilot-grey-200 bg-white p-5"
    >
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Képek feltöltése a NAS-ra
        </h2>
        <p className="text-sm text-pilot-grey-600">
          A képek a Mediatár feltöltési albumába kerülnek. Küldés előtt
          kivesszük belőlük a helyadatot, a szerzőt, a tulajdonost és a
          sorozatszámot: a NAS-ra ez a tisztított változat kerül, nem az eredeti
          fájl. A tájolás és a felvétel ideje megmarad.
        </p>
        <p className="text-xs text-pilot-grey-500">
          JPEG, PNG, HEIC vagy WebP, fájlonként legfeljebb{" "}
          {megabytes(MEDIA_UPLOAD_LIMITS.maxBytes)}. Amíg a feltöltés fut,
          maradj ezen a lapon.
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
          add(event.dataTransfer.files);
        }}
        className={`flex min-h-24 cursor-pointer items-center justify-center rounded-xl px-4 py-6 text-center text-sm text-pilot-grey-600 ring-1 ${
          dragging
            ? "bg-pilot-aqua-50 ring-pilot-aqua-600"
            : "bg-pilot-grey-100 ring-pilot-grey-200"
        }`}
      >
        Húzd ide a képeket, vagy kattints a tallózáshoz
        <input
          type="file"
          multiple
          accept={MEDIA_UPLOAD_ACCEPT}
          aria-label="Képek kiválasztása"
          className="sr-only"
          onChange={(event) => {
            add(event.target.files);
            event.target.value = "";
          }}
        />
      </label>

      {items.length > 0 ? (
        <>
          <p role="status" className="text-sm text-pilot-grey-700">
            {finished ? "Kész. " : `Hátra van: ${left}. `}
            Feltöltve: {count("done")}, már fent volt: {count("duplicate")},
            hiba: {count("error")}.
          </p>
          <ul className="divide-y divide-pilot-grey-100 text-sm">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-1 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              >
                <span className="min-w-0 break-all text-pilot-grey-900">
                  {item.file.name}{" "}
                  <span className="text-pilot-grey-500">
                    ({formatFileSize(item.file.size)})
                  </span>
                </span>
                <span
                  className={`shrink-0 sm:text-right ${STATE_CLASS[item.state]}`}
                >
                  {STATE_TEXT[item.state]}
                  {item.message ? `: ${item.message}` : ""}
                  {item.result ? (
                    <span className="block break-all text-xs text-pilot-grey-500">
                      A fotótárban: {item.result.fileName}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
