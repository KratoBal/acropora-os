"use client";

import { ConfirmDialog, PilotButton, PilotFileInput } from "@acropora/ui";
import {
  LOYALTY_CARD_IMAGE_SLOTS,
  type LoyaltyCardImageInfo,
  type LoyaltyCardImageSlot,
} from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { webshopCustomerTextsApi } from "@/lib/api/webshop-customer-texts";

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** A picture's preview: the content loaded with the page's own authentication into a blob address; none while there is no picture. */
function Preview({
  token,
  slot,
  sha256,
  title,
}: {
  token: string;
  slot: LoyaltyCardImageSlot;
  sha256: string | null;
  title: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!sha256) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let made: string | null = null;
    webshopCustomerTextsApi
      .imageContent(token, slot)
      .then((blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [token, slot, sha256]);
  if (!sha256)
    return (
      <p className="text-sm text-pilot-grey-600">
        Nincs kép: a kártya a mai kinézettel megy ki.
      </p>
    );
  // eslint-disable-next-line @next/next/no-img-element
  return url ? (
    <img
      src={url}
      alt={`${title}: a feltöltött kép`}
      className="max-h-40 rounded-lg border border-pilot-grey-200"
    />
  ) : (
    <div
      aria-busy="true"
      className="h-24 w-full max-w-xs animate-pulse rounded-lg bg-pilot-grey-100"
    />
  );
}

/**
 * A TÖRZSKÁRTYA WALLET-KÉPEI (kártya 55864e4c; acrobot 65186): az Apple pass sávképe és a Google kártya főképe, a Törzskártya csoportban.
 * ALAPBÓL NINCS KÉP (a mai kinézet); a feltöltött képet a szerver a hely méretére vágja, ezért itt csak a javasolt méret áll.
 */
export function LoyaltyCardImages({
  token,
  onError,
  onSaved,
}: {
  token: string;
  onError: (text: string) => void;
  onSaved: (text: string) => void;
}) {
  const [images, setImages] = useState<LoyaltyCardImageInfo[] | null>(null);
  const [busy, setBusy] = useState<LoyaltyCardImageSlot | null>(null);
  // the delete asks first (ConfirmDialog), as every delete a screen can start does
  const [pendingRemove, setPendingRemove] =
    useState<LoyaltyCardImageSlot | null>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());

  const load = useCallback(async () => {
    try {
      setImages(await webshopCustomerTextsApi.images(token));
    } catch {
      // the texts around still work (an older API has no images): the section stays out
      setImages([]);
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const replace = (next: LoyaltyCardImageInfo) =>
    setImages((prev) =>
      (prev ?? []).map((info) => (info.slot === next.slot ? next : info)),
    );

  const upload = async (slot: LoyaltyCardImageSlot, file: File | undefined) => {
    if (!file) return;
    setBusy(slot);
    try {
      replace(await webshopCustomerTextsApi.uploadImage(token, slot, file));
      onSaved("Kép mentve.");
    } catch (cause) {
      onError(message(cause, "A kép feltöltése nem sikerült."));
    } finally {
      setBusy(null);
      const input = inputs.current.get(slot);
      if (input) input.value = "";
    }
  };

  const remove = async (slot: LoyaltyCardImageSlot) => {
    setBusy(slot);
    try {
      replace(await webshopCustomerTextsApi.removeImage(token, slot));
      onSaved("Kép törölve: a kártya a mai kinézettel megy ki.");
    } catch (cause) {
      onError(message(cause, "A kép törlése nem sikerült."));
    } finally {
      setBusy(null);
    }
  };

  if (!images?.length) return null;
  return (
    <div className="space-y-3" data-testid="torzskartya-kepek">
      <h3 className="text-sm font-semibold text-pilot-grey-900">Képek</h3>
      <ul className="space-y-4">
        {LOYALTY_CARD_IMAGE_SLOTS.map((place) => {
          const info = images.find((entry) => entry.slot === place.slot);
          if (!info) return null;
          return (
            <li
              key={place.slot}
              className="space-y-2 border-t border-pilot-grey-100 pt-3 first:border-t-0 first:pt-0"
              data-testid={`kep-${place.slot}`}
            >
              <p className="text-sm font-medium text-pilot-grey-900">
                {place.title}
              </p>
              <p className="text-xs text-pilot-grey-600">
                {place.description} Javasolt méret: {place.width} ×{" "}
                {place.height} képpont (PNG, JPG vagy WebP, legfeljebb 4 MB); a
                szerver erre a méretre vágja.
              </p>
              <Preview
                token={token}
                slot={place.slot}
                sha256={info.present ? info.sha256 : null}
                title={place.title}
              />
              <div className="flex flex-wrap items-center gap-2">
                <PilotFileInput
                  ref={(element) => {
                    if (element) inputs.current.set(place.slot, element);
                  }}
                  accept="image/png,image/jpeg,image/webp"
                  aria-label={`${place.title}: kép választása`}
                  disabled={busy !== null}
                  className="text-sm"
                  onChange={(event) =>
                    void upload(place.slot, event.target.files?.[0])
                  }
                />
                {info.present ? (
                  <PilotButton
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => setPendingRemove(place.slot)}
                  >
                    Kép törlése
                  </PilotButton>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={pendingRemove !== null}
        title={`Törlöd a képet: ${
          LOYALTY_CARD_IMAGE_SLOTS.find((p) => p.slot === pendingRemove)
            ?.title ?? ""
        }?`}
        consequence="A kártya ezen a helyen kép nélkül, a mai kinézettel megy ki."
        recovery="Visszaállításhoz újra fel kell tölteni a képet."
        confirmLabel="Törlés"
        busy={busy !== null}
        onConfirm={() => {
          const slot = pendingRemove;
          setPendingRemove(null);
          if (slot) void remove(slot);
        }}
        onCancel={() => setPendingRemove(null)}
      />
    </div>
  );
}
