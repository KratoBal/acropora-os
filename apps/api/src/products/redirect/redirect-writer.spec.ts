import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryRedirectStore } from "./redirect-memory-store.js";
import {
  RedirectError,
  redirectInvariantViolations,
  writeRedirect,
  type WriteRedirectInput,
} from "./redirect-writer.js";

/**
 * A LÁNC ÉS A KÖR (SEO P0 PR 6, C5). MI PIROSIT: egy új szabály célja forrás marad
 * (lánc); a régi forrásra mutató szabályok nem íródnak át; egy kör vagy egy A → A
 * átmegy; két, csak betűméretben eltérő forrás megfér; a `keep` felülír.
 */
const ir = (
  store: MemoryRedirectStore,
  source: string,
  destination: string,
  extra: Partial<WriteRedirectInput> = {},
) =>
  writeRedirect(store, {
    source,
    destination,
    reason: "MANUAL",
    onExisting: "keep",
    ...extra,
  });

const szabalyok = async (store: MemoryRedirectStore) =>
  (await store.listActive())
    .map((r) => `${r.sourcePath} -> ${r.destinationPath}`)
    .sort();

const hibaja = (kind: RedirectError["kind"]) => (error: unknown) =>
  error instanceof RedirectError && error.kind === kind;

describe("writeRedirect: lánc", () => {
  it("A→B, majd B→C: A→C és B→C", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/a", "/b");
    const eredmeny = await ir(store, "/b", "/c");
    assert.equal(eredmeny.repointed, 1);
    assert.deepEqual(await szabalyok(store), ["/a -> /c", "/b -> /c"]);
    assert.deepEqual(await redirectInvariantViolations(store), []);
  });

  it("fordítva beírva is: B→C, majd A→B: A→C", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/b", "/c");
    await ir(store, "/a", "/b");
    assert.deepEqual(await szabalyok(store), ["/a -> /c", "/b -> /c"]);
    assert.deepEqual(await redirectInvariantViolations(store), []);
  });

  it("hosszabb sorban is egy cél sosem forrás", async () => {
    const store = new MemoryRedirectStore();
    for (const [a, b] of [
      ["/1", "/2"],
      ["/3", "/4"],
      ["/2", "/3"],
      ["/4", "/5"],
      ["/0", "/1"],
    ] as const)
      await ir(store, a, b);
    assert.deepEqual(await szabalyok(store), [
      "/0 -> /5",
      "/1 -> /5",
      "/2 -> /5",
      "/3 -> /5",
      "/4 -> /5",
    ]);
    assert.deepEqual(await redirectInvariantViolations(store), []);
  });

  it("a lánc kisbetűsen is lánc", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/a", "/B");
    await ir(store, "/b", "/c");
    assert.deepEqual(await szabalyok(store), ["/a -> /c", "/b -> /c"]);
  });
});

