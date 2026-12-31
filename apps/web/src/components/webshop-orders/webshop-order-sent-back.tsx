"use client";
import {
  WEBSHOP_SENT_BACK_SENT,
  WEBSHOP_SIGNAL_REASON_MIN,
  type WebshopSentBackHow,
  type WebshopSentBackRef,
  type WebshopSentBackRefund,
  type WebshopSentBackSettleInput,
  type WebshopSentBackSettlement,
} from "@acropora/types";
import { PilotButton } from "@/components/pilot/pilot-ui";
import { useId, useState } from "react";

import { formatDateTimeHu } from "@/lib/format/date";
import { ReasonField, Refusal, useAct } from "./webshop-order-signals";

const HOW: Record<WebshopSentBackHow, { answer: string; said: string }> = {
  transferred: {
    answer: "Átutaltam a vevő bankszámlájára",
    said: "átutalva",
  },
  at_stripe: {
    answer:
      "A Stripe-ban küldtem vissza a kártyájára (ha az is visszajön, itt újra szólunk)",
    said: "a Stripe-ban visszaküldve a kártyára",
  },
  in_shop: {
    answer: "A webshop adminjából térítettem vissza újra",
    said: "a webshop adminjából újra visszatérítve",
  },
  customer_has_it: {
    answer: "Megnéztem: megvan a vevőnek, most nem küldtem semmit",
    said: "megvan a vevőnek",
  },
};

/** Somebody has sent this money already, and the note spoke again since: asking for it once more could pay twice (barracuda 87480). */
const sentBefore = ({ settledBefore }: WebshopSentBackRefund) =>
  settledBefore
    ?.filter(({ how }) => WEBSHOP_SENT_BACK_SENT.includes(how))
    .at(-1);

/** What happened, and whether the customer has the money: known, or not (`covered`). */
const sentBackText = (refund: WebshopSentBackRefund, money: string): string => {
  const { covered, shared } = refund;
  return covered
    ? `A bank visszaküldött egy kártyás visszatérítést: ${money}. A fizetésen olyan visszaküldött pénz is van, amelyről a webshop nem tudja, mire szólt${
        shared ? " (a kosár másik rendeléséé is lehet)" : ""
      }, ezért nem látszik, megvan-e ez a pénz a vevőnek.`
    : `A bank visszaküldte a kártyás visszatérítést: ${money}. ${
        sentBefore(refund)
          ? "A pénzt egyszer már elküldtük a vevőnek, lehet, hogy megvan neki."
          : "A pénz nálunk van, a vevő nem kapta meg."
      }`;
};

const sentBackTodo = (refund: WebshopSentBackRefund): string => {
  const { covered, shared } = refund;
  const sent = sentBefore(refund);
  if (sent)
    return `Ne küldd el újra, amíg meg nem nézted ${
      sent.how === "transferred"
        ? "a bankszámlán, hogy a korábbi átutalás visszajött-e"
        : "a Stripe-ban, hogy a webshop adminjából indított visszatérítés rendben van-e"
    }. Ha a vevőnél van a pénz, a „${HOW.customer_has_it.answer}” a jó válasz. Ha az is visszajött, küldd vissza átutalással.`;
  return [
    covered
      ? "Nézd meg a Stripe-ban. Ha nincs meg a vevőnek, küldd vissza"
      : "Küldd vissza",
    shared
      ? "átutalással (két rendelés közös fizetése: a Stripe-ban indított visszatérítésből a webshop nem tudja, melyik rendelésé a pénz)."
      : "átutalással, vagy a Stripe irányítópultján. A Stripe ugyanarra a kártyára küldi, amelyik az elsőt visszadobta, ezért az átutalás a biztosabb.",
    "A webshop adminjából ne térítsd vissza újra: ott ez a pénz már visszatérítettként áll.",
  ].join(" ");
};

function SettledBefore({
  before,
  money,
}: {
  before: readonly WebshopSentBackSettlement[] | undefined;
  money: (value: number) => string;
}) {
  return before ? (
    <ul
      aria-label="Korábbi rendezés"
      className="space-y-1 break-words text-pilot-grey-700"
    >
      {before.map(({ how, amount, by, at, reason }) => (
        <li key={at}>
          Korábban rendezve, {HOW[how].said}: {money(amount)},{" "}
          {by || "ismeretlen kezelő"}, {formatDateTimeHu(at)}: {reason}
        </li>
      ))}
    </ul>
  ) : null;
}

