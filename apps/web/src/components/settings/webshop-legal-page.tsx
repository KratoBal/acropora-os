"use client";

import {
  Alert,
  PageHeader,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotThemeRoot,
  Skeleton,
  Textarea,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type WebshopLegalOverview,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { webshopLegalApi } from "@/lib/api/webshop-legal";

/**
 * WEBSHOP JOGI SZÖVEGEK (acrobot 77757, 2026-12-22). A visszaigazoló levél jogi része: az ÁSZF, az elállási tájékoztató, az elállási nyilatkozat mintája és az
 * adatkezelési tájékoztató, jogi VERZIÓNKÉNT (a vevő a kasszán ezt fogadta el). A szöveg innen jön, nem a kódból: az átállás napján a Fogyasztóbarát szövegének
 * betöltése egy mentés, nem kiadás. Amíg egy ÉLES verzió bármelyik dokumentuma üres, a verzióval leadott rendelés visszaigazolója NEM megy ki (a bolt sorban tartja,
 * és jelez), hogy a vevő ne helyőrzőt kapjon. A teszt kirakat verziója helyőrzővel is megy, ott semmi nem áll meg.
 *
 * A szöveg SIMA SZÖVEG: a bekezdéseket üres sor választja el, a levél maga rakja össze, és a beírt jelölést nem veszi át (kiescapeli). A cégadatok (adószám,
 * cégjegyzékszám stb.) nem itt szerkeszthetők: egy forrásból jönnek, minden kimenő dokumentumra.
 */
const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

const key = (version: string, id: string) => `${version}|${id}`;

export function WebshopLegalPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const [data, setData] = useState<WebshopLegalOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  /** A mentett állapot a szerkesztők kezdőértéke; a még el nem mentett szöveg (`drafts`) nem veszik el egy újratöltésnél. */
  const apply = useCallback((overview: WebshopLegalOverview) => {
    setData(overview);
  }, []);

  const load = useCallback(async () => {
    if (!canManage) return;
    setError(null);
    try {
      apply(await webshopLegalApi.get(token));
    } catch (cause) {
      setError(message(cause, "A jogi szövegek nem tölthetők be."));
    }
  }, [apply, canManage, token]);

  useEffect(() => {
    void load();
  }, [load]);

  const textOf = (version: string, id: string, savedText: string) =>
    drafts[key(version, id)] ?? savedText;

  const save = async (version: string, id: string, title: string) => {
    const draft = drafts[key(version, id)];
    if (draft === undefined) return;
    setBusy(key(version, id));
    setError(null);
    setSaved(null);
    try {
      apply(await webshopLegalApi.save(token, version, id, draft));
      setDrafts((all) => {
        const next = { ...all };
        delete next[key(version, id)];
        return next;
      });
      setSaved(
        draft.trim()
          ? `${title}: elmentve.`
          : `${title}: a szöveg törölve, a levélben újra helyőrző áll.`,
      );
    } catch (cause) {
      setError(message(cause, "A mentés nem sikerült."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PilotThemeRoot className="space-y-6">
      <PageHeader
        eyebrow="Beállítások"
        title="Webshop jogi szövegek"
        description="A visszaigazoló levél jogi része: az ÁSZF, az elállási tájékoztató, az elállási nyilatkozat mintája és az adatkezelési tájékoztató, jogi verziónként."
      />
      {!canManage ? (
        <Alert
          variant="info"
          title="Nincs hozzáférésed a webshop jogi szövegeihez."
        />
      ) : null}
      {error ? <Alert variant="danger" title={error} /> : null}
      {saved ? (
        <p role="status" className="text-sm text-pilot-grey-600">
          {saved}
        </p>
      ) : null}
      {canManage && !data && !error ? <Skeleton className="h-48" /> : null}

      {data ? (
        <>
          <p className="max-w-3xl text-sm text-pilot-grey-600">
            Amíg egy ÉLES verzió bármelyik dokumentuma üres, az ezzel a
            verzióval leadott rendelés visszaigazolója nem megy ki: a bolt
            sorban tartja, és jelez. A szöveget sima szövegként írd be, a
            bekezdéseket üres sor válassza el. Üresen mentve a dokumentum újra
            helyőrző. A Levélsablonok előnézete a jogi részt továbbra is
            helyőrzővel mutatja; a kimenő levél a mentett szöveget viszi.
          </p>
          {data.versions.map((version) => (
            <div
              key={version.version}
              data-testid="legal-version"
              data-version={version.version}
            >
              <PilotCard className="space-y-5 p-6">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold text-pilot-grey-900">
                    {version.label}
                  </h2>
                  <span className="text-xs text-pilot-grey-500">
                    {version.version}
                  </span>
                  <PilotBadge variant={version.complete ? "success" : "amber"}>
                    {version.complete
                      ? "Kész, a levél kimegy"
                      : version.testShop
                        ? "Helyőrzővel megy (teszt)"
                        : `Hiányzik: ${version.missing.join(", ")}`}
                  </PilotBadge>
                </div>
                {version.testShop ? (
                  <p className="text-xs text-pilot-grey-500">
                    A teszt kirakat verziója: a levele a megjelölt helyőrzővel
                    is kimegy, itt nem kötelező kitölteni.
                  </p>
                ) : null}
                {version.blocks.map((block) => {
                  const id = key(version.version, block.id);
                  const value = textOf(version.version, block.id, block.text);
                  const dirty =
                    drafts[id] !== undefined && drafts[id] !== block.text;
                  return (
                    <div key={block.id} className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <label
                          htmlFor={`legal-${id}`}
                          className="text-sm font-medium text-pilot-grey-900"
                        >
                          {block.title}
                        </label>
                        <PilotBadge
                          variant={block.filled ? "success" : "amber"}
                        >
                          {block.filled ? "Kitöltve" : "Hiányzik"}
                        </PilotBadge>
                        {block.open ? (
                          <PilotBadge variant="danger">
                            Helyőrző van benne: nem számít kitöltöttnek
                          </PilotBadge>
                        ) : null}
                      </div>
                      <Textarea
                        id={`legal-${id}`}
                        aria-label={`${version.label}: ${block.title}`}
                        className="min-h-40"
                        value={value}
                        onChange={(event) =>
                          setDrafts((all) => ({
                            ...all,
                            [id]: event.target.value,
                          }))
                        }
                      />
                      <div className="flex flex-wrap items-center gap-3">
                        <PilotButton
                          type="button"
                          disabled={!dirty || busy !== null}
                          aria-label={`${version.label}: ${block.title}, mentés`}
                          onClick={() =>
                            void save(version.version, block.id, block.title)
                          }
                        >
                          Mentés
                        </PilotButton>
                        {block.updatedAt ? (
                          <span className="text-xs text-pilot-grey-500">
                            Utoljára mentve:{" "}
                            {new Date(block.updatedAt).toLocaleString("hu-HU")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </PilotCard>
            </div>
          ))}
          <div data-testid="legal-company">
            <PilotCard className="space-y-2 p-6">
              <h2 className="text-base font-semibold text-pilot-grey-900">
                Az eladó adatai a levélben
              </h2>
              <p className="text-xs text-pilot-grey-500">
                Egy forrásból jönnek, minden kimenő dokumentumra; itt nem
                szerkeszthetők.
              </p>
              <dl className="grid gap-x-6 gap-y-1 text-sm grid-cols-1 sm:grid-cols-[10rem_minmax(0,1fr)]">
                {data.company.map((line) => (
                  <div key={line.label} className="contents">
                    <dt className="text-pilot-grey-500">{line.label}</dt>
                    <dd className="text-pilot-grey-900">{line.value}</dd>
                  </div>
                ))}
              </dl>
            </PilotCard>
          </div>
        </>
      ) : null}
    </PilotThemeRoot>
  );
}
