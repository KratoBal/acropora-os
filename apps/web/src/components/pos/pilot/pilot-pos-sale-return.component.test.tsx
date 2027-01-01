import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  PosReturnLoyalty,
  PosSaleDetail,
  PosSaleReturnLoyalty,
  PosSaleReturns,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { PilotPosSaleReturn } from "./pilot-pos-sale-return";

/*
  THE RETURN CARD (card 0beddccf). WHAT TURNS IT RED: a return sent without being asked, with other lines than chosen, more than is left,
  or a piece kept off the stock without a reason; the shown money is not what the server will give back; after a lost answer a CHANGED
  request can be sent, or the same one with a new key (either takes the goods back twice), or the retry is gone; a broken connection, as the
  real client reports it, is taken for a refusal; an older sale that can only come back whole
  offers a choice; the steps the OS does not do are not written out; the form is there without orders.manage or against a refusal.
*/

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  saleReturns: vi.fn(),
  returnSale: vi.fn(),
  retryReturnLoyalty: vi.fn(),
  resolveReturnLoyalty: vi.fn(),
}));
vi.mock("@/lib/api/pos", () => ({ posApi: api }));

const sale = (over: Partial<PosSaleDetail> = {}) =>
  ({
    id: "sale-1",
    orderNumber: "POS-0001",
    paymentMethod: "CARD",
    customerName: "Kiss Anna",
    lines: [
      { id: "l1", productName: "ReefMat 500", unit: "db" },
      { id: "l2", productName: "Só 20 kg", unit: "db" },
    ],
    ...over,
  }) as unknown as PosSaleDetail;

const line = (
  lineId: string,
  sold: number,
  returned: number,
  paid: number,
  returnedGross: number,
) => ({
  lineId,
  quantity: String(sold),
  returnedQuantity: String(returned),
  returnableQuantity: String(sold - returned),
  paidGross: String(paid),
  returnableGross: String(paid - returnedGross),
});

const state = (over: Partial<PosSaleReturns> = {}): PosSaleReturns => ({
  refusal: null,
  wholeOnly: false,
  loyalty: null,
  // three for 1000 Ft, one of them back already for 333
  lines: [line("l1", 3, 1, 1000, 333), line("l2", 1, 0, 5000, 0)],
  returns: [],
  ...over,
});

const recorded = {
  id: "r1",
  number: "VISSZ-1",
  totalGross: "334",
  refundGross: "334",
  loyalty: null,
  refundMethod: "CARD",
  lines: [],
};

const onReturned = vi.fn();
const mount = (canManage = true, over: Partial<PosSaleDetail> = {}) =>
  render(
    createElement(PilotPosSaleReturn, {
      sale: sale(over),
      token: "t",
      canManage,
      onReturned,
    }),
  );
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => screen.getByRole("button", { name: "Visszavétel" });
const sent = (call = 0) => api.returnSale.mock.calls[call]![2];

beforeEach(() => {
  api.saleReturns.mockReset();
  api.saleReturns.mockResolvedValue(state());
  api.returnSale.mockReset();
  api.returnSale.mockResolvedValue(recorded);
  api.retryReturnLoyalty.mockReset();
  api.resolveReturnLoyalty.mockReset();
  onReturned.mockReset();
});

