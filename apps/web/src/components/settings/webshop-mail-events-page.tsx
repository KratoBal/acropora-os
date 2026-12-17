"use client";

import { PilotCard, PilotPageHeader, PilotThemeRoot } from "@acropora/ui";
import {
  hasPermission,
  MAIL_TEMPLATE_EVENTS,
  PERMISSIONS,
  WEBSHOP_MAIL_EVENT_SOURCE_LABELS,
  type WebshopMailEvent,
  type WebshopMailEvents,
} from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { webshopMailEventsApi } from "@/lib/api/webshop-mail-events";

/**
 * ÉRTESÍTÉSEK (kártya cdb171a9; Balázs, 2026-12-17: az UNAS „Értesítések” táblája a webshop beállításaiban, soronként esemény,
 * kapcsoló és Szerkeszt gomb, EGY lapon, nem két menüpont). A kapcsoló azt dönti, MEGY-E a levél a vevőnek; a Szerkeszt a
 * Levélsablonok szerkesztőjét nyitja (a szöveg ott él, ezt a lapot nem kell kétszer építeni). A kapcsoló a webshop beállítása:
 * amíg nincs itt beállítva, a levél úgy megy, ahogy eddig (a környezeti kapcsolóval induló levelek a környezet szerint). Csak a
 * teszt OS-en látszik.
 */
const message = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** A Szerkeszt gomb: a Levélsablonok Webshop füle, az esemény sablonjával megnyitva (több sablon esetén mindegyikhez külön gomb). */
/**
 * THE COLUMNS ARE ONE LAYOUT FOR THE HEADER AND EVERY ROW (measured on the test OS, 2026-12-17: with an `auto` column per row the switch moved
 * left on a row with many Szerkeszt buttons, and the header's columns met no row's): the switch has a fixed column, the buttons a bounded one that
 * wraps inside itself. Under `md` the row stacks: the event, then the switch and the buttons under it.
 */
const ROW_GRID =
  "md:grid md:grid-cols-[minmax(0,1fr)_5.5rem_minmax(0,22rem)] md:items-center md:gap-4";

/** The mail's own name (the Levélsablonok list's), so the buttons of an event with several mails say WHICH mail they open. */
const templateName = (template: string) =>
  MAIL_TEMPLATE_EVENTS.find((entry) => entry.id === template)?.name ?? template;

const editHref = (template: string) =>
  `/beallitasok/levelsablonok?csoport=webshop&sablon=${encodeURIComponent(template)}`;

export function WebshopMailEventsPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SETTINGS_MANAGE),
  );
  const [data, setData] = useState<WebshopMailEvents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(
    async (keepError = false) => {
      if (!canManage) return;
      if (!keepError) setError(null);
      try {
        setData(await webshopMailEventsApi.get(token));
      } catch (cause) {
        setError(message(cause, "Az értesítések nem tölthetők be."));
      }
    },
    [canManage, token],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (event: WebshopMailEvent, enabled: boolean) => {
    setBusyId(event.id);
    setError(null);
    setSaved(null);
    try {
      setData(await webshopMailEventsApi.setEnabled(token, event.id, enabled));
      setSaved(
        `${event.label}: a levél ${enabled ? "megy" : "nem megy"} a vevőnek.`,
      );
    } catch (cause) {
      setError(message(cause, "A mentés nem sikerült."));
      // a hiba marad a képernyőn, a lap a tényleges állapotot olvassa vissza
      void load(true);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader
        title="Értesítések"
        description="Melyik eseményről megy levél a vevőnek, és a levél szövege."
      />
      {!canManage ? (
        <p
          role="status"
          className="rounded-lg bg-pilot-blue-50 p-3 text-sm text-pilot-blue-700"
        >
          Nincs hozzáférésed a webshop értesítéseihez
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg bg-pilot-red-50 p-3 text-sm text-pilot-red-700"
        >
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-sm text-pilot-grey-600">
          {saved}
        </p>
      ) : null}

      {canManage && !data && !error ? (
        <div
          aria-busy="true"
          className="h-48 animate-pulse rounded-xl bg-pilot-grey-100"
        />
      ) : null}

      {data ? (
        <PilotCard className="divide-y divide-pilot-grey-100 p-0">
          <div
            className={`hidden px-5 py-3 text-xs font-semibold uppercase tracking-wide text-pilot-grey-500 ${ROW_GRID}`}
          >
            <span>Esemény</span>
            <span className="text-center">Vásárló e-mail</span>
            <span className="text-right">Szöveg</span>
          </div>
          {data.events.map((event) => (
            <div
              key={event.id}
              data-testid="mail-event-row"
              className={`space-y-3 px-5 py-4 md:space-y-0 ${ROW_GRID}`}
            >
              <div className="space-y-1">
                <p className="text-sm font-medium text-pilot-grey-900">
                  {event.label}
                </p>
                <p className="text-xs text-pilot-grey-500">
                  {WEBSHOP_MAIL_EVENT_SOURCE_LABELS[event.source]}
                  {event.source === "env" && event.envSwitch
                    ? ` (${event.envSwitch})`
                    : ""}
                </p>
              </div>
              <div className="flex items-center gap-3 md:contents">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`${event.label}: levél a vevőnek`}
                  className="justify-self-center"
                  checked={event.enabled}
                  disabled={busyId !== null}
                  onChange={(input) => void toggle(event, input.target.checked)}
                />
                <div className="flex flex-wrap gap-2 md:justify-end">
                  {event.osTemplates.map((template) => (
                    <Link
                      key={template}
                      href={editHref(template)}
                      className="rounded-lg bg-pilot-grey-900 px-3 py-1.5 text-xs font-semibold text-white"
                      aria-label={`${event.label}: szerkesztés${event.osTemplates.length > 1 ? ` (${templateName(template)})` : ""}`}
                    >
                      {event.osTemplates.length > 1
                        ? templateName(template)
                        : "Szerkeszt"}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </PilotCard>
      ) : null}
    </PilotThemeRoot>
  );
}
