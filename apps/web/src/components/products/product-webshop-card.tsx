"use client";

import {
  Alert,
  PilotBadge,
  PilotButton,
  PilotFormField,
  PilotInput,
  PilotSection,
} from "@acropora/ui";
import type { ProductDetail } from "@acropora/types";
import { useState } from "react";

import { productApi } from "@/lib/api/products";

/**
 * AZ OS-BEN FELVETT TERMÉK WEBSHOPRA FELVÉTELE ÉS KIZÁRÁSA (kártya 94f8e5d0, S1, acrobot 71091). Csak helyi (origin LOCAL, Acropora-gazdájú) terméknél jelenik meg; a UNAS- és az átvett termék a
 * saját útját követi.
 *
 * AMIT A KAPCSOLÓ MEGMONDJA, HA TILT: a szerver 409-cel utasítja el a kizárást, ha a termék vásárolható jelölésű vagy már kivetítettük a Medusába, és az üzenete az OK, szó szerint kiírva. A felület
 * nem találgat, nem ismétli meg a szabályt: a szerver a hiteles. A vásárolhatóvá tétel előfeltételeit az alapadatok mentése hasonlóan szó szerint mondja.
 *
 * A WEBSHOP-SLUG (S2): a webshopos terméken a cím kézzel is cserélhető; a régi cím előzménybe kerül és átirányítást kap (a szerver intézi), a foglalt vagy rossz alakú slugot a szerver utasítja el, és az
 * oka szó szerint látszik. A kizárt terméknek nincs slugja, ezért ott a mező nem jelenik meg.
 *
 * A FELVÉTEL NEM TESZI ELADHATÓVÁ: a termék piszkozatként kerül a vetítésbe (a boltban nem látszik), a Vásárolható jelölést külön kell bekapcsolni, amikor a termék kész.
 */
const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_MAX = 80;

export function ProductWebshopCard({
  token,
  product,
  canManage,
  onChanged,
}: {
  token: string;
  product: ProductDetail;
  canManage: boolean;
  onChanged: (product: ProductDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a hiányzó mező kizártat jelent (régebbi szerver)
  const excluded = product.webshopExcluded !== false;
  const currentSlug =
    product.channelListings?.find((listing) => listing.channel === "WEBSHOP")
      ?.slug ?? "";
  const [slug, setSlug] = useState(currentSlug);
  const [slugError, setSlugError] = useState<string | null>(null);
  const slugChanged = slug.trim() !== currentSlug;

  const saveSlug = async () => {
    if (busy) return;
    const wanted = slug.trim();
    if (!SLUG_SHAPE.test(wanted) || wanted.length > SLUG_MAX) {
      setSlugError(
        `A slug kisbetűkből, számokból és egyes kötőjelekből álljon, legfeljebb ${SLUG_MAX} karakter (például ozmozisviz).`,
      );
      return;
    }
    setBusy(true);
    setSlugError(null);
    try {
      await productApi.setWebshopSlug(token, product.id, wanted);
      // a mentés után visszaolvassuk a terméket: azt látjuk, amit a szerver bárkinek kiadna
      onChanged(await productApi.detail(token, product.id));
    } catch (cause) {
      setSlugError(
        cause instanceof Error
          ? cause.message
          : "A webshop-slug mentése nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(
        await productApi.setWebshopExcluded(token, product.id, !excluded),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A webshop-kapcsoló átállítása nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <PilotSection
      title="Webshop"
      subtitle="Felkerül-e a termék a webshop vetítésébe"
      action={
        <PilotBadge variant={excluded ? "teal" : "blue"}>
          {excluded ? "Csak bolti" : "Webshopos"}
        </PilotBadge>
      }
      bodyClassName="space-y-3 px-5 py-5"
    >
      <p className="text-sm leading-6 text-pilot-grey-600">
        {excluded
          ? "A termék csak a boltban (pénztár) kapható, a webshop vetítése kihagyja."
          : "A termék bekerül a webshop vetítésébe. Amíg a Vásárolható jelölés nincs bekapcsolva, a boltban nem látszik."}
      </p>
      {error ? (
        <Alert
          variant="danger"
          title="Az átállítás nem engedélyezett"
          description={error}
        />
      ) : null}
      {canManage ? (
        <PilotButton
          variant="secondary"
          onClick={() => void toggle()}
          disabled={busy}
        >
          {excluded ? "Webshopra is felveszem" : "Csak boltinak teszem"}
        </PilotButton>
      ) : null}
      {!excluded ? (
        <div className="space-y-2 border-t border-pilot-grey-200 pt-3">
          {slugError ? (
            <Alert
              variant="danger"
              title="A slug nem menthető"
              description={slugError}
            />
          ) : null}
          <PilotFormField
            label="Webshop-slug"
            help={
              currentSlug
                ? `A termék címe: /hu/termek/${currentSlug}. Csere után a régi cím átirányít az újra.`
                : "A termék még nem kapott slugot: a mentés után a címe /hu/termek/<slug>."
            }
          >
            <PilotInput
              aria-label="Webshop-slug"
              value={slug}
              onChange={setSlug}
              disabled={busy || !canManage}
            />
          </PilotFormField>
          {canManage ? (
            <PilotButton
              variant="secondary"
              onClick={() => void saveSlug()}
              disabled={busy || !slugChanged || slug.trim() === ""}
            >
              Slug mentése
            </PilotButton>
          ) : null}
        </div>
      ) : null}
    </PilotSection>
  );
}
