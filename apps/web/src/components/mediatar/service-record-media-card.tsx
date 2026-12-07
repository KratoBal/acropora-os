"use client";

import { Alert, ConfirmDialog, PilotButton } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type MediaLinkView,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ApiError } from "@/lib/api/client";
import { mediatarApi } from "@/lib/api/mediatar";
import { MediaImage } from "./media-image";
import { MediaPickerDialog } from "./media-picker-dialog";
import { mediaErrorMessage } from "./mediatar-format";

const STATE_TEXT: Record<Exclude<MediaLinkView["assetState"], "ok">, string> = {
  missing: "A kép már nincs a fotótárban.",
  unavailable: "A fotótár most nem érhető el, a kép nem látszik.",
};

/**
 * A HIBAJEGY VAGY A MUNKALAP KÉPEI A MEDIATÁRBÓL (os-mediatar-szerviz-foto; acrobot 68282, 68285): a rekordhoz kapcsolt fotók és videók
 * bélyegképei. A kép a KAPCSOLATON át jön (`MediaImage linkId`), ezért a mediatar.view nélküli szervizes is látja a saját rekordja képeit;
 * a könyvtár nem nyílik meg neki. Kapcsolni csak az tud, akinek a service.manage ÉS a mediatar.view joga megvan (a könyvtárból választ),
 * leválasztani a service.manage-gel (előbb kérdez: a kép a könyvtárban marad, csak a kapcsolat szűnik meg). A szerviz-kapcsolat CSAK BELSŐ
 * felhasználóé: a szerver a partner fiókot elutasítja, és a kártya a partnernek meg sem jelenik (a hívó dönti el, `visible`).
 */
export function ServiceRecordMediaCard({
  token,
  subjectType,
  subjectId,
  canLink,
  canRemove,
}: {
  token: string;
  subjectType: "SERVICE_JOB" | "WORKSHEET";
  subjectId: string;
  /** service.manage ÉS mediatar.view: kép választása a könyvtárból. */
  canLink: boolean;
  /** service.manage: a kapcsolat leválasztása. */
  canRemove: boolean;
}) {
  const [links, setLinks] = useState<MediaLinkView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState<MediaLinkView | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setLinks(
          await mediatarApi.links(token, subjectType, subjectId, signal),
        );
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof ApiError
            ? mediaErrorMessage(cause.code)
            : "A képek nem tölthetők be.",
        );
      }
    },
    [subjectId, subjectType, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLinks(null);
    setError(null);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const taken = useMemo(
    () => new Set((links ?? []).map((link) => link.assetId)),
    [links],
  );

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? mediaErrorMessage(cause.code)
          : "A művelet nem sikerült. Próbáld újra.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Képek a Mediatárból"
      className="space-y-3 rounded-xl border border-pilot-grey-100 bg-white p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Képek a Mediatárból
        </h2>
        {canLink ? (
          <PilotButton
            variant="secondary"
            disabled={busy}
            onClick={() => setPicking(true)}
          >
            Kép kapcsolása a Mediatárból
          </PilotButton>
        ) : null}
      </div>
      {error ? <Alert variant="danger" title={error} /> : null}
      {links === null && !error ? (
        <p className="text-sm text-pilot-grey-500">Betöltés…</p>
      ) : null}
      {links?.length === 0 ? (
        <p className="text-sm text-pilot-grey-500">
          Ehhez a rekordhoz még nincs kép kapcsolva a Mediatárból.
        </p>
      ) : null}
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {links?.map((link) => (
          <li key={link.id} className="space-y-1 text-sm">
            {link.assetState === "ok" && link.asset ? (
              <MediaImage
                token={token}
                assetId={link.assetId}
                linkId={link.id}
                size="thumbnail"
                alt={link.asset.description ?? link.asset.fileName}
                className="aspect-[4/3] w-full rounded-lg object-cover"
                badge={link.asset.type === "VIDEO" ? "Videó" : null}
              />
            ) : (
              <p className="rounded-lg bg-pilot-grey-100 p-3 text-xs text-pilot-grey-600">
                {
                  STATE_TEXT[
                    link.assetState === "ok" ? "unavailable" : link.assetState
                  ]
                }
              </p>
            )}
            <p className="truncate text-pilot-grey-900">
              {link.asset?.fileName ?? "Ismeretlen fájl"}
            </p>
            {link.note ? (
              <p className="text-xs text-pilot-grey-600">{link.note}</p>
            ) : null}
            {canRemove ? (
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => setAsking(link)}
                aria-label={`Leválasztás: ${link.asset?.fileName ?? link.assetId}`}
              >
                Leválasztás
              </PilotButton>
            ) : null}
          </li>
        ))}
      </ul>
      {picking ? (
        <MediaPickerDialog
          token={token}
          title="Kép kapcsolása a Mediatárból"
          taken={taken}
          onClose={() => setPicking(false)}
          onPick={(asset) => {
            setPicking(false);
            void act(() =>
              mediatarApi.createLink(token, {
                assetId: asset.id,
                subjectType,
                subjectId,
              }),
            );
          }}
        />
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        title="Leválasztod a képet erről a rekordról?"
        consequence="A kép nem látszik többé ezen a rekordon. A fájl az Immichben marad, nem törlődik."
        recovery="Visszaállítható: a képet a Mediatárból újra hozzá lehet kapcsolni."
        confirmLabel="Leválasztás"
        busy={busy}
        onConfirm={() =>
          asking &&
          void act(async () => {
            await mediatarApi.removeLink(token, asking.id);
            setAsking(null);
          })
        }
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}

/**
 * A KÁRTYA AZ OLDALAKNAK (a hibajegy, a karbantartási lap és a munkalap adatlapja): a jogokat a kártya maga oldja fel, az oldal egy sort
 * ír. Csak BELSŐ felhasználónak és service.view joggal jelenik meg: a partner fiók (ügyfél vagy szállító) sosem látja (a szerver is
 * elutasítja), akkor sem, ha a szerepe viseli a service jogokat. Kapcsolni a service.manage ÉS mediatar.view jog kell, leválasztani a
 * service.manage.
 */
export function ServiceRecordMedia({
  subjectType,
  subjectId,
}: {
  subjectType: "SERVICE_JOB" | "WORKSHEET";
  subjectId: string;
}) {
  const { session } = useAuth();
  if (!session) return null;
  const user = session.user;
  const internal =
    (user.customerId ?? null) === null && (user.supplierId ?? null) === null;
  if (!internal || !hasPermission(user, PERMISSIONS.SERVICE_VIEW)) return null;
  const manage = hasPermission(user, PERMISSIONS.SERVICE_MANAGE);
  return (
    <ServiceRecordMediaCard
      token={session.token ?? ""}
      subjectType={subjectType}
      subjectId={subjectId}
      canLink={manage && hasPermission(user, PERMISSIONS.MEDIATAR_VIEW)}
      canRemove={manage}
    />
  );
}
