"use client";

import {
  Alert,
  ConfirmDialog,
  PilotButton,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import {
  MEDIA_SHARE_DEFAULT_DAYS,
  type MediaShareLinkView,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import {
  MEDIA_SHARE_DAY_CHOICES,
  MEDIA_SHARE_STATE_LABELS,
  formatShareTime,
  shareDaysLabel,
  shareErrorMessage,
} from "./media-share-format";

/**
 * EGY KÉP MEGOSZTÁSA LINKKEL (os-mediatar-menu; a szabályok acrobot döntései, 68170). A link a képet bárkinek megmutatja, aki ismeri a
 * címét, ezért a szabályok az OS-éi: a lejárat kötelező (alapból 7 nap, legfeljebb 30), a jelszó nem kötelező és sehol nem marad meg, a
 * letöltés alapból tilos, és a kép saját adatai (a helye is) nem látszanak. A létrehozás és a visszavonás naplósor. A visszavonás előtt a
 * panel kérdez: a fogadó onnantól nem látja a képet. A panel csak a mediatar.share jogúnak jelenik meg: a cím a titok.
 */
export function MediaSharePanel({
  token,
  assetId,
}: {
  token: string;
  assetId: string;
}) {
  const [links, setLinks] = useState<MediaShareLinkView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState(MEDIA_SHARE_DEFAULT_DAYS);
  const [password, setPassword] = useState("");
  const [allowDownload, setAllowDownload] = useState(false);
  const [description, setDescription] = useState("");
  // a most elkészült link: a cím itt látszik elöl, hogy a küldő rögtön átmásolhassa
  const [made, setMade] = useState<MediaShareLinkView | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // a link, aminek a visszavonása a kérdés válaszára vár
  const [asking, setAsking] = useState<MediaShareLinkView | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(await mediatarApi.shares(token, assetId, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? shareErrorMessage(cause.status, cause.code)
            : shareErrorMessage(null, null),
        );
      }
    },
    [assetId, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLinks(null);
    setError(null);
    setMade(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? shareErrorMessage(cause.status, cause.code)
          : shareErrorMessage(null, null),
      );
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: MediaShareLinkView) => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(link.id);
    } catch {
      // a vágólap nem elérhető (nem biztonságos oldal, tiltott jog): a cím látszik a mezőben, kézzel is kijelölhető
      setCopied(null);
    }
  };

  return (
    <section
      aria-label="Megosztás linkkel"
      className="space-y-2 border-t border-pilot-grey-200 pt-3"
    >
      <h3 className="text-xs font-medium text-pilot-grey-500">
        Megosztás linkkel
      </h3>
      {error ? <Alert variant="danger" title={error} /> : null}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <PilotSelect
            chevron
            aria-label="Meddig él a link"
            value={String(days)}
            onChange={(value) => setDays(Number(value))}
            className="min-w-[130px] flex-[1_1_130px] [&_select]:h-10"
          >
            {MEDIA_SHARE_DAY_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {shareDaysLabel(choice)}
              </option>
            ))}
          </PilotSelect>
          <div className="min-w-[150px] flex-[2_1_170px]">
            <PilotInput
              aria-label="Jelszó (nem kötelező)"
              value={password}
              onChange={setPassword}
              placeholder="Jelszó (nem kötelező)"
              className="h-10"
            />
          </div>
        </div>
        <PilotInput
          aria-label="Megjegyzés a linkhez (nem kötelező)"
          value={description}
          onChange={setDescription}
          placeholder="Megjegyzés (nem kötelező)"
          className="h-10"
        />
        <label className="flex cursor-pointer items-center gap-2 text-sm text-pilot-grey-700">
          <input
            type="checkbox"
            checked={allowDownload}
            onChange={(event) => setAllowDownload(event.target.checked)}
          />
          A fogadó le is töltheti az eredeti fájlt
        </label>
        <PilotButton
          variant="secondary"
          disabled={busy || (password !== "" && password.length < 4)}
          onClick={() =>
            void act(async () => {
              const link = await mediatarApi.createShare(token, {
                assetIds: [assetId],
                expiresInDays: days,
                allowDownload,
                ...(password ? { password } : {}),
                ...(description.trim()
                  ? { description: description.trim() }
                  : {}),
              });
              setMade(link);
              setCopied(null);
              setPassword("");
              setDescription("");
            })
          }
        >
          Link készítése
        </PilotButton>
        {password !== "" && password.length < 4 ? (
          <p className="text-xs text-pilot-grey-500">
            A jelszó legalább 4 karakter.
          </p>
        ) : null}
      </div>

      {made ? (
        <div
          role="status"
          className="space-y-1 rounded-lg border border-pilot-grey-200 bg-pilot-grey-50 p-2 text-sm"
        >
          <p className="font-medium text-pilot-grey-900">
            Kész a link, {formatShareTime(made.expiresAt)}-ig él.
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="A link címe"
              value={made.url}
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 rounded-md border border-pilot-grey-200 bg-white px-2 py-1 text-xs"
            />
            <PilotButton variant="secondary" onClick={() => void copy(made)}>
              Másolás
            </PilotButton>
          </div>
          {copied === made.id ? (
            <p className="text-xs text-pilot-grey-500">Átmásolva.</p>
          ) : null}
        </div>
      ) : null}

      {links === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {links?.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Ezt a képet még nem osztotta meg senki linkkel.
        </p>
      ) : null}
      <ul className="space-y-2">
        {links?.map((link) => (
          <li
            key={link.id}
            className="space-y-1 rounded-lg border border-pilot-grey-200 p-2 text-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={
                  link.state === "ACTIVE"
                    ? "font-medium text-pilot-grey-900"
                    : "text-pilot-grey-500"
                }
              >
                {MEDIA_SHARE_STATE_LABELS[link.state]}
              </span>
              <span className="text-xs text-pilot-grey-500">
                {link.state === "REVOKED" && link.revokedAt
                  ? `visszavonta: ${link.revokedByName ?? "ismeretlen"}, ${formatShareTime(link.revokedAt)}`
                  : `lejár: ${formatShareTime(link.expiresAt)}`}
              </span>
            </div>
            <p className="text-xs text-pilot-grey-600">
              Készítette: {link.createdByName ?? "ismeretlen"},{" "}
              {formatShareTime(link.createdAt)}
              {link.hasPassword ? ", jelszóval" : ""}
              {link.allowDownload ? ", letölthető" : ""}
              {link.description ? `, ${link.description}` : ""}
            </p>
            {link.state === "ACTIVE" ? (
              <div className="flex flex-wrap gap-2">
                <PilotButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void copy(link)}
                  aria-label={`Másolás: ${formatShareTime(link.expiresAt)}-ig élő link`}
                >
                  {copied === link.id ? "Átmásolva" : "Cím másolása"}
                </PilotButton>
                <PilotButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setAsking(link)}
                  aria-label={`Visszavonás: ${formatShareTime(link.expiresAt)}-ig élő link`}
                >
                  Visszavonás
                </PilotButton>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={asking !== null}
        title="Visszavonod a linket?"
        consequence="Aki a címet ismeri, onnantól nem látja a képet. A link nem éleszthető fel újra."
        recovery="Új link készíthető ugyanerre a képre, új címmel. A visszavonás a naplóban megmarad."
        confirmLabel="Visszavonás"
        busy={busy}
        onConfirm={() =>
          asking &&
          void act(async () => {
            await mediatarApi.revokeShare(token, asking.id);
            setAsking(null);
          })
        }
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}
