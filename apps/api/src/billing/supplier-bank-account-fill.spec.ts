import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  decideFill,
  fillPlanReport,
  formatFillPlan,
  parseFillArguments,
  planFills,
  selectFillRows,
  type FillSupplierInput,
} from "./supplier-bank-account-fill.js";
import {
  addRulePairs,
  writeFills,
} from "./supplier-bank-account-fill.loader.js";
import type { FillEvidence } from "./supplier-bank-account-fill.js";

/*
  A KITÖLTÉS DÖNTÉSE (acrobot 58553). MI PIROSÍT: ha egy szállító, akinek már van számlaszáma (bármelyik forrásból), újat kapna; ha két ellentmondó jelölt közül az egyiket írná; ha ugyanaz a
  szám több számláról vagy két forrásból két jelöltnek számítana; ha a PDF és a terhelés ellentmondása elmenne; ha a forrás a terhelés lenne, amikor a PDF is adta; ha a riportban a TELJES
  számlaszám megjelenne; ha az üres szöveg meglévő számlaszámnak számítana.
*/
const A = "1177301611111018";
const B = "1091800100000017";
const supplier = (
  over: Partial<FillSupplierInput> = {},
): FillSupplierInput => ({
  key: "hu:12345678",
  name: "Példa Kft.",
  taxNumber: "12345678-2-13",
  euTaxNumber: null,
  existing: [],
  targetRows: 2,
  pdf: [],
  debit: [],
  ...over,
});
const ev = (account: string, evidenceId: string) => ({ account, evidenceId });

