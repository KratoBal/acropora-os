import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

/**
 * AZ ÜZEMELTETÉSI NAPLÓ BEKÖTÉSE A FORRÁSBAN (task os-uzemeltetesi-naplo, S2c). A képernyőre és a natív rétegre (SQLite, kamera) nincs
 * komponens-teszt ebben az appban; amit mérni lehet, az a forrás: azok az összeköttetések, amelyek hiánya NÉMA (a rögzítés elmarad,
 * a kép nem megy fel, a másolat kijelentkezés után is a telefonon marad), és semmi nem piroslik tőle.
 *
 * KÜLÖN ÁLL A KÉT EGYEZTETÉS, AMI A SZERVER-OLDALI KAPUKAT KIEGÉSZÍTI: a küldés előtt a `queueTitle` leválik (a szerver DTO-ja nem
 * ismeri, és a nem ismert mező 400), és a kép szerver-oldali kulcsa a sor-azonosítóból számolt, nem maga a sor-azonosító (az útvonalat
 * hordoz, és a szerver mintájába nem fér).
 */
const SRC = join(__dirname, "..", "..", "..", "src");
const read = (path: string): string => {
  try {
    return readFileSync(join(SRC, path), "utf8");
  } catch {
    throw new Error(
      `Nem tudtam elolvasni: ${path}. Ez a KERESES hibaja, nem a lefedettsege.`,
    );
  }
};

const drain = read("lib/offline/use-queue-drain.ts");
const forget = read("lib/offline/forget-offline-data.ts");
const database = read("lib/offline/database.ts");
const layout = read("app/_layout.tsx");
const assetScreen = read("app/assets/[id].tsx");
const record = read("app/operations-log/record.tsx");

