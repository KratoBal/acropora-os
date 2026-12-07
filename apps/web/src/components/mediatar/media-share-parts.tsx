"use client";

import { PilotButton, PilotInput, PilotSelect } from "@acropora/ui";
import {
  MEDIA_SHARE_DEFAULT_DAYS,
  type MediaShareLinkView,
} from "@acropora/types";
import { useState } from "react";

import { ApiError } from "@/lib/api/client";
import {
  MEDIA_SHARE_DAY_CHOICES,
  MEDIA_SHARE_STATE_LABELS,
  formatShareTime,
  shareDaysLabel,
  shareErrorMessage,
} from "./media-share-format";

/**
 * A MEGOSZTÁS KÖZÖS DARABJAI (os-mediatar-menu): az űrlap, a kész link és a linkek listája. A kép megosztása (`MediaSharePanel`) és az album
 * megosztása (`MediaAlbumShareDialog`) ugyanazokat a szabályokat mutatja ugyanúgy, ezért egy helyen állnak: lejárat (alapból 7 nap, legfeljebb
 * 30), nem kötelező jelszó, letöltés alapból tiltva.
 */

export interface ShareFormValues {
  days: number;
  password: string;
  allowDownload: boolean;
  description: string;
  /** The acknowledgement checkbox (only when the form asks for one). */
  acknowledged: boolean;
}

/** Az űrlap értékei a kérés közös mezőibe: az üres jelszó és megjegyzés nem megy a kérésbe, a megjegyzés vágott. */
export function shareFieldsOf(values: ShareFormValues) {
  return {
    expiresInDays: values.days,
    allowDownload: values.allowDownload,
    ...(values.password ? { password: values.password } : {}),
    ...(values.description.trim()
      ? { description: values.description.trim() }
      : {}),
  };
}

/** Egy hiba a megosztás mondatában: a szerver szövege angol, és nem a felhasználónak való. */
export function shareErrorOf(cause: unknown): string {
  return cause instanceof ApiError
    ? shareErrorMessage(cause.status, cause.code)
    : shareErrorMessage(null, null);
}

export function ShareForm({
  busy,
  onCreate,
  defaultDays = MEDIA_SHARE_DEFAULT_DAYS,
  acknowledge,
}: {
  busy: boolean;
  onCreate: (values: ShareFormValues) => Promise<void>;
  /** The expiry the form starts with (7 for pictures, 3 for an album). */
  defaultDays?: number;
  /** A sentence the sender must tick before the link is made (the album link). */
  acknowledge?: string;
}) {
  const [days, setDays] = useState(defaultDays);
  const [acknowledged, setAcknowledged] = useState(false);
  const [password, setPassword] = useState("");
  const [allowDownload, setAllowDownload] = useState(false);
  const [description, setDescription] = useState("");
  const tooShort = password !== "" && password.length < 4;

  return (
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
      {acknowledge !== undefined ? (
        <label className="flex cursor-pointer items-start gap-2 text-sm text-pilot-grey-900">
          <input
            type="checkbox"
            className="mt-1"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          {acknowledge}
        </label>
      ) : null}
      <PilotButton
        variant="secondary"
        disabled={
          busy || tooShort || (acknowledge !== undefined && !acknowledged)
        }
        onClick={() =>
          void onCreate({
            days,
            password,
            allowDownload,
            description,
            acknowledged,
          }).then(
            () => {
              setPassword("");
              setDescription("");
            },
            () => undefined,
          )
        }
      >
        Link készítése
      </PilotButton>
      {tooShort ? (
        <p className="text-xs text-pilot-grey-500">
          A jelszó legalább 4 karakter.
        </p>
      ) : null}
    </div>
  );
}

/** A most elkészült link: a lejárat és a cím elöl, hogy a küldő rögtön átmásolhassa. */
export function ShareMade({
  link,
  copied,
  onCopy,
}: {
  link: MediaShareLinkView;
  copied: string | null;
  onCopy: (link: MediaShareLinkView) => void;
}) {
  return (
    <div
      role="status"
      className="space-y-1 rounded-lg border border-pilot-grey-200 bg-pilot-grey-50 p-2 text-sm"
    >
      <p className="font-medium text-pilot-grey-900">
        Kész a link, {formatShareTime(link.expiresAt)}-ig él.
      </p>
      <div className="flex items-center gap-2">
        <input
          readOnly
          aria-label="A link címe"
          value={link.url}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 rounded-md border border-pilot-grey-200 bg-white px-2 py-1 text-xs"
        />
        <PilotButton variant="secondary" onClick={() => onCopy(link)}>
          Másolás
        </PilotButton>
      </div>
      {copied === link.id ? (
        <p className="text-xs text-pilot-grey-500">Átmásolva.</p>
      ) : null}
    </div>
  );
}

/** A linkek listája: az állapot, a lejárat, a készítő és a beállítások; az aktív linknek van másolás és visszavonás gombja. */
export function ShareLinkItems({
  links,
  busy,
  copied,
  onCopy,
  onAskRevoke,
}: {
  links: readonly MediaShareLinkView[];
  busy: boolean;
  copied: string | null;
  onCopy: (link: MediaShareLinkView) => void;
  onAskRevoke: (link: MediaShareLinkView) => void;
}) {
  return (
    <ul className="space-y-2">
      {links.map((link) => (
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
          {link.albumName ? (
            <p className="text-xs font-medium text-pilot-grey-700">
              Album: {link.albumName}
            </p>
          ) : null}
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
                onClick={() => onCopy(link)}
                aria-label={`Másolás: ${formatShareTime(link.expiresAt)}-ig élő link`}
              >
                {copied === link.id ? "Átmásolva" : "Cím másolása"}
              </PilotButton>
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => onAskRevoke(link)}
                aria-label={`Visszavonás: ${formatShareTime(link.expiresAt)}-ig élő link`}
              >
                Visszavonás
              </PilotButton>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** A vágólapra másolás: ahol nem elérhető (nem biztonságos oldal, tiltott jog), a cím a mezőben kijelölhető marad. */
export async function copyShareUrl(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}
