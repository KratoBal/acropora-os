import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describeMedusaFailure,
  EXTERNAL_ID_LOOKUP_LIMIT,
  COLLECTION_LIST_LIMIT,
  COLLECTION_LIST_MAX_PAGES,
  HttpMedusaAdminClient,
  MedusaAdminHttpError,
  medusaFailureField,
  type MedusaFileUpload,
} from "./medusa-admin.client.js";

/**
 * A KÉRÉS ALAKJA mérve, mert a döntés csak annyit érhet, amennyit a kérés
 * visszahoz.
 *
 * Ezt a szolgáltatás tesztje nem foghatja meg: ott a találatok listája már
 * készen érkezik. A csonkolás a kliensben történne, tehát itt kell mérni.
 */

function clientReturning(rows: { id: string; deleted_at: string | null }[]) {
  const urls: string[] = [];
  /**
   * A hamisítvány BETARTJA a kért limitet, mert különben a teszt akkor is zöld
   * lenne, ha a kliens kettőt kérne: a csonkolás a kiszolgálón történik, és egy
   * hamisítvány, ami mindent visszaad, épp a mért hibát fedné el.
   */
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    const limit = Number(
      new URL(String(url)).searchParams.get("limit") ?? rows.length,
    );
    return {
      ok: true,
      json: async () => ({ products: rows.slice(0, limit) }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return {
    urls,
    client: new HttpMedusaAdminClient(
      { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" },
      fetchImpl,
    ),
  };
}

describe("HttpMedusaAdminClient.findByExternalId", () => {
  /**
   * Három találat, kettő élő. Egy szűk limit ezek közül TETSZŐLEGES kettőt
   * adna vissza, mert a lista nem rendez - és akkor a hívó egy csonkolt
   * halmazon döntene, ami épp az ambiguous esetet fedné el.
   */
  it("brings back every match, not an arbitrary two of them", async () => {
    const { client, urls } = clientReturning([
      { id: "prod_egy", deleted_at: null },
      { id: "prod_ketto", deleted_at: null },
      { id: "prod_torolt", deleted_at: "2026-08-01T00:00:00.000Z" },
    ]);

    const result = await client.findByExternalId("os-1");

    assert.equal(result.rows.length, 3, "mindhárom találat jöjjön vissza");
    assert.equal(result.truncated, false);
    assert.match(urls[0]!, /limit=50/, "a limit tág, nem kettő");
    assert.match(urls[0]!, /with_deleted=true/);
    assert.match(urls[0]!, /external_id=os-1/);
  });

  /**
   * És ha mégis kimeríti a limitet: azt KÜLÖN jelezzük. A néma csonkolás
   * ugyanaz a hiba másképp - a hívó magabiztosan döntene egy részhalmazon.
   */
  it("says so when the answer fills the limit", async () => {
    const rows = Array.from({ length: EXTERNAL_ID_LOOKUP_LIMIT }, (_, i) => ({
      id: `prod_${i}`,
      deleted_at: null,
    }));
    const { client } = clientReturning(rows);

    const result = await client.findByExternalId("os-1");

    assert.equal(result.truncated, true);
  });
});

/**
 * A VÁLTOZAT-KERESÉS KÉRÉSE, ugyanazzal az indokkal, mint a termék-keresésé.
 *
 * A törlés puha, és az alapértelmezett szűrő kizárja a törölteket. Enélkül egy
 * eltemetett változat cikkszáma láthatatlan, a hívó pedig a „nincs ilyen" és
 * az „el van temetve" esetet nem tudja szétválasztani - holott a kettő MÁS
 * teendő, és Balázs döntése óta az egyikük megállás.
 *
 * Ezt a szolgáltatás tesztje nem foghatja meg: ott a sorok már készen
 * érkeznek, és egy hamisítvány örömmel visszaad törölt sorokat akkor is, ha a
 * valódi kérés sosem kérte őket.
 */
describe("HttpMedusaAdminClient.listProductVariants", () => {
  it("a handle-lista rendezve lapoz (order=id), a megadott offsettel (SEO P0 PR 7d)", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ products: [], count: 0 }),
      };
    }) as unknown as typeof fetch;
    const client = new HttpMedusaAdminClient(
      { baseUrl: "http://medusa.teszt", apiKey: "kulcs" },
      fetchImpl,
    );

    await client.listProductHandles(400, 200);

    const kert = new URL(urls[0]!).searchParams;
    assert.equal(kert.get("order"), "id");
    assert.equal(kert.get("offset"), "400");
    assert.equal(kert.get("limit"), "200");
    assert.equal(kert.get("fields"), "id,handle");
  });

  it("a törölteket is kéri, és a törlés bélyegét is lekéri", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => ({ variants: [] }),
      };
    }) as unknown as typeof fetch;
    const client = new HttpMedusaAdminClient(
      { baseUrl: "http://medusa.teszt", apiKey: "kulcs" },
      fetchImpl,
    );

    await client.listProductVariants("prod_1");

    assert.match(urls[0]!, /with_deleted=true/);
    /**
     * A `fields` nélkül a bélyeg nem jönne meg, és a hívó minden sort élőnek
     * látna - vagyis a `with_deleted` önmagában CSENDBEN rosszabb lenne a
     * mainál: több sort hozna, és mind élőnek látszana.
     */
    assert.match(urls[0]!, /deleted_at/);
  });
});

