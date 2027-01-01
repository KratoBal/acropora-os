import { PilotButton } from "@acropora/ui";
import {
  formatQuantity,
  type InventoryCountMove,
  type InventoryCountMovedLine,
  type InventoryCountMoveKind,
} from "@acropora/types";

import { formatDateTimeHu } from "@/lib/format/date";

const KIND_LABEL: Record<InventoryCountMoveKind, string> = {
  POS_SALE: "pénztári eladás",
  POS_RETURN: "pénztári visszavét",
  ORDER: "webshop-rendelés",
  ORDER_CANCELLED: "törölt vagy módosított webshop-rendelés",
  INVOICE: "számla",
  INVOICE_CANCELLED: "számla sztornója",
  RECEIPT: "bevételezés",
  RECEIPT_CHANGED: "bevételezés javítása",
  INTERNAL_USE: "belső felhasználás",
  MORTALITY: "elhullás",
  CORRECTION: "készletjavítás",
  OTHER: "egyéb mozgás",
};

function moveText(move: InventoryCountMove): string {
  const quantity =
    move.quantity === null
      ? ""
      : `${Number(move.quantity) > 0 ? "+" : ""}${formatQuantity(move.quantity)}, `;
  return `${formatDateTimeHu(move.at)}: ${quantity}${KIND_LABEL[move.kind]}${move.reference ? ` (${move.reference})` : ""}`;
}

/*
  WHAT MOVED SINCE THE COUNT STARTED, in the closing window (acrobot 88688): the close writes the counted number, so a piece sold after
  its shelf was counted stays in the stock unless it is counted again. All of them, with one tick; the server reads the list again at
  the close.
*/
export function InventoryCountMovedLines({
  lines,
  ticked,
  busy,
  onTick,
  onRecount,
}: {
  lines: readonly InventoryCountMovedLine[];
  ticked: boolean;
  busy: boolean;
  onTick(ticked: boolean): void;
  onRecount(lineId: string): void;
}) {
  if (lines.length === 0) return null;
  return (
    <div
      className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-dusk-900"
      data-testid="close-moved"
    >
      <p className="font-semibold">
        {formatQuantity(lines.length)} termék készlete mozgott a leltár indítása
        óta.
      </p>
      <p>
        A lezárás a beírt számot állítja be, a mozgást nem vonja le és nem adja
        hozzá. Nézd meg, hogy a szám a mostani polcot mutatja-e.
      </p>
      <ul className="max-h-72 space-y-2 overflow-y-auto">
        {lines.map((line) => (
          <li
            key={line.lineId}
            className="flex items-start justify-between gap-3"
          >
            <div>
              <p>
                <span className="font-mono text-xs">{line.sku}</span>{" "}
                {line.productName}
              </p>
              <p>
                Leltározva:{" "}
                <strong>
                  {line.countedQty === null
                    ? "még nincs"
                    : formatQuantity(line.countedQty)}
                </strong>
                {line.countedAt
                  ? ` (${formatDateTimeHu(line.countedAt)}${line.countedByName ? `, ${line.countedByName}` : ""})`
                  : ""}
                {line.movedAfterCount ? (
                  <strong className="text-rose-700">
                    {" "}
                    Azóta is mozgott, számold újra! Ha ugyanannyi, elég a pipa.
                  </strong>
                ) : null}
              </p>
              <ul className="text-xs text-dusk-700">
                {line.moves.map((move, index) => (
                  <li key={index}>{moveText(move)}</li>
                ))}
              </ul>
            </div>
            <PilotButton
              variant="secondary"
              disabled={busy}
              onClick={() => onRecount(line.lineId)}
              aria-label={`Újraszámolom: ${line.productName}`}
            >
              Újraszámolom
            </PilotButton>
          </li>
        ))}
      </ul>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={ticked}
          disabled={busy}
          onChange={(event) => onTick(event.target.checked)}
        />
        Megnéztem ezeket, a beírt szám a mostani polcot mutatja.
      </label>
    </div>
  );
}
