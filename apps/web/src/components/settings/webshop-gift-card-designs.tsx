"use client";

import { PilotButton, PilotCard, PilotInput } from "@acropora/ui";
import {
  parseWebshopGiftCardDesignsInput,
  WEBSHOP_GIFT_CARD_DESIGN_LIMITS,
  type WebshopGiftCardDesign,
  type WebshopGiftCardDesignInput,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { webshopGiftCardsApi } from "@/lib/api/webshop-gift-cards";

/**
 * AZ AJÁNDÉKKÁRTYA DIZÁJNJAI (kártya fc2b3d19, S3): amit a vevő a kirakat ajándékkártya-oldalán választ, és amit a címzett levele
 * mutat. A lista sorrendje a lap sorrendje; a mentés a teljes listát írja a webshopba. Amit a listából kiveszel, az a webshopban
 * inaktív lesz (nem törlődik, mert a megvett kártya a dizájnjára hivatkozik), és lent visszavehető. Egy meglévő dizájn azonosítója
 * nem írható át: az új azonosító új dizájn lenne, a régi pedig kivonódna.
 */

type Row = WebshopGiftCardDesignInput & { existing: boolean };

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

const rowOf = (d: WebshopGiftCardDesign): Row => ({
  slug: d.slug,
  nameHu: d.nameHu,
  nameEn: d.nameEn,
  imageUrl: d.imageUrl,
  existing: true,
});

/** Csak a webshop saját https képe vagy bolti útja látszik előnézetként (bolti útnál a teszt kirakat címe nélkül nincs kép). */
const previewOf = (url: string | null) =>
  url && /^https:\/\/[^\s]+$/.test(url) ? url : null;

export function WebshopGiftCardDesigns({ token }: { token: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [retired, setRetired] = useState<WebshopGiftCardDesign[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = useCallback((designs: WebshopGiftCardDesign[]) => {
    setRows(designs.filter((d) => d.active).map(rowOf));
    setRetired(designs.filter((d) => !d.active));
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    webshopGiftCardsApi
      .designs(token, abort.signal)
      .then((answer) => show(answer.designs))
      .catch((cause) => {
        if (!abort.signal.aborted)
          setError(message(cause, "A dizájnok most nem tölthetők be."));
      });
    return () => abort.abort();
  }, [token, show]);

  const change = (index: number, patch: Partial<Row>) => {
    setSaved(false);
    setRows((current) =>
      (current ?? []).map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    );
  };

  const move = (index: number, by: -1 | 1) => {
    setSaved(false);
    setRows((current) => {
      const next = [...(current ?? [])];
      const target = index + by;
      if (target < 0 || target >= next.length) return next;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  };

  const remove = (index: number) => {
    setSaved(false);
    setRows((current) => (current ?? []).filter((_, i) => i !== index));
  };

  const add = (row: Row) => {
    setSaved(false);
    setRows((current) => [...(current ?? []), row]);
  };

  const save = async () => {
    if (!rows) return;
    setError(null);
    setSaved(false);
    const parsed = parseWebshopGiftCardDesignsInput({ designs: rows });
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      show(
        (await webshopGiftCardsApi.saveDesigns(token, parsed.value)).designs,
      );
      setSaved(true);
    } catch (cause) {
      setError(message(cause, "A dizájnok mentése nem sikerült."));
    } finally {
      setBusy(false);
    }
  };

  const fieldError = (key: string) =>
    errors[key] ? (
      <span className="text-xs font-medium text-pilot-red-700">
        {errors[key]}
      </span>
    ) : null;

  const full = (rows?.length ?? 0) >= WEBSHOP_GIFT_CARD_DESIGN_LIMITS.count;
  const offered = new Set((rows ?? []).map((row) => row.slug));

  return (
    <PilotCard className="space-y-4 p-5" aria-label="Kártyadizájnok">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          Kártyadizájnok
        </h2>
        <p className="text-sm text-pilot-grey-600">
          A vevő ezek közül választ a kirakat ajándékkártya-oldalán, és a
          kiválasztott képe megy a címzett levelében. Legfeljebb{" "}
          {WEBSHOP_GIFT_CARD_DESIGN_LIMITS.count} dizájn, ebben a sorrendben.
          Amíg egy sincs, a kirakat a saját próbakártyáit mutatja.
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-pilot-red-700">
          {error}
        </p>
      ) : null}
      {errors.designs ? (
        <p role="alert" className="text-sm font-medium text-pilot-red-700">
          {errors.designs}
        </p>
      ) : null}
      {rows === null && !error ? (
        <div
          aria-busy="true"
          className="h-24 animate-pulse rounded-xl bg-pilot-grey-100"
        />
      ) : null}
      {rows?.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">Még nincs dizájn.</p>
      ) : null}
      {(rows ?? []).map((row, index) => (
        <div
          key={`${index}-${row.existing ? row.slug : "uj"}`}
          className="grid grid-cols-1 gap-3 rounded-lg border border-pilot-grey-200 p-3 sm:grid-cols-[96px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_auto]"
          data-testid={`dizajn-sor-${index}`}
        >
          <div className="h-16 w-24 overflow-hidden rounded bg-pilot-grey-100">
            {previewOf(row.imageUrl) ? (
              // a webshop képe, előnézetnek: nem a Next képe, mert a cím a webshopé
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewOf(row.imageUrl)!}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : null}
          </div>
          <label className="flex flex-col gap-1 text-sm text-pilot-grey-700">
            Azonosító
            <PilotInput
              aria-label={`${index + 1}. dizájn azonosítója`}
              value={row.slug}
              disabled={row.existing}
              onChange={(value) => change(index, { slug: value })}
            />
            {fieldError(`designs.${index}.slug`)}
          </label>
          <label className="flex flex-col gap-1 text-sm text-pilot-grey-700">
            Név (magyar)
            <PilotInput
              aria-label={`${index + 1}. dizájn magyar neve`}
              value={row.nameHu}
              onChange={(value) => change(index, { nameHu: value })}
            />
            {fieldError(`designs.${index}.nameHu`)}
          </label>
          <label className="flex flex-col gap-1 text-sm text-pilot-grey-700">
            Név (angol)
            <PilotInput
              aria-label={`${index + 1}. dizájn angol neve`}
              value={row.nameEn}
              onChange={(value) => change(index, { nameEn: value })}
            />
            {fieldError(`designs.${index}.nameEn`)}
          </label>
          <label className="flex flex-col gap-1 text-sm text-pilot-grey-700">
            Kép címe
            <PilotInput
              aria-label={`${index + 1}. dizájn képének címe`}
              value={row.imageUrl ?? ""}
              onChange={(value) => change(index, { imageUrl: value || null })}
            />
            {fieldError(`designs.${index}.imageUrl`)}
          </label>
          <div className="flex items-end gap-1">
            <PilotButton
              variant="ghost"
              aria-label={`${index + 1}. dizájn feljebb`}
              disabled={busy || index === 0}
              onClick={() => move(index, -1)}
            >
              ↑
            </PilotButton>
            <PilotButton
              variant="ghost"
              aria-label={`${index + 1}. dizájn lejjebb`}
              disabled={busy || index === (rows?.length ?? 0) - 1}
              onClick={() => move(index, 1)}
            >
              ↓
            </PilotButton>
            <PilotButton
              variant="ghost"
              aria-label={`${index + 1}. dizájn kivétele`}
              disabled={busy}
              onClick={() => remove(index)}
            >
              Kivétel
            </PilotButton>
          </div>
        </div>
      ))}
      {rows ? (
        <div className="flex flex-wrap gap-2">
          <PilotButton
            variant="secondary"
            disabled={busy || full}
            onClick={() =>
              add({
                slug: "",
                nameHu: "",
                nameEn: "",
                imageUrl: null,
                existing: false,
              })
            }
          >
            Új dizájn
          </PilotButton>
          <PilotButton disabled={busy} onClick={() => void save()}>
            Dizájnok mentése
          </PilotButton>
          {saved ? (
            <span
              role="status"
              className="self-center text-sm text-pilot-grey-600"
            >
              Mentve, a kirakat a következő betöltéskor mutatja.
            </span>
          ) : null}
        </div>
      ) : null}
      {retired.filter((d) => !offered.has(d.slug)).length ? (
        <div className="space-y-2 border-t border-pilot-grey-200 pt-3">
          <h3 className="text-sm font-semibold text-pilot-grey-900">
            Kivont dizájnok
          </h3>
          <p className="text-xs text-pilot-grey-600">
            A már megvett kártyák ezekre is hivatkozhatnak; a kirakat nem
            kínálja őket.
          </p>
          <ul className="space-y-1">
            {retired
              .filter((d) => !offered.has(d.slug))
              .map((d) => (
                <li
                  key={d.slug}
                  className="flex items-center gap-3 text-sm text-pilot-grey-700"
                >
                  <span>
                    {d.nameHu} ({d.slug})
                  </span>
                  <PilotButton
                    variant="ghost"
                    aria-label={`${d.slug} visszavétele`}
                    disabled={busy || full}
                    onClick={() => add(rowOf(d))}
                  >
                    Visszavétel
                  </PilotButton>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </PilotCard>
  );
}
