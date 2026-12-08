import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { MediaAssetProjectView } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaAssetProject } from "./media-asset-project";

/** Egy kép projekt-sora (mediatar-projektek-s3): melyik projekté, melyik mappában, linkkel; ahol egyikhez sem tartozik, semmi. */
const api = vi.hoisted(() => ({ assetProject: vi.fn() }));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const view = (
  over: Partial<MediaAssetProjectView> = {},
): MediaAssetProjectView => ({
  code: "2026-12-kalcium-alapok",
  folder: "08_render",
  project: {
    id: "p1",
    code: "2026-12-kalcium-alapok",
    title: "Kalcium alapok",
    status: "EDITING",
  },
  ...over,
});

beforeEach(() => {
  api.assetProject.mockResolvedValue(view());
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MediaAssetProject", () => {
  it("names the project and its folder, with a link to the project's page", async () => {
    render(<MediaAssetProject token="t" assetId="a1" />);
    const line = await screen.findByLabelText("A kép projektje");
    expect(line.textContent).toContain("Ehhez a projekthez tartozik:");
    expect(line.textContent).toContain("(08_render mappa)");
    const link = screen.getByRole("link", { name: "Kalcium alapok" });
    expect(link.getAttribute("href")).toBe("/mediatar/projektek/p1");
    expect(api.assetProject).toHaveBeenCalledWith("t", "a1", expect.anything());
  });

  it("a folder whose code has no project in the OS says that, without a link", async () => {
    api.assetProject.mockResolvedValue(view({ project: null }));
    render(<MediaAssetProject token="t" assetId="a1" />);
    const line = await screen.findByLabelText("A kép projektje");
    expect(line.textContent).toBe(
      "A 2026-12-kalcium-alapok projekt 08_render mappájában van, de az OS-ben nincs ilyen projekt.",
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a picture of no project, an empty answer and a failed read show nothing at all", async () => {
    for (const settle of [
      () => api.assetProject.mockResolvedValue(null),
      () => api.assetProject.mockResolvedValue(undefined),
      () =>
        api.assetProject.mockImplementation(() =>
          Promise.reject(new ApiError("x", 502)),
        ),
    ]) {
      settle();
      // a sibling stays on the screen: a component that crashed would detach its root and leave an equally empty container
      const { container, unmount } = render(
        <>
          <span>testvér</span>
          <MediaAssetProject token="t" assetId="a1" />
        </>,
      );
      await waitFor(() => expect(api.assetProject).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(container.textContent).toBe("testvér");
      unmount();
      api.assetProject.mockClear();
    }
  });

  it("another picture asks again, and the line of the first is not shown for the second", async () => {
    const { rerender } = render(<MediaAssetProject token="t" assetId="a1" />);
    await screen.findByLabelText("A kép projektje");
    api.assetProject.mockResolvedValue(null);
    rerender(<MediaAssetProject token="t" assetId="a2" />);
    await waitFor(() =>
      expect(api.assetProject).toHaveBeenLastCalledWith(
        "t",
        "a2",
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("A kép projektje")).toBeNull(),
    );
  });
});
