import { Prisma } from "@acropora/database";

import type { ServiceJobsRepository } from "../service-jobs/service-jobs.repository.js";

/**
 * A HIBAJEGY RESZLETLAPJANAK TAROLO-SORA, EGY HELYEN.
 *
 * KET SPEC HASZNALJA (`service-jobs.detail.spec.ts` es
 * `service-jobs.move.spec.ts`), es korabban KET MASOLAT allt belole. Egy
 * masolat nem uj kockazatot hoz, hanem MEGSOKSZOROZZA a meglevot: ha a
 * tarolo visszateresehez uj relacio kerul, az egyik masolat kovetheti, a
 * masik meg evekig allhat -- es a fordito csak azt a kettot latja, hogy
 * mindketto ONMAGABAN helyes.
 *
 * A TIPUS A VALODI SZERZODESBOL JON (`satisfies`), nem kezzel irt alakbol:
 * igy egy uj kotelezo mezo ITT pirosodik ki, nem a kepernyon.
 */
export type ServiceJobDetailRow = Awaited<
  ReturnType<ServiceJobsRepository["detail"]>
>;

export function serviceJobDetailRow(
  overrides: Partial<NonNullable<ServiceJobDetailRow>> = {},
) {
  return {
    id: "job-1",
    jobNumber: "HJ-2026-001",
    previousNumber: null,
    kind: "REPAIR" as const,
    maintenanceKind: null,
    removedAt: null,
    atServiceAt: null,
    reinstalledAt: null,
    commissionedAt: null,
    title: "Szivattyú leállt",
    description: null,
    reporterPersonName: null,
    openedById: null,
    status: "TRIAGED" as const,
    createdAt: new Date("2026-09-01T08:00:00.000Z"),
    scheduledAt: null,
    hiddenAt: null,
    startedAt: null,
    completedAt: new Date("2026-09-04T08:00:00.000Z"),
    customerId: "cust-1",
    customer: { displayName: "Fővárosi Állat- És Növénykert" },
    /**
     * A HELYSZIN MOSTANTOL VALOS ERTEK, NEM `null` -- ES EZ A SOR ATIRODOTT,
     * NEM CSAK A KOMMENT.
     *
     * Eddig itt `null` allt, azzal az indokkal, hogy a mezo 2026-09-14-en
     * keletkezett, tehat a legtobb korabbi jegyen ures. A
     * `20260924180000_department_required` migracio (Balazs dontese, "1
     * legyen kotelezo") ota a `ServiceJob.departmentId` NOT NULL, tehat egy
     * ilyen sor MA MAR FIZIKAILAG NEM ALLHAT ELO -- a `null` alapertek innentol
     * nem "a gyakori eset", hanem egy olyan allapot, amit a tarolo tipusa
     * (`ServiceJobDetailRow`, a valodi szerzodesbol `satisfies`-szel) mar nem
     * fogad el.
     *
     * EGYETLEN HIVO SEM MERTE EXPLICITEN a helyszin ERTEKET vagy HIANYAT (lasd
     * `service-jobs.detail.spec.ts`, `service-jobs.move.spec.ts`): mindegyik
     * ezt az alapertelmezest OROKOLTE MELLESLEG. A valtoztatas tehat egyetlen
     * tesztelt viselkedest sem mozdit, csak tipushelyesse teszi a fixture-t.
     */
    departmentId: "unit-1",
    department: { name: "Biodóm", code: "BIO", parent: null },
    events: [
      {
        id: "event-1",
        fromStatus: null,
        toStatus: "NEW" as const,
        note: null,
        createdAt: new Date("2026-09-01T08:00:00.000Z"),
        actor: { displayName: "Szerelő Sándor" },
      },
    ],
    worksheets: [
      {
        id: "worksheet-1",
        number: null,
        createdAt: new Date("2026-09-02T08:00:00.000Z"),
        handedOverAt: null,
        // A NEV A LEGFRISSEBB VERZION LAKIK, ezert all itt tombkent: a
        // lekerdezes `take: 1`-gyel a legmagasabb verziot huzza le.
        versions: [
          {
            subject: "Szivattyú csere",
            // THE CARD'S STATE AND HOURS (service redesign E3): a draft with
            // two lines, one labour line of 1.5 h done by two people (3 h)
            // and one material line that adds no hours.
            status: "DRAFT" as const,
            _count: { lines: 2 },
            lines: [
              {
                kind: "LABOR" as const,
                quantity: new Prisma.Decimal("1.5"),
                workerCount: 2,
              },
              {
                kind: "OTHER" as const,
                quantity: new Prisma.Decimal("4"),
                workerCount: 1,
              },
            ],
          },
        ],
      },
    ],
    assets: [
      {
        id: "link-1",
        assetId: "asset-1",
        createdAt: new Date("2026-09-02T09:00:00.000Z"),
        asset: {
          assetNumber: "ESZ-0007",
          name: "Szivattyú",
          categoryRef: null,
        },
      },
    ],
    // ALAPBAN URES, es ezt a delegalas sajat specje tolti fel
    // (`service-job-assignees.spec.ts`). Itt a jelenlete annyit allit, hogy egy
    // delegalatlan jegy reszletlapja TELJES valaszt ad -- nem `undefined`-et.
    assignees: [],
    /**
     * A HELYSZIN UTJA ALAPBAN `null` MARAD, DE MAR NEM A "GYAKORI ESET" -- A
     * DEPARTMENTID KOTELEZOVE VALASA (fent) OTA CSAK EGY IGNORALT MEZO.
     *
     * A `departmentPath`-ot az `unitPathFor` szamolja a `departmentId`-bol
     * kulon lekerdezessel (lasd `service-jobs.repository.ts`), es ezt a
     * fixture nem hivja meg -- ide csak azert kerul, mert a tipus
     * (`ServiceJobDetailRow`) elvarja a mezot. Egyetlen itt allo teszt sem
     * meri az UTAT: ami az utat meri, az a sajat esetenel allitja be
     * `overrides`-szal.
     */
    departmentPath: null,
    // The item source (karbantartási felmérés S7): a repair ticket has none.
    contract: null,
    maintenanceOrder: null,
    contractItems: [],
    ...overrides,
  } satisfies NonNullable<ServiceJobDetailRow>;
}
