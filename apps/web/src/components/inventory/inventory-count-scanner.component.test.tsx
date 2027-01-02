import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  INVENTORY_COUNT_LINE_CHANGED,
  type InventoryCountDetail,
  type InventoryCountLineDetail,
  type Session,
  type UpdateInventoryCountLineInput,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";
import { parseCount, readCountEntry } from "./inventory-count-scan";

/*
  COUNTING WITH A HAND SCANNER (the dress rehearsal on the test OS, 2027-01-01). The reader types where the focus is. WHAT TURNS IT RED:
  the focus stays in the count field after Enter; the next barcode is saved as the previous product's count; a number the server did
  not take disappears without a word.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({ detail: vi.fn(), updateLineCount: vi.fn() }));
vi.mock("@/lib/api/inventory", () => ({ inventoryApi: api }));

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "raktar@acropora.local",
    displayName: "Raktáros",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};
const signedIn = vi.hoisted(() => ({
  role: "OWNER" as Session["user"]["role"],
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: { ...session, user: { ...session.user, role: signedIn.role } },
  }),
}));

const SALT = "4260119450486";
const PUMP = "036000291452";
const line = (
  n: number,
  sku: string,
  barcodes: string[],
): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku,
  productName: `Termék ${n}`,
  expectedQty: "5",
  countedQty: null,
  differenceQty: null,
  syncStatus: "PENDING",
  syncError: null,
  barcodes,
});
const lines = [
  line(1, "SALT", [SALT]),
  line(2, "PUMP", [PUMP]),
  // a short all-number SKU, as the shop has them: a count of 12 must stay a count
  line(3, "12", []),
];
const detailWith = (counted: Record<string, string>): InventoryCountDetail => ({
  id: "count-1",
  countNumber: "LELT-2027-001",
  status: "DRAFT",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2027-01-04T10:00:00.000Z",
  uploadedAt: null,
  correctedAt: null,
  lines: lines.map((row) => ({
    ...row,
    countedQty: counted[row.id] ?? null,
    differenceQty:
      counted[row.id] === undefined
        ? null
        : String(Number(counted[row.id]) - 5),
  })),
});

let stored: Record<string, string>;
let writer: Record<string, string>;
/** What another counter's page writes while this one is open. */
const colleague = (lineId: string, value: number) => {
  stored = { ...stored, [lineId]: String(value) };
  writer = { ...writer, [lineId]: "Luca" };
};
const now = (): InventoryCountDetail => {
  const detail = detailWith(stored);
  return {
    ...detail,
    lines: detail.lines.map((row) =>
      row.countedQty === null
        ? row
        : {
            ...row,
            countedByName: writer[row.id] ?? "Raktáros",
            countedAt: "2027-01-04T10:30:00.000Z",
          },
    ),
  };
};
/** The server's rule (`InventoryCountRepository.updateLineCount`): a number goes over what the page saw, and over nothing else. */
const serverWrite = (lineId: string, input: UpdateInventoryCountLineInput) => {
  const stands = stored[lineId];
  const own = (writer[lineId] ?? "Raktáros") === "Raktáros";
  const seen =
    input.seenCountedQty === null || input.seenCountedQty === undefined
      ? stands === undefined || stands === "0"
      : Number(stands) === input.seenCountedQty;
  const again = input.repeat && own && Number(stands) === input.countedQty;
  if (!seen && !again)
    throw new ApiError("Közben változott.", 409, INVENTORY_COUNT_LINE_CHANGED);
  stored = { ...stored, [lineId]: String(input.countedQty) };
  writer = { ...writer, [lineId]: "Raktáros" };
  return now();
};
const save = async (
  _token: string,
  _count: string,
  lineId: string,
  input: UpdateInventoryCountLineInput,
) => serverWrite(lineId, input);
beforeEach(() => {
  localStorage.clear();
  stored = {};
  writer = {};
  api.detail.mockReset().mockImplementation(async () => now());
  api.updateLineCount.mockReset().mockImplementation(save);
});
afterEach(() => vi.unstubAllGlobals());

