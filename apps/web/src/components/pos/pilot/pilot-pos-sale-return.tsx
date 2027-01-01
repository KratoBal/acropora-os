"use client";

import { Alert, ConfirmDialog } from "@acropora/ui";
import {
  formatMoney,
  POS_RETURN_NOTE_MAX,
  posReturnBack,
  posReturnLineGross,
  type CreatePosReturnInput,
  type PosPaymentMethod,
  type PosReturnBack,
  type PosReturnView,
  type PosSaleDetail,
  type PosSaleReturnableLine,
  type PosSaleReturns,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";
import { refusedByServer } from "@/lib/api/lost-answer";
import { posApi } from "@/lib/api/pos";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotInput,
  PilotSelect,
} from "@/components/pilot/pilot-ui";
import { PilotPosReturnLoyalty } from "./pilot-pos-return-loyalty";
import { newPosRequestKey, POS_PAYMENT_METHOD_LABEL } from "./pilot-pos-shared";

/*
  THE TILL RETURN (card 0beddccf). Which lines come back, how many of each, whether they go back to the stock and how the money is given
  back. The sale does not change. The server decides what can come back and for how much; the amount here is the same shared rule
  (`posReturnLineGross`), shown before it is sent. Of a sale paid with points a part goes back in points (`posReturnBack`, card
  3b24c63d); there the shown money and points travel with the request, and the server refuses them when it counts something else. What has to be done outside the OS (the cash register, the card terminal, the
  invoice, the points) is written out, because nothing here does it.
*/

interface Row {
  quantity: string;
  restock: boolean;
}

const EMPTY_ROW: Row = { quantity: "", restock: true };
const forint = (amount: number | string) => formatMoney(String(amount), "HUF");

const grossOf = (line: PosSaleReturnableLine, quantity: number): number =>
  posReturnLineGross({
    paidGross: Number(line.paidGross),
    soldQuantity: Number(line.quantity),
    returnedQuantity: Number(line.returnedQuantity),
    returnedGross: Number(line.paidGross) - Number(line.returnableGross),
    quantity,
  });

/** What goes back, in words: "667 Ft", "667 Ft és 333 pont", "333 pont". */
const backText = ({ money, points }: PosReturnBack): string =>
  [
    money > 0 || points === 0 ? forint(money) : null,
    points > 0 ? `${points} pont` : null,
  ]
    .filter(Boolean)
    .join(" és ");

const backOf = (row: PosReturnView): PosReturnBack => ({
  money: Number(row.refundGross),
  points: row.loyalty?.points ?? 0,
});

/** What the person still has to do on the machines, by how the money goes back. */
const METHOD_STEP: Record<PosPaymentMethod, string | null> = {
  CASH: null,
  CARD: "A kártyás terminálon is térítsd vissza az összeget.",
  TRANSFER: "Az utalást külön indítsd el, az OS nem utal.",
  CASH_DESK: null,
};

function outsideSteps(row: PosReturnView, sale: PosSaleDetail): string[] {
  return [
    "Ha az eladásról nyugta készült, a pénztárgépen is készítsd el a sztornó- vagy visszáru-bizonylatot.",
    Number(row.refundGross) > 0 ? METHOD_STEP[row.refundMethod] : null,
    "Ha az eladásról már van számla, azt sztornózni kell, és a megmaradt tételekről újat készíteni.",
    sale.customerName
      ? "Ha a vevő pontot kapott, azt a lap alján, a „Hűségpont” kártyán vond vissza."
      : null,
  ].filter((step): step is string => step !== null);
}

function Steps({ steps }: { steps: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-4 text-pilot-grey-600">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ul>
  );
}

