import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** A BELSOS KERO -- a partnerkod-allitas 2026-09-21 ota a kerobol szurkit. */
const BELSOS_KERO = {
  id: "user-1",
  customerId: null,
  supplierId: null,
} as never;

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import type {
  AmendWorksheetDto,
  CreateWorksheetDto,
  UpdateWorksheetDraftDto,
} from "./dto/worksheet.dto.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import type { WorksheetsRepository } from "./worksheets.repository.js";
import { WorksheetsService } from "./worksheets.service.js";
import type {
  WorksheetDetailRow,
  WorksheetHandover,
  WorksheetVersionRow,
} from "./worksheets.types.js";

const CREATED_AT = new Date("2026-06-15T08:00:00.000Z");

function decimal(value: string) {
  return new Prisma.Decimal(value);
}

function versionRow(
  overrides: Partial<WorksheetVersionRow> = {},
): WorksheetVersionRow {
  return {
    id: "version-1",
    worksheetId: "worksheet-1",
    version: 1,
    status: "DRAFT",
    subject: "Cápasuli kompresszorok bevizsgálása",
    unitName: "PP Üzemeltetés",
    description: null,
    issueDate: new Date("2026-06-15T00:00:00.000Z"),
    fulfillmentDate: new Date("2026-06-15T00:00:00.000Z"),
    dueDate: new Date("2026-06-16T00:00:00.000Z"),
    currency: "HUF",
    netAmount: decimal("30000"),
    vatAmount: decimal("8100"),
    grossAmount: decimal("38100"),
    changeReason: null,
    createdById: "user-1",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    closedAt: null,
    closedById: null,
    createdByNameAtClose: null,
    assigneeNamesAtClose: [],
    /*
      A KET UJ OSZLOP 2026-09-21 OTA KOTELEZO A DUPLAN IS, es ezt a FORDITO
      kenyszeritette ki -- nem en vettem eszre. A mezok `DateTime?` es `String?`
      a semaban, de a Prisma sor-tipusaban NEM elhagyhatok: a `null` ott all,
      tehat a hivo latja. Egy `?` alakkal a dupla csendben atment volna, es a
      hiany a kepernyon jelent volna meg.
    */
    sentForSignatureAt: null,
    sentForSignatureToUserId: null,
    /*
      A KAPCSOLT CIMZETT IS KELL A DUPLABA: az `include` behozza, tehat a sor
      tipusa tartalmazza. Ez a VARRAT -- amit a hivo hasznal, de a dupla nem ad
      meg, az a dupla biztos hibaja.
    */
    sentForSignatureTo: null,
    createdBy: { displayName: "Teszt Elek" },
    closedBy: null,
    signature: null,
    lines: [
      {
        id: "line-1",
        worksheetVersionId: "version-1",
        position: 1,
        description: "Kompresszor bevizsgálás",
        detail: "LFX0.7-10 TM 50 230/1/50 CE",
        assetId: null,
        quantity: decimal("2"),
        unit: "óra",
        // A fixtúra ÓRA-tétel, tehát LABOR: két óra, egy emberrel. Így a
        // munkaóra-összesítés is mér rajta valamit, nem csak nullát ad.
        kind: "LABOR" as const,
        workerCount: 1,
        unitNet: decimal("15000"),
        vatRatePercent: decimal("27"),
        netAmount: decimal("30000"),
        vatAmount: decimal("8100"),
        grossAmount: decimal("38100"),
        asset: null,
      },
    ],
    ...overrides,
  };
}

function worksheetRow(
  overrides: Partial<WorksheetDetailRow> = {},
): WorksheetDetailRow {
  return {
    id: "worksheet-1",
    number: null,
    numberYear: null,
    sequence: null,
    // A HELYSZINI ROGZITES KULCSA ALAPBOL HIANYZIK: a webes felvitel nem kuld
    // kulcsot, es a lapok tobbsege ma onnan szuletik.
    clientOperationId: null,
    // A HIBAJEGY ÉS AZ ÁTADÁS ALAPBÓL HIÁNYZIK, és ez a rendes kiindulás: a
    // lap keletkezhet hibajegy nélkül, és addig nincs átadva, amíg a szerelő
    // nem végzett. Ami ezt méri, az `overrides`-szal állítja be.
    serviceJobId: null,
    // alapból önálló munkalap: a karbantartási lap felelőseit nem követi (kártya d91005e9)
    followsJobAssignees: false,
    // A BETOLTOTT JEGY IS `null` ALAPBOL, nem csak az azonosito. A ketto kulon
    // mezo: az egyik a kapcsolat, a masik az, amit a reszletlap KIIR. Ha csak
    // az azonosito allna itt, a lekepezes egy nem letezo sorra hivatkozna.
    serviceJob: null,
    handedOverAt: null,
    handedOverById: null,
    // A BETOLTOTT ATADO IS `null` ALAPBOL, nem csak az azonosito -- ugyanaz a
    // ket-mezos par, mint a hibajegynel fentebb. A reszletlap a NEVET irja ki,
    // es az a kapcsolatrol jon, nem az azonositorol.
    handedOverBy: null,
    hiddenAt: null,
    hiddenById: null,
    workStartedAt: null,
    workStartedById: null,
    workStartedBy: null,
    workFinishedAt: null,
    workFinishedById: null,
    workFinishedBy: null,
    customerId: "customer-1",
    continuesWorksheetId: null,
    continues: null,
    continuedBy: [],
    departmentId: "department-1",
    createdById: "user-1",
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    customer: {
      id: "customer-1",
      customerNumber: "VEVO-1",
      displayName: "Fővárosi Állat- És Növénykert",
      worksheetPartnerCode: "FANK",
    },
    department: {
      id: "department-1",
      parentId: null,
      code: "BIO",
      name: "Biodóm",
      isActive: true,
    },
    createdBy: { displayName: "Teszt Elek" },
    assignees: [],
    // A MEZO KOTELEZO A SOR TIPUSABAN: elhagyhatokent a lekepezes CSENDBEN
    // `undefined`-ot adna a kozos tipusnak, es a hiba a kepernyon jelenne meg.
    assets: [],
    versions: [versionRow()],
    ...overrides,
  };
}

