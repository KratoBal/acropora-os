import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  NON_INVOICE_KIND_CODES,
  TotalsAccumulator,
  totalsOfRows,
  totalsScope,
} from "./billing-list-totals.js";

/**
 * A SZŰRT LISTA ÖSSZESÍTÉSE (Luca, 2026-12-04, kártya 3f5291c5). MI PIROSIT: ha az EUR és a HUF egy összegbe folyna; ha a sztornó (negatív
 * összeg) nem vonódna le; ha a hiányzó nettó nullának számítana, és a nettó összeg teljesnek látszana; ha a kis- és nagybetűs pénznem két
 * sorra esne; ha a HUF tizedessel, az EUR egészben jelenne meg; ha a sor nélküli pénznem üres sorként megjelenne.
 */
describe("a szűrt lista összesítése pénznemenként", () => {
  const row = (currency: string, gross: string | null, net: string | null) => ({
    currency,
    grossAmount: gross,
    netAmount: net,
  });

  it("a HUF és az EUR külön sor, ábécében, a pénznem tizedeseivel", () => {
    const totals = totalsOfRows([
      row("HUF", "1270", "1000"),
      row("EUR", "127.00", "100.00"),
      row("HUF", "635", "500"),
    ]);
    assert.deepEqual(totals, [
      {
        currency: "EUR",
        count: 1,
        grossAmount: "127.00",
        netAmount: "100.00",
        netIncomplete: false,
      },
      {
        currency: "HUF",
        count: 2,
        grossAmount: "1905",
        netAmount: "1500",
        netIncomplete: false,
      },
    ]);
  });

  it("a sztornó negatív összege levonódik: a számla és a sztornója együtt nulla", () => {
    const [huf] = totalsOfRows([
      row("HUF", "1270", "1000"),
      row("HUF", "-1270", "-1000"),
      row("HUF", "635", "500"),
    ]);
    assert.equal(huf!.grossAmount, "635");
    assert.equal(huf!.netAmount, "500");
    assert.equal(huf!.count, 3);
  });

  it("a hiányzó nettó nem nulla: a nettó összeg az ismert sorokból áll, és hiányosnak jelölt; ha egy sorban sincs, null", () => {
    const [mixed] = totalsOfRows([
      row("HUF", "1270", "1000"),
      row("HUF", "635", null),
    ]);
    assert.equal(mixed!.grossAmount, "1905");
    assert.equal(mixed!.netAmount, "1000");
    assert.equal(mixed!.netIncomplete, true);
    const [none] = totalsOfRows([row("HUF", "635", null)]);
    assert.equal(none!.netAmount, null);
    assert.equal(none!.netIncomplete, true);
  });

  it("a pénznem kis- és nagybetűvel egy sor", () => {
    const totals = totalsOfRows([
      row("huf", "100", "80"),
      row("HUF", "200", "160"),
    ]);
    assert.equal(totals.length, 1);
    assert.equal(totals[0]!.currency, "HUF");
    assert.equal(totals[0]!.grossAmount, "300");
  });

  it("üres bemenetre üres lista, nem nullás sor", () => {
    assert.deepEqual(totalsOfRows([]), []);
  });

  it("az adatbázis-összesítés és a sorok összeadása ugyanabba a pénznem-sorba fut, a darabszámmal és a nettó-hiánnyal", () => {
    const totals = new TotalsAccumulator()
      .addAggregate({
        currency: "HUF",
        count: 3,
        netKnownCount: 3,
        gross: new Prisma.Decimal("3810"),
        net: new Prisma.Decimal("3000"),
      })
      .addRows([row("HUF", "100", null)])
      .result();
    assert.deepEqual(totals, [
      {
        currency: "HUF",
        count: 4,
        grossAmount: "3910",
        netAmount: "3000",
        netIncomplete: true,
      },
    ]);
    // egy üres összesítés (0 sor) nem hoz létre sort
    assert.deepEqual(
      new TotalsAccumulator()
        .addAggregate({
          currency: "EUR",
          count: 0,
          netKnownCount: 0,
          gross: null,
          net: null,
        })
        .result(),
      [],
    );
  });
});

