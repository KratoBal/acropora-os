import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MediaVideo } from "./media-video";

/*
  A VIDEÓ A NAGY ELŐNÉZETBEN (task os-mediatar-video-lejatszas). Mitől piros: a lejátszó elindul, mielőtt kiderül, hogy van-e lejátszható
  változat; egy 409 (nincs átkódolt változat) vagy egy hiba hibaoldalt ad kép és mondat helyett; a lejátszó nem a szerver lejátszási
  címét kéri, vagy iPhone-on teljes képernyőre ugrik (playsInline nélkül); a lejátszó saját hibája után üres keret marad.
*/
const api = vi.hoisted(() => ({
  videoAvailability: vi.fn(),
  videoUrl: vi.fn((id: string) => `/api/mediatar/assets/${id}/video`),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
vi.mock("./media-image", () => ({
  MediaImage: ({ assetId, alt }: { assetId: string; alt: string }) => (
    <img data-asset={assetId} alt={alt} />
  ),
}));

const ID = "00000000-0000-4000-8000-0000000000c1";

beforeEach(() => api.videoAvailability.mockResolvedValue("ready"));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MediaVideo", () => {
  it("asks first, then plays from the server's playback address with controls and inline on a phone", async () => {
    const { container } = render(
      <MediaVideo token="t" assetId={ID} alt="Kalcium" />,
    );
    expect(container.querySelector("video")).toBeNull();
    const video = await screen.findByLabelText("Kalcium");
    expect(video.tagName).toBe("VIDEO");
    expect(video.getAttribute("src")).toBe(`/api/mediatar/assets/${ID}/video`);
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(api.videoAvailability).toHaveBeenCalledWith(
      "t",
      ID,
      expect.anything(),
    );
  });

  it("no playable copy yet (409): the preview picture stays with a sentence, no player and no error page", async () => {
    api.videoAvailability.mockResolvedValue("not_transcoded");
    const { container } = render(
      <MediaVideo token="t" assetId={ID} alt="Kalcium" />,
    );
    expect(
      await screen.findByText(
        "A videónak még nincs böngészőben lejátszható változata",
      ),
    ).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(`img[data-asset="${ID}"]`)).toBeTruthy();
  });

  it("a failed check, or a player that fails, leaves the picture and says the video cannot play now", async () => {
    api.videoAvailability.mockRejectedValue(new TypeError("network"));
    render(<MediaVideo token="t" assetId={ID} alt="Kalcium" />);
    expect(
      await screen.findByText("A videó most nem játszható le"),
    ).toBeTruthy();
    cleanup();
    api.videoAvailability.mockResolvedValue("ready");
    const { container } = render(
      <MediaVideo token="t" assetId={ID} alt="Kalcium" />,
    );
    fireEvent.error(await screen.findByLabelText("Kalcium"));
    expect(
      await screen.findByText("A videó most nem játszható le"),
    ).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
  });
});
