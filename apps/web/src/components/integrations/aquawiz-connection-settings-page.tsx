"use client";

import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  ConfirmDialog,
  FormField,
  Input,
  PageHeader,
  Select,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type AquaWizConnectionUpdateInput,
  type AquaWizConnectionView,
  type AquaWizSyncOutcome,
  type AquaWizSyncStatusView,
  type AquaWizTargetAquarium,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ApiError } from "@/lib/api/client";
import { aquawizConnectionApi } from "@/lib/api/aquawiz-connection";

/*
  AZ AQUAWIZ KH-VEZÉRLŐ FELHŐ-FIÓKJA (kártya af1c6852). A jelszót Balázs maga írja be ezen az oldalon; a szerver titkosítva tárolja, és
  SOHA nem adja vissza: az oldal csak azt tudja, hogy be van-e állítva (a mező ezért csak írható, és mentés után üres). A szinkron
  bekapcsolása szerveroldali kapcsoló (AQUAWIZ_SYNC_ENABLED), nem ezen az oldalon áll: az oldal csak mutatja.
*/

const ERROR_MESSAGES: Record<string, string> = {
  AQUAWIZ_CONNECTION_INPUT_INVALID:
    "Ellenőrizd a mezőket: a sorszám 3-64 karakter lehet (betű, szám, kötőjel, aláhúzás), a felhasználónév legfeljebb 200, a jelszó legfeljebb 256 karakter.",
  AQUAWIZ_CONNECTION_AQUARIUM_NOT_FOUND:
    "Ez az akvárium nem választható: csak belső akvárium lehet a cél, ReefClub-akvárium nem.",
  AQUAWIZ_CONNECTION_CONCURRENT_UPDATE:
    "Közben valaki más is módosította a beállítást. Frissítsd az oldalt, és próbáld újra.",
  AQUAWIZ_CONNECTION_CONFIGURATION_MISSING:
    "Az AquaWiz kapcsolat alaprekordja hiányzik az adatbázisból. Fordulj a fejlesztőkhöz.",
  AQUAWIZ_CONNECTION_NOT_CONFIGURED:
    "Az AquaWiz kapcsolat nincs teljesen beállítva (felhasználónév, jelszó, sorszám és akvárium kell).",
  AQUAWIZ_CREDENTIAL_MASTER_KEY_NOT_CONFIGURED:
    "Hiányzik a szerveroldali AquaWiz titkosítási kulcs. Ezt a Coolifyban kell beállítani.",
  AQUAWIZ_CREDENTIAL_MASTER_KEY_INVALID:
    "A szerveroldali AquaWiz titkosítási kulcs érvénytelen.",
  AQUAWIZ_CREDENTIAL_KEY_VERSION_UNKNOWN:
    "Ismeretlen AquaWiz titkosítási kulcsverzió.",
  AQUAWIZ_CREDENTIAL_ENVELOPE_INVALID:
    "A tárolt AquaWiz jelszó csomagja sérült.",
  AQUAWIZ_CREDENTIAL_DECRYPT_FAILED:
    "A tárolt AquaWiz jelszó nem fejthető vissza.",
  AQUAWIZ_CONNECTION_FAILED: "Ismeretlen AquaWiz kapcsolati hiba történt.",
};

const OUTCOME_LABEL: Record<AquaWizSyncOutcome, string> = {
  WRITTEN: "Új mérés rögzítve",
  ALREADY_PRESENT: "Nincs új mérés (a legfrissebb már rögzítve van)",
  NO_COMPLETE_READING: "Nincs olyan mérés, amelyben a KH és a pH is szerepel",
  STALE_READING: "A legfrissebb mérés egy napnál régebbi, nem lett rögzítve",
  VALUE_IMPLAUSIBLE: "Hihetetlen érték, nem lett rögzítve",
  NOT_CONFIGURED: "Nincs beállítva",
  FAILED: "Sikertelen",
  SKIPPED_RUNNING: "Kihagyva (másik futás folyamatban)",
};

const OUTCOME_VARIANT: Record<
  AquaWizSyncOutcome,
  "neutral" | "success" | "danger" | "warning"
> = {
  WRITTEN: "success",
  ALREADY_PRESENT: "success",
  NO_COMPLETE_READING: "warning",
  STALE_READING: "warning",
  VALUE_IMPLAUSIBLE: "warning",
  NOT_CONFIGURED: "neutral",
  FAILED: "danger",
  SKIPPED_RUNNING: "neutral",
};

