"use client";
import type { WebshopMplDayCloseEntry } from "@acropora/types";
import { Alert } from "@acropora/ui";
import { useCallback, useEffect, useState } from "react";

import { PilotButton } from "@/components/pilot/pilot-ui";
import { webshopOrdersApi } from "@/lib/api/webshop-orders";
import { formatDateTimeHu } from "@/lib/format/date";
import { formatHuNumber } from "@/lib/format/number";

/**
 * THE EARLIER MPL DAY CLOSES (card 0588e52b; acrobot 84908): when, who, the closed parcels with the Posta's indicative price, and the
 * handover list again. A list the Posta gave but the OS could not save is said, not left out silently.
 */
export function MplDayCloses({ token }: { token: string }) {
  const [closes, setCloses] = useState<WebshopMplDayCloseEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (next: number) => {
      setBusy(true);
      setError(null);
      try {
        const result = await webshopOrdersApi.mplDayCloses(token, next);
        // a close made meanwhile shifts the pages: a row already here is not shown twice
        setCloses((shown) => [
          ...shown,
          ...result.items.filter((item) =>
            shown.every((row) => row.id !== item.id),
          ),
        ]);
        setTotal(result.total);
        setPage(next);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "A korábbi zárások nem tölthetők be.",
        );
      } finally {
        setBusy(false);
      }
    },
    [token],
  );
  useEffect(() => {
    void load(1);
  }, [load]);

  const openManifest = async (closeId: string, manifestId: string) => {
    setError(null);
    // the tab opens on the click itself: opened after the download it would be a blocked popup
    const tab = window.open("", "_blank");
    try {
      const url = URL.createObjectURL(
        await webshopOrdersApi.mplManifest(token, closeId, manifestId),
      );
      if (tab) tab.location.href = url;
      else window.open(url, "_blank");
    } catch (cause) {
      tab?.close();
      setError(
        cause instanceof Error
          ? cause.message
          : "A feladójegyzék nem tölthető le.",
      );
    }
  };

  return (
    <section
      aria-label="Korábbi MPL-zárások"
      className="space-y-3 rounded-xl border border-pilot-grey-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Korábbi MPL-zárások</h2>
      {error ? (
        <Alert variant="danger" title="Nem sikerült" description={error} />
      ) : null}
      {total === 0 ? (
        <p className="text-sm text-pilot-grey-700">
          Még nem volt elmentett MPL-zárás.
        </p>
      ) : null}
      <ul className="divide-y divide-pilot-grey-200">
        {closes.map((close) => (
          <li key={close.id} className="space-y-1 py-3 text-sm">
            <p className="font-medium">
              {formatDateTimeHu(close.closedAt)}
              {close.closedBy ? ` · ${close.closedBy}` : ""}
            </p>
            <details>
              <summary className="min-h-11 cursor-pointer py-3 text-pilot-grey-700">
                {close.parcels.length} csomag{priceNote(close)}
              </summary>
              <ul className="pb-2">
                {close.parcels.map((parcel) => (
                  <li key={parcel.trackingNumber}>
                    {parcel.trackingNumber}
                    {parcel.price === null
                      ? ""
                      : ` · ${formatHuNumber(parcel.price)} Ft`}
                  </li>
                ))}
              </ul>
            </details>
            {close.refused ? (
              <p>
                A zárás részleges volt: a Posta {close.refused} hibát jelzett.
              </p>
            ) : null}
            {close.manifestsMissing ? (
              <p>
                {close.manifestsMissing} feladójegyzék mentése nem sikerült, itt
                nem tölthető le.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {close.manifests.map((manifest) => (
                <PilotButton
                  key={manifest.id}
                  size="regular"
                  variant="secondary"
                  onClick={() => void openManifest(close.id, manifest.id)}
                >
                  Feladójegyzék {manifest.position} (PDF)
                </PilotButton>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {total === null ? (
        error ? (
          <PilotButton
            size="regular"
            variant="secondary"
            onClick={() => void load(1)}
          >
            Újra
          </PilotButton>
        ) : (
          <p className="text-sm text-pilot-grey-700">Betöltés…</p>
        )
      ) : closes.length < total ? (
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={busy}
          onClick={() => void load(page + 1)}
        >
          Továbbiak
        </PilotButton>
      ) : null}
    </section>
  );
}

/** The sum of the prices the Posta gave: indicative, the final price is set at the handover. */
function priceNote(close: WebshopMplDayCloseEntry): string {
  const prices = close.parcels.flatMap((parcel) =>
    parcel.price === null ? [] : [parcel.price],
  );
  if (!prices.length) return "";
  const sum = prices.reduce((all, price) => all + price, 0);
  const partial =
    prices.length < close.parcels.length ? `, ${prices.length} csomagra` : "";
  return ` · tájékoztató ár ${formatHuNumber(sum)} Ft${partial}`;
}
