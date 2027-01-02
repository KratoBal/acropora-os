import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * MINDEN UTVONAL MONDJA MEG, MILYEN JOG KELL HOZZA.
 *
 * EZ A TESZT A FORRAST OLVASSA, es ez szandekos -- ugyanaz az indok, mint a
 * `partner-scope-and-branch.spec.ts`-nel. Futasidoben ugyanezt allitani
 * utvonalankent EGY teszt lenne, mindegyikhez egy olyan keroval, akinek epp az
 * a joga hianyzik: harminchet utvonal, harminchet bejelentkezes. A forras-
 * olvasas egy korben megnezi mindet, es akkor is szol, ha az uj utvonalhoz ma
 * meg nincs teszteset.
 *
 * MIERT KELL EGYALTALAN, HA MA NINCS HIBA. Merve 2026-08-31: a harom
 * partner-hatokoru kontroller MIND A 37 utvonala visel jogosultsagi dekoratort,
 * tehat ma NINCS mit javitani. Amit ez a fajl ad, az nem javitas, hanem az, hogy
 * a kovetkezo utvonal ne csendben szulessen meg nelkule. Ugyanaznap merve az is,
 * hogy ez NEM elmeleti: a dekoratort levéve a lista-vegpontrol NULLA teszt valt
 * pirosra -- sem az 1448 egysegteszt, sem a 30 kontroller-szintu allitas, sem az
 * akkori HTTP-suite --, mert MINDEN kero MINDEN suite-ban rendelkezett a
 * szukseges joggal. Egy fixtura, amiben mindenki jogosult, LATHATATLANNA teszi a
 * jogosultsagot.
 *
 * A HATOKOR ES A JOGOSULTSAG KET KULON TENGELY, es ez a fajl a masodikrol szol:
 *   hatokor     -- kinek szamit a kero (partnerScopeOf, es a rola szolo suite-ok)
 *   jogosultsag -- hasznalhatja-e egyaltalan ezt a vegpontot (ez a fajl)
 * Az egyikre irt allitas a masikrol semmit nem mond.
 */

