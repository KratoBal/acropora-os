"use client";
import { Icon } from "@acropora/ui";
import {
  WEBSHOP_CUSTOM_LINE_QUANTITY_MAX,
  WEBSHOP_CUSTOM_LINE_TITLE_MAX,
  WEBSHOP_LINE_PRICE_MAX,
  WEBSHOP_LINE_PRICE_MIN,
  webshopLineChange,
  webshopLineTotalRefusal,
  type WebshopOrderCustomLineAdd,
  type WebshopOrderDetail,
  type WebshopOrderLine,
  type WebshopOrderLineAdd,
  type WebshopOrderLineEdit,
  type WebshopOrderSplitInput,
  type WebshopOrderSplitResult,
  type WebshopVariantOption,
} from "@acropora/types";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import {
  PilotButton,
  PilotDialog,
  PilotInput,
  PilotSegmentedControl,
} from "@/components/pilot/pilot-ui";
import type { LineSelection } from "./line-selection";

/**
 * A TÉTELEK TÁBLÁJA A MŰVELETEKKEL (Rendelések, 6. PR; a prompt 12-13. pontja,
 * Figma 501:1642). Soronként kijelölő és három ikon: mennyiség, csere,
 * törlés. A kijelölés a „Szétbontás” műveletet nyitja (a kártya fejlécében).
 * A műveletek csak akkor állnak, ha a tételek most módosíthatók; ha nem, a
 * tábla alatt áll, miért.
 */

const SwapIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 8h13l-3-3M20 16H7l3 3" />
  </svg>
);
const TrashIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </svg>
);
export const ScissorsIcon = () => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
  </svg>
);

function RowAction({
  label,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`rounded-md p-1.5 ${danger ? "text-pilot-red-700 hover:bg-pilot-red-50" : "text-pilot-grey-600 hover:bg-pilot-grey-100"}`}
    >
      {children}
    </button>
  );
}

