import { createHash } from "node:crypto";

import type {
  MedusaAdminClient,
  MedusaUrlRedirect,
} from "./medusa-admin.client.js";
import {
  GONE_STATUS,
  type RedirectTarget,
} from "./medusa-redirect-target.policy.js";

/**
 * AZ ÁTIRÁNYÍTÁS-LISTA VETÍTÉSE A BOLTBA (SEO P0 PR 7b). Az OS a gazda
 * (`UrlRedirect`, PR 6), a commerce `url_redirect` modulja a kiszolgáló olvasata
 * (PR 7a). A lista EGYBEN megy, teljes cserével; a commerce ugyanazt az
 * ujjlenyomatot számolja, tehát egy kör egy `GET`, és `PUT` csak eltérésnél.
 */

/**
 * AZ ÁTIRÁNYÍTÁS-LISTA A KÖRBEN (SEO P0 PR 7b), kapcsolóval, alapból KI: a
 * commerce `url_redirect` modulja (PR 7a) előbb kerül ki, és amíg nincs ott, a
 * kör egy nem létező végpontot kérdezne. Bekapcsolva egy kör egy `GET`, és
 * `PUT` csak eltérésnél.
 */
export const projectRedirectsInRound = (env: NodeJS.ProcessEnv): boolean =>
  env.MEDUSA_PROJECT_REDIRECTS === "true";

const kis = (r: MedusaUrlRedirect) => r.source_path.toLowerCase();

/**
 * A LISTA UJJLENYOMATA, BETŰRE A COMMERCE `redirectsHash`-E
 * (`apps/backend/src/api/admin/url-redirects/helpers.ts`): a kisbetűs forrás
 * szerint, JS-sorrendben rendezve, `[forrás, cél, státusz]` sorok JSON-ja,
 * sha256. A két oldal közös tesztvektora a specben áll.
 */
export function urlRedirectsHash(rows: readonly MedusaUrlRedirect[]): string {
  const rendezett = [...rows].sort((a, b) =>
    kis(a) < kis(b) ? -1 : kis(a) > kis(b) ? 1 : 0,
  );
  return createHash("sha256")
    .update(
      JSON.stringify(
        rendezett.map((r) => [r.source_path, r.destination_path, r.status]),
      ),
    )
    .digest("hex");
}

/**
 * Az aktív szabályok, a bolt szerződésének alakjában. A `target` a termék-szabály
 * döntése (`medusa-redirect-target.policy.ts`); csak a jelentés számolja.
 */
export interface RedirectSource {
  activeRedirects(): Promise<
    {
      sourcePath: string;
      destinationPath: string;
      httpStatus: number;
      target?: RedirectTarget;
    }[]
  >;
}

/**
 * Hány termék-szabály ment a márkalapra vagy 410-zel, mert a terméknek nincs lapja, és hány sor megy a
 * véglegesen megszűnt termék helyettesítőjére vagy kategóriájára (`moved`, a termék saját lapjának sorával együtt).
 */
export interface RedirectRetargeted {
  brand: number;
  gone: number;
  moved: number;
  /** Hany kategoria-szabaly megy 410-zel, mert a celja ma nincs a kirakaton (csak ha van); a szamot csak akkor adjuk, ha nem nulla. */
  categoryGone?: number;
  /** Hany halott kategoria-cimu szabaly maradt 301, mert egyszerre tul sok lett volna 410 (a korlat); csak ha nem nulla. */
  categoryGoneHeld?: number;
}

export type RedirectProjectionOutcome =
  | {
      status: "unchanged";
      count: number;
      hash: string;
      retargeted: RedirectRetargeted;
    }
  | {
      status: "sent" | "would-send";
      count: number;
      hash: string;
      remoteCount: number;
      remoteHash: string;
      retargeted: RedirectRetargeted;
    }
  | { status: "refused"; reason: string };

/** A bolt szerződésének sorai az OS aktív szabályaiból (a vetítés és a terv UGYANAZT a sort számolja). */
export function redirectRowsOf(
  aktiv: Awaited<ReturnType<RedirectSource["activeRedirects"]>>,
): MedusaUrlRedirect[] {
  return aktiv.map((r) => ({
    source_path: r.sourcePath,
    destination_path: r.destinationPath,
    status: r.httpStatus,
  }));
}

