import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  MissingInvoiceMonth,
  MissingInvoicePackageCheck,
  Session,
  UserRole,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AccountingPackagesPage,
  packageMonths,
  recentMonths,
} from "./accounting-packages-page";

/**
 * A KÖNYVELŐI CSOMAG ÉS A KIMENŐ SZÁMLÁK AZ ELSZÁMOLÁSOK KÖZÖTT (kártya 26596047; Balázs, 2026-12-03 12:55 UTC): a két letöltés a
 * Hiányzó számlák havi oldaláról költözött ide. Kitalált adat.
 */
const navigation = vi.hoisted(() => ({
  pathname: "/penzugy/konyveloi-csomag",
  replace: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ replace: navigation.replace, push: vi.fn() }),
  useSearchParams: () => navigation.params,
}));

const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));

const api = vi.hoisted(() => ({
  months: vi.fn(),
  accountantPackage: vi.fn(),
  outgoingPackage: vi.fn(),
  packageCheck: vi.fn(),
}));
vi.mock("@/lib/api/missing-invoices", () => ({
  missingInvoicesApi: api,
}));

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

function as(role: UserRole): Session {
  return {
    id: "s",
    token: "t",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "u",
      email: "u@acropora.local",
      displayName: "U",
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

const month = (
  value: string,
  status: MissingInvoiceMonth["status"],
): MissingInvoiceMonth => ({
  month: value,
  debitCount: 10,
  found: 5,
  originalMissing: 0,
  notMatched: 2,
  noInvoice: 1,
  noInvoiceNeeded: 2,
  missingAmountHuf: "0",
  status,
  missingStatementAccounts: [],
});

const LISTED = [
  month("2026-09", "STATEMENT_MISSING"),
  month("2026-08", "READY"),
  month("2026-07", "STATEMENT_PARTIAL"),
];

const exportOf = (fileName: string) => ({
  blob: new Blob(["x"]),
  fileName,
});

const check = (
  over: Partial<MissingInvoicePackageCheck> = {},
): MissingInvoicePackageCheck => ({
  month: "2026-08",
  lackingCount: 0,
  items: [],
  unpaid: [],
  settledLacking: [],
  ...over,
});

beforeEach(() => {
  navigation.params = new URLSearchParams();
  navigation.replace.mockReset();
  auth.session = as("OWNER");
  api.months.mockReset();
  api.months.mockResolvedValue({
    company: { name: "Kitalált Kft.", taxNumber: "12345678-2-42" },
    months: LISTED,
  });
  api.accountantPackage.mockReset();
  api.outgoingPackage.mockReset();
  api.packageCheck.mockReset();
  api.packageCheck.mockResolvedValue(check());
});

describe("packageMonths", () => {
  const now = new Date(2026, 11, 3);

  it("the accountant package is offered only for months with a statement, newest first as listed", () => {
    expect(packageMonths("accountant", LISTED, now)).toEqual([
      "2026-08",
      "2026-07",
    ]);
  });

  it("the outgoing package needs no statement: every listed month and the last twelve calendar months, once each, newest first", () => {
    const months = packageMonths("outgoing", LISTED, now);
    expect(months[0]).toBe("2026-12");
    expect(months).toContain("2026-09");
    expect(new Set(months).size).toBe(months.length);
    expect([...months].sort((a, b) => b.localeCompare(a))).toEqual(months);
    expect(recentMonths(now, 3)).toEqual(["2026-12", "2026-11", "2026-10"]);
  });
});

describe("AccountingPackagesPage", () => {
  it("accountant: the newest month with a statement is chosen, and the download asks the API for exactly that month", async () => {
    api.accountantPackage.mockResolvedValue(
      exportOf("konyveloi-csomag-2026-08.pdf"),
    );
    const clicked: string[] = [];
    const original = { c: URL.createObjectURL, r: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => "blob:csomag");
    URL.revokeObjectURL = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(`${this.download} ${this.href}`);
      });
    try {
      render(createElement(AccountingPackagesPage, { kind: "accountant" }));
      const select = (await screen.findByLabelText(
        "Hónap",
      )) as HTMLSelectElement;
      expect(select.value).toBe("2026-08");
      expect(Array.from(select.options).map((option) => option.value)).toEqual([
        "2026-08",
        "2026-07",
      ]);
      fireEvent.click(
        screen.getByRole("button", {
          name: "Könyvelői csomag letöltése (PDF)",
        }),
      );
      await waitFor(() =>
        expect(clicked).toEqual(["konyveloi-csomag-2026-08.pdf blob:csomag"]),
      );
      expect(api.accountantPackage).toHaveBeenCalledWith("t", "2026-08");
      expect(api.outgoingPackage).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
      URL.createObjectURL = original.c;
      URL.revokeObjectURL = original.r;
    }
  });

  it("outgoing: a month without a statement is offered, and the download asks for the outgoing package", async () => {
    navigation.pathname = "/penzugy/kimeno-szamlak";
    navigation.params = new URLSearchParams("honap=2026-09");
    api.outgoingPackage.mockRejectedValue(new Error("nem sikerült"));
    render(createElement(AccountingPackagesPage, { kind: "outgoing" }));
    const select = (await screen.findByLabelText("Hónap")) as HTMLSelectElement;
    expect(select.value).toBe("2026-09");
    fireEvent.click(
      screen.getByRole("button", { name: "Kimenő számlák letöltése (PDF)" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("nem sikerült");
    expect(api.outgoingPackage).toHaveBeenCalledWith("t", "2026-09");
    expect(api.accountantPackage).not.toHaveBeenCalled();
  });

  it("a month in the URL that is not offered falls back to the first one, and choosing a month changes the URL", async () => {
    navigation.params = new URLSearchParams("honap=2026-09");
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    const select = (await screen.findByLabelText("Hónap")) as HTMLSelectElement;
    // 2026-09 has no statement: not offered, so the first (2026-08)
    expect(select.value).toBe("2026-08");
    fireEvent.change(select, { target: { value: "2026-07" } });
    expect(navigation.replace).toHaveBeenCalledWith(
      "/penzugy/konyveloi-csomag?honap=2026-07",
    );
  });

  it("a refused package says why", async () => {
    api.accountantPackage.mockRejectedValue(
      new Error("A könyvelői csomaghoz finance.manage jog kell."),
    );
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    await screen.findByLabelText("Hónap");
    fireEvent.click(
      screen.getByRole("button", { name: "Könyvelői csomag letöltése (PDF)" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A könyvelői csomaghoz finance.manage jog kell.",
    );
  });

  it("finance.view alone is not enough (the same right as the old button): no list is asked, no download", async () => {
    auth.session = as("VIEWER");
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    expect(
      await screen.findByText("A könyvelői csomaghoz finance.manage jog kell."),
    ).toBeInTheDocument();
    expect(api.months).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", {
        name: "Könyvelői csomag letöltése (PDF)",
      }),
    ).toBeNull();
  });

  it("no month with a statement: the accountant page says what is missing instead of an empty select", async () => {
    api.months.mockResolvedValue({
      company: { name: "Kitalált Kft.", taxNumber: "12345678-2-42" },
      months: [month("2026-09", "STATEMENT_MISSING")],
    });
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    expect(
      await screen.findByText("Nincs választható hónap"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Hónap")).toBeNull();
  });

  it("the month list failing does not block the outgoing package: the last twelve months stay", async () => {
    api.months.mockRejectedValue(new Error("hónaplista hiba"));
    render(createElement(AccountingPackagesPage, { kind: "outgoing" }));
    expect(await screen.findByText("hónaplista hiba")).toBeInTheDocument();
    const select = screen.getByLabelText("Hónap") as HTMLSelectElement;
    expect(select.options.length).toBe(12);
  });
  it("accountant: a missing PDF is said BEFORE the download, with the unpaid ones counted and a link to the month page (barracuda on #3186)", async () => {
    api.packageCheck.mockResolvedValue(
      check({
        lackingCount: 3,
        unpaid: [
          {
            id: "u1",
            number: "KIT-1",
            supplier: "Kitalált Kft.",
            amount: "1000",
            currency: "HUF",
            date: "2026-08-04",
            pdf: "PDF_MISSING",
          },
          {
            id: "u2",
            number: "KIT-2",
            supplier: "Kitalált Kft.",
            amount: "2000",
            currency: "HUF",
            date: "2026-08-05",
            pdf: "ATTACHED",
          },
        ],
      }),
    );
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    const warning = await screen.findByRole("status");
    expect(warning).toHaveTextContent(
      "A könyvelői csomagból hiányzik 3 számla PDF-je (ebből 1 még ki nem fizetett számla)",
    );
    expect(
      screen.getByRole("link", {
        name: "A hiányzók a Hiányzó számlák oldalon",
      }),
    ).toHaveAttribute(
      "href",
      "/penzugy/hianyzo-szamlak/2026-08?packagePdf=MISSING",
    );
    expect(api.packageCheck).toHaveBeenCalledWith(
      "t",
      "2026-08",
      expect.anything(),
    );
    // the download is not blocked
    expect(
      screen.getByRole("button", { name: "Könyvelői csomag letöltése (PDF)" }),
    ).toBeEnabled();
  });

  it("accountant: no warning when every PDF is there, and none when the check cannot be read (the download stays)", async () => {
    // the answer is held back and then given INSIDE act, so "no warning" is read after the page has taken the answer
    let answer!: (value: MissingInvoicePackageCheck) => void;
    api.packageCheck.mockReturnValue(
      new Promise<MissingInvoicePackageCheck>((resolve) => {
        answer = resolve;
      }),
    );
    const first = render(
      createElement(AccountingPackagesPage, { kind: "accountant" }),
    );
    await screen.findByLabelText("Hónap");
    await waitFor(() => expect(api.packageCheck).toHaveBeenCalledTimes(1));
    await act(async () => {
      answer(check());
    });
    expect(screen.queryByRole("status")).toBeNull();
    first.unmount();
    let fail!: (reason: Error) => void;
    api.packageCheck.mockReturnValue(
      new Promise<MissingInvoicePackageCheck>((_resolve, reject) => {
        fail = reject;
      }),
    );
    render(createElement(AccountingPackagesPage, { kind: "accountant" }));
    await screen.findByLabelText("Hónap");
    await waitFor(() => expect(api.packageCheck).toHaveBeenCalledTimes(2));
    await act(async () => {
      fail(new Error("ellenőrzés hiba"));
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Könyvelői csomag letöltése (PDF)" }),
    ).toBeEnabled();
  });

  it("outgoing: the PDF check is not asked at all (the outgoing package has no PDF check)", async () => {
    navigation.pathname = "/penzugy/kimeno-szamlak";
    render(createElement(AccountingPackagesPage, { kind: "outgoing" }));
    await screen.findByLabelText("Hónap");
    expect(api.packageCheck).not.toHaveBeenCalled();
  });
});