const scannerField = () =>
  screen.getByLabelText<HTMLInputElement>("Vonalkód vagy cikkszám beolvasása");
const countField = (sku: string) =>
  screen.getByLabelText<HTMLInputElement>(`Leltározott mennyiség – ${sku}`);

/** Keys go to whatever has the focus, as with a reader: nothing here picks a field. */
function keys(text: string) {
  const field = document.activeElement as HTMLInputElement;
  expect(field.tagName).toBe("INPUT");
  fireEvent.change(field, { target: { value: text } });
}
function enter() {
  const field = document.activeElement as HTMLInputElement;
  const goesOn = fireEvent.keyDown(field, { key: "Enter" });
  if (goesOn && field.form) fireEvent.submit(field.form);
}

async function open() {
  const page = render(<InventoryCountDetailPage countId="count-1" />);
  await screen.findByLabelText("Leltározott mennyiség – SALT");
  act(() => scannerField().focus());
  return page;
}

describe("scan, number, Enter, and the next scan, without touching the mouse", () => {
  it("gives the focus back to the scanner, so each number lands on its own product", async () => {
    await open();
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("5");
    enter();
    expect(document.activeElement).toBe(scannerField());
    keys(PUMP);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    keys("2");
    enter();
    await waitFor(() =>
      expect(stored).toEqual({ "line-1": "5", "line-2": "2" }),
    );
    expect(
      await screen.findByText("Megszámolva: Termék 2 – 2"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Megszámolva 2 tétel, még 1 hiányzik."),
    ).toBeInTheDocument();
  });

  it("takes the next barcode scanned into the count field as a scan, and keeps the number before it", async () => {
    await open();
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    // 7, no Enter, and the next product is scanned
    keys(`7${PUMP}`);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    await waitFor(() => expect(stored).toEqual({ "line-1": "7" }));
    // and alone, over the empty field
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    expect(stored).toEqual({ "line-1": "7" });
    await waitFor(() => expect(countField("PUMP").value).toBe(""));
  });

  it("does not save an unknown code as a count, and says so on the line", async () => {
    await open();
    act(() => countField("SALT").focus());
    keys("5998200310010");
    enter();
    expect(
      (
        await screen.findAllByText(
          /„5998200310010” nem darabszám, nem mentettük/,
        )
      )[0],
    ).toBeInTheDocument();
    expect(api.updateLineCount).not.toHaveBeenCalled();
    expect(countField("SALT").value).toBe("");
  });

  it("finds the product when the reader types ö for 0", async () => {
    await open();
    keys("426ö11945ö486");
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
  });

  it("starts in the scanner field on a computer, and leaves the phone keyboard closed", async () => {
    const pointer = (kind: string) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === `(pointer: ${kind})`,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
    pointer("fine");
    const computer = render(<InventoryCountDetailPage countId="count-1" />);
    await waitFor(() => expect(document.activeElement).toBe(scannerField()));
    computer.unmount();
    pointer("coarse");
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByLabelText("Leltározott mennyiség – SALT");
    expect(document.activeElement).not.toBe(scannerField());
  });

  it("takes the focus as the fields appear, not from a field somebody stepped into since", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const page = document.createElement("div");
    document.body.append(page);
    // the first thing that can happen once the fields stand there: somebody steps into one
    const observer = new MutationObserver(() => {
      const field = screen.queryByLabelText("Leltározott mennyiség – SALT");
      if (!field) return;
      observer.disconnect();
      field.focus();
    });
    observer.observe(page, { childList: true, subtree: true });
    render(<InventoryCountDetailPage countId="count-1" />, { container: page });
    await screen.findByLabelText("Leltározott mennyiség – SALT");
    await act(async () => undefined);
    expect(document.activeElement).toBe(countField("SALT"));
  });
});

