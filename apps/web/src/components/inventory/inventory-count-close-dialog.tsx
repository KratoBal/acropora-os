"use client";

import { ConfirmDialog } from "@acropora/ui";
import {
  needsZeroedTick,
  type ApplyInventoryCountInput,
  type InventoryCountDetail,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { inventoryApi } from "@/lib/api/inventory";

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
  GYANÚSAN NAGY SZÁMOK (acrobot 88646): egy elírás vagy egy darabszámnak mentett kód a lezárás előtt külön listában áll, és pipát kér.
  Gyanús, ami legalább 20, és a leltár előtti készlet legalább tízszerese (nulla készletnél egy darabbal számolva).
*/
const SUSPICIOUS_FROM = 20;
const SUSPICIOUS_TIMES = 10;
export const SUSPICIOUS_SHOWN = 20;

export function suspiciousLines(lines: readonly CountLine[]): CountLine[] {
  return lines
    .filter((line) => {
      const counted = Number(line.countedQty ?? 0);
      return (
        counted >= SUSPICIOUS_FROM &&
        counted >= SUSPICIOUS_TIMES * Math.max(1, Number(line.expectedQty))
      );
    })
    .sort((left, right) => Number(right.countedQty) - Number(left.countedQty));
}

/*
  HÁNY TÉTEL LESZ NULLA (kártya ffe35453): a letöltött lap minden sora 0-val indul, tehát egy kitöltött sorral visszatöltve az
  összes többi nullának számít, és a lezárás nem vonható vissza. Az ablak ezért megmondja, hány tételnek van most készlete, ami a
  lezárás után 0 lesz; sok ilyennél külön pipát kér. A szám a szervertől jön, a MOSTANI készletből: a lapon lévő várt mennyiség a
  leltár indításakori. Amíg nincs meg, vagy nem jött meg, az ablak nem zár. A lezáráskor a szerver újra megszámolja.
*/
export function InventoryCountCloseDialog({
  token,
  detail,
  busy,
  refusal,
  onConfirm,
  onCancel,
}: {
  token: string;
  detail: InventoryCountDetail;
  busy: boolean;
  /** the server's sentence when it refused the previous try for more zeroed lines than ticked */
  refusal: string | null;
  onConfirm(input: ApplyInventoryCountInput): void;
  onCancel(): void;
}) {
  const [zeroedLines, setZeroedLines] = useState<number | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [suspiciousTicked, setSuspiciousTicked] = useState(false);

  useEffect(() => {
    let current = true;
    inventoryApi
      .closePreview(token, detail.id)
      .then((preview) => {
        if (current) setZeroedLines(preview.zeroedLines);
      })
      .catch(() => {
        if (current) setPreviewFailed(true);
      });
    return () => {
      current = false;
    };
  }, [token, detail.id]);

  const summary = closeSummary(detail.lines);
  const suspicious = suspiciousLines(detail.lines);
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
        (suspicious.length > 0 && !suspiciousTicked)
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
              Nem sikerült megszámolni, hány tétel készlete lenne 0, ezért most
              nem zárható le. Nyisd meg újra ezt az ablakot.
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
          {suspicious.length > 0 ? (
            <div
              className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-dusk-900"
              data-testid="close-suspicious"
            >
              <p className="font-semibold">
                {quantity(suspicious.length)} tétel száma gyanúsan nagy a leltár
                előtti készlethez képest:
              </p>
              <ul className="space-y-0.5">
                {suspicious.slice(0, SUSPICIOUS_SHOWN).map((line) => (
                  <li key={line.id}>
                    <span className="font-mono text-xs">{line.sku}</span>{" "}
                    {line.productName}: {line.expectedQty} → {line.countedQty}
                  </li>
                ))}
              </ul>
              {suspicious.length > SUSPICIOUS_SHOWN ? (
                <p>
                  és még {quantity(suspicious.length - SUSPICIOUS_SHOWN)} tétel.
                </p>
              ) : null}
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
        onConfirm(
          tickNeeded && ticked ? { confirmedZeroedLines: zeroedLines } : {},
        )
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