describe("writeRedirect: kör és hibás szabály", () => {
  it("A→B, B→A elutasítva, és nem ír", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/a", "/b");
    await assert.rejects(ir(store, "/b", "/a"), hibaja("cycle"));
    assert.deepEqual(await szabalyok(store), ["/a -> /b"]);
  });

  it("hosszabb kör is elutasítva", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/a", "/b");
    await ir(store, "/b", "/c");
    await assert.rejects(ir(store, "/c", "/a"), hibaja("cycle"));
  });

  it("A→A elutasítva, betűméretben eltérve is", async () => {
    const store = new MemoryRedirectStore();
    await assert.rejects(ir(store, "/a", "/a/"), hibaja("self-redirect"));
    await assert.rejects(
      ir(store, "/Pumpa", "/pumpa"),
      hibaja("self-redirect"),
    );
  });

  it("két, csak betűméretben eltérő forrás nem fér meg (D2)", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/Pumpa", "/x");
    await assert.rejects(ir(store, "/pumpa", "/y"), hibaja("case-collision"));
    assert.deepEqual(await szabalyok(store), ["/Pumpa -> /x"]);
  });

  /*
    UGYANAZ A SZABALY, CSAK A FORRAS BETUMERETE MAS (a teszt redirect-backfill --apply 2026-12-21-i bukasa). MI PIROSIT: ha egy kisbetusen tarolt aktiv szabaly, amely mar ugyanoda mutat,
    a regi bolt vegyes betus cimere utkozesnek szamit (a backfill --apply tobbe nem ir, es nem nullaval lep ki); ha ugyanaz a forras MAS celra tovabbra is atmegy; ha egy
    INAKTIV szabaly, vagy a slug-csere (destinationIsLive) szabalya kerul "valtozatlan" ala; ha a tarolt betumeret elveszne.
  */
  it("a mar ugyanoda mutato, csak kisbetus forras nem utkozes: unchanged, nincs iras, a tarolt alak marad", async () => {
    const store = new MemoryRedirectStore([
      {
        id: "r1",
        sourcePath: "/aquaforest-polyglue-250gr",
        destinationPath: "/hu/termek/aquaforest-polyglue-250gr",
        isActive: true,
      },
    ] as never);
    const eredmeny = await ir(
      store,
      "/Aquaforest-PolyGlue-250gr",
      "/hu/termek/aquaforest-polyglue-250gr",
      { reason: "UNAS_PRODUCT" },
    );
    assert.deepEqual(eredmeny, { status: "unchanged", repointed: 0 });
    assert.deepEqual(await szabalyok(store), [
      "/aquaforest-polyglue-250gr -> /hu/termek/aquaforest-polyglue-250gr",
    ]);
    assert.equal(store.created().length, 0);
    assert.equal(store.updated().length, 0);
  });

  it("a betumeret-eltereshez MAS cel, inaktiv szabaly vagy elo cel (slug-csere) tovabbra is utkozes", async () => {
    const aktiv = () =>
      new MemoryRedirectStore([
        {
          id: "r1",
          sourcePath: "/pumpa",
          destinationPath: "/x",
          isActive: true,
        },
      ] as never);
    await assert.rejects(ir(aktiv(), "/Pumpa", "/y"), hibaja("case-collision"));
    await assert.rejects(
      ir(aktiv(), "/Pumpa", "/x", { destinationIsLive: true }),
      hibaja("case-collision"),
    );
    const inaktiv = new MemoryRedirectStore([
      {
        id: "r1",
        sourcePath: "/pumpa",
        destinationPath: "/x",
        isActive: false,
      },
    ] as never);
    await assert.rejects(ir(inaktiv, "/Pumpa", "/x"), hibaja("case-collision"));
  });

  it("egy hibatörzsből kiszedett út nem lesz szabály: idézőjel, kapcsos zárójel és társaik elutasítva forrásnál és célnál", async () => {
    const store = new MemoryRedirectStore();
    const szemet =
      '/aquaforest-polyglue-250gr","error":"conflict","statuscode":409}';
    await assert.rejects(
      ir(store, szemet, "/hu/termek/x"),
      hibaja("invalid-path"),
    );
    await assert.rejects(
      ir(store, "/a", `/hu/termek/x${"}"}`),
      hibaja("invalid-path"),
    );
    for (const jel of ['"', "{", "}", "<", ">", "`", "|", "^"])
      await assert.rejects(
        ir(store, `/a${jel}b`, "/y"),
        hibaja("invalid-path"),
        jel,
      );
    // a jogos írásjelek maradnak: vessző, zárójel, pont, százalék, kötőjel
    await ir(store, "/Termek,(1).2-3_4", "/hu/termek/ok");
    assert.deepEqual(await szabalyok(store), [
      "/Termek,(1).2-3_4 -> /hu/termek/ok",
    ]);
  });

  it("a betűméret-ütközés a meglévő forrást külön mezőben adja (existingSource)", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/Pumpa", "/x");
    await assert.rejects(ir(store, "/pumpa", "/y"), (error: unknown) => {
      assert.ok(error instanceof RedirectError);
      assert.equal(error.kind, "case-collision");
      assert.equal(error.existingSource, "/Pumpa");
      return true;
    });
  });

  it("a cél csak saját út: //, /\\, kódolt // és sémás URL elutasítva (barracuda, #1597 1.)", async () => {
    const store = new MemoryRedirectStore();
    for (const cel of [
      "//idegen.hu/x",
      "/\\idegen.hu/x",
      "/%2F%2Fidegen.hu",
      "/%5Cidegen.hu",
      "https://idegen.hu/x",
      "javascript:alert(1)",
      "/hu\\termek/x",
    ])
      await assert.rejects(
        ir(store, "/a", cel),
        hibaja("foreign-destination"),
        cel,
      );
    await assert.rejects(
      ir(store, "/a", "/hu/%0Atermek"),
      hibaja("invalid-path"),
    );
    assert.deepEqual(await szabalyok(store), []);
    assert.equal((await ir(store, "/a", "/hu/termek/x")).status, "created");
  });

  it("nem út: elutasítva", async () => {
    const store = new MemoryRedirectStore();
    await assert.rejects(ir(store, " ", "/x"), hibaja("invalid-path"));
  });
});

