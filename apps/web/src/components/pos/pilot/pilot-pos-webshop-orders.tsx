"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@acropora/ui";

import { posApi } from "@/lib/api/pos";

/** What the shop said about one product; `undefined` while it is being asked, `null` when it could not be asked. */
export type ShopAnswer = number | null | undefined;

export interface ShopAskedLine {
  variantId: string;
  productName: string;
  unit: string;
  quantity: number;
  currentStock: string;
  isPackageProduct: boolean;
  manual?: boolean;
  stockTracked?: boolean;
}

/** A hand-typed line and a product without stock have no piece that a web order could hold. */
const asked = (line: ShopAskedLine) =>
  !line.manual && line.stockTracked !== false;

/**
 * The lines this sale would take from a web order: the cart asks for more than what is left beside the ordered pieces.
 * A package's own stock number means nothing (its parts are counted), so there any order is told.
 */
export function takenFromWebOrders(
  lines: readonly ShopAskedLine[],
  answers: ReadonlyMap<string, ShopAnswer>,
) {
  return lines.flatMap((line) => {
    const ordered = answers.get(line.variantId);
    if (!asked(line) || !ordered) return [];
    const stock = Number(line.currentStock);
    return line.isPackageProduct ||
      !Number.isFinite(stock) ||
      line.quantity > stock - ordered
      ? [{ line, ordered }]
      : [];
  });
}

/**
 * THE WEBSHOP'S ORDERS BESIDE THE TILL'S CART: a web order reserves its piece in the shop only, the OS stock stays
 * until the invoice, so without this the till sells a unique piece a second time without a word. It only tells. The
 * one-line status always stands there while something is asked about: an unanswered question must not look like
 * "nobody ordered it", and a line that comes and goes would move the buttons below it.
 */
export function PilotPosWebshopOrders({
  token,
  lines,
}: {
  /** empty in production, where the session is a cookie: the question goes out all the same */
  token: string;
  lines: readonly ShopAskedLine[];
}) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, ShopAnswer>>(
    new Map(),
  );
  /** The products in the cart now, each with its own question: one taken out and put back is asked again. */
  const questions = useRef(new Map<string, symbol>());

  useEffect(() => {
    const inCart = new Set(lines.filter(asked).map((line) => line.variantId));
    for (const id of questions.current.keys())
      if (!inCart.has(id)) questions.current.delete(id);
    for (const id of inCart) {
      if (questions.current.has(id)) continue;
      const question = Symbol(id);
      questions.current.set(id, question);
      const settle = (answer: ShopAnswer) => {
        if (questions.current.get(id) !== question) return;
        setAnswers((previous) => new Map(previous).set(id, answer));
      };
      settle(undefined);
      posApi.webshopOrders(token, id).then(
        (answer) => settle(answer.state === "READ" ? answer.ordered : null),
        () => settle(null),
      );
    }
  }, [token, lines]);

  const shown = lines.filter(asked);
  if (shown.length === 0) return null;
  const taken = takenFromWebOrders(shown, answers);
  const unknown = shown.filter((line) => answers.get(line.variantId) === null);
  const waiting = shown.some(
    (line) => answers.get(line.variantId) === undefined,
  );

  return (
    <>
      {taken.length > 0 ? (
        <div data-testid="pos-webshop-orders-warning">
          <Alert
            variant="info"
            role="alert"
            className="!border-pilot-amber-100 !bg-pilot-amber-50 !text-pilot-amber-700 !px-3 !py-2 [&_p]:!text-[13px]"
            title="A webshopban már megrendelték"
            description={`${taken
              .map(
                ({ line, ordered }) =>
                  `${line.productName}: ${ordered} ${line.unit} megrendelve`,
              )
              .join(
                "; ",
              )}. Nézd meg, nem a webes vevőnek van-e félretéve. Az eladás engedélyezett.`}
          />
        </div>
      ) : null}
      <p
        data-testid="pos-webshop-orders-status"
        aria-live="polite"
        className="text-[13px] text-pilot-grey-600"
      >
        {unknown.length > 0
          ? `A webshopot nem sikerült megkérdezni, ezért nem tudjuk, megrendelték-e már: ${unknown.map((line) => line.productName).join(", ")}.`
          : waiting
            ? "A webshop rendeléseit kérdezzük…"
            : taken.length === shown.length
              ? "A webshop rendeléseit megkérdeztük."
              : taken.length > 0
                ? "A többi tételt webes rendelés nem érinti."
                : "Webes rendelés ezeket a darabokat nem érinti."}
      </p>
    </>
  );
}