const CODE_TEXT: Record<string, string> = {
  LOGIN_FAILED:
    "Az AquaWiz elutasította a belépést (felhasználónév vagy jelszó).",
  SESSION_INVALID: "Az AquaWiz lejárt vagy érvénytelen munkamenetet adott.",
  HTTP_401: "Az AquaWiz újra belépés után is elutasította a lekérdezést.",
  RATE_LIMITED: "Az AquaWiz túl sok kérésre hivatkozik, a rendszer vár.",
  HTTP_4XX: "Az AquaWiz elutasította a kérést.",
  HTTP_5XX: "Az AquaWiz szervere hibával válaszolt.",
  HTTP_OTHER: "Az AquaWiz váratlan választ adott (például átirányítást).",
  NETWORK_FAILED: "Az AquaWiz szervere hálózati hiba miatt nem érhető el.",
  TIMEOUT: "Az AquaWiz szervere nem válaszolt időben.",
  RESPONSE_INVALID: "Az AquaWiz válasza nem a várt formátumú.",
  PH_OUT_OF_RANGE: "A pH-érték a hihető tartományon (6,5-9,5) kívül esik.",
  KH_OUT_OF_RANGE: "A KH-érték a hihető tartományon (2-20 dKH) kívül esik.",
  OCCASION_CONFLICT:
    "Ugyanerre az időpontra már van másik mérési alkalom az akváriumban.",
  MEASURED_AT_REJECTED: "A mérés időpontját a mérési napló elutasította.",
  SYNC_FAILED: "Ismeretlen hiba a rögzítéskor.",
};

function codeText(code: string): string {
  return CODE_TEXT[code] ?? ERROR_MESSAGES[code] ?? code;
}

function friendlyMessage(cause: unknown): string {
  if (cause instanceof ApiError)
    return ERROR_MESSAGES[cause.message] ?? cause.message;
  return cause instanceof Error
    ? (ERROR_MESSAGES[cause.message] ?? cause.message)
    : "Ismeretlen hiba történt.";
}

const dateTime = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("hu-HU", {
        dateStyle: "short",
        timeStyle: "medium",
      }).format(new Date(value))
    : "—";

interface FormState {
  username: string;
  serialNumber: string;
  aquariumId: string;
  password: string;
}

function formFrom(view: AquaWizConnectionView | null): FormState {
  return {
    username: view?.username ?? "",
    serialNumber: view?.serialNumber ?? "",
    aquariumId: view?.aquariumId ?? "",
    password: "",
  };
}

/** Only what changed goes to the server: an untouched field is left as it is, and an empty password keeps the stored one. */
function changesOf(
  view: AquaWizConnectionView | null,
  form: FormState,
): AquaWizConnectionUpdateInput {
  const changes: AquaWizConnectionUpdateInput = {};
  if (form.username.trim() !== (view?.username ?? ""))
    changes.username = form.username.trim();
  if (form.serialNumber.trim() !== (view?.serialNumber ?? ""))
    changes.serialNumber = form.serialNumber.trim();
  if (form.aquariumId !== (view?.aquariumId ?? ""))
    changes.aquariumId = form.aquariumId === "" ? null : form.aquariumId;
  if (form.password !== "") changes.password = form.password;
  return changes;
}