describe("writeRedirect: meglévő szabály", () => {
  it("ugyanoda mutató: változatlan, nem ír", async () => {
    const store = new MemoryRedirectStore([
      { id: "r1", sourcePath: "/a", destinationPath: "/b", isActive: true },
    ]);
    assert.equal((await ir(store, "/a/", "/b")).status, "unchanged");
    assert.deepEqual(store.created(), []);
    assert.deepEqual(store.updated(), []);
  });

  it("más célú, keep: a jelentésbe megy, felülírás nélkül", async () => {
    const store = new MemoryRedirectStore([
      { id: "r1", sourcePath: "/a", destinationPath: "/b", isActive: true },
    ]);
    const eredmeny = await ir(store, "/a", "/c");
    assert.deepEqual(eredmeny, {
      status: "conflict",
      repointed: 0,
      existingDestination: "/b",
    });
    assert.deepEqual(store.updated(), []);
  });

  it("más célú, replace: felülírja", async () => {
    const store = new MemoryRedirectStore([
      { id: "r1", sourcePath: "/a", destinationPath: "/b", isActive: true },
    ]);
    assert.equal(
      (await ir(store, "/a", "/c", { onExisting: "replace" })).status,
      "updated",
    );
    assert.deepEqual(await szabalyok(store), ["/a -> /c"]);
  });

  it("kikapcsolt szabály: újra él, az új céllal", async () => {
    const store = new MemoryRedirectStore([
      { id: "r1", sourcePath: "/a", destinationPath: "/b", isActive: false },
    ]);
    assert.equal((await ir(store, "/a", "/c")).status, "reactivated");
    assert.deepEqual(await szabalyok(store), ["/a -> /c"]);
  });

  it("élő cél: a rajta álló szabály megszűnik, és nincs kör", async () => {
    const store = new MemoryRedirectStore();
    await ir(store, "/a", "/b");
    await ir(store, "/b", "/a", { destinationIsLive: true });
    assert.deepEqual(await szabalyok(store), ["/b -> /a"]);
    assert.deepEqual(await redirectInvariantViolations(store), []);
  });
});

describe("MemoryRedirectStore napló", () => {
  it("egy új szabály későbbi módosítása az új sorba olvad", async () => {
    const store = new MemoryRedirectStore([
      { id: "r1", sourcePath: "/x", destinationPath: "/a", isActive: true },
    ]);
    await ir(store, "/a", "/b");
    await ir(store, "/b", "/c");
    assert.deepEqual(
      store.created().map((r) => `${r.sourcePath} -> ${r.destinationPath}`),
      ["/a -> /c", "/b -> /c"],
    );
    assert.deepEqual(store.updated(), [
      { id: "r1", data: { destinationPath: "/c", destinationPathLower: "/c" } },
    ]);
  });
});
