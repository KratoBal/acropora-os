import { MemoryRedirectStore } from "./redirect-memory-store.js";
import {
  normalizeRedirectPath,
  redirectPathLower,
  webshopProductPath,
} from "./redirect-path.js";
import {
  RedirectError,
  redirectInvariantViolations,
  writeRedirect,
  type RedirectRule,
} from "./redirect-writer.js";

/**
 * A RÉGI UNAS-TERMÉKCÍMEK ÁTIRÁNYÍTÁSA (SEO P0 PR 6). A terv a UNAS csatorna-sor
 * `productUrl`-jéből a normalizált út → `/hu/termek/<a termék WEBSHOP-slugja>`,
 * `reason = UNAS_PRODUCT`.
 *
 * A SZÁRAZFUTÁS UGYANAZ A KÓD, MINT AZ ÍRÁS: a `writeRedirect` egy memóriabeli
 * tárolón fut le, ami a meglévő szabályokkal indul; `--apply` mellett a CLI a
 * tároló naplóját írja ki egy tranzakcióban. Idempotens: egy már ugyanoda mutató
 * szabály `unchanged`; egy más célú a jelentésbe kerül, felülírás nélkül.
 *
 * Slug nélküli termék kimarad, és a jelentés megszámolja: a slugot a
 * `slug-backfill` adja, előbb az fusson.
 */
export interface RedirectBackfillProduct {
  id: string;
  /** A UNAS csatorna-sor `productUrl`-je. */
  unasUrl: string | null;
  /** A WEBSHOP csatorna-sor slugja. */
  webshopSlug: string | null;
  /**
   * A termék KIRAKAT-ÁLLAPOTA: `false`, ha a vetítés nem viszi a kirakatra (UNAS `Inquire=1` vagy `base` 3: nem eladható a webshopban), tehát a
   * termék-oldala NINCS, és a régi cím a termékoldalra 404-et adna. Hiányzik (`undefined`): nem vizsgáljuk (a régi viselkedés).
   */
  webshopSellable?: boolean;
  /**
   * A termék elsődleges kategóriájának KIRAKAT-útja (`/hu/categories/<handle>`), ha a kategória-átirányítás tartalék be van kapcsolva és a kategória
   * párosítható (a `medusa` képlet). Hiányzik: nincs tartalék.
   */
  categoryPath?: string | null;
  /**
   * A termék VÉGLEGESEN MEGSZŰNTNEK JELÖLT (`ProductDiscontinuation` sor: kézi jelölő, V4.2), helyettesítővel vagy anélkül. Az ilyen termék régi címét a kirakat saját kifutás-szabálya intézi (a "nem kapható" lap,
   * vagy a helyettesítő / kategória 301-e a kiküldéskor, `medusa-redirect-target.policy.ts`), ezért a tartalék NEM írja át. Hiányzik: nem jelölt.
   */
  discontinued?: boolean;
  /**
   * A terméknek van MEDUSA-KÖTÉSE (`ExternalReference` MEDUSA / Product): a kirakat vetítette (akár piszkozatként), tehát a termékoldalnak LAPJA van (a nem eladható, korábban UNAS-lapos termékén a szándékos "Már nem kapható"
   * lap, V4.2). Az ilyen termék régi címét a tartalék NEM írja át: a tartalék csak oda kell, ahol ma nincs lap (márkalap vagy 410 lenne). Hiányzik: nincs kötés.
   */
  linked?: boolean;
}

export interface RedirectBackfillReport {
  products: number;
  withoutOldUrl: number;
  withoutWebshopSlug: string[];
  created: number;
  unchanged: number;
  repointed: number;
  spdPaths: number;
  /** Az olyan, nem vetített termékek száma, amelyek régi címe a KATEGÓRIA oldalára mutat (a termékoldal 404 lenne). */
  categoryFallback: number;
  /** Nem vetített termék, aminek nincs párosítható kategóriája: a szabály (ha van) a nem létező termékoldalra mutat, ezek az azonosítók. */
  fallbackWithoutCategory: string[];
  /** Nem vetített, kategóriával bíró, de VÉGLEGESEN MEGSZŰNTNEK JELÖLT termék: a tartalék kihagyta, a kifutás-szabály dönt róla. */
  fallbackSkippedDiscontinued: number;
  /** Nem vetített, kategóriával bíró, de MEDUSA-KÖTÉSŰ (van lapja, a "Már nem kapható" lap) termék: a tartalék kihagyta, a lap marad. */
  fallbackSkippedLinked: number;
  conflicts: { productId: string; source: string; existing: string }[];
  refused: { productId: string; kind: string; message: string }[];
  invariantViolations: RedirectRule[];
}