export function AquaWizConnectionSettingsPage() {
  const { session } = useAuth();
  const [view, setView] = useState<AquaWizConnectionView | null>(null);
  const [form, setForm] = useState<FormState>(formFrom(null));
  const [sync, setSync] = useState<AquaWizSyncStatusView | null>(null);
  const [syncError, setSyncError] = useState(false);
  const [aquariums, setAquariums] = useState<AquaWizTargetAquarium[]>([]);
  const [aquariumsError, setAquariumsError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const token = session?.token ?? "";
  const changes = changesOf(view, form);
  const changed = Object.keys(changes).length > 0;
  // without the server's key a save fails (card bcd5481e): the page holds the button and says why
  const keyMissing = Boolean(view && view.credentialKey !== "CONFIGURED");

  const change =
    (key: keyof FormState) => (event: React.ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, [key]: event.target.value }));

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canManage) return;
      setLoading(true);
      setError(null);
      try {
        const loaded = await aquawizConnectionApi.get(token, signal);
        setView(loaded);
        setForm(formFrom(loaded));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(friendlyMessage(cause));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
      // the status and the aquarium list are extras: a failure of either does not hide the form
      try {
        setSync(await aquawizConnectionApi.syncStatus(token, signal));
        setSyncError(false);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setSyncError(true);
      }
      // the targets come from the page's OWN narrow route (the settings right is enough): the general aquarium list would log a
      // "colleague read it" entry in the customers' sharing logs for every shared ReefClub aquarium it returns, shown here or not
      try {
        setAquariums(await aquawizConnectionApi.targetAquariums(token, signal));
        setAquariumsError(false);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setAquariumsError(true);
      }
    },
    [canManage, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed az AquaWiz beállításaihoz"
        description="settings.manage jogosultság szükséges."
      />
    );

  const handleSave = async () => {
    if (!changed || saving || keyMissing) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await aquawizConnectionApi.update(token, changes);
      setView(updated);
      // the password field is emptied for good: the page never holds it after the save
      setForm(formFrom(updated));
      setNotice("Az AquaWiz beállítások elmentve.");
    } catch (cause) {
      setError(friendlyMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const handleClearPassword = async () => {
    if (clearing) return;
    setConfirmDisable(false);
    setClearing(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await aquawizConnectionApi.clearPassword(token);
      setView(updated);
      setForm(formFrom(updated));
      setNotice("A tárolt AquaWiz jelszó törölve.");
    } catch (cause) {
      setError(friendlyMessage(cause));
    } finally {
      setClearing(false);
    }
  };

  const aquariumName = (id: string | null) => {
    if (!id) return "—";
    const match = aquariums.find((item) => item.id === id);
    return match ? `${match.aquariumNumber} ${match.name}` : "Kiválasztva";
  };
  const complete = Boolean(
    view?.username && view.serialNumber && view.aquariumId && view.passwordSet,
  );
  const run = sync?.lastRun ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Integráció"
        title="AquaWiz KH-vezérlő"
        description="A KH-vezérlő felhő-fiókjának kezelése. A jelszó titkosítva tárolódik, és soha nem olvasható vissza. Az órás KH és pH mérések értesítés nélkül kerülnek a kijelölt akvárium mérési naplójába."
        actions={
          <Button
            variant="secondary"
            disabled={loading}
            onClick={() => void load()}
          >
            Frissítés
          </Button>
        }
      />

      {error ? (
        <Alert
          variant="danger"
          title="A művelet nem sikerült"
          description={error}
        />
      ) : null}
      {notice ? <Alert variant="info" title={notice} /> : null}
      {keyMissing ? (
        // the save would fail on the server's missing key (card bcd5481e): the page says so up front and holds the button
        <Alert
          variant="danger"
          title="Az AquaWiz beállítás most nem menthető"
          description={[
            view?.credentialKey === "INVALID"
              ? "A szerveroldali AquaWiz titkosítási kulcs érvénytelen, ezért a jelszó nem tárolható."
              : "Hiányzik a szerveroldali AquaWiz titkosítási kulcs, ezért a jelszó nem tárolható.",
            sync && !sync.enabled
              ? "A szinkron sincs bekapcsolva (szerveroldali kapcsoló)."
              : null,
            "A kulcsot a szerver beállításaiban kell megadni; addig a mentés gomb tiltva.",
          ]
            .filter((line) => line !== null)
            .join(" ")}
        />
      ) : null}

      {loading && !view ? (
        <div aria-label="AquaWiz kapcsolat állapotának betöltése">
          <Skeleton className="h-40" />
        </div>
      ) : null}

      {view ? (
        <Card>
          <CardHeader>
            <p className="text-sm font-semibold text-dusk-900">Állapot</p>
            <Badge variant={complete ? "success" : "neutral"}>
              {complete ? "Teljesen beállítva" : "Nincs teljesen beállítva"}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase text-dusk-500">
                  Felhasználónév
                </dt>
                <dd className="mt-1 text-sm text-dusk-900">
                  {view.username ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-dusk-500">
                  Jelszó
                </dt>
                <dd className="mt-1 text-sm text-dusk-900">
                  {view.passwordSet
                    ? "Beállítva (nem olvasható vissza)"
                    : "Nincs beállítva"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-dusk-500">
                  Sorszám
                </dt>
                <dd className="mt-1 font-mono text-sm text-dusk-900">
                  {view.serialNumber ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-dusk-500">
                  Akvárium
                </dt>
                <dd className="mt-1 text-sm text-dusk-900">
                  {aquariumName(view.aquariumId)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-dusk-500">
                  Utolsó módosítás
                </dt>
                <dd className="mt-1 text-sm text-dusk-900">
                  {dateTime(view.modifiedAt)}
                </dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-2 border-t border-dusk-100 pt-4">
              <Button
                variant="ghost"
                disabled={!view.passwordSet || clearing}
                onClick={() => setConfirmDisable(true)}
              >
                {clearing ? "Törlés…" : "Jelszó törlése"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <p className="text-sm font-semibold text-dusk-900">
            Óránkénti szinkron
          </p>
          {sync ? (
            <Badge variant={sync.enabled ? "success" : "neutral"}>
              {sync.enabled ? "Bekapcsolva" : "Kikapcsolva"}
            </Badge>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-3">
          {syncError ? (
            <p className="text-sm text-dusk-500">
              A szinkron állapota most nem olvasható.
            </p>
          ) : null}
          {sync ? (
            <>
              <p className="text-sm text-dusk-700">{sync.description}</p>
              <p className="text-xs text-dusk-500">
                A szinkron be- és kikapcsolása szerveroldali beállítás
                (AQUAWIZ_SYNC_ENABLED), nem ezen az oldalon áll. Futási
                gyakoriság: {sync.intervalMinutes} perc.
              </p>
              {run ? (
                <dl className="grid grid-cols-1 gap-4 border-t border-dusk-100 pt-3 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      Utolsó futás
                    </dt>
                    <dd className="mt-1 text-sm text-dusk-900">
                      {dateTime(run.at)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      Eredmény
                    </dt>
                    <dd className="mt-1">
                      <Badge variant={OUTCOME_VARIANT[run.outcome]}>
                        {OUTCOME_LABEL[run.outcome]}
                      </Badge>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      A vezérlő mérésének ideje
                    </dt>
                    <dd className="mt-1 text-sm text-dusk-900">
                      {dateTime(run.measuredAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      Egymás utáni problémás futás
                    </dt>
                    <dd className="mt-1 text-sm text-dusk-900">
                      {run.consecutiveProblems}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      Utolsó sikeres futás
                    </dt>
                    <dd className="mt-1 text-sm text-dusk-900">
                      {dateTime(sync.lastSuccessAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold uppercase text-dusk-500">
                      Hihetetlen értékű mérések az indulás óta
                    </dt>
                    <dd className="mt-1 text-sm text-dusk-900">
                      {sync.implausibleReadings}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-sm text-dusk-500">
                  A szerver indulása óta még nem futott le a szinkron.
                </p>
              )}
              {run?.code ? (
                <p className="text-xs text-rose-700" title={run.code}>
                  {codeText(run.code)}
                </p>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <p className="text-sm font-semibold text-dusk-900">
              Fiók és célakvárium
            </p>
            <p className="mt-1 text-xs text-dusk-500">
              Csak a módosított mezők kerülnek mentésre. A jelszó mezőt üresen
              hagyva a tárolt jelszó marad. Mentéskor a rendszer nem lép be az
              AquaWiz fiókba: az első belépés a szinkron bekapcsolásakor
              történik.
            </p>
          </div>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-6"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <FormField
                label="AquaWiz felhasználónév"
                htmlFor="aquawiz-username"
              >
                <Input
                  id="aquawiz-username"
                  autoComplete="off"
                  maxLength={200}
                  value={form.username}
                  onChange={change("username")}
                />
              </FormField>
              <FormField
                label="AquaWiz jelszó"
                htmlFor="aquawiz-password"
                description={
                  view?.passwordSet
                    ? "Üresen hagyva a tárolt jelszó marad."
                    : "Még nincs jelszó tárolva."
                }
              >
                <Input
                  id="aquawiz-password"
                  type="password"
                  autoComplete="new-password"
                  maxLength={256}
                  value={form.password}
                  onChange={change("password")}
                />
              </FormField>
              <FormField
                label="A KH-vezérlő sorszáma"
                htmlFor="aquawiz-serial"
                description="A vezérlő gyári sorszáma (KH…-…)."
              >
                <Input
                  id="aquawiz-serial"
                  autoComplete="off"
                  maxLength={64}
                  value={form.serialNumber}
                  onChange={change("serialNumber")}
                />
              </FormField>
              <FormField
                label="Akvárium"
                htmlFor="aquawiz-aquarium"
                description={
                  aquariumsError
                    ? "Az akvárium-lista most nem olvasható."
                    : "A mérések ennek az akváriumnak a mérési naplójába kerülnek. ReefClub-akvárium nem választható."
                }
              >
                <Select
                  id="aquawiz-aquarium"
                  value={form.aquariumId}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      aquariumId: event.target.value,
                    }))
                  }
                >
                  <option value="">Nincs kiválasztva</option>
                  {form.aquariumId &&
                  !aquariums.some((item) => item.id === form.aquariumId) ? (
                    <option value={form.aquariumId}>
                      A jelenleg kiválasztott
                    </option>
                  ) : null}
                  {aquariums.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.aquariumNumber} {item.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <div className="flex justify-end">
              <Button type="submit" disabled={saving || !changed || keyMissing}>
                {saving ? "Mentés…" : "Mentés"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmDisable}
        title="Törlöd a tárolt AquaWiz jelszót?"
        consequence="Leáll az órás KH és pH mérések rögzítése, amíg új jelszó nincs megadva."
        recovery="A korábbi mérések megmaradnak. Új jelszó megadásával a rögzítés újra működik."
        confirmLabel="Jelszó törlése"
        busy={clearing}
        onConfirm={() => void handleClearPassword()}
        onCancel={() => setConfirmDisable(false)}
      />
    </div>
  );
}