describe("a number the server did not take", () => {
  it("is named by the scanner until it is saved, and the scanner keeps the focus", async () => {
    await open();
    api.updateLineCount.mockRejectedValueOnce(
      new ApiError("Nincs hálózat.", 0),
    );
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("9");
    enter();
    expect(
      await screen.findByText("1 tétel száma nincs elmentve"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Termék 1 \(SALT\): 9\. Nincs hálózat/),
    ).toBeTruthy();
    expect(document.activeElement).toBe(scannerField());
    expect(countField("SALT").value).toBe("9");
    fireEvent.click(screen.getByRole("button", { name: "Mentés újra" }));
    await waitFor(() => expect(stored).toEqual({ "line-1": "9" }));
    await waitFor(() =>
      expect(screen.queryByText("1 tétel száma nincs elmentve")).toBeNull(),
    );
  });

  it("keeps the later line when an overtaken answer arrives after it", async () => {
    await open();
    let answerFirst: (detail: InventoryCountDetail) => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise<InventoryCountDetail>((resolve) => {
          answerFirst = resolve;
        }),
    );
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("5");
    enter();
    keys(PUMP);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    keys("2");
    enter();
    await screen.findByText("Megszámolva: Termék 2 – 2");
    // the first save's answer was made before the second line was counted
    await act(async () => answerFirst(detailWith({ "line-1": "5" })));
    await screen.findByText("Megszámolva: Termék 1 – 5");
    expect(countField("SALT").value).toBe("5");
    expect(countField("PUMP").value).toBe("2");
  });
});

/** Scan, number, Enter: nothing else is touched. */
async function countByScan(code: string, sku: string, text: string) {
  act(() => scannerField().focus());
  keys(code);
  enter();
  await waitFor(() => expect(document.activeElement).toBe(countField(sku)));
  keys(text);
  enter();
}
const question = () =>
  screen.findByRole("dialog", { name: "Ez a termék már meg van számolva" });
const noQuestion = () => expect(screen.queryByRole("dialog")).toBeNull();
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const sent = () =>
  api.updateLineCount.mock.calls.map(
    (call) => call[3] as UpdateInventoryCountLineInput,
  );

