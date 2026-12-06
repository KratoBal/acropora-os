"use client";

import {
  hasPermission,
  PERMISSIONS,
  type ContentPairingSuggestion,
} from "@acropora/types";
import { Alert, Button } from "@acropora/ui";
import { useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { contentApi } from "@/lib/api/content";

const dayFormat = new Intl.DateTimeFormat("hu-HU", {
  dateStyle: "long",
  timeZone: "Europe/Budapest",
});

/**
 * "EZ A TI FACEBOOK-POSTOTOK?" (Tartalom menüpont, B alak, S2b; task tartalom-b-s2b). Luca számára: egyszerű mondatok, két gomb, nincs szakszó.
 *
 * A tükör nem hozott létre másolatot erről a tételről, mert ugyanazon a napon megjelent egy Facebook-poszt, ami lehet ez. Itt EMBER dönt: ha igen,
 * a poszt ehhez a tételhez kapcsolódik; ha nem, a poszt külön tükrözött tételként jelenik meg. A felület nem tippel: nem jelöl ki "valószínű"
 * találatot, mindig kérdez.
 */
export function ContentPairingBox({
  contentId,
  suggestions,
  onDone,
}: {
  contentId: string;
  suggestions: readonly ContentPairingSuggestion[];
  onDone: () => void;
}) {
  const { session } = useAuth();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = session?.token ?? "";
  const canDecide = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CONTENT_MANAGE),
  );

  if (suggestions.length === 0) return null;

  async function decide(
    suggestion: ContentPairingSuggestion,
    action: "confirm" | "dismiss",
  ) {
    setPending(suggestion.id);
    setError(null);
    try {
      if (action === "confirm")
        await contentApi.pairingConfirm(token, contentId, suggestion.id);
      else await contentApi.pairingDismiss(token, contentId, suggestion.id);
      onDone();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A döntés nem sikerült.",
      );
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <h4 className="text-sm font-semibold">Ez a ti Facebook-posztotok?</h4>
      {suggestions.map((suggestion) => (
        <div key={suggestion.id} className="space-y-2 text-sm">
          <p>
            {suggestion.state === "SENT"
              ? `Ugyanezen a napon (${dayFormat.format(new Date(suggestion.at))}) megjelent egy poszt a Facebook-oldalon: `
              : `Erre a napra (${dayFormat.format(new Date(suggestion.at))}) be van ütemezve egy poszt a Facebook-oldalon: `}
            <strong>„{suggestion.title}”</strong>
          </p>
          {suggestion.externalUrl ? (
            <p>
              <a
                href={suggestion.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                Megnézem a Facebookon
              </a>
            </p>
          ) : null}
          <p className="text-dusk-700">
            {suggestion.state === "SENT"
              ? "Ha ez az a poszt, amit innen tettetek ki, összekapcsoljuk a kettőt, és a tétel kiküldöttnek számít."
              : "Ha ez az a poszt, amit innen ütemeztetek, összekapcsoljuk a kettőt."}
          </p>
          {canDecide ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={pending !== null}
                onClick={() => void decide(suggestion, "confirm")}
              >
                Igen, ez a mi posztunk
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={pending !== null}
                onClick={() => void decide(suggestion, "dismiss")}
              >
                Nem, ez másik poszt
              </Button>
            </div>
          ) : (
            <p className="text-dusk-500">
              A döntéshez tartalom-szerkesztői jogosultság kell.
            </p>
          )}
        </div>
      ))}
      {error ? (
        <Alert
          variant="danger"
          title="A döntés nem ment át"
          description={error}
        />
      ) : null}
    </section>
  );
}