export async function planRedirectBackfill(
  products: readonly RedirectBackfillProduct[],
  existing: readonly RedirectRule[],
): Promise<{ store: MemoryRedirectStore; report: RedirectBackfillReport }> {
  const store = new MemoryRedirectStore(existing);
  const report: RedirectBackfillReport = {
    products: products.length,
    withoutOldUrl: 0,
    withoutWebshopSlug: [],
    created: 0,
    unchanged: 0,
    repointed: 0,
    spdPaths: 0,
    categoryFallback: 0,
    fallbackWithoutCategory: [],
    fallbackSkippedDiscontinued: 0,
    fallbackSkippedLinked: 0,
    conflicts: [],
    refused: [],
    invariantViolations: [],
  };
  // a sorrend rögzített: egy ütközésnél mindig ugyanaz a termék nyer
  for (const p of [...products].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!p.unasUrl?.trim()) {
      report.withoutOldUrl += 1;
      continue;
    }
    /*
      A NEM VETÍTETT TERMÉK TARTALÉKA (acrobot 72720, B): az `Inquire` / `base 3` termék nincs a kirakaton, a termékoldala 404 lenne; a régi címe a
      KATEGÓRIA oldalára mutat. Csak ha a tartalék be van kapcsolva (a hívó megadta a kategória útját), és a termék kifejezetten nem vetített.
    */
    const tartalek =
      p.webshopSellable === false &&
      p.categoryPath &&
      !p.discontinued &&
      !p.linked
        ? p.categoryPath
        : null;
    if (p.webshopSellable === false && p.categoryPath) {
      if (p.discontinued) report.fallbackSkippedDiscontinued += 1;
      else if (p.linked) report.fallbackSkippedLinked += 1;
    }
    // a nem vetített, kategória nélküli termék a jelentésben látszik akkor is, ha a slugja hiányzik (mindkét listán): nem csendes kimaradás
    if (
      p.webshopSellable === false &&
      !p.categoryPath &&
      p.categoryPath !== undefined
    )
      report.fallbackWithoutCategory.push(p.id);
    if (!p.webshopSlug && !tartalek) {
      report.withoutWebshopSlug.push(p.id);
      continue;
    }
    try {
      const termekUt = p.webshopSlug ? webshopProductPath(p.webshopSlug) : null;
      const cel = tartalek ?? termekUt!;
      /*
        FELÜLÍRÁS CSAK A SAJÁT SZABÁLYUNKON: ha a forráson a termék SAJÁT szabálya áll (UNAS_PRODUCT, ez a termék), és a célja a MÁSIK jelölt (a
        termékoldal, ha most a kategóriát írnánk, vagy fordítva), akkor `replace`; bármi más (kézi szabály, más termék) a jelentésben marad.
      */
      const forrasUt = normalizeRedirectPath(p.unasUrl);
      const meglevo = forrasUt
        ? await store.findBySourceLower(redirectPathLower(forrasUt))
        : null;
      const masikJelolt = tartalek ? termekUt : (p.categoryPath ?? null);
      const sajat =
        meglevo?.isActive === true &&
        meglevo.reason === "UNAS_PRODUCT" &&
        meglevo.entityId === p.id &&
        masikJelolt !== null &&
        redirectPathLower(meglevo.destinationPath) ===
          redirectPathLower(masikJelolt);
      const eredmeny = await writeRedirect(store, {
        source: p.unasUrl,
        destination: cel,
        reason: "UNAS_PRODUCT",
        entityType: "PRODUCT",
        entityId: p.id,
        onExisting: sajat ? "replace" : "keep",
      });
      if (
        tartalek &&
        eredmeny.status !== "unchanged" &&
        eredmeny.status !== "conflict"
      )
        report.categoryFallback += 1;
      report.repointed += eredmeny.repointed;
      if (eredmeny.status === "unchanged") report.unchanged += 1;
      else if (eredmeny.status === "conflict")
        report.conflicts.push({
          productId: p.id,
          source: normalizeRedirectPath(p.unasUrl) ?? p.unasUrl,
          existing: eredmeny.existingDestination,
        });
      else {
        report.created += 1;
        // az ÚJ szabályok közül (a második futás 0-t mond, nem a régi címek számát)
        if (normalizeRedirectPath(p.unasUrl)?.startsWith("/spd/"))
          report.spdPaths += 1;
      }
    } catch (error) {
      if (!(error instanceof RedirectError)) throw error;
      report.refused.push({
        productId: p.id,
        kind: error.kind,
        message: error.message,
      });
    }
  }
  report.invariantViolations = await redirectInvariantViolations(store);
  return { store, report };
}

export function describeRedirectBackfill(r: RedirectBackfillReport): string {
  return [
    `Termek: ${r.products}; regi cim nelkul: ${r.withoutOldUrl}; webshop-slug nelkul: ${r.withoutWebshopSlug.length}`,
    `Uj szabaly: ${r.created} (ebbol /spd/ cim: ${r.spdPaths}); valtozatlan: ${r.unchanged}; atirt korabbi cel (lanc-osszevonas): ${r.repointed}`,
    `Nem vetitett termek, a regi cim a KATEGORIA oldalara mutat (uj vagy atirt): ${r.categoryFallback}; nem vetitett, de kategoria nelkul (a szabaly a nem letezo termekoldalra mutat): ${r.fallbackWithoutCategory.length}`,
    `Nem vetitett, de veglegesen megszuntnek jelolt (a kifutas-szabaly dont, a tartalek kihagyta): ${r.fallbackSkippedDiscontinued}`,
    `Nem vetitett, de Medusa-kotesu (van lapja, a "Mar nem kaphato" lap marad; a tartalek kihagyta): ${r.fallbackSkippedLinked}`,
    `Elteroen mar meglevo (nem irtuk felul): ${r.conflicts.length}; elutasitva (kor, kisbetus utkozes, ervenytelen): ${r.refused.length}`,
    `Invarians (aktiv cel, ami forras): ${r.invariantViolations.length}`,
    ...r.withoutWebshopSlug.map((id) => `  slug nelkul: ${id}`),
    ...r.fallbackWithoutCategory.map(
      (id) => `  nem vetitett, kategoria nelkul: ${id}`,
    ),
    ...r.conflicts.map(
      (c) => `  elteroen meglevo: ${c.productId} ${c.source} -> ${c.existing}`,
    ),
    ...r.refused.map(
      (x) => `  elutasitva: ${x.productId} ${x.kind}: ${x.message}`,
    ),
    ...r.invariantViolations.map(
      (v) => `  lanc: ${v.sourcePath} -> ${v.destinationPath}`,
    ),
    "",
  ].join("\n");
}
