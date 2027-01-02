"use client";

import {
  EMPTY_PHONE_CART_ADDRESS,
  formatMoney,
  hasPermission,
  PERMISSIONS,
  phoneCartContactErrors,
  WEBSHOP_PHONE_CART_LIMITS,
  type WebshopPhoneCartCustomer,
  type WebshopPhoneCartItemInput,
  type WebshopPhoneCartReady,
  type WebshopPhoneCartRow,
} from "@acropora/types";
import { PilotPageHeader, Skeleton } from "@acropora/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";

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
import { phoneCartStateText } from "./phone-cart-state";

/**
 * TELEPHONE ORDERS (card 551c792e, part 3; Balázs, 2027-01-01). The colleague puts the customer's cart together here; the customer
 * gets a link by mail and finishes it in the shop's own checkout, so the terms are accepted and the payment is made by them.
 * No Figma design: built from the Pilot parts of the order pages.
 */
export const PHONE_CARTS_PATH = "/webshop/telefonos-rendeles";

type PickedItem = WebshopPhoneCartItemInput & { title: string };

export function PhoneCartNewPage() {
  const { session } = useAuth();
  const token = session?.token;
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.ORDERS_MANAGE),
  );
  return (
    <PilotThemeRoot className="space-y-6">
      <PilotBackLink href="/webshop/rendelesek" flush>
        Rendelések
      </PilotBackLink>
      <PilotPageHeader
        eyebrow="Webshop / Rendelések"
        title="Telefonos rendelés"
        description="Rakd össze a vevő kosarát, és küldd el neki a linkjét. A vevő a pénztárban fejezi be: ő választ szállítást, ő fogadja el az ÁSZF-et, és ő fizet."
      />
      {canManage && token ? (
        <Ready token={token}>
          <NewCart token={token} />
          <LastCarts token={token} />
        </Ready>
      ) : (
        <p role="status" className="text-sm text-pilot-grey-700">
          Nincs hozzáférésed a rendelések kezeléséhez.
        </p>
      )}
    </PilotThemeRoot>
  );
}

/**
 * While the running shop has no telephone carts, nobody fills the form in for nothing. An unanswered question does not stand in the way,
 * and the page says that it was not answered.
 */
function Ready({ token, children }: { token: string; children: ReactNode }) {
  const [answer, setAnswer] = useState<WebshopPhoneCartReady | null>(null);
  useEffect(() => {
    let live = true;
    webshopPhoneCartsApi.ready(token).then(
      (got) => live && setAnswer(got),
      () => live && setAnswer({ ready: true, unanswered: true }),
    );
    return () => {
      live = false;
    };
  }, [token]);
  if (answer === null) return <Skeleton className="h-48" />;
  if (!answer.ready)
    return (
      <p
        role="status"
        className="rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700"
      >
        A telefonos rendelés a webshop következő kiadásával indul. Addig itt nem
        tudsz kosarat összerakni.
      </p>
    );
  return (
    <>
      {answer.unanswered ? (
        <p
          role="status"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-300"
        >
          A webshop most nem felelt, ezért nem tudjuk, fel tudja-e venni a
          telefonos rendelést. Az űrlapot kitöltheted, de a kosár csak akkor jön
          létre, ha a bolt újra felel.
        </p>
      ) : null}
      {children}
    </>
  );
}

