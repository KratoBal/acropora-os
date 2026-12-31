import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  MediaTaggingAlbumSetting,
  MediaTaggingAlbumsResponse,
  UserRole,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  MediaTaggingAlbums,
  UPLOAD_ALBUM_WARNING,
} from "./media-tagging-albums";

/*
  THE ALBUM SWITCHES ON THE TAGGING PANEL (task os-mediatar-cimkezes-albumok). RED when: a person without mediatar.tag sees the list or
  makes a call; a manager (no settings.manage) gets a switch; a switch goes without a reason of at least 3 characters, or sends the
  reason untrimmed, or the wrong direction; the upload album's warning is missing; the list is not reloaded after a switch.
*/
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const api = vi.hoisted(() => ({
  taggingAlbums: vi.fn(),
  setTaggingAlbum: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const auth = vi.hoisted(() => ({ role: "ADMIN" as UserRole }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "U",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    },
  }),
}));

const PROBA = "00000000-0000-4000-9000-0000000000a1";
const FELTOLTES = "00000000-0000-4000-9000-0000000000b1";
const album = (
  over: Partial<MediaTaggingAlbumSetting>,
): MediaTaggingAlbumSetting => ({
  albumId: PROBA,
  name: "Médiatár próba",
  assetCount: 93,
  inLibrary: true,
  enabled: true,
  source: "DEFAULT",
  uploadAlbum: false,
  changedAt: null,
  reason: null,
  ...over,
});
const LIST: MediaTaggingAlbumsResponse = {
  albums: [
    album({}),
    album({
      albumId: FELTOLTES,
      name: "OS feltöltés",
      assetCount: 108,
      enabled: false,
      source: "NONE",
      uploadAlbum: true,
    }),
  ],
  libraryError: null,
};

beforeEach(() => {
  auth.role = "ADMIN";
  api.taggingAlbums.mockReset().mockResolvedValue(LIST);
  api.setTaggingAlbum.mockReset().mockResolvedValue(album({}));
});

describe("MediaTaggingAlbums", () => {
  it("lists the albums with their state; the upload album carries the warning", async () => {
    render(<MediaTaggingAlbums token="token-1" />);
    expect(await screen.findByText("OS feltöltés")).toBeInTheDocument();
    expect(screen.getByText("Médiatár próba")).toBeInTheDocument();
    expect(screen.getByText("Címkézve")).toBeInTheDocument();
    expect(screen.getByText("Nincs címkézve")).toBeInTheDocument();
    expect(screen.getByText(UPLOAD_ALBUM_WARNING)).toBeInTheDocument();
    expect(api.taggingAlbums).toHaveBeenCalledWith(
      "token-1",
      expect.anything(),
    );
  });

  it("an admin switches the upload album ON only with a reason of 3+ characters; it is sent trimmed and the list reloads", async () => {
    render(<MediaTaggingAlbums token="token-1" />);
    await screen.findByText("OS feltöltés");
    fireEvent.click(screen.getByRole("button", { name: "Bekapcsolás" }));
    const confirm = screen.getByRole("button", { name: "Bekapcsolom" });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Indoklás"), {
      target: { value: " ab " },
    });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Indoklás"), {
      target: { value: "  Balázs, OS szál, msg 1580890284081021019  " },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.setTaggingAlbum).toHaveBeenCalledWith("token-1", FELTOLTES, {
        enabled: true,
        reason: "Balázs, OS szál, msg 1580890284081021019",
      }),
    );
    await waitFor(() => expect(api.taggingAlbums).toHaveBeenCalledTimes(2));
  });

  it("switching an ON album asks to switch it OFF", async () => {
    render(<MediaTaggingAlbums token="token-1" />);
    await screen.findByText("Médiatár próba");
    fireEvent.click(screen.getByRole("button", { name: "Kikapcsolás" }));
    fireEvent.change(screen.getByLabelText("Indoklás"), {
      target: { value: "a próba vége" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Kikapcsolom" }));
    await waitFor(() =>
      expect(api.setTaggingAlbum).toHaveBeenCalledWith("token-1", PROBA, {
        enabled: false,
        reason: "a próba vége",
      }),
    );
  });

  it("a manager reads the list but gets no switch", async () => {
    auth.role = "MANAGER";
    render(<MediaTaggingAlbums token="token-1" />);
    await screen.findByText("OS feltöltés");
    expect(screen.queryByRole("button", { name: "Bekapcsolás" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Kikapcsolás" })).toBeNull();
    expect(
      screen.getByText(
        "Albumot a tulajdonos vagy az admin kapcsolhat be vagy ki.",
      ),
    ).toBeInTheDocument();
  });

  it("without mediatar.tag nothing shows and nothing is asked", () => {
    auth.role = "SERVICE";
    const { container } = render(<MediaTaggingAlbums token="token-1" />);
    expect(container).toBeEmptyDOMElement();
    expect(api.taggingAlbums).not.toHaveBeenCalled();
  });
});
