import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FoxpostSettlementListResponse, Session } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answered } from "@/test/answered";
import { expectMonth, pickMonth } from "@/test/month-field";
import { urlNavigation } from "@/test/url-navigation";

import { FoxpostSettlementsPage } from "./foxpost-settlements-page";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  sync: vi.fn(),
  syncStatus: vi.fn(),
  reprocess: vi.fn(),
  approveLine: vi.fn(),
  reports: vi.fn(),
  downloadReport: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: null as Session | null,
}));

vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);
// a lap a Figma 45 · OS / Settlements óta `PilotThemeRoot` alatt áll (Inter, `next/font/local`)
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: auth.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api/foxpost-settlements", () => ({
  foxpostSettlementsApi: api,
}));

const ownerSession: Session = {
  id: "session-owner",
  token: "token-owner",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "owner",
    email: "owner@acropora.local",
    displayName: "Acropora Tulajdonos",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};

const settlements: FoxpostSettlementListResponse = {
  items: [
    {
      id: "settlement-1",
      partnerCode: "W0166840",
      settlementCode: "26H31",
      invoiceNumber: "FX01015386",
      invoiceIssueDate: "2026-08-06T00:00:00.000Z",
      currency: "HUF",
      collectedAmount: "97500",
      invoiceGrossAmount: "8317",
      transferredAmount: "89183",
      status: "COMPLETED",
      matchedLineCount: 4,
      unresolvedLineCount: 0,
      createdAt: "2026-08-06T12:00:00.000Z",
    },
  ],
  pagination: {
    page: 1,
    pageSize: 50,
    totalItems: 1,
    totalPages: 1,
  },
};

beforeEach(() => {
  urlNavigation.reset("/penzugy/elszamolasok/foxpost");
  auth.session = ownerSession;
  api.list.mockReset().mockResolvedValue(settlements);
  api.reports.mockReset().mockResolvedValue([]);
  api.syncStatus.mockReset().mockResolvedValue({
    state: "ENABLED",
    canRunNow: true,
    intervalMinutes: 60,
  });
  api.sync.mockReset().mockResolvedValue({
    runId: "run-1",
    status: "APPLIED",
    messagesSeen: 1,
    createdCount: 1,
    skippedCount: 0,
    needsReviewCount: 0,
    failedCount: 0,
  });
  api.detail.mockReset();
  api.reprocess.mockReset();
  api.approveLine.mockReset();
  api.downloadReport.mockReset();
});

