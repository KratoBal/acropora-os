"use client";
import Link from "next/link";
import {
  formatMoney,
  type WebshopOrderAttentionItem,
  type WebshopOrderAttentionOwn,
  type WebshopOrderAttentionResponse,
  type WebshopPickupUnpaid,
} from "@acropora/types";
import { useEffect, useState } from "react";

import { webshopOrdersApi } from "@/lib/api/webshop-orders";

/**
 * A FIGYELMET KÉRŐ RENDELÉSEK PANELJE (commerce-audit-p1, P1/6; acrobot
 * 2026-10-27: "az OS-be bejegyzés, a bolt ott dolgozik"). A webshop egy dolgot
 * jelez, csak jelzésként: egy vegyes kosár bolti (élő állatos) rendelése
 * hiányzik, miközben a kártyán a zárolás megvan. A lejárt előre utalást NEM
 * itt jelezzük: az a díjbekérő saját határidejéből, a listán ("Lejárt
 * díjbekérő") látszik. A lezárás emberi döntés: a rendszer semmit nem zár.
 *
 * KÜLÖN KÉRÉS, ÉS EZ SZÁNDÉK: a rendelés-lista ettől nem függ. Ha a webshop
 * még nem ismeri a végpontot (404), a panel semmit nem mutat (acrobot,
 * 2026-10-27 17:02: a webshop éles telepítése befagyasztva áll, a szürke sor
 * zaj lenne). Ha hibát ad vagy nincs kapcsolat, kimondja, hogy a lista nem
 * olvasható, és ez nem azt jelenti, hogy nincs teendő.
 */
const KIND_TEXT: Record<WebshopOrderAttentionItem["kind"], string> = {
  pickup_missing: "hiányzik a bolti (élő állatos) rendelés",
  closed_pickup_live:
    "a szállított rendelés sikertelenül lezárult, a bolti átvételes párja viszont él",
  card_refund_sent_back:
    "a kártyás visszatérítést a bank visszaküldte, a pénz nálunk van",
  invoice_stock_missing:
    "a számla kész, a készlet könyvelése vagy a bolti elszámolás elmaradt",
  storno_stock_missing: "a sztornó kész, a készlet visszaállítása elmaradt",
  invoice_stock_unplaced:
    "a számla egyes tételei nincsenek meg a rendelésen, a webshop foglalása megmaradt",
  pickup_closed_unsettled: "a lezárt bolti átvétel még nincs rendezve",
};

/** Money sent back by hand hides it: that the money is here would not be known (card a8daad20). */
const COVERED_REFUND_TEXT =
  "a bank visszaküldött egy kártyás visszatérítést, és nem látszik, megvan-e a vevőnek";

const CLOSED_UNPAID_TEXT: Record<WebshopPickupUnpaid, string> = {
  transfer: "az átutalás nem érkezett meg",
  balance: "csak az előleg érkezett meg",
  shared_card: "a kártyát a kosár másik rendelése terheli meg",
  card: "a kártyáról nem jött pénz",
  unknown: "az OS nem látott beérkezett fizetést",
};

/** What was missing when the pickup was closed (card 17b5e4ae): money, invoice, or both, each in its own words. */
export function closedPickupText({
  unpaid,
  invoiceMissing,
}: NonNullable<WebshopOrderAttentionItem["closedPickup"]>): string {
  const money = unpaid && `pénz nélkül (${CLOSED_UNPAID_TEXT[unpaid]})`;
  const invoice =
    invoiceMissing &&
    "számla nélkül (a lezáráskor azt jelölték, hogy később készül)";
  return `a bolti átvételt ${[money, invoice].filter(Boolean).join(" és ")} zárták le`;
}

/** A kind a newer webshop sends and this OS does not know yet: the row still says what to do. */
const UNKNOWN_KIND_TEXT =
  "a webshop figyelmet kér ehhez a rendeléshez, nyisd meg és nézd át";

/** A várakozás emberi alakja: a webshop percben adja. */
export function waitingText(item: WebshopOrderAttentionItem): string {
  if (item.waiting < 60) return `${item.waiting} perce`;
  const hours = Math.floor(item.waiting / 60);
  if (hours < 48) return `${hours} órája`;
  return `${Math.floor(hours / 24)} napja`;
}