const CONTROLLERS = [
  // What the webshop has already sold of a product in the till's cart (2027-01-02): read only, orders.view like the till's search.
  "src/pos/pos-webshop-orders.controller.ts",
  // The Live Studio's draw keys (task os-sorsolas-studio-kulcs-20261222): users.manage. The studio routes themselves are
  // behind their own key guard, not a permission (game-studio.http.spec.ts).
  "src/game/game-studio-key.controller.ts",
  // One variant's stock set by hand (acrobot 77877): inventory.manage, like the leltar.
  "src/inventory/stock-correction.controller.ts",
  // The order confirmation's legal texts (acrobot 77757): both routes behind settings.manage, like the mail templates.
  "src/webshop-legal/webshop-legal.controller.ts",
  // The UNAS import switch's state (T7, b7b882ec): read only, behind orders.view like the store points' UNAS health.
  "src/imports/unas/unas-import-health.controller.ts",
  // The Mediatar's video projects (mediatar-projektek-s1): every route behind mediatar.view, the list, one project, making and changing one.
  "src/mediatar/media-project.controller.ts",
  // The share links' log, read (mediatar-megosztas-naplo): mediatar.view and mediatar.share.
  "src/mediatar/media-share-log.controller.ts",
  // The Mediatar's tags (mediatar-ai-cimkezes): reading behind mediatar.view, writing and the paid run behind mediatar.tag too.
  "src/mediatar/tags/media-tag.controller.ts",
  // The Mediatar's share links (os-mediatar-menu): every route behind mediatar.view AND mediatar.share (OWNER and ADMIN): the address is the secret.
  "src/mediatar/media-share.controller.ts",
  // The Mediatar's upload (56d7a410): the status behind mediatar.view, the upload behind mediatar.view AND mediatar.upload.
  "src/mediatar/upload/media-upload.controller.ts",
  // The chunked video upload (3c51d89f): every route behind mediatar.view AND mediatar.upload.
  "src/mediatar/video-upload/media-video-upload.controller.ts",
  // The missing-picture cleanup (os-mediatar-eltunt-kepek PR 2): the dry run and the cleanup by its hash, mediatar.view, mediatar.tag and mediatar.share.
  "src/mediatar/missing/media-missing.controller.ts",
  // The erasure request (os-mediatar-eltunt-kepek PR 3b): mediatar.view, mediatar.tag and mediatar.share.
  "src/mediatar/erased/media-erasure.controller.ts",
  // The retention dry run, read back (t-20261205-dokumodell-torlo): read only, settings.manage.
  "src/documents/document-retention-summary.controller.ts",
  // The agents' keys (card c5a8e6d6, 2026-11-10): secret-making, behind users.manage.
  "src/tasks/service-token-admin.controller.ts",
  // The retired powerConsumption key's drop count, read back (kanban b9191d3a): read only, settings.manage. Removed with the key.
  "src/service-assets/legacy-power-consumption-count.controller.ts",
  "src/service-assets/service-assets.controller.ts",
  "src/operations-log/operations-log-entries.controller.ts",
  "src/operations-log/operations-report.controller.ts",
  "src/operations-log/operations-partner.controller.ts",
  "src/operations-log/operations-log.controller.ts",
  "src/worksheets/worksheets.controller.ts",
  // The carriers' status code observer (cards ef84489d, 17fe0cfd): it calls the carrier, behind orders.manage.
  "src/orders/webshop-orders/parcel-status-codes.controller.ts",
  // The saved MPL day closes and their handover lists (card 0588e52b): both routes behind orders.manage, the list names the recipients.
  "src/orders/webshop-orders/mpl-day-closes.controller.ts",
  /*
    A WEBSHOP-RENDELESEK TOBBI VEZERLOJE, 2026-12-14-tol (kartya 8ca2bd90; barracuda 71255, a #3467 review-jabol).

    Mert a felvetel elott, a main c568fbda fejen, ennek a fajlnak a mintajaval: 43/43, 3/3, 4/4, 1/1 utvonal, mind dekoratorral,
    tehat ma nem javit semmit. Amiert most kerul ide: a #3467-nel egy rontas, ami az uj MPL-zaras utvonalrol levette a jogot,
    ZOLD maradt, mert a mappabol csak a csomagallapot-kodok vezerloje allt itt. A rendeles-oldal a jog-szuksegessegben a
    legsurubb vezerlo (43 utvonal), es a kovetkezo ide kerulo utvonala ne csendben szulessen meg jog nelkul.
  */
  "src/orders/webshop-orders/webshop-orders.controller.ts",
  "src/orders/webshop-orders/webshop-mail-outbox.controller.ts",
  "src/orders/webshop-orders/webshop-order-shortages.controller.ts",
  "src/orders/webshop-orders/webshop-parcel-status-health.controller.ts",
  // The number of stuck webshop mails (acrobot 78759): inventory.view, unlike the list itself (settings.manage).
  "src/orders/webshop-orders/webshop-mail-outbox-health.controller.ts",
  // Card money without an order and the shop's order ids (acrobot 86741): both routes behind orders.view.
  "src/orders/webshop-orders/webshop-money-health.controller.ts",
  "src/suppliers/suppliers.controller.ts",
  // The digital loyalty card request (card e295215d): customers.manage.
  "src/loyalty-card/loyalty-card.controller.ts",
  /*
    A TERMEK-MODUL VEZERLOI, 2026-09-07-tol.

    Merve a felvetel elott: mind az otben az utvonalak szama MEGEGYEZIK a
    dekoratorok szamaval (1/1, 4/4, 2/2, 6/6, 2/2), tehat ez a bovites ma nem
    javit semmit -- a KOVETKEZO utvonalat vedi meg.

    Amiert epp most kerult ide: a szallitasi profil vegpontjairol magam irtam a
    PR torzsebe, hogy a jogosultsagi vedelem ATOLVASASON all, nem meresen. Egy
    megnevezett res, amin a funkcio kimegy, nem megjegyzes, hanem megallasi ok --
    es a repoban mar allt a mero, csak a fajl hianyzott a listajarol.
  */
  "src/products/product.controller.ts",
  "src/products/product-barcode.controller.ts",
  "src/products/product-extension.controller.ts",
  "src/products/product-shipping-profile.controller.ts",
  // The husbandry block of a live animal (V2.2, card d2fc06e7): products.view / products.manage.
  "src/products/product-husbandry.controller.ts",
  "src/products/catalog-options.controller.ts",
  // JEV product enrichment, read only (2026-10-02).
  "src/products/product-enrichment-review.controller.ts",
  // JEV catalogue queue (PD-013): read only, products.view.
  "src/products/product-enrichment-queue.controller.ts",
  // JEV runs with every fetch's reason (#2532): read only, products.view.
  "src/products/product-enrichment-runs.controller.ts",
  // Research knowledge base, source discovery (S2): knowledge.research.run.
  "src/knowledge-base/discovery/discovery-run.controller.ts",
  // Research knowledge base, claim extraction (S3): knowledge.research.run.
  "src/knowledge-base/extraction/extraction.controller.ts",
  // Research knowledge base, source screening (S4): knowledge.view / knowledge.manage.
  "src/knowledge-base/sources/source-screening.controller.ts",
  // Research knowledge base, overview (S4): knowledge.view.
  "src/knowledge-base/overview/knowledge-overview.controller.ts",
  // Research knowledge base, claim review (S4): knowledge.view / knowledge.manage.
  "src/knowledge-base/claims/claim-review.controller.ts",
  // Research knowledge base, claim store (S5): knowledge.view.
  "src/knowledge-base/claims/claim-store.controller.ts",
  // Research knowledge base, vocabulary (S5): knowledge.view / .manage / .approve.
  "src/knowledge-base/vocabulary/vocabulary.controller.ts",
  /*
    A HIBAJEGY-MODUL VEZERLOI, 2026-09-14-tol.

    Merve a felvetel elott: a `service-jobs.controller.ts`-ben 11 utvonal es 11
    dekorator all, a `service-job-documents.controller.ts`-ben 4 es 4 -- tehat
    ez a bovites ma sem javit semmit, a KOVETKEZO utvonalat vedi meg.

    Amiert epp most kerul ide: a jegy csatolmany-vegpontjai a jegy sajat
    lathatosagi szabalyat hasznaljak, es egy jog nelkul maradt uj vegpont ott a
    jegy LETEZESET szivarogtatna ki -- nem adatot, hanem azt, hogy van ilyen.
    Az a fajta res NEM hibazik, tehat csak mero talalja meg.
  */
  "src/service-jobs/service-jobs.controller.ts",
  "src/service-jobs/service-job-documents.controller.ts",
  /*
    AZ AKVARIUMOK-MODUL VEZERLOJE, 2026-09-24-tol (uj kontroller, murena).

    Nem "meg nem javit semmit" -- ez egy MOST epult vezerlo, mind a hat
    utvonala dekoratorral egyutt keszult (2 AQUARIUMS_VIEW, 4
    AQUARIUMS_MANAGE). A felvetel celja ugyanaz, mint a tobbi bejegyzese:
    hogy a KOVETKEZO ide kerulo utvonal ne csendben szulessen meg jog
    nelkul.
  */
  "src/aquariums/aquariums.controller.ts",
  // the aquarium's documents (t-20261204-dokumodell-tar, step 2): view to read, manage to write
  "src/aquariums/aquarium-documents.controller.ts",
  /*
    A VEZERLOPULT VEZERLOJE, 2026-10-01-tol: a testreszabhato pult elrendezes-
    es widget-vegpontjai. Mind az ot utvonal sajat dekoratorral all; a
    widgetenkenti jogot a szolgaltatas ellenorzi ujra.
  */
  "src/dashboard/dashboard.controller.ts",
  // The article images' public route (2026-10-26): one image by id, @Public.
  "src/content/article-image-public.controller.ts",
  // The content calendar (T5.5): the feed behind content.view (S1), the hand-entered events' writes behind content.manage (S2).
  "src/content/calendar/calendar-feed.controller.ts",
  // The content's results (T5.5 S8): read behind content.view, a week written behind content.manage.
  "src/content/results/content-results.controller.ts",
  "src/content/calendar/calendar-event.controller.ts",
  // The calendar's dependency template (S4): read behind content.view, written behind content.manage.
  "src/content/calendar/content-template.controller.ts",
  // Opening the calendar's content slots (S5): behind content.manage.
  "src/content/calendar/calendar-slots.controller.ts",
  // The calendar's gap signals and its one setting (S6): read behind content.view, the setting written behind content.manage.
  "src/content/calendar/calendar-gaps.controller.ts",
  // The projection queue's state (ca422e92, 2026-11-09): read-only numbers, behind inventory.view (#2340 review).
  "src/integrations/medusa/medusa-projection-status.controller.ts",
  // The attendance sheet (os-jelenleti-iv, S1): every route behind attendance.manage.
  "src/attendance/attendance.controller.ts",
  "src/attendance/attendance-employees.controller.ts",
  // Beszerzéstámogatás (beszerzes-s1): reads behind sourcing.view, writes behind sourcing.manage.
  "src/sourcing-requests/sourcing-requests.controller.ts",
  // The items' photos (beszerzes-kep): read behind sourcing.view, upload and remove behind sourcing.manage.
  "src/sourcing-requests/sourcing-item-photos.controller.ts",
  // The partner portal's overview (card 28f31715): read-only, behind service.view, as the lists it counts from.
  "src/partner-overview/partner-overview.controller.ts",
];

