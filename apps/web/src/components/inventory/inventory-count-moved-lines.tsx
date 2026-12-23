"use client";

import type {
  InventoryCountMovedLine,
  InventoryCountMoveKind,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { inventoryApi } from "@/lib/api/inventory";

const KIND_LABEL: Record<InventoryCountMoveKind, string> = {
  SALE: "eladás",
  OLD_SHOP_ORDER: "régi webshop-rendelés",
  RECEIPT: "bevételezés",
  OTHER: "egyéb mozgás",
};

function MovedList({
  title,
  items,
  testId,
}: {
  title: string;
  items: readonly InventoryCountMovedLine[];
  testId: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="font-semibold">{title}</p>
      <ul className="mt-1 space-y-0.5" data-testid={testId}>
        {items.map((item) => (
          <li key={item.lineId}>
            <span className="font-mono text-xs">{item.sku}</span>{" "}
            {item.productName}: {Number(item.netMoved) > 0 ? "+" : ""}
            {item.netMoved} (
            {item.kinds.map((kind) => KIND_LABEL[kind]).join(", ")}), leltározva{" "}
            {item.countedQty ?? "még nincs"}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * WHAT MOVED DURING THE COUNT, in the close's confirmation (card faac4e7e, acrobot 78832). The close sets the counted number, so a sale
 * after the shelf was counted is lost unless somebody took it off the number too. It warns and never blocks; a failed read says so
 * instead of looking like "nothing moved".
 */
export function InventoryCountMovedNotice({
  token,
  countId,
}: {
  token: string;
  countId: string;
}) {
  const [items, setItems] = useState<readonly InventoryCountMovedLine[] | null>(
    null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.resolve()
      .then(() => inventoryApi.movedLines(token, countId))
      .then((result) => {
        if (current) setItems(result.items);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [token, countId]);

  if (failed)
    return (
      <p className="mt-3 text-sm font-semibold" role="alert">
        Nem sikerült megnézni, mi mozgott a leltár alatt. Zárd be ezt az
        ablakot, és nyisd meg újra, mielőtt lezárod.
      </p>
    );
  if (!items)
    return (
      <p className="mt-3 text-sm">Megnézzük, mi mozgott a leltár alatt…</p>
    );
  if (items.length === 0)
    return (
      <p className="mt-3 text-sm">
        A leltár indítása óta egyetlen tétel készlete sem mozgott.
      </p>
    );
  const after = items.filter((item) => item.movedAfterCount);
  const others = items.filter((item) => !item.movedAfterCount);
  return (
    <div className="mt-3 text-sm">
      <MovedList
        testId="close-moved-after"
        title={`${after.length.toLocaleString("hu-HU")} tétel a szám beírása után mozgott, számoljátok újra:`}
        items={after}
      />
      <MovedList
        testId="close-moved-other"
        title={`${others.length.toLocaleString("hu-HU")} tétel mozgott a leltár alatt. Nézzétek meg, hogy a szám a mostani polcot mutatja-e:`}
        items={others}
      />
    </div>
  );
}