describe("a szállítói számlaszám kitöltésének döntése", () => {
  it("egy PDF-es jelölt: ír, a forrás a PDF, a bizonyíték a dokumentum", () => {
    assert.deepEqual(decideFill(supplier({ pdf: [ev(A, "doc1")] })), {
      state: "WRITE",
      account: A,
      source: "INVOICE_PDF",
      evidenceIds: ["doc1"],
    });
  });

  it("ugyanaz a szám több számláról és két forrásból is egy jelölt; a forrás a PDF, ha a PDF is adta", () => {
    assert.deepEqual(
      decideFill(
        supplier({
          pdf: [ev(A, "doc1"), ev(A, "doc2")],
          debit: [ev(A, "bt1")],
        }),
      ),
      {
        state: "WRITE",
        account: A,
        source: "INVOICE_PDF",
        evidenceIds: ["doc1", "doc2", "bt1"],
      },
    );
  });

  it("csak a korábbi terhelés adja, legalább KÉT különböző terhelés: ír, a forrás a terhelés", () => {
    assert.deepEqual(
      decideFill(supplier({ debit: [ev(A, "bt1"), ev(A, "bt2")] })),
      {
        state: "WRITE",
        account: A,
        source: "PAIRED_DEBIT",
        evidenceIds: ["bt1", "bt2"],
      },
    );
  });

  it("egyetlen terhelés PDF nélkül gyenge: tartva, nem ír (egy visszajött utalás kitöltésként visszakerülne); ugyanaz a terhelés kétszer sem két terhelés", () => {
    const held = {
      state: "HOLD",
      reason: "SINGLE_DEBIT",
      account: A,
      source: "PAIRED_DEBIT",
      evidenceIds: ["bt1"],
    };
    assert.deepEqual(decideFill(supplier({ debit: [ev(A, "bt1")] })), held);
    assert.deepEqual(
      decideFill(supplier({ debit: [ev(A, "bt1"), ev(A, "bt1")] })),
      held,
    );
  });

  it("a PDF és egyetlen terhelés együtt elég: a PDF a második jel", () => {
    assert.deepEqual(
      decideFill(supplier({ pdf: [ev(A, "doc1")], debit: [ev(A, "bt1")] })),
      {
        state: "WRITE",
        account: A,
        source: "INVOICE_PDF",
        evidenceIds: ["doc1", "bt1"],
      },
    );
  });

  it("a csak névvel azonosított szállító (name: kulcs) soha nem ír, akárhány jelölt egyezik: két azonos nevű cég egy szállítónak számítana (barracuda #2796)", () => {
    const named = (over: Partial<FillSupplierInput>) =>
      supplier({ key: "name:euro corals", taxNumber: null, ...over });
    for (const over of [
      { pdf: [ev(A, "doc1")] },
      { pdf: [ev(A, "doc1"), ev(A, "doc2")] },
      { debit: [ev(A, "bt1"), ev(A, "bt2")] },
    ])
      assert.deepEqual(
        { ...decideFill(named(over)), evidenceIds: undefined },
        {
          state: "HOLD",
          reason: "NAME_KEY",
          account: A,
          source: over.pdf ? "INVOICE_PDF" : "PAIRED_DEBIT",
          evidenceIds: undefined,
        },
      );
    // ellentmondó jelöltnél a name: kulcs is CONFLICT, meglévő számlaszámnál HAS_ACCOUNT: ezek előbbre valók
    assert.equal(
      decideFill(named({ pdf: [ev(A, "d"), ev(B, "e")] })).state,
      "CONFLICT",
    );
    assert.equal(
      decideFill(named({ existing: [B], pdf: [ev(A, "d")] })).state,
      "HAS_ACCOUNT",
    );
    // az eu: kulcs azonosító (adószám), az ír
    assert.equal(
      decideFill(supplier({ key: "eu:ATU63964918", pdf: [ev(A, "d")] })).state,
      "WRITE",
    );
  });

  it("az írás a tartott és a nem író ítéleteket kihagyja: csak a WRITE megy a táblába", async () => {
    const written: unknown[] = [];
    const plan = planFills([
      supplier({ key: "hu:1", name: "Ír Kft.", pdf: [ev(A, "doc1")] }),
      supplier({ key: "name:x", name: "Név Kft.", pdf: [ev(A, "doc2")] }),
      supplier({
        key: "hu:2",
        name: "Egy terhelés Kft.",
        debit: [ev(B, "bt1")],
      }),
      supplier({
        key: "hu:3",
        name: "Van Kft.",
        existing: [B],
        pdf: [ev(A, "d")],
      }),
      supplier({
        key: "hu:4",
        name: "Ellentmond Kft.",
        pdf: [ev(A, "d"), ev(B, "e")],
      }),
    ]);
    assert.deepEqual([plan.write, plan.hold], [1, 2]);
    const result = await writeFills(
      {
        supplierBankAccountFill: {
          createMany: async ({ data }: { data: unknown[] }) => {
            written.push(...data);
            return { count: data.length };
          },
          findMany: async () => [{ id: "fill-1" }],
        },
      } as unknown as Parameters<typeof writeFills>[0],
      plan,
    );
    assert.deepEqual(
      written.map((row) => (row as { supplierKey: string }).supplierKey),
      ["hu:1"],
    );
    assert.deepEqual(result, { created: 1, ids: ["fill-1"] });
  });

  it("két különböző számlaszám (két számláról vagy a PDF és a terhelés között): ellentmond, nem ír", () => {
    assert.deepEqual(
      decideFill(supplier({ pdf: [ev(A, "doc1"), ev(B, "doc2")] })),
      { state: "CONFLICT", count: 2 },
    );
    assert.deepEqual(
      decideFill(supplier({ pdf: [ev(A, "doc1")], debit: [ev(B, "bt1")] })),
      { state: "CONFLICT", count: 2 },
    );
  });

  it("ha a szállítónak már van számlaszáma, nem ír (sem eggyel, sem ellentmondóval), és az üres szöveg nem számít annak", () => {
    assert.deepEqual(
      decideFill(supplier({ existing: [B], pdf: [ev(A, "doc1")] })),
      { state: "HAS_ACCOUNT", distinct: 1 },
    );
    assert.deepEqual(
      decideFill(supplier({ existing: [A, B], pdf: [ev(A, "doc1")] })),
      { state: "HAS_ACCOUNT", distinct: 2 },
    );
    assert.equal(
      decideFill(supplier({ existing: ["", ""], pdf: [ev(A, "doc1")] })).state,
      "WRITE",
    );
  });

  it("jelölt nélkül nincs adat", () => {
    assert.deepEqual(decideFill(supplier()), { state: "NONE" });
  });

  it("a terv összesítése és a riport: a teljes számlaszám nem szerepel, csak a vége", () => {
    const plan = planFills([
      supplier({ name: "Ír Kft.", pdf: [ev(A, "doc1")], targetRows: 3 }),
      supplier({ key: "hu:2", name: "Van Kft.", existing: [B] }),
      supplier({
        key: "eu:ATU1",
        name: "Ellentmond GmbH",
        pdf: [ev(A, "d"), ev(B, "e")],
      }),
      supplier({ key: "name:semmi", name: "Semmi" }),
      supplier({
        key: "name:egy nev",
        name: "Név szerinti Kft.",
        pdf: [ev(A, "doc9")],
      }),
    ]);
    assert.deepEqual(
      [
        plan.write,
        plan.hold,
        plan.hasAccount,
        plan.conflict,
        plan.none,
        plan.rowsFilled,
      ],
      [1, 1, 1, 1, 1, 3],
    );
    const text = formatFillPlan(plan, false);
    assert.match(text, /Ír Kft\. \| hu \| sor=3 \| ÍR \.\.\.1018 INVOICE_PDF/);
    assert.match(text, /ELLENTMOND \(2 jelölt\)/);
    assert.match(
      text,
      /Név szerinti Kft\. \| name \| sor=2 \| ÍRNA \.\.\.1018 INVOICE_PDF \(NAME_KEY, kézzel/,
    );
    assert.match(text, /SZÁRAZ .*semmi nem íródott/);
    assert.equal(text.includes("11773016"), false);
    assert.equal(text.includes("11111018"), false);
  });
});

/*
  A FORRÁS-SOR ÉS A SZABÁLY-PÁR BETÖLTÉSE (acrobot 70834). MI PIROSÍT: ha a riport nem mondaná meg szállítónként a PDF, a kézi pár és a szabály-pár darabszámát; ha két különböző számlaszámot
  egyértelműnek nevezne; ha a „már van számlaszáma” szállítónál is kiírna forrás-sort; ha a szabály-pár egy olyan szállítóhoz kerülne, akit nem kértünk; ha egy terhelés kétszer számítana
  (kézi tábla és motor); ha egy ellenőrzést ki nem álló számlaszám (kártyaszám, rövid szám) bizonyíték lenne.
*/
describe("a jelölt forrása a száraz tervben", () => {
  const ev = (
    account: string,
    evidenceId: string,
    via: FillEvidence["via"],
  ): FillEvidence => ({ account, evidenceId, via });

  it("kiírja a PDF, a kézi pár és a szabály-pár darabszámát, és az egyértelműséget", () => {
    const plan = planFills([
      supplier({
        name: "Egyértelmű Kft.",
        pdf: [ev(A, "p1", "PDF")],
        debit: [ev(A, "d1", "MANUAL_PAIR"), ev(A, "d2", "RULE_PAIR")],
      }),
      supplier({
        key: "hu:22222222",
        name: "Kétféle Kft.",
        debit: [ev(A, "d3", "RULE_PAIR"), ev(B, "d4", "RULE_PAIR")],
      }),
      supplier({ key: "hu:33333333", name: "Üres Kft." }),
      supplier({ key: "hu:44444444", name: "Van Kft.", existing: [A] }),
    ]);
    const text = formatFillPlan(plan, false);
    assert.match(
      text,
      /Egyértelmű Kft\. .*források: PDF 1, kézi pár 1, szabály-pár 1; egyértelmű \(1 számlaszám\)/,
    );
    assert.match(
      text,
      /Kétféle Kft\. .*források: PDF 0, kézi pár 0, szabály-pár 2; NEM egyértelmű \(2 különböző számlaszám\)/,
    );
    assert.match(text, /Üres Kft\. .*NINCS ADAT \| források: nincs/);
    assert.match(
      text,
      /Van Kft\. .*MÁR VAN \(1 különböző\) \| kulcs: hu:44444444\n/,
    );
    assert.equal(text.includes("11773016"), false);
  });
});

describe("a szabály-pár betöltése", () => {
  const pair = (debitId: string, account: string, tax = "12345678-2-13") => ({
    debitId,
    counterpartyAccount: account,
    supplierTaxNumber: tax,
  });
  const bases = new Set(["12345678"]);

  it("a kért szállítóhoz kerül, ellenőrzött számlaszámmal, szabály-pár jelöléssel", () => {
    const into = new Map<string, FillEvidence[]>();
    addRulePairs(into, [pair("d1", "11773016-11111018")], bases);
    assert.deepEqual(into.get("12345678"), [
      { account: A, evidenceId: "d1", via: "RULE_PAIR" },
    ]);
  });

  it("nem kért szállítóhoz nem kerül, és a rossz alakú számlaszám kimarad", () => {
    const into = new Map<string, FillEvidence[]>();
    addRulePairs(
      into,
      [
        pair("d1", "11773016-11111018", "99999999-2-13"),
        pair("d2", "1234"),
        pair("d3", "4300 0000 0000 0000"),
      ],
      bases,
    );
    assert.equal(into.size, 0);
  });

  it("a már beolvasott kézi pár terhelése nem számít kétszer", () => {
    const into = new Map<string, FillEvidence[]>([
      ["12345678", [{ account: A, evidenceId: "d1", via: "MANUAL_PAIR" }]],
    ]);
    addRulePairs(into, [pair("d1", "11773016-11111018")], bases);
    assert.equal(into.get("12345678")!.length, 1);
    assert.equal(into.get("12345678")![0]!.via, "MANUAL_PAIR");
  });
});

/*
  A TERV JSON-BAN (acrobot 70877). MI PIROSÍT: ha a JSON a TELJES számlaszámot vagy egy terhelés azonosítóját kiadná; ha egy ítélet másképp számolna, mint a szöveges riport; ha a forrás-darabszámok
  elcsúsznának; ha a tartott (HOLD) sor írandónak látszana; ha a névkulcsos szállító kulcsfajtája `hu` lenne.
*/
describe("a terv JSON-ban", () => {
  const ev = (
    account: string,
    evidenceId: string,
    via: FillEvidence["via"],
  ): FillEvidence => ({ account, evidenceId, via });
  const plan = planFills([
    supplier({
      name: "Ír Kft.",
      targetRows: 3,
      pdf: [ev(A, "pdf-doc-1", "PDF")],
      debit: [ev(A, "debit-1", "RULE_PAIR")],
    }),
    supplier({
      key: "hu:22222222",
      name: "Tartott Kft.",
      debit: [ev(B, "debit-2", "RULE_PAIR")],
    }),
    supplier({
      key: "name:egyedul",
      name: "Név szerinti Kft.",
      pdf: [ev(A, "pdf-doc-2", "PDF")],
    }),
    supplier({
      key: "hu:33333333",
      name: "Ellentmondó Kft.",
      pdf: [ev(A, "pdf-doc-3", "PDF")],
      debit: [ev(B, "debit-3", "MANUAL_PAIR")],
    }),
    supplier({ key: "hu:44444444", name: "Van Kft.", existing: [A, B] }),
    supplier({ key: "hu:55555555", name: "Üres Kft." }),
  ]);
  const report = fillPlanReport(plan);
  const row = (name: string) =>
    report.rows.find((r) => r.supplierName === name)!;

  it("az összesítő és az ítéletek megegyeznek a szöveges riporttal", () => {
    assert.deepEqual(
      [
        report.suppliers,
        report.write,
        report.hold,
        report.hasAccount,
        report.conflict,
        report.none,
        report.rowsFilled,
      ],
      [6, 1, 2, 1, 1, 1, 3],
    );
    assert.equal(row("Ír Kft.").state, "WRITE");
    assert.equal(row("Ír Kft.").candidateSource, "INVOICE_PDF");
    assert.equal(row("Tartott Kft.").state, "HOLD");
    assert.equal(row("Tartott Kft.").holdReason, "SINGLE_DEBIT");
    assert.equal(row("Tartott Kft.").candidateSource, "PAIRED_DEBIT");
    assert.equal(row("Név szerinti Kft.").state, "HOLD");
    assert.equal(row("Név szerinti Kft.").holdReason, "NAME_KEY");
    assert.equal(row("Ellentmondó Kft.").conflictDistinct, 2);
    assert.equal(row("Van Kft.").existingDistinct, 2);
    assert.equal(row("Üres Kft.").state, "NONE");
  });

  it("a forrás-darabszámok és a kulcs fajtája", () => {
    assert.deepEqual(row("Ír Kft.").evidence, {
      pdf: 1,
      manualPair: 0,
      rulePair: 1,
      distinctAccounts: 1,
    });
    assert.deepEqual(row("Ellentmondó Kft.").evidence, {
      pdf: 1,
      manualPair: 1,
      rulePair: 0,
      distinctAccounts: 2,
    });
    assert.equal(row("Név szerinti Kft.").keyKind, "name");
    assert.equal(row("Ír Kft.").keyKind, "hu");
  });

  it("csak az utolsó négy jegy jön ki: teljes számlaszám és bizonyíték-azonosító nem", () => {
    assert.equal(row("Ír Kft.").candidateLast4, "1018");
    const text = JSON.stringify(report);
    assert.equal(text.includes(A), false);
    assert.equal(text.includes(B), false);
    assert.equal(text.includes("11773016"), false);
    assert.equal(text.includes("pdf-doc"), false);
    assert.equal(text.includes("debit-"), false);
  });
});

/*
  AZ `--only` KAPCSOLÓ (acrobot 71049, kártya 4900497b): az éles `--apply` csak a megnevezett jelöltekre ír. MI PIROSÍT: ha a megnevezetten kívüli WRITE-jelölt is írna (a `writeFills` csak a
  WRITE ítéletűt írja, tehát a nem megnevezettnek HOLD-dá kell válnia); ha a megnevezett jelölt nem írna; ha egy elírt név csendben kimaradna; ha egy nem WRITE ítéletű szállító megnevezése
  "átmenne" (és ígérne olyat, amit a terv sem ír); ha az üres vagy hiányzó érték "mindenki"-t jelentene; ha a kulcs vagy a név kisbetűs egyeztetése elromlana; ha a terv sora nem írná ki a kulcsot.
*/
describe("az --only kapcsoló", () => {
  const ev = (account: string, id: string): FillEvidence => ({
    account,
    evidenceId: id,
    via: "PDF",
  });
  const suppliers = [
    supplier({ key: "hu:11111111", name: "Egyes Kft.", pdf: [ev(A, "p1")] }),
    supplier({ key: "hu:22222222", name: "Kettes Kft.", pdf: [ev(B, "p2")] }),
    supplier({ key: "hu:33333333", name: "Hármas Kft.", pdf: [ev(A, "p3")] }),
    supplier({ key: "hu:44444444", name: "Van Kft.", existing: [A] }),
    supplier({ key: "name:ketto", name: "Kettes Kft.", pdf: [ev(B, "p4")] }),
  ];
  const plan = planFills(suppliers);

  it("keeps only the named WRITE candidates writable; the others become NOT_NAMED holds", () => {
    const { plan: selected, problems } = selectFillRows(plan, [
      "hu:11111111",
      "HU:33333333",
    ]);
    assert.deepEqual(problems, []);
    const state = (key: string) =>
      selected.rows.find((row) => row.supplier.key === key)!.verdict;
    assert.equal(state("hu:11111111").state, "WRITE");
    assert.equal(state("hu:33333333").state, "WRITE");
    const unnamed = state("hu:22222222");
    assert.ok(unnamed.state === "HOLD" && unnamed.reason === "NOT_NAMED");
    // a számok újraszámolódnak: ezt olvassa a kiírás és a writeFills
    assert.equal(selected.write, 2);
    assert.equal(selected.rowsFilled, 4);
    assert.equal(selected.hold, plan.hold + 1);
  });

  it("names a supplier by its exact name too, case-insensitively", () => {
    const { plan: selected, problems } = selectFillRows(plan, ["egyes kft."]);
    assert.deepEqual(problems, []);
    assert.equal(selected.write, 1);
  });

  it("reports a typo, an ambiguous name and a not-writable supplier instead of dropping them", () => {
    const { problems } = selectFillRows(plan, [
      "hu:99999999",
      "Kettes Kft.",
      "Van Kft.",
    ]);
    assert.equal(problems.length, 3);
    assert.match(problems[0]!, /nincs ilyen szállító a tervben: hu:99999999/);
    assert.match(problems[1]!, /több szállítóra illik: Kettes Kft\./);
    assert.match(problems[1]!, /hu:22222222, name:ketto/);
    assert.match(problems[2]!, /Van Kft\.: nem írandó \(HAS_ACCOUNT\)/);
  });

  it("treats an empty list as an error, never as everybody", () => {
    for (const only of [[], [""], ["  ", ","]]) {
      const { problems } = selectFillRows(plan, only);
      assert.equal(problems.length, 1);
    }
  });

  it("does not turn a plan that already holds or conflicts into a writable one", () => {
    const { plan: selected } = selectFillRows(plan, ["hu:11111111"]);
    const keep = selected.rows.find(
      (row) => row.supplier.key === "hu:44444444",
    )!;
    assert.equal(keep.verdict.state, "HAS_ACCOUNT");
  });

  it("writes only the named candidates through writeFills, the end of the chain", async () => {
    const { plan: selected } = selectFillRows(plan, ["hu:11111111"]);
    const written: Array<{ supplierKey: string }> = [];
    const result = await writeFills(
      {
        supplierBankAccountFill: {
          createMany: async ({
            data,
          }: {
            data: Array<{ supplierKey: string }>;
          }) => {
            written.push(...data);
            return { count: data.length };
          },
          findMany: async () => [{ id: "fill-1" }],
        },
      } as unknown as Parameters<typeof writeFills>[0],
      selected,
    );
    assert.deepEqual(
      written.map((row) => row.supplierKey),
      ["hu:11111111"],
    );
    assert.equal(result.created, 1);
    // a nem megnevezett WRITE-jelöltet a teljes terv írná (kontroll: az --only nélkül nem szűkül)
    const unrestricted: Array<{ supplierKey: string }> = [];
    await writeFills(
      {
        supplierBankAccountFill: {
          createMany: async ({
            data,
          }: {
            data: Array<{ supplierKey: string }>;
          }) => {
            unrestricted.push(...data);
            return { count: data.length };
          },
          findMany: async () => [],
        },
      } as unknown as Parameters<typeof writeFills>[0],
      plan,
    );
    assert.deepEqual(unrestricted.map((row) => row.supplierKey).sort(), [
      "hu:11111111",
      "hu:22222222",
      "hu:33333333",
    ]);
  });

  it("parses the flag from the command line, in both forms", () => {
    assert.equal(parseFillArguments(["--apply"]).only, null);
    for (const argv of [
      ["--apply", "--only", "a,b"],
      ["--apply", "--only=a,b"],
      ["--", "--apply", "--only", "a,b"],
    ]) {
      const parsed = parseFillArguments(argv);
      assert.deepEqual(parsed.problems, [], argv.join(" "));
      assert.deepEqual(parsed.only, ["a", "b"]);
      assert.equal(parsed.apply, true);
    }
    assert.deepEqual(parseFillArguments(["--undo", "--ids", "x,y"]).ids, [
      "x",
      "y",
    ]);
    assert.equal(parseFillArguments(["--undo", "--ids=x"]).undo, true);
  });

  /*
    AZ ELÍRT KAPCSOLÓ NEM LEHET CSENDBEN "MINDENKI" (barracuda, #3458): az éles --apply kézzel begépelt paranccsal megy. MI PIROSÍT: ha az elírt (--onyl), az egy kötőjeles (-only), az
    ismeretlen (--foo) vagy a hiányzó értékű argumentum nem lenne probléma; ha az --apply és az --undo együtt átmenne; ha az --ids az --undo nélkül, vagy az --only az --undo-val átmenne.
  */
  it("reports every unknown, misspelt or contradictory argument as a problem", () => {
    for (const argv of [
      ["--apply", "--onyl", "hu:12345678"],
      ["--apply", "-only", "hu:12345678"],
      ["--apply", "--foo"],
      ["--apply", "hu:12345678"],
      ["--apply", "--only"],
      ["--apply", "--only", "--apply"],
      ["--apply", "--only="],
      ["--apply", "--undo"],
      ["--ids", "x"],
      ["--undo", "--ids", "x", "--only", "a"],
    ]) {
      assert.ok(
        parseFillArguments(argv).problems.length > 0,
        `nem hiba: ${argv.join(" ")}`,
      );
    }
    assert.match(
      parseFillArguments(["--apply", "--onyl", "x"]).problems.join("\n"),
      /Ismeretlen argumentum: --onyl/,
    );
  });

  it("prints the supplier's key on its plan line, so it can be named", () => {
    const text = formatFillPlan(plan, false);
    assert.match(text, /Egyes Kft\. \| hu \| .* \| kulcs: hu:11111111\n/);
    const { plan: selected } = selectFillRows(plan, ["hu:11111111"]);
    assert.match(
      formatFillPlan(selected, true),
      /Kettes Kft\. \| hu \| .*NOT_NAMED: az --only nem nevezte meg/,
    );
    assert.equal(
      fillPlanReport(selected).rows.find(
        (row) => row.supplierKey === "hu:22222222",
      )!.holdReason,
      "NOT_NAMED",
    );
  });
});
