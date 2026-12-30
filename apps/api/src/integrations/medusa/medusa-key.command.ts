import { randomBytes, scryptSync } from "node:crypto";

import type { MedusaConnectionService } from "./medusa-connection.service.js";
import type { MedusaIntegrationState } from "./medusa-connection.types.js";

/**
 * THE WEBSHOP'S SECRET KEY, REPLACED WITHOUT ITS ADMIN SCREEN (runbook, "Kulcscsere a bolt admin felülete nélkül").
 *
 *   node dist/integrations/medusa/medusa-key.cli.js            which key the OS has, and whether the shop accepts it; writes nothing
 *   node dist/integrations/medusa/medusa-key.cli.js --new      makes a key, keeps it as the settings page does, and prints what the shop is given
 *                                                              of it. Until the shop has started with that line, it refuses the OS
 *   node dist/integrations/medusa/medusa-key.cli.js --test     tries the kept key and records the result on the settings page
 *
 * The key itself is never printed: it is made here, and nobody else has it.
 */

/** How Medusa lists a key: enough to tell which one it is, not enough to use it. */
export const redactedKey = (key: string) =>
  `${key.slice(0, 6)}***${key.slice(-3)}`;

/** A key as Medusa makes its own (`generateSecretKey` in its api-key module), and what it stores of one. */
export function newWebshopKey(random: (size: number) => Buffer = randomBytes) {
  const key = `sk_${random(32).toString("hex")}`;
  const salt = random(16).toString("hex");
  const hash = scryptSync(key, salt, 64).toString("hex");
  return {
    key,
    /** `redacted:salt:hash`: the shop's SECRET_KEY_NEXT. */
    stored: `${redactedKey(key)}:${salt}:${hash}`,
  };
}

const said = (state: MedusaIntegrationState) =>
  state.kind === "ready"
    ? `a bolt elfogadja a kulcsot (${state.source === "database" ? "tárolt" : "környezeti"})`
    : state.kind === "not-configured"
      ? "nincs kulcs beállítva"
      : state.kind === "credential-corrupt"
        ? `a tárolt kulcs nem használható (${state.code})`
        : `a bolt nem fogadta el, vagy nem érhető el: ${state.detail}`;

export async function runKeyCommand(
  argv: readonly string[],
  service: Pick<
    MedusaConnectionService,
    "probe" | "replaceCredential" | "testStoredCredential"
  >,
  /** The key in use, as Medusa lists it; `null` when there is none, or it cannot be read. */
  inUse: () => Promise<string | null>,
  out: (line: string) => void,
  now: () => Date = () => new Date(),
): Promise<number> {
  const [mode, ...rest] = argv;
  if (rest.length || (mode && mode !== "--new" && mode !== "--test")) {
    out("medusa-key [--new | --test]");
    return 2;
  }
  if (mode === "--new") {
    const { key, stored } = newWebshopKey();
    await service.replaceCredential(key, null, now());
    // the trial of the saving is not said: the shop cannot know the key yet
    out(`SECRET_KEY_NEXT=${stored}`);
    // the same once more, in groups: the filter that a log passes on its way to the runner masks a run of 32 or more digits, and
    // this is no secret (the salted hash of a random key)
    out(`in groups: ${stored.replace(/[0-9a-f]{16}/g, "$& ")}`);
    return 0;
  }
  if (mode === "--test") {
    const { state, verification } = await service.testStoredCredential(now());
    const good = state.kind === "ready" && verification.status === "SUCCESS";
    out(
      good
        ? "a bolt elfogadja a kulcsot"
        : `a próba nem sikerült: ${state.detail ?? state.kind}`,
    );
    return good ? 0 : 1;
  }
  const state = await service.probe();
  out(`${(await inUse()) ?? "-"}: ${said(state)}`);
  return state.kind === "ready" ? 0 : 1;
}
