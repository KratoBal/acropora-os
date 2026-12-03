import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopStuckMails } from "./webshop-stuck-mails";

/*
  THE STUCK WEBSHOP MAILS (no fallback mail, Balazs 2026-10-05 20:11 UTC).
  WHAT TURNS RED: a stuck mail does not show its reason; the retry does not
  go out or does not reload; a refused retry is swallowed; an unreadable queue
  breaks the page instead of saying so.
*/
const api = vi.hoisted(() => ({
  stuck: vi.fn(),
  retry: vi.fn(),
  discard: vi.fn(),
}));
vi.mock("@/lib/api/webshop-mail-outbox", () => ({ webshopMailOutboxApi: api }));

const MAIL = {
  id: "wmout_1",
  template: "order-shipped",
  display_id: 38,
  resource_id: "order_38",
  to: "vevo@example.hu",
  attempts: 1,
  failure_kind: "permanent" as const,
  last_error:
    "A(z) WEBSHOP_ORDER_SHIPPED sablonban ismeretlen változó áll: {{x}}.",
  created_at: "2026-10-05T20:00:00.000Z",
  next_attempt_at: null,
  alerted_at: "2026-10-05T20:00:01.000Z",
};

beforeEach(() => {
  api.stuck.mockReset().mockResolvedValue({ items: [MAIL], count: 1 });
  api.retry
    .mockReset()
    .mockResolvedValue({ ...MAIL, failure_kind: "transient" });
  api.discard.mockReset().mockResolvedValue(MAIL);
});

describe("WebshopStuckMails", () => {
  it("shows the mail, its template and the render endpoint's own reason", async () => {
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    expect(await screen.findByText("Elakadt webshop levelek (1)")).toBeTruthy();
    expect(screen.getByText("Csomag átadva a szállítónak")).toBeTruthy();
    expect(screen.getByText("Sablon-hiba")).toBeTruthy();
    expect(screen.getByText(MAIL.last_error)).toBeTruthy();
  });

  it("the template name opens that template", async () => {
    const open = vi.fn();
    render(<WebshopStuckMails token="t" onOpenTemplate={open} />);
    fireEvent.click(await screen.findByText("Csomag átadva a szállítónak"));
    expect(open).toHaveBeenCalledWith("WEBSHOP_ORDER_SHIPPED");
  });

  it("retry puts it back and reloads the list", async () => {
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    api.stuck.mockResolvedValueOnce({ items: [], count: 0 });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Újra sorba: Csomag átadva a szállítónak #38",
      }),
    );
    await waitFor(() => expect(api.retry).toHaveBeenCalledWith("t", "wmout_1"));
    await waitFor(() =>
      expect(screen.queryByText("Elakadt webshop levelek (1)")).toBeNull(),
    );
  });

  it("a refused retry says why, next to the mail", async () => {
    api.retry.mockRejectedValue(
      new Error("Ez a levél már kiment, nem kell újra sorba tenni."),
    );
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: /Újra sorba/ }));
    expect(
      await screen.findByText(
        "Ez a levél már kiment, nem kell újra sorba tenni.",
      ),
    ).toBeTruthy();
  });

  it("an unreadable queue is one quiet line, and nothing stuck shows nothing", async () => {
    api.stuck.mockRejectedValueOnce(
      new Error("A webshop levél-sora most nem érhető el (HTTP 404)."),
    );
    const { unmount } = render(
      <WebshopStuckMails token="t" onOpenTemplate={() => undefined} />,
    );
    expect(
      await screen.findByText(
        /most nem olvashatók: A webshop levél-sora most nem érhető el/,
      ),
    ).toBeTruthy();
    unmount();
    api.stuck.mockResolvedValueOnce({ items: [], count: 0 });
    const { container } = render(
      <WebshopStuckMails token="t" onOpenTemplate={() => undefined} />,
    );
    await waitFor(() => expect(api.stuck).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  // card ab9a3cff: a stuck mail can be thrown away, after a question; who and when are kept by the OS and the webshop
  it("the discard asks first, names the mail and the address, and sends nothing until it is confirmed; Mégsem sends nothing", async () => {
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Elvetés: Csomag átadva a szállítónak #38",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Elveted ezt a levelet: Csomag átadva a szállítónak #38?",
    });
    expect(dialog.textContent).toContain("vevo@example.hu");
    expect(api.discard).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.discard).not.toHaveBeenCalled();
  });

  it("the Elvetés button has the danger style, not the faded grey that reads as disabled (it is live and opens a destructive question)", async () => {
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    const button = await screen.findByRole("button", {
      name: "Elvetés: Csomag átadva a szállítónak #38",
    });
    expect(button.className).toContain("text-red-600");
    expect(button.className).toContain("ring-red-200");
    expect(button.className).not.toContain("text-pilot-grey-500");
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("a confirmed discard goes to that mail only and reloads the list; the mail no longer shows", async () => {
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    api.stuck.mockResolvedValueOnce({ items: [], count: 0 });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Elvetés: Csomag átadva a szállítónak #38",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elvetés",
      }),
    );
    await waitFor(() =>
      expect(api.discard).toHaveBeenCalledWith("t", "wmout_1"),
    );
    expect(api.discard).toHaveBeenCalledTimes(1);
    expect(api.retry).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByText("Elakadt webshop levelek (1)")).toBeNull(),
    );
  });

  it("a refused discard says why, next to the mail, and the mail stays", async () => {
    api.discard.mockRejectedValue(
      new Error("Ez a levél már kiment, nem lehet elvetni."),
    );
    render(<WebshopStuckMails token="t" onOpenTemplate={() => undefined} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Elvetés: Csomag átadva a szállítónak #38",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elvetés",
      }),
    );
    expect(
      await screen.findByText("Ez a levél már kiment, nem lehet elvetni."),
    ).toBeTruthy();
    expect(screen.getByText("Elakadt webshop levelek (1)")).toBeTruthy();
  });
});
