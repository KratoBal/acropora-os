import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  BankTransferCreditView,
  Session,
  UserRole,
} from "@acropora/types";
import { BANK_TRANSFER_REFUSAL_TEXT } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  check: vi.fn(),
  pair: vi.fn(),
}));
vi.mock("@/lib/api/bank-transfers", () => ({ bankTransfersApi: api }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/penzugy/atutalasok",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));

import { BankTransfersPage } from "./bank-transfers-page";

/*
  A BANKI ÁTUTALÁSOK LAP (kártya aeddb2c3, 3. szelet). MI PIROSÍT: ha egy beírt, egy egyező vagy egy elutasított
  jóváírás nem a saját állapotát mutatja; ha a beírás ellenőrzés nélkül, vagy egy MÁSIK szöveg ellenőrzése után
  indítható; ha elutasított ellenőrzés után indítható; ha nem a beírt szöveget küldi; ha a beírás után nem olvas újra;
  ha kiállítási jog nélkül is van Párosítás gomb.
*/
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

const credit = (
  over: Partial<BankTransferCreditView> = {},
): BankTransferCreditView => ({
  id: "bt-1",
  day: "2026-11-04",
  amount: "100000.00",
  currency: "HUF",
  narrative: "szla 83 84 85 86",
  counterpartyName: "Állatkert",
  decision: {
    markable: false,
    refusal: "NO_REFERENCE",
    reason: "Nem találok saját számlaszámot a megadott szövegben.",
    detail: "",
  },
  written: [],
  ...over,
});

beforeEach(() => {
  auth.session = as("OWNER");
  api.list.mockReset();
  api.check.mockReset();
  api.pair.mockReset();
});

describe("BankTransfersPage", () => {
  it("loads with a production (cookie) session that has no readable token (6f8e6f23)", async () => {
    // élesben a munkamenet sütis: `production-auth.ts` `token: undefined`-et ad, a böngésző a sütit küldi
    auth.session = { ...as("OWNER"), token: undefined };
    api.list.mockResolvedValue([credit({ written: ["ACRW-2026/00084"] })]);
    render(<BankTransfersPage />);
    expect(
      await screen.findByText("Beírva: ACRW-2026/00084"),
    ).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("a list that never answers ends in an error, not a standing loader or an empty claim (6f8e6f23)", async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    api.list.mockImplementation(
      (_token: unknown, _query: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          ),
        ),
    );
    render(<BankTransfersPage />);
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    timeout.abort();
    expect(
      await screen.findByText(/60 másodperc alatt sem fejeződött be/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Nincs párosítandó jóváírás"),
    ).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("shows each credit's state: written, matching, or needing a person", async () => {
    api.list.mockResolvedValue([
      credit({ id: "w", written: ["ACRW-2026/00084"] }),
      credit({
        id: "m",
        decision: { markable: true, marks: [], paidBefore: [] },
      }),
      credit({ id: "r" }),
    ]);
    render(<BankTransfersPage />);
    expect(
      await screen.findByText("Beírva: ACRW-2026/00084"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Egyezik: a napi futás beírja"),
    ).toBeInTheDocument();
    expect(screen.getByText("Kézi párosítás kell")).toBeInTheDocument();
    // the written one has no pairing button
    expect(screen.getAllByRole("button", { name: "Párosítás" })).toHaveLength(
      2,
    );
  });

  // the calibration of kapu.py found it (2026-11-18): the reason sentence of a row was changed to "" and every test stayed green
  it("a row that needs a person shows WHY, in the server's own words", async () => {
    api.list.mockResolvedValue([
      credit({
        decision: {
          markable: false,
          refusal: "UNRESOLVED",
          reason:
            "Nem minden számlaszám található meg egyértelműen (hiányzik, sztornózott vagy díjbekérő).",
          detail: "D-CRPR-7 nem fizetendő: D-CRPR-7 díjbekérő",
        },
      }),
    ]);
    render(<BankTransfersPage />);
    expect(
      await screen.findByText(
        /Nem minden számlaszám található meg egyértelműen.*\(D-CRPR-7 nem fizetendő: D-CRPR-7 díjbekérő\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Kézi párosítás kell")).toBeInTheDocument();
  });

  // Luca's three rows (2026-11-18): already booked, refunded and a díjbekérő need nobody; a possible double payment does
  it("already booked, refunded and a díjbekérő are said calmly, a possible double payment asks a person", async () => {
    const row = (
      id: string,
      refusal: "ALREADY_PAID" | "REFUNDED" | "PROFORMA" | "PAID_EARLIER",
      reason: string,
      extra: { possibleDouble?: boolean } = {},
    ) =>
      credit({
        id,
        decision: { markable: false, refusal, reason, detail: "", ...extra },
      });
    api.list.mockResolvedValue([
      row(
        "paid",
        "ALREADY_PAID",
        "A Számlázz.hu ezt az utalást már a számlára könyvelte, nincs teendő.",
      ),
      row(
        "back",
        "REFUNDED",
        "A számlát sztornózták, és az utalt összeget visszautalták.",
      ),
      row(
        "pro",
        "PROFORMA",
        "Díjbekérő kifizetése: a számlát a Számlázz.hu állítja ki.",
      ),
      row("twice", "ALREADY_PAID", "Másik jóváírás is megnevezi.", {
        possibleDouble: true,
      }),
      row("earlier", "PAID_EARLIER", "A számla már korábban ki lett fizetve."),
    ]);
    render(<BankTransfersPage />);
    expect(
      await screen.findByText("Rendben: a Számlázz.hu beírta"),
    ).toBeInTheDocument();
    expect(screen.getByText("Visszafizetve")).toBeInTheDocument();
    expect(screen.getByText("Díjbekérő: számlára vár")).toBeInTheDocument();
    // the two possible double payments are the only rows that still ask a person
    expect(screen.getAllByText("Lehet, hogy kétszer fizették")).toHaveLength(2);
    expect(screen.queryByText("Kézi párosítás kell")).not.toBeInTheDocument();
  });

  it("a credit that is not an invoice's payment says what it is, grey, not 'Kézi párosítás kell'", async () => {
    const decision = (
      refusal:
        "OWN_ACCOUNT" | "CARD_SETTLEMENT" | "PAYMENT_PROVIDER" | "OTHER_SYSTEM",
      reason: string,
    ) => ({ markable: false as const, refusal, reason, detail: "" });
    api.list.mockResolvedValue([
      credit({
        id: "own",
        decision: decision(
          "OWN_ACCOUNT",
          "A saját cég nevén érkezett jóváírás.",
        ),
      }),
      credit({
        id: "card",
        decision: decision(
          "CARD_SETTLEMENT",
          "Bankkártya-elfogadói elszámolás.",
        ),
      }),
      credit({
        id: "sp",
        decision: decision("PAYMENT_PROVIDER", "SimplePay-elszámolás."),
      }),
      credit({
        id: "ebiz",
        decision: decision("OTHER_SYSTEM", "Ez eBIZ-számla."),
      }),
    ]);
    render(<BankTransfersPage />);
    for (const [label, reason] of [
      ["Saját számla", /A saját cég nevén érkezett jóváírás/],
      ["Kártya-elszámolás", /Bankkártya-elfogadói elszámolás/],
      ["SimplePay-elszámolás", /^SimplePay-elszámolás\.$/],
      ["Más rendszer (eBIZ)", /Ez eBIZ-számla/],
    ] as const) {
      expect(await screen.findByText(label)).toBeInTheDocument();
      expect(screen.getByText(reason)).toBeInTheDocument();
    }
    expect(screen.queryByText("Kézi párosítás kell")).not.toBeInTheDocument();
  });

  it("an invoice made in CASHMAN is named grey with the sentence that says where its payment goes (2026-11-26)", async () => {
    api.list.mockResolvedValue([
      credit({
        id: "allatkert",
        decision: {
          markable: false as const,
          refusal: "OTHER_PROGRAM",
          reason: BANK_TRANSFER_REFUSAL_TEXT.OTHER_PROGRAM,
          detail: "2026/00058",
        },
      }),
    ]);
    render(<BankTransfersPage />);
    expect(await screen.findByText("CASHMAN-számla")).toBeInTheDocument();
    expect(
      screen.getByText(
        /a kifizetését a CASHMAN-ben kell rögzíteni.*\(2026\/00058\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Kézi párosítás kell")).not.toBeInTheDocument();
  });

  /*
    NINCS TEENDŐ, NINCS GOMB (Balázs 2026-12-01 07:39 UTC, OS szál msg 1577227588173045821): a "Rendben: a Számlázz.hu beírta", a
    "Visszafizetve", a díjbekérő, a CASHMAN-számla és a nem-számla-kifizetés során a Párosítás gomb ellentmondott a sor saját
    állapotának. A kézi felülírás a sor "…" menüjébe költözik. A MÁSIK IRÁNY ugyanitt: a kézi párosítás kell, az egyező és a lehet
    kétszer fizették sor gombja marad (egy mindent menübe tevő változat az első felén átmenne).
  */
  it("a row with nothing to do has no Párosítás button, only the row menu; the rows that ask a person keep it", async () => {
    const no = (
      id: string,
      refusal:
        | "ALREADY_PAID"
        | "REFUNDED"
        | "PROFORMA"
        | "OTHER_PROGRAM"
        | "OWN_ACCOUNT",
    ) =>
      credit({
        id,
        decision: { markable: false, refusal, reason: id, detail: "" },
      });
    api.list.mockResolvedValue([
      no("paid", "ALREADY_PAID"),
      no("back", "REFUNDED"),
      no("pro", "PROFORMA"),
      no("cashman", "OTHER_PROGRAM"),
      no("own", "OWN_ACCOUNT"),
      credit({ id: "person" }),
      credit({
        id: "match",
        decision: { markable: true, marks: [], paidBefore: [] },
      }),
      credit({
        id: "twice",
        decision: {
          markable: false,
          refusal: "ALREADY_PAID",
          reason: "twice",
          detail: "",
          possibleDouble: true,
        },
      }),
    ]);
    render(<BankTransfersPage />);
    expect(
      await screen.findByText("Rendben: a Számlázz.hu beírta"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Párosítás" })).toHaveLength(
      3,
    );
    const menus = screen.getAllByRole("button", {
      name: "A jóváírás további műveletei",
    });
    expect(menus).toHaveLength(5);

    // the override is still there: the menu opens the same pairing panel
    fireEvent.click(menus[0]!);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Kézi párosítás" })[0]!,
    );
    expect(await screen.findByLabelText(/Számlaszám/)).toBeInTheDocument();
  });

  it("without the issue right there is no row menu either", async () => {
    auth.session = as("VIEWER");
    api.list.mockResolvedValue([
      credit({
        decision: {
          markable: false,
          refusal: "REFUNDED",
          reason: "r",
          detail: "",
        },
      }),
    ]);
    render(<BankTransfersPage />);
    expect(await screen.findByText("Visszafizetve")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "A jóváírás további műveletei" }),
    ).toBeNull();
  });

  it("writes only after a matching check of the same text, sends that text, and reads again", async () => {
    api.list.mockResolvedValue([credit()]);
    api.check.mockResolvedValue({
      markable: true,
      marks: [
        { invoiceNumber: "ACRW-2026/00084", amount: "20000.00" },
        { invoiceNumber: "ACRW-2026/00085", amount: "30000.00" },
      ],
      paidBefore: ["ACRW-2026/00083"],
    });
    api.pair.mockResolvedValue({
      lines: [
        { invoiceNumber: "ACRW-2026/00084", outcome: "WRITTEN" },
        { invoiceNumber: "ACRW-2026/00085", outcome: "WRITTEN" },
      ],
    });
    render(<BankTransfersPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Párosítás" }));
    const write = screen.getByRole("button", {
      name: "Beírás a Számlázz.hu-ba",
    });
    expect(write).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Számlaszámok/), {
      target: { value: "2026/00083-86" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ellenőrzés" }));
    expect(await screen.findByTestId("bank-transfer-marks")).toHaveTextContent(
      "ACRW-2026/00084",
    );
    expect(
      screen.getByText(/nem írom újra: ACRW-2026\/00083/),
    ).toBeInTheDocument();
    expect(write).toBeEnabled();
    // another text than the one checked: no write until it is checked
    fireEvent.change(screen.getByLabelText(/Számlaszámok/), {
      target: { value: "2026/00083-87" },
    });
    expect(write).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Számlaszámok/), {
      target: { value: "2026/00083-86" },
    });
    expect(write).toBeEnabled();
    fireEvent.click(write);
    fireEvent.click(await screen.findByRole("button", { name: "Lezárom" }));
    await waitFor(() =>
      expect(api.pair).toHaveBeenCalledWith("t", "bt-1", "2026/00083-86"),
    );
    expect(
      await screen.findByText(/Beírva: ACRW-2026\/00084, ACRW-2026\/00085/),
    ).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("an uncertain write points to the invoice's pending-mark closer (#2192 c)", async () => {
    api.list.mockResolvedValue([credit()]);
    api.check.mockResolvedValue({
      markable: true,
      marks: [{ invoiceNumber: "ACRW-2026/00084", amount: "100000.00" }],
      paidBefore: [],
    });
    api.pair.mockResolvedValue({
      lines: [{ invoiceNumber: "ACRW-2026/00084", outcome: "UNKNOWN" }],
    });
    render(<BankTransfersPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Párosítás" }));
    fireEvent.click(screen.getByRole("button", { name: "Ellenőrzés" }));
    await screen.findByTestId("bank-transfer-marks");
    fireEvent.click(
      screen.getByRole("button", { name: "Beírás a Számlázz.hu-ba" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lezárom" }));
    expect(
      await screen.findByText(
        /zárd le a függő jelölést a számla Kifizetés panelén/,
      ),
    ).toBeInTheDocument();
  });

  it("a refused check says why, and offers no write", async () => {
    api.list.mockResolvedValue([credit()]);
    api.check.mockResolvedValue({
      markable: false,
      refusal: "AMOUNT_MISMATCH",
      reason:
        "Az összeg nem egyezik a számlák nyitott összegével, ezért nem írom be.",
      detail: "utalt 100000.00, várt 50000.00",
    });
    render(<BankTransfersPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Párosítás" }));
    fireEvent.click(screen.getByRole("button", { name: "Ellenőrzés" }));
    expect(
      await screen.findByText(/utalt 100000\.00, várt 50000\.00/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Beírás a Számlázz.hu-ba" }),
    ).toBeDisabled();
  });

  it("without the issue right there is no pairing button", async () => {
    auth.session = as("VIEWER");
    api.list.mockResolvedValue([credit()]);
    render(<BankTransfersPage />);
    await screen.findByText("Kézi párosítás kell");
    expect(screen.queryByRole("button", { name: "Párosítás" })).toBeNull();
  });
});
