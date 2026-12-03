import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  bekapcsoltFajtak,
  fajtaKinalat,
  karbantartasCime,
} from "./karbantartas-inditas";
import { ujJegyTorzse, type UjJegyAllapot } from "./uj-jegy-torzs";

const MOST = new Date("2026-12-01T08:00:00.000Z");

describe("a karbantartás fajtája az eszköz gyakoriságaiból (kártya 9b2232d4)", () => {
  it("egy bekapcsolt fajta: csak az választható, és az a javaslat", () => {
    assert.deepEqual(fajtaKinalat({ generalIntervalMonths: 12 }, MOST), {
      valaszthato: ["GENERAL"],
      javasolt: "GENERAL",
    });
  });

  /**
   * KÉT BEKAPCSOLT FAJTÁNÁL A LEGSÜRGŐSEBB A JAVASLAT, nem a lista első eleme: a megelőző itt csak 2027 januárjában esedékes, az
   * általános még nem volt elvégezve, tehát azonnal. Egy sorrend szerinti választás a megelőzőt adná.
   */
  it("két bekapcsolt fajta: mindkettő választható, a legsürgősebb a javaslat", () => {
    assert.deepEqual(
      fajtaKinalat(
        {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: "2026-12-01T07:00:00.000Z",
          generalIntervalMonths: 12,
        },
        MOST,
      ),
      { valaszthato: ["PREVENTIVE", "GENERAL"], javasolt: "GENERAL" },
    );
  });

  it("két bekapcsolt fajta, a megelőző a sürgősebb: az a javaslat", () => {
    assert.equal(
      fajtaKinalat(
        {
          preventiveIntervalMonths: 1,
          preventiveLastDoneAt: "2026-10-15T00:00:00.000Z",
          generalIntervalMonths: 12,
          generalLastDoneAt: "2026-06-01T00:00:00.000Z",
        },
        MOST,
      ).javasolt,
      "PREVENTIVE",
    );
  });

  it("döntetlennél (egyik sem volt még elvégezve) a megelőző a javaslat, mint a weben", () => {
    assert.equal(
      fajtaKinalat(
        { preventiveIntervalMonths: 1, generalIntervalMonths: 12 },
        MOST,
      ).javasolt,
      "PREVENTIVE",
    );
  });

  it("egyik sincs bekapcsolva (vagy csak a listasor van meg): mindkettő választható, javaslat nélkül", () => {
    assert.deepEqual(fajtaKinalat({}, MOST), {
      valaszthato: ["PREVENTIVE", "GENERAL"],
      javasolt: null,
    });
  });

  it("az esedékesség a hó végére igazít (január 31. + 1 hónap = február 28.)", () => {
    const [sor] = bekapcsoltFajtak(
      {
        preventiveIntervalMonths: 1,
        preventiveLastDoneAt: "2027-01-31T00:00:00.000Z",
      },
      MOST,
    );
    assert.equal(sor?.esedekes.toISOString(), "2027-02-28T00:00:00.000Z");
  });

  it("az előtöltött cím a webes alak", () => {
    assert.equal(
      karbantartasCime("PREVENTIVE", "Fehérjefölöző"),
      "Megelőző karbantartás: Fehérjefölöző",
    );
  });
});

const ALAP: UjJegyAllapot = {
  cim: "Megelőző karbantartás: Fehérjefölöző",
  leiras: "",
  originAssetId: "asset-1",
  customerId: null,
  departmentId: null,
  assetIds: [],
  userId: "user-1",
  openedAt: "2026-12-01T08:00:00.000Z",
};

describe("a karbantartási lap törzse a gép elől", () => {
  it("a lap fajtája és a karbantartás fajtája is felmegy", () => {
    const eredmeny = ujJegyTorzse({
      ...ALAP,
      karbantartas: { fajta: "PREVENTIVE" },
    });
    assert.equal(eredmeny.ok, true);
    if (!eredmeny.ok) return;
    assert.deepEqual(eredmeny.payload, {
      title: "Megelőző karbantartás: Fehérjefölöző",
      originAssetId: "asset-1",
      kind: "MAINTENANCE",
      maintenanceKind: "PREVENTIVE",
    });
  });

  /** A MÁSIK IRÁNY: enélkül egy mindig karbantartást küldő változat is zöld lenne. */
  it("a hibajegy törzse változatlan: se `kind`, se `maintenanceKind`", () => {
    const eredmeny = ujJegyTorzse(ALAP);
    assert.equal(eredmeny.ok, true);
    if (!eredmeny.ok) return;
    assert.deepEqual(eredmeny.payload, {
      title: "Megelőző karbantartás: Fehérjefölöző",
      originAssetId: "asset-1",
    });
  });

  it("fajta nélkül a karbantartási lap nem nyílik", () => {
    assert.deepEqual(ujJegyTorzse({ ...ALAP, karbantartas: { fajta: null } }), {
      ok: false,
      hiba: "Válaszd ki a karbantartás fajtáját.",
    });
  });
});

/**
 * A BEKÖTÉS FORRÁS SZINTEN: az `apps/mobile` alatt nincs komponens-teszt eszköz (lásd a `new-service-job-screen.spec.ts` fejlécét), tehát
 * a hívás ALAKJÁRA mérünk. A teszt a `test-dist` alól fut, ezért lép ki hármat a csomag gyökeréig.
 */
const olvas = (...ut: string[]) => {
  const fajl = join(__dirname, "..", "..", "..", "src", "app", ...ut);
  try {
    return readFileSync(fajl, "utf8");
  } catch {
    throw new Error(
      `Nem tudtam elolvasni: ${fajl}. Ez a KERESÉS hibája, nem a lefedettségé.`,
    );
  }
};

describe("a Karbantartás indítása bekötése", () => {
  const eszkozLap = olvas("assets", "[id].tsx");
  const ujLap = olvas("service-jobs", "new.tsx");

  it("POZITÍV KONTROLL: mindkét képernyő olvasható és nem üres", () => {
    assert.ok(eszkozLap.length > 2000);
    assert.ok(ujLap.length > 2000);
  });

  it("az eszköz lapja a karbantartási fajtával nyitja az új lapot, a jegy-nyitási jog mögött", () => {
    assert.match(
      eszkozLap,
      /\{capabilities\?\.serviceJobsManage \? \(\s*<AssetLink\s*label="Karbantartás indítása"/,
    );
    assert.match(
      eszkozLap,
      /params: \{ assetId: asset\.id, kind: "MAINTENANCE" \}/,
    );
  });

  it("az új lap a karbantartás fajtáját a törzsbe adja, és a fajtát kérő paramétert olvassa", () => {
    assert.match(ujLap, /kindParam === "MAINTENANCE"/);
    assert.match(
      ujLap,
      /\.\.\.\(karbantartas \? \{ karbantartas: \{ fajta \} \} : \{\}\)/,
    );
  });
});
