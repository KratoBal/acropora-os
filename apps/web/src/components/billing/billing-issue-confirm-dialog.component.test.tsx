import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BillingIssueConfirmDialog } from "./billing-issue-confirm-dialog";

const props = {
  open: true,
  title: "Biztos, hogy kiállítod a számlát?",
  confirmLabel: "Kiállítom",
  summary: null,
  recipients: [],
  delivery: "NONE" as const,
  send: false,
  onSendChange: vi.fn(),
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
};

/*
  A LINK CSAK A HIBA MELLE ES CSAK EGY VEVOHOZ KERUL (Luca, 2026-11-12, kartya 7dd76d60). MI PIROSIT: ha vevo nelkul
  (nincs customerHref) is keletkezik link; ha hiba nelkul is megjelenik; ha a hiba szovege eltunik a link miatt.
*/
describe("a számla megerősítő ablaka a vevő adatlapjára visz", () => {
  it("links the page next to the server's reason when a customer is known", () => {
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError="A partnernek nincs számlázási címe."
        customerHref="/vevok/c-1"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A partnernek nincs számlázási címe.",
    );
    expect(
      screen.getByRole("link", { name: "A vevő adatlapja" }),
    ).toHaveAttribute("href", "/vevok/c-1");
  });

  it("links nothing without a customer, and nothing without an error", () => {
    const { rerender } = render(
      <BillingIssueConfirmDialog
        {...props}
        loadError="A bizonylathoz nincs partner rendelve."
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("nincs partner");
    expect(screen.queryByRole("link")).toBeNull();
    rerender(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        customerHref="/vevok/c-1"
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

/*
  A VEVŐ MÁS NYITOTT ELŐLEGE (barracuda 75116, acrobot 75119): a kolléga hivatkozás nélkül ír sima számlát egy vevőnek, akinek nyitott
  előlege van. MI PIROSÍT: az ablak nem nevezi meg az előleget; a "Kiállítom" a "másik munka" jelölés nélkül is nyomható; a jelöléssel
  a megerősítés nem viszi az otherWorkConfirmed-et; előleg nélkül a jelölés megjelenik vagy a megerősítés hordozza.
*/
describe("a vevő más nyitott előlege", () => {
  const summary = {
    buyerName: "Kitalált Vevő Kft.",
    buyerAddress: "1011 Budapest, Fő utca 1.",
    buyerTaxNumber: "12345678-2-42",
    buyerEuTaxNumber: null,
    buyerEmail: null,
    issueDate: "2026-12-16",
    fulfillmentDate: "2026-12-16",
    dueDate: "2026-12-24",
    paymentMethod: "Átutalás",
    showsPaymentFields: true,
    dueDateFollowsIssueDate: false,
    fingerprint: "f".repeat(64),
  };

  it("names the open advance and lets 'Kiállítom' go only with 'másik munka', sending the mark", () => {
    const onConfirm = vi.fn();
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        onConfirm={onConfirm}
        summary={{
          ...summary,
          openAdvances: [{ invoiceNumber: "E-ELO-9", reference: "AJ-MASIK" }],
        }}
      />,
    );
    expect(screen.getByTestId("billing-issue-open-advances")).toHaveTextContent(
      "E-ELO-9 (AJ-MASIK)",
    );
    const issue = screen.getByRole("button", { name: "Kiállítom" });
    expect(issue).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Ez a számla másik munkáról szól" }),
    );
    expect(issue).toBeEnabled();
    fireEvent.click(issue);
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ otherWorkConfirmed: true }),
      false,
    );
  });

  it("with more open advances than named it says how many more (barracuda's gate 6.2)", () => {
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        onConfirm={vi.fn()}
        summary={{
          ...summary,
          openAdvances: [{ invoiceNumber: "E-ELO-9", reference: null }],
          openAdvancesMore: 3,
        }}
      />,
    );
    expect(screen.getByTestId("billing-issue-open-advances")).toHaveTextContent(
      /E-ELO-9 és még 3\./,
    );
  });

  it("without an open advance there is no mark and the confirmation carries none", () => {
    const onConfirm = vi.fn();
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        onConfirm={onConfirm}
        summary={summary}
      />,
    );
    expect(screen.queryByTestId("billing-issue-open-advances")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Kiállítom" }));
    expect(onConfirm.mock.calls[0]![0]).not.toHaveProperty(
      "otherWorkConfirmed",
    );
  });
});

