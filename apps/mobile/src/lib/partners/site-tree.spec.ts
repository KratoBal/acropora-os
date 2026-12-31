import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildUnitOptions,
  matchingUnitIds,
  selectableUnitOptions,
  unitLevels,
  unitPathLabel,
  unitPickerPlan,
  type PartnerUnitLike,
} from "./site-tree";

/**
 * AZ AZONOS NEVŰ TESTVÉR-ÁGAK A TÉT.
 *
 * A helyszín kódja és neve csak testvérek között egyedi, tehát két távoli ág
 * alatt ugyanaz a „Biodóm (BIO)" megengedett. Egy lapos listában a puszta név
 * ilyenkor két különböző helyszínre ugyanazt a sort adja, és a szerelő úgy
 * választ rosszat, hogy semmi nem jelzi neki: van miben tévedni.
 */

const units: PartnerUnitLike[] = [
  { id: "root", parentId: null, code: "FANK", name: "Fánk", isActive: true },
  { id: "bio", parentId: "root", code: "BIO", name: "Biodóm", isActive: true },
  {
    id: "pp",
    parentId: "root",
    code: "APP",
    name: "PP Üzemeltetés",
    isActive: true,
  },
  {
    id: "bio-deep",
    parentId: "pp",
    code: "BIO",
    name: "Biodóm",
    isActive: false,
  },
];

describe("buildUnitOptions", () => {
  it("tells two same-named branches apart by their whole path", () => {
    const labels = buildUnitOptions(units).map((option) => option.label);

    assert.ok(labels.includes("Fánk / Biodóm (BIO)"));
    assert.ok(labels.includes("Fánk / PP Üzemeltetés / Biodóm (BIO)"));
  });

  it("walks the tree from the root down, siblings by code", () => {
    assert.deepEqual(
      buildUnitOptions(units).map((option) => option.id),
      ["root", "pp", "bio-deep", "bio"],
    );
  });

  it("carries the active flag through, so the screen can mark what is retired", () => {
    const deep = buildUnitOptions(units).find(
      (option) => option.id === "bio-deep",
    );
    assert.equal(deep?.isActive, false);
  });

  /**
   * A HIÁNYZÓ SZÜLŐ nem tünteti el a sort. Egy szűrt vagy félig betöltött válasz
   * után a lista rövidebb lenne, és semmi nem mondaná meg, hogy hiányzik belőle
   * valami -- pontosan az a hibaosztály, ami nem hibásnak látszik.
   */
  it("keeps a unit whose parent is not in the list", () => {
    const options = buildUnitOptions([
      {
        id: "orphan",
        parentId: "nincs",
        code: "X",
        name: "Árva",
        isActive: true,
      },
    ]);

    assert.equal(options.length, 1);
    assert.equal(options[0]?.label, "Árva (X)");
  });

  /** A KÖR sem végtelen ciklus, hanem rövidebb út. */
  it("survives a cycle in the data", () => {
    const options = buildUnitOptions([
      { id: "a", parentId: "b", code: "A", name: "A", isActive: true },
      { id: "b", parentId: "a", code: "B", name: "B", isActive: true },
    ]);

    assert.equal(options.length, 2);
    for (const option of options) assert.ok(option.label.length > 0);
  });

  it("gives an empty list for an empty tree, not a crash", () => {
    assert.deepEqual(buildUnitOptions([]), []);
  });
});

describe("unitPathLabel", () => {
  it("joins the path the server already built", () => {
    assert.equal(
      unitPathLabel({ name: "Biodóm", path: ["Fánk", "PP", "Biodóm"] }),
      "Fánk / PP / Biodóm",
    );
  });

  /**
   * VISSZAESÉS, ha az út hiányzik (régebbi szerver, szűrt válasz): kevesebb, de
   * igaz. Üres felirat helyén a szerelő azt hinné, nincs megadva a helyszín.
   */
  it("falls back to the name when there is no path", () => {
    assert.equal(unitPathLabel({ name: "Biodóm" }), "Biodóm");
    assert.equal(unitPathLabel({ name: "Biodóm", path: [] }), "Biodóm");
    assert.equal(unitPathLabel({ name: "Biodóm", path: ["  "] }), "Biodóm");
  });
});

