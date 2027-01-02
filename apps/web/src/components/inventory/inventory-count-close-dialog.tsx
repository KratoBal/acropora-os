"use client";

import { ConfirmDialog } from "@acropora/ui";
import {
  movedLineKey,
  needsZeroedTick,
  suspiciousLineKey,
  type ApplyInventoryCountInput,
  type InventoryCountClosePreview,
  type InventoryCountDetail,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { inventoryApi } from "@/lib/api/inventory";

import { InventoryCountMovedLines } from "./inventory-count-moved-lines";

type CountLine = InventoryCountDetail["lines"][number];

/*
  A LEZÁRÁS ELŐTT MEGERŐSÍTÉS, A LEGNAGYOBB ELTÉRÉSEKKEL (leltár-átnézés 16. pont): a „Korrekció indítása” eddig kérdés nélkül
  lezárt, tehát egy elírás (5000 az 50 helyett) átment. A megerősítés megmondja, hány tételnél változik a készlet, mennyi a
  többlet és a hiány összesen, és felsorolja a legnagyobb eltéréseket, ahol egy elírás szembeötlik. Az eltérés ugyanaz, mint a
  tábla „Eltérés” oszlopa: a leltározott szám a leltár indításakori készlethez képest.
*/
export const CLOSE_LARGEST_SHOWN = 10;

export function closeSummary(lines: readonly CountLine[]): {
  changed: number;
  plus: number;
  minus: number;
  largest: CountLine[];
} {
  const differing = lines.filter(
    (line) => line.differenceQty !== null && Number(line.differenceQty) !== 0,
  );
  const amount = (line: CountLine) => Number(line.differenceQty);
  return {
    changed: differing.length,
    plus: differing
      .filter((line) => amount(line) > 0)
      .reduce((sum, line) => sum + amount(line), 0),
    minus: differing
      .filter((line) => amount(line) < 0)
      .reduce((sum, line) => sum + amount(line), 0),
    largest: [...differing]
      .sort((left, right) => Math.abs(amount(right)) - Math.abs(amount(left)))
      .slice(0, CLOSE_LARGEST_SHOWN),
  };
}

/*
  HÁNY TÉTEL LESZ NULLA (kártya ffe35453): a letöltött lap minden sora 0-val indul, tehát egy kitöltött sorral visszatöltve az
  összes többi nullának számít, és a lezárás nem vonható vissza. Az ablak ezért megmondja, hány tételnek van most készlete, ami a
  lezárás után 0 lesz; sok ilyennél külön pipát kér. A szám a szervertől jön, a MOSTANI készletből: a lapon lévő várt mennyiség a
  leltár indításakori. Amíg nincs meg, vagy nem jött meg, az ablak nem zár. A lezáráskor a szerver újra megszámolja.

  GYANÚSAN NAGY SZÁMOK (acrobot 88646, `isSuspiciousCount`): a szerver adja, mindet, és a lezáráskor a bepipált számokhoz méri. Az
  ablak a leltárt is újra lekéri: a másik számoló számait a lap magától nem látja.
*/
export function InventoryCountCloseDialog({
  token,
  detail,
  busy,
  refusal,
  onFresh,
  onRecount,
  onConfirm,
  onCancel,
}: {
  token: string;
  detail: InventoryCountDetail;
  busy: boolean;
  /** the server's sentence when it refused the previous try for something not ticked */
  refusal: string | null;
  /** the count as it stands when the window opens, the other counter's numbers with it */
  onFresh(detail: InventoryCountDetail): void;
  /** a product that moved is counted again: the window closes, and the page goes to its line */
  onRecount(lineId: string): void;
  onConfirm(input: ApplyInventoryCountInput): void;
  onCancel(): void;
}) {
  const [preview, setPreview] = useState<InventoryCountClosePreview | null>(
    null,
  );
  const [previewFailed, setPreviewFailed] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [suspiciousTicked, setSuspiciousTicked] = useState(false);
  const [movedTicked, setMovedTicked] = useState(false);

  useEffect(() => {
    let current = true;
    Promise.all([
      inventoryApi.closePreview(token, detail.id),
      inventoryApi.detail(token, detail.id),
    ])
      .then(([now, fresh]) => {
        if (!current) return;
        onFresh(fresh);
        setPreview(now);
      })
      .catch(() => {
        if (current) setPreviewFailed(true);
      });
    return () => {
      current = false;
    };
    // once per window: `onFresh` changes what the page renders
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, detail.id]);

  const summary = closeSummary(detail.lines);
  const zeroedLines = preview?.zeroedLines ?? null;
  const suspicious = preview?.suspiciousLines ?? [];
  const moved = preview?.movedLines ?? [];
  const quantity = (value: number) =>
    value.toLocaleString("hu-HU", { maximumFractionDigits: 3 });
  const tickNeeded = zeroedLines !== null && needsZeroedTick(zeroedLines);

  return (
    <ConfirmDialog
      open
      title="Lezárod a leltárt?"
      consequence={`Minden tétel készlete a leltározott mennyiségre áll. A leltár indításához képest ${summary.changed.toLocaleString("hu-HU")} tételnél van eltérés: többlet +${quantity(summary.plus)}, hiány ${quantity(summary.minus)}.${detail.newShopOnly ? " A korrekció a régi (UNAS) webshopba nem megy." : ""}`}
      recovery={`A lezárás nem vonható vissza, a leltár utána nem szerkeszthető. ${
        detail.newShopOnly
          ? "Egy-egy hibás szám utána a termék lapján, a készlet javításánál írható át."
          : "Egy hibás számot egy új leltár javít."
      }`}
      confirmLabel="Lezárás"
      busy={busy}
      confirmDisabled={
        zeroedLines === null ||
        (tickNeeded && !ticked) ||
        (suspicious.length > 0 && !suspiciousTicked) ||
        (moved.length > 0 && !movedTicked)
      }
      beforeActions={
        <>
          {refusal ? (
            <p role="alert" className="text-sm font-semibold text-rose-700">
              {refusal}
            </p>
          ) : null}
          {previewFailed ? (
            <p role="alert" className="text-sm text-rose-700">
              Nem sikerült megnézni, hány tétel készlete lenne 0, és mi mozgott
              a leltár alatt, ezért most nem zárható le. Nyisd meg újra ezt az
              ablakot.
            </p>
          ) : zeroedLines === null ? (
            <p className="text-sm text-dusk-500">
              Megszámolom, hány tétel készlete lesz 0…
            </p>
          ) : zeroedLines > 0 ? (
            <div
              className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-dusk-900"
              data-testid="close-zeroed"
            >
              <p className="font-semibold">
                {quantity(zeroedLines)} tételnek most van készlete, és a lezárás
                után 0 lesz.
              </p>
              {tickNeeded ? (
                <>
                  <p>
                    A letöltött lapon minden sor 0-val indul: amelyiket nem
                    írtad át, az is nullának számít.
                  </p>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={ticked}
                      disabled={busy}
                      onChange={(event) => setTicked(event.target.checked)}
                    />
                    Megnéztem, ez a {quantity(zeroedLines)} tétel tényleg 0.
                  </label>
                </>
              ) : null}
            </div>
          ) : null}
          <InventoryCountMovedLines
            lines={moved}
            ticked={movedTicked}
            busy={busy}
            onTick={setMovedTicked}
            onRecount={onRecount}
          />
          {suspicious.length > 0 ? (
            <div
              className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-dusk-900"
              data-testid="close-suspicious"
            >
              <p className="font-semibold">
                {quantity(suspicious.length)} tétel száma gyanúsan nagy a leltár
                előtti készlethez képest:
              </p>
              <ul className="max-h-60 space-y-0.5 overflow-y-auto">
                {suspicious.map((line) => (
                  <li key={line.lineId}>
                    <span className="font-mono text-xs">{line.sku}</span>{" "}
                    {line.productName}: {line.expectedQty} → {line.countedQty}
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={suspiciousTicked}
                  disabled={busy}
                  onChange={(event) =>
                    setSuspiciousTicked(event.target.checked)
                  }
                />
                Megnéztem ezeket, a számuk jó.
              </label>
            </div>
          ) : null}
        </>
      }
      onConfirm={() =>
        onConfirm({
          ...(tickNeeded && ticked
            ? { confirmedZeroedLines: zeroedLines }
            : {}),
          ...(suspiciousTicked
            ? { confirmedSuspicious: suspicious.map(suspiciousLineKey) }
            : {}),
          ...(movedTicked ? { confirmedMoved: moved.map(movedLineKey) } : {}),
        })
      }
      onCancel={onCancel}
    >
      {summary.largest.length > 0 ? (
        <div className="mt-3 text-sm">
          <p className="font-semibold">
            A legnagyobb eltérések (nézd meg, nincs-e elírás):
          </p>
          <ul className="mt-1 space-y-0.5" data-testid="close-largest">
            {summary.largest.map((line) => (
              <li key={line.id}>
                <span className="font-mono text-xs">{line.sku}</span>{" "}
                {line.productName}: {line.expectedQty} → {line.countedQty} (
                {Number(line.differenceQty) > 0 ? "+" : ""}
                {line.differenceQty})
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
