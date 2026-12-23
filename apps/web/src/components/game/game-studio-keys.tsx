"use client";

import { Alert, ConfirmDialog, Skeleton } from "@acropora/ui";
import { useCallback, useEffect, useId, useState } from "react";

import {
  PilotBadge,
  PilotButton,
  PilotFormField,
  PilotInput,
} from "@/components/pilot/pilot-ui";
import {
  gameApi,
  type GameStudioKeyList,
  type GameStudioKeyMade,
  type GameStudioKeyView,
} from "@/lib/api/game";
import { formatDateTimeHu } from "@/lib/format/date";

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Ismeretlen hiba";

const DEFAULT_DAYS = "7";

function stateOf(key: GameStudioKeyView, now: number) {
  if (key.revokedAt) return { label: "Visszavonva", variant: "grey" as const };
  if (Date.parse(key.expiresAt) <= now)
    return { label: "Lejárt", variant: "amber" as const };
  return { label: "Érvényes", variant: "success" as const };
}

/**
 * STÚDIÓ KULCS (Balázs, 2026-12-23): az Acropora Live Studio ezzel a kulccsal indíthatja a sorsolást. A kulcsot a szerver
 * egyszer adja ki, utána csak a lenyomata él; itt is csak a lap élettartamáig látszik. A végpontok `users.manage`
 * jogot kérnek, ezért a részt csak az kapja, akinek az megvan.
 */
export function GameStudioKeys({ token }: { token: string }) {
  const [list, setList] = useState<GameStudioKeyList | null>(null);
  const [name, setName] = useState("Live Studio");
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [made, setMade] = useState<GameStudioKeyMade | null>(null);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const [revoking, setRevoking] = useState<GameStudioKeyView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const daysId = useId();

  const load = useCallback(async () => {
    try {
      setList(await gameApi.studioKeys(token));
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const dayCount = Number(days);
  const valid =
    name.trim().length > 0 &&
    Number.isInteger(dayCount) &&
    dayCount >= 1 &&
    dayCount <= 30;

  const create = async () => {
    setBusy(true);
    setError(null);
    setCopied(null);
    try {
      setMade(
        await gameApi.createStudioKey(token, {
          name: name.trim(),
          days: dayCount,
        }),
      );
      await load();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (key: GameStudioKeyView) => {
    setBusy(true);
    setError(null);
    try {
      await gameApi.revokeStudioKey(token, key.id);
      // a visszavont kulcsot ne lehessen tovább másolni
      setMade((current) => (current?.id === key.id ? null : current));
      await load();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setRevoking(null);
    }
  };

  const copy = async (value: string) => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };

  const now = Date.now();
  return (
    <section
      className="space-y-3 rounded-2xl border border-pilot-grey-200 bg-white px-5 py-4"
      data-testid="game-studio-keys"
    >
      <p className="text-sm font-semibold">Stúdió kulcs</p>
      <p className="text-xs text-pilot-grey-600">
        Az Acropora Live Studio ezzel a kulccsal indíthatja a sorsolást. A kulcs
        a készítéskor egyszer látszik; lejár, és bármikor visszavonható.
      </p>
      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}
      {!list ? (
        error ? null : (
          <Skeleton className="h-16" />
        )
      ) : (
        <>
          {list.enabled ? (
            <div className="flex flex-wrap items-end gap-2">
              <PilotFormField label="Kulcs neve" htmlFor={nameId}>
                <PilotInput
                  id={nameId}
                  value={name}
                  onChange={setName}
                  maxLength={80}
                />
              </PilotFormField>
              <PilotFormField label="Érvényes (nap, 1–30)" htmlFor={daysId}>
                <PilotInput
                  id={daysId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={30}
                  value={days}
                  onChange={setDays}
                />
              </PilotFormField>
              <PilotButton
                disabled={busy || !valid}
                onClick={() => void create()}
              >
                Kulcs készítése
              </PilotButton>
            </div>
          ) : (
            <p className="text-sm text-pilot-amber-700" role="status">
              A stúdió-sorsolás ezen a szerveren ki van kapcsolva
              (GAME_STUDIO_DRAW_ENABLED), ezért kulcs nem készíthető.
            </p>
          )}
          {made ? (
            <div
              className="space-y-2 rounded-xl border border-pilot-grey-200 bg-pilot-grey-50 px-4 py-3"
              data-testid="game-studio-key-made"
            >
              <p className="text-sm">
                Az új kulcs ({made.name}). Most látszik utoljára: másold be a
                stúdióba.
              </p>
              <code className="block break-all text-sm select-all">
                {made.key}
              </code>
              <div className="flex flex-wrap items-center gap-2">
                <PilotButton
                  variant="secondary"
                  onClick={() => void copy(made.key)}
                >
                  Másolás
                </PilotButton>
                {copied ? (
                  <span className="text-sm" role="status">
                    {copied === "yes"
                      ? "Vágólapra másolva."
                      : "A másolás nem sikerült: jelöld ki a kulcsot, és másold kézzel."}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
          {list.keys.length === 0 ? (
            <p className="text-sm text-pilot-grey-600">
              Még nem készült stúdió kulcs.
            </p>
          ) : (
            <ul className="divide-y divide-pilot-grey-100 rounded-xl border border-pilot-grey-200 text-sm">
              {list.keys.map((key) => {
                const state = stateOf(key, now);
                return (
                  <li
                    key={key.id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2"
                  >
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-medium break-all">
                          {key.name}
                        </span>
                        <PilotBadge variant={state.variant}>
                          {state.label}
                        </PilotBadge>
                      </p>
                      <p className="text-xs text-pilot-grey-600">
                        lejár: {formatDateTimeHu(key.expiresAt)}
                        {key.lastUsedAt
                          ? ` · utoljára használva: ${formatDateTimeHu(key.lastUsedAt)}`
                          : " · még nem volt használva"}
                      </p>
                    </div>
                    {key.revokedAt ? null : (
                      <PilotButton
                        variant="secondary"
                        disabled={busy}
                        aria-label={`Visszavonás: ${key.name}`}
                        onClick={() => setRevoking(key)}
                      >
                        Visszavonás
                      </PilotButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      <ConfirmDialog
        open={revoking !== null}
        title="Visszavonod a kulcsot?"
        consequence={`A stúdió a(z) „${revoking?.name ?? ""}” kulccsal többé nem indíthat sorsolást.`}
        recovery="Új kulcs bármikor készíthető."
        confirmLabel="Visszavonás"
        busy={busy}
        onConfirm={() => revoking && void revoke(revoking)}
        onCancel={() => setRevoking(null)}
      />
    </section>
  );
}
