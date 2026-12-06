import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentPairingSuggestion, UserRole } from "@acropora/types";

import { ContentPairingBox } from "./content-pairing-box";

/**
 * "EZ A TI FACEBOOK-POSTOTOK?" (B alak, S2b). MI PIROSIT: ha a doboz tippel (kijelöl egy "valószínű" találatot), ha a döntés nem a javaslat és a tétel
 * azonosítóival megy, ha a nézőnek, akinek nincs szerkesztői joga, gombot kínál, ha a hiba elnyelődik és a doboz mégis "kész"-et jelez, ha a kiküldött és az
 * ütemezett poszt ugyanazt a mondatot kapja (a kettő mást jelent), vagy ha a Facebook-link nem nyílik biztonságosan.
 */
const api = vi.hoisted(() => ({
  pairingConfirm: vi.fn(),
  pairingDismiss: vi.fn(),
}));
let role: UserRole = "MANAGER";

vi.mock("@/lib/api/content", () => ({ contentApi: api }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token-1",
      user: {
        id: "user-1",
        email: "l@acropora.local",
        displayName: "Luca",
        role,
      },
    },
  }),
}));

const suggestion = (
  over: Partial<ContentPairingSuggestion> = {},
): ContentPairingSuggestion => ({
  id: "s1",
  externalUrl: "https://www.facebook.com/111/posts/222",
  title: "Új halak érkeztek",
  state: "SENT",
  at: "2026-12-01T10:00:00.000Z",
  ...over,
});

beforeEach(() => {
  role = "MANAGER";
  api.pairingConfirm.mockReset().mockResolvedValue({ outcome: "paired" });
  api.pairingDismiss.mockReset().mockResolvedValue({ dismissed: true });
});

describe("the question", () => {
  it("asks in plain words, names the post, links to it safely and offers exactly two answers", () => {
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText("Ez a ti Facebook-posztotok?")).toBeTruthy();
    expect(screen.getByText(/Ugyanezen a napon/)).toBeTruthy();
    expect(screen.getByText(/„Új halak érkeztek”/)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Megnézem a Facebookon" });
    expect(link.getAttribute("href")).toBe(
      "https://www.facebook.com/111/posts/222",
    );
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(
      screen.getByRole("button", { name: "Igen, ez a mi posztunk" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Nem, ez másik poszt" }),
    ).toBeTruthy();
  });

  it("a scheduled post is worded as scheduled, and a sent one as sent (they mean different things)", () => {
    const { unmount } = render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion({ state: "SCHEDULED" })]}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText(/be van ütemezve/)).toBeTruthy();
    expect(screen.queryByText(/kiküldöttnek számít/)).toBeNull();
    unmount();
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText(/kiküldöttnek számít/)).toBeTruthy();
  });

  it("without a suggestion it is not there at all, and it does not guess a probable match", () => {
    const { container } = render(
      <ContentPairingBox contentId="c1" suggestions={[]} onDone={() => {}} />,
    );
    expect(container.textContent).toBe("");
  });
});

describe("the answer", () => {
  it("'yes' confirms exactly this suggestion on this item, then tells the page to reload", async () => {
    const onDone = vi.fn();
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={onDone}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Igen, ez a mi posztunk" }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(api.pairingConfirm).toHaveBeenCalledWith("token-1", "c1", "s1");
    expect(api.pairingDismiss).not.toHaveBeenCalled();
  });

  it("'no' dismisses it, and only that", async () => {
    const onDone = vi.fn();
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={onDone}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Nem, ez másik poszt" }),
    );
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(api.pairingDismiss).toHaveBeenCalledWith("token-1", "c1", "s1");
    expect(api.pairingConfirm).not.toHaveBeenCalled();
  });

  it("a refusal is shown with its words and the page is NOT told it is done", async () => {
    api.pairingConfirm.mockRejectedValue(
      new Error("Ehhez a tételhez már egy másik Facebook-poszt tartozik."),
    );
    const onDone = vi.fn();
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={onDone}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Igen, ez a mi posztunk" }),
    );
    await waitFor(() =>
      expect(
        screen.getByText(/már egy másik Facebook-poszt tartozik/),
      ).toBeTruthy(),
    );
    expect(onDone).not.toHaveBeenCalled();
  });

  it("someone without content.manage sees the question but no button, and is told why", () => {
    role = "VIEWER";
    render(
      <ContentPairingBox
        contentId="c1"
        suggestions={[suggestion()]}
        onDone={() => {}}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Igen, ez a mi posztunk" }),
    ).toBeNull();
    expect(
      screen.getByText(/tartalom-szerkesztői jogosultság kell/),
    ).toBeTruthy();
  });
});