describe("PilotPosSaleReturn", () => {
  it("asks first, then sends only the chosen line; says what is left to do and has the invoice read again", async () => {
    mount();
    await screen.findByText("ReefMat 500");
    expect(submit()).toBeDisabled();
    type("Visszavett darab: ReefMat 500", "1");
    // the server's rounding: 667 is due after two pieces, 333 went back already
    expect(screen.getByText("Visszajár: 334 Ft")).toBeInTheDocument();
    fireEvent.click(submit());
    expect(api.returnSale).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "1 tétel jön vissza, ebből 1 a készletre. A vevő 334 Ft-ot kap vissza (Kártya).",
    );
    press("Visszavétel rögzítése");
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("VISSZ-1");
    for (const step of [
      /pénztárgépen/,
      /kártyás terminálon/,
      /sztornózni kell/,
      /Hűségpont/,
    ])
      expect(status).toHaveTextContent(step);
    expect(sent()).toEqual({
      key: expect.stringMatching(/^visszavetel-[A-Za-z0-9-]{8,52}$/),
      refundMethod: "CARD",
      lines: [{ lineId: "l1", quantity: 1, restock: true }],
    });
    expect(onReturned).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.saleReturns).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Visszavett darab: ReefMat 500")).toHaveValue(
      null,
    );
  });

  it("the cancelled question sends nothing and keeps what was typed", async () => {
    mount();
    await screen.findByText("ReefMat 500");
    press("Minden tétel");
    expect(screen.getByText("Visszajár: 5667 Ft")).toBeInTheDocument();
    fireEvent.click(submit());
    press("Mégsem");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.returnSale).not.toHaveBeenCalled();
    expect(screen.getByText("Visszajár: 5667 Ft")).toBeInTheDocument();
  });

  it("a piece that stays off the stock needs the reason", async () => {
    mount();
    await screen.findByText("Só 20 kg");
    type("Visszavett darab: Só 20 kg", "1");
    type("Hová kerül: Só 20 kg", "no");
    expect(submit()).toBeDisabled();
    expect(screen.getByText(/Írd be, miért nem/)).toBeInTheDocument();
    type(/^Megjegyzés/, "  kiszakadt a zsák ");
    type("Hogyan kapja vissza a pénzt", "CASH_DESK");
    fireEvent.click(submit());
    expect(screen.getByRole("dialog")).toHaveTextContent("ebből 0 a készletre");
    press("Visszavétel rögzítése");
    await screen.findByRole("status");
    expect(sent()).toMatchObject({
      refundMethod: "CASH_DESK",
      note: "kiszakadt a zsák",
      lines: [{ lineId: "l2", quantity: 1, restock: false }],
    });
  });

  it("does not offer more than is left, or less than nothing", async () => {
    mount();
    await screen.findByText("ReefMat 500");
    for (const wrong of ["3", "-1"]) {
      type("Visszavett darab: ReefMat 500", wrong);
      expect(screen.getByRole("alert")).toHaveTextContent(/több van megadva/);
      expect(submit()).toBeDisabled();
    }
    type("Visszavett darab: ReefMat 500", "2");
    expect(submit()).toBeEnabled();
  });

  it("after a lost answer only the SAME request can go again; the next return has a new key", async () => {
    api.returnSale
      .mockRejectedValueOnce(new ApiError("A szerver nem érhető el.", 0))
      .mockRejectedValueOnce(new ApiError("Bad gateway", 502));
    mount();
    await screen.findByText("ReefMat 500");
    type("Visszavett darab: ReefMat 500", "1");
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    await screen.findByText("Nem tudni, hogy rögzült-e");
    const again = await screen.findByRole("button", { name: "Újrapróbálás" });
    await waitFor(() => expect(again).toBeEnabled());
    // no form to change the request in, only what was sent
    expect(screen.queryByRole("form")).toBeNull();
    expect(
      screen.getByRole("list", { name: "Az elküldött visszavétel" }),
    ).toHaveTextContent("ReefMat 500: 1 db");
    expect(onReturned).not.toHaveBeenCalled();

    const retry = async (times: number) => {
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Újrapróbálás" }),
        ).toBeEnabled(),
      );
      press("Újrapróbálás");
      await waitFor(() => expect(api.returnSale).toHaveBeenCalledTimes(times));
    };
    await retry(2);
    await retry(3);
    await screen.findByRole("status");
    expect(sent(1)).toEqual(sent(0));
    expect(sent(2)).toEqual(sent(0));

    await waitFor(() =>
      expect(
        screen.getByLabelText("Visszavett darab: ReefMat 500"),
      ).toBeEnabled(),
    );
    type("Visszavett darab: ReefMat 500", "1");
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    await waitFor(() => expect(api.returnSale).toHaveBeenCalledTimes(4));
    expect(sent(3).key).not.toBe(sent(0).key);
  });

  it("through the REAL client: a broken connection and a proxy's 404 or 502 are lost answers, and the same body goes again", async () => {
    const real =
      await vi.importActual<typeof import("@/lib/api/pos")>("@/lib/api/pos");
    api.returnSale.mockImplementation(real.posApi.returnSale);
    const fetched = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // the proxy, while the server behind it is being replaced
      .mockResolvedValueOnce(
        new Response("404 page not found", { status: 404 }),
      )
      .mockResolvedValueOnce(new Response("Bad gateway", { status: 502 }))
      // the answer broke off half-way
      .mockResolvedValueOnce(new Response('{"id":"r1","numb', { status: 201 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(recorded), { status: 201 }),
      );
    vi.stubGlobal("fetch", fetched);
    try {
      mount();
      await screen.findByText("ReefMat 500");
      type("Visszavett darab: ReefMat 500", "1");
      fireEvent.click(submit());
      press("Visszavétel rögzítése");
      for (let times = 2; times <= 5; times++) {
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: "Újrapróbálás" }),
          ).toBeEnabled(),
        );
        expect(screen.getByText("Nem tudni, hogy rögzült-e")).toBeVisible();
        press("Újrapróbálás");
        await waitFor(() => expect(fetched).toHaveBeenCalledTimes(times));
      }
      expect(await screen.findByRole("status")).toHaveTextContent("VISSZ-1");
      const bodies = fetched.mock.calls.map(([, init]) => init.body);
      expect(bodies[0]).toContain('"key":"visszavetel-');
      expect(new Set(bodies).size).toBe(1);
      expect(onReturned).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the lost return took the last piece: the retry stays, and its steps are told", async () => {
    api.returnSale.mockRejectedValueOnce(
      new ApiError("A szerver nem érhető el.", 0),
    );
    mount();
    await screen.findByText("ReefMat 500");
    press("Minden tétel");
    // it was recorded after all: the sale read again has nothing left
    api.saleReturns.mockResolvedValue(
      state({
        lines: [line("l1", 3, 3, 1000, 1000), line("l2", 1, 1, 5000, 5000)],
      }),
    );
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    await screen.findByText("Az eladás minden tételét visszavették.");
    expect(screen.getByText("Nem tudni, hogy rögzült-e")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Újrapróbálás" }),
      ).toBeEnabled(),
    );
    press("Újrapróbálás");
    expect(await screen.findByRole("status")).toHaveTextContent(
      /kártyás terminálon/,
    );
    expect(sent(1)).toEqual(sent(0));
    expect(onReturned).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Nem tudni, hogy rögzült-e")).toBeNull();
    expect(screen.queryByRole("button", { name: "Újrapróbálás" })).toBeNull();
  });

  it("a refusal of the retry is shown even when there is no form any more", async () => {
    api.returnSale
      .mockRejectedValueOnce(new ApiError("A szerver nem érhető el.", 0))
      .mockRejectedValueOnce(new ApiError("Az eladást közben törölték.", 409));
    mount();
    await screen.findByText("ReefMat 500");
    type("Visszavett darab: ReefMat 500", "1");
    api.saleReturns.mockResolvedValue(state({ refusal: "Törölt eladás." }));
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Újrapróbálás" }),
      ).toBeEnabled(),
    );
    press("Újrapróbálás");
    await screen.findByText("Az eladást közben törölték.");
    expect(screen.getByText("A visszavétel nem rögzült")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Újrapróbálás" })).toBeNull();
  });

  it("shows the server's refusal and what is left now, and lets the person correct it", async () => {
    api.returnSale.mockRejectedValueOnce(
      new ApiError("Legfeljebb 1 db vehető vissza.", 409),
    );
    mount();
    await screen.findByText("ReefMat 500");
    type("Visszavett darab: ReefMat 500", "2");
    api.saleReturns.mockResolvedValue(
      state({ lines: [line("l1", 3, 2, 1000, 667)] }),
    );
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    expect(
      await screen.findByText("Legfeljebb 1 db vehető vissza."),
    ).toBeInTheDocument();
    // with the amount: the other line has one piece left from the start
    expect(
      await screen.findByText(/Visszavehető: 1 db, 333/),
    ).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    type("Visszavett darab: ReefMat 500", "1");
    await waitFor(() => expect(submit()).toBeEnabled());
  });

  it("an older sale that cannot be split: no choice, everything left goes back to the stock", async () => {
    api.saleReturns.mockResolvedValue(state({ wholeOnly: true }));
    mount();
    await screen.findByText(/csak minden megmaradt tétel egyszerre/);
    expect(screen.queryByLabelText(/Visszavett darab|Hová kerül/)).toBeNull();
    press("Minden megmaradt tétel visszavétele");
    press("Visszavétel rögzítése");
    await screen.findByRole("status");
    expect(sent().lines).toEqual([
      { lineId: "l1", quantity: 2, restock: true },
      { lineId: "l2", quantity: 1, restock: true },
    ]);
  });

  it("a refused sale shows why and no form; a fully returned one shows only what came back", async () => {
    api.saleReturns.mockResolvedValue(state({ refusal: "Ponttal fizették." }));
    const refused = mount();
    expect(await screen.findByText("Ponttal fizették.")).toBeInTheDocument();
    expect(screen.queryByRole("form")).toBeNull();
    refused.unmount();

    api.saleReturns.mockResolvedValue(
      state({
        lines: [line("l2", 1, 1, 5000, 5000)],
        returns: [
          {
            ...recorded,
            totalGross: "5000",
            refundGross: "5000",
            refundMethod: "CASH_DESK",
            saleId: "sale-1",
            orderNumber: "POS-0001",
            note: "kiszakadt",
            performedByName: "Eladó Éva",
            occurredAt: "2026-12-23T10:00:00.000Z",
            lines: [
              {
                lineId: "l2",
                sku: "SO",
                productName: "Só 20 kg",
                quantity: "1",
                unit: "db",
                gross: "5000",
                restock: false,
              },
            ],
          },
        ],
      }),
    );
    mount();
    const past = await screen.findByRole("list", {
      name: "Korábbi visszavételek",
    });
    for (const text of [
      "5000 Ft · Kassza",
      "Só 20 kg: 1 db, nem került vissza a készletre",
      "Eladó Éva · kiszakadt",
    ])
      expect(within(past).getByRole("listitem")).toHaveTextContent(text);
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByText(/minden tételét visszavették/)).toBeInTheDocument();
  });

  it("without orders.manage there is no card while nothing came back, and no form next to what did", async () => {
    const { container } = mount(false);
    // the answer itself (the test setup delays every mock): an empty page before it proves nothing
    expect(api.saleReturns).toHaveBeenCalledTimes(1);
    await act(async () => {
      await api.saleReturns.mock.results[0]!.value;
    });
    expect(container).toBeEmptyDOMElement();
    cleanup();

    api.saleReturns.mockResolvedValue(
      state({
        returns: [
          {
            ...recorded,
            refundMethod: "CARD",
            saleId: "sale-1",
            orderNumber: "POS-0001",
            note: null,
            performedByName: null,
            occurredAt: "2026-12-23T10:00:00.000Z",
          },
        ],
      }),
    );
    mount(false);
    expect(
      await screen.findByRole("list", { name: "Korábbi visszavételek" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("an anonymous cash sale is not told about points or the card terminal; a failed read is said", async () => {
    api.returnSale.mockResolvedValue({ ...recorded, refundMethod: "CASH" });
    const cash = mount(true, { customerName: null, paymentMethod: "CASH" });
    await screen.findByText("ReefMat 500");
    press("Minden tétel");
    fireEvent.click(submit());
    press("Visszavétel rögzítése");
    const status = await screen.findByRole("status");
    expect(status).not.toHaveTextContent(/Hűségpont|terminál/);
    expect(status).toHaveTextContent(/pénztárgépen/);
    cash.unmount();

    api.saleReturns.mockRejectedValue(new Error("Nincs kapcsolat."));
    mount();
    expect(await screen.findByText("Nincs kapcsolat.")).toBeInTheDocument();
  });
});

/*
  A SALE PAID WITH POINTS (card 3b24c63d). WHAT TURNS IT RED: the screen shows or sends other money or points than the server will count;
  the whole price is shown as money anywhere; money is asked about when none goes back; a sale that comes back only whole lets a part
  be chosen; points that did not get back are not said, or can be closed by hand without a word.
*/
describe("PilotPosSaleReturn, a sale paid with points", () => {
  /** 6000 Ft, 2000 of it in points; one piece for 333 Ft came back with 111 points. */
  const loyalty = (
    over: Partial<PosSaleReturnLoyalty> = {},
  ): PosSaleReturnLoyalty => ({
    paidGross: 6000,
    redeemedPoints: 2000,
    pointValueHuf: 1,
    returnedGross: 333,
    returnedPoints: 111,
    atOnce: false,
    ...over,
  });
  const past = (credit: Partial<PosReturnLoyalty> = {}) => ({
    ...recorded,
    totalGross: "333",
    refundGross: "222",
    loyalty: {
      points: 111,
      gross: "111",
      state: "DONE" as const,
      reason: null,
      ...credit,
    },
    refundMethod: "CARD" as const,
    saleId: "sale-1",
    orderNumber: "POS-0001",
    note: null,
    performedByName: "Eladó Éva",
    occurredAt: "2026-12-23T10:00:00.000Z",
  });
  const stopped = (canManage = true) => {
    api.saleReturns.mockResolvedValue(
      state({
        loyalty: loyalty(),
        returns: [past({ state: "DIVERGED", reason: "GAVE_UP" })],
      }),
    );
    return mount(canManage);
  };

  it("shows the money and the points apart, asks with both, and sends what it showed", async () => {
    api.saleReturns.mockResolvedValue(state({ loyalty: loyalty() }));
    api.returnSale.mockResolvedValue({
      ...past({ points: 111, state: "PENDING" }),
      number: "VISSZ-2",
      totalGross: "334",
      refundGross: "223",
    });
    mount();
    await screen.findByText("ReefMat 500");
    type("Visszavett darab: ReefMat 500", "1");
    // (333 + 334) * 2000 / 6000 = 222 points so far, 111 of them already back
    expect(screen.getByText("Visszajár pénzben: 223 Ft")).toBeInTheDocument();
    expect(screen.getByText("Visszajár pontban: 111 pont")).toBeInTheDocument();
    fireEvent.click(submit());
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "A vevő 223 Ft-ot (Kártya) és 111 pontot kap vissza.",
    );
    press("Visszavétel rögzítése");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Visszajár a vevőnek: 223 Ft és 111 pont.",
    );
    expect(sent().shown).toEqual({ money: 223, points: 111 });
  });

  it("everything that is left brings back every point that is left", async () => {
    api.saleReturns.mockResolvedValue(
      state({ loyalty: loyalty({ returnedPoints: 110 }) }),
    );
    mount();
    await screen.findByText("ReefMat 500");
    press("Minden tétel");
    expect(
      screen.getByText("Visszajár pontban: 1890 pont"),
    ).toBeInTheDocument();
    expect(screen.getByText("Visszajár pénzben: 3777 Ft")).toBeInTheDocument();
  });

  it("paid wholly with points: no money, no question how, no step on the card terminal", async () => {
    api.saleReturns.mockResolvedValue(
      state({
        loyalty: loyalty({ redeemedPoints: 6000, returnedPoints: 333 }),
      }),
    );
    api.returnSale.mockResolvedValue({
      ...past({ points: 334 }),
      refundGross: "0",
    });
    mount();
    await screen.findByText("ReefMat 500");
    type("Visszavett darab: ReefMat 500", "1");
    expect(screen.getByText(/Csak pont jár vissza/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Hogyan kapja vissza a pénzt")).toBeNull();
    fireEvent.click(submit());
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "A vevő 334 pontot kap vissza, pénzt nem.",
    );
    press("Visszavétel rögzítése");
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Visszajár a vevőnek: 334 pont.");
    expect(status).not.toHaveTextContent(/terminál/);
    expect(sent()).toMatchObject({
      refundMethod: "CARD",
      shown: { money: 0, points: 334 },
    });
  });

  it("a point that was not worth 1 Ft: only everything at once, but a damaged piece stays off the stock", async () => {
    api.saleReturns.mockResolvedValue(
      state({
        loyalty: loyalty({
          redeemedPoints: 1000,
          pointValueHuf: 2,
          returnedGross: 0,
          returnedPoints: 0,
          atOnce: true,
        }),
        lines: [line("l1", 3, 0, 1000, 0), line("l2", 1, 0, 5000, 0)],
      }),
    );
    mount();
    await screen.findByText(/egy pont nem 1 Ft volt/);
    expect(screen.getByLabelText("Visszavett darab: Só 20 kg")).toBeDisabled();
    expect(screen.getByText("Visszajár pénzben: 4000 Ft")).toBeInTheDocument();
    type("Hová kerül: Só 20 kg", "no");
    type(/^Megjegyzés/, "kiszakadt");
    press("Minden megmaradt tétel visszavétele");
    press("Visszavétel rögzítése");
    await screen.findByRole("status");
    expect(sent()).toMatchObject({
      shown: { money: 4000, points: 1000 },
      lines: [
        { lineId: "l1", quantity: 3, restock: true },
        { lineId: "l2", quantity: 1, restock: false },
      ],
    });
  });

  it("an earlier return says the money and the points, and a waiting one that it goes by itself", async () => {
    api.saleReturns.mockResolvedValue(
      state({ loyalty: loyalty(), returns: [past({ state: "PENDING" })] }),
    );
    mount();
    const row = await screen.findByRole("list", {
      name: "Korábbi visszavételek",
    });
    expect(row).toHaveTextContent("222 Ft és 111 pont · Kártya");
    expect(row).toHaveTextContent(/111 pont: .*magától megtörténik/);
    expect(screen.getByText("222 Ft és 111 pont visszaadva")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Próbáld újra" })).toBeNull();
  });

  it("a stopped one says why, and is tried again", async () => {
    stopped();
    expect(
      await screen.findByText(
        /111 pont: nem ment vissza, mert a webshop sokadik/,
      ),
    ).toBeInTheDocument();
    api.retryReturnLoyalty.mockResolvedValue(past());
    api.saleReturns.mockResolvedValue(
      state({ loyalty: loyalty(), returns: [past()] }),
    );
    press("Próbáld újra");
    expect(await screen.findByText("111 pont: visszaírva.")).toBeVisible();
    expect(api.retryReturnLoyalty).toHaveBeenCalledWith("t", "r1");
    expect(api.resolveReturnLoyalty).not.toHaveBeenCalled();
  });

  it("is closed by hand only with a note, after the warning; a refusal is shown and the state read again", async () => {
    stopped();
    await screen.findByRole("button", { name: "Próbáld újra" });
    press("Kézzel rendezve");
    expect(screen.getByText(/nézd meg a vevő pontmozgásait/)).toBeVisible();
    type("Mit ellenőriztél vagy javítottál", "   rövid    ");
    expect(screen.getByRole("button", { name: "Lezárás" })).toBeDisabled();
    type("Mit ellenőriztél vagy javítottál", " jóváírtam a webshopban ");
    api.resolveReturnLoyalty.mockRejectedValueOnce(
      new ApiError("Ennek a pontja nem vár kézi döntésre.", 409),
    );
    press("Lezárás");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "nem vár kézi döntésre",
    );
    await waitFor(() => expect(api.saleReturns).toHaveBeenCalledTimes(2));
    expect(api.resolveReturnLoyalty).toHaveBeenCalledWith(
      "t",
      "r1",
      "jóváírtam a webshopban",
    );
  });

  it("without orders.manage the stopped one is said, with no buttons", async () => {
    stopped(false);
    expect(await screen.findByText(/nem ment vissza/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