describe("selectableUnitOptions", () => {
  /**
   * A KIVEZETETT HELYSZÍNT A SZERVER ELUTASÍTJA (`INACTIVE`). Felkínálni csapda:
   * a szerelő kiválasztja, kitölti az űrlapot, és a mentés végén kap egy
   * elutasítást arról, amit a lista maga ajánlott.
   */
  it("keeps the retired units out of the picker", () => {
    const { options } = selectableUnitOptions(units);

    assert.deepEqual(
      options.map((option) => option.id),
      ["root", "pp", "bio"],
    );
  });

  /**
   * DE NEM NÉMÁN. Aki tudja, hogy négy helyszín van, és hármat lát, a listát
   * fogja hibásnak hinni -- vagy rosszat választ a maradékból.
   */
  it("counts what it left out, so the screen can say so", () => {
    assert.equal(selectableUnitOptions(units).hiddenCount, 1);
    assert.equal(selectableUnitOptions([]).hiddenCount, 0);
  });
});

/**
 * A LEPCSOS VALASZTO. A `selectableUnitOptions` a teljes utas listat meri; ez a
 * blokk azt, hogy SZINTENKENT mit kell mutatni.
 */
describe("unitLevels", () => {
  const tree: PartnerUnitLike[] = [
    { id: "bio", parentId: null, code: "BIO", name: "Biodóm", isActive: true },
    { id: "ppu", parentId: null, code: "APU", name: "PP üzem", isActive: true },
    {
      id: "foka",
      parentId: "bio",
      code: "FOK",
      name: "Fókamedence",
      isActive: true,
    },
    {
      id: "capa",
      parentId: "bio",
      code: "CAP",
      name: "Cápasziget",
      isActive: true,
    },
    {
      id: "szuro",
      parentId: "foka",
      code: "SZU",
      name: "Szűrőgépház",
      isActive: true,
    },
  ];

  it("választás nélkül CSAK a gyökerek állnak, egy szinten", () => {
    const levels = unitLevels(tree, null);
    assert.equal(levels.length, 1);
    assert.deepEqual(
      levels[0]?.options.map((option) => option.id),
      ["ppu", "bio"],
    );
    assert.equal(levels[0]?.selectedId, null);
  });

  /**
   * A LANC EGGYEL HOSSZABB A MELYSEGNEL: az utolso szint az, ahol meg nincs
   * valasztas. Enelkul a felhasznalo nem tudna lejjebb lepni.
   */
  it("a kiválasztott ág mentén szintenként bomlik ki", () => {
    const levels = unitLevels(tree, "foka");
    assert.equal(levels.length, 3);
    assert.equal(levels[0]?.selectedId, "bio");
    assert.deepEqual(
      levels[1]?.options.map((option) => option.id),
      ["capa", "foka"],
    );
    assert.equal(levels[1]?.selectedId, "foka");
    assert.deepEqual(
      levels[2]?.options.map((option) => option.id),
      ["szuro"],
    );
    assert.equal(levels[2]?.selectedId, null);
  });

  /** A levelnel az utolso szint URES: a hivo ebbol tudja, hogy nincs tovabb. */
  it("levélen az utolsó szint üres, nem hiányzik", () => {
    const levels = unitLevels(tree, "szuro");
    assert.equal(levels.length, 4);
    assert.deepEqual(levels[3], { options: [], selectedId: null });
  });

  /**
   * A KOR NEM ELMELETI VEDELEM. Hibas adatnal a felfele bejaras vegtelen ciklus
   * lenne, es a keperyon egy kimerevedett urlap latszana -- olyan hiba, amit
   * senki nem kotne az adathoz.
   *
   * ES EGY KORLAT, AMIT KI KELL IRNI: EZ AZ ALLITAS NEM TUD PIROSRA VALNI.
   * Merve 2026-08-31: a `seen` halmazt kivéve a hivas nem rossz eredmenyt ad,
   * hanem VISSZA SEM TER -- egy hatvan masodperces idokorlat olte meg, miutan a
   * fuggveny elindult. Vagyis a vedelem eltavolitasa a suite-ot MEGAKASZTJA, nem
   * megbuktatja, es egy akadt teszt a CI-ben rosszabb, mint egy piros.
   *
   * A vedelem ettol helyes, de a KALIBRACIOJA ezen az egy allitason nem all: ami
   * bizonyithato, az annyi, hogy a fuggveny korbe hivatkozo adaton is VISSZATER
   * es korlatos lancot ad. Aki ezt a sort atirja, tudja meg, hogy nem egy piros
   * teszt fogja megvedeni.
   */
  it("körbe hivatkozó adaton MEGÁLL", () => {
    const cyclic: PartnerUnitLike[] = [
      { id: "a", parentId: "b", code: "A", name: "A", isActive: true },
      { id: "b", parentId: "a", code: "B", name: "B", isActive: true },
    ];
    const levels = unitLevels(cyclic, "a");
    assert.ok(levels.length <= 3);
  });

  /**
   * A KIVEZETETT HELYSZIN NEM VALASZTHATO, DE A LANC ATMEGY RAJTA. Enelkul egy
   * meglevo eszkoz szerkesztojen a beallitott helyszin NEMAN eltunne, es a
   * mentes atirna valami masra.
   */
  it("kivezetett helyszínen is felépül a lánc, csak nem választható", () => {
    const retired: PartnerUnitLike[] = [
      {
        id: "bio",
        parentId: null,
        code: "BIO",
        name: "Biodóm",
        isActive: false,
      },
      {
        id: "foka",
        parentId: "bio",
        code: "FOK",
        name: "Fóka",
        isActive: true,
      },
    ];
    const levels = unitLevels(retired, "foka");
    assert.equal(levels.length, 3);
    assert.equal(levels[0]?.selectedId, "bio");
    assert.equal(levels[0]?.options[0]?.isActive, false);
  });
});