export function PilotPosSaleReturn({
  sale,
  token,
  canManage,
  onReturned,
}: {
  sale: PosSaleDetail;
  token: string;
  /** `orders.manage`: whoever may sell may take back. */
  canManage: boolean;
  /** A return was recorded: what depends on it (the sale's invoice) has to be read again. */
  onReturned: () => void;
}) {
  const [state, setState] = useState<PosSaleReturns | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [method, setMethod] = useState<PosPaymentMethod>(
    sale.paymentMethod ?? "CASH",
  );
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * THE ANSWER WAS LOST: the return may have been recorded. Only this same request can be sent again (the server answers the same key
   * with the same return); a changed one could take the goods back a second time. It stands in place of the form, and stays even when
   * the sale read again has nothing left to return: that may be this very return, and its steps are still to be told.
   */
  const [unanswered, setUnanswered] = useState<CreatePosReturnInput | null>(
    null,
  );
  const [done, setDone] = useState<PosReturnView | null>(null);

  const load = useCallback(
    () =>
      posApi
        .saleReturns(token, sale.id)
        .then((next) => {
          setState(next);
          setLoadError(null);
        })
        .catch((cause: unknown) =>
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Az eladás visszavételei nem tölthetők be.",
          ),
        ),
    [sale.id, token],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError && !state)
    return (
      <Alert
        variant="danger"
        title="Az eladás visszavételei nem tölthetők be"
        description={loadError}
      />
    );
  if (!state || (!canManage && state.returns.length === 0)) return null;

  const names = new Map(sale.lines.map((line) => [line.id, line]));
  const nameOf = (lineId: string) => names.get(lineId)?.productName ?? lineId;
  const open = state.lines.filter(
    (line) => Number(line.returnableQuantity) > 0,
  );
  // its points were not worth 1 Ft: everything at once, but a damaged piece can still stay off the stock
  const atOnce = state.loyalty?.atOnce ?? false;
  const rowOf = (line: PosSaleReturnableLine): Row => {
    const typed = rows[line.lineId] ?? EMPTY_ROW;
    return state.wholeOnly || atOnce
      ? {
          quantity: line.returnableQuantity,
          restock: state.wholeOnly || typed.restock,
        }
      : typed;
  };
  const chosen = open.flatMap((line) => {
    const row = rowOf(line);
    const quantity = Number(row.quantity || 0);
    return quantity === 0 ? [] : [{ line, quantity, restock: row.restock }];
  });
  const invalid = chosen.some(
    ({ line, quantity }) =>
      !(quantity > 0) || quantity > Number(line.returnableQuantity),
  );
  const needsNote =
    chosen.some(({ restock }) => !restock) && note.trim() === "";
  const total = invalid
    ? 0
    : chosen.reduce(
        (sum, { line, quantity }) => sum + grossOf(line, quantity),
        0,
      );
  const back =
    total > 0 || (chosen.length > 0 && !invalid)
      ? posReturnBack(state.loyalty, {
          gross: total,
          everythingBack: open.every((line) =>
            chosen.some(
              (row) =>
                row.line === line &&
                row.quantity === Number(line.returnableQuantity),
            ),
          ),
        })
      : { money: 0, points: 0 };
  const onlyPoints = back.money === 0 && back.points > 0;
  const toStock = chosen.filter(({ restock }) => restock).length;
  const returnedTotal = state.returns.map(backOf).reduce(
    (sum, row) => ({
      money: sum.money + row.money,
      points: sum.points + row.points,
    }),
    { money: 0, points: 0 },
  );

  const change = (lineId: string, over: Partial<Row>) =>
    setRows((current) => ({
      ...current,
      [lineId]: { ...(current[lineId] ?? EMPTY_ROW), ...over },
    }));

  const send = async (input: CreatePosReturnInput) => {
    setAsking(false);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const recorded = await posApi.returnSale(token, sale.id, input);
      setUnanswered(null);
      setRows({});
      setNote("");
      setDone(recorded);
      onReturned();
    } catch (cause) {
      const refused = refusedByServer(cause);
      setUnanswered(refused ? null : input);
      setError(
        refused
          ? cause.message
          : `${cause instanceof ApiError ? `${cause.message} ` : ""}A visszavétel lehet, hogy rögzült. Próbáld újra: ugyanaz a visszavétel kétszer nem rögzül. Ha előbb újratöltöd a lapot, nézd meg a korábbi visszavételek között, mielőtt újra rögzíted.`,
      );
    }
    // also after a refusal: another till may have taken something back meanwhile
    await load();
    setBusy(false);
  };

  const confirm = () =>
    void send({
      key: newPosRequestKey("visszavetel"),
      // nothing goes back in money: the sale's own way stands on the record
      refundMethod: onlyPoints ? (sale.paymentMethod ?? "CASH") : method,
      ...(state.loyalty ? { shown: back } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      lines: chosen.map(({ line, quantity, restock }) => ({
        lineId: line.lineId,
        quantity,
        restock,
      })),
    });

  return (
    <PilotCard>
      <PilotCardHeader
        title="Visszavétel"
        action={
          state.returns.length > 0 ? (
            <PilotBadge variant="amber">
              {backText(returnedTotal)} visszaadva
            </PilotBadge>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4 p-4 text-xs">
        {done ? (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-[10px] bg-pilot-aqua-50 p-3 text-pilot-grey-900"
          >
            <p className="font-semibold">
              A visszavétel rögzítve ({done.number}). Visszajár a vevőnek:{" "}
              {backText(backOf(done))}.
            </p>
            <Steps steps={outsideSteps(done, sale)} />
          </div>
        ) : null}

        {canManage && state.refusal ? (
          <p className="text-pilot-grey-700">{state.refusal}</p>
        ) : null}
        {!state.refusal && open.length === 0 ? (
          <p className="text-pilot-grey-700">
            Az eladás minden tételét visszavették.
          </p>
        ) : null}

        {canManage && !state.refusal && open.length > 0 && !unanswered ? (
          <form
            aria-label="Visszavétel"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && chosen.length > 0 && !invalid && !needsNote)
                setAsking(true);
            }}
          >
            <p className="text-pilot-grey-600">
              {state.wholeOnly
                ? "Ennél a régebbi eladásnál a készlet nem bontható tételekre, ezért csak minden megmaradt tétel egyszerre vehető vissza, és mind visszakerül a készletre. A sérült darabot utána a pénztár „Belső felhasználás” gombjával vezesd ki."
                : atOnce
                  ? "Ennél az eladásnál egy pont nem 1 Ft volt, ezért csak minden megmaradt tétel egyszerre vehető vissza."
                  : "Válaszd ki, miből hány darab jön vissza. A vevő azt kapja vissza, amit fizetett érte. Cserénél az új terméket utána új eladásként rögzítsd."}
              {state.loyalty
                ? " Az eladás egy részét hűségponttal fizették: annak az arányos része pontban jár vissza."
                : ""}
            </p>
            <ul className="flex flex-col divide-y divide-pilot-grey-100">
              {open.map((line) => {
                const detail = names.get(line.lineId);
                const row = rowOf(line);
                return (
                  <li
                    key={line.lineId}
                    className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-x-3 gap-y-2 py-3 first:pt-0 sm:grid-cols-[minmax(0,1fr)_96px_240px]"
                  >
                    <span className="min-w-0">
                      <span className="block break-words font-medium text-pilot-grey-900">
                        {nameOf(line.lineId)}
                      </span>
                      <span className="mt-1 block text-pilot-grey-500 tabular-nums">
                        Visszavehető: {line.returnableQuantity}{" "}
                        {detail?.unit ?? ""}, {forint(line.returnableGross)}
                      </span>
                    </span>
                    {state.wholeOnly ? null : (
                      <>
                        <PilotInput
                          type="number"
                          inputMode="decimal"
                          min={0}
                          max={Number(line.returnableQuantity)}
                          step="any"
                          placeholder="0"
                          disabled={busy || atOnce}
                          aria-label={`Visszavett darab: ${nameOf(line.lineId)}`}
                          value={row.quantity}
                          onChange={(quantity) =>
                            change(line.lineId, { quantity })
                          }
                        />
                        <PilotSelect
                          className="col-span-2 sm:col-span-1"
                          aria-label={`Hová kerül: ${nameOf(line.lineId)}`}
                          disabled={busy}
                          value={row.restock ? "yes" : "no"}
                          onChange={(value) =>
                            change(line.lineId, { restock: value === "yes" })
                          }
                        >
                          <option value="yes">Visszakerül a készletre</option>
                          <option value="no">
                            Nem kerül vissza a készletre
                          </option>
                        </PilotSelect>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
            {state.wholeOnly ? null : (
              <p className="text-pilot-grey-600">
                „Nem kerül vissza a készletre”: a sérült, eladhatatlan darab, és
                az is, amit a leltár a visszahozás után már megszámolt a polcon.
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {onlyPoints ? (
                <p className="self-center text-pilot-grey-700">
                  Csak pont jár vissza, pénzt ne adj.
                </p>
              ) : (
                <PilotFormField
                  label="Hogyan kapja vissza a pénzt"
                  htmlFor="pos-return-method"
                >
                  <PilotSelect
                    id="pos-return-method"
                    disabled={busy}
                    value={method}
                    onChange={(value) => setMethod(value as PosPaymentMethod)}
                  >
                    {Object.entries(POS_PAYMENT_METHOD_LABEL).map(
                      ([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ),
                    )}
                  </PilotSelect>
                </PilotFormField>
              )}
              <PilotFormField
                label="Megjegyzés"
                htmlFor="pos-return-note"
                required={chosen.some(({ restock }) => !restock)}
                error={
                  needsNote
                    ? "Írd be, miért nem kerül vissza a készletre."
                    : undefined
                }
              >
                <PilotInput
                  id="pos-return-note"
                  disabled={busy}
                  maxLength={POS_RETURN_NOTE_MAX}
                  aria-invalid={needsNote}
                  value={note}
                  onChange={setNote}
                />
              </PilotFormField>
            </div>
            {invalid ? (
              <p role="alert" className="text-red-600">
                Egy tételből több van megadva, mint amennyi visszavehető, vagy a
                darab nem pozitív.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold tabular-nums text-pilot-grey-900">
                {state.loyalty ? (
                  <>
                    <span className="block">
                      Visszajár pénzben: {forint(back.money)}
                    </span>
                    <span className="block">
                      Visszajár pontban: {back.points} pont
                    </span>
                  </>
                ) : (
                  <>Visszajár: {forint(back.money)}</>
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {state.wholeOnly || atOnce ? null : (
                  <PilotButton
                    variant="secondary"
                    size="regular"
                    disabled={busy}
                    onClick={() =>
                      setRows((current) =>
                        Object.fromEntries(
                          open.map((line) => [
                            line.lineId,
                            {
                              restock: current[line.lineId]?.restock ?? true,
                              quantity: line.returnableQuantity,
                            },
                          ]),
                        ),
                      )
                    }
                  >
                    Minden tétel
                  </PilotButton>
                )}
                <PilotButton
                  variant="danger"
                  size="regular"
                  type="submit"
                  disabled={busy || chosen.length === 0 || invalid || needsNote}
                >
                  {state.wholeOnly || atOnce
                    ? "Minden megmaradt tétel visszavétele"
                    : "Visszavétel"}
                </PilotButton>
              </div>
            </div>
          </form>
        ) : null}

        {error ? (
          <Alert
            variant="danger"
            title={
              unanswered
                ? "Nem tudni, hogy rögzült-e"
                : "A visszavétel nem rögzült"
            }
            description={error}
          />
        ) : null}
        {unanswered ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ul aria-label="Az elküldött visszavétel">
              {unanswered.lines.map((line) => (
                <li key={line.lineId} className="text-pilot-grey-900">
                  {nameOf(line.lineId)}: {line.quantity}{" "}
                  {names.get(line.lineId)?.unit ?? ""}
                </li>
              ))}
            </ul>
            <PilotButton
              variant="danger"
              size="regular"
              disabled={busy}
              onClick={() => void send(unanswered)}
            >
              Újrapróbálás
            </PilotButton>
          </div>
        ) : null}

        {state.returns.length > 0 ? (
          <ul
            aria-label="Korábbi visszavételek"
            className="flex flex-col gap-2"
          >
            {state.returns.map((row) => (
              <li
                key={row.id}
                className="flex flex-col gap-1 rounded-[10px] bg-pilot-grey-100 p-3"
              >
                <span className="flex flex-wrap justify-between gap-x-3 text-pilot-grey-900">
                  <span>
                    {row.number} ·{" "}
                    {new Date(row.occurredAt).toLocaleString("hu-HU")}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {backText(backOf(row))}
                    {Number(row.refundGross) > 0 || !row.loyalty
                      ? ` · ${POS_PAYMENT_METHOD_LABEL[row.refundMethod]}`
                      : ""}
                  </span>
                </span>
                {row.lines.map((line) => (
                  <span key={line.lineId} className="text-pilot-grey-600">
                    {line.productName}: {line.quantity} {line.unit}
                    {line.restock ? "" : ", nem került vissza a készletre"}
                  </span>
                ))}
                <PilotPosReturnLoyalty
                  row={row}
                  token={token}
                  canManage={canManage}
                  onChanged={load}
                />
                <span className="text-pilot-grey-500">
                  {row.performedByName ?? "—"}
                  {row.note ? ` · ${row.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <ConfirmDialog
        open={asking}
        title="Rögzíted a visszavételt?"
        consequence={`${chosen.length} tétel jön vissza, ebből ${toStock} a készletre. ${
          onlyPoints
            ? `A vevő ${back.points} pontot kap vissza, pénzt nem.`
            : back.points > 0
              ? `A vevő ${forint(back.money)}-ot (${POS_PAYMENT_METHOD_LABEL[method]}) és ${back.points} pontot kap vissza.`
              : `A vevő ${forint(back.money)}-ot kap vissza (${POS_PAYMENT_METHOD_LABEL[method]}).`
        }`}
        recovery="Az OS-ben a visszavétel nem vonható vissza. Téves rögzítésnél a készletet külön kell javítani."
        confirmLabel="Visszavétel rögzítése"
        busy={busy}
        onConfirm={confirm}
        onCancel={() => setAsking(false)}
      />
    </PilotCard>
  );
}