/** The card refunds the bank sent back (card a8daad20), at the top of the order: until settled, somebody is owed money, or may be. */
export function SentBackRefunds({
  refunds,
  money,
  canManage,
  onSettle,
  onReopen,
}: {
  refunds: readonly WebshopSentBackRefund[];
  money: (value: number) => string;
  canManage: boolean;
  onSettle: (input: WebshopSentBackSettleInput) => Promise<void>;
  onReopen: (input: WebshopSentBackRef) => Promise<void>;
}) {
  return (
    <section
      aria-label="A bank által visszaküldött visszatérítés"
      className="space-y-4 rounded-2xl border border-pilot-red-100 bg-white px-5 py-4 text-sm"
    >
      {refunds.map((refund) => (
        <SentBackRow
          // turned, settled or taken back since: another question, and the earlier answer goes with it
          key={`${refund.stripeId}-${refund.covered}-${!!refund.settled}`}
          refund={refund}
          money={money}
          canManage={canManage}
          onSettle={onSettle}
          onReopen={onReopen}
        />
      ))}
    </section>
  );
}

function SentBackRow({
  refund,
  money,
  canManage,
  onSettle,
  onReopen,
}: {
  refund: WebshopSentBackRefund;
  money: (value: number) => string;
  canManage: boolean;
  onSettle: (input: WebshopSentBackSettleInput) => Promise<void>;
  onReopen: (input: WebshopSentBackRef) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // none is chosen beforehand: after a call-off the wrong answer costs money (acrobot 86187)
  const [how, setHow] = useState<WebshopSentBackHow | null>(null);
  const [reason, setReason] = useState("");
  const { busy, failure, act } = useAct();
  const which = useId();
  const { refundId, stripeId, covered, settled } = refund;
  const amount = `${money(refund.amount)} (Stripe: ${stripeId})`;
  if (settled)
    return (
      <div data-testid="visszakuldott-rendezve" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p id={which} className="min-w-0 break-words text-pilot-grey-600">
            A bank visszaküldött egy kártyás visszatérítést: {amount}. Rendezve,{" "}
            {HOW[settled.how].said}: {settled.by || "ismeretlen kezelő"},{" "}
            {formatDateTimeHu(settled.at)}: {settled.reason}
            {refund.evenAtStripe
              ? ". A Stripe szerint a pénz azóta a kártyára is visszament: a vevőnél kétszer lehet, egyeztess vele."
              : null}
          </p>
          {canManage && covered !== undefined ? (
            <PilotButton
              size="regular"
              variant="secondary"
              aria-describedby={which}
              disabled={busy}
              onClick={() =>
                void act(() => onReopen({ refundId, stripeId, covered }))
              }
            >
              Rendezés visszavonása
            </PilotButton>
          ) : null}
        </div>
        <SettledBefore before={refund.settledBefore} money={money} />
        <Refusal>{failure}</Refusal>
      </div>
    );
  const answers: WebshopSentBackHow[] = [
    ...(covered || sentBefore(refund) ? (["customer_has_it"] as const) : []),
    "transferred",
    // from money sent at Stripe on a shared payment the shop cannot tell whose it was
    ...(refund.shared ? [] : (["at_stripe"] as const)),
    "in_shop",
  ];
  return (
    <div data-testid="visszakuldott" className="space-y-2">
      <p id={which} className="break-words font-medium text-pilot-red-700">
        {sentBackText(refund, amount)}
      </p>
      <SettledBefore before={refund.settledBefore} money={money} />
      <p className="text-pilot-grey-700">
        {sentBackTodo(refund)}
        {covered === undefined
          ? " Előbb nézd meg a belső megjegyzést, nem küldte-e már vissza valaki. Ha átutaltad, írd be oda."
          : null}
      </p>
      {canManage && covered !== undefined && !open ? (
        <PilotButton
          size="regular"
          variant="secondary"
          aria-describedby={which}
          onClick={() => setOpen(true)}
        >
          Rendezve
        </PilotButton>
      ) : null}
      {canManage && covered !== undefined && open ? (
        <div className="space-y-3">
          <fieldset className="space-y-2">
            <legend className="font-medium">Hogyan rendezted?</legend>
            {answers.map((answer) => (
              <label key={answer} className="flex items-start gap-2">
                <input
                  type="radio"
                  name={`rendezes-${stripeId}`}
                  checked={how === answer}
                  onChange={() => setHow(answer)}
                  className="mt-0.5"
                />
                {HOW[answer].answer}
              </label>
            ))}
          </fieldset>
          <p className="text-pilot-grey-700">
            A válasz számít: ha a rendelést később lemondják, a webshop ebből
            tudja, mennyi jár még vissza a vevőnek.
          </p>
          <ReasonField
            label="Mikor és hogyan?"
            value={reason}
            onChange={setReason}
          />
          <Refusal>{failure}</Refusal>
          <div className="flex gap-2">
            <PilotButton
              size="regular"
              variant="primary"
              disabled={
                busy || !how || reason.trim().length < WEBSHOP_SIGNAL_REASON_MIN
              }
              onClick={() =>
                how &&
                void act(() =>
                  onSettle({
                    refundId,
                    stripeId,
                    covered,
                    how,
                    reason: reason.trim(),
                  }),
                )
              }
            >
              Rendezettnek jelölöm
            </PilotButton>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setHow(null);
              }}
            >
              Mégse
            </PilotButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