describe("FoxpostSettlementsPage", () => {
  /*
    A RÉSZLET A LISTA HELYÉN ÁLL (ugyanaz az URL), ezért a nyíl GOMB, nem link: a kattintás a kijelölést törli, és sehova nem navigál.
    MI PIROSÍT: ha a nyíl linkké válik (útvonalat kapna), ha a kattintás URL-t ír vagy lapot vált, ha a részlet a kattintás után is marad.
  */
  it("the arrow in the detail clears the selection and navigates nowhere", async () => {
    api.detail.mockResolvedValue({
      ...settlements.items[0]!,
      gmailMessageId: "gmail-message-1",
      xlsxFileName: "foxpost.xlsx",
      pdfFileName: "foxpost.pdf",
      lines: [],
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    fireEvent.click(await screen.findByText("26H31"));
    await screen.findByRole("button", { name: "Elszámolások" });
    const replaced = urlNavigation.replace.mock.calls.length;
    expect(screen.queryByRole("link", { name: "Elszámolások" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Elszámolások" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Elszámolások" })).toBeNull(),
    );
    expect(screen.getByText("26H31")).toBeInTheDocument();
    expect(urlNavigation.push).not.toHaveBeenCalled();
    expect(urlNavigation.replace.mock.calls.length).toBe(replaced);
  });

  it("says the automatic pull is off, and why, as the server reads it", async () => {
    // Measured on production 2026-09-29: the pull never ran by itself in
    // seven weeks, and the page said nothing. This line is that finding.
    api.syncStatus.mockResolvedValue({
      state: "DISABLED_UNRECOGNISED",
      canRunNow: true,
      intervalMinutes: 60,
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(
      await screen.findByText("Az automatikus Gmail-behúzás ki van kapcsolva"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/se nem true, se nem false.*Gmail ellenőrzése most/),
    ).toBeInTheDocument();
    // one line, not two (Picasso 3.22): the name leads the sentence in the same paragraph
    const name = screen.getByText(
      "Az automatikus Gmail-behúzás ki van kapcsolva",
    );
    expect(name.tagName).toBe("SPAN");
    expect(name.parentElement!.tagName).toBe("P");
    expect(name.parentElement!.textContent).toMatch(
      /^Az automatikus Gmail-behúzás ki van kapcsolva\. Ok: /,
    );
    expect(
      screen.getByRole("button", { name: "Gmail ellenőrzése most" }),
    ).toBeInTheDocument();
  });

  it("hides the manual check when there is no Gmail key", async () => {
    api.syncStatus.mockResolvedValue({
      state: "NO_KEY",
      canRunNow: false,
      intervalMinutes: 60,
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(
      await screen.findByText(/nincs Gmail-kulcs.*kézzel sem/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Gmail ellenőrzése most" }),
    ).not.toBeInTheDocument();
  });

  it("when on, says how often it runs and what the last AUTOMATIC run found", async () => {
    // A person pressed the button after the timer ran: the line is about
    // the timer ("does it run by itself"), not the newest run.
    api.syncStatus.mockResolvedValue({
      state: "ENABLED",
      canRunNow: true,
      intervalMinutes: 30,
      lastRun: {
        status: "APPLIED",
        trigger: "MANUAL",
        startedAt: "2026-09-29T09:00:00.000Z",
        messagesSeen: 5,
        createdCount: 5,
        skippedCount: 0,
        needsReviewCount: 0,
        failedCount: 0,
      },
      lastScheduledRun: {
        status: "APPLIED",
        trigger: "SCHEDULED",
        startedAt: "2026-09-29T08:00:00.000Z",
        messagesSeen: 2,
        createdCount: 1,
        skippedCount: 1,
        needsReviewCount: 0,
        failedCount: 0,
      },
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(
      await screen.findByText(
        /Automatikus Gmail-behúzás: 30 percenként\. Utolsó automatikus futás: .*1 új elszámolás/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/5 új elszámolás/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("Az automatikus Gmail-behúzás ki van kapcsolva"),
    ).not.toBeInTheDocument();
  });

  it("when on but no automatic run is recorded, says so, not that it never ran", async () => {
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(
      await screen.findByText(/Automatikus futás még nincs rögzítve\./),
    ).toBeInTheDocument();
  });

  it("shows the imported settlement and its bookkeeping totals", async () => {
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(await screen.findByText("26H31")).toBeInTheDocument();
    expect(screen.getByText("97 500 Ft")).toBeInTheDocument();
    expect(screen.getByText("89 183 Ft")).toBeInTheDocument();
  });

  it("lays the list out like the GLS page: transfers, with a matched count", async () => {
    // Balázs, 2026-09-29 15:53 UTC: the Foxpost page should look like the GLS
    // one. The weekly invoice number moved to the detail; the list carries
    // the matched count the GLS list has.
    api.list.mockResolvedValue({
      ...settlements,
      items: [
        {
          ...settlements.items[0]!,
          matchedLineCount: 3,
          unresolvedLineCount: 1,
        },
      ],
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    expect(
      await screen.findByRole("heading", { name: "Utánvét-utalások" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 utalás")).toBeInTheDocument();
    expect(screen.getByText("3 / 4")).toBeInTheDocument();
    expect(screen.queryByText("FX01015386")).not.toBeInTheDocument();
  });

  // f0b70dbd: a failed mail had no date, code or amounts, and its row was dashes and "Hiba"; it now says which mail and why
  it("a failed mail's row shows the mail's day, that processing failed, and the error code", async () => {
    api.list.mockResolvedValue({
      ...settlements,
      items: [
        {
          id: "failed-1",
          gmailInternalDate: "2026-05-10T22:30:00.000Z",
          gmailSubject: "Foxpost elszámolás 26H18",
          currency: "HUF",
          status: "ERROR",
          matchedLineCount: 0,
          unresolvedLineCount: 0,
          errorCode: "FOXPOST_MESSAGE_PROCESSING_FAILED",
          createdAt: "2026-05-11T06:00:00.000Z",
        },
      ],
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    // the mail came at 00:30 Budapest time on the 11th: the day is Budapest's, not UTC's
    expect(await screen.findByText("levél: 2026. 05. 11.")).toBeInTheDocument();
    expect(screen.getByText("Feldolgozási hiba")).toBeInTheDocument();
    expect(
      screen.getByText("FOXPOST_MESSAGE_PROCESSING_FAILED"),
    ).toBeInTheDocument();
  });

  // barracuda on #2860: the reprocess hint names a button only the manager has
  it("a failed mail's detail points to reprocessing only for the one who can run it", async () => {
    const failed = {
      id: "failed-1",
      gmailInternalDate: "2026-05-10T22:30:00.000Z",
      gmailSubject: "Foxpost elszámolás 26H18",
      currency: "HUF",
      status: "ERROR" as const,
      matchedLineCount: 0,
      unresolvedLineCount: 0,
      errorCode: "FOXPOST_MESSAGE_PROCESSING_FAILED",
      createdAt: "2026-05-11T06:00:00.000Z",
    };
    api.list.mockResolvedValue({ ...settlements, items: [failed] });
    api.detail.mockResolvedValue({
      ...failed,
      gmailMessageId: "gmail-message-9",
      xlsxFileName: "foxpost.xlsx",
      pdfFileName: "foxpost.pdf",
      lines: [],
    });
    const hint = /Az Újrafeldolgozás a levél tárolt mellékleteivel/;
    for (const [role, shown] of [
      ["OWNER", true],
      ["SALES", false],
    ] as const) {
      auth.session = {
        ...ownerSession,
        user: { ...ownerSession.user, role },
      };
      const view = render(createElement(FoxpostSettlementsPage));
      await answered(api.reports);
      fireEvent.click(await screen.findByText("Feldolgozási hiba"));
      expect(
        await screen.findByText("A levél feldolgozása nem sikerült"),
      ).toBeInTheDocument();
      expect(screen.queryByText(hint) !== null).toBe(shown);
      view.unmount();
    }
  });

  it("picks the month to download, and says when that month has no report", async () => {
    api.reports.mockResolvedValue([
      {
        id: "report-8",
        year: 2026,
        month: 8,
        filename: "foxpost-2026-08.xlsx",
        settlementCount: 4,
        invoiceCount: 4,
        collectedAmount: "300000",
        invoiceGrossAmount: "20000",
        transferredAmount: "280000",
        generatedAt: "2026-09-01T12:00:00.000Z",
        blockedByUnresolvedSettlements: 0,
        unresolvedLineCount: 0,
      },
    ]);
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);

    // The picker opens on the latest report, not on the calendar month. The field is drawn empty before the page's three
    // calls (list, reports, sync status) have all answered, and the month is set after the last one: wait for the value, not
    // for the field (card f94126d9: the field-only wait raced on a loaded runner and read an empty year).
    await waitFor(() => expectMonth("A riport hónapja", "2026-08"));
    const download = screen.getByRole("button", { name: "XLSX letöltése" });
    expect(download).toBeEnabled();
    expect(screen.getByText(/Utalt 280 000 Ft/)).toBeInTheDocument();

    pickMonth("A riport hónapja", "2026-07");
    expect(download).toBeDisabled();
    expect(
      screen.getByText("Erre a hónapra még nincs feldolgozott Foxpost riport."),
    ).toBeInTheDocument();

    pickMonth("A riport hónapja", "2026-08");
    fireEvent.click(download);
    expect(api.downloadReport).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({ id: "report-8" }),
    );
  });

  it("runs the Gmail check and reports the result", async () => {
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    fireEvent.click(
      await screen.findByRole("button", { name: "Gmail ellenőrzése most" }),
    );
    expect(
      await screen.findByText(/Gmail ellenőrzés kész: 1 új/),
    ).toBeInTheDocument();
    expect(api.sync).toHaveBeenCalledWith("token-owner");
  });

  it("keeps the monthly XLSX downloadable when it contains unresolved rows", async () => {
    api.reports.mockResolvedValue([
      {
        id: "report-1",
        year: 2026,
        month: 7,
        filename: "foxpost-2026-07.xlsx",
        settlementCount: 4,
        invoiceCount: 12,
        collectedAmount: "200000",
        invoiceGrossAmount: "16000",
        transferredAmount: "184000",
        generatedAt: "2026-08-01T12:00:00.000Z",
        blockedByUnresolvedSettlements: 1,
        unresolvedLineCount: 1,
      },
    ]);
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);

    const download = await screen.findByRole("button", {
      name: "XLSX letöltése",
    });
    // the button is there before the reports are: wait for the state, not for the button
    await waitFor(() => expect(download).toBeEnabled());
    expect(
      screen.getByText(/1 ellenőrzendő tétel a külön munkalapon/),
    ).toBeInTheDocument();
    fireEvent.click(download);
    expect(api.downloadReport).toHaveBeenCalled();
  });

  it("says why a line stayed open when the invoice found for it cannot be marked as paid", async () => {
    api.detail.mockResolvedValue({
      ...settlements.items[0],
      gmailMessageId: "gmail-message-1",
      xlsxFileName: "foxpost.xlsx",
      pdfFileName: "FX01015386.pdf",
      status: "NEEDS_REVIEW" as const,
      matchedLineCount: 0,
      unresolvedLineCount: 1,
      lines: [
        {
          id: "line-1",
          sourceRowNumber: 14,
          referenceCode: "700-1",
          transactionDate: "2026-07-09T00:00:00.000Z",
          collectedAmount: "4000",
          status: "INVOICE_NOT_FOUND" as const,
          errorCode: "FOXPOST_INVOICE_NOT_PAYABLE",
          updatedAt: "2026-08-15T08:00:00.000Z",
        },
      ],
    });
    render(createElement(FoxpostSettlementsPage));
    fireEvent.click(await screen.findByText("26H31"));
    expect(await screen.findByText("Érvénytelen számla")).toBeTruthy();
    expect(screen.getByText(/nem fizethető számlára mutat/)).toBeTruthy();
    expect(screen.queryByText("Számla még nincs")).toBeNull();
  });

  it("accepts an invoice number from the Foxpost reference and approves the row", async () => {
    const unresolvedDetail = {
      ...settlements.items[0],
      gmailMessageId: "gmail-message-1",
      xlsxFileName: "foxpost.xlsx",
      pdfFileName: "FX01015386.pdf",
      status: "NEEDS_REVIEW" as const,
      matchedLineCount: 0,
      unresolvedLineCount: 1,
      lines: [
        {
          id: "line-1",
          sourceRowNumber: 14,
          referenceCode: "ACRW-2026/00400",
          transactionDate: "2026-07-09T00:00:00.000Z",
          recipientName: "Kovács András",
          parcelBarcode: "CLFOX123",
          collectedAmount: "4000",
          status: "ORDER_NOT_FOUND" as const,
          errorCode: "FOXPOST_UNAS_ORDER_NOT_FOUND",
          updatedAt: "2026-08-15T08:00:00.000Z",
        },
      ],
    };
    api.detail.mockResolvedValue(unresolvedDetail);
    api.approveLine.mockResolvedValue({
      settlement: {
        ...unresolvedDetail,
        status: "COMPLETED",
        matchedLineCount: 1,
        unresolvedLineCount: 0,
        lines: [
          {
            ...unresolvedDetail.lines[0],
            invoiceNumber: "ACRW-2026/00400",
            resolutionSource: "MANUAL",
            status: "MATCHED",
            errorCode: undefined,
            manualApprovedAt: "2026-08-15T09:00:00.000Z",
            manualApprovedByUserId: "owner",
            manualApprovedByDisplayName: "Acropora Tulajdonos",
            updatedAt: "2026-08-15T09:00:00.000Z",
          },
        ],
      },
      reportRegenerated: true,
    });

    render(createElement(FoxpostSettlementsPage));

    await answered(api.reports);
    fireEvent.click(await screen.findByText("26H31"));
    const invoiceInput = await screen.findByRole("textbox", {
      name: "Számlaszám – ACRW-2026/00400",
    });
    expect(invoiceInput).toHaveValue("ACRW-2026/00400");
    fireEvent.click(screen.getByRole("button", { name: "Jóváhagyás" }));

    expect(api.approveLine).toHaveBeenCalledWith(
      "token-owner",
      "settlement-1",
      "line-1",
      {
        invoiceNumber: "ACRW-2026/00400",
        expectedUpdatedAt: "2026-08-15T08:00:00.000Z",
      },
    );
    expect(
      await screen.findByText(/A tétel jóváhagyva, az elszámolás elkészült/),
    ).toBeInTheDocument();
  });

  it("prefills the server's prefixed suggestion, and says when we have no such invoice", async () => {
    const base = {
      ...settlements.items[0]!,
      gmailMessageId: "gmail-message-1",
      xlsxFileName: "FOXPOST_W0166840_26H27.xlsx",
      pdfFileName: "FX01010000.pdf",
      status: "NEEDS_REVIEW" as const,
      matchedLineCount: 0,
      unresolvedLineCount: 2,
    };
    const open = {
      sourceRowNumber: 14,
      transactionDate: "2026-07-09T00:00:00.000Z",
      collectedAmount: "4000",
      status: "ORDER_NOT_FOUND" as const,
      errorCode: "FOXPOST_UNAS_ORDER_NOT_FOUND",
      updatedAt: "2026-08-15T08:00:00.000Z",
    };
    api.detail.mockResolvedValue({
      ...base,
      lines: [
        {
          ...open,
          id: "line-1",
          referenceCode: "2026/00011",
          suggestedInvoiceNumber: "ACRB-2026/00011",
        },
        {
          ...open,
          id: "line-2",
          referenceCode: "2026/00033",
          referenceInvoiceMissing: true,
        },
      ],
    });
    render(createElement(FoxpostSettlementsPage));
    await answered(api.reports);
    fireEvent.click(await screen.findByText("26H31"));
    expect(
      await screen.findByRole("textbox", { name: "Számlaszám – 2026/00011" }),
    ).toHaveValue("ACRB-2026/00011");
    expect(
      screen.getByRole("textbox", { name: "Számlaszám – 2026/00033" }),
    ).toHaveValue("2026/00033");
    expect(
      screen.getAllByText(/Nincs ilyen érvényes kimenő számla/),
    ).toHaveLength(1);
  });
  const listQueries = () =>
    api.list.mock.calls.map((call) => call[1] as Record<string, unknown>);

  it("sorts by a header, as server queries: ascending, descending, back to the default", async () => {
    render(createElement(FoxpostSettlementsPage));
    await screen.findAllByTestId("foxpost-utalas");
    expect(listQueries().at(-1)).not.toHaveProperty("sort");

    fireEvent.click(screen.getByRole("button", { name: /Beszedett/ }));
    await waitFor(() =>
      expect(listQueries().at(-1)).toMatchObject({
        sort: "collectedAmount",
        direction: "asc",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Beszedett/ }));
    await waitFor(() =>
      expect(listQueries().at(-1)).toMatchObject({
        sort: "collectedAmount",
        direction: "desc",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Beszedett/ }));
    await waitFor(() =>
      expect(listQueries().at(-1)).not.toHaveProperty("sort"),
    );
  });

  it("sends the right server field for each sortable header", async () => {
    render(createElement(FoxpostSettlementsPage));
    await screen.findAllByTestId("foxpost-utalas");
    for (const [name, field] of [
      ["Kelte", "invoiceIssueDate"],
      ["Elszámolás", "settlementCode"],
      ["Utalt", "transferredAmount"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() =>
        expect(listQueries().at(-1)).toMatchObject({
          sort: field,
          direction: "asc",
        }),
      );
      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() =>
        expect(listQueries().at(-1)).not.toHaveProperty("sort"),
      );
    }
  });

  it("a new sort goes back to the first page", async () => {
    api.list.mockResolvedValue({
      ...settlements,
      pagination: { page: 1, pageSize: 20, totalItems: 120, totalPages: 6 },
    });
    render(createElement(FoxpostSettlementsPage));
    await screen.findAllByTestId("foxpost-utalas");
    fireEvent.click(
      within(
        screen.getByRole("navigation", { name: "Lapozás, alul" }),
      ).getByRole("button", { name: "Következő" }),
    );
    await waitFor(() =>
      expect(listQueries().at(-1)).toMatchObject({ page: 2 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Utalt/ }));
    await waitFor(() =>
      expect(listQueries().at(-1)).toMatchObject({
        page: 1,
        sort: "transferredAmount",
      }),
    );
  });

  it("the pairing and the state have no sort button", async () => {
    render(createElement(FoxpostSettlementsPage));
    await screen.findAllByTestId("foxpost-utalas");
    expect(screen.queryByRole("button", { name: /Párosítva/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Állapot/ })).toBeNull();
  });
});
