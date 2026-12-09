"use client";

import {
  Alert,
  ConfirmDialog,
  PilotButton,
  PilotInput,
  PilotPageHeader,
  Skeleton,
  Textarea,
} from "@acropora/ui";
import { hasPermission, PERMISSIONS } from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import {
  mediaErasureApi,
  type MediaErasurePreview,
  type MediaErasureRecord,
  type MediaErasureRequestView,
} from "@/lib/api/mediatar-erasure";
import {
  ERASURE_MAX_ASSETS,
  ERASURE_REFERENCE_PATTERN,
  erasureErrorMessage,
  erasureStateLabel,
  erasureTracesLabel,
  parseErasureIds,
} from "./media-erasure-format";
import { MediaImage } from "./media-image";
import { formatShareTime } from "./media-share-format";
import { formatTaken, mediaErrorMessage } from "./mediatar-format";

/** A hiba mondata: a fotótár saját hibája (502, 503) a fotótár mondatát kapja, a kérésé a kérését. */
function sentenceOf(cause: unknown): string {
  if (
    cause instanceof ApiError &&
    (cause.status === 502 || cause.status === 503)
  )
    return mediaErrorMessage(cause.code);
  if (cause instanceof ApiError && cause.status === 403)
    return "A törlési kérésekhez nincs jogod.";
  return erasureErrorMessage(cause instanceof ApiError ? cause.code : null);
}

/**
 * A TÖRLÉSI KÉRÉSEK (os-mediatar-eltunt-kepek PR 3, a képernyő: kártya e3c2977b, barracuda P2 69298). Egy személy kérésére a képek
 * törlése az OS-ből. A beírt azonosítókra ELŐBB előnézet jön (a kép, a neve, a dátuma), és a kérés csak azokra a képekre megy, amelyeket
 * az előnézet mutatott: egy elírt azonosító, ami egy másik képet nevez meg, itt látszik, nem a törlés után. Amit a fotótár nem mutat,
 * az megállítja a kérést. A jog a megosztásé (mediatar.view, tag és share: OWNER, ADMIN), mint a szerveré.
 */