/**
 * A FELTOLTES KERES-ALAKJA, ES NEM AZ, HOGY "MUKODIK".
 *
 * MIERT EZ A HAT ALLITAS: a multipart hiba NEMA. Ha a `content-type` rossz, a
 * keres MEGERKEZIK, a bolt `multer` retege nem talal benne fajlt, es a hiba ugy
 * nez ki, mintha a kepfajllal lenne baj. Egy allitas, ami csak a visszakapott
 * URL-t nezi, egy HAMISITVANY mellett akkor is zold, ha a valodi bolt
 * elutasitana -- ezert a KERES alakjat merjuk, nem a valaszt.
 *
 * Ugyanez a hiba mar megharapott minket a mobil kliensben: ott is minden torzsre
 * `application/json` ment.
 */
function uploadClient(valasz: {
  ok?: boolean;
  status?: number;
  body?: unknown;
  szoveg?: string;
}) {
  const keresek: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    keresek.push({ url: String(url), init });
    return {
      ok: valasz.ok ?? true,
      status: valasz.status ?? 200,
      json: async () => valasz.body ?? { files: [] },
      text: async () => valasz.szoveg ?? "",
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return {
    keresek,
    client: new HttpMedusaAdminClient(
      { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" },
      fetchImpl,
    ),
  };
}

const KEP: MedusaFileUpload = {
  filename: "korall.jpg",
  content: Buffer.from("kép-bájtok"),
  contentType: "image/jpeg",
};

describe("HttpMedusaAdminClient.uploadFile", () => {
  it("a boltnak a fajl-kulcsot ES az URL-t adja vissza", async () => {
    const { client } = uploadClient({
      body: {
        files: [{ id: "1787744818-korall.jpg", url: "https://bolt/x.jpg" }],
      },
    });

    const eredmeny = await client.uploadFile(KEP);

    assert.deepEqual(eredmeny, {
      id: "1787744818-korall.jpg",
      url: "https://bolt/x.jpg",
    });
  });

  /**
   * A LEGFONTOSABB ALLITAS, ES A LEGKONNYEBB KIHAGYNI.
   *
   * A kliens kozos `headers()` metodusa MINDEN keresre `application/json`-t
   * tesz. Ha a feltoltes azon az uton menne, ez a fejlec rairodna a multipart
   * torzsre, es a `FormData` sajat hatarolo-erteke sosem allna be.
   */
  it("NEM ir sajat content-type fejlecet a multipart torzsre", async () => {
    const { client, keresek } = uploadClient({
      body: { files: [{ id: "kulcs", url: "https://bolt/x.jpg" }] },
    });

    await client.uploadFile(KEP);

    const fejlecek = keresek[0]?.init.headers as Record<string, string>;
    assert.ok(fejlecek, "nem ment ki keres");
    assert.deepEqual(
      Object.keys(fejlecek),
      ["authorization"],
      "a multipart torzson CSAK a hitelesito fejlec allhat",
    );
  });

  /**
   * ES A HATAROLO-ERTEK TENYLEGES MEGLETE, nem csak a fejlec hianya.
   *
   * A ketto nem ugyanaz: a fejlec hianya a MI oldalunk dontese, a hatarolo-ertek
   * viszont a `FormData`-e. Ha valaki a torzset egy nyers stringre cserelne, az
   * elso allitas ZOLD maradna, es a bolt megsem talalna fajlt a keresben.
   */
  it("a torzs valodi multipart, hatarolo-ertekkel", async () => {
    const { client, keresek } = uploadClient({
      body: { files: [{ id: "kulcs", url: "https://bolt/x.jpg" }] },
    });

    await client.uploadFile(KEP);

    const torzs = keresek[0]?.init.body;
    assert.ok(torzs instanceof FormData, "a torzs nem FormData");
    /**
     * SZANDEKOSAN NEM a `files` mezore kerdez: azt a KOVETKEZO allitas meri.
     * Ha ez a sor a mezonevet is nezne, egy elgepelt mezonev KET allitast
     * dontene pirosra, es a diagnozis nem mondana meg, melyik romlott el.
     */
    const elso = [...torzs.values()][0];
    assert.ok(elso instanceof Blob, "a torzsben nem fajl all");
    assert.equal(
      new Request("https://példa.invalid", {
        method: "POST",
        body: torzs,
      }).headers
        .get("content-type")
        ?.startsWith("multipart/form-data; boundary="),
      true,
    );
  });

  /**
   * A MEZONEV A BOLT OLDALAROL KOTOTT: a vegpont `upload.array("files")`
   * alakban olvas, es ures listanal `No files were uploaded` hibat dob. Egy
   * egyes szamu mezonev tehat nem elgepeles, hanem URES feltoltes lenne.
   */
  it("a mezo neve `files`, tobbes szamban", async () => {
    const { client, keresek } = uploadClient({
      body: { files: [{ id: "kulcs", url: "https://bolt/x.jpg" }] },
    });

    await client.uploadFile(KEP);

    const torzs = keresek[0]?.init.body as FormData;
    assert.deepEqual([...torzs.keys()], ["files"]);
  });

  /**
   * ES A KET ALLITAS, AMI A NEMA VALASZT FOGJA MEG.
   *
   * Egy hianyzo URL kesobb, a termek kep-mezojeben jelenne meg -- ott mar semmi
   * nem mondana meg, hogy a feltoltes volt hianyos.
   */
  it("hibat dob, ha a valasz nem hoz URL-t", async () => {
    const { client } = uploadClient({ body: { files: [{ id: "kulcs" }] } });

    await assert.rejects(() => client.uploadFile(KEP), /nem hozott azonosítót/);
  });

  it("hibat dob, ha a valasz URES fajl-listat hoz", async () => {
    const { client } = uploadClient({ body: { files: [] } });

    await assert.rejects(() => client.uploadFile(KEP), /nem hozott azonosítót/);
  });
});

/**
 * A MEZŐ NEVE ÁTMEGY, A VÁLASZ TÖBBI RÉSZE NEM.
 *
 * Mérve 2026-09-04: huszonegy cikkszámból tizenkilenc elakadt HTTP 400-zal, és
 * a naplóban ennyi állt: „a Medusa HTTP 400 választ adott". Az ok sehol. Ezek
 * az állítások arra állnak, hogy a MEZŐ eljut a naplóig -- és hogy semmi más
 * nem jut el vele.
 */
describe("a Medusa hibaüzenete megnevezi a mezőt", () => {
  const VALODI =
    '{"type":"invalid_data","message":"Invalid request: Field \'variants, 0, prices\' is required"}';

  it("a MÉRT alakból kiemeli a mező-útvonalat", () => {
    /*
      A pelda a kliens sajat megjegyzesebol jon, a stage-en 2026-08-25-en merve.
      MI PIROSIT: a mai kod. Az csak a statuszkodot adja vissza, mezot nem --
      ez az allitas EPP AZT meri, ami ma hianyzik.
    */
    assert.equal(medusaFailureField(VALODI), "variants, 0, prices");
  });

  it("a leírásba is bekerül, a státusz MELLÉ", () => {
    assert.equal(
      describeMedusaFailure(new MedusaAdminHttpError(400, VALODI)),
      "a Medusa HTTP 400 választ adott (a hibás mező: variants, 0, prices)",
    );
  });

  it("a válasz TÖBBI része NEM kerül bele", () => {
    /*
      EZ A VEDELEM, es nem a mezo kiemelese. A `describeMedusaFailure` a
      jelentesbe es a parancssori kimenetre kerul, es onnantol nem tudjuk, ki
      olvassa. Amit atengedunk, az egy mezo-UTVONAL, nem ertek.
    */
    const kimenet = describeMedusaFailure(
      new MedusaAdminHttpError(400, VALODI),
    );
    assert.equal(kimenet.includes("invalid_data"), false);
    assert.equal(kimenet.includes("Invalid request"), false);
    assert.equal(kimenet.includes("is required"), false);
  });

  it("egy VISSZHANGZOTT ÉRTÉK nem tud átcsúszni a mezőn", () => {
    /*
      A MEGENGEDO LISTA ITT MERHETO. A karakterkeszlet nem enged idezojelet,
      kapcsos zarojelet, egyenlosegjelet -- tehat ha a Medusa valaha
      visszhangozna egy ERTEKET a `Field '...'` alakban, az nem illeszkedne.

      MI PIROSIT: a minta kiszelesitese barmilyen karakterre (peldaul `[^']+`).
    */
    const gyanus =
      '{"message":"Invalid request: Field \'apiKey=sk_test_titok123\' is required"}';
    assert.equal(medusaFailureField(gyanus), null);
  });

  it("ismeretlen alaknál a MAI viselkedés marad: csak a státusz", () => {
    /*
      NEM probalunk "valamit" kiirni. Egy uj Medusa-verzio uj hibaalakot hozhat,
      es akkor ez a fuggveny annyit mond, hogy nem ismerte fel -- ez HANGOS, es
      jobb, mint egy felig felismert szoveg.
    */
    assert.equal(medusaFailureField('{"message":"Unauthorized"}'), null);
    assert.equal(
      describeMedusaFailure(
        new MedusaAdminHttpError(401, '{"message":"Unauthorized"}'),
      ),
      "a Medusa HTTP 401 választ adott",
    );
  });

  it("a NEM HTTP hiba üzenete változatlanul megmarad", () => {
    /*
      ISMERT POZITIV KONTROLL: a fenti allitasok akkor is teljesulnenek, ha a
      fuggveny MINDENT elnyelne. Ez az ag azt meri, hogy a futtatokornyezet
      hibaja (idotullepes, nevfeloldas) tovabbra is atmegy -- az nem a Medusa
      valaszabol jon, tehat nem visszhangozhat semmit.
    */
    assert.equal(
      describeMedusaFailure(new Error("fetch failed: ETIMEDOUT")),
      "fetch failed: ETIMEDOUT",
    );
  });
});

/**
 * A MASODIK FELISMERT ALAK: A HANDLE ELUTASITASA.
 *
 * Merve 2026-09-04 a telepitett 2.19.0 forrasan: a termek `handle` mezojenek
 * SAJAT ellenorzese van, sajat uzenettel -- a `Field '...'` mintara NEM
 * illeszkedik. Epp ez a hibaosztaly allitja meg ma a migraciot: az 1813
 * SefUrl-bol 1799-et a NAGYBETU miatt utasitana el a Medusa.
 */
describe("a handle elutasítása is megnevezi a mezőt, de az ÉRTÉKET nem", () => {
  const HANDLE_HIBA =
    '{"type":"invalid_data","message":"Invalid product handle \'Aqua-Illumination-Prime-HD-LED-panel\'. It must contain URL safe characters"}';

  it("felismeri az alakot, és `handle`-t mond", () => {
    /*
      MI PIROSIT: a mai kod. Az csak a `Field '...'` alakot ismeri, tehat erre
      `null`-t ad, es a naplo csak a statuszkodot mutatna -- pontosan az az
      allapot, ami ma megallitja a migraciot.
    */
    assert.equal(medusaFailureField(HANDLE_HIBA), "handle");
  });

  it("a KONKRET CIM nem kerul a kimenetre", () => {
    /*
      EZ A VEDELEM, ES SZERKEZETI, NEM SZURESI. A mezonevet a lista MAGA ADJA;
      az uzenetben allo erteket nem is olvassuk ki. Egy kiemeles-plusz-szures
      alak ugyanezt igerne, de akkor a vedelem egy mintan mulna.

      MI PIROSIT: ha valaki a nevesitett alakot is kiemelesse alakitja.
    */
    const kimenet = describeMedusaFailure(
      new MedusaAdminHttpError(400, HANDLE_HIBA),
    );
    assert.equal(
      kimenet,
      "a Medusa HTTP 400 választ adott (a hibás mező: handle)",
    );
    assert.equal(kimenet.includes("Aqua-Illumination"), false);
    assert.equal(kimenet.includes("URL safe"), false);
  });

  it("a `Field '...'` alak TOVABBRA IS elsobbseget elvez", () => {
    /*
      ISMERT POZITIV KONTROLL: a masodik lista nem takarhatja el az elsot. Ha
      egy valasz mindkettot hordozna, a pontosabb (mezo-UTVONALAT ado) alak kell.
    */
    const mindketto =
      "{\"message\":\"Invalid request: Field 'variants, 0, prices' is required. Invalid product handle 'x'.\"}";
    assert.equal(medusaFailureField(mindketto), "variants, 0, prices");
  });

  it("egy MASIK entitas handle-hibaja NEM illeszkedik", () => {
    /*
      CSAK AMIT MERTUNK. A kategoria es a gyujtemeny handle-je mas uton megy, es
      amig azt nem neztuk meg, ide sem kerul -- egy "biztos ez is olyan"
      bejegyzes pontosan az a fajta bovites, ami ellen a megengedo lista szol.
    */
    assert.equal(
      medusaFailureField(
        '{"message":"Invalid category handle \'valami\'. It must contain URL safe characters"}',
      ),
      null,
    );
  });
});

/**
 * A RENDELES-LEHIVAS KERESENEK ALAKJA.
 *
 * Ugyanaz az indok, mint a kulso azonositos keresesnel: a szolgaltatas tesztje
 * ezt nem foghatja meg, mert ott a sorok mar keszen erkeznek. A novekmenyes
 * szures es a csonkolas-jelzes a KLIENSBEN tortenik, tehat itt kell merni.
 */
function orderClientReturning(rows: { id: string; created_at: string }[]) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => {
    urls.push(String(url));
    const limit = Number(
      new URL(String(url)).searchParams.get("limit") ?? rows.length,
    );
    return {
      ok: true,
      json: async () => ({ orders: rows.slice(0, limit) }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return {
    urls,
    client: new HttpMedusaAdminClient(
      { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" },
      fetchImpl,
    ),
  };
}

describe("HttpMedusaAdminClient.orderOverview", () => {
  // card 52fe30b1: an older shop refuses a query it does not know, so the list must go without the key
  it("names the order only when it is asked for one", async () => {
    const { client, urls } = orderClientReturning([]);
    await client.orderOverview({ limit: 1, offset: 0, orderId: "order_38" });
    await client.orderOverview({ limit: 100, offset: 200 });
    assert.deepEqual(
      urls.map((url) => new URL(url).search),
      ["?limit=1&offset=0&order_id=order_38", "?limit=100&offset=200"],
    );
  });

  it("asks for the current ones, for several by id, and for the ones handed over (card 5f3248f4)", async () => {
    const { client, urls } = orderClientReturning([]);
    await client.orderOverview({ limit: 100, offset: 0, view: "current" });
    await client.orderOverview({
      limit: 100,
      offset: 0,
      orderIds: ["order_1", "order_2"],
    });
    await client.handedOverOrders({ limit: 5000, offset: 0 });
    assert.deepEqual(
      urls.map((url) => {
        const { pathname, searchParams } = new URL(url);
        return [pathname, Object.fromEntries(searchParams)];
      }),
      [
        [
          "/admin/order-overview",
          { limit: "100", offset: "0", view: "current" },
        ],
        [
          "/admin/order-overview",
          { limit: "100", offset: "0", order_ids: "order_1,order_2" },
        ],
        ["/admin/order-overview/handed-over", { limit: "5000", offset: "0" }],
      ],
    );
  });
});

describe("HttpMedusaAdminClient.listOrders", () => {
  it("az elso futasban idoszuro NELKUL kerdez, de rendezve", async () => {
    const { client, urls } = orderClientReturning([
      { id: "order_egy", created_at: "2026-09-22T08:00:00.000Z" },
    ]);

    const eredmeny = await client.listOrders(null);

    assert.equal(eredmeny.rows.length, 1);
    assert.equal(eredmeny.truncated, false);
    /**
     * AZ ELSO ALAKOM ITT A PUSZTA `created_at` SZORA TILTOTT, ES SOSEM TUDOTT
     * VOLNA TELJESULNI: ugyanaz a szo all a `fields` listaban es a rendezesben
     * is. Tul tag minta, ami a KODOT vadolta volna a sajat hibam helyett --
     * szerencsere hangosan bukott, nem csendben. A tiltas az OPERATORRA szol,
     * mert a szures azon mulik, nem a mezo emlitesen.
     */
    assert.doesNotMatch(
      urls[0]!,
      /%24gte?%5D=/,
      "ido nelkul ne szurjon idore: az elso futas MINDENT lat, ameddig a hatar engedi",
    );
    assert.match(
      urls[0]!,
      /created_at/,
      "KONTROLL: a mezo maga ATTOL meg ott van",
    );
    assert.match(urls[0]!, /order=created_at/, "a rendezes nem elhagyhato");
  });

  /**
   * A SZIGORU NAGYOBB A LENYEG, NEM AZ, HOGY VAN SZURO.
   *
   * Egy `$gte` alakra ez az allitas is zold lenne, ha csak a `created_at` szo
   * meglétét nezne -- ezert a mintaba BELE van irva a `$gt` operator, es a
   * lenti allitas kulon kizarja a `$gte` alakot.
   */
  it("a kovetkezo futasban SZIGORUAN a legutobbi utan kerdez", async () => {
    const { client, urls } = orderClientReturning([]);

    await client.listOrders("2026-09-22T08:00:00.000Z");

    assert.match(urls[0]!, /created_at%5B%24gt%5D=/, "a `$gt` operator kell");
    assert.doesNotMatch(
      urls[0]!,
      /%24gte/,
      "a `$gte` ugyanazt a rendelest minden korben visszahozna",
    );
  });

  it("a hatar kimeritese CSONKOLASKENT jelenik meg, nem csendben", async () => {
    const sok = Array.from({ length: 250 }, (_, i) => ({
      id: `order_${i}`,
      created_at: "2026-09-22T08:00:00.000Z",
    }));
    const { client } = orderClientReturning(sok);

    const eredmeny = await client.listOrders(null);

    assert.equal(eredmeny.rows.length, 200, "a kiszolgalo betartja a limitet");
    assert.equal(
      eredmeny.truncated,
      true,
      "a hivonak tudnia kell, hogy lehet tobb",
    );
  });

  /**
   * KONTROLL a csonkolas-jelzesre: a hatar ALATT ne alljon igazra. Enelkul egy
   * `truncated: true` konstans is atmenne a fenti alliteson.
   */
  it("KONTROLL: a hatar alatt NEM jelez csonkolast", async () => {
    const { client } = orderClientReturning([
      { id: "order_egy", created_at: "2026-09-22T08:00:00.000Z" },
      { id: "order_ketto", created_at: "2026-09-22T08:01:00.000Z" },
    ]);

    const eredmeny = await client.listOrders(null);

    assert.equal(eredmeny.rows.length, 2);
    assert.equal(eredmeny.truncated, false);
  });
});

/**
 * A TÖRZS VALÓDI FETCH-CSEL, VALÓDI SZERVERIG (stage, 2026-10-05, acrobot
 * 26450). Az OS státuszváltása a webshoptól „Field 'status' is required”
 * választ kapott: a kliens két content-type kulcsot küldött (`content-type` és
 * `Content-Type`), a fetch ezeket „application/json, application/json”
 * értékké fűzte, és a Medusa JSON-olvasója a törzset üresnek vette.
 *
 * Hamis fetch-csel ez nem látszik (az a sima objektumot kapja, két kulccsal),
 * ezért itt egy helyi HTTP-szerver a vevő, és azt nézzük, amit TÉNYLEG kapott.
 */
describe("a kérés fejléce és törzse valódi fetch-csel", () => {
  const receiving = async (
    work: (client: HttpMedusaAdminClient) => Promise<unknown>,
  ) => {
    const { createServer } = await import("node:http");
    const seen: { contentType: string | undefined; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ contentType: req.headers["content-type"], body });
        res.setHeader("content-type", "application/json");
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    try {
      await work(
        new HttpMedusaAdminClient({
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: "sk_teszt",
        }),
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    return seen;
  };

  it("a státuszváltás EGY application/json fejléccel és a státusszal érkezik", async () => {
    const seen = await receiving((client) =>
      client.transitionBusinessStatus("order_1", "confirmed"),
    );
    assert.deepEqual(seen, [
      {
        contentType: "application/json",
        body: JSON.stringify({ status: "confirmed", notify_customer: true }),
      },
    ]);
  });

  it("a kikapcsolt értesítés és az újraküldés is a törzzsel érkezik", async () => {
    const seen = await receiving(async (client) => {
      await client.transitionBusinessStatus("order_1", "stocking", false);
      await client.resendStatusNotification("order_1");
    });
    assert.deepEqual(seen, [
      {
        contentType: "application/json",
        body: JSON.stringify({ status: "stocking", notify_customer: false }),
      },
      { contentType: "application/json", body: "{}" },
    ]);
  });

  it("a hívó fejléce felülírja az alapot, nem mellé kerül", async () => {
    const client = new HttpMedusaAdminClient({
      baseUrl: "https://példa.invalid",
      apiKey: "sk_teszt",
    });
    const headers = (
      client as unknown as {
        requestHeaders(extra?: HeadersInit): Record<string, string>;
      }
    ).requestHeaders({ "Content-Type": "application/json; charset=utf-8" });
    assert.equal(headers["content-type"], "application/json; charset=utf-8");
    assert.equal(
      Object.keys(headers).filter((key) => key.toLowerCase() === "content-type")
        .length,
      1,
    );
  });
});

describe("the problem report calls (V1.2)", () => {
  function recorder(body: unknown) {
    const calls: { url: string; method?: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }
  const make = (fetchImpl: typeof fetch) =>
    new HttpMedusaAdminClient(
      { baseUrl: "https://shop.example", apiKey: "k" },
      fetchImpl,
    );

  it("lists by status and limit, and answers an empty list when the body has none", async () => {
    const { calls, fetchImpl } = recorder({});
    assert.deepEqual(await make(fetchImpl).listProblemReports("new", 50), []);
    assert.equal(
      calls[0]!.url,
      "https://shop.example/admin/order-problem-reports?status=new&limit=50",
    );
  });

  it("marks a report pulled on its own address, with the id encoded", async () => {
    const { calls, fetchImpl } = recorder({ status: "pulled" });
    await make(fetchImpl).markProblemReportPulled("ordprb/1");
    assert.equal(
      calls[0]!.url,
      "https://shop.example/admin/order-problem-reports/ordprb%2F1/pulled",
    );
    assert.equal(calls[0]!.method, "POST");
  });
});

describe("the withdrawal calls (V0.3)", () => {
  function recorder(body: unknown) {
    const calls: { url: string; method?: string }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }
  const make = (fetchImpl: typeof fetch) =>
    new HttpMedusaAdminClient(
      { baseUrl: "https://shop.example", apiKey: "k" },
      fetchImpl,
    );

  it("lists by status and limit, and answers an empty list when the body has none", async () => {
    const { calls, fetchImpl } = recorder({});
    assert.deepEqual(await make(fetchImpl).listWithdrawals("new", 50), []);
    assert.equal(
      calls[0]!.url,
      "https://shop.example/admin/order-withdrawals?status=new&limit=50",
    );
  });

  it("marks a declaration pulled on its own address, with the id encoded", async () => {
    const { calls, fetchImpl } = recorder({ status: "pulled" });
    await make(fetchImpl).markWithdrawalPulled("ordwdr/1");
    assert.equal(
      calls[0]!.url,
      "https://shop.example/admin/order-withdrawals/ordwdr%2F1/pulled",
    );
    assert.equal(calls[0]!.method, "POST");
  });
});

/*
  A GYUJTEMENY-LISTA LAPOZASA (kartya ec82b629). A korabbi alak egyetlen, 500 soros oldalt kert, es `truncated`-et jelzett, ha az
  oldal TELE volt -- egy PONTOSAN 500 gyujtemenyes bolt (vagy barmelyik teli oldal) igy csonkoltnak szamitott, es a lepes
  megtagadta a munkat. MI PIROSIT: ha a kliens csak az elso oldalt kri (a masodik oldal sorai hianyoznak); ha a `count` elerese
  utan is kerdez (felesleges kor); ha egy pontosan teli oldal csonkoltnak szamit; ha az `offset` nem a mar megkapott sorok
  szama (atfedes vagy hezag); ha a `count` hianyaban a teli oldal utan nem kerdez tovabb; ha egy ures oldal a `count` ellenere
  vegtelen ciklust indit; ha a felso hatar eleresekor nem jelzi a csonkolast.
*/
describe("HttpMedusaAdminClient.listProductCollections (lapozva)", () => {
  const rowsOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `pcol_${i}`,
      title: `Marka ${i}`,
      handle: `marka-${i}`,
      external_id: null,
    }));

  /** A hamisitvany BETARTJA a limitet es az offsetet, es kulon valasztott `count`-ot hoz (vagy nem hoz). */
  function server(
    all: ReturnType<typeof rowsOf>,
    opts: { count?: number | null; pageCap?: number } = {},
  ) {
    const calls: { offset: number; limit: number }[] = [];
    const fetchImpl = (async (url: string) => {
      const q = new URL(String(url)).searchParams;
      const limit = Number(q.get("limit"));
      const offset = Number(q.get("offset"));
      calls.push({ offset, limit });
      const body: Record<string, unknown> = {
        collections: all.slice(offset, offset + limit),
        offset,
        limit,
      };
      if (opts.count !== null) body.count = opts.count ?? all.length;
      return { ok: true, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    return {
      calls,
      client: new HttpMedusaAdminClient(
        { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" },
        fetchImpl,
      ),
    };
  }

  it("minden oldalt lehoz, az offset a mar megkapott sorok szama", async () => {
    const { client, calls } = server(rowsOf(1200));
    const out = await client.listProductCollections();
    assert.equal(out.rows.length, 1200);
    assert.equal(out.truncated, false);
    assert.deepEqual(
      calls.map((c) => c.offset),
      [0, COLLECTION_LIST_LIMIT, 2 * COLLECTION_LIST_LIMIT],
    );
    assert.equal(new Set(out.rows.map((r) => r.id)).size, 1200);
  });

  it("a pontosan teli oldal NEM csonkolt, ha a count szerint nincs tobb (es nem kerdez folosleg)", async () => {
    const { client, calls } = server(rowsOf(COLLECTION_LIST_LIMIT));
    const out = await client.listProductCollections();
    assert.equal(out.rows.length, COLLECTION_LIST_LIMIT);
    assert.equal(out.truncated, false);
    assert.equal(calls.length, 1);
  });

  it("count nelkul a teli oldal utan tovabb kerdez, a rovid oldalnal megall", async () => {
    const { client, calls } = server(rowsOf(700), { count: null });
    const out = await client.listProductCollections();
    assert.equal(out.rows.length, 700);
    assert.equal(out.truncated, false);
    assert.equal(calls.length, 2);
  });

  it("a felso hatar eleresekor csonkoltnak jelzi, es nem kerdez tovabb", async () => {
    const huge = rowsOf(
      COLLECTION_LIST_LIMIT * (COLLECTION_LIST_MAX_PAGES + 2),
    );
    const { client, calls } = server(huge);
    const out = await client.listProductCollections();
    assert.equal(out.truncated, true);
    assert.equal(calls.length, COLLECTION_LIST_MAX_PAGES);
    assert.equal(
      out.rows.length,
      COLLECTION_LIST_LIMIT * COLLECTION_LIST_MAX_PAGES,
    );
  });

  it("egy ures oldal a count ellenere megall, nem pergeti a kerest", async () => {
    const { client, calls } = server(rowsOf(10), { count: 999 });
    const out = await client.listProductCollections();
    assert.equal(out.rows.length, 10);
    assert.equal(out.truncated, false);
    assert.equal(calls.length, 2);
  });
});

/*
  EGY GYUJTEMENY TERMEKEI (kartya ec82b629, a handle-t foglalo gyujtemeny tartalma, 57247). MI PIROSIT: ha a kérés nem a
  gyujtemenyre szur (`collection_id[]`); ha csak az elso oldalt hozza le; ha az offset nem a mar megkapott termekek szama; ha a
  felso hatar elerese nem jelzi a csonkolast (egy csonkolt tartalom osszekotest engedne meg nem mert termekekre).
*/
describe("HttpMedusaAdminClient.listCollectionProductIds", () => {
  function server(total: number, opts: { count?: number } = {}) {
    const calls: { collection: string | null; offset: number }[] = [];
    const fetchImpl = (async (url: string) => {
      const q = new URL(String(url)).searchParams;
      const limit = Number(q.get("limit"));
      const offset = Number(q.get("offset"));
      calls.push({ collection: q.get("collection_id[]"), offset });
      const ids = Array.from({ length: total }, (_, i) => ({
        id: `prod_${i}`,
      }));
      return {
        ok: true,
        json: async () => ({
          products: ids.slice(offset, offset + limit),
          count: opts.count ?? total,
        }),
      } as unknown as Response;
    }) as unknown as typeof fetch;
    return {
      calls,
      client: new HttpMedusaAdminClient(
        { baseUrl: "https://példa.invalid", apiKey: "sk_teszt" },
        fetchImpl,
      ),
    };
  }

  it("a gyujtemenyre szur, es minden oldalt lehoz", async () => {
    const { client, calls } = server(COLLECTION_LIST_LIMIT + 10);
    const out = await client.listCollectionProductIds("pcol_fm");
    assert.equal(out.ids.length, COLLECTION_LIST_LIMIT + 10);
    assert.equal(out.truncated, false);
    assert.deepEqual(calls, [
      { collection: "pcol_fm", offset: 0 },
      { collection: "pcol_fm", offset: COLLECTION_LIST_LIMIT },
    ]);
  });

  it("a felso hatar elerese csonkolt", async () => {
    const tobb = COLLECTION_LIST_LIMIT * COLLECTION_LIST_MAX_PAGES + 1;
    const { client } = server(tobb);
    const out = await client.listCollectionProductIds("pcol_fm");
    assert.equal(out.truncated, true);
  });
});

describe("HttpMedusaAdminClient.revalidateStorefront (category manager, card adf9ee85)", () => {
  it("posts the tags to the shop's revalidate route and reads 200 as ok", async () => {
    const { client, keresek } = uploadClient({ body: { ok: true } });

    const result = await client.revalidateStorefront(["categories"]);

    assert.deepEqual(
      {
        result,
        url: keresek[0]?.url,
        method: keresek[0]?.init.method,
        body: keresek[0]?.init.body,
      },
      {
        result: "ok",
        url: "https://példa.invalid/admin/storefront-revalidate",
        method: "POST",
        body: JSON.stringify({ tags: ["categories"] }),
      },
    );
  });

  it("409 is not-configured and 502 is failed, both as an answer, not an exception", async () => {
    const results = [];
    for (const status of [409, 502])
      results.push(
        await uploadClient({ ok: false, status }).client.revalidateStorefront([
          "categories",
        ]),
      );

    assert.deepEqual(results, ["not-configured", "failed"]);
  });
});

describe("HttpMedusaAdminClient, a kérés saját időkorlátja (kártya 90195257)", () => {
  it("a lógó bolti kérés a kliens korlátján megszakad, nem a futtatókörnyezetén", async () => {
    // a fetch dupla úgy viselkedik, mint a valódi: a jelzésre elutasít, magától sosem válaszol
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_kesz, hiba) => {
        init?.signal?.addEventListener("abort", () =>
          hiba(init.signal!.reason as Error),
        );
      })) as unknown as typeof fetch;
    const client = new HttpMedusaAdminClient(
      { baseUrl: "http://medusa.teszt", apiKey: "kulcs" },
      fetchImpl,
      20,
    );
    const or = setTimeout(() => {}, 5_000);
    try {
      await assert.rejects(client.listProductHandles(0, 1), {
        name: "TimeoutError",
      });
    } finally {
      clearTimeout(or);
    }
  });
});

// card a8daad20. RED when: the shop's strict address or body gets another shape (it refuses an extra key, `action` too)
describe("the note of a card refund the bank sent back", () => {
  it("is settled and reopened on its own address, with the shop's own keys", async () => {
    const calls: unknown[] = [];
    const client = new HttpMedusaAdminClient(
      { baseUrl: "https://shop.example", apiKey: "sk_teszt" },
      (async (url: string, init?: RequestInit) => {
        calls.push([
          String(url),
          init?.method,
          JSON.parse(String(init?.body)) as unknown,
        ]);
        return new Response(JSON.stringify({ notes: [], already: true }), {
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
    );
    const note = { refund_id: "ref_1", stripe_id: "re_1", covered: true };
    const answer = {
      how: "transferred",
      by: "Kiss Anna",
      reason: "Átutaltam",
    } as const;
    assert.deepEqual(
      await client.changeSentBackRefund("order/1", {
        ...note,
        ...answer,
        action: "settle",
      }),
      { already: true },
    );
    await client.changeSentBackRefund("order_1", { ...note, action: "reopen" });
    const base = "https://shop.example/admin/order-failed-refund-note";
    assert.deepEqual(calls, [
      [`${base}/order%2F1/settle`, "POST", { ...note, ...answer }],
      [`${base}/order_1/reopen`, "POST", note],
    ]);
  });
});