/*
  TWO NUMBERS FOR ONE PRODUCT (acrobot 88663): it stands on the shelf and in the store room. WHAT TURNS IT RED: a colleague's number is
  written over without a word; the second shelf's number is lost or added twice; a reader's Enter answers the question.
*/
describe("a product that already has a number", () => {
  it.each([
    ["Összeadom (5 + 3 = 8)", "8"],
    ["Lecserélem (3)", "3"],
    ["Mégsem (marad 5)", "5"],
  ])("a colleague counted it meanwhile: %s", async (button, ends) => {
    await open();
    colleague("line-1", 5);
    await countByScan(SALT, "SALT", "3");
    const window = await question();
    expect(window.textContent).toContain(
      "Már beírva: 5 (01. 04. 11:30 · Luca)",
    );
    expect(stored["line-1"]).toBe("5");
    press(button);
    await waitFor(() => expect(stored["line-1"]).toBe(ends));
    await waitFor(() => expect(countField("SALT").value).toBe(ends));
    noQuestion();
    expect(document.activeElement).toBe(scannerField());
  });

  it("asks when it is scanned again, for the same number too, and sends the sum over the number it was made from", async () => {
    await open();
    await countByScan(SALT, "SALT", "5");
    await screen.findByText("Megszámolva: Termék 1 – 5");
    await countByScan(SALT, "SALT", "5");
    await question();
    press("Összeadom (5 + 5 = 10)");
    await waitFor(() => expect(stored["line-1"]).toBe("10"));
    expect(sent().at(-1)).toEqual({ countedQty: 10, seenCountedQty: 5 });
  });

  it("shows the standing number beside the empty field, and a scan with no number changes nothing", async () => {
    stored = { "line-1": "5" };
    await open();
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    expect(countField("SALT").value).toBe("");
    expect(screen.getByText("Már beírva: 5")).toBeInTheDocument();
    enter();
    await waitFor(() => expect(countField("SALT").value).toBe("5"));
    noQuestion();
    expect(api.updateLineCount).not.toHaveBeenCalled();
  });

  it("does not ask when a number is corrected in its field", async () => {
    stored = { "line-1": "5" };
    await open();
    act(() => countField("SALT").focus());
    keys("6");
    enter();
    await waitFor(() => expect(stored["line-1"]).toBe("6"));
    noQuestion();
  });

  it("is not answered by a reader: no button has the focus, and a scanned code only brings a line", async () => {
    await open();
    colleague("line-1", 5);
    await countByScan(SALT, "SALT", "3");
    const window = await question();
    expect(document.activeElement).toBe(window);
    for (const key of [...PUMP, "Enter"])
      expect(fireEvent.keyDown(window, { key })).toBe(false);
    // and with a button reached by Tab
    const add = screen.getByRole("button", { name: "Összeadom (5 + 3 = 8)" });
    act(() => add.focus());
    expect(fireEvent.keyDown(add, { key: "Enter" })).toBe(false);
    expect(screen.getByText(/A beolvasás most nem számít/)).toBeInTheDocument();
    expect(stored["line-1"]).toBe("5");
    await question();
    // the second click of a double click is not an answer
    fireEvent.click(add, { detail: 2 });
    await question();
    fireEvent.click(add, { detail: 1 });
    await waitFor(() => expect(stored["line-1"]).toBe("8"));
  });

  it("asks again when the number changed while the question was open", async () => {
    await open();
    colleague("line-1", 5);
    await countByScan(SALT, "SALT", "3");
    await question();
    colleague("line-1", 6);
    press("Összeadom (5 + 3 = 8)");
    await screen.findByRole("button", { name: "Összeadom (6 + 3 = 9)" });
    expect(stored["line-1"]).toBe("6");
  });

  it("does not open over a half typed number", async () => {
    await open();
    let refuse: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () =>
            reject(new ApiError("x", 409, INVENTORY_COUNT_LINE_CHANGED));
        }),
    );
    await countByScan(SALT, "SALT", "3");
    colleague("line-1", 5);
    keys(PUMP);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    keys("1");
    await act(async () => refuse());
    await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(2));
    await act(async () => undefined);
    noQuestion();
    keys("12");
    enter();
    await question();
    await waitFor(() => expect(stored["line-2"]).toBe("12"));
  });
});

