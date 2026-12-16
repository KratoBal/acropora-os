import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BillingDocumentListItem } from "@acropora/types";

// The table's imports reach the Inter font loader, which only runs inside Next.
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-inter", variable: "--font-inter" }),
}));

import {
  BILLING_CUSTOMER_MIN_WIDTH,
  BILLING_DOCUMENT_COLUMNS,
  BILLING_TABLE_MIN_WIDTH,
  BillingDocumentTable,
} from "./billing-document-table";

/*
  A SZÁMLÁZÁS ASZTALI TÁBLÁJA (UI-áttekintés, stage-fotó 2026-11-03, 1440 px). MI PIROSÍT:
  ha a rögzített szélességű oszlopok összege annyit hagy a Vevő oszlopnak, hogy az nullára
  zsugorodik (a fejléce ráfutott a "Kiállítás" fejlécre, az adata eltűnt); ha a Vevő oszlop
  kap rögzített szélességet (akkor nincs, ami a maradékot elvigye); ha a kiállítás dátuma
  megint két sorba törhet ("2026. 10." és "06.").
*/
const fixed = BILLING_DOCUMENT_COLUMNS.filter((c) => c.id !== "customer");
const px = (width: string | undefined) => {
  const m = /^(\d+)px$/.exec(width ?? "");
  if (!m) throw new Error(`nem px szélesség: ${width}`);
  return Number(m[1]);
};

describe("a számlázási tábla oszlopszélességei", () => {
  it("a rögzített oszlopok mellett a Vevő oszlopnak marad legalább a minimuma", () => {
    const sum = fixed.reduce((acc, c) => acc + px(c.width), 0);
    expect(sum + BILLING_CUSTOMER_MIN_WIDTH).toBeLessThanOrEqual(
      BILLING_TABLE_MIN_WIDTH,
    );
  });

  it("a Vevő az egyetlen rugalmas oszlop", () => {
    const customer = BILLING_DOCUMENT_COLUMNS.find((c) => c.id === "customer");
    expect(customer?.width).toBeUndefined();
    expect(fixed.every((c) => c.width !== undefined)).toBe(true);
  });

  it("mindkét dátumoszlop egy sorban marad", () => {
    for (const id of ["issueDate", "dueDate"]) {
      expect(
        BILLING_DOCUMENT_COLUMNS.find((c) => c.id === id)?.nowrap,
        id,
      ).toBe(true);
    }
  });
});

/*
  A SAJÁT SZTORNÓ SORA NEM OMLASZTJA ÖSSZE A LISTÁT (#3550 regressziója a teszt OS-en, 2026-12-16): a típus-felirat a
  `getDocumentCapabilities`-ből jött, és a STORNO-nak ott nincs bejegyzése; egy saját sztornó sor "This page couldn't load"-ot adott.
  MI PIROSÍT: a tábla dob egy STORNO soron; a szerver adta "Sztornó" felirat nem látszik.
*/
describe("a saját sztornó sora", () => {
  const storno = (
    over: Partial<BillingDocumentListItem> = {},
  ): BillingDocumentListItem =>
    ({
      id: "storno-1",
      documentType: "STORNO",
      invoiceFormat: null,
      documentNumber: "E-CRPR-2026-38",
      customerName: "Teszt Vevő",
      issueDate: "2026-12-16",
      dueDate: null,
      grossAmount: "-1906824",
      netAmount: "-1501436",
      vatAmount: "-405388",
      paymentMethod: "Átutalás",
      currency: "HUF",
      status: "ISSUED",
      emailStatus: null,
      stornoOf: "inv-37",
      opens: "DETAIL",
      origin: "OWN",
      externalKindLabel: null,
      paymentState: null,
      paidAmount: null,
      lastPaymentDate: null,
      paymentSource: null,
      cancelled: false,
      pdf: null,
      ...over,
    }) as unknown as BillingDocumentListItem;

  it("renders with the server's label, and without one it does not throw", () => {
    const { unmount } = render(
      <BillingDocumentTable
        items={[storno({ externalKindLabel: "Sztornó" })]}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getAllByText("Sztornó").length).toBeGreaterThan(0);
    unmount();
    render(<BillingDocumentTable items={[storno()]} onOpen={vi.fn()} />);
    expect(screen.getAllByText(/E-CRPR-2026-38/).length).toBeGreaterThan(0);
  });
});