/*
  A FIZETÉSI MÓD VÁLASZTHATÓ, HA A SZERVER KÍNÁL VÁLASZTÁST (átvételkor fizetett webshop-rendelés, Balázs 2026-12-17 08:12:52 UTC):
  Készpénz alapból, Bankkártya választható. MI PIROSÍT: választás nélkül is legördülő jelenik meg; a kínált módok nem jelennek
  meg; a választás nem jut el a hívóhoz (az új összegzőt az kéri).
*/
describe("a fizetési mód választása", () => {
  const summary = {
    buyerName: "Kitalált Vevő",
    buyerAddress: "1011 Budapest, Fő utca 1.",
    buyerTaxNumber: null,
    buyerEuTaxNumber: null,
    buyerEmail: null,
    issueDate: "2026-12-17",
    fulfillmentDate: "2026-12-17",
    dueDate: "2026-12-25",
    paymentMethod: "Készpénz",
    showsPaymentFields: true,
    dueDateFollowsIssueDate: false,
    fingerprint: "f".repeat(64),
  };

  it("offers the server's choices and hands the pick to the caller", () => {
    const onPaymentMethodChange = vi.fn();
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        summary={summary}
        paymentMethodChoices={["Készpénz", "Bankkártya"]}
        onPaymentMethodChange={onPaymentMethodChange}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Fizetési mód" });
    expect(select).toHaveValue("Készpénz");
    expect(
      Array.from(select.querySelectorAll("option")).map((o) => o.value),
    ).toEqual(["Készpénz", "Bankkártya"]);
    fireEvent.change(select, { target: { value: "Bankkártya" } });
    expect(onPaymentMethodChange).toHaveBeenCalledWith("Bankkártya");
  });

  it("without choices the method is only shown", () => {
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        summary={{ ...summary, paymentMethod: "Bankkártya" }}
      />,
    );
    expect(
      screen.queryByRole("combobox", { name: "Fizetési mód" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Bankkártya")).toBeInTheDocument();
  });
});

/*
  A TESZT-SZERVER ÉS A PARTNER-JAVÍTÁS (Balázs 2026-12-17, acrobot 75969). MI PIROSÍT: a teszten is a "valódi számla készül" mondat
  áll; élesen a teszt-mondat jelenik meg; a hiba melletti javító gomb nem jelenik meg, vagy nem hívja a hívót.
*/
describe("a teszt-szerver és a partner-javítás", () => {
  const summary = {
    buyerName: "Kitalált Vevő",
    buyerAddress: "1011 Budapest, Fő utca 1.",
    buyerTaxNumber: null,
    buyerEuTaxNumber: null,
    buyerEmail: null,
    issueDate: "2026-12-17",
    fulfillmentDate: "2026-12-17",
    dueDate: "2026-12-25",
    paymentMethod: "Átutalás",
    showsPaymentFields: true,
    dueDateFollowsIssueDate: false,
    fingerprint: "f".repeat(64),
  };
  const real = "A kiállítással valódi számla készül a Számlázz.hu-n.";

  it("says TESZT instead of the real-invoice sentence on the stub issuer, and only there", () => {
    const { unmount } = render(
      <BillingIssueConfirmDialog
        {...props}
        consequence={real}
        loadError={null}
        summary={{ ...summary, testIssuer: true }}
      />,
    );
    expect(screen.getByTestId("billing-issue-test-issuer")).toHaveTextContent(
      /valódi\s+bizonylat nem készül/,
    );
    expect(screen.queryByText(real)).not.toBeInTheDocument();
    unmount();
    render(
      <BillingIssueConfirmDialog
        {...props}
        consequence={real}
        loadError={null}
        summary={summary}
      />,
    );
    expect(screen.getByText(real)).toBeInTheDocument();
    expect(
      screen.queryByTestId("billing-issue-test-issuer"),
    ).not.toBeInTheDocument();
  });

  /*
    A TESZT-JELZÉS AZ ABLAK MINDEN ÁLLAPOTÁBAN (barracuda 76010). MI PIROSÍT: ha egy elutasított vagy még töltődő összegzőnél a
    teszt-szerveren a valódi-számla mondat áll, nem a TESZT-jelzés.
  */
  it("says TESZT on the stub issuer also when the summary was refused, or is still loading", () => {
    const { unmount } = render(
      <BillingIssueConfirmDialog
        {...props}
        consequence={real}
        testIssuer
        summary={null}
        loadError="Az OS-ben több partner is ezzel az adószámmal áll."
      />,
    );
    expect(screen.getByTestId("billing-issue-test-issuer")).toBeInTheDocument();
    expect(screen.queryByText(real)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("több partner");
    unmount();
    render(
      <BillingIssueConfirmDialog
        {...props}
        consequence={real}
        testIssuer
        summary={null}
        loadError={null}
      />,
    );
    expect(screen.getByTestId("billing-issue-test-issuer")).toBeInTheDocument();
    expect(screen.queryByText(real)).not.toBeInTheDocument();
  });

  it("offers the fix next to the reason, and calls it", () => {
    const onClick = vi.fn();
    render(
      <BillingIssueConfirmDialog
        {...props}
        loadError="Az OS-partner adatai eltérnek a rendelés számlázási adataitól (cím: …)."
        loadErrorAction={{
          label: "Partner frissítése a rendelés adataival",
          onClick,
        }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Partner frissítése a rendelés adataival",
      }),
    );
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

// card 24a40d20: the goods the invoice will not take from stock are named in the window, before the button
describe("a készlet figyelmeztetése", () => {
  const summary = {
    buyerName: "Kitalált Vevő Kft.",
    buyerAddress: "1011 Budapest, Fő utca 1.",
    buyerTaxNumber: null,
    buyerEuTaxNumber: null,
    buyerEmail: null,
    issueDate: "2026-12-16",
    fulfillmentDate: "2026-12-16",
    dueDate: "2026-12-24",
    paymentMethod: "Átutalás",
    showsPaymentFields: true,
    dueDateFollowsIssueDate: false,
    fingerprint: "f".repeat(64),
  };

  it("lists each warning, and nothing without one", () => {
    const { rerender } = render(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        summary={{ ...summary, stockWarnings: ["„A”: nem vonjuk le."] }}
      />,
    );
    expect(
      screen.getByTestId("billing-issue-stock-warnings"),
    ).toHaveTextContent("„A”: nem vonjuk le.");
    rerender(
      <BillingIssueConfirmDialog
        {...props}
        loadError={null}
        summary={summary}
      />,
    );
    expect(screen.queryByTestId("billing-issue-stock-warnings")).toBeNull();
  });
});
