import { render, screen, waitFor, within } from "@testing-library/react";
import type { WebshopOrderAttentionResponse } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopOrderAttention, waitingText } from "./webshop-order-attention";

/*
  A FIGYELMET KÉRŐ RENDELÉSEK PANELJE (commerce-audit-p1, P1/6). MI PIROSÍT: ha
  a hiányzó bolti rendelés nem jelenik meg a sorok között; ha a sor nem a
  rendelésre mutat; ha a webshop 404-et ad (a végpont még nincs), és mégis megjelenik valami; ha hibát
  ad, és a panel hallgat (egy néma panel "nincs teendő"-nek látszik); ha nincs teendő, és mégis panel áll a lapon; ha a hiba
  elviszi a panelt vagy a listát; ha a perc/óra/nap felirat felcserélődik.
*/
const api = vi.hoisted(() => ({ attention: vi.fn() }));
vi.mock("@/lib/api/webshop-orders", () => ({ webshopOrdersApi: api }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-pilot" }),
}));

const RESPONSE: WebshopOrderAttentionResponse = {
  available: true,
  count: 2,
  items: [
    {
      kind: "pickup_missing",
      orderId: "order_1",
      displayId: 57,
      since: "2026-10-27T15:00:00.000Z",
      waiting: 60,
      retryStopped: null,
    },
    {
      kind: "pickup_missing",
      orderId: null,
      displayId: null,
      since: "2026-10-27T14:00:00.000Z",
      waiting: 120,
      retryStopped: null,
    },
  ],
};

beforeEach(() => {
  api.attention.mockReset();
});