/**
 * EGY LAP, AMI ALAIRHATO -- vagyis VAN folotte hibajegy.
 *
 * A `worksheetRow()` alapbol jegy NELKULI, es ez helyes: a lap tenyleg
 * keletkezhet jegy nelkul. Az ALAIRAS viszont 2026-09-21 ota jegyhez kotott
 * (Balazs 5. szabalya), tehat az alairast mero tesztek ezt a sort hasznaljak.
 * A kettot KULON tartjuk, hogy a jegy nelkuli alapeset tovabbra is mert
 * maradjon -- lasd a "jegy nelkul nem irhato ala" allitast.
 */
function alairhatoLap() {
  return worksheetRow({
    serviceJobId: "job-1",
    serviceJob: { id: "job-1", jobNumber: "HJ-2026-001" },
  } as Partial<WorksheetDetailRow>);
}

function repository(
  overrides: Partial<Record<keyof WorksheetsRepository, unknown>> = {},
) {
  return {
    detail: async () => worksheetRow(),
    customer: async () => ({
      id: "customer-1",
      customerNumber: "VEVO-1",
      displayName: "Fővárosi Állat- És Növénykert",
      worksheetPartnerCode: "FANK",
      isActive: true,
    }),
    department: async () => ({
      id: "department-1",
      customerId: "customer-1",
      code: "BIO",
      isActive: true,
    }),
    existingAssetIds: async () => new Set<string>(),
    assignableUserIds: async (ids: readonly string[]) => new Set(ids),
    currentAssigneeIds: async () => new Set<string>(),
    createDraft: async () => "worksheet-1",
    replaceDraftContent: async () => true,
    close: async () => ({ ok: true }),
    amend: async () => ({ ok: true, version: 2 }),
    sign: async () => ({ ok: true, autoTicket: null }),
    ...overrides,
  } as unknown as WorksheetsRepository;
}

function contentDto(): CreateWorksheetDto {
  return {
    customerId: "customer-1",
    departmentId: "department-1",
    subject: "Cápasuli kompresszorok bevizsgálása",
    lines: [
      {
        description: "Kompresszor bevizsgálás",
        quantity: 2,
        unit: "óra",
        unitNet: 15000,
        vatRatePercent: 27,
      },
    ],
  };
}

