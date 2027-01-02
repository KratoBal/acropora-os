"use client";

import {
  isPhoneCartQuantity,
  WEBSHOP_PHONE_CART_LIMITS,
  type WebshopPhoneCartAddress,
  type WebshopPhoneCartItemInput,
  type WebshopVariantOption,
} from "@acropora/types";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { PilotButton, PilotInput } from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";

export const phoneCartError = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** A WRITE whose answer never reached this computer (`ApiError` 0) may have happened: `unsure` says so, not that it failed. */
export const phoneCartWriteError = (
  cause: unknown,
  fallback: string,
  unsure: string,
) =>
  cause instanceof ApiError && cause.status === 0
    ? unsure
    : phoneCartError(cause, fallback);

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
    >
      {children}
    </p>
  );
}

function Field({
  label,
  error,
  className = "",
  children,
}: {
  label: string;
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={`flex flex-col gap-1 text-sm text-pilot-grey-700 ${className}`}
    >
      {label}
      {children}
      {error ? (
        <span className="text-xs text-pilot-red-700">{error}</span>
      ) : null}
    </label>
  );
}

const ADDRESS_FIELDS: readonly [
  keyof WebshopPhoneCartAddress,
  string,
  number,
][] = [
  ["lastName", "Vezetéknév", 200],
  ["firstName", "Keresztnév", 200],
  ["phone", "Telefonszám", 40],
  ["company", "Cégnév (ha van)", 200],
  ["postalCode", "Irányítószám", 20],
  ["city", "Város", 200],
  ["line1", "Utca, házszám", 200],
];

/** The e-mail (null: an account's own, it cannot be typed over) and the delivery address. */
export function PhoneCartContactFields({
  email,
  address,
  errors,
  disabled,
  onEmail,
  onAddress,
}: {
  email: string | null;
  address: WebshopPhoneCartAddress;
  errors: Partial<Record<"email" | "phone" | "address", string>>;
  disabled: boolean;
  onEmail: (value: string) => void;
  onAddress: (value: WebshopPhoneCartAddress) => void;
}) {
  return (
    <div className="space-y-3">
      {email === null ? null : (
        <Field label="E-mail cím (ide megy a link)" error={errors.email}>
          <PilotInput
            aria-label="E-mail cím"
            type="email"
            maxLength={254}
            value={email}
            disabled={disabled}
            onChange={onEmail}
          />
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {ADDRESS_FIELDS.map(([key, label, max]) => (
          <Field
            key={key}
            label={label}
            error={key === "phone" ? errors.phone : undefined}
            className={key === "line1" ? "sm:col-span-2" : ""}
          >
            <PilotInput
              aria-label={label}
              maxLength={max}
              value={address[key]}
              disabled={disabled}
              onChange={(value) => onAddress({ ...address, [key]: value })}
            />
          </Field>
        ))}
      </div>
      {address.countryCode !== "hu" ? (
        <p className="text-sm text-pilot-grey-700">
          Ország: {address.countryCode.toUpperCase()}
        </p>
      ) : null}
      {errors.address ? <ErrorNote>{errors.address}</ErrorNote> : null}
      <p className="text-xs text-pilot-grey-500">
        A vevő az irányítószámával vagy a telefonszámával nyitja meg a linket,
        ezért legalább az egyik kell. A többit a pénztárban is kitöltheti.
      </p>
    </div>
  );
}

/** A product of the new shop by name or SKU, with its quantity. Enter searches; it adds nothing by itself. */
export function PhoneCartProductPicker({
  disabled,
  onSearch,
  onAdd,
}: {
  disabled: boolean;
  onSearch: (query: string) => Promise<WebshopVariantOption[]>;
  /** Resolves true when it was added: the quantity then starts again from 1. */
  onAdd: (
    item: WebshopPhoneCartItemInput,
    option: WebshopVariantOption,
  ) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<WebshopVariantOption[] | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = async () => {
    if (query.trim().length < 2 || searching) return;
    setSearching(true);
    setError(null);
    try {
      setOptions(await onSearch(query.trim()));
    } catch (cause) {
      setOptions(null);
      setError(phoneCartError(cause, "A keresés nem sikerült."));
    } finally {
      setSearching(false);
    }
  };
  const count = Number(quantity);
  const valid = quantity.trim() !== "" && isPhoneCartQuantity(count);
  const add = async (option: WebshopVariantOption) => {
    if (await onAdd({ variantId: option.variantId, quantity: count }, option))
      setQuantity("1");
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field
          label="Termék keresése (név vagy cikkszám)"
          className="min-w-56 flex-1"
        >
          <PilotInput
            aria-label="Termék keresése"
            value={query}
            disabled={disabled}
            onChange={setQuery}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void search();
            }}
          />
        </Field>
        <Field label="Darab" className="w-24">
          <PilotInput
            aria-label="Darab"
            type="number"
            min={1}
            max={WEBSHOP_PHONE_CART_LIMITS.quantityMax}
            value={quantity}
            disabled={disabled}
            onChange={setQuantity}
          />
        </Field>
        <PilotButton
          size="regular"
          variant="secondary"
          disabled={disabled || searching || query.trim().length < 2}
          onClick={() => void search()}
        >
          Keresés
        </PilotButton>
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {options?.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">
          Nincs ilyen termék az új boltban közzétéve.
        </p>
      ) : null}
      {options?.length ? (
        <ul
          aria-label="Találatok"
          className="-m-1 max-h-72 space-y-1 overflow-y-auto p-1"
        >
          {options.map((option) => (
            <li
              key={option.variantId}
              className="flex items-center justify-between gap-3 text-sm"
            >
              <span className="min-w-0 break-words text-pilot-grey-900">
                {option.title}
                {option.sku ? (
                  <span className="ml-2 text-xs text-pilot-grey-500">
                    {option.sku}
                  </span>
                ) : null}
              </span>
              <PilotButton
                variant="secondary"
                disabled={disabled || !valid}
                aria-label={`Hozzáadás: ${option.title}`}
                onClick={() => void add(option)}
              >
                Hozzáadás
              </PilotButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
