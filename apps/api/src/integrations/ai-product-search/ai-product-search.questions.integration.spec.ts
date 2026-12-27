import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { chooseDescription } from "./ai-product-search.document.js";
import { AiProductSearchRepository } from "./ai-product-search.repository.js";
import { writeSearchDocument } from "./ai-product-search.writer.js";

/*
  A QUESTION TYPED AS A SENTENCE, ON THE REAL INDEX (cards 9a183cf4, 6455ae85): the dictionary and the index's own word splitting live in the
  database, so no pretended one can tell what is found. WHAT TURNS IT RED: a product not found by its own name or by a plain question; a
  hit for a question that has none; another product, because its text holds the words that ask. The order of the steps is in the
  repository's own spec.
*/
const gate = integrationDatabaseGate(process.env);
const PREFIX = "ai-search-questions-";

const PRODUCTS = [
  { name: "Acropora szárazkő (élőkőből) akváriumi szirtépítéshez /kg" },
  {
    name: "Tunze Aquawind 7028.900 - akváriumhűtő",
    description:
      "Szállítás előtt egyeztetünk, a javítás pár nap. Egy év garanciával, tudományos háttérrel; ide nem szállítottuk.",
  },
  { name: "Mag-Float extra large mágnes 20-30mm üveghez" },
  { name: "Schego WS3 légpumpa - 350l/h" },
  { name: "Hanna HI780-25 pH reagens koloriméterhez 100 mérés" },
  { name: "Aquaforest Stone Fix - kőragasztó KIMÉRT /100g" },
  { name: "Maxspect Gyre XF330/XF330V2/CE mágnes tengely" },
  { name: "Microbe-Lift Phos-Out 4 granulált foszfátmegkötő /100ml kimért" },
  { name: "Red Sea Salt - tengeri só dobozos 20 kg" },
  // near misses of the questions below: each holds all but one of the asked words
  {
    name: "Red Sea szűrőzsák",
    description: "250 literes tengeri akvárium vize mellé.",
  },
  {
    name: "Tubastrea korall",
    description:
      "Érkezés után pihentetjük. Csak személyes átvétellel, a házhoz szállítás költsége egyedi. 2 év garancia nincs.",
  },
  { name: "Maxspect Jump LED 93W LED lámpa" },
  { name: "Aqua Medic Ocean Runner 6500 pumpa" },
  { name: "Fauna Marin Trace 1 - bárium, stroncium 1000 ml" },
  // its text holds the words of a question about the Trace 1
  {
    name: "Fauna Marin Trace 2 - fémek 1000 ml",
    description:
      "A Trace 1 bárium, stroncium oldata mellé kerül. Mennyi az adagolása és mire jó: hogyan kell adagolni, azt a termék címkéje írja.",
  },
  { name: "Grotech ReefClear -1000ml szűrőfolyadék" },
  { name: "Hydra Flex Arm - lámpa tartó / konzol Hydra 32/64-hez" },
  { name: "Aquaforest Reef Salt - Tengeri só 22kg (vödör)" },
  { name: "Aquaforest Reef Salt - Tengeri só 2kg" },
  { name: "Aquaforest Reef Salt - Tengeri só 7,5kg" },
  // a set whose text holds "20" and "kg", but no 2 kg
  {
    name: "Aquaforest Reef Salt kezdő szett",
    description: "20 literes akváriumhoz, benne 5 kg só.",
  },
  { name: "Fauna Marin AMIN 1000ml - aminosav" },
  { name: "Arka csepegtető - 3 ml-es pipetta" },
  { name: "Tropic Marin Bio-Magnesium 5 liter" },
  { name: "Ecotech Marine Vectra - VL 2 11.500 l/h-s felnyomó szivattyú" },
  {
    name: "Ultra Reef 160 lehabzó",
    description: "200 literes akváriumhoz ajánljuk.",
  },
  { name: "Nyos Quantum 300 lehabzó - 900 literig" },
  { name: "Aqua Cooler V4 akváriumhűtő 300 literig" },
  { name: "Cool Breeze hűtő ventilátor" },
  {
    name: "Pterapogon kauderni",
    description: "Legalább 300 literhez, nyáron hűtő, télen fűtő kell mellé.",
  },
  {
    name: "Grotech fűtő 150W",
    description: "A kábele 350 cm, legalább 20 liter vízben használható.",
  },
  { name: "Schego fűtő 300W" },
  {
    name: "Akula lehabzó (250-450l)",
    description: "A névben álló tartomány literben értendő.",
  },
  {
    name: "Jump SK 800 lehabzó",
    description: "A típusszám az ajánlott akvárium mérete, liter.",
  },
] as const;