/**
 * MI KERÜL AZ ÖSSZESÍTÉSBE (acrobot mérése élesen, 2026-12-04: a „D” díjbekérő és az „ES” előlegszámla ugyanazzal az összeggel áll a feedben).
 * MI PIROSIT: ha a díjbekérő vagy a szállítólevél az összegbe kerülne (duplán számolna az előlegszámlával); ha a vázlat az összegbe kerülne; ha
 * a kifejezetten kért típus vagy állapot mellett is kimaradna (egy „Díjbekérő” szűrő összege üres lenne); ha a szabály a két ágon (az
 * adatbázis-szűrő és a kész sor) mást jelentene.
 */
describe("mi kerül az összesítésbe", () => {
  it("a díjbekérő és a szállítólevél fajta-kódja a Számlázz.hu-bizonylatok közül a D és az SL", () => {
    assert.deepEqual([...NON_INVOICE_KIND_CODES].sort(), ["D", "SL"]);
  });

  it("szűrő nélkül csak a kiállított számla számít: a díjbekérő, a szállítólevél és a vázlat nem", () => {
    const scope = totalsScope({});
    const item = (status: string, documentType: string) =>
      ({
        status,
        documentType,
      }) as never;
    assert.equal(scope.includesItem(item("ISSUED", "INVOICE")), true);
    assert.equal(scope.includesItem(item("ISSUED", "ADVANCE_INVOICE")), true);
    assert.equal(scope.includesItem(item("ISSUED", "FINAL_INVOICE")), true);
    assert.equal(scope.includesItem(item("ISSUED", "PROFORMA")), false);
    assert.equal(scope.includesItem(item("ISSUED", "DELIVERY_NOTE")), false);
    assert.equal(scope.includesItem(item("DRAFT", "INVOICE")), false);
    assert.equal(scope.includesItem(item("ISSUING", "INVOICE")), false);
  });

  it("a kifejezetten kért típus vagy állapot mellett az a halmaz a kérdés: a díjbekérő-szűrő összege nem üres", () => {
    const proforma = totalsScope({ documentType: "PROFORMA" });
    assert.equal(
      proforma.includesItem({
        status: "ISSUED",
        documentType: "PROFORMA",
      } as never),
      true,
    );
    // a típus megnevezése az állapotot nem oldja fel: a vázlat továbbra sem számít
    assert.equal(
      proforma.includesItem({
        status: "DRAFT",
        documentType: "PROFORMA",
      } as never),
      false,
    );
    const drafts = totalsScope({ status: "DRAFT" });
    assert.equal(
      drafts.includesItem({
        status: "DRAFT",
        documentType: "INVOICE",
      } as never),
      true,
    );
    assert.equal(
      drafts.includesItem({
        status: "DRAFT",
        documentType: "PROFORMA",
      } as never),
      false,
    );
  });

  it("az adatbázis-szűrők ugyanezt mondják: a saját és a külső ág típus-kizárása csak szűrő nélkül áll", () => {
    const open = totalsScope({});
    assert.deepEqual(open.own.AND[0], { status: "ISSUED" });
    assert.deepEqual(open.own.AND[1], {
      documentType: { notIn: ["PROFORMA", "DELIVERY_NOTE"] },
    });
    assert.ok("NOT" in open.external);
    const named = totalsScope({ documentType: "PROFORMA", status: "DRAFT" });
    assert.deepEqual(named.own.AND, [{}, {}]);
    assert.deepEqual(named.external, {});
  });

  it("a bejövő díjbekérő kimarad, hacsak a fajta-szűrő nem kéri", () => {
    const scope = totalsScope({});
    assert.equal(scope.includesIncomingKind("SZ", undefined), true);
    assert.equal(scope.includesIncomingKind("D", undefined), false);
    assert.equal(scope.includesIncomingKind("d", undefined), false);
    assert.equal(scope.includesIncomingKind("SL", undefined), false);
    assert.equal(scope.includesIncomingKind("D", "D"), true);
  });
});
