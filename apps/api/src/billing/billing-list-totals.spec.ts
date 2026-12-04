import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { TotalsAccumulator, totalsOfRows } from "./billing-list-totals.js";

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