describe("WorksheetsService", () => {
  it("refuses to close a worksheet whose partner has no abbreviation", async () => {
    const service = new WorksheetsService(
      repository({
        close: async () => ({ ok: false, reason: "PARTNER_CODE_MISSING" }),
      }),
    );
    await assert.rejects(
      service.close("worksheet-1", BELSOS_KERO),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes("rövidítés"),
    );
  });

  it("refuses to close a worksheet without lines", async () => {
    const service = new WorksheetsService(
      repository({ close: async () => ({ ok: false, reason: "NO_LINES" }) }),
    );
    await assert.rejects(
      service.close("worksheet-1", BELSOS_KERO),
      BadRequestException,
    );
  });

  it("keeps a closed worksheet out of the draft editor", async () => {
    const service = new WorksheetsService(
      repository({
        detail: async () =>
          worksheetRow({
            number: "BIO-2026-001",
            numberYear: 2026,
            sequence: 1,
            versions: [
              versionRow({
                status: "AWAITING_SIGNATURE",
                closedAt: new Date("2026-06-16T08:00:00.000Z"),
              }),
            ],
          }),
      }),
    );
    await assert.rejects(
      service.updateDraft(
        "worksheet-1",
        contentDto() as UpdateWorksheetDraftDto,
        { id: "user-1", customerId: null, supplierId: null } as never,
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message.includes("új verziót"),
    );
  });

  it("refuses a new version while the worksheet is still a draft", async () => {
    const service = new WorksheetsService(
      repository({ amend: async () => ({ ok: false, reason: "NOT_CLOSED" }) }),
    );
    const input: AmendWorksheetDto = {
      ...contentDto(),
      changeReason: "Az ügyfél kérte a mennyiség javítását.",
    };
    await assert.rejects(
      service.amend("worksheet-1", input, "user-1"),
      ConflictException,
    );
  });

  it("refuses a signature on a version that is not awaiting one", async () => {
    const service = new WorksheetsService(
      repository({
        detail: async () => alairhatoLap(),
        sign: async () => ({ ok: false, reason: "NOT_AWAITING_SIGNATURE" }),
      }),
    );
    await assert.rejects(
      service.sign(
        "worksheet-1",
        { decision: "ACCEPTED", signerName: "Kovács Béla" },
        BELSOS_KERO,
      ),
      ConflictException,
    );
  });

  it("refuses a department that belongs to another partner", async () => {
    const service = new WorksheetsService(
      repository({
        department: async () => ({
          id: "department-9",
          customerId: "customer-9",
          code: "PPU",
          isActive: true,
        }),
      }),
    );
    await assert.rejects(
      service.create(contentDto(), BELSOS_KERO),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes("alegység"),
    );
  });

  /**
   * EGY ARCHIVALT ALEGYSEGRE NEM LEHET UJ LAPOT NYITNI.
   *
   * AZ ORZO 2026-09-02-IG ELMELETI VOLT: az `isActive` mezot semmi nem tudta
   * `false`-ra allitani, tehat ez az ag SOHA nem sult el. A partner-oldali
   * archivalas (`PATCH /suppliers/:id/units/:unitId`) allitja elo eloszor azt
   * az allapotot, amire ez a feltétel var -- ez az elso VALODI meres rola.
   *
   * ES A `createDraft` HIANYAT IS ALLITJUK, nem csak a kivetelt: egy elutasitas,
   * ami kozben mar irt, ugyanolyan hiba, mint egy elmaradt elutasitas -- csak
   * nehezebb eszrevenni, mert a hibauzenet ott all mellette.
   */
  it("refuses a new worksheet on an archived unit, before writing anything", async () => {
    let drafted = 0;
    const service = new WorksheetsService(
      repository({
        department: async () => ({
          id: "department-1",
          customerId: "customer-1",
          code: "BIO",
          isActive: false,
        }),
        createDraft: async () => {
          drafted += 1;
          return "worksheet-1";
        },
      }),
    );

    await assert.rejects(
      service.create(contentDto(), BELSOS_KERO),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes("nem aktív"),
    );
    assert.equal(drafted, 0, "az elutasitas ELOTT nem szabad piszkozatot irni");
  });

  /**
   * The id is the partner's mirror customer row, and every path that reaches
   * here started from a partner: the partner page, or the worksheet's partner
   * picker. Telling the reader the customer was not found names a record they
   * never chose.
   */
  it("names the partner, not the customer, when the record is missing", async () => {
    const service = new WorksheetsService(
      repository({ customer: async () => null }),
    );
    await assert.rejects(
      service.create(contentDto(), BELSOS_KERO),
      (error: unknown) =>
        error instanceof NotFoundException &&
        error.message.includes("partner") &&
        !/vev[őo]/i.test(error.message),
    );
  });

  it("refuses a line that points at an unknown asset", async () => {
    const input = contentDto();
    input.lines[0]!.assetId = "asset-missing";
    const service = new WorksheetsService(
      repository({ existingAssetIds: async () => new Set<string>() }),
    );
    await assert.rejects(
      service.create(input, BELSOS_KERO),
      (error: unknown) =>
        error instanceof BadRequestException &&
        error.message.includes("eszköz"),
    );
  });

  it("has nothing to compare on the first version", async () => {
    const service = new WorksheetsService(repository());
    await assert.rejects(
      service.diff("worksheet-1", 1, { kind: "internal" }),
      BadRequestException,
    );
  });

  it("answers who changed what and why between two versions", async () => {
    const service = new WorksheetsService(
      repository({
        detail: async () =>
          worksheetRow({
            number: "BIO-2026-001",
            numberYear: 2026,
            sequence: 1,
            versions: [
              versionRow({
                id: "version-2",
                version: 2,
                status: "AWAITING_SIGNATURE",
                changeReason: "Az ügyfél kérte a mennyiség javítását.",
                closedAt: new Date("2026-06-20T08:00:00.000Z"),
                createdBy: { displayName: "Nagy Anna" },
                lines: [
                  {
                    ...versionRow().lines[0]!,
                    id: "line-2",
                    worksheetVersionId: "version-2",
                    quantity: decimal("3"),
                    netAmount: decimal("45000"),
                  },
                ],
                netAmount: decimal("45000"),
              }),
              versionRow({
                status: "SIGNED",
                closedAt: new Date("2026-06-16T08:00:00.000Z"),
              }),
            ],
          }),
      }),
    );

    const diff = await service.diff("worksheet-1", 2, { kind: "internal" });
    assert.equal(diff.fromVersion, 1);
    assert.equal(diff.toVersion, 2);
    assert.equal(diff.changedByName, "Nagy Anna");
    assert.equal(diff.changeReason, "Az ügyfél kérte a mennyiség javítását.");
    assert.deepEqual(
      diff.changes.map((change) => change.field),
      ["netAmount", "lines.1.quantity", "lines.1.netAmount"],
    );
  });

  /**
   * AZ ELUTASÍTÁS OKA KÖTELEZŐ (Balázs döntése, 2026-08-26), ÉS A SZERVEREN AZ.
   *
   * Indok nélkül a visszautasítás annyit mond, hogy „nem", és sem a lapon
   * dolgozó szerelő, sem a hibajegy kezelője nem tudja, mit kell javítani. A
   * felületen kötelezővé tett mező nem elég: a végpont a felületet megkerülve is
   * hívható, és akkor a lapon egy néma elutasítás állna.
   *
   * A tároló hívása is állítás: az elutasításnak EL SEM KELL JUTNIA odáig.
   */
  it("refuses a rejection with no reason, before it reaches the store", async () => {
    let signCalled = false;
    const service = new WorksheetsService(
      repository({
        sign: async () => {
          signCalled = true;
          return { ok: true, autoTicket: null };
        },
      }),
    );

    await assert.rejects(
      service.sign(
        "worksheet-1",
        { decision: "REJECTED", signerName: "Kovács Béla" },
        BELSOS_KERO,
      ),
      BadRequestException,
    );
    assert.equal(signCalled, false);
  });

  it("treats a reason of only whitespace as no reason", async () => {
    const service = new WorksheetsService(repository());

    await assert.rejects(
      service.sign(
        "worksheet-1",
        { decision: "REJECTED", signerName: "Kovács Béla", note: "   " },
        BELSOS_KERO,
      ),
      BadRequestException,
    );
  });

  it("lets a rejection through once it says why", async () => {
    let received: { note?: string | null } | null = null;
    const service = new WorksheetsService(
      repository({
        detail: async () => alairhatoLap(),
        sign: async (input: { note?: string | null }) => {
          received = input;
          return { ok: true, autoTicket: null };
        },
      }),
    );

    await service.sign(
      "worksheet-1",
      {
        decision: "REJECTED",
        signerName: "Kovács Béla",
        note: "A 3. sor mennyisége nem egyezik a leszállítottal.",
      },
      BELSOS_KERO,
    );

    assert.equal(
      (received as { note?: string | null } | null)?.note,
      "A 3. sor mennyisége nem egyezik a leszállítottal.",
    );
  });

  /**
   * AZ ELFOGADÁS ÚTJA VÁLTOZATLAN. Ha az indok ott is kötelezővé válna, a
   * szabály nem szigorúbb lenne, hanem MÁS, és a partner az aláírásnál akadna el.
   */
  it("leaves acceptance without a note exactly as it was", async () => {
    const service = new WorksheetsService(
      repository({ detail: async () => alairhatoLap() }),
    );

    await service.sign(
      "worksheet-1",
      { decision: "ACCEPTED", signerName: "Kovács Béla" },
      BELSOS_KERO,
    );
  });

  /**
   * A BEKOTES ALLITASA, NEM A SZABALYE. A dontest a `worksheet-auto-ticket.spec.ts` meri, a tranzakciot az
   * integracios spec; ez azt meri, hogy a szolgaltatas a ket hatokort KULON viszi tovabb.
   *
   * A LAP ITT AZ ALAPERTELMEZETT SOR, ami jegy NELKULI. Luca es Balazs 2026-11-20-i kerese ota a belso kollega
   * utjan ez nem megallas, hanem jegynyitas: a szolgaltatas engedi a tarba, es jelzi, hogy ott nyilhat jegy.
   */
  it("jegy nelkuli lapot a belso kollega alairhat: a tar nyitja a jegyet", async () => {
    let received: { openTicketIfMissing?: boolean } | null = null;
    const service = new WorksheetsService(
      repository({
        sign: async (input: { openTicketIfMissing?: boolean }) => {
          received = input;
          return {
            ok: true,
            autoTicket: { id: "job-9", jobNumber: "HJ-2026-009" },
          };
        },
      }),
    );
    await service.sign(
      "worksheet-1",
      { decision: "ACCEPTED", signerName: "Kovács Béla" },
      BELSOS_KERO,
    );
    assert.equal(
      (received as { openTicketIfMissing?: boolean } | null)
        ?.openTicketIfMissing,
      true,
    );
  });

  it("a partner utja valtozatlan: jegy nelkul a regi mondat, a tarig el sem jut", async () => {
    let called = false;
    const service = new WorksheetsService(
      repository({
        sign: async () => {
          called = true;
          return { ok: true, autoTicket: null };
        },
      }),
    );
    await assert.rejects(
      service.sign(
        "worksheet-1",
        { decision: "ACCEPTED", signerName: "Kovács Béla" },
        {
          id: "partner-1",
          customerId: "customer-1",
          supplierId: null,
        } as never,
      ),
      (hiba: unknown) =>
        hiba instanceof BadRequestException &&
        /hiányzik hozzá a hibajegy\. Szólj nekünk, és pótoljuk\./.test(
          hiba.message,
        ),
    );
    assert.equal(called, false);
  });

  it("a karbantartasi laphoz kotott lap jegy nelkul alairhato, es az ertesites a KT feladat nyitojahoz megy", async () => {
    const ertesitesek: unknown[] = [];
    const service = new WorksheetsService(
      repository({
        sign: async () => ({
          ok: true,
          autoTicket: null,
          maintenanceJobId: "kt-job-1",
        }),
      }),
      undefined,
      undefined,
      {
        notifyWorksheetSigned: (bemenet: unknown) => {
          ertesitesek.push(bemenet);
        },
      } as never,
    );
    await service.sign(
      "worksheet-1",
      { decision: "ACCEPTED", signerName: "Kovács Béla" },
      BELSOS_KERO,
    );
    assert.deepEqual(ertesitesek, [
      { serviceJobId: "kt-job-1", actorUserId: "user-1" },
    ]);
  });

  it("jegy es KT-kotes nelkul az alairas nem kuld ertesitest", async () => {
    const ertesitesek: unknown[] = [];
    const service = new WorksheetsService(repository(), undefined, undefined, {
      notifyWorksheetSigned: (bemenet: unknown) => {
        ertesitesek.push(bemenet);
      },
    } as never);
    await service.sign(
      "worksheet-1",
      { decision: "ACCEPTED", signerName: "Kovács Béla" },
      BELSOS_KERO,
    );
    assert.deepEqual(ertesitesek, []);
  });

  it("reports a missing worksheet as not found", async () => {
    const service = new WorksheetsService(
      repository({ detail: async () => null }),
    );
    await assert.rejects(
      service.detail("worksheet-9", { kind: "internal" }),
      NotFoundException,
    );
  });

  /**
   * A HÁROM ÜZENET AZ, AMI A HÍVÓHOZ ELJUT, tehát azt kell állítani, nem a
   * dobott hibát. A megkülönböztetés nem stílus: ennek a hibaosztálynak MAGA a
   * félrevezetés a lényege, mert a mai (javítás előtti) alakban egy vevő nevét
   * kapja az, aki egy szállító kódjába ütközött. Egy üzenet, ami csak a nevet
   * mondja, ugyanoda küldené a keresőt: rossz listába.
   */
  it("names the customer that holds the code", async () => {
    const service = new WorksheetsService(
      repository({
        setPartnerCode: async () => {
          throw new Error("PARTNER_CODE_TAKEN_BY_CUSTOMER:Fankó Kft.");
        },
      }),
    );
    await assert.rejects(
      service.setPartnerCode(BELSOS_KERO, "customer-1", {
        partnerCode: "FANK",
      }),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message.includes("vevő") &&
        error.message.includes("Fankó Kft."),
    );
  });

  it("names the supplier that holds the code, and says it is a supplier", async () => {
    const service = new WorksheetsService(
      repository({
        setPartnerCode: async () => {
          throw new Error("PARTNER_CODE_TAKEN_BY_SUPPLIER:Kék Bolygó Kft.");
        },
      }),
    );
    await assert.rejects(
      service.setPartnerCode(BELSOS_KERO, "customer-1", {
        partnerCode: "FANK",
      }),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message.includes("szállító") &&
        error.message.includes("Kék Bolygó Kft."),
    );
  });

  /**
   * AZ UTOLSÓ FÉK ÜZENETE. Ez az ág az adatbázis egyedi indexére felel, és a
   * kód-ellenőrzések után ritkán fut -- de nem soha, mert két párhuzamos írás
   * között ez marad az egyetlen. Épp ezért kell igazat mondania: aki ide eljut,
   * először találkozik vele, és nincs kihez fordulnia.
   *
   * AMIT AZ ÁLLÍTÁS RÖGZÍT, ÉS AMIÉRT KÉT FELE VAN: hogy a tiltás megmaradt, és
   * hogy a hozzá tartozó INDOKLÁS eltűnt. Az indoklás („a munkalap-számnak
   * egyértelműen kell azonosítania a partnert") a #182 óta hamis: a szám nem
   * hordozza a rövidítést. A hiányt külön kell állítani, mert egy mondat, amiből
   * kivettünk egy tagmondatot, a maradékra nézve ugyanúgy zöld.
   *
   * Ebben az üzenetben nincs behelyettesített próbaadat, tehát a ma reggeli
   * csapda (a bábu neve fedi az állított szót) itt fel sem merül.
   */
  it("keeps the database backstop honest about what it refuses", async () => {
    const service = new WorksheetsService(
      repository({
        setPartnerCode: async () => {
          throw new Prisma.PrismaClientKnownRequestError("duplicate", {
            code: "P2002",
            clientVersion: "6.19.3",
          });
        },
      }),
    );
    await assert.rejects(
      service.setPartnerCode(BELSOS_KERO, "customer-1", {
        partnerCode: "FANK",
      }),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message.includes("Válassz másikat") &&
        !error.message.includes("azonosítania"),
    );
  });

  /** Az elutasítás önmagában zsákutca lenne: a hívó azt hinné, hogy hibázott.
   * Az üzenetnek meg kell mondania, hol tartozik a kód. */
  it("sends the caller to the partner screen for a mirror row", async () => {
    const service = new WorksheetsService(
      repository({
        setPartnerCode: async () => {
          throw new Error("PARTNER_CODE_MIRROR_ROW:Fankó Kft.");
        },
      }),
    );
    await assert.rejects(
      service.setPartnerCode(BELSOS_KERO, "customer-1", {
        partnerCode: "FANK",
      }),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message.includes("Fankó Kft.") &&
        error.message.includes("partner adatlapján"),
    );
  });
});

describe("WorksheetsService.create és a felelősök", () => {
  /**
   * AZ IRODA NYIT LAPOT A SZERELŐNEK, tehát a kiosztás abban a pillanatban
   * ismert, amikor a lap megszületik. Külön lépésre bízva a felvivő azt hiszi,
   * kiadta a munkát, közben a lap senki listáján nem jelenik meg -- és erről
   * semmi nem szól, mert a kiosztatlan lap nem hibás állapot.
   */
  it("writes the assignees together with the draft", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(
      { ...contentDto(), assigneeIds: ["user-7", "user-8"] },
      BELSOS_KERO,
    );

    assert.deepEqual((received as { assigneeIds?: string[] }).assigneeIds, [
      "user-7",
      "user-8",
    ]);
  });

  it("still creates a sheet nobody is assigned to yet", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(contentDto(), BELSOS_KERO);

    assert.deepEqual((received as { assigneeIds?: string[] }).assigneeIds, []);
  });

  /**
   * A LAP A JEGY ALA NYITHATO, EGY HIVASBAN.
   *
   * A `serviceJobId` a `createDraft` bemeneteig jut el, tehat a lap es a jegy
   * alatti besorolas EGY tranzakcioban keletkezik. Ket hivasban a masodik fele
   * elbukhatna, es epp az a jegy nelkuli lap maradna, amit senki nem keresne.
   */
  it("a jegy alá nyitott lap egy hívásban kapja meg a jegyet", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        ticketPartner: async () => ({ customerId: "customer-1" }),
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(
      { ...contentDto(), serviceJobId: "job-1" },
      BELSOS_KERO,
    );

    assert.equal(
      (received as { serviceJobId?: string | null }).serviceJobId,
      "job-1",
    );
  });

  /**
   * A MUNKALAP A KARBANTARTÁSI LAP FELELŐSEIT KÖVETI, HA A NYITÁSKOR PONTOSAN AZOK A FELELŐSEI (kártya d91005e9). MI
   * PIROSÍT: a követés hibajegy alatt vagy jegy nélkül; egy másképp kiosztott (vagy részben egyező) lista követőnek
   * számít; az üres lista egy kiosztatlan karbantartási lap alatt nem követő (a rendszer által nyitott lap ilyen); a
   * sorrend számít az egyezésnél.
   */
  describe("a karbantartási lap felelőseinek követése", () => {
    const open = async (
      ticket: unknown,
      assigneeIds: string[] | undefined,
      withJob = true,
    ) => {
      let received: unknown = null;
      const service = new WorksheetsService(
        repository({
          ticketPartner: async () => ticket as never,
          assignableUserIds: async (ids: readonly string[]) => new Set(ids),
          currentAssigneeIds: async () => new Set<string>(),
          createDraft: async (input: unknown) => {
            received = input;
            return "worksheet-1";
          },
        }),
      );
      await service.create(
        {
          ...contentDto(),
          ...(withJob ? { serviceJobId: "job-1" } : {}),
          ...(assigneeIds ? { assigneeIds } : {}),
        },
        BELSOS_KERO,
      );
      return (received as { followsJobAssignees?: boolean })
        .followsJobAssignees;
    };
    const lap = (kind: string, ids: string[]) => ({
      customerId: "customer-1",
      kind,
      assignees: ids.map((userId) => ({ userId })),
    });

    it("a lap felelőseivel azonos lista követő, sorrendtől függetlenül", async () => {
      assert.equal(
        await open(lap("MAINTENANCE", ["a", "b"]), ["b", "a"]),
        true,
      );
    });

    it("más lista, részben egyező, vagy több/kevesebb nem követő", async () => {
      assert.equal(await open(lap("MAINTENANCE", ["a", "b"]), ["a"]), false);
      assert.equal(await open(lap("MAINTENANCE", ["a"]), ["a", "b"]), false);
      assert.equal(
        await open(lap("MAINTENANCE", ["a", "b"]), ["a", "c"]),
        false,
      );
    });

    it("a kiosztatlan karbantartási lap alá kiosztatlanul nyitott lap követő (a rendszer által nyitott lap ilyen)", async () => {
      assert.equal(await open(lap("MAINTENANCE", []), undefined), true);
      assert.equal(await open(lap("MAINTENANCE", []), []), true);
    });

    it("hibajegy alatt, jegy nélkül és ismeretlen jegynél önálló, ha az azonos lista is", async () => {
      assert.equal(await open(lap("REPAIR", ["a"]), ["a"]), false);
      assert.equal(await open(lap("MAINTENANCE", ["a"]), ["a"], false), false);
    });
  });

  /**
   * A HELYSZINI ROGZITES KULCSA A TAROLOIG JUT EL.
   *
   * A telefon sorba teszi a lapot, es a sor a halozati hibat ujraprobalja. Ha a
   * kulcs itt elveszne, az ujrakuldes MASODIK munkalapot hozna letre -- es a
   * javitas tovabbra is "mukodne", mert a szolgaltatas hibatlanul lefutna.
   */
  it("a művelet-azonosító eljut a tárolóig", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(
      { ...contentDto(), clientOperationId: "worksheet-create:abc:123" },
      BELSOS_KERO,
    );

    assert.equal(
      (received as { clientOperationId?: string }).clientOperationId,
      "worksheet-create:abc:123",
    );
  });

  /**
   * TESTVER-KONTROLL: KULCS NELKUL a mezo `undefined` marad, nem ures sztring.
   *
   * A webes felvitel nem kuld kulcsot. Egy ures sztring az EGYEDI indexen
   * masodszor elbukna, tehat a MASODIK webes felvitel hasalna el -- csendben,
   * es olyan hibaval, ami a telefonrol szol.
   */
  it("kulcs nélkül a mező üresen marad, nem üres sztringként", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(contentDto(), BELSOS_KERO);

    assert.equal(
      (received as { clientOperationId?: string }).clientOperationId,
      undefined,
    );
  });

  /**
   * TESTVER-KONTROLL: JEGY NELKUL A LAP UGYANUGY LETREJON.
   *
   * A lap keletkezhet jegy nelkul -- ez nem kivetel, hanem az egyik rendes ut.
   * Ha egy celzott rontas ezt is pirosra dontene, akkor nem a jegy-ellenorzest
   * mernenk, hanem a letrehozast magat.
   */
  it("jegy nélkül a lap ugyanúgy létrejön, null jeggyel", async () => {
    let received: unknown = null;
    const service = new WorksheetsService(
      repository({
        createDraft: async (input: unknown) => {
          received = input;
          return "worksheet-1";
        },
      }),
    );

    await service.create(contentDto(), BELSOS_KERO);

    assert.equal(
      (received as { serviceJobId?: string | null }).serviceJobId,
      null,
    );
  });

  /**
   * A HAROM ELUTASITAS KULON MONDATTAL, ES MINDHAROMNAL A `createDraft` HIANYAT
   * IS ALLITJUK. Egy orzot nem az bizonyit, hogy szol, hanem hogy NEM TORTENT
   * SEMMI -- enelkul azt mernenk, hogy a szoveg megvan, nem azt, hogy a lap nem
   * jott letre.
   */
  it("ismeretlen jegyre nem hoz létre lapot", async () => {
    let created = false;
    const service = new WorksheetsService(
      repository({
        ticketPartner: async () => undefined,
        createDraft: async () => {
          created = true;
          return "worksheet-1";
        },
      }),
    );

    await assert.rejects(
      service.create(
        { ...contentDto(), serviceJobId: "hianyzik" },
        BELSOS_KERO,
      ),
      /hibajegy vagy karbantartási lap nem található/,
    );
    assert.equal(created, false);
  });

  it("partner nélküli jegy alá nem nyit lapot, és a partnert kéri", async () => {
    let created = false;
    const service = new WorksheetsService(
      repository({
        ticketPartner: async () => ({ customerId: null }),
        createDraft: async () => {
          created = true;
          return "worksheet-1";
        },
      }),
    );

    await assert.rejects(
      service.create({ ...contentDto(), serviceJobId: "job-1" }, BELSOS_KERO),
      /még nincs partner/,
    );
    assert.equal(created, false);
  });

  it("eltérő partnerű jegy alá nem nyit lapot", async () => {
    let created = false;
    const service = new WorksheetsService(
      repository({
        ticketPartner: async () => ({ customerId: "customer-2" }),
        createDraft: async () => {
          created = true;
          return "worksheet-1";
        },
      }),
    );

    await assert.rejects(
      service.create({ ...contentDto(), serviceJobId: "job-1" }, BELSOS_KERO),
      /nem egyezik a hibajegyével/,
    );
    assert.equal(created, false);
  });

  /**
   * AZ ELLENŐRZÉS A LÉTREHOZÁS ELŐTT FUT. Fordított sorrendben egy elgépelt
   * azonosító már meglévő lapot hagyna félkészen -- és a felvivő a hibaüzenetből
   * nem tudná, hogy a lap közben létrejött.
   */
  it("refuses an unknown colleague before anything is written", async () => {
    let created = false;
    const service = new WorksheetsService(
      repository({
        assignableUserIds: async () => new Set<string>(),
        createDraft: async () => {
          created = true;
          return "worksheet-1";
        },
      }),
    );

    await assert.rejects(
      service.create(
        { ...contentDto(), assigneeIds: ["nem-letezik"] },
        BELSOS_KERO,
      ),
      BadRequestException,
    );
    assert.equal(created, false);
  });

  /**
   * AZ ÉRTESÍTÉS A TÁROLÁS UTÁN MEGY KI, ugyanabban a sorrendben, mint a
   * későbbi kiosztásnál: egy értesítés olyan lapról, ami végül nem jött létre,
   * a szerelőt küldené el hiába.
   */
  it("tells the assigned colleagues, once the sheet exists", async () => {
    const notified: Array<{ worksheetId: string; userIds: string[] }> = [];
    const service = new WorksheetsService(repository(), {
      notifyWorksheetAssignment: (input: {
        worksheetId: string;
        userIds: string[];
      }) => {
        notified.push(input);
      },
    } as never);

    await service.create(
      { ...contentDto(), assigneeIds: ["user-7"] },
      BELSOS_KERO,
    );

    assert.equal(notified.length, 1);
    assert.deepEqual(notified[0]?.userIds, ["user-7"]);
  });

  it("stays quiet when nobody was assigned", async () => {
    let calls = 0;
    const service = new WorksheetsService(repository(), {
      notifyWorksheetAssignment: () => {
        calls += 1;
      },
    } as never);

    await service.create(contentDto(), BELSOS_KERO);

    assert.equal(calls, 0);
  });
});