describe(
  "AI product search: a question as a sentence",
  {
    skip: gate.mode === "skip",
  },
  () => {
    const idOf = (index: number) => `${PREFIX}${index}`;
    const own = { startsWith: PREFIX };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      for (const [index, product] of PRODUCTS.entries()) {
        await prisma.product.create({
          data: { id: idOf(index), catalogAuthority: "ACROPORA", ...product },
        });
        assert.ok(await writeSearchDocument(prisma, idOf(index)));
      }
    });

    after(removeLeftovers);

    async function removeLeftovers() {
      await prisma.aiProductSearchDocument.deleteMany({
        where: { productId: own },
      });
      await prisma.product.deleteMany({ where: { id: own } });
      nincsMaradek([
        {
          nev: "AiProductSearchDocument",
          darab: await prisma.aiProductSearchDocument.count({
            where: { productId: own },
          }),
        },
        {
          nev: "Product",
          darab: await prisma.product.count({ where: { id: own } }),
        },
      ]);
    }

    /** The names of this test's products among the hits; another test's rows are not ours to judge. */
    async function found(query: string): Promise<string[]> {
      const { rows } = await new AiProductSearchRepository().search(query, 10);
      return rows
        .filter((row) => row.id.startsWith(PREFIX))
        .map((row) => row.name);
    }

    /*
      THE LONG TEXT OF A PRODUCT WE OWN (card 33dcdc59), through both real
      selects: a field left out of either comes back as an empty text, with no
      error. The snapshot's old text must not be found.
    */
    it("our own long text, in the index and in the answer", async () => {
      const id = `${PREFIX}long`;
      await prisma.product.create({
        data: {
          id,
          name: "Próba mészreaktor",
          catalogAuthority: "ACROPORA",
          description: "<p>Rövid bemutató.</p>",
          descriptionLong: "<p>Kvarcbetétes keringetővel.</p>",
          unasSnapshot: {
            create: {
              rawPayload: {},
              descriptionLong: "<p>Porcelánbetétes keringetővel.</p>",
            },
          },
        },
      });
      assert.ok(await writeSearchDocument(prisma, id));
      const { rows } = await new AiProductSearchRepository().search(
        "kvarcbetétes",
        10,
      );
      const row = rows.find((entry) => entry.id === id);
      assert.ok(row, "not found by a word of its long text");
      assert.deepEqual(chooseDescription(row), {
        source: "acropora",
        short: "Rövid bemutató.",
        long: "Kvarcbetétes keringetővel.",
      });
      assert.deepEqual(await found("porcelánbetétes"), []);
    });

    it("every product by its own full name, with the hyphens, dots and slashes in it", async () => {
      for (const { name } of PRODUCTS)
        assert.ok((await found(name)).includes(name), name);
    });

    it("the asked product, and only that", async () => {
      for (const [question, index] of [
        ["Mennyibe kerül az Acropora szárazkő?", 0],
        ["Szia! Van raktáron Tunze Aquawind 7028.900?", 1],
        ["Mennyi az ára a Mag-Float mágnesnek?", 2],
        ["Szeretnék venni Schego légpumpát, van most?", 3],
        ["Kapható nálatok a Hanna HI780-25?", 4],
        ["Red Sea só 20 kg mennyibe kerül?", 8],
        ["Van személyes átvétel a Tubastrea korallra?", 10],
        ["Szia,Tunze Aquawind\u0000lesz még?", 1],
      ] as const)
        assert.deepEqual(
          await found(question),
          [PRODUCTS[index].name],
          question,
        );
    });

    it("the same product, whatever is asked of it", async () => {
      for (const index of [2, 3, 13, 15, 16])
        for (const question of [
          "Mennyibe kerül a X?",
          "Mennyi a X ára?",
          "Mennyi a X adagolása?",
          "Hogyan kell adagolni a X terméket?",
          "Hogyan adagoljam a X-t?",
          "Mire jó a X?",
          "Szia! A X termék kapható?",
        ]) {
          const { name } = PRODUCTS[index]!;
          assert.equal(
            (await found(question.replace("X", name)))[0],
            name,
            `${question} ${name}`,
          );
        }
    });

    it("a size however it is written, and only that size", async () => {
      for (const [index, questions] of [
        [
          17,
          [
            "Aquaforest Reef Salt 22 kg",
            "Aquaforest Reef Salt 22kg",
            "Mennyibe kerül az Aquaforest Reef Salt 22 kg-os?",
            "Aquaforest só 22 kilós",
          ],
        ],
        [18, ["Aquaforest Reef Salt 2 kg", "Aquaforest Reef Salt 2kg"]],
        [19, ["Aquaforest Reef Salt 7,5 kg", "Aquaforest Reef Salt 7.5 kg"]],
        [21, ["AMIN 1 liter", "AMIN 1000 ml", "Van AMIN 1 l?"]],
        [22, ["Arka pipetta 3 ml", "Arka pipetta 3ml"]],
        [23, ["Bio-Magnesium 5000 ml", "Bio-Magnesium 5l"]],
        [24, ["Ecotech Vectra 11,500 l/h"]],
        [8, ["Red Sea só 20kg", "Red Sea só 20 kg"]],
        [3, ["Schego 350 l/h", "Schego 350 liter/h"]],
        [5, ["Stone Fix 100 g"]],
        [15, ["ReefClear 1000 ml", "ReefClear 1 liter"]],
      ] as const)
        for (const question of questions)
          assert.deepEqual(
            await found(question),
            [PRODUCTS[index].name],
            question,
          );
      for (const question of [
        "Aquaforest Reef Salt 25 kg",

        "Mennyi a szállítás 25 kg-ra?",
      ])
        assert.deepEqual(await found(question), [], question);
    });

    it("how much of it is needed: the product, not the amount or the water", async () => {
      for (const { name } of PRODUCTS)
        for (const question of [
          "Hány kiló X kell?",
          "Mennyi X kell egy 300 literes akváriumhoz?",
          "Mennyi X kell 100 liter vízhez, ha 35 g/l a cél?",
          "Mennyi X megy 300 literhez?",
          "Mennyi X szükséges, mennyit öntsek 300 literhez?",
        ])
          assert.ok(
            (await found(question.replace("X", name))).includes(name),
            `${question} ${name}`,
          );
      for (const [question, index] of [
        ["Mennyi AMIN-t adjak 200 literre?", 21],
        ["Mennyit adagoljak az AMIN 1000 ml-esből 200 literre?", 21],
        ["200 literes akváriumom van, mennyi AMIN-t adjak naponta?", 21],
        ["Az akváriumom 200 literes, mennyi az AMIN napi adagja?", 21],
        ["Az akváriumomban 200 liter víz van, mennyi AMIN kell?", 21],
        ["Kétszáz literes rendszerünk van, mennyi AMIN-t adjunk?", 21],
        ["Hány 22 kg-os Reef Salt kell 500 literhez?", 17],
        ["Hány zsák 22 kg-os Reef Salt-ra van szükségem 500 literhez?", 17],
      ] as const)
        assert.deepEqual(
          await found(question),
          [PRODUCTS[index].name],
          question,
        );
    });

    it("a skimmer by its litres, and any when none is made for so many", async () => {
      const [small, big] = [25, 26].map((index) => PRODUCTS[index]!.name);
      for (const question of [
        "Mennyi egy lehabzó, ami 200 literhez kell?",
        "Hány lehabzó kell 200 literhez?",
        "Mekkora lehabzó elég 200 literhez?",
      ])
        assert.deepEqual(await found(question), [small], question);
      assert.deepEqual(
        (await found("Hány lehabzó kell 700 literhez?")).sort(),
        [big, small, PRODUCTS[32]!.name, PRODUCTS[33]!.name].sort(),
      );
    });

    it("a device by its name: never the fish whose text says it needs one", async () => {
      const [cooler, fan, heater] = [27, 28, 30].map(
        (index) => PRODUCTS[index]!.name,
      );
      for (const question of [
        "Van hűtő 300 literhez?",
        "Mekkora hűtőt adjak 300 literhez?",
        "Hány wattos akváriumhűtő kell 300 literhez?",
      ])
        assert.deepEqual(await found(question), [cooler], question);
      // none is made for so many: every one of the kind, the fan too
      assert.ok((await found("Van hűtő 700 literhez?")).includes(fan!));
      // the 350 there is of its cable
      const heaters = await found("Mekkora fűtő kell 350 literhez?");
      for (const name of [heater!, PRODUCTS[31]!.name])
        assert.ok(heaters.includes(name), name);
      // 45 is not the 450 of "(250-450l)": none is made for so many, so every skimmer comes
      assert.deepEqual(
        (await found("Milyen lehabzó kell 45 literhez?")).sort(),
        [25, 26, 32, 33].map((index) => PRODUCTS[index]!.name).sort(),
      );
      // the number stands in the name alone
      assert.deepEqual(await found("Milyen lehabzó kell 800 literhez?"), [
        PRODUCTS[33]!.name,
      ]);
      for (const litres of [250, 450])
        assert.deepEqual(
          await found(`Milyen lehabzó kell ${litres} literhez?`),
          [PRODUCTS[32]!.name],
          String(litres),
        );
    });

    it("a name with an ending typed without a hyphen", async () => {
      for (const [question, index] of [
        ["Mennyibe kerül a Reef Saltból a 22 kg?", 17],
        ["Mennyibe kerül a Reef Saltot 22 kg-os vödörben?", 17],
        ["Van az AMINból?", 21],
        ["Mit tudsz a Tubastreáról?", 10],
        ["Kérek a Schegótól egy légpumpát", 3],
      ] as const)
        assert.deepEqual(
          await found(question),
          [PRODUCTS[index].name],
          question,
        );
    });

    it("a recommendation is looked for by what it is about", async () => {
      const [amin, coral, seaLamp] = [21, 10, 11].map(
        (index) => PRODUCTS[index]!.name,
      );
      for (const [question, names] of [
        ["Ajánlj egy másik aminosavat!", [amin]],
        ["Tudnál ajánlani valami aminosavat?", [amin]],
        ["Melyik a legjobb aminosav, mit javasolsz?", [amin]],
        ["Milyen LED lámpát ajánlasz 200 literes akváriumhoz?", [seaLamp]],
        ["LED lámpa a 1 200 l-es tengeri medencémbe", [seaLamp]],
        ["Milyen LED lampat ajanlasz 200 literes akvariumhoz?", [seaLamp]],
        ["Vannak korallotok?", [coral]],
        ["Ajánlj macskaalmot!", []],
        ["Ajánlj valamit!", []],
      ] as const)
        assert.deepEqual(await found(question), names, question);
    });

    it("nothing for what we do not have, and for a question that is not about a product", async () => {
      for (const question of [
        "Van raktáron nálatok Red Sea Reefer 250 akvárium?",
        "Van raktáron macskaalom?",
        "Hány fokos legyen a tengeri akvárium vize?",
        "Mikor érkezik meg a rendelésem?",
        "Mennyibe kerül a szállítás?",
        "Mennyi lesz a szállítás?",
        "Mennyibe kerül majd a szállítás?",
        "Hány nap a szállítás?",
        "Hány év garancia van?",
        "Mennyi garanciát adtok?",
        "Mennyi a szállítotok?",
        "Hogyan tudok rendelni?",
        "Van személyes átvétel?",
        "Van házhoz szállítás?",
        "Mennyi a szállítás költsége?",
        "Van 2 év garancia?",
        "Van raktáron?",
        "Hány fok volt ma Budapesten?",
        "Mennyibe kerül az Aqua Medic Ocean Runner 9500 pumpa?",
        "Melyik a jobb választás, a T5 vagy a LED?",
        "Mennyi az adagolása?",
        "Mire jó?",
        "Mennyibe kerül?",
        "Hogyan kell használni?",
        "Mennyit adjak naponta?",
        "Mennyit adjak 200 literre?",
      ])
        assert.deepEqual(await found(question), [], question);
    });
  },
);