function NewCart({ token }: { token: string }) {
  const router = useRouter();
  const [customer, setCustomer] = useState<WebshopPhoneCartCustomer | null>(
    null,
  );
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState(EMPTY_PHONE_CART_ADDRESS);
  const [items, setItems] = useState<PickedItem[]>([]);
  const [errors, setErrors] = useState<
    ReturnType<typeof phoneCartContactErrors>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const contact = { email: customer ? null : email, address };
    const found = phoneCartContactErrors(contact);
    setErrors(found);
    setError(
      Object.keys(found).length ? "Javítsd a pirossal jelölt adatokat." : null,
    );
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const cart = await webshopPhoneCartsApi.create(token, {
        ...contact,
        customerId: customer?.id ?? null,
        items: items.map(({ variantId, quantity }) => ({
          variantId,
          quantity,
        })),
      });
      // stays busy: the page is on its way out, a second press would make a second cart
      router.push(`${PHONE_CARTS_PATH}/${encodeURIComponent(cart.id)}`);
    } catch (cause) {
      setError(
        phoneCartWriteError(
          cause,
          "A kosár nem jött létre.",
          "Megszakadt a kapcsolat, ezért nem tudjuk, létrejött-e a kosár. Link még nem ment ki. Töltsd újra az oldalt, és nézd meg lent az utolsó kosarak között, mielőtt újra próbálod.",
        ),
      );
      setBusy(false);
    }
  };

  return (
    <>
      <PilotCard className="space-y-4 p-5">
        <h2 className="text-base font-semibold text-pilot-grey-900">1. Vevő</h2>
        <CustomerPicker
          token={token}
          picked={customer}
          disabled={busy}
          onPick={(picked) => {
            setCustomer(picked);
            setErrors({});
            // the account's own address is the starting point; taken off again with the account
            setAddress(picked?.address ?? EMPTY_PHONE_CART_ADDRESS);
          }}
        />
        <PhoneCartContactFields
          email={customer ? null : email}
          address={address}
          errors={errors}
          disabled={busy}
          onEmail={setEmail}
          onAddress={setAddress}
        />
      </PilotCard>

      <PilotCard className="space-y-4 p-5">
        <h2 className="text-base font-semibold text-pilot-grey-900">
          2. Termékek
        </h2>
        <PhoneCartProductPicker
          disabled={busy}
          onSearch={(query) =>
            webshopPhoneCartsApi.searchVariants(token, query)
          }
          onAdd={async (item, option) => {
            const already = items.find(
              (one) => one.variantId === item.variantId,
            );
            const quantity = (already?.quantity ?? 0) + item.quantity;
            if (quantity > WEBSHOP_PHONE_CART_LIMITS.quantityMax) {
              setError(
                `Egy termékből legfeljebb ${WEBSHOP_PHONE_CART_LIMITS.quantityMax} darab tehető a kosárba.`,
              );
              return false;
            }
            setError(null);
            setItems(
              already
                ? items.map((one) =>
                    one === already ? { ...one, quantity } : one,
                  )
                : [...items, { ...item, title: option.title }],
            );
            return true;
          }}
        />
        {items.length ? (
          <ul aria-label="A kosár tételei" className="space-y-1 text-sm">
            {items.map((item) => (
              <li
                key={item.variantId}
                className="flex items-center justify-between gap-3 border-t border-pilot-grey-200 pt-1"
              >
                <span className="min-w-0 break-words text-pilot-grey-900">
                  {item.title}
                  <strong className="ml-2">{item.quantity} db</strong>
                </span>
                <PilotButton
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Levétel: ${item.title}`}
                  onClick={() => setItems(items.filter((one) => one !== item))}
                >
                  Levétel
                </PilotButton>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-pilot-grey-600">Még nincs termék.</p>
        )}
        <p className="text-xs text-pilot-grey-500">
          Az árakat a kosár összerakása után látod, a bolt mai áraival. Egyedi
          árat és egyedi nevű tételt a leadott rendelésen lehet megadni.
        </p>
      </PilotCard>

      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <div className="flex flex-wrap items-center gap-3">
        <PilotButton
          size="regular"
          variant="primary"
          disabled={
            busy ||
            items.length === 0 ||
            items.length > WEBSHOP_PHONE_CART_LIMITS.itemsMax
          }
          onClick={() => void create()}
        >
          Kosár összerakása
        </PilotButton>
        <span className="text-sm text-pilot-grey-600">
          Levél még nem megy: a linket a következő oldalon küldöd el.
        </span>
      </div>
    </>
  );
}

function CustomerPicker({
  token,
  picked,
  disabled,
  onPick,
}: {
  token: string;
  picked: WebshopPhoneCartCustomer | null;
  disabled: boolean;
  onPick: (customer: WebshopPhoneCartCustomer | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<WebshopPhoneCartCustomer[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = async () => {
    if (query.trim().length < 3 || searching) return;
    setSearching(true);
    setError(null);
    try {
      setHits(await webshopPhoneCartsApi.searchCustomers(token, query.trim()));
    } catch (cause) {
      setHits(null);
      setError(phoneCartError(cause, "A keresés nem sikerült."));
    } finally {
      setSearching(false);
    }
  };
  if (picked)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700">
        <span>
          A vevő fiókja:{" "}
          <strong>
            {picked.name ? `${picked.name}, ` : ""}
            {picked.email}
          </strong>
          . A link erre a címre megy.
        </span>
        <PilotButton
          variant="secondary"
          disabled={disabled}
          onClick={() => onPick(null)}
        >
          Mégsem ez a fiók
        </PilotButton>
      </div>
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm text-pilot-grey-700">
          Ha van fiókja, keresd meg (név vagy e-mail)
          <PilotInput
            aria-label="Vevő keresése"
            value={query}
            disabled={disabled}
            onChange={setQuery}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void search();
            }}
          />
        </label>
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={disabled || searching || query.trim().length < 3}
          onClick={() => void search()}
        >
          Vevő keresése
        </PilotButton>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {hits?.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">
          Nincs ilyen fiók. Írd be az adatait alább, vendégként is rendelhet.
        </p>
      ) : null}
      {hits?.length ? (
        <ul aria-label="Vevők" className="space-y-1 text-sm">
          {hits.map((hit) => (
            <li
              key={hit.id}
              className="flex items-center justify-between gap-3"
            >
              <span className="min-w-0 break-words text-pilot-grey-900">
                {hit.name ? `${hit.name} · ` : ""}
                {hit.email}
              </span>
              <PilotButton
                variant="secondary"
                disabled={disabled}
                aria-label={`Kiválasztás: ${hit.email}`}
                onClick={() => onPick(hit)}
              >
                Ez az
              </PilotButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function LastCarts({ token }: { token: string }) {
  const [rows, setRows] = useState<WebshopPhoneCartRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setRows(await webshopPhoneCartsApi.list(token));
    } catch (cause) {
      setError(phoneCartError(cause, "A kosarak nem tölthetők be."));
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <PilotCard className="space-y-3 p-5">
      <h2 className="text-base font-semibold text-pilot-grey-900">
        Az utolsó két hét telefonos kosarai
      </h2>
      {error ? (
        <>
          <ErrorNote>{error}</ErrorNote>
          <PilotButton variant="secondary" onClick={() => void load()}>
            Újra
          </PilotButton>
        </>
      ) : rows === null ? (
        <Skeleton className="h-16" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">Még nincs ilyen kosár.</p>
      ) : (
        <ul className="divide-y divide-pilot-grey-200 text-sm">
          {rows.map(({ id, createdAt, createdByName, cart }) => (
            <li
              key={id}
              className="grid grid-cols-1 items-baseline gap-x-4 py-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,2fr)]"
            >
              <Link
                href={`${PHONE_CARTS_PATH}/${encodeURIComponent(id)}`}
                className="inline-flex min-h-11 items-center font-medium text-pilot-grey-900 underline"
              >
                {(cart &&
                  [cart.address.lastName, cart.address.firstName]
                    .filter(Boolean)
                    .join(" ")) ||
                  cart?.email ||
                  "Kosár"}
              </Link>
              <span className="text-pilot-grey-700">
                {cart
                  ? `${formatMoney(cart.itemTotal, "HUF")} · ${phoneCartStateText(cart)}`
                  : "Most nem olvasható"}
              </span>
              <span className="text-xs text-pilot-grey-500 sm:text-right">
                {formatDateTimeHu(createdAt)}
                {createdByName ? `, ${createdByName}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </PilotCard>
  );
}