/**
 * A LÉPCSŐS VÁLASZTÓ TERVE: egy szint látszik egyszerre.
 *
 * A fixtúra Balázs képernyőképét követi (2026-09-02), MERT A CSAPDA IS ONNAN
 * VAN: a „Nagymedence" NÉV kétszer szerepel, a legfelső és a legalsó szinten,
 * más kóddal. Egy név szerinti egyeztetés vagy egy „csak az utolsó nevet
 * mutatjuk" megoldás ezen a fán CSENDBEN rossz utat adna.
 */
describe("unitPickerPlan", () => {
  const FA: PartnerUnitLike[] = [
    {
      id: "cap",
      parentId: null,
      name: "Nagymedence",
      code: "CAP",
      isActive: true,
    },
    { id: "fank", parentId: null, name: "Fánk", code: "FNK", isActive: true },
    {
      id: "bio",
      parentId: "fank",
      name: "Biodóm",
      code: "BIO",
      isActive: true,
    },
    {
      id: "fok",
      parentId: "bio",
      name: "Fókamedence",
      code: "FOK",
      isActive: true,
    },
    {
      id: "nmd",
      parentId: "bio",
      name: "Nagymedence",
      code: "NMD",
      isActive: true,
    },
  ];

  it("választás nélkül csak a gyökér-szint áll nyitva", () => {
    const plan = unitPickerPlan(unitLevels(FA, null));
    assert.deepEqual(plan.steps, []);
    assert.equal(plan.open?.depth, 0);
    assert.deepEqual(
      plan.open?.options.map((option) => option.label),
      ["Nagymedence (CAP)", "Fánk (FNK)"],
    );
    assert.equal(plan.path, "");
  });

  it("egy választás után az a szint becsukódik, és a következő nyílik", () => {
    const plan = unitPickerPlan(unitLevels(FA, "fank"));
    assert.deepEqual(
      plan.steps.map((step) => [step.depth, step.option.label]),
      [[0, "Fánk (FNK)"]],
    );
    assert.equal(plan.open?.depth, 1);
    assert.deepEqual(
      plan.open?.options.map((option) => option.label),
      ["Biodóm (BIO)"],
    );
  });

  it("a levélig lefúrva nincs több nyitott szint", () => {
    const plan = unitPickerPlan(unitLevels(FA, "nmd"));
    assert.deepEqual(
      plan.steps.map((step) => step.option.label),
      ["Fánk (FNK)", "Biodóm (BIO)", "Nagymedence (NMD)"],
    );
    assert.equal(plan.open, null);
  });

  it("az út a TELJES lánc, nem az utolsó név", () => {
    // EZ A CSAPDA MAGA. A „Nagymedence" önmagában két különböző helyszínt
    // jelenthet ezen a fán; csak a teljes út dönti el, melyiket.
    const melyben = unitPickerPlan(unitLevels(FA, "nmd"));
    const gyokerben = unitPickerPlan(unitLevels(FA, "cap"));
    assert.equal(melyben.path, "Fánk (FNK) / Biodóm (BIO) / Nagymedence (NMD)");
    assert.equal(gyokerben.path, "Nagymedence (CAP)");
    assert.notEqual(melyben.path, gyokerben.path);
  });

  it("feloldhatatlan választásnál újra kérdez, nem talál ki utat", () => {
    // ISMERT POZITÍV KONTROLL A FENTIEKHEZ: itt a bemenet szándékosan olyan,
    // amit az `unitLevels` nem tud előállítani, mert a függvény a TÍPUSÁRA
    // szól, nem egyetlen hívóra.
    const plan = unitPickerPlan([
      {
        options: [{ id: "fank", label: "Fánk (FNK)", isActive: true }],
        selectedId: "nincs-ilyen",
      },
    ]);
    assert.deepEqual(plan.steps, []);
    assert.equal(plan.open?.depth, 0);
    assert.equal(plan.path, "");
  });
});