const ROUTE = new RegExp(
  String.raw`((?:^[ \t]*@[\w.]+\([^\n]*\)\n)*)` + // a route ELOTTI dekoratorok
    String.raw`^[ \t]*@(Get|Post|Patch|Put|Delete)\(([^\n]*)\)\n` +
    String.raw`((?:^[ \t]*@[^\n]*\n)*)`, // es a route UTANIAK
  "gm",
);

interface Route {
  file: string;
  name: string;
  guarded: boolean;
}

function routes(): Route[] {
  return CONTROLLERS.flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return [...source.matchAll(ROUTE)].map((match) => {
      const decorators = `${match[1] ?? ""}${match[4] ?? ""}`;
      return {
        file,
        name: `@${match[2]}(${(match[3] ?? "").trim()})`,
        guarded:
          decorators.includes("RequirePermissions") ||
          decorators.includes("@Public"),
      };
    });
  });
}

/**
 * A KONTROLL A KERESESRE, es ez az allitas tartja a masikat.
 *
 * Egy mintaillesztes, ami URES halmazt vet ossze egy szaballyal, ZOLDEN HAZUDIK:
 * nem talal szabalytalan utvonalat, mert nem talal utvonalat. Ha valaki atirja a
 * kontrollerek alakjat, ez a sor szol eloszor.
 */
it("megtalálja az útvonalakat, amiket vizsgálni akar", () => {
  const found = routes();
  assert.ok(
    found.length >= 30,
    `Csak ${found.length} útvonalat találtam a három kontrollerben; a minta valószínűleg elavult.`,
  );
  for (const file of CONTROLLERS) {
    assert.ok(
      found.some((route) => route.file === file),
      `${file}: egyetlen útvonalat sem találtam benne.`,
    );
  }
});

describe("jogosultsági dekorátor", () => {
  it("minden útvonalon ott van", () => {
    const unguarded = routes().filter((route) => !route.guarded);
    assert.deepEqual(
      unguarded.map((route) => `${route.file} ${route.name}`),
      [],
      "Ezek az útvonalak nem mondják meg, milyen jog kell hozzájuk.",
    );
  });
});
