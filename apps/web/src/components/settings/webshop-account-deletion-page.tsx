"use client";

import {
  PilotButton,
  PilotCard,
  PilotInput,
  PilotPageHeader,
  PilotThemeRoot,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type WebshopAccountDeletion,
  type WebshopAccountToDelete,
  type WebshopCustomerHit,
  type WebshopDeletionMail,
} from "@acropora/types";
import { useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ApiError } from "@/lib/api/client";
import { webshopAccountsApi } from "@/lib/api/webshop-accounts";

/**
 * WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (kártya 73bc282f). Kereső, a fiók (mi vész el, mi marad, tiltott-e), majd a cím begépelése. A
 * begépelt cím a megerősítés: rossz sorra kattintva nem egyezik, ezért külön kérdező ablak nincs. A törlést a webshop végzi, ugyanazt, mint a
 * vevő saját „Fiók törlése” gombja.
 */

/** Ki szól a vevőnek. Ami itt nincs (`address_not_known`, `other`), annál nem ment levél. */
const LEVEL: Partial<Record<WebshopDeletionMail, string>> = {
  sent: "A vevő levelet kapott a törlésről.",
  queued: "A vevő levele úton van, pár percen belül kimegy.",
  // the first try, whose answer was lost, may have sent it
  address_gone:
    "Nem tudni, ment-e levél a vevőnek: írd meg neki te, hogy a fiókja törölve.",
  live_account:
    "Ez egy régi, már törölt adatsor volt. Ugyanezzel a címmel van élő fiók, ahhoz nem nyúltunk, ezért levél sem ment.",
};
const levelSzoveg = (mail: WebshopDeletionMail) =>
  LEVEL[mail] ?? "A vevőnek nem ment levél: írd meg neki te, hogy kész.";

/**
 * AMIKOR NEM TUDNI, MEGTÖRTÉNT-E. Nem csak a bolt hallgatása ilyen: ha az OS saját kiszolgálója bontja a kérést, vagy az api közben
 * újraindul, a válasz kód nélküli 500 vagy 502, és a közös hibaszöveg az oldal újratöltését tanácsolná. Itt az rossz tanács: a már törölt
 * fiókot a kereső nem adja vissza, tehát a félbemaradt törlést csak erről a lapról lehet befejezni.
 */
const BIZONYTALAN =
  "Nem jött válasz, ezért nem tudni, megtörtént-e a törlés. Indítsd újra itt: ha félbemaradt, befejezi, ha kész, nem változtat semmin. Addig ne töltsd újra és ne zárd be az oldalt, mert a törölt fiókot a kereső már nem találja meg.";
