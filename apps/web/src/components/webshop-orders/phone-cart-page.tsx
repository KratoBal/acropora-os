"use client";

import {
  formatMoney,
  hasPermission,
  isPhoneCartQuantity,
  PERMISSIONS,
  phoneCartContactErrors,
  phoneCartOpens,
  WEBSHOP_PHONE_CART_LIMITS,
  type WebshopPhoneCart,
  type WebshopPhoneCartAddress,
  type WebshopPhoneCartContactInput,
  type WebshopPhoneCartLine,
} from "@acropora/types";
import { ConfirmDialog, PilotPageHeader, Skeleton } from "@acropora/ui";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  PilotButton,
  PilotCard,
  PilotInput,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { webshopPhoneCartsApi } from "@/lib/api/webshop-phone-carts";
import { formatDateTimeHu } from "@/lib/format/date";

import {
  ErrorNote,
  phoneCartError,
  phoneCartWriteError,
  PhoneCartContactFields,
  PhoneCartProductPicker,
} from "./phone-cart-fields";
import { PHONE_CARTS_PATH } from "./phone-cart-new-page";
import { phoneCartStateText } from "./phone-cart-state";

const money = (value: number) => formatMoney(value, "HUF");

/** One telephone cart (card 551c792e, part 3): its lines, the customer's contact, and the link. */
export function PhoneCartPage({ id }: { id: string }) {
  const { session } = useAuth();
  const token = session?.token;
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );
  return (
    <PilotThemeRoot className="space-y-6">
      <PilotBackLink href={PHONE_CARTS_PATH} flush>
        Telefonos rendelések
      </PilotBackLink>
      <PilotPageHeader
        eyebrow="Webshop / Telefonos rendelés"
        title="A vevő kosara"
        description="Nézd át a tételeket és a címet, utána küldd el a linket. A vevő a pénztárban fejezi be a rendelést."
      />
      {canManage && token ? (
        <CartEditor token={token} id={id} />
      ) : (
        <p role="status" className="text-sm text-pilot-grey-700">
          Nincs hozzáférésed a rendelések kezeléséhez.
        </p>
      )}
    </PilotThemeRoot>
  );
}