/** A leállítás napja magyar alakban; érvénytelen vagy hiányzó időnél üres. */
export function stoppedDateText(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("hu-HU", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
}

/** What the OS could not read of its own: each is said, because an empty list would look like "nothing to do". */
function ownUnreadTexts(own: WebshopOrderAttentionOwn | undefined): string[] {
  const texts: string[] = [];
  if (own?.stock === "error")
    texts.push(
      "Most nem olvasható, melyik webshop-számla készlete nincs levonva vagy visszaírva.",
    );
  if (own?.stock === "no_start")
    texts.push(
      "A készlet levonása be van kapcsolva, de a kezdő időpontja hiányzik vagy hibás, ezért az elmaradt levonások itt nem látszanak. Szólj a fejlesztőnek.",
    );
  if (own?.closedPickups === "error")
    texts.push(
      "Most nem olvasható, melyik bolti átvételt zárták le pénz vagy számla nélkül.",
    );
  return texts;
}

export function WebshopOrderAttention({ token }: { token: string }) {
  const [data, setData] = useState<WebshopOrderAttentionResponse | null>(null);

  // nem `if (!token)`: éles (sütis) belépésnél a token üres, a süti hitelesít (kártya 6f8e6f23)
  useEffect(() => {
    const controller = new AbortController();
    webshopOrdersApi
      .attention(token, controller.signal)
      .then(setData)
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setData({ available: false, reason: "error", count: 0, items: [] });
      });
    return () => controller.abort();
  }, [token]);

  if (!data) return null;

  const unread = ownUnreadTexts(data.own);

  if (data.count === 0 && unread.length > 0)
    return (
      <div
        role="status"
        data-testid="figyelem-nem-elerheto"
        className="space-y-1 text-xs text-pilot-grey-500"
      >
        {unread.map((text) => (
          <p key={text}>{text}</p>
        ))}
        {!data.available && data.reason !== "not_found" ? (
          <p>A webshop listája most nem olvasható.</p>
        ) : null}
        <p>Ez nem azt jelenti, hogy nincs teendő.</p>
      </div>
    );

  if (!data.available && data.count === 0) {
    // 404: a webshop még nem ismeri a végpontot. A webshop éles telepítése
    // befagyasztva áll, ez várt állapot, és egy szürke sor minden megnyitáskor
    // zaj lenne (acrobot, 2026-10-27 17:02): semmit nem mutatunk.
    if (data.reason === "not_found") return null;
    // Hiba vagy nincs kapcsolat: a lista nem olvasható. Ezt kimondjuk, mert egy
    // néma panel "nincs teendő"-nek látszana.
    return (
      <p
        role="status"
        data-testid="figyelem-nem-elerheto"
        className="text-xs text-pilot-grey-500"
      >
        A figyelmet kérő rendelések most nem olvashatók a webshopból. Ez nem azt
        jelenti, hogy nincs teendő.
      </p>
    );
  }
  if (data.count === 0) return null;

  return (
    <section
      role="status"
      aria-label="Figyelmet kérő rendelések"
      data-testid="figyelem-panel"
      className="rounded border border-pilot-amber-700 bg-pilot-amber-50 px-4 py-3"
    >
      <h2 className="text-sm font-semibold text-pilot-amber-700">
        Figyelmet kér: {data.count} rendelés
      </h2>
      {!data.available && data.reason !== "not_found" ? (
        <p className="mt-1 text-xs text-pilot-grey-500">
          A webshop listája most nem olvasható.
        </p>
      ) : null}
      {unread.map((text) => (
        <p key={text} className="mt-1 text-xs text-pilot-grey-500">
          {text}
        </p>
      ))}
      <ul className="mt-2 space-y-1 text-sm text-pilot-grey-700">
        {data.items.map((item) => (
          <li
            // one order may have two refunds sent back
            key={`${item.kind}-${item.orderId ?? item.since}-${item.cardRefund?.stripeRefundId ?? ""}`}
            data-testid="figyelem-sor"
            data-kind={item.kind}
            data-retry-stopped={item.retryStopped ? "true" : undefined}
          >
            {item.orderId ? (
              <Link
                href={`/webshop/rendelesek/${encodeURIComponent(item.orderId)}`}
                className="font-semibold underline"
              >
                {item.displayId !== null ? `#${item.displayId}` : "Rendelés"}
              </Link>
            ) : (
              <span className="font-semibold">
                {item.displayId !== null ? `#${item.displayId}` : "Rendelés"}
              </span>
            )}
            :{" "}
            {item.closedPickup
              ? closedPickupText(item.closedPickup)
              : item.cardRefund?.covered
                ? COVERED_REFUND_TEXT
                : (KIND_TEXT[item.kind] ?? UNKNOWN_KIND_TEXT)}
            , {waitingText(item)}
            {item.closedPickup?.by ? ` (${item.closedPickup.by})` : null}
            {item.pickupOrder ? (
              <span data-testid="figyelem-bolti-parja">
                . A bolti rendelés:{" "}
                <Link
                  href={`/webshop/rendelesek/${encodeURIComponent(item.pickupOrder.orderId)}`}
                  className="font-semibold underline"
                >
                  {item.pickupOrder.displayId !== null
                    ? `#${item.pickupOrder.displayId}`
                    : "Rendelés"}
                </Link>
                {item.cardUnpaid
                  ? ". A kártyáról nem vontunk le semmit, átadás előtt a pénztárnál kell fizetni."
                  : ". A lezárás után jött létre: kérdezd meg a vevőt, kéri-e még."}
              </span>
            ) : null}
            {/*
              What to do is on the order's page only: there it shows if somebody has sent the money once already (barracuda 87480). Settled
              there it leaves the list (a8daad20); a shop release that does not know the settling yet sends no `covered`, and there the row stands
              after a bank transfer too: look first (barracuda 85577).
            */}
            {item.cardRefund?.covered !== undefined ? (
              <span data-testid="figyelem-visszakuldott">
                . Összeg: {formatMoney(item.cardRefund.amount, "HUF")}, a
                Stripe-ban: {item.cardRefund.stripeRefundId}. Mielőtt bármit
                küldenél, nyisd meg a rendelést: ott áll a teendő, és az is, ha
                egyszer már elküldték. Ha kész, ott jelöld rendezettnek.
              </span>
            ) : null}
            {item.cardRefund && item.cardRefund.covered === undefined ? (
              <span data-testid="figyelem-visszakuldott">
                . Összeg: {formatMoney(item.cardRefund.amount, "HUF")}, a
                Stripe-ban: {item.cardRefund.stripeRefundId}. Előbb nézd meg a
                rendelés belső megjegyzését, nem küldte-e már vissza valaki.{" "}
                {item.cardRefund.shared
                  ? "Ha nem, térítsd vissza átutalással (két rendelés közös fizetése: a Stripe-ban indított visszatérítésből a webshop nem tudja, melyik rendelésé a pénz)."
                  : "Ha nem, térítsd vissza a Stripe irányítópultján vagy átutalással."}{" "}
                Ha átutaltad, írd be a belső megjegyzésbe: ez a sor utána is itt
                marad, legfeljebb 30 napig. A webshop adminjából ne térítsd
                vissza újra: ott ez a pénz már visszatérítettként áll.
              </span>
            ) : null}
            {/* the webshop marks the live pair called off too: the sentence is true only where the pickup order is missing */}
            {item.calledOff && item.kind === "pickup_missing" ? (
              <span data-testid="figyelem-lezarva">
                {" "}
                A szállított rendelés már le van zárva, bolti rendelés nem
                készül. A rajta maradt pénz (zárolás vagy befizetés) rendezése
                kézi teendő.
              </span>
            ) : item.retryStopped ? (
              <span data-testid="figyelem-leallitva">
                {" "}
                Az ismételt próbálkozás leállítva
                {stoppedDateText(item.retryStopped.at)
                  ? ` (${stoppedDateText(item.retryStopped.at)})`
                  : ""}
                {item.retryStopped.reason
                  ? `: ${item.retryStopped.reason}`
                  : ""}
                . A kártyás zárolás feloldása vagy visszatérítése emberi döntés.
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