const bizonytalan = (cause: unknown) =>
  !(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500;

const pontok = (points: number) => `${points.toLocaleString("hu-HU")} pont`;

const uzenet = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

export function WebshopAccountDeletionPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<WebshopCustomerHit[] | null>(null);
  const [account, setAccount] = useState<WebshopAccountToDelete | null>(null);
  const [asked, setAsked] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<
    (WebshopAccountDeletion & { email: string }) | null
  >(null);

  const run = async (fallback: string, action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(uzenet(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

  const search = () => {
    setDone(null);
    setAccount(null);
    if (query.trim().length < 3) {
      setError("Legalább 3 karakter kell a kereséshez.");
      return;
    }
    void run("A keresés nem sikerült.", async () => {
      setHits(await webshopAccountsApi.search(token, query.trim()));
    });
  };

  const choose = (hit: WebshopCustomerHit) => {
    setAccount(null);
    setAsked(false);
    setTyped("");
    setUncertain(false);
    void run("A fiók nem tölthető be.", async () => {
      setAccount(await webshopAccountsApi.get(token, hit.id));
    });
  };

  const matches =
    account !== null &&
    typed.trim().toLowerCase() === account.email.trim().toLowerCase();

  const remove = () => {
    if (!account || !asked || !matches) return;
    void run("A törlés nem sikerült.", async () => {
      const result = await webshopAccountsApi
        .delete(token, account.id, { email: typed.trim(), askedByOwner: true })
        .catch((cause: unknown) => {
          const unknown = bizonytalan(cause);
          setUncertain(unknown);
          throw unknown ? new Error(BIZONYTALAN) : cause;
        });
      setDone({ ...result, email: account.email });
      setAccount(null);
      setHits(null);
      setQuery("");
      setUncertain(false);
    });
  };

  // with an account open it stands beside the button: on a phone the top of the page is out of sight there
  const errorBox = error ? (
    <p
      role="alert"
      className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
    >
      {error}
    </p>
  ) : null;

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader
        title="Webshop-fiók törlése"
        description="Ha egy vevő kéri, hogy töröljük a webshopos fiókját. Nem vonható vissza."
      />
      {!canManage ? (
        <p
          role="status"
          className="rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700"
        >
          Nincs hozzáférésed a webshop-fiókok törléséhez
        </p>
      ) : null}
      {account ? null : errorBox}
      {done ? (
        <div
          role="status"
          className="space-y-1 rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700"
        >
          <p className="font-medium">{done.email}: a fiók törölve.</p>
          <p>{levelSzoveg(done.mail)}</p>
          {done.pointsForfeited > 0 ? (
            <p>Megszűnt: {pontok(done.pointsForfeited)}.</p>
          ) : null}
        </div>
      ) : null}

      {canManage ? (
        <PilotCard className="space-y-4 p-5">
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              search();
            }}
          >
            <label className="flex flex-1 flex-col gap-1 text-sm text-pilot-grey-700">
              A vevő e-mail-címe vagy neve
              <PilotInput
                aria-label="A vevő e-mail-címe vagy neve"
                value={query}
                onChange={setQuery}
              />
            </label>
            {/* while it is not known whether the deletion happened, the open account is the only way to finish it */}
            <PilotButton
              type="submit"
              variant="secondary"
              disabled={busy || uncertain}
            >
              Keresés
            </PilotButton>
          </form>
          {hits?.length === 0 ? (
            <p className="text-sm text-pilot-grey-600">Nincs ilyen vevő.</p>
          ) : null}
          {hits?.length ? (
            <ul className="space-y-1 text-sm">
              {hits.map((hit) => (
                <li key={hit.id} className="flex flex-wrap items-center gap-3">
                  {hit.hasAccount ? (
                    <PilotButton
                      variant={account?.id === hit.id ? "primary" : "ghost"}
                      disabled={busy || uncertain}
                      aria-label={`Kiválasztás: ${hit.email}`}
                      onClick={() => choose(hit)}
                    >
                      {account?.id === hit.id ? "Kiválasztva" : "Kiválaszt"}
                    </PilotButton>
                  ) : null}
                  <span className="min-w-0 break-words">
                    {hit.name ? `${hit.name} · ` : ""}
                    {hit.email}
                    {hit.hasAccount
                      ? ""
                      : " (vendég rendelés adata, itt nem törölhető)"}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </PilotCard>
      ) : null}

      {canManage && account ? (
        <PilotCard className="space-y-4 p-5">
          <h2 className="break-words text-base font-semibold text-pilot-grey-900">
            {account.name ? `${account.name} · ` : ""}
            {account.email}
          </h2>
          {account.blocked ? (
            <p className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700">
              Tiltott vevő. A tiltás a fiókkal együtt elvész: utána ugyanezzel a
              címmel újra regisztrálhat.
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-4 text-sm text-pilot-grey-700 sm:grid-cols-2">
            <div>
              <h3 className="font-medium text-pilot-grey-900">Végleg elvész</h3>
              <ul className="list-disc space-y-1 pl-5">
                <li>a belépés, a név, a telefonszám és a mentett címek</li>
                <li>
                  a hűségpontok
                  {account.points === null
                    ? " (az egyenleg most nem olvasható)"
                    : ` (most ${pontok(account.points)})`}
                </li>
                <li>a hírlevél-feliratkozás</li>
              </ul>
            </div>
            <div>
              <h3 className="font-medium text-pilot-grey-900">Megmarad</h3>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  a rendelései és a számlái, a rajtuk álló névvel és címmel
                </li>
                <li>a partner az OS-ben</li>
                <li>ha vendégként is vásárolt, annak a rendelésnek az adata</li>
              </ul>
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm text-pilot-grey-900">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={asked}
              onChange={(event) => setAsked(event.target.checked)}
            />
            A kérés erről az e-mail-címről jött, vagy erre a címre írtunk, és
            onnan igen volt a válasz.
          </label>
          <label className="flex flex-col gap-1 text-sm text-pilot-grey-700">
            A megerősítéshez írd be a fiók e-mail-címét
            <PilotInput
              aria-label="A fiók e-mail-címe"
              value={typed}
              onChange={setTyped}
            />
          </label>
          {errorBox}
          <PilotButton
            variant="danger"
            disabled={busy || !asked || !matches}
            onClick={remove}
          >
            {busy
              ? "Folyamatban…"
              : uncertain
                ? "Törlés újraindítása"
                : "Fiók végleges törlése"}
          </PilotButton>
        </PilotCard>
      ) : null}
    </PilotThemeRoot>
  );
}