describe("WebshopOrderAttention", () => {
  it("lists each order with its reason and how long it waits, linked to the order when there is one", async () => {
    api.attention.mockResolvedValue(RESPONSE);
    render(<WebshopOrderAttention token="t" />);
    const panel = await screen.findByTestId("figyelem-panel");
    expect(within(panel).getByText(/Figyelmet kér: 2 rendelés/)).toBeTruthy();
    const rows = within(panel).getAllByTestId("figyelem-sor");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("data-kind")).toBe("pickup_missing");
    expect(rows[0]!.textContent).toContain(
      "hiányzik a bolti (élő állatos) rendelés",
    );
    expect(rows[0]!.textContent).toContain("1 órája");
    const link = within(rows[0]!).getByRole("link", { name: "#57" });
    expect(link.getAttribute("href")).toBe("/webshop/rendelesek/order_1");
    // a rendelés nélküli sor is ott van, link nélkül
    expect(rows[1]!.textContent).toContain("2 órája");
    expect(within(rows[1]!).queryByRole("link")).toBeNull();
  });

  // card 24a40d20: the OS's own entries stay visible when the webshop cannot be read
  it("lists the OS's missing stock entries even when the webshop list is unreadable", async () => {
    api.attention.mockResolvedValue({
      available: false,
      reason: "error",
      count: 1,
      items: [{ ...RESPONSE.items[0]!, kind: "invoice_stock_missing" }],
    });
    render(<WebshopOrderAttention token="t" />);
    const panel = await screen.findByTestId("figyelem-panel");
    expect(panel.textContent).toContain(
      "a számla kész, a készlet könyvelése vagy a bolti elszámolás elmaradt",
    );
    expect(panel.textContent).toContain(
      "A webshop listája most nem olvasható.",
    );
  });

  // card 17b5e4ae. RED when: the missing money and the missing invoice read alike, or one hides the other; who closed it is not said
  it("says of a closed pickup what was missing, the money or the invoice, and who closed it", async () => {
    const closed = (
      closedPickup: WebshopOrderAttentionResponse["items"][number]["closedPickup"],
    ) => ({
      ...RESPONSE.items[0]!,
      kind: "pickup_closed_unsettled" as const,
      orderId: `order_${closedPickup!.unpaid}_${closedPickup!.invoiceMissing}`,
      closedPickup,
    });
    api.attention.mockResolvedValue({
      available: true,
      count: 3,
      items: [
        closed({ unpaid: "transfer", by: "Kis Anna" }),
        closed({ invoiceMissing: true, by: null }),
        closed({ unpaid: "card", invoiceMissing: true, by: "Kis Anna" }),
      ],
    });
    render(<WebshopOrderAttention token="t" />);
    const rows = await screen.findAllByTestId("figyelem-sor");
    expect(rows.map((row) => row.textContent)).toEqual([
      "#57: a bolti átvételt pénz nélkül (az átutalás nem érkezett meg) zárták le, 1 órája (Kis Anna)",
      "#57: a bolti átvételt számla nélkül (a lezáráskor azt jelölték, hogy később készül) zárták le, 1 órája",
      "#57: a bolti átvételt pénz nélkül (a kártyáról nem jött pénz) és számla nélkül (a lezáráskor azt jelölték, hogy később készül) zárták le, 1 órája (Kis Anna)",
    ]);
  });

  it("shows nothing when nothing needs attention", async () => {
    api.attention.mockResolvedValue({ available: true, count: 0, items: [] });
    const { container } = render(<WebshopOrderAttention token="t" />);
    await waitFor(() => expect(api.attention).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("shows nothing at all, not even a grey line, when the webshop does not know the endpoint yet (404)", async () => {
    api.attention.mockResolvedValue({
      available: false,
      reason: "not_found",
      count: 0,
      items: [],
    });
    const { container } = render(<WebshopOrderAttention token="t" />);
    await waitFor(() => expect(api.attention).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("figyelem-nem-elerheto")).toBeNull();
    expect(screen.queryByTestId("figyelem-panel")).toBeNull();
  });

  it("says it cannot read the list when the webshop errors or has no connection, and does not pretend there is nothing to do", async () => {
    api.attention.mockResolvedValue({
      available: false,
      reason: "error",
      count: 0,
      items: [],
    });
    render(<WebshopOrderAttention token="t" />);
    const note = await screen.findByTestId("figyelem-nem-elerheto");
    expect(note.textContent).toContain("Ez nem azt jelenti, hogy nincs teendő");
    expect(screen.queryByTestId("figyelem-panel")).toBeNull();
  });

  it("a failing request to the OS itself becomes the same note, not an error that breaks the page", async () => {
    api.attention.mockRejectedValue(new Error("502"));
    render(<WebshopOrderAttention token="t" />);
    expect(await screen.findByTestId("figyelem-nem-elerheto")).toBeTruthy();
  });

  /*
    WHAT THE OS COULD NOT READ OF ITS OWN (card d00ed502). RED when a failed read looks like "nothing to do", with or without other entries;
    when a switched-off settlement or a good read is talked about.
  */
  it("says which of the OS's own entries could not be read, and stays silent when there is nothing to say", async () => {
    const panel = (
      own: WebshopOrderAttentionResponse["own"],
      shop: Partial<WebshopOrderAttentionResponse> = {},
    ) => {
      api.attention.mockReset();
      api.attention.mockResolvedValue({
        available: true,
        count: 0,
        items: [],
        ...shop,
        own,
      });
      return render(<WebshopOrderAttention token="t" />);
    };
    const says = async (text: string, ...answer: Parameters<typeof panel>) => {
      const view = panel(...answer);
      await waitFor(() => expect(view.container.textContent).toBe(text));
      view.unmount();
    };
    const NOT_NONE = "Ez nem azt jelenti, hogy nincs teendő.";
    const STOCK =
      "Most nem olvasható, melyik webshop-számla készlete nincs levonva vagy visszaírva.";
    const PICKUPS =
      "Most nem olvasható, melyik bolti átvételt zárták le pénz vagy számla nélkül.";
    const SHOP = "A webshop listája most nem olvasható.";
    const START =
      "A készlet levonása be van kapcsolva, de a kezdő időpontja hiányzik vagy hibás, ezért az elmaradt levonások itt nem látszanak. Szólj a fejlesztőnek.";
    const down = { available: false, reason: "error" } as const;
    const unknown = { available: false, reason: "not_found" } as const;
    await says(STOCK + NOT_NONE, { stock: "error", closedPickups: "read" });
    await says(START + NOT_NONE, { stock: "no_start", closedPickups: "read" });
    await says(
      STOCK + PICKUPS + SHOP + NOT_NONE,
      { stock: "error", closedPickups: "error" },
      down,
    );
    await says(
      PICKUPS + NOT_NONE,
      { stock: "off", closedPickups: "error" },
      unknown,
    );

    const beside = panel(
      { stock: "error", closedPickups: "read" },
      { count: RESPONSE.count, items: RESPONSE.items },
    );
    await waitFor(() =>
      expect(beside.container.textContent).toContain("Figyelmet kér"),
    );
    expect(beside.container.textContent).toContain(STOCK);
    beside.unmount();

    for (const own of [
      { stock: "off", closedPickups: "read" },
      {
        stock: "read",
        stockSince: "2027-01-06T08:00:00.000Z",
        closedPickups: "read",
      },
    ] as const) {
      const view = panel(own);
      await waitFor(() => expect(api.attention).toHaveBeenCalled());
      // time to draw the answer: an empty page right after the call would prove nothing
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(view.container.textContent).toBe("");
      view.unmount();
    }
  });

  /*
    A LEÁLLÍTOTT PRÓBÁLKOZÁS NEM ZÁRJA A BEJEGYZÉST (acrobot, 2026-10-27 20:51
    UTC): a kártyán a zárolás még állhat, a feloldás emberi döntés. A sor ott
    marad, és kimondja a leállítást, az indokot és a napot.
  */
  it("keeps an order whose retry was stopped on the list and says who stopped it why and when", async () => {
    api.attention.mockResolvedValue({
      available: true,
      count: 2,
      items: [
        {
          ...RESPONSE.items[0]!,
          retryStopped: {
            at: "2026-10-27T13:00:00.000Z",
            reason: "a vevő lemondta az élő állatot",
            by: "user_1",
          },
        },
        RESPONSE.items[1]!,
      ],
    });
    render(<WebshopOrderAttention token="t" />);
    const rows = await screen.findAllByTestId("figyelem-sor");
    expect(rows).toHaveLength(2);
    const stopped = within(rows[0]!).getByTestId("figyelem-leallitva");
    expect(stopped.textContent).toContain("leállítva");
    expect(stopped.textContent).toContain("2026. 10. 27.");
    expect(stopped.textContent).toContain("a vevő lemondta az élő állatot");
    expect(stopped.textContent).toContain("emberi döntés");
    expect(rows[0]!.getAttribute("data-retry-stopped")).toBe("true");
    // the running one carries no such line
    expect(within(rows[1]!).queryByTestId("figyelem-leallitva")).toBeNull();
    expect(rows[1]!.getAttribute("data-retry-stopped")).toBeNull();
  });

  // card c550937d
  it("says that the shipped order of an entry is closed, once, even with a stopped retry", async () => {
    api.attention.mockResolvedValue({
      available: true,
      count: 2,
      items: [
        {
          ...RESPONSE.items[0]!,
          calledOff: true,
          retryStopped: { at: "", reason: "", by: null },
        },
        RESPONSE.items[1]!,
      ],
    });
    render(<WebshopOrderAttention token="t" />);
    const rows = await screen.findAllByTestId("figyelem-sor");
    expect(
      within(rows[0]!).getByTestId("figyelem-lezarva").textContent,
    ).toMatch(/le van zárva, bolti rendelés nem\s+készül/);
    expect(within(rows[0]!).queryByTestId("figyelem-leallitva")).toBeNull();
    expect(within(rows[1]!).queryByTestId("figyelem-lezarva")).toBeNull();
  });

  it("a kind this OS does not know yet still says to open the order and look", async () => {
    api.attention.mockResolvedValue({
      available: true,
      count: 1,
      items: [{ ...RESPONSE.items[0]!, kind: "something_new" }],
    });
    render(<WebshopOrderAttention token="t" />);
    const row = await screen.findByTestId("figyelem-sor");
    expect(row.textContent).toContain(
      "a webshop figyelmet kér ehhez a rendeléshez, nyisd meg és nézd át",
    );
  });

  // card 04d5ffc8
  it.each([
    ["nothing was taken", true],
    ["the money is in", undefined],
  ])(
    "names both orders of a closed shipped order with a live pickup order: %s",
    async (_name, cardUnpaid) => {
      api.attention.mockResolvedValue({
        available: true,
        count: 1,
        items: [
          {
            ...RESPONSE.items[0]!,
            kind: "closed_pickup_live",
            // as the webshop sends it: the pair's row is marked called off too
            calledOff: true,
            pickupOrder: { orderId: "order_p", displayId: 61 },
            ...(cardUnpaid ? { cardUnpaid } : {}),
          },
        ],
      });
      render(<WebshopOrderAttention token="t" />);
      const row = await screen.findByTestId("figyelem-sor");
      expect(row.textContent).toContain("sikertelenül lezárult");
      const pair = within(row).getByTestId("figyelem-bolti-parja");
      expect(
        within(pair).getByRole("link", { name: "#61" }).getAttribute("href"),
      ).toBe("/webshop/rendelesek/order_p");
      expect(pair.textContent?.includes("a pénztárnál kell fizetni")).toBe(
        !!cardUnpaid,
      );
      expect(pair.textContent?.includes("kérdezd meg a vevőt")).toBe(
        !cardUnpaid,
      );
      // no "no pickup order will be made" beside a live one
      expect(within(row).queryByTestId("figyelem-lezarva")).toBeNull();
    },
  );

  // card a8daad20. RED when: a shop that knows the settling still sends to the internal note, or says that the row goes after 30 days; a covered one says that the money is here; the row asks to send money that may have been sent once
  it("settled on the order's page: the row says so, and what is not known", async () => {
    const row = (stripeRefundId: string, covered: boolean) => ({
      ...RESPONSE.items[0]!,
      kind: "card_refund_sent_back" as const,
      cardRefund: { amount: 3000, stripeRefundId, shared: false, covered },
    });
    api.attention.mockResolvedValue({
      available: true,
      count: 2,
      items: [row("re_1", false), row("re_2", true)],
    });
    render(<WebshopOrderAttention token="t" />);
    const rows = await screen.findAllByTestId("figyelem-sor");
    const text = rows.map((item) => item.textContent!.replace(/\s+/g, " "));
    expect(text[0]).toBe(
      "#57: a kártyás visszatérítést a bank visszaküldte, a pénz nálunk van, 1 órája. Összeg: 3000 Ft, a Stripe-ban: re_1. Mielőtt bármit küldenél, nyisd meg a rendelést: ott áll a teendő, és az is, ha egyszer már elküldték. Ha kész, ott jelöld rendezettnek.",
    );
    expect(text[1]).toContain("nem látszik, megvan-e a vevőnek, 1 órája");
    expect(text[1]).toContain("Mielőtt bármit küldenél, nyisd meg");
    expect(text[1]).not.toContain("a pénz nálunk van");
  });

  // card 909d3764. RED when: the amount, Stripe's id or the way back is missing; the row, which stands after a transfer too, does not say to look first; a mixed cart is sent to Stripe; two refunds of one order are one row
  it("a live order's card refund the bank sent back: how much, which one, and what to do", async () => {
    const row = (stripeRefundId: string, shared: boolean) => ({
      ...RESPONSE.items[0]!,
      kind: "card_refund_sent_back" as const,
      cardRefund: { amount: 3000, stripeRefundId, shared },
    });
    api.attention.mockResolvedValue({
      available: true,
      count: 3,
      items: [
        row("re_1", false),
        row("re_2", true),
        { ...RESPONSE.items[0]!, kind: "card_refund_sent_back" },
      ],
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<WebshopOrderAttention token="t" />);
    const rows = await screen.findAllByTestId("figyelem-sor");
    const text = rows.map((item) => item.textContent!.replace(/\s+/g, " "));
    expect(text[0]).toBe(
      "#57: a kártyás visszatérítést a bank visszaküldte, a pénz nálunk van, 1 órája. Összeg: 3000 Ft, a Stripe-ban: re_1. Előbb nézd meg a rendelés belső megjegyzését, nem küldte-e már vissza valaki. Ha nem, térítsd vissza a Stripe irányítópultján vagy átutalással. Ha átutaltad, írd be a belső megjegyzésbe: ez a sor utána is itt marad, legfeljebb 30 napig. A webshop adminjából ne térítsd vissza újra: ott ez a pénz már visszatérítettként áll.",
    );
    // the only way back on a mixed cart is one the shop does not see
    expect(text[1]).toContain(
      "re_2. Előbb nézd meg a rendelés belső megjegyzését, nem küldte-e már vissza valaki. Ha nem, térítsd vissza átutalással (két rendelés",
    );
    expect(text[1]).toContain("Ha átutaltad, írd be a belső megjegyzésbe");
    expect(text[1]).not.toContain("irányítópult");
    // without the details the row still says what happened
    expect(text[2]).toBe(
      "#57: a kártyás visszatérítést a bank visszaküldte, a pénz nálunk van, 1 órája",
    );
    // no two rows with the same key
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("a stopped order with no readable date or no reason still says it was stopped", async () => {
    api.attention.mockResolvedValue({
      available: true,
      count: 1,
      items: [
        {
          ...RESPONSE.items[0]!,
          retryStopped: { at: "", reason: "", by: null },
        },
      ],
    });
    render(<WebshopOrderAttention token="t" />);
    const stopped = await screen.findByTestId("figyelem-leallitva");
    expect(stopped.textContent).toContain("Az ismételt próbálkozás leállítva.");
  });

  it("asks with a cookie session too, whose token is empty (6f8e6f23)", async () => {
    api.attention.mockResolvedValue(RESPONSE);
    render(<WebshopOrderAttention token="" />);
    expect(await screen.findByTestId("figyelem-panel")).toBeTruthy();
    expect(api.attention).toHaveBeenCalledTimes(1);
  });

  it("writes the wait in minutes, hours or days", () => {
    const pickup = (waiting: number) =>
      waitingText({
        kind: "pickup_missing",
        orderId: null,
        displayId: null,
        since: "x",
        waiting,
        retryStopped: null,
      });
    expect(pickup(45)).toBe("45 perce");
    expect(pickup(60)).toBe("1 órája");
    expect(pickup(47 * 60)).toBe("47 órája");
    expect(pickup(72 * 60)).toBe("3 napja");
  });
});
