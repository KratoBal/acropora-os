"use client";

import {
  Alert,
  Icon,
  PilotButton,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import {
  MEDIA_PROJECT_TITLE_MAX,
  mediaProjectCode,
  type MediaProjectView,
} from "@acropora/types";
import { useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  currentMonth,
  monthChoices,
  projectErrorMessage,
  titleProblemText,
} from "./media-projects-format";

/**
 * AZ ÚJ VIDEÓPROJEKT ABLAKA (mediatar-projektek-s2): a cím és a hónap, és a MAPPA NEVE, ahogy lesz (a `mediaProjectCode` a types-ból: az előnézet és a
 * szerver ugyanazt a függvényt hívja, tehát nem térhetnek el). Ugyanaz a cím és hónap nem hoz létre másodikat: a szerver a meglévőt adja, és az ablak azt
 * mondja ki és azt nyitja meg. Az OS nem ír a NAS-ra: a projektlap mutatja a mappát, amit kézzel kell létrehozni.
 */
export function MediaProjectCreateDialog({
  token,
  onClose,
  onOpen,
  now = new Date(),
}: {
  token: string;
  onClose: () => void;
  /** A projekt megnyílik: az újonnan létrehozotté, vagy a már meglévőé. */
  onOpen: (project: MediaProjectView) => void;
  now?: Date;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [title, setTitle] = useState("");
  const [month, setMonth] = useState(currentMonth(now));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<MediaProjectView | null>(null);
  const choices = useMemo(() => monthChoices(now), [now]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const code = mediaProjectCode(title, month);
  const problem = titleProblemText(title);
  const valid = title.trim() !== "" && problem === null && code !== null;

  const save = async () => {
    setBusy(true);
    setError(null);
    setExisting(null);
    try {
      const result = await mediatarApi.createProject(token, {
        title: title.trim(),
        month,
      });
      if (result.created) onOpen(result.project);
      else setExisting(result.project);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? projectErrorMessage(cause.status, cause.code)
          : projectErrorMessage(null),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Új videóprojekt"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-lg flex-col gap-3 overflow-auto rounded-2xl bg-white p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            Új videóprojekt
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
        {error ? <Alert variant="danger" title={error} /> : null}
        <PilotInput
          aria-label="A videó címe"
          value={title}
          onChange={(value) => {
            setTitle(value);
            setExisting(null);
          }}
          placeholder="A videó címe, például Kalcium alapok"
          className="h-10"
        />
        {problem ? <p className="text-xs text-red-700">{problem}</p> : null}
        <PilotSelect
          chevron
          aria-label="Hónap"
          value={month}
          onChange={(value) => {
            setMonth(value);
            setExisting(null);
          }}
          className="[&_select]:h-10"
        >
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </PilotSelect>
        <div className="rounded-lg border border-pilot-grey-200 bg-pilot-grey-50 p-3 text-sm">
          <div className="text-xs text-pilot-grey-500">A mappa neve lesz</div>
          <div
            aria-label="A mappa neve"
            className="break-all font-mono text-pilot-grey-900"
          >
            {code ?? "a cím és a hónap adja"}
          </div>
          <p className="mt-1 text-xs text-pilot-grey-500">
            Kisbetű, ékezet nélkül, kötőjellel: Macen, iPaden, a NAS-on és
            linkben is ugyanaz. A kód utólag nem változik, a cím igen.
            Legfeljebb {MEDIA_PROJECT_TITLE_MAX} karakteres cím.
          </p>
        </div>
        {existing ? (
          <Alert
            title={`Ilyen cím és hónap már van: ${existing.title}`}
            description={
              existing.archivedAt
                ? "A mappa neve ugyanaz lenne, ezért nem készült második projekt. A meglévő archivált: megnyitva visszaállíthatod."
                : "A mappa neve ugyanaz lenne, ezért nem készült második projekt."
            }
            action={
              <PilotButton variant="secondary" onClick={() => onOpen(existing)}>
                Megnyitás
              </PilotButton>
            }
          />
        ) : null}
        <div className="flex justify-end gap-2">
          <PilotButton variant="secondary" disabled={busy} onClick={onClose}>
            Mégsem
          </PilotButton>
          <PilotButton disabled={busy || !valid} onClick={() => void save()}>
            Létrehozás
          </PilotButton>
        </div>
      </div>
    </div>
  );
}