/** Az első lánc-szem: olyan sor, amelynek a célja egy másik sor forrása (a 410 nem ugrás, a célja önmaga). */
export function redirectChainOf(
  sorok: readonly MedusaUrlRedirect[],
): MedusaUrlRedirect | undefined {
  const forrasok = new Set(sorok.map(kis));
  return sorok.find(
    (r) =>
      r.status !== GONE_STATUS &&
      forrasok.has(r.destination_path.toLowerCase()),
  );
}

export function redirectRetargetedOf(
  aktiv: Awaited<ReturnType<RedirectSource["activeRedirects"]>>,
): RedirectRetargeted {
  const categoryGone = aktiv.filter((r) => r.target === "category-gone").length;
  const categoryGoneHeld = aktiv.filter(
    (r) => r.target === "category-gone-held",
  ).length;
  return {
    brand: aktiv.filter((r) => r.target === "brand").length,
    gone: aktiv.filter((r) => r.target === "gone").length,
    moved: aktiv.filter((r) => r.target === "moved").length,
    ...(categoryGone ? { categoryGone } : {}),
    ...(categoryGoneHeld ? { categoryGoneHeld } : {}),
  };
}

/**
 * EGY VETÍTÉS. Lánc esetén NEM küld: a bolt egy ugrást követ, és a commerce
 * validátora úgyis elutasítaná; a jelentés megnevezi az első láncszemet.
 */
export async function projectUrlRedirects(
  client: Pick<MedusaAdminClient, "fetchUrlRedirects" | "replaceUrlRedirects">,
  source: RedirectSource,
  apply: boolean,
): Promise<RedirectProjectionOutcome> {
  const aktiv = await source.activeRedirects();
  const retargeted = redirectRetargetedOf(aktiv);
  const sorok = redirectRowsOf(aktiv);
  // a 410-es sor nem ugrás: a célja önmaga, és a bolt nem követi
  const lanc = redirectChainOf(sorok);
  if (lanc)
    return {
      status: "refused",
      reason: `chain: ${lanc.source_path} -> ${lanc.destination_path}, which is itself a source`,
    };
  const hash = urlRedirectsHash(sorok);
  const bolt = await client.fetchUrlRedirects();
  if (bolt.hash === hash)
    return { status: "unchanged", count: sorok.length, hash, retargeted };
  if (apply) await client.replaceUrlRedirects(sorok);
  return {
    status: apply ? "sent" : "would-send",
    count: sorok.length,
    hash,
    remoteCount: bolt.count,
    remoteHash: bolt.hash,
    retargeted,
  };
}

export function describeRedirectProjection(
  outcome: RedirectProjectionOutcome,
): string {
  switch (outcome.status) {
    case "refused":
      return `Atiranyitasok: NEM KULDTEM, ${outcome.reason}`;
    case "unchanged":
      return (
        `Atiranyitasok: valtozatlan (${outcome.count} szabaly)` +
        lapNelkul(outcome.retargeted)
      );
    default:
      return (
        `Atiranyitasok: ${outcome.status === "sent" ? "ELKULDVE" : "kuldendo"} ` +
        `${outcome.count} szabaly (a bolt: ${outcome.remoteCount})` +
        lapNelkul(outcome.retargeted)
      );
  }
}

const lapNelkul = (r: RedirectRetargeted) =>
  (r.brand || r.gone
    ? `; lap nelkuli termek: ${r.brand} a markalapra, ${r.gone} 410`
    : "") +
  (r.moved
    ? `; veglegesen megszunt termek: ${r.moved} sor a helyettesitore vagy a kategoriara`
    : "") +
  (r.categoryGone
    ? `; megszunt kategoria: ${r.categoryGone} regi cim 410`
    : "") +
  (r.categoryGoneHeld
    ? `; MEGSZUNT KATEGORIA, DE VISSZATARTVA: ${r.categoryGoneHeld} regi cim marad 301 (tul sok lett volna 410 egyszerre, nezd meg az elo-halmazt)`
    : "");