describe("matchingUnitIds", () => {
  // the live shape of the case Balázs reported (2026-12-14): three siblings under Cápasuli
  const zoo: PartnerUnitLike[] = [
    { id: "fnk", parentId: null, code: "FNK", name: "Fánk", isActive: true },
    {
      id: "cap",
      parentId: "fnk",
      code: "CAP",
      name: "Cápasuli",
      isActive: true,
    },
    {
      id: "kar",
      parentId: "cap",
      code: "KAR",
      name: "Karantén medence",
      isActive: true,
    },
    {
      id: "kmd",
      parentId: "cap",
      code: "KMD",
      name: "Kismedence",
      isActive: true,
    },
    {
      id: "nmd",
      parentId: "cap",
      code: "NMD",
      name: "Nagymedence",
      isActive: true,
    },
    { id: "bio", parentId: "fnk", code: "BIO", name: "Biodóm", isActive: true },
  ];

  it("finds a site by its parent code / code path, the worksheet number shape", () => {
    assert.deepEqual([...matchingUnitIds(zoo, "CAP/KMD")], ["kmd"]);
    assert.deepEqual([...matchingUnitIds(zoo, "cap / kmd")], ["kmd"]);
  });

  it("finds by a bare code and by a name fragment without accents", () => {
    assert.deepEqual([...matchingUnitIds(zoo, "KMD")], ["kmd"]);
    assert.deepEqual([...matchingUnitIds(zoo, "kismed")], ["kmd"]);
    assert.deepEqual([...matchingUnitIds(zoo, "karanten")], ["kar"]);
  });

  it("matches every word, anywhere on the path", () => {
    assert.deepEqual([...matchingUnitIds(zoo, "capasuli nagy")], ["nmd"]);
    assert.deepEqual(
      [...matchingUnitIds(zoo, "CAP")],
      ["cap", "kar", "kmd", "nmd"],
    );
  });

  it("an empty query matches every site, a query that fits nothing matches nothing", () => {
    assert.equal(matchingUnitIds(zoo, "  ").size, zoo.length);
    assert.equal(matchingUnitIds(zoo, "CAP/XYZ").size, 0);
  });
});
