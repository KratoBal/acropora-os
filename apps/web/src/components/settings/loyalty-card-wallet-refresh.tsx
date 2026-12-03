"use client";

import { ConfirmDialog, PilotButton, PilotInput } from "@acropora/ui";
import type {
  LoyaltyCardWalletRefreshPreview,
  LoyaltyCardWalletRefreshResult,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { ApiError } from "@/lib/api/client";

import { loyaltyCardRefreshApi } from "@/lib/api/loyalty-card-refresh";

/** A küldéshez ezt kell begépelni: a szám egyedül nem megerősítés. A szerver is ezt kéri. */
export const WALLET_REFRESH_CONFIRMATION = "UJRAKULDES";

/**
 * Az alapablak (acrobot 65936): az első kártya-levelek az éles kártya bekapcsolásától (2026-12-03 08:26 UTC) a frissítő kiadás
 * telepítésének végéig (2026-12-03 15:45:18 UTC, az éles API telepítése kész).
 */
export const DEFAULT_REFRESH_FROM = "2026-12-03T08:26:00.000Z";
export const DEFAULT_REFRESH_BEFORE = "2026-12-03T15:45:18.000Z";

const pad = (n: number) => String(n).padStart(2, "0");
/** Egy ISO-időpont a böngésző helyi idejében, másodpercig (a `datetime-local` mező alakja). */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
/** A mező értéke vissza ISO-idővé; üres vagy érvénytelen: `null`. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

const when = (iso: string) =>
  new Date(iso).toLocaleString("hu-HU", { timeZone: "Europe/Budapest" });

/**
 * A RÉGI APPLE KÁRTYÁK ÉS A KÁRTYA-LEVÉL ÚJRAKÜLDÉSE (kártya ec749b25; acrobot 65927, 65936). Az Apple kártya, amelyet a frissítés
 * bekötése előtt adtak hozzá, soha nem frissül. Ez megmutatja, hány vevő kapott akkor kártya-levelet, és lehetővé teszi, hogy
 * mindenkinek újraküldjük, egy sorral. **A küldés Balázs döntése: a gomb megerősítés mögött áll, és senki nem nyomja meg.**
 * A szám FELSŐ KORLÁT, és ezt a lap kimondja: az OS nem tárolja, hogy a vevő hozzáadta-e a pass-t.
 */
export function LoyaltyCardWalletRefresh({
  token,
  onError,
  onSaved,
}: {
  token: string;
  onError: (text: string) => void;
  onSaved: (text: string) => void;
}) {
  const [from, setFrom] = useState(toLocalInput(DEFAULT_REFRESH_FROM));
  const [before, setBefore] = useState(toLocalInput(DEFAULT_REFRESH_BEFORE));
  const [preview, setPreview] =
    useState<LoyaltyCardWalletRefreshPreview | null>(null);
  // "off": the card is off or the API is older (the section stays out); a text: the server says why it is not offered (409), shown as is
  const [unavailable, setUnavailable] = useState<"off" | string | null>(null);
  const [loading, setLoading] = useState(false);
  const [typed, setTyped] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<LoyaltyCardWalletRefreshResult | null>(
    null,
  );

  const load = useCallback(async () => {
    const fromIso = fromLocalInput(from);
    const beforeIso = fromLocalInput(before);
    if (!beforeIso) {
      setPreview(null);
      return;
    }
    setLoading(true);
    setUnavailable(null);
    try {
      const query = new URLSearchParams({ before: beforeIso });
      if (fromIso) query.set("from", fromIso);
      setPreview(await loyaltyCardRefreshApi.preview(token, query));
    } catch (cause) {
      setPreview(null);
      // a Wallet nincs beállítva (409): a szerver szavával megmondjuk; a kikapcsolt kártya (404) vagy egy régebbi API: a szekció kimarad
      setUnavailable(
        cause instanceof ApiError && cause.status === 409
          ? cause.message
          : "off",
      );
    } finally {
      setLoading(false);
    }
  }, [token, from, before]);
  // csak a megnyitáskor számol magától: az ablak átírása után a "Számolás" gomb kell (egy gépelés ne kérdezzen minden betűre)
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const send = async () => {
    if (!preview) return;
    setSending(true);
    try {
      // the window the SHOWN number and list are for (the preview's own), never the fields' present text: a window typed after the
      // count and not counted again would send to a different crowd, and the server's count check would not always see it (barracuda, #3196)
      const done = await loyaltyCardRefreshApi.send(token, {
        ...(preview.from ? { from: preview.from } : {}),
        before: preview.before,
        expectedCount: preview.candidates,
        confirm: typed,
      });
      setResult(done);
      setTyped("");
      onSaved(
        done.failed.length === 0
          ? `Elküldve: ${done.sent} kártya-levél.`
          : `Elküldve: ${done.sent} a ${done.requested}-ból, ${done.failed.length} nem ment ki.`,
      );
      await load();
    } catch (cause) {
      onError(message(cause, "A küldés nem sikerült."));
    } finally {
      setSending(false);
    }
  };

  if (unavailable === "off") return null;
  const candidates = preview?.candidates ?? 0;
  const tooMany = preview ? candidates > preview.limit : false;
  // the fields were changed after the count: the number is for the old window, so nothing is sent until it is counted again
  const windowChanged =
    preview !== null &&
    (fromLocalInput(from) !== preview.from ||
      fromLocalInput(before) !== preview.before);
  const canSend =
    preview !== null &&
    candidates > 0 &&
    !tooMany &&
    !windowChanged &&
    typed === WALLET_REFRESH_CONFIRMATION &&
    !sending &&
    !loading;

  return (
    <div className="space-y-3" data-testid="torzskartya-ujrakuldes">
      <h3 className="text-sm font-semibold text-pilot-grey-900">
        Régi Apple kártyák
      </h3>
      <p className="text-xs text-pilot-grey-600">
        Az az Apple kártya, amelyet a frissítés bekötése előtt adtak hozzá a
        telefonhoz, nem frissül (például az új kép nem jelenik meg rajta). Ide
        azoknak a vevőknek a száma kerül, akiknek akkor kártya-levelet küldtünk.
      </p>
      <p className="text-xs font-medium text-pilot-grey-800">
        A szám FELSŐ KORLÁT, nem pontos érték: nem tároljuk, hogy a vevő
        megnyitotta-e az Apple linket vagy hozzáadta-e a kártyát a telefonjához.
        Aki nem adta hozzá, annak nincs mit frissíteni.
      </p>
      <p className="text-xs text-pilot-grey-600">
        Fontos a döntéshez: a levél linkje minden megnyitáskor újra építi a
        kártyát, ezért a régi levél linkje is már az új, frissíthető kártyát
        adja. A vevő a régi levélből is újra hozzáadhatja; az újraküldés csak
        értesíti róla.
      </p>

      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs text-pilot-grey-700">
          <span className="block">Levelek ettől (helyi idő)</span>
          <PilotInput
            type="datetime-local"
            step={1}
            value={from}
            onChange={setFrom}
            aria-label="Levelek ettől"
          />
        </label>
        <label className="space-y-1 text-xs text-pilot-grey-700">
          <span className="block">
            Eddig: a frissítő kiadás ideje (helyi idő)
          </span>
          <PilotInput
            type="datetime-local"
            step={1}
            value={before}
            onChange={setBefore}
            aria-label="Eddig: a frissítő kiadás ideje"
          />
        </label>
        <PilotButton
          variant="ghost"
          disabled={loading || sending}
          onClick={() => void load()}
        >
          Számolás
        </PilotButton>
      </div>

      {unavailable ? (
        <p className="text-sm text-pilot-grey-700" role="status">
          {unavailable}
        </p>
      ) : null}

      {preview ? (
        <>
          <dl
            className="grid max-w-md grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm"
            data-testid="ujrakuldes-szamok"
          >
            <dt>Kártya-levél az ablakban</dt>
            <dd>{preview.mailsInWindow}</dd>
            <dt>Ennyi vevőnek</dt>
            <dd>{preview.customersInWindow}</dd>
            <dt>Nem kell: van regisztrált telefonja</dt>
            <dd>{preview.withRegisteredDevice}</dd>
            <dt>Nem kell: azóta új kártya-levelet kapott</dt>
            <dd>{preview.mailedAfter}</dd>
            <dt>Nem kell: már kapott újraküldést</dt>
            <dd>{preview.alreadyResent}</dd>
            <dt className="font-semibold">Ennyinek menne az újraküldés</dt>
            <dd className="font-semibold" data-testid="ujrakuldes-jeloltek">
              {preview.candidates}
            </dd>
          </dl>
          <p className="text-xs text-pilot-grey-500">
            Az ablak: {preview.from ? when(preview.from) : "az elejétől"} –{" "}
            {when(preview.before)}.
          </p>
          {windowChanged ? (
            <p className="text-sm text-pilot-grey-700" role="status">
              Az ablak megváltozott: a szám a régi ablakra szól. Nyomd meg a
              Számolás gombot, addig a küldés tiltott.
            </p>
          ) : null}
          {tooMany ? (
            <p className="text-sm text-pilot-red-700" role="status">
              Egy küldés legfeljebb {preview.limit} vevőnek megy: szűkítsd az
              ablakot.
            </p>
          ) : null}
          {preview.list.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer">
                Az első {preview.list.length} vevő
              </summary>
              <ul className="mt-1 space-y-0.5">
                {preview.list.map((entry) => (
                  <li key={entry.customerId}>
                    {entry.customerNumber}, {entry.displayName}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="space-y-2 border-t border-pilot-grey-100 pt-3">
            <p className="text-xs text-pilot-grey-600">
              A küldés Balázs döntése. Ha nem döntött, ne nyomd meg. A küldéshez
              írd be: <strong>{WALLET_REFRESH_CONFIRMATION}</strong>.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <PilotInput
                value={typed}
                onChange={setTyped}
                placeholder={WALLET_REFRESH_CONFIRMATION}
                aria-label="Megerősítő szó az újraküldéshez"
                className="max-w-[12rem]"
              />
              <PilotButton disabled={!canSend} onClick={() => setAskOpen(true)}>
                Kártya-levél újraküldése ({candidates})
              </PilotButton>
            </div>
          </div>
        </>
      ) : null}

      {result ? (
        <p className="text-sm" role="status" data-testid="ujrakuldes-eredmeny">
          Elküldve: {result.sent} a {result.requested}-ból.
          {result.skipped > 0
            ? ` Kihagyva: ${result.skipped} (másik küldés tartja).`
            : ""}
          {result.failed.length > 0
            ? ` Nem ment ki: ${result.failed.map((f) => f.customerNumber).join(", ")} (a következő küldés újra próbálja).`
            : ""}
        </p>
      ) : null}

      <ConfirmDialog
        open={askOpen}
        title={`Elküldöd a kártya-levelet ${candidates} vevőnek?`}
        consequence="Mindegyik vevő még egy levelet kap a kártyájáról, a kérésükkor megadott címre. A küldést nem lehet visszahívni."
        recovery="A már elmenő leveleket nem lehet visszavonni; aki megkapta, az a következő küldésből kimarad."
        confirmLabel="Elküldöm"
        busy={sending}
        onConfirm={() => {
          setAskOpen(false);
          void send();
        }}
        onCancel={() => setAskOpen(false)}
      />
    </div>
  );
}