describe("a save whose answer never came", () => {
  const lostAnswer = () =>
    api.updateLineCount.mockImplementationOnce(
      async (
        _token: string,
        _count: string,
        lineId: string,
        input: UpdateInventoryCountLineInput,
      ) => {
        serverWrite(lineId, input);
        throw new ApiError("Nincs hálózat.", 0);
      },
    );

  it("is sent again without a question, and is not counted twice", async () => {
    await open();
    lostAnswer();
    await countByScan(SALT, "SALT", "5");
    const button = await screen.findByRole("button", { name: "Mentés újra" });
    // a real click takes the focus to the button
    act(() => button.focus());
    fireEvent.click(button);
    expect(document.activeElement).toBe(scannerField());
    await screen.findByText("Megszámolva: Termék 1 – 5");
    noQuestion();
    expect(stored["line-1"]).toBe("5");
    expect(sent().at(-1)).toEqual({
      countedQty: 5,
      seenCountedQty: null,
      repeat: true,
    });
  });

  it("and the other shelf's number is added to it once", async () => {
    await open();
    lostAnswer();
    await countByScan(SALT, "SALT", "5");
    await screen.findByRole("button", { name: "Mentés újra" });
    await countByScan(SALT, "SALT", "3");
    expect((await question()).textContent).toContain(
      "Már beírva: 5 (te, az imént)",
    );
    press("Összeadom (5 + 3 = 8)");
    await waitFor(() => expect(stored["line-1"]).toBe("8"));
    noQuestion();
  });

  it("and a sum that was not saved is asked about by the typed number, after a reload too", async () => {
    stored = { "line-1": "5" };
    const page = await open();
    api.updateLineCount.mockRejectedValueOnce(
      new ApiError("Nincs hálózat.", 0),
    );
    await countByScan(SALT, "SALT", "3");
    await question();
    press("Összeadom (5 + 3 = 8)");
    await screen.findByText(/nincs elmentve/);
    page.unmount();
    colleague("line-1", 6);
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Mentés újra" }));
    await question();
    press("Összeadom (6 + 3 = 9)");
    await waitFor(() => expect(stored["line-1"]).toBe("9"));
  });

  /*
    TWO NUMBERS OF THE COUNTER AND ONE OF A COLLEAGUE (barracuda, #3875): 5 here, a colleague's 7, and 3 on the next shelf are 15.
    WHAT TURNS IT RED: the number that was not saved is left out of the sum, or is in it twice.
  */
  it("a number that was not saved stays in the sum when a colleague's turns up", async () => {
    await open();
    api.updateLineCount.mockRejectedValueOnce(
      new ApiError("Nincs hálózat.", 0),
    );
    await countByScan(SALT, "SALT", "5");
    await screen.findByRole("button", { name: "Mentés újra" });
    colleague("line-1", 7);
    await countByScan(SALT, "SALT", "3");
    await question();
    press("Összeadom (5 + 3 = 8)");
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (7 + 8 = 15)" }),
    );
    await waitFor(() => expect(stored["line-1"]).toBe("15"));
    noQuestion();
    expect(screen.queryByText(/nincs elmentve/)).toBeNull();
  });

  it("the same when the first save ends without an answer while the second number waits", async () => {
    await open();
    let breakOff: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          breakOff = () => reject(new ApiError("Nincs hálózat.", 0));
        }),
    );
    await countByScan(SALT, "SALT", "5");
    await countByScan(SALT, "SALT", "3");
    colleague("line-1", 7);
    await act(async () => breakOff());
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (5 + 3 = 8)" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (7 + 8 = 15)" }),
    );
    await waitFor(() => expect(stored["line-1"]).toBe("15"));
    noQuestion();
  });

  it("a second number waits for the fate of the first, and is added to what came of it", async () => {
    await open();
    let refuse: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () =>
            reject(new ApiError("x", 409, INVENTORY_COUNT_LINE_CHANGED));
        }),
    );
    await countByScan(SALT, "SALT", "5");
    await countByScan(SALT, "SALT", "3");
    // the first is on its way: no question yet, and the counting goes on
    noQuestion();
    await waitFor(() => expect(document.activeElement).toBe(scannerField()));
    colleague("line-1", 7);
    await act(async () => refuse());
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (7 + 5 = 12)" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (12 + 3 = 15)" }),
    );
    await waitFor(() => expect(stored["line-1"]).toBe("15"));
    noQuestion();
  });

  it("the second number can be put right in its field while it waits", async () => {
    await open();
    let answer: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      (_token, _count, lineId, input) =>
        new Promise((resolve) => {
          answer = () => resolve(serverWrite(lineId, input));
        }),
    );
    await countByScan(SALT, "SALT", "5");
    await countByScan(SALT, "SALT", "3");
    act(() => countField("SALT").focus());
    keys("4");
    enter();
    await act(async () => answer());
    await question();
    press("Összeadom (5 + 4 = 9)");
    await waitFor(() => expect(stored["line-1"]).toBe("9"));
  });

  it.each([
    [undefined, "5", "6", "Összeadom (7 + 6 = 13)", "13"],
    [undefined, "5", "6", "Mégsem (marad 7)", "7"],
    // over a stored 4 the 3 is added: the field shows 7, and 8 instead of it is one more
    ["4", "3", "8", "Összeadom (7 + 4 = 11)", "11"],
  ])(
    "a number put right while its refusal arrives goes over nothing (%s, %s, %s: %s)",
    async (stands, first, second, button, ends) => {
      if (stands) stored = { "line-1": stands };
      await open();
      let refuse: () => void = () => undefined;
      api.updateLineCount.mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            refuse = () =>
              reject(new ApiError("x", 409, INVENTORY_COUNT_LINE_CHANGED));
          }),
      );
      await countByScan(SALT, "SALT", first);
      if (stands) {
        await question();
        press("Összeadom (4 + 3 = 7)");
      }
      await waitFor(() => expect(api.updateLineCount).toHaveBeenCalledTimes(1));
      act(() => countField("SALT").focus());
      keys(second);
      colleague("line-1", 7);
      await act(async () => refuse());
      noQuestion();
      enter();
      await question();
      expect(stored["line-1"]).toBe("7");
      press(button);
      await waitFor(() => expect(stored["line-1"]).toBe(ends));
      await waitFor(() => expect(countField("SALT").value).toBe(ends));
      noQuestion();
    },
  );

  it("a refusal that arrives behind a later number does not take the correction of that one", async () => {
    await open();
    let refuse: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () =>
            reject(new ApiError("x", 409, INVENTORY_COUNT_LINE_CHANGED));
        }),
    );
    await countByScan(SALT, "SALT", "5");
    await countByScan(SALT, "SALT", "3");
    act(() => countField("SALT").focus());
    keys("4");
    colleague("line-1", 7);
    await act(async () => refuse());
    enter();
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (7 + 5 = 12)" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (12 + 4 = 16)" }),
    );
    await waitFor(() => expect(stored["line-1"]).toBe("16"));
  });

  it("with two numbers waiting the field puts right the one it shows", async () => {
    await open();
    let answer: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      (_token, _count, lineId, input) =>
        new Promise((resolve) => {
          answer = () => resolve(serverWrite(lineId, input));
        }),
    );
    await countByScan(SALT, "SALT", "5");
    await countByScan(SALT, "SALT", "3");
    await countByScan(SALT, "SALT", "1");
    act(() => countField("SALT").focus());
    keys("2");
    enter();
    await act(async () => answer());
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (5 + 3 = 8)" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Összeadom (8 + 2 = 10)" }),
    );
    await waitFor(() => expect(stored["line-1"]).toBe("10"));
  });

  it("a reload in the middle of the second number keeps the one that was not saved", async () => {
    const page = await open();
    api.updateLineCount.mockRejectedValueOnce(
      new ApiError("Nincs hálózat.", 0),
    );
    await countByScan(SALT, "SALT", "5");
    await screen.findByRole("button", { name: "Mentés újra" });
    await countByScan(SALT, "SALT", "3");
    await question();
    page.unmount();
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Mentés újra" }));
    await waitFor(() => expect(stored["line-1"]).toBe("5"));
  });

  it("does not write over what a colleague counted since", async () => {
    await open();
    api.updateLineCount.mockRejectedValueOnce(
      new ApiError("Nincs hálózat.", 0),
    );
    await countByScan(SALT, "SALT", "4");
    await screen.findByRole("button", { name: "Mentés újra" });
    colleague("line-1", 7);
    press("Mentés újra");
    await question();
    expect(stored["line-1"]).toBe("7");
    press("Mégsem (marad 7)");
    await waitFor(() => expect(countField("SALT").value).toBe("7"));
    expect(screen.queryByText(/nincs elmentve/)).toBeNull();
  });
});