export function DialogShell({
  title,
  onClose,
  busy,
  error,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <PilotDialog open onClose={busy ? () => undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="space-y-4 p-5"
      >
        <h2 className="text-base font-semibold text-pilot-grey-900">{title}</h2>
        {children}
        {error ? (
          <p
            role="alert"
            className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
          >
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">{footer}</div>
      </div>
    </PilotDialog>
  );
}

type Open =
  | { kind: "quantity"; line: WebshopOrderLine }
  | { kind: "replace"; line: WebshopOrderLine }
  | { kind: "remove"; line: WebshopOrderLine }
  | { kind: "price"; line: WebshopOrderLine }
  | { kind: "add" }
  | null;

export function OrderLinesTable({
  order,
  money,
  canManage,
  selection,
  onEdit,
  onAdd,
  onAddCustom,
  onSearchVariants,
}: {
  order: WebshopOrderDetail;
  money: (value: number) => string;
  canManage: boolean;
  selection: LineSelection;
  onEdit: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
  onAdd: (line: WebshopOrderLineAdd) => Promise<void>;
  onAddCustom: (line: WebshopOrderCustomLineAdd) => Promise<void>;
  onSearchVariants: (query: string) => Promise<WebshopVariantOption[]>;
}) {
  const [open, setOpen] = useState<Open>(null);
  const editable = canManage && order.lineEdit.allowed;
  const addRefusal =
    webshopLineTotalRefusal(order.lineTotalLimits, order.totals.total, {
      difference: WEBSHOP_LINE_PRICE_MIN,
    }) ??
    (order.lines.some((line) => line.giftCard)
      ? "Ajándékkártyás rendeléshez más tétel nem adható."
      : null);
  return (
    <>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="border-b border-pilot-grey-200 text-[11px] uppercase tracking-[0.05em] text-pilot-grey-500">
              <th className="py-2 pr-3 font-semibold">Termék</th>
              <th className="py-2 pr-3 font-semibold">Cikkszám</th>
              <th className="whitespace-nowrap py-2 pr-3 text-right font-semibold">
                Menny.
              </th>
              <th className="whitespace-nowrap py-2 pr-3 text-right font-semibold">
                Egységár
              </th>
              <th className="whitespace-nowrap py-2 pr-3 text-right font-semibold">
                Összesen
              </th>
              {canManage ? (
                <th className="py-2">
                  <span className="sr-only">Kijelölés és műveletek</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-pilot-grey-100">
            {order.lines.map((line) => (
              <tr key={line.id}>
                <td className="py-3 pr-3 text-pilot-grey-900">
                  {line.title}
                  {line.variantTitle ? (
                    <span className="block text-xs text-pilot-grey-500">
                      {line.variantTitle}
                    </span>
                  ) : null}
                </td>
                <td className="whitespace-nowrap py-3 pr-3 text-xs text-pilot-grey-600">
                  {line.custom ? "Egyedi tétel" : (line.sku ?? "—")}
                </td>
                <td className="whitespace-nowrap py-3 pr-3 text-right">
                  {line.quantity}
                  {line.exceedsStock ? (
                    <span
                      data-testid="line-exceeds-stock"
                      className="block text-xs font-medium text-pilot-red-700"
                    >
                      Több, mint a készlet ({line.stockOnHand ?? 0} db)
                    </span>
                  ) : null}
                </td>
                <td className="whitespace-nowrap py-3 pr-3 text-right">
                  {money(line.unitPrice)}
                </td>
                <td className="whitespace-nowrap py-3 pr-3 text-right font-semibold">
                  {money(line.total)}
                </td>
                {canManage ? (
                  <td className="py-3">
                    <div className="flex items-center justify-end gap-1">
                      <input
                        type="checkbox"
                        aria-label={`${line.title} kijelölése`}
                        checked={selection.isSelected(line.id)}
                        onChange={() => selection.toggle(line.id)}
                        className="mr-1 size-4"
                      />
                      {editable ? (
                        <>
                          <RowAction
                            label="Mennyiség módosítása"
                            onClick={() => setOpen({ kind: "quantity", line })}
                          >
                            <Icon name="pencil" size={16} />
                          </RowAction>
                          {line.giftCard ? null : (
                            <RowAction
                              label="Egységár módosítása"
                              onClick={() => setOpen({ kind: "price", line })}
                            >
                              <span className="text-xs font-semibold">Ft</span>
                            </RowAction>
                          )}
                          <RowAction
                            label="Termék cseréje"
                            onClick={() => setOpen({ kind: "replace", line })}
                          >
                            <SwapIcon />
                          </RowAction>
                          <RowAction
                            label="Tétel törlése"
                            danger
                            onClick={() => setOpen({ kind: "remove", line })}
                          >
                            <TrashIcon />
                          </RowAction>
                        </>
                      ) : null}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canManage && !order.lineEdit.allowed && order.lineEdit.reason ? (
        <p className="mt-2 text-xs text-pilot-grey-500">
          {order.lineEdit.reason}
        </p>
      ) : null}
      {editable ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={addRefusal !== null}
            onClick={() => setOpen({ kind: "add" })}
          >
            Tétel hozzáadása
          </PilotButton>
          {addRefusal ? (
            <p className="text-xs text-pilot-grey-500">{addRefusal}</p>
          ) : null}
        </div>
      ) : null}
      {open?.kind === "add" ? (
        <AddDialog
          order={order}
          money={money}
          onClose={() => setOpen(null)}
          onAdd={onAdd}
          onAddCustom={onAddCustom}
          onSearch={onSearchVariants}
        />
      ) : null}
      {open?.kind === "price" ? (
        <PriceDialog
          order={order}
          line={open.line}
          money={money}
          onClose={() => setOpen(null)}
          onEdit={onEdit}
        />
      ) : null}
      {open?.kind === "quantity" ? (
        <QuantityDialog
          order={order}
          money={money}
          line={open.line}
          onClose={() => setOpen(null)}
          onEdit={onEdit}
        />
      ) : null}
      {open?.kind === "replace" ? (
        <ReplaceDialog
          order={order}
          money={money}
          line={open.line}
          onClose={() => setOpen(null)}
          onEdit={onEdit}
          onSearch={onSearchVariants}
        />
      ) : null}
      {open?.kind === "remove" ? (
        <RemoveDialog
          order={order}
          money={money}
          line={open.line}
          onClose={() => setOpen(null)}
          onEdit={onEdit}
        />
      ) : null}
    </>
  );
}

/** Egy művelet futtatása a párbeszédből: siker után bezár, hiba a párbeszédben marad. */
function useRun(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A tétel nem változott.",
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function QuantityDialog({
  order,
  money,
  line,
  onClose,
  onEdit,
}: {
  order: WebshopOrderDetail;
  money: (value: number) => string;
  line: WebshopOrderLine;
  onClose: () => void;
  onEdit: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
}) {
  const [value, setValue] = useState(String(line.quantity));
  const { busy, error, run } = useRun(onClose);
  const quantity = Number(value);
  const whole = Number.isInteger(quantity) && quantity >= 1;
  const change = whole ? webshopLineChange(line, { quantity }) : null;
  const blocked = change && refusalOf(order, change);
  const valid = whole && !blocked;
  return (
    <DialogShell
      title="Mennyiség módosítása"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        <>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant="primary"
            disabled={busy || !valid}
            onClick={() =>
              void run(() => onEdit(line.id, { kind: "quantity", quantity }))
            }
          >
            Mentés
          </PilotButton>
        </>
      }
    >
      <p className="text-sm text-pilot-grey-700">{line.title}</p>
      <label className="block text-xs text-pilot-grey-500">
        Új mennyiség
        <PilotInput
          aria-label="Új mennyiség"
          type="number"
          min={1}
          value={value}
          onChange={setValue}
          className="mt-1"
        />
      </label>
      <p className="text-xs text-pilot-grey-500">
        A rendelés összege változik; kártyás fizetésnél a levonás a
        Kiszállításkor megy, az új összeggel.
      </p>
      {blocked ? <p className="text-xs text-pilot-red-700">{blocked}</p> : null}
      <NewTotal
        order={order}
        change={valid && quantity !== line.quantity ? change : null}
        money={money}
      />
    </DialogShell>
  );
}

/** The shop's products by name or SKU, one to pick; with `money` the row also says what the shop charges. */
function VariantSearch({
  onSearch,
  picked,
  onPick,
  money,
}: {
  onSearch: (query: string) => Promise<WebshopVariantOption[]>;
  picked: string | null;
  onPick: (option: WebshopVariantOption | null) => void;
  money?: (value: number) => string;
}) {
  const name = useId();
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<WebshopVariantOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = async () => {
    setError(null);
    onPick(null);
    try {
      setOptions(await onSearch(query));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A keresés nem sikerült.",
      );
    }
  };
  return (
    <>
      <div className="flex gap-2">
        <PilotInput
          aria-label="Termék keresése"
          placeholder="Név vagy cikkszám"
          value={query}
          onChange={setQuery}
        />
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={query.trim().length < 2}
          onClick={() => void search()}
        >
          Keresés
        </PilotButton>
      </div>
      {options ? (
        options.length ? (
          <ul
            aria-label="Találatok"
            className="max-h-48 space-y-1 overflow-y-auto"
          >
            {options.map((option) => (
              <li key={option.variantId}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={name}
                    checked={picked === option.variantId}
                    onChange={() => onPick(option)}
                  />
                  {option.title}
                  {option.sku ? (
                    <span className="text-xs text-pilot-grey-500">
                      {option.sku}
                    </span>
                  ) : null}
                  {money && option.price ? (
                    <span className="ml-auto whitespace-nowrap text-xs text-pilot-grey-600">
                      {money(option.price)}
                    </span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-pilot-grey-500">Nincs találat.</p>
        )
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
        >
          {error}
        </p>
      ) : null}
    </>
  );
}

const refusalOf = (
  order: WebshopOrderDetail,
  change: { difference: number; estimate?: boolean },
) => webshopLineTotalRefusal(order.lineTotalLimits, order.totals.total, change);

const goodPrice = (price: number) =>
  Number.isInteger(price) &&
  price >= WEBSHOP_LINE_PRICE_MIN &&
  price <= WEBSHOP_LINE_PRICE_MAX;

/**
 * WHAT THE CHANGE DOES TO THE ORDER'S MONEY, said before it is saved (card 551c792e): the new total, the shipping fee that stays, and
 * what has to be collected besides, by the way the order is paid.
 */
function NewTotal({
  order,
  change,
  money,
}: {
  order: WebshopOrderDetail;
  /** What the lines change by; `null`: not filled in yet, or not allowed. */
  change: { difference: number; estimate?: boolean } | null;
  money: (value: number) => string;
}) {
  if (!change) return null;
  const { difference, estimate } = change;
  const total = order.totals.total + difference;
  const held =
    order.payment?.state === "AUTHORIZED" &&
    order.payment.stripePaymentIntentId !== null
      ? order.payment.authorized
      : null;
  // the shop says what today's total still lacks: whatever else it has is held, or paid through an earlier link
  const covered =
    held !== null && order.cardPayment
      ? Math.max(
          held,
          order.totals.total - (order.cardPayment.due?.amount ?? 0),
        )
      : held;
  const limits = order.lineTotalLimits;
  const back = (limits?.paid ?? 0) - total;
  return (
    <div
      role="status"
      className="space-y-1 rounded-lg bg-pilot-grey-50 p-3 text-sm text-pilot-grey-700"
    >
      <p>
        Új végösszeg: {estimate ? "kb. " : ""}
        <span className="font-semibold text-pilot-grey-900">
          {money(total)}
        </span>{" "}
        (most {money(order.totals.total)})
      </p>
      {estimate ? (
        <p className="text-xs">
          A tétel kedvezménye az új árral arányosan változik, a pontos összeg
          mentés után látszik.
        </p>
      ) : null}
      <p className="text-xs">A szállítási díj nem változik.</p>
      {held !== null && covered !== null && total > covered ? (
        <p className="text-xs font-medium text-pilot-amber-700">
          A kártyán {money(held)} van zárolva
          {covered > held
            ? `, és ${money(covered - held)} már ki van fizetve`
            : ""}
          . A {money(total - covered)} különbözetre fizetési linket kell
          küldeni, és a csomag csak a kifizetése után adható fel.
        </p>
      ) : null}
      {difference < 0 && back > 0 ? (
        <p className="text-xs font-medium text-pilot-amber-700">
          Befizetve: {money(limits!.paid!)}. Ebből {money(back)} visszajár a
          vevőnek, ezt a rendszer magától nem utalja vissza.
        </p>
      ) : null}
      {difference < 0 && limits?.max === null ? (
        <p className="text-xs font-medium text-pilot-amber-700">
          Nézd meg kétszer: a végösszeget mentés után már nem lehet
          visszaemelni.
        </p>
      ) : null}
      {order.proforma ? (
        <p className="text-xs font-medium text-pilot-amber-700">
          A díjbekérő a régi összegről szól, azt külön kell rendezni.
        </p>
      ) : null}
    </div>
  );
}

function AddDialog({
  order,
  money,
  onClose,
  onAdd,
  onAddCustom,
  onSearch,
}: {
  order: WebshopOrderDetail;
  money: (value: number) => string;
  onClose: () => void;
  onAdd: (line: WebshopOrderLineAdd) => Promise<void>;
  onAddCustom: (line: WebshopOrderCustomLineAdd) => Promise<void>;
  onSearch: (query: string) => Promise<WebshopVariantOption[]>;
}) {
  const [custom, setCustom] = useState(false);
  const [title, setTitle] = useState("");
  // one for the window's life: a repeat after a lost answer is the same request to the shop
  const [requestId] = useState(() => crypto.randomUUID());
  const [picked, setPicked] = useState<WebshopVariantOption | null>(null);
  const [count, setCount] = useState("1");
  const [price, setPrice] = useState("");
  const { busy, error, run } = useRun(onClose);
  const quantity = Number(count);
  const unitPrice = Number(price);
  const filled =
    (custom
      ? title.trim() !== "" && quantity <= WEBSHOP_CUSTOM_LINE_QUANTITY_MAX
      : picked !== null) &&
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    goodPrice(unitPrice);
  const change = { difference: quantity * unitPrice };
  const blocked = filled ? refusalOf(order, change) : null;
  const valid = filled && blocked === null;
  return (
    <DialogShell
      title="Tétel hozzáadása"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        <>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant="primary"
            disabled={busy || !valid}
            onClick={() =>
              void run(() =>
                custom
                  ? onAddCustom({
                      requestId,
                      title: title.trim(),
                      quantity,
                      unitPrice,
                      expectedTotal: order.totals.total,
                    })
                  : onAdd({
                      variantId: picked!.variantId,
                      quantity,
                      unitPrice,
                      version: order.version,
                    }),
              )
            }
          >
            Hozzáadás
          </PilotButton>
        </>
      }
    >
      <PilotSegmentedControl
        options={["Termék", "Egyedi tétel"]}
        value={custom ? "Egyedi tétel" : "Termék"}
        onChange={(value) => {
          setCustom(value === "Egyedi tétel");
          setPicked(null);
          setPrice("");
        }}
      />
      {custom ? (
        <label className="block text-xs text-pilot-grey-500">
          Megnevezés (így áll a számlán)
          <PilotInput
            aria-label="Megnevezés"
            value={title}
            maxLength={WEBSHOP_CUSTOM_LINE_TITLE_MAX}
            onChange={setTitle}
            className="mt-1"
          />
        </label>
      ) : (
        <VariantSearch
          onSearch={onSearch}
          picked={picked?.variantId ?? null}
          onPick={(option) => {
            setPicked(option);
            setPrice(option?.price ? String(option.price) : "");
          }}
          money={money}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-xs text-pilot-grey-500">
          Mennyiség
          <PilotInput
            aria-label="Mennyiség"
            type="number"
            min={1}
            value={count}
            onChange={setCount}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-pilot-grey-500">
          Egységár, bruttó (Ft)
          <PilotInput
            aria-label="Egységár"
            type="number"
            min={WEBSHOP_LINE_PRICE_MIN}
            value={price}
            onChange={setPrice}
            className="mt-1"
          />
        </label>
      </div>
      {picked && !picked.price ? (
        <p className="text-xs text-pilot-grey-600">
          Ennek a terméknek a bolti árát az OS nem ismeri, írd be az árat.
        </p>
      ) : null}
      {custom ? (
        <p className="text-xs text-pilot-grey-600">
          {order.customLineVatRate === undefined
            ? "ÁFA: a bolt alapkulcsa szerint."
            : `ÁFA: ${order.customLineVatRate}%, a bolt alapkulcsa.`}{" "}
          Készletet nem érint. A bolt nem tudja róla, hogy nehéz, fagyasztott
          vagy élő áru: nézd meg, hogy a rendelés szállítási módja megfelel-e.
        </p>
      ) : null}
      {blocked ? <p className="text-xs text-pilot-red-700">{blocked}</p> : null}
      <NewTotal order={order} change={valid ? change : null} money={money} />
      {order.totals.discount > 0 ? (
        <p className="text-xs text-pilot-grey-600">
          A rendelés kuponja erre a tételre nem vonatkozik.
        </p>
      ) : null}
    </DialogShell>
  );
}

function PriceDialog({
  order,
  line,
  money,
  onClose,
  onEdit,
}: {
  order: WebshopOrderDetail;
  line: WebshopOrderLine;
  money: (value: number) => string;
  onClose: () => void;
  onEdit: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
}) {
  const [value, setValue] = useState(String(line.unitPrice));
  const { busy, error, run } = useRun(onClose);
  const unitPrice = Number(value);
  const changed = goodPrice(unitPrice) && unitPrice !== line.unitPrice;
  const change = webshopLineChange(line, { unitPrice });
  const blocked = changed ? refusalOf(order, change) : null;
  const valid = changed && blocked === null;
  return (
    <DialogShell
      title="Egységár módosítása"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        <>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant="primary"
            disabled={busy || !valid}
            onClick={() =>
              void run(() =>
                onEdit(line.id, {
                  kind: "price",
                  unitPrice,
                  version: order.version,
                }),
              )
            }
          >
            Mentés
          </PilotButton>
        </>
      }
    >
      <p className="text-sm text-pilot-grey-700">
        {line.title}, {line.quantity} db. Most {money(line.unitPrice)} / db.
      </p>
      <label className="block text-xs text-pilot-grey-500">
        Új egységár, bruttó (Ft)
        <PilotInput
          aria-label="Új egységár"
          type="number"
          min={WEBSHOP_LINE_PRICE_MIN}
          value={value}
          onChange={setValue}
          className="mt-1"
        />
      </label>
      {blocked ? <p className="text-xs text-pilot-red-700">{blocked}</p> : null}
      <NewTotal order={order} change={valid ? change : null} money={money} />
    </DialogShell>
  );
}

/**
 * WHAT A SWAP DOES TO MONEY THAT HAS ALREADY COME IN (acrobot 89542, 89548; barracuda 89579). The window does not refuse a swap for
 * its sum, so once a product is picked it says what to do; a swap that does not move the total says nothing. It must not ask for money
 * that cannot be taken, and a transfer's invoice is only issued for what came in.
 */
function SwapMoney({
  order,
  line,
  option,
  quantity,
  money,
}: {
  order: WebshopOrderDetail;
  line: WebshopOrderLine;
  option: WebshopVariantOption | null;
  quantity: number;
  money: (value: number) => string;
}) {
  const limits = order.lineTotalLimits;
  if (!limits) return null;
  // what the order has already been given: a transfer in full, an advance, or the card's money (nothing for credits)
  const came = limits.min ?? limits.paid;
  const transfer = limits.min !== undefined;
  // a transfer whose invoice is settled already, not by us
  const settled = transfer && limits.max === null;
  const advance = !transfer && came !== undefined && limits.max === null;
  const say = (text: string) => (
    <p role="status" className="text-xs font-medium text-pilot-amber-700">
      {text}
    </p>
  );

  if (!option || !(Number.isInteger(quantity) && quantity >= 1)) {
    if (!transfer) return null;
    return say(
      settled
        ? "A rendelés ki van fizetve, a számlája ki van egyenlítve. Csak pontosan ugyanannyiba kerülő termékre cseréld: ha a végösszeg eltér, az itt utólag nem javítható."
        : "A csere után nézd meg a végösszeget: a számla csak pontosan a beérkezett összegről állítható ki. Eltérésnél a tétel egységárát igazítsd hozzá.",
    );
  }
  if (!option.price) {
    const unseen = "Ennek a terméknek az árát itt nem látom.";
    if (settled)
      return say(
        `${unseen} A számla már ki van egyenlítve: ha a végösszeg eltér, az itt utólag nem javítható.`,
      );
    if (transfer)
      return say(
        `${unseen} Számla csak pontosan a beérkezett ${money(came!)} összegről készül: ha a csere után a végösszeg eltér, igazítsd hozzá a tétel egységárát, különben nem készül számla.`,
      );
    if (advance)
      return say(
        `${unseen} Az előleg (${money(came!)}) megérkezett: a még fizetendő rész az új végösszegből jön ki, és ha az az előlegnél kisebb, a különbözet visszajár.`,
      );
    return say(
      `${unseen} ${limits.over}${came === undefined ? "" : " Ha kevesebb lesz, a különbözet visszajár a vevőnek."}`,
    );
  }

  const { difference, estimate } = webshopLineChange(line, {
    unitPrice: option.price,
    quantity,
  });
  if (difference === 0) return null;
  const total = order.totals.total + difference;
  const about = estimate ? "kb. " : "";
  const head = `Az új végösszeg ${about}${money(total)} (most ${money(order.totals.total)}).`;
  // the card's money is taken, or credits paid: more than that cannot be charged, and the shop refuses the swap
  if (!transfer && !advance) {
    const refused = webshopLineTotalRefusal(limits, order.totals.total, {
      difference,
      estimate,
    });
    if (refused) return say(`${head} ${refused}`);
  }
  if (came === undefined) return null;
  const back = came - total;
  if (!advance && back === 0) return null;
  if (advance)
    return say(
      back > 0
        ? `${head} ${about}${money(back)} visszajár a vevőnek, vissza kell adni: a rendszer magától nem utalja vissza.`
        : `${head} Az előleg (${money(came)}) megérkezett, a még fizetendő rész ${about}${money(-back)} lesz.`,
    );
  const what =
    back > 0
      ? `${about}${money(back)} visszajár${transfer ? "na" : ""} a vevőnek`
      : `A ${about}${money(-back)} különbözetet a vevőnek még be kell${transfer ? "ene" : ""} fizetnie`;
  // the card's money: only what goes back is said; a total above it that is not refused has nothing to be done with here
  if (!transfer)
    return back > 0
      ? say(
          `${head} ${what}, vissza kell adni: a rendszer magától nem utalja vissza.`,
        )
      : null;
  return say(
    settled
      ? `${head} ${what}, de a számla már ki van egyenlítve a régi összegről, és az eltérés itt utólag nem javítható: csak pontosan ugyanannyiba kerülő termékre cseréld.`
      : `${head} ${what}, de számla így sem készül: az csak a beérkezett ${money(came)} összegről állítható ki. A csere után igazítsd a tétel egységárát úgy, hogy a végösszeg ennyi legyen.`,
  );
}

function ReplaceDialog({
  order,
  money,
  line,
  onClose,
  onEdit,
  onSearch,
}: {
  order: WebshopOrderDetail;
  money: (value: number) => string;
  line: WebshopOrderLine;
  onClose: () => void;
  onEdit: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
  onSearch: (query: string) => Promise<WebshopVariantOption[]>;
}) {
  const [picked, setPicked] = useState<WebshopVariantOption | null>(null);
  const [value, setValue] = useState(String(line.quantity));
  const { busy, error, run } = useRun(onClose);
  const quantity = Number(value);
  return (
    <DialogShell
      title="Termék cseréje"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        <>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant="primary"
            disabled={
              busy || !picked || !(Number.isInteger(quantity) && quantity >= 1)
            }
            onClick={() =>
              void run(() =>
                onEdit(line.id, {
                  kind: "replace",
                  variantId: picked!.variantId,
                  quantity,
                }),
              )
            }
          >
            Csere
          </PilotButton>
        </>
      }
    >
      <p className="text-sm text-pilot-grey-700">Helyette: {line.title}</p>
      <VariantSearch
        onSearch={onSearch}
        picked={picked?.variantId ?? null}
        onPick={setPicked}
        money={money}
      />
      <label className="block text-xs text-pilot-grey-500">
        Mennyiség
        <PilotInput
          aria-label="Mennyiség"
          type="number"
          min={1}
          value={value}
          onChange={setValue}
          className="mt-1"
        />
      </label>
      <SwapMoney
        order={order}
        line={line}
        option={picked}
        quantity={quantity}
        money={money}
      />
    </DialogShell>
  );
}

function RemoveDialog({
  order,
  money,
  line,
  onClose,
  onEdit,
}: {
  order: WebshopOrderDetail;
  money: (value: number) => string;
  line: WebshopOrderLine;
  onClose: () => void;
  onEdit: (itemId: string, edit: WebshopOrderLineEdit) => Promise<void>;
}) {
  const { busy, error, run } = useRun(onClose);
  const change = webshopLineChange(line, { quantity: 0 });
  const blocked = refusalOf(order, change);
  return (
    <DialogShell
      title="Tétel törlése"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        <>
          <PilotButton
            size="regular"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Mégse
          </PilotButton>
          <PilotButton
            size="regular"
            variant="danger"
            disabled={busy || blocked !== null}
            onClick={() => void run(() => onEdit(line.id, { kind: "remove" }))}
          >
            Törlés
          </PilotButton>
        </>
      }
    >
      <p className="text-sm text-pilot-grey-700">
        Törlöd a rendelésből: <span className="font-medium">{line.title}</span>{" "}
        ({line.quantity} db)?
      </p>
      {blocked ? <p className="text-xs text-pilot-red-700">{blocked}</p> : null}
      <NewTotal order={order} change={blocked ? null : change} money={money} />
    </DialogShell>
  );
}

/**
 * A SZÉTBONTÁS PÁRBESZÉDE (acrobot 26310, 2. döntés): a kijelölt tételeket
 * mutatja, és kimondja, hogy maga a bontás (új rendelés a kijelölt
 * tételekkel, a fizetés sorsa) a következő körben készül el.
 */
/** Egy szétbontás azonosítója: a párbeszédablaké, az újraküldés ugyanazt viszi. */
function newRequestId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `split-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

/**
 * A SZÉTBONTÁS (kártya 0a14f739 C/3): a kijelölt tételek, soronként a
 * bontandó mennyiséggel, új kapcsolt rendelésbe kerülnek a webshopban. A
 * kérés azonosítója az ablak megnyitásakor születik, ezért egy elveszett
 * válasz után az újraküldés nem bont kétszer. Az egész rendelés nem bontás.
 */
export function SplitDialog({
  lines,
  allLines,
  reason,
  onClose,
  onSplit,
}: {
  lines: WebshopOrderLine[];
  /** A rendelés összes tétele: az egész rendelés nem bontható. */
  allLines: WebshopOrderLine[];
  /** Ha nem `null`, most nem bontható, és ez az oka. */
  reason: string | null;
  onClose: () => void;
  onSplit: (
    input: WebshopOrderSplitInput,
  ) => Promise<WebshopOrderSplitResult["created"]>;
}) {
  const [requestId] = useState(newRequestId);
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map((line) => [line.id, String(line.quantity)])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<
    WebshopOrderSplitResult["created"] | null
  >(null);
  const wanted = lines.map((line) => ({
    itemId: line.id,
    quantity: Number(quantities[line.id]),
  }));
  const invalid = lines.find((line, index) => {
    const quantity = wanted[index]!.quantity;
    return (
      !Number.isInteger(quantity) || quantity < 1 || quantity > line.quantity
    );
  });
  const whole = allLines.every(
    (line) =>
      wanted.find((item) => item.itemId === line.id)?.quantity ===
      line.quantity,
  );
  const hint = invalid
    ? `${invalid.title}: 1 és ${invalid.quantity} közötti mennyiség bontható.`
    : whole
      ? "Minden tétel teljes mennyisége nem bontás: az eredeti rendelésben maradnia kell valaminek."
      : null;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      setCreated(await onSplit({ lines: wanted, requestId }));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A bontás nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogShell
      title="Szétbontás"
      onClose={onClose}
      busy={busy}
      error={error}
      footer={
        created || reason ? (
          <PilotButton size="regular" variant="secondary" onClick={onClose}>
            Bezárás
          </PilotButton>
        ) : (
          <>
            <PilotButton
              size="regular"
              variant="secondary"
              disabled={busy}
              onClick={onClose}
            >
              Mégse
            </PilotButton>
            <PilotButton
              size="regular"
              variant="primary"
              disabled={busy || hint !== null}
              onClick={() => void submit()}
            >
              {busy ? "Bontás…" : "Szétbontás"}
            </PilotButton>
          </>
        )
      }
    >
      {created ? (
        <div className="space-y-2 text-sm text-pilot-grey-800">
          <p>
            Létrejött a{" "}
            {created.displayId !== null ? `#${created.displayId}` : "kapcsolt"}{" "}
            rendelés a kijelölt tételekkel.
          </p>
          {created.awaitingPayment ? (
            <p className="text-pilot-amber-700">
              Az új rendelés fizetésre vár. A fizetési linket az adatlapjáról
              küldd, amikor kiszállítható: a link 6 nap után lejár.
            </p>
          ) : null}
          <Link
            href={`/webshop/rendelesek/${encodeURIComponent(created.id)}`}
            className="font-medium text-pilot-aqua-700 underline"
          >
            Az új rendelés megnyitása
          </Link>
        </div>
      ) : reason ? (
        <p className="text-sm text-pilot-grey-700">{reason}</p>
      ) : (
        <>
          <p className="text-sm text-pilot-grey-600">
            A kijelölt tételek új, kapcsolt rendelésbe kerülnek. Az eredeti
            rendelés összege ennyivel csökken.
          </p>
          <ul aria-label="Kijelölt tételek" className="space-y-2">
            {lines.map((line) => (
              <li
                key={line.id}
                className="flex items-center justify-between gap-3 text-sm text-pilot-grey-800"
              >
                <span className="min-w-0">
                  {line.title}
                  <span className="block text-xs text-pilot-grey-500">
                    a rendelésen: {line.quantity} db
                  </span>
                </span>
                <PilotInput
                  aria-label={`${line.title}: bontandó mennyiség`}
                  type="number"
                  min={1}
                  max={line.quantity}
                  value={quantities[line.id] ?? ""}
                  onChange={(value) =>
                    setQuantities((current) => ({
                      ...current,
                      [line.id]: value,
                    }))
                  }
                  className="w-20"
                />
              </li>
            ))}
          </ul>
          {hint ? <p className="text-xs text-pilot-red-700">{hint}</p> : null}
        </>
      )}
    </DialogShell>
  );
}