/**
 * AZ ATADAS IRASA -- A LANC UTOLSO, HIANYZO SZEME.
 *
 * A mezo 2026-09-02 ota all a semaban, az API OLVASSA, a felulet KIRAJZOLJA,
 * es 2026-09-21-ig SEMMI nem irta: tiz hivatkozas a nem-teszt kodban, mind
 * olvasas vagy tipus-deklaracio, iras NULLA. Ez a blokk az irast meri.
 */
describe("WorksheetsService.setHandedOver", () => {
  const BELSOS: AuthenticatedUser = {
    id: "user-1",
    email: "szerelo@acropora.hu",
    displayName: "Kiss Péter",
    role: "SERVICE",
    customerId: null,
    supplierId: null,
  };

  const PARTNER: AuthenticatedUser = {
    id: "user-partner",
    email: "kapcsolat@partner.hu",
    displayName: "Partner Kapcsolattartó",
    role: "PARTNER_SERVICE",
    customerId: "customer-1",
    supplierId: null,
  };

  function figyeloTarolo(overrides: Record<string, unknown> = {}) {
    const irasok: { id: string; handover: WorksheetHandover }[] = [];
    const repo = repository({
      setHandedOver: async (id: string, handover: WorksheetHandover) => {
        irasok.push({ id, handover });
      },
      ...overrides,
    });
    return { repo, irasok };
  }

  it("rögzíti az átadás időpontját és azt, ki adta át", async () => {
    const { repo, irasok } = figyeloTarolo();
    await new WorksheetsService(repo).setHandedOver(
      "worksheet-1",
      true,
      BELSOS,
    );

    assert.equal(irasok.length, 1);
    const iras = irasok[0]?.handover;
    assert.equal(iras?.handedOver, true);
    assert.ok(iras?.handedOver === true && iras.at instanceof Date);
    assert.equal(iras?.handedOver === true ? iras.byUserId : null, "user-1");
  });

  it("visszavonáskor MIND A KÉT mezőt törli, nem csak a dátumot", async () => {
    const { repo, irasok } = figyeloTarolo();
    await new WorksheetsService(repo).setHandedOver(
      "worksheet-1",
      false,
      BELSOS,
    );

    /*
      A VISSZAVONAS AGA NEM HORDOZ NEVET, ES EZT A TIPUS TARTJA. Egy ottmaradt
      nev azt allitana, hogy valaki atadta a lapot, kozben a datum szerint nem
      adtuk at -- es a kepernyo a NEVET irja ki. Az elso valtozatban a
      szolgaltatas MINDIG atadta a sajat azonositojat, es a torlest a tarolo
      vegezte egy masodik feltetellel: ez az allitas epp azt fogta meg.
    */
    assert.equal(irasok[0]?.handover.handedOver, false);
    assert.equal(Object.keys(irasok[0]?.handover ?? {}).length, 1);
  });

  /*
    A KAPU BIZONYITEKA AZ, HOGY NEM TORTENT SEMMI -- nem a hibauzenet.
    Egy orzo, ami szol ES kozben atengedi a muveletet, pontosan igy nezne ki
    kivulrol: a hivo hibat kap, a sor megis megvaltozik. Ezert all itt ket
    allitas, es a masodik a fontosabb.
  */
  it("partner hatókörű hívót elutasít, ÉS nem ír semmit", async () => {
    const { repo, irasok } = figyeloTarolo();
    await assert.rejects(
      new WorksheetsService(repo).setHandedOver("worksheet-1", true, PARTNER),
      NotFoundException,
    );
    assert.equal(irasok.length, 0);
  });

  /*
    ISMERT POZITIV KONTROLL A FENTI TAGADAS MELLE. Enelkul a "nem irt semmit"
    allitas egy olyan tarolon is zold lenne, ami SOHA nem ir -- a nulla a
    figyelo tulajdonsaga is lehetne, nem a kapue. Ez a sor bizonyitja, hogy
    ugyanaz a figyelo TUD szamolni, amikor van mit.
  */
  it("a figyelő ugyanezen az úton MÉR egy belsős írást (pozitív kontroll)", async () => {
    const { repo, irasok } = figyeloTarolo();
    await new WorksheetsService(repo).setHandedOver(
      "worksheet-1",
      true,
      BELSOS,
    );
    assert.equal(irasok.length, 1);
  });

  it("a részletlap kiadja az átadás idejét ÉS az átadó nevét", async () => {
    const { repo } = figyeloTarolo({
      detail: async () =>
        worksheetRow({
          handedOverAt: new Date("2026-09-21T10:00:00.000Z"),
          handedOverById: "user-1",
          handedOverBy: { displayName: "Kiss Péter" },
        }),
    });
    const detail = await new WorksheetsService(repo).setHandedOver(
      "worksheet-1",
      true,
      BELSOS,
    );

    assert.equal(detail.handedOverAt, "2026-09-21T10:00:00.000Z");
    assert.equal(detail.handedOverByName, "Kiss Péter");
  });

  /*
    A DATUM TULELI AZ ATADO TORLESET, es ezt ki kell mondani: a semaban a
    kapcsolat `onDelete: SetNull`, tehat egy azota torolt kollega neve
    eltunik, az ATADAS TENYE viszont megmarad. Ha a felulet a ket mezot
    osszevonna ("nincs nev -> nem volt atadas"), epp azt a lapot allitana
    vissza nalunk levonek, amit visszaadtunk.
  */
  it("átadottnak mutatja a lapot akkor is, ha az átadó neve már nincs meg", async () => {
    const { repo } = figyeloTarolo({
      detail: async () =>
        worksheetRow({
          handedOverAt: new Date("2026-09-21T10:00:00.000Z"),
          handedOverById: null,
          handedOverBy: null,
        }),
    });
    const detail = await new WorksheetsService(repo).setHandedOver(
      "worksheet-1",
      true,
      BELSOS,
    );

    assert.equal(detail.handedOverAt, "2026-09-21T10:00:00.000Z");
    assert.equal(detail.handedOverByName, null);
  });
});