function CartEditor({ token, id }: { token: string; id: string }) {
  const [cart, putCart] = useState<WebshopPhoneCart | null>(null);
  // what is typed and not saved yet: while there is any, no link goes out with the old data
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [contactTyped, setContactTyped] = useState(false);
  const [saves, setSaves] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const setCart = useCallback((next: WebshopPhoneCart | null) => {
    putCart(next);
    setQuantities({});
  }, []);
  const load = useCallback(async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      setCart(await webshopPhoneCartsApi.get(token, id));
    } catch (cause) {
      setError(phoneCartError(cause, "A kosár nem tölthető be."));
    } finally {
      setBusy(false);
    }
  }, [token, id, setCart]);
  useEffect(() => {
    void load();
  }, [load]);

  /*
    EVERY CHANGE THAT FAILED IS FOLLOWED BY A READING: the shop may have done it and only its answer got lost, and then pressing the
    button again would add the piece twice (barracuda 89225). The sentence stays, and the cart under it is the shop's.
  */
  const change = async (
    step: () => Promise<WebshopPhoneCart>,
    unsure = "Megszakadt a kapcsolat, ezért nem tudjuk, megtörtént-e a változás. Nézd meg a kosarat, mielőtt újra próbálod.",
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setCart(await step());
      return true;
    } catch (cause) {
      const sentence = phoneCartWriteError(
        cause,
        "A változás nem sikerült.",
        unsure,
      );
      try {
        setCart(await webshopPhoneCartsApi.get(token, id));
        setError(sentence);
      } catch {
        // an old cart under a lost change would be taken for the new one
        setCart(null);
        setError(sentence);
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    setConfirming(false);
    await change(async () => {
      const result = await webshopPhoneCartsApi.sendLink(token, id);
      if (!result.sent)
        throw new Error(result.message ?? "A levél nem ment el, küldd újra.");
      if (!result.cart)
        throw new Error(
          "A levél elment a vevőnek, de a kosár most nem volt olvasható.",
        );
      setNotice("A link elment a vevőnek.");
      return result.cart;
    }, "Megszakadt a kapcsolat, ezért nem tudjuk, elment-e a levél. Kérdezd meg a vevőt. Ha új linket küldesz, a korábbi megszűnik.");
  };

  if (!cart)
    return error ? (
      <div className="space-y-3">
        <ErrorNote>{error}</ErrorNote>
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={busy}
          onClick={() => void load()}
        >
          A kosár újratöltése
        </PilotButton>
      </div>
    ) : (
      <Skeleton className="h-48" />
    );

  const locked = cart.ordered;
  const unsaved =
    contactTyped ||
    cart.lines.some(
      (line) =>
        (quantities[line.id] ?? String(line.quantity)).trim() !==
        String(line.quantity),
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold text-pilot-grey-900">
          {phoneCartStateText(cart)}
        </p>
        <PilotButton
          variant="secondary"
          disabled={busy}
          onClick={() => void load()}
        >
          Frissítés
        </PilotButton>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {notice ? (
        <p
          role="status"
          className="rounded-lg bg-pilot-green-50 p-3 text-sm text-pilot-green-700"
        >
          {notice}
        </p>
      ) : null}
      {locked ? (
        <p className="rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700">
          Ebből a kosárból már rendelés lett, itt nem módosítható. A{" "}
          <Link href="/webshop/rendelesek" className="underline">
            Rendelések
          </Link>{" "}
          között találod.
        </p>
      ) : cart.paying ? (
        <p className="rounded-lg bg-pilot-amber-100 p-3 text-sm text-pilot-amber-700">
          A vevő már a fizetésnél tart. Ha most módosítasz, előtte szólj neki:
          az összeg megváltozik nála.
        </p>
      ) : null}

      <PilotCard className="space-y-4 p-5">
        <h2 className="text-base font-semibold text-pilot-grey-900">Tételek</h2>
        {cart.lines.length ? (
          <ul aria-label="A kosár tételei" className="space-y-3">
            {cart.lines.map((line) => (
              <LineRow
                key={line.id}
                line={line}
                value={quantities[line.id] ?? String(line.quantity)}
                onType={(value) =>
                  setQuantities((now) => ({ ...now, [line.id]: value }))
                }
                disabled={busy || locked}
                readOnly={locked}
                onSet={(quantity) =>
                  void change(() =>
                    webshopPhoneCartsApi.setLine(token, id, line.id, quantity),
                  )
                }
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-pilot-grey-600">A kosár üres.</p>
        )}
        <p className="text-right text-sm text-pilot-grey-900">
          Összesen: <strong>{money(cart.itemTotal)}</strong>
          <span className="block text-xs text-pilot-grey-500">
            Szállítási díj nélkül, azt a vevő a pénztárban választja.
          </span>
        </p>
        {locked ? null : (
          <PhoneCartProductPicker
            disabled={busy}
            onSearch={(query) =>
              webshopPhoneCartsApi.searchVariants(token, query)
            }
            onAdd={(item) =>
              change(() => webshopPhoneCartsApi.addLine(token, id, item))
            }
          />
        )}
      </PilotCard>

      <PilotCard className="space-y-4 p-5">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          A vevő adatai
        </h2>
        <Contact
          // the fields start again when the shop's values changed, and after every save: the shop may keep a typed value its own way
          // ("Vác " as "Vác"), and then only the save tells that nothing waits any more. A refused change keeps what was typed.
          key={JSON.stringify([saves, cart.email, cart.address])}
          cart={cart}
          disabled={busy || locked}
          onTyped={setContactTyped}
          onSave={(input) =>
            void change(() =>
              webshopPhoneCartsApi.changeContact(token, id, input),
            ).then((saved) => {
              if (saved) setSaves((count) => count + 1);
            })
          }
        />
      </PilotCard>

      {locked ? null : (
        <PilotCard className="space-y-3 p-5">
          <h2 className="text-base font-semibold text-pilot-grey-900">
            Link a vevőnek
          </h2>
          <LinkText cart={cart} />
          <PilotButton
            size="regular"
            variant="primary"
            disabled={
              busy ||
              unsaved ||
              !cart.lines.length ||
              !cart.email ||
              !phoneCartOpens(cart.address)
            }
            onClick={() => setConfirming(true)}
          >
            {cart.link ? "Új link küldése" : "Link küldése"}
          </PilotButton>
          {unsaved ? (
            <p className="text-sm text-pilot-amber-700">
              Előbb mentsd el, amit beírtál: a levél a mentett adatokkal megy.
            </p>
          ) : null}
        </PilotCard>
      )}
      <ConfirmDialog
        open={confirming}
        tone="accent"
        title={cart.link ? "Új linket küldesz?" : "Elküldöd a linket?"}
        consequence={`A levél ide megy: ${cart.email ?? ""}. Olvasd fel a vevőnek, hogy jó-e.`}
        recovery={
          cart.link
            ? "A korábbi link ezzel megszűnik, csak az új nyitja meg a kosarat."
            : "Ha a cím rossz, utána is javítható, és új link küldhető."
        }
        confirmLabel="Küldés"
        busy={busy}
        onConfirm={() => void send()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}

function LineRow({
  line,
  value,
  onType,
  disabled,
  readOnly,
  onSet,
}: {
  line: WebshopPhoneCartLine;
  value: string;
  onType: (value: string) => void;
  disabled: boolean;
  readOnly: boolean;
  onSet: (quantity: number) => void;
}) {
  const quantity = Number(value);
  const changed = value.trim() !== String(line.quantity);
  const save = () => {
    if (changed && !disabled && isPhoneCartQuantity(quantity)) onSet(quantity);
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-b border-pilot-grey-200 pb-3 text-sm">
      <span className="min-w-48 flex-1 break-words text-pilot-grey-900">
        {line.title}
        <span className="block text-xs text-pilot-grey-500">
          {money(line.unitPrice)} / db
        </span>
      </span>
      {readOnly ? (
        <span>{line.quantity} db</span>
      ) : (
        <span className="flex items-center gap-2">
          <PilotInput
            aria-label={`Darab: ${line.title}`}
            type="number"
            min={1}
            max={WEBSHOP_PHONE_CART_LIMITS.quantityMax}
            className="w-20"
            value={value}
            disabled={disabled}
            onChange={onType}
            onKeyDown={(event) => {
              if (event.key === "Enter") save();
            }}
          />
          {changed ? (
            <PilotButton
              variant="primary"
              disabled={disabled || !isPhoneCartQuantity(quantity)}
              aria-label={`Darab mentése: ${line.title}`}
              onClick={save}
            >
              Mentés
            </PilotButton>
          ) : null}
          <PilotButton
            variant="ghost"
            disabled={disabled}
            aria-label={`Levétel: ${line.title}`}
            onClick={() => onSet(0)}
          >
            Levétel
          </PilotButton>
        </span>
      )}
      <strong className="w-28 text-right">{money(line.total)}</strong>
    </li>
  );
}

const trimmed = (address: WebshopPhoneCartAddress) =>
  Object.entries(address).map(([name, value]) => [name, value.trim()]);

function Contact({
  cart,
  disabled,
  onTyped,
  onSave,
}: {
  cart: WebshopPhoneCart;
  disabled: boolean;
  onTyped: (typed: boolean) => void;
  onSave: (input: WebshopPhoneCartContactInput) => void;
}) {
  const [email, setEmail] = useState(cart.email ?? "");
  const [address, setAddress] = useState(cart.address);
  const [errors, setErrors] = useState<
    ReturnType<typeof phoneCartContactErrors>
  >({});
  // spaces at the ends and the e-mail's capitals are not kept: saving them would only end the customer's link
  const changed =
    email.trim().toLowerCase() !== (cart.email ?? "").toLowerCase() ||
    JSON.stringify(trimmed(address)) !== JSON.stringify(trimmed(cart.address));
  useEffect(() => {
    onTyped(changed);
  }, [changed, onTyped]);
  const save = () => {
    const input = { email: cart.accountBound ? null : email, address };
    const found = phoneCartContactErrors(input);
    setErrors(found);
    if (!Object.keys(found).length) onSave(input);
  };
  return (
    <div className="space-y-3">
      {cart.accountBound ? (
        <p className="text-sm text-pilot-grey-700">
          A vevő fiókja: <strong>{cart.email}</strong>. A link erre a címre
          megy; más címhez új kosár kell.
        </p>
      ) : null}
      <PhoneCartContactFields
        email={cart.accountBound ? null : email}
        address={address}
        errors={errors}
        disabled={disabled}
        onEmail={setEmail}
        onAddress={setAddress}
      />
      {changed ? (
        <div className="flex flex-wrap items-center gap-3">
          <PilotButton
            size="regular"
            variant="primary"
            disabled={disabled}
            onClick={save}
          >
            Adatok mentése
          </PilotButton>
          <span className="text-sm text-pilot-grey-600">
            {cart.link
              ? "Mentés után a korábbi link megszűnik, új linket kell küldeni."
              : "A link küldése előtt mentsd el."}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function LinkText({ cart }: { cart: WebshopPhoneCart }) {
  const { link } = cart;
  if (!link)
    return (
      <p className="text-sm text-pilot-grey-700">
        A vevő levelet kap, benne a kosár linkjével. Hat napig él.
      </p>
    );
  const sent = `Elküldve: ${formatDateTimeHu(link.sentAt)}${link.sentByName ? `, ${link.sentByName}` : ""}.`;
  return (
    <p className="text-sm text-pilot-grey-700">
      {sent}{" "}
      {
        {
          live: `Eddig él: ${formatDateTimeHu(link.expiresAt)}.`,
          stopped:
            "Azóta az adatok változtak, ezért ez a link már nem nyílik meg.",
          locked:
            "A vevő túl sokszor írt be rossz irányítószámot vagy telefonszámot, ezért a link lezárult. Egyeztesd vele az adatait, és küldj újat.",
          expired: "A link lejárt.",
        }[link.state]
      }
    </p>
  );
}