describe("who may count", () => {
  afterEach(() => {
    signedIn.role = "OWNER";
  });
  const sentence = "Ezt a leltárt csak nézni tudod";

  it("tells a salesperson that they can only look, and why the fields are missing", async () => {
    signedIn.role = "SALES";
    render(<InventoryCountDetailPage countId="count-1" />);
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(
      screen.getByText(/Raktár vagy Admin szerepkörrel lehet/),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Leltározott mennyiség – SALT")).toBeNull();
  });

  it("does not say so to the one who counts", async () => {
    signedIn.role = "WAREHOUSE";
    await open();
    expect(screen.queryByText(sentence)).toBeNull();
  });

  it("says nothing on a closed count", async () => {
    signedIn.role = "SALES";
    api.detail.mockImplementation(async () => ({
      ...now(),
      status: "CORRECTED",
    }));
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByText("Korrigálva");
    expect(screen.queryByText(sentence)).toBeNull();
  });
});

describe("what holds the close back", () => {
  const close = () =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Korrekció indítása",
    });

  it("a save on its way, and a number that was not saved", async () => {
    stored = { "line-1": "1", "line-2": "2", "line-3": "3" };
    await open();
    expect(close().disabled).toBe(false);
    let refuse: () => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new ApiError("Nincs hálózat.", 0));
        }),
    );
    act(() => countField("SALT").focus());
    keys("6");
    enter();
    await waitFor(() => expect(close().disabled).toBe(true));
    expect(screen.getByText(/Egy szám mentése még fut/)).toBeInTheDocument();
    await act(async () => refuse());
    expect(screen.getByText(/Van el nem mentett szám/)).toBeInTheDocument();
    expect(close().disabled).toBe(true);
    press("Mentés újra");
    await waitFor(() => expect(close().disabled).toBe(false));
  });
});