describe("az üzemeltetési napló bekötése", () => {
  it("a források betöltődtek", () => {
    // ISMERT POZITIV KONTROLL: ures fajlok mellett minden lenti allitas teljesulne.
    for (const source of [drain, forget, database, layout, assetScreen, record])
      assert.ok(source.length > 500);
  });

  it("a sor mindkét küldési ága ismeri a fajtát: a felvitel és a kép", () => {
    assert.equal(drain.match(/case "operations-entry":/g)?.length, 2);
    assert.match(drain, /return uzemeltetesiBejegyzestKuld\(row\)/);
  });

  it("a `queueTitle` a küldés előtt leválik, és a sor azonosítója a szerver kulcsa", () => {
    const sender = drain.slice(
      drain.indexOf("async function uzemeltetesiBejegyzestKuld"),
    );
    assert.match(sender, /const \{ queueTitle: _queueTitle, \.\.\.input \}/);
    assert.match(sender, /clientOperationId: row\.id/);
    assert.match(sender, /entityId: letrejott\.entry\.id/);
  });

  it("a kép kulcsa a sor-azonosítóból számolt, és a mező kulcsa nélkül a kép nem megy", () => {
    assert.match(
      drain,
      /clientOperationId: operationsPhotoClientKey\(row\.id\)/,
    );
    assert.match(drain, /if \(!payload\.fieldKey\)/);
    // a képernyő online ága ugyanazt a függvényt hívja ugyanarra a sor-azonosítóra
    assert.match(
      record,
      /clientOperationId: operationsPhotoClientKey\(rowId\)/,
    );
  });

  it("a két mentett lista táblája létrejön, és kijelentkezéskor törlődik", () => {
    assert.match(
      database,
      /CREATE TABLE IF NOT EXISTS cached_operations_templates/,
    );
    assert.match(
      database,
      /CREATE TABLE IF NOT EXISTS cached_operations_colleagues/,
    );
    assert.match(forget, /await forgetOperationsLogCache\(\);/);
  });

  it("a képernyő be van jegyezve, és az eszköz lapjáról a jog mögül nyílik", () => {
    assert.match(layout, /name="operations-log\/record"/);
    assert.match(assetScreen, /capabilities\?\.operationsLogRecord &&/);
    assert.match(assetScreen, /pathname: "\/operations-log\/record"/);
    // térerő nélkül is nyílik: nincs `!fromCache` feltétel a szakaszon
    const from = assetScreen.indexOf("capabilities?.operationsLogRecord &&");
    const to = assetScreen.indexOf('<Section title="Üzemeltetési napló">');
    assert.ok(from > 0 && to > from, "a szakasz nem található a forrásban");
    assert.ok(!assetScreen.slice(from, to).includes("!fromCache"));
  });

  it("a képernyő a jog nélkül kidob, és a mentés a sorba állító útvonalon megy", () => {
    assert.match(
      record,
      /if \(!capabilities\?\.operationsLogRecord\) return <Redirect/,
    );
    assert.match(record, /connectivity: deviceConnectivity,/);
    assert.match(record, /enqueueOperationsEntry\(\{/);
  });

  it("a kezdőképernyő be van jegyezve, a jog mögül nyílik a kezdőlapról, és a jog nélkül kidob", () => {
    const home = read("app/index.tsx");
    const start = read("app/operations-log/index.tsx");
    assert.match(layout, /name="operations-log\/index"/);
    assert.match(home, /serviceCapabilities\.operationsLogRecord \? \(/);
    assert.match(home, /router\.push\("\/operations-log"\)/);
    assert.match(
      start,
      /if \(!capabilities\?\.operationsLogRecord\) return <Redirect/,
    );
    // minden szint a rögzítő képernyőre vezet, a sablon azonosítójával
    assert.match(start, /pathname: "\/operations-log\/record"/);
  });

  it("a csoportos rögzítés be van kötve: az útvonal be van jegyezve, az eszközlistáról nyílik, jog nélkül kidob, és a közös logikát és a sort használja", () => {
    const group = read("app/operations-log/group.tsx");
    const start = read("app/operations-log/index.tsx");
    assert.match(layout, /name="operations-log\/group"/);
    assert.match(start, /pathname: "\/operations-log\/group"/);
    assert.match(start, /toggleGroupSelection\(/);
    assert.match(
      group,
      /if \(!capabilities\?\.operationsLogRecord\) return <Redirect/,
    );
    // minden bejegyzés a közös, tesztelt építőn megy át (ugyanaz a validáció), és a sorba állító úton ment
    assert.match(group, /buildGroupEntries\(\{/);
    assert.match(group, /connectivity: deviceConnectivity,/);
    assert.match(group, /enqueueOperationsEntry\(\{/);
    assert.match(group, /createOperationsEntry\(input\)/);
    // a csoportos űrlap és az egy eszközös rögzítő UGYANAZT a mezősort használja
    assert.match(group, /FieldRow/);
    assert.match(record, /FieldRow/);
  });

  it("a kezdőképernyő katalógusa ugyanazt a visszaesési szabályt követi: csak a hálózati hiba és az 5xx", () => {
    const load = read("lib/operations-log/start-load.ts");
    assert.match(load, /!\(cause instanceof ApiError && cause\.status < 500\)/);
    assert.equal(
      load.match(/if \(!mayUseCopy\(cause\)\) throw cause;/g)?.length,
      1,
    );
    // a partner, a helyszín és az eszköz egy katalógusból épül, nem három külön lekérdezésből (Balázs, 2026-11-15)
    assert.equal(load.match(/export async function load/g)?.length, 1);
    // a másolat nélküli, hálózat nélküli eset az eredeti hiba marad
    assert.equal(load.match(/if \(cached === null\) throw cause;/g)?.length, 1);
  });

  it("a mentett listára csak a hálózati hiba és az 5xx esik vissza, a válaszolt 4xx nem", () => {
    const load = read("lib/operations-log/operations-load.ts");
    assert.equal(
      load.match(
        /if \(cause instanceof ApiError && cause\.status < 500\) throw cause;/g,
      )?.length,
      2,
    );
  });
});

describe("a csoportos kijelölés és a rögzítő képernyők fejléce (task t-20261117-csoportos-kijeloles)", () => {
  const list = read("app/operations-log/index.tsx");
  const group = read("app/operations-log/group.tsx");

  it("az eszközlista a kijelölést a közös sablon szerint szűkíti: a döntést a modul hozza, a jelölő és a gomb letiltható", () => {
    assert.match(list, /groupRowStates\(\{/);
    assert.match(list, /groupSelectionReady\(\{/);
    assert.match(list, /disabled=\{checkDisabled\}/);
    assert.match(list, /disabled=\{!groupReady\}/);
  });

  it("a sablon-listák az első kijelölés UTÁN töltődnek, ugyanazzal a kulccsal és betöltővel, mint a csoportos képernyőn", () => {
    assert.match(list, /enabled: enabled && selected\.length > 0/);
    for (const source of [list, group]) {
      assert.match(source, /queryKey: \["operations-templates", [a-z.]+\]/);
      assert.match(source, /loadOperationsTemplates\(/);
    }
  });

  it("a két rögzítő képernyő a SAJÁT fejlécét rajzolja: a Stack fejléce ki van kapcsolva, a felső sáv a képernyőé, a Mégse marad", () => {
    for (const name of ["operations-log/group", "operations-log/record"]) {
      const at = layout.indexOf(`name="${name}"`);
      assert.ok(at > 0, name);
      assert.match(layout.slice(at, at + 160), /headerShown: false/);
    }
    for (const source of [group, record]) {
      assert.match(source, /edges=\{\["top", "bottom", "left", "right"\]\}/);
      assert.match(source, /router\.back\(\)/);
      assert.match(source, /Mégse/);
    }
  });

  /*
    A FELBEHAGYOTT RÖGZÍTÉS PISZKOZATA (acrobot 63711): a zárolás a képernyőt megszünteti, és az űrlap állapota vele. A bekötés hiánya NÉMA:
    a rögzítés működik, és az űrlap csak a zárolás után üres. MI PIROSIT: ha a képernyő nem tölti vissza a piszkozatot; ha nem menti
    (késleltetve és megszűnéskor); ha a sikeres mentés, a sorba tétel vagy a „Mégse" nem törli; ha a horgok az első korai visszatérés
    (`/login`) UTÁN állnak (a horog-sorrend borulna, amikor a `status` változik); ha a kijelentkezés törli a piszkozatot (egy kényszerű
    újra-belépés után éppen vissza kell jönnie).
  */
  it("a rögzítő képernyő visszatölti, menti és törli a piszkozatot", () => {
    assert.match(
      record,
      /loadOperationsDraft\(\s*await offlineDatabase\(\),\s*draftKey/,
    );
    assert.match(record, /saveOperationsDraft\(database, draftKey, form\)/);
    // megszűnéskor a még el nem mentett utolsó változás is megy
    assert.match(record, /saveOperationsDraft\(database, key, last\)/);
    assert.match(
      record,
      /outcome\.type === "saved" \|\| outcome\.type === "queued"\) discardDraft\(\)/,
    );
    // a „Mégse" is törli, mielőtt visszalép
    assert.match(record, /discardDraft\(\);\s*router\.back\(\);/);
  });

  it("a piszkozat horgai az első korai visszatérés előtt állnak", () => {
    const loginReturn = record.indexOf('return <Redirect href="/login" />');
    assert.ok(loginReturn > 0);
    for (const hook of [
      "loadOperationsDraft(",
      "saveOperationsDraft(database, draftKey, form)",
      "function discardDraft()",
    ])
      assert.ok(
        record.indexOf(hook) > 0 && record.indexOf(hook) < loginReturn,
        hook,
      );
  });

  it("a magától lezáruló munkamenet NEM törli a friss piszkozatot (a kényszerű újra-belépés után vissza kell jönnie)", () => {
    // the shared cleanup may only drop what is past its age limit anyway
    assert.ok(
      !/forgetDraftsOfUser|deleteOperationsDraft|DELETE FROM operations_entry_drafts/.test(
        forget,
      ),
    );
    // a chosen sign-out is the only caller, and it asks first
    const provider = read("lib/auth/AuthProvider.tsx");
    assert.equal(provider.match(/forgetDraftsOfUser\(/g)?.length, 1);
    const signOut = provider.slice(provider.indexOf("const signOut ="));
    assert.match(signOut, /await confirmDraftLoss\(userId\)\)\) return;/);
    assert.match(signOut, /forgetDraftsOfUser\(/);
  });
});

describe("a session that ends by itself is cleaned up like a sign-out", () => {
  const provider = read("lib/auth/AuthProvider.tsx");

  it("restore and resume both get the full end of session, not the token removal alone", () => {
    assert.equal(provider.match(/clearSession: endSession,/g)?.length, 2);
    assert.match(provider, /endLocalSession\(\{/);
  });

  it("signing in records the user and wipes another user's data", () => {
    assert.match(
      provider,
      /establishDeviceUser: async \(user\) => \{\s*const \{ changed \} = await recordDeviceUser\(user\);\s*if \(!changed\) return;/,
    );
  });
});