/*
  A KARBANTARTÁS A TELEFONON, A SZOLGÁLTATÁS OLDALÁN (kártya 593d8014). MI PIROSÍT: ha a sorból újraküldött kép második sort hoz létre, vagy
  egy másik lap kulcsa csendben átmegy; ha a fázisos kép egy eszközös lapon nem kötődik az eszközhöz, vagy idegen eszköz kerülhet rá; ha a
  késve beérkező fázisos kép után a lezárt, nem aláírt lap PDF-je nem rajzolódik újra (vagy archív sort hagy), illetve ha az aláírt lap
  automatikusan újrarajzolódik; ha egy újraküldött kezdés felülírja az első időpontot; ha a befejezés a leírást nem a piszkozat
  verzióba írja, vagy a sorból előbb beérő befejezés nem pótolja a kezdést; ha partner kezdhet.
*/
describe("WorksheetsService: karbantartás a telefonon", () => {
  const KEP = {
    originalname: "kep.jpg",
    mimetype: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  } as unknown as Express.Multer.File;
  const egyEszkozos = () =>
    worksheetRow({
      assets: [
        {
          id: "wa-1",
          assetId: "asset-1",
          createdAt: CREATED_AT,
          asset: { assetNumber: "E-1", name: "Szűrő" },
        },
      ],
    } as Partial<WorksheetDetailRow>);

  function feltolto(
    overrides: Partial<Record<keyof WorksheetsRepository, unknown>> = {},
  ) {
    const irasok: Record<string, unknown>[] = [];
    const ujrarajzolasok: unknown[] = [];
    const service = new WorksheetsService(
      repository({
        detail: async () => egyEszkozos(),
        documentBytesInUse: async () => 0,
        documentByClientOperationId: async () => null,
        addDocument: async (input: Record<string, unknown>) => {
          irasok.push(input);
          return { id: "doc-1" };
        },
        regenerateIssuedSheet: async (_id: string, input: unknown) => {
          ujrarajzolasok.push(input);
          return { ok: true, changed: true };
        },
        ...overrides,
      }),
      undefined,
      new InMemoryDocumentStore(),
    );
    return { service, irasok, ujrarajzolasok };
  }

  it("a fázisos kép egy eszközös lapon az eszközhöz kötődik, a kulccsal együtt", async () => {
    const { service, irasok } = feltolto();
    await service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
      null,
      { phase: "BEFORE", clientOperationId: "wsph-0001-abcd" },
    );
    assert.equal(irasok.length, 1);
    assert.equal(irasok[0]!.phase, "BEFORE");
    assert.equal(irasok[0]!.assetId, "asset-1");
    assert.equal(irasok[0]!.clientOperationId, "wsph-0001-abcd");
  });

  it("idegen eszközre 400, és nem ír", async () => {
    const { service, irasok } = feltolto();
    await assert.rejects(
      service.addDocument(
        "worksheet-1",
        "PHOTO",
        KEP,
        "user-1",
        { kind: "internal" },
        null,
        { phase: "AFTER", assetId: "asset-9" },
      ),
      BadRequestException,
    );
    assert.equal(irasok.length, 0);
  });

  it("az újraküldött kép a korábbi sort kapja; más lap kulcsára 409", async () => {
    const korabbi = { id: "doc-0", phase: "AFTER" };
    const { service, irasok } = feltolto({
      documentByClientOperationId: async () => ({
        worksheetId: "worksheet-1",
        uploadedById: "user-1",
        document: korabbi,
      }),
    });
    const valasz = await service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
      null,
      { phase: "AFTER", clientOperationId: "wsph-0001-abcd" },
    );
    assert.equal(valasz, korabbi);
    assert.equal(irasok.length, 0);
    await assert.rejects(
      service.addDocument(
        "worksheet-2",
        "PHOTO",
        KEP,
        "user-1",
        { kind: "internal" },
        null,
        { phase: "AFTER", clientOperationId: "wsph-0001-abcd" },
      ),
      ConflictException,
    );
  });

  it("lezárt, nem aláírt lapon a késői fázisos kép újrarajzolja a PDF-et, archív sor nélkül; aláírtnál nem", async () => {
    const lezart = (status: "AWAITING_SIGNATURE" | "SIGNED") =>
      worksheetRow({
        ...egyEszkozos(),
        versions: [
          versionRow({
            status,
            closedAt: new Date("2026-11-30T21:40:00.000Z"),
          }),
        ],
      });
    const varo = feltolto({ detail: async () => lezart("AWAITING_SIGNATURE") });
    await varo.service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
      null,
      { phase: "AFTER" },
    );
    assert.equal(varo.ujrarajzolasok.length, 1);
    assert.equal(
      (varo.ujrarajzolasok[0] as { archive?: boolean }).archive,
      false,
    );

    const alairt = feltolto({ detail: async () => lezart("SIGNED") });
    await alairt.service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
      null,
      { phase: "AFTER" },
    );
    assert.equal(alairt.ujrarajzolasok.length, 0);

    // aláírásra kiküldött lapnál a régi példány archív sora megmarad (barracuda 63914): a partner láthatta
    const kikuldott = feltolto({
      detail: async () =>
        worksheetRow({
          ...egyEszkozos(),
          versions: [
            versionRow({
              status: "AWAITING_SIGNATURE",
              closedAt: new Date("2026-11-30T21:40:00.000Z"),
              sentForSignatureAt: new Date("2026-11-30T21:45:00.000Z"),
            }),
          ],
        }),
    });
    await kikuldott.service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
      null,
      { phase: "AFTER" },
    );
    assert.equal(
      (kikuldott.ujrarajzolasok[0] as { archive?: boolean }).archive,
      true,
    );

    const fazisNelkul = feltolto({
      detail: async () => lezart("AWAITING_SIGNATURE"),
    });
    await fazisNelkul.service.addDocument(
      "worksheet-1",
      "PHOTO",
      KEP,
      "user-1",
      { kind: "internal" },
    );
    assert.equal(fazisNelkul.ujrarajzolasok.length, 0);
  });

  it("a kezdés a telefon idejét írja, fotó-kapu nélkül; újraküldve nem ír újra", async () => {
    const kezdesek: { at: Date; byUserId: string }[] = [];
    let lap = worksheetRow();
    const service = new WorksheetsService(
      repository({
        detail: async () => lap,
        setWorkStarted: async (
          _id: string,
          input: { at: Date; byUserId: string },
        ) => {
          kezdesek.push(input);
          return 1;
        },
      }),
    );
    const most = new Date("2026-11-30T22:00:00.000Z");
    await service.startWork(
      "worksheet-1",
      { at: "2026-11-30T20:05:00.000Z" },
      BELSOS_KERO,
      most,
    );
    assert.deepEqual(kezdesek, [
      { at: new Date("2026-11-30T20:05:00.000Z"), byUserId: "user-1" },
    ]);
    lap = worksheetRow({ workStartedAt: new Date("2026-11-30T20:05:00.000Z") });
    await service.startWork("worksheet-1", {}, BELSOS_KERO, most);
    assert.equal(kezdesek.length, 1);
  });

  it("partner nem kezdhet karbantartást", async () => {
    const service = new WorksheetsService(repository());
    await assert.rejects(
      service.startWork("worksheet-1", {}, {
        id: "user-9",
        customerId: "customer-1",
        supplierId: null,
      } as never),
    );
  });

  it("a befejezés a leírást a piszkozat verzióba írja; leírás nélkül 409; a hiányzó kezdést a telefon idejével pótolja", async () => {
    const befejezesek: unknown[] = [];
    let lap = worksheetRow({
      workStartedAt: new Date("2026-11-30T20:05:00.000Z"),
    });
    const service = new WorksheetsService(
      repository({
        detail: async () => lap,
        setWorkFinished: async (_id: string, input: unknown) => {
          befejezesek.push(input);
          return 1;
        },
      }),
    );
    const most = new Date("2026-11-30T22:00:00.000Z");
    await assert.rejects(
      service.finishWork(
        "worksheet-1",
        { description: "  " },
        BELSOS_KERO,
        most,
      ),
      (error: unknown) =>
        error instanceof ConflictException && /leírás/.test(error.message),
    );
    await service.finishWork(
      "worksheet-1",
      { description: "  Szűrőcsere  ", at: "2026-11-30T21:10:00.000Z" },
      BELSOS_KERO,
      most,
    );
    lap = worksheetRow();
    await service.finishWork(
      "worksheet-1",
      {
        description: "Szűrőcsere",
        startedAt: "2026-11-30T20:00:00.000Z",
        at: "2026-11-30T21:00:00.000Z",
      },
      BELSOS_KERO,
      most,
    );
    assert.deepEqual(befejezesek, [
      {
        startedAt: new Date("2026-11-30T20:05:00.000Z"),
        at: new Date("2026-11-30T21:10:00.000Z"),
        byUserId: "user-1",
        draftVersion: { id: "version-1", description: "Szűrőcsere" },
      },
      {
        startedAt: new Date("2026-11-30T20:00:00.000Z"),
        at: new Date("2026-11-30T21:00:00.000Z"),
        byUserId: "user-1",
        draftVersion: { id: "version-1", description: "Szűrőcsere" },
      },
    ]);
  });
});