describe("what was written into a count field", () => {
  it("keeps what was refused in sight after the next save", async () => {
    await open();
    await countByScan(SALT, "SALT", "55998200310010");
    await countByScan(PUMP, "PUMP", "2");
    await screen.findByText("Megszámolva: Termék 2 – 2");
    expect(
      screen.getByText(/Termék 1: „55998200310010” nem darabszám/),
    ).toBeInTheDocument();
    await countByScan(SALT, "SALT", "5");
    await screen.findByText("Megszámolva: Termék 1 – 5");
    expect(screen.queryByText("Amit beírtál, nem darabszám")).toBeNull();
  });

  it("reads a count with a comma or a point, and nothing that is not one", () => {
    expect(parseCount(" 2,5 ")).toBe(2.5);
    expect(parseCount("0")).toBe(0);
    expect(parseCount("99999")).toBe(99_999);
    for (const text of ["", "-1", "1e3", "100000", "96385074", "3 db"])
      expect(parseCount(text)).toBeNull();
  });

  it("tells a count, a scan and a scan after a count apart", () => {
    expect(readCountEntry("12", lines)).toEqual({ kind: "count", value: 12 });
    expect(readCountEntry(SALT, lines)).toMatchObject({
      kind: "scan",
      count: null,
      line: { sku: "SALT" },
    });
    expect(readCountEntry(`2,5${PUMP}`, lines)).toMatchObject({
      kind: "scan",
      count: 2.5,
      line: { sku: "PUMP" },
    });
    expect(readCountEntry("99999999999", lines)).toEqual({ kind: "refused" });
    // the letters are turned back to find a code, never to make a count
    expect(readCountEntry("9ö", lines)).toEqual({ kind: "refused" });
    expect(readCountEntry("426ö11945ö486", lines)).toMatchObject({
      kind: "scan",
      count: null,
    });
    expect(readCountEntry("5ö426ö11945ö486", lines)).toEqual({
      kind: "refused",
    });
    // the zero belongs to the count
    expect(readCountEntry(`50${SALT}`, lines)).toMatchObject({
      kind: "scan",
      count: 50,
    });
    expect(readCountEntry(`7${PUMP}`, lines)).toMatchObject({ count: 7 });
    expect(readCountEntry(`70${PUMP}`, lines)).toEqual({ kind: "refused" });
  });
});