export function MediaErasurePage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canErase = Boolean(
    session &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW) &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_TAG) &&
    hasPermission(session.user, PERMISSIONS.MEDIATAR_SHARE),
  );
  const [idsText, setIdsText] = useState("");
  const [reference, setReference] = useState("");
  const [preview, setPreview] = useState<MediaErasurePreview | null>(null);
  const [unknownIds, setUnknownIds] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [made, setMade] = useState<MediaErasureRequestView | null>(null);
  const [records, setRecords] = useState<MediaErasureRecord[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const parsed = parseErasureIds(idsText);
  const referenceOk = ERASURE_REFERENCE_PATTERN.test(reference);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setListError(null);
        setRecords(await mediaErasureApi.list(token, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setListError(sentenceOf(cause));
      }
    },
    [token],
  );

  useEffect(() => {
    if (!canErase) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [canErase, load]);

  // the preview is for exactly the ids it was asked for: a changed list asks again
  const changeIds = (text: string) => {
    setIdsText(text);
    setPreview(null);
    setUnknownIds([]);
    setFormError(null);
  };

  const askPreview = async () => {
    setBusy(true);
    setFormError(null);
    setMade(null);
    try {
      const result = await mediaErasureApi.preview(token, parsed.ids);
      if (result.kind === "unknown") {
        setPreview(null);
        setUnknownIds(result.unknownAssetIds);
      } else {
        setUnknownIds([]);
        setPreview(result.preview);
      }
    } catch (cause) {
      setPreview(null);
      setFormError(sentenceOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const view = await mediaErasureApi.request(token, {
        assetIds: preview.assets.map((asset) => asset.id),
        reference,
        confirmHash: preview.confirmHash,
      });
      setAsking(false);
      setMade(view);
      setIdsText("");
      setReference("");
      setPreview(null);
      await load();
    } catch (cause) {
      setAsking(false);
      // the pictures changed since the preview: the old preview is not what the server would erase any more
      if (
        cause instanceof ApiError &&
        (cause.code === "preview_changed" || cause.code === "unknown_assets")
      )
        setPreview(null);
      setFormError(sentenceOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const markDone = async (record: MediaErasureRecord) => {
    setRowError((errors) => ({ ...errors, [record.id]: "" }));
    try {
      await mediaErasureApi.immichDone(token, record.id);
      await load();
    } catch (cause) {
      setRowError((errors) => ({ ...errors, [record.id]: sentenceOf(cause) }));
    }
  };

  const header = (
    <>
      <PilotBackLink href="/mediatar">Mediatár</PilotBackLink>
      <PilotPageHeader
        title="Törlési kérések"
        description="Egy személy kérésére képek törlése az OS-ből. A képek az Immichben maradnak, amíg ott is ki nem törlöd őket: ez a lépés a te feladatod lesz, 72 órán belül."
      />
    </>
  );

  if (!canErase)
    return (
      <PilotThemeRoot theme="light" className="space-y-6">
        {header}
        <Alert variant="danger" title="A törlési kérésekhez nincs jogod" />
      </PilotThemeRoot>
    );

  const canPreview =
    parsed.ids.length > 0 &&
    parsed.invalid.length === 0 &&
    !parsed.tooMany &&
    !busy;

  return (
    <PilotThemeRoot theme="light" className="space-y-6">
      {header}

      <section
        className="space-y-4 rounded-2xl border border-pilot-grey-200 bg-white p-5"
        aria-label="Új törlési kérés"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Új törlési kérés
        </h2>
        <Textarea
          aria-label="Képazonosítók"
          rows={4}
          value={idsText}
          onChange={(event) => changeIds(event.target.value)}
          placeholder="A képek fotótári azonosítói, soronként egy (a kép adatlapjáról másolható)"
        />
        {parsed.invalid.length > 0 ? (
          <Alert
            variant="danger"
            title={`Nem képazonosító: ${parsed.invalid.slice(0, 5).join(", ")}${parsed.invalid.length > 5 ? " …" : ""}`}
          />
        ) : null}
        {parsed.tooMany ? (
          <Alert
            variant="danger"
            title={`Egy kérés legfeljebb ${ERASURE_MAX_ASSETS} képet törölhet; most ${parsed.ids.length} van a listán.`}
          />
        ) : null}
        <PilotInput
          aria-label="Hivatkozás"
          value={reference}
          onChange={setReference}
          placeholder="A kérés ügy- vagy dátumazonosítója, például JEGY-4512 vagy 2026-12-08 (nem név)"
          className="h-10"
        />
        {reference && !referenceOk ? (
          <p className="text-xs text-pilot-red-700">
            Nagybetűs előtag és kötőjel (nem kötelező), utána számok, köztük . /
            - lehet, legfeljebb 40 karakter, például JEGY-4512 vagy 2026-12-08:
            ügyazonosító, nem név.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <PilotButton
            variant="secondary"
            disabled={!canPreview}
            onClick={() => void askPreview()}
          >
            Előnézet
          </PilotButton>
          <PilotButton
            variant="danger"
            disabled={!preview || !referenceOk || busy}
            onClick={() => setAsking(true)}
          >
            Törlési kérés elküldése
          </PilotButton>
        </div>
        {formError ? <Alert variant="danger" title={formError} /> : null}
        {unknownIds.length > 0 ? (
          <Alert
            variant="danger"
            title={`Ezeket sem a fotótár, sem az OS nem ismeri (elírt vagy már törölt azonosító): ${unknownIds.join(", ")}`}
          />
        ) : null}
        {preview ? (
          <div className="space-y-2">
            <p className="text-sm text-pilot-grey-700">
              Ezt a {preview.assets.length} képet törli a kérés. Nézd meg
              mindet: csak ezekre megy.
            </p>
            <ul
              className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6"
              aria-label="A törlendő képek"
            >
              {preview.assets.map((asset) =>
                asset.shown ? (
                  <li key={asset.id} className="space-y-1 text-xs">
                    <MediaImage
                      token={token}
                      assetId={asset.id}
                      size="thumbnail"
                      alt={asset.fileName}
                      className="aspect-square w-full rounded-lg object-cover"
                    />
                    <p className="truncate font-medium text-pilot-grey-900">
                      {asset.fileName}
                    </p>
                    <p className="text-pilot-grey-600">
                      {formatTaken(asset.takenAt)}
                    </p>
                  </li>
                ) : (
                  <li key={asset.id} className="space-y-1 text-xs">
                    {/* the library no longer shows it: no thumbnail, what the OS keeps of it instead (barracuda on #3349) */}
                    <div className="flex aspect-square w-full items-center justify-center rounded-lg border border-dashed border-pilot-grey-300 p-2 text-center text-pilot-grey-600">
                      A fotótár már nem mutatja
                    </div>
                    <p className="truncate font-medium text-pilot-grey-900">
                      {asset.traces.fileName ?? asset.id}
                    </p>
                    <p className="text-pilot-grey-600">
                      {erasureTracesLabel(asset.traces)}
                    </p>
                  </li>
                ),
              )}
            </ul>
          </div>
        ) : null}
        {made ? (
          <Alert
            variant="info"
            title={`A kérés elkészült (${made.reference}): ${made.assetIds.length} kép törölve az OS-ből, ${made.linksRevoked.length} link visszavonva.`}
            description={`Az Immich-lépés a te feladatod, határidő: ${formatShareTime(made.immichStepDueAt)}.${made.linksFailed.length > 0 ? ` Ezeket a linkeket kézzel kell visszavonni: ${made.linksFailed.join(", ")}.` : ""}`}
          />
        ) : null}
      </section>

      <ConfirmDialog
        open={asking && preview !== null}
        title={`Törlöd ezt a ${preview?.assets.length ?? 0} képet az OS-ből?`}
        consequence="Az OS azonnal elfelejti a képeket (címkék, kapcsolatok, adatok), és visszavonja minden linket, amely mutatta őket. A képek ezután az Immichben is törlendők, ez a te feladatod lesz."
        recovery="Nem vonható vissza: a törölt kép az OS-be nem kerül vissza, a visszavont link nem éleszthető fel."
        confirmLabel="Végleges törlés"
        busy={busy}
        onConfirm={() => void send()}
        onCancel={() => setAsking(false)}
      />

      <section className="space-y-3" aria-label="A törlési kérések">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Korábbi kérések
        </h2>
        {listError ? <Alert variant="danger" title={listError} /> : null}
        {!records && !listError ? (
          <Skeleton className="h-24 w-full" />
        ) : records && records.length === 0 ? (
          <p className="rounded-2xl border border-pilot-grey-200 bg-white p-5 text-sm text-pilot-grey-600">
            Még nem volt törlési kérés.
          </p>
        ) : records ? (
          <ul className="divide-y divide-pilot-grey-200 rounded-2xl border border-pilot-grey-200 bg-white">
            {records.map((record) => (
              <li key={record.id} className="space-y-2 p-4 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <span className="font-medium text-pilot-grey-900">
                    {record.reference}
                  </span>
                  <span>{formatShareTime(record.requestedAt)}</span>
                  <span>{record.assetIds.length} kép</span>
                  <span
                    className={
                      record.overdue
                        ? "font-medium text-pilot-red-700"
                        : "text-pilot-grey-600"
                    }
                  >
                    {erasureStateLabel(record)}
                  </span>
                  {record.state === "waiting_in_immich" ? (
                    <span className="text-pilot-grey-600">
                      határidő: {formatShareTime(record.immichStepDueAt)}
                    </span>
                  ) : null}
                  {record.state === "waiting_in_immich" ? (
                    <PilotButton
                      variant="secondary"
                      onClick={() => void markDone(record)}
                    >
                      Immich-lépés kész
                    </PilotButton>
                  ) : null}
                </div>
                {record.linksFailed.length > 0 ? (
                  <p className="text-pilot-grey-700">
                    Kézzel visszavonandó linkek: {record.linksFailed.join(", ")}
                  </p>
                ) : null}
                {rowError[record.id] ? (
                  <Alert variant="danger" title={rowError[record.id]!} />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </PilotThemeRoot>
  );
}
