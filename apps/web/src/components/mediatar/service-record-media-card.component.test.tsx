import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaLibraryAsset,
  MediaLibrarySearchResult,
  MediaLinkView,
  Permission,
  Session,
} from "@acropora/types";
import { PERMISSIONS } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServiceRecordMedia } from "./service-record-media-card";

/** A hibajegy és a munkalap képei a Mediatárból (os-mediatar-szerviz-foto; acrobot 68282, 68285). */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const api = vi.hoisted(() => ({
  links: vi.fn(),
  linkThumbnail: vi.fn(),
  thumbnail: vi.fn(),
  search: vi.fn(),
  albums: vi.fn(),
  createLink: vi.fn(),
  removeLink: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const who = vi.hoisted(() => ({
  permissions: [] as Permission[],
  customerId: null as string | null,
  supplierId: null as string | null,
}));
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
        role: "MANAGER",
        customerId: who.customerId,
        supplierId: who.supplierId,
        permissions: who.permissions,
      },
    } satisfies Session,
  }),
}));

const P = PERMISSIONS;
const as = (permissions: Permission[], over: Partial<typeof who> = {}) => {
  who.permissions = permissions;
  who.customerId = over.customerId ?? null;
  who.supplierId = over.supplierId ?? null;
};

const asset = (n: number): MediaLibraryAsset => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  type: "IMAGE",
  fileName: `Foto_${n}.jpg`,
  mimeType: "image/jpeg",
  takenAt: "2026-06-12T10:15:00.000Z",
  width: null,
  height: null,
  durationMs: null,
  fileSizeBytes: null,
  city: null,
  country: null,
  description: null,
  isFavorite: false,
  isOffline: false,
});
const link = (n: number, over: Partial<MediaLinkView> = {}): MediaLinkView => ({
  id: `link-${n}`,
  assetId: asset(n).id,
  subjectType: "SERVICE_JOB",
  subjectId: "job-1",
  subjectLabel: "SZ-2026-0001",
  note: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  createdByName: null,
  asset: asset(n),
  assetState: "ok",
  ...over,
});
const result = (
  items: MediaLibraryAsset[],
  nextPage: number | null = null,
): MediaLibrarySearchResult => ({
  items,
  total: items.length,
  totalIsExact: nextPage === null,
  page: 1,
  nextPage,
});

class FakeObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {
    queueMicrotask(() =>
      this.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      ),
    );
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  as([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW]);
  api.links.mockResolvedValue([link(1)]);
  api.linkThumbnail.mockResolvedValue(new Blob(["x"], { type: "image/webp" }));
  api.thumbnail.mockResolvedValue(new Blob(["x"], { type: "image/webp" }));
  api.search.mockResolvedValue(result([asset(1), asset(2)]));
  api.albums.mockResolvedValue([]);
  api.createLink.mockResolvedValue({ link: link(2), created: true });
  api.removeLink.mockResolvedValue({ ok: true });
  URL.createObjectURL = vi.fn(() => "blob:thumb");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const renderCard = () =>
  render(<ServiceRecordMedia subjectType="SERVICE_JOB" subjectId="job-1" />);

describe("ServiceRecordMedia: ki látja a kártyát", () => {
  it("a belső szervizes látja, a partner fiók NEM (akkor sem, ha a szerepe viseli a service jogokat és a mediatar.view-t), és a Mediatár API-t sem kérdezi", async () => {
    as([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW], {
      customerId: "c1",
    });
    const partner = renderCard();
    expect(
      screen.queryByRole("region", { name: "Képek a Mediatárból" }),
    ).toBeNull();
    partner.unmount();
    as([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW], {
      supplierId: "s1",
    });
    const supplier = renderCard();
    expect(
      screen.queryByRole("region", { name: "Képek a Mediatárból" }),
    ).toBeNull();
    supplier.unmount();
    expect(api.links).not.toHaveBeenCalled();
    as([P.MEDIATAR_VIEW]);
    renderCard();
    expect(
      screen.queryByRole("region", { name: "Képek a Mediatárból" }),
    ).toBeNull();
    expect(api.links).not.toHaveBeenCalled();
  });

  it("a gombok a jogok szerint: csak service.view: csak nézni; service.manage mediatar.view nélkül: leválasztani igen, kapcsolni nem; mindkettő: mindkettő", async () => {
    as([P.SERVICE_VIEW]);
    const view = renderCard();
    await screen.findByText("Foto_1.jpg");
    expect(screen.queryByRole("button", { name: /Leválasztás/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Kép kapcsolása a Mediatárból" }),
    ).toBeNull();
    view.unmount();
    as([P.SERVICE_VIEW, P.SERVICE_MANAGE]);
    const noLibrary = renderCard();
    await screen.findByText("Foto_1.jpg");
    expect(screen.getByRole("button", { name: /Leválasztás/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Kép kapcsolása a Mediatárból" }),
    ).toBeNull();
    noLibrary.unmount();
    as([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW]);
    renderCard();
    await screen.findByText("Foto_1.jpg");
    expect(
      screen.getByRole("button", { name: "Kép kapcsolása a Mediatárból" }),
    ).toBeTruthy();
  });
});

describe("ServiceRecordMedia: a képek", () => {
  it("a rekord kapcsolatait kéri a fajtával és az azonosítóval, és a bélyegképet a KAPCSOLATON át, nem a könyvtáron át", async () => {
    renderCard();
    expect(await screen.findByText("Foto_1.jpg")).toBeTruthy();
    expect(api.links).toHaveBeenCalledWith(
      "token-1",
      "SERVICE_JOB",
      "job-1",
      expect.anything(),
    );
    await waitFor(() =>
      expect(api.linkThumbnail).toHaveBeenCalledWith(
        "token-1",
        "link-1",
        expect.anything(),
      ),
    );
    expect(api.thumbnail).not.toHaveBeenCalled();
  });

  it("kép nélkül ezt mondja, és az eltűnt, illetve nem elérhető képet is mutatja a maga mondatával, thumbnail-kérés nélkül", async () => {
    api.links.mockResolvedValue([]);
    const empty = renderCard();
    expect(
      await screen.findByText(
        "Ehhez a rekordhoz még nincs kép kapcsolva a Mediatárból.",
      ),
    ).toBeTruthy();
    empty.unmount();
    api.links.mockResolvedValue([
      link(1, { asset: null, assetState: "missing" }),
      link(2, { asset: null, assetState: "unavailable" }),
    ]);
    renderCard();
    expect(
      await screen.findByText("A kép már nincs a fotótárban."),
    ).toBeTruthy();
    expect(
      screen.getByText("A fotótár most nem érhető el, a kép nem látszik."),
    ).toBeTruthy();
    expect(api.linkThumbnail).not.toHaveBeenCalled();
  });
});

describe("ServiceRecordMedia: kapcsolás a könyvtárból és leválasztás", () => {
  it("a Kép kapcsolása gomb a könyvtár-választót nyitja; egy kép választása a rekordhoz kapcsolja (fajta és azonosító), és újraolvassa a listát; a már kapcsolt kép nem választható", async () => {
    renderCard();
    await screen.findByText("Foto_1.jpg");
    fireEvent.click(
      screen.getByRole("button", { name: "Kép kapcsolása a Mediatárból" }),
    );
    const picker = await screen.findByRole("dialog", {
      name: "Kép kapcsolása a Mediatárból",
    });
    const taken = await within(picker).findByRole("button", {
      name: "Foto_1.jpg, már kapcsolva",
    });
    expect((taken as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      await within(picker).findByRole("button", {
        name: "Foto_2.jpg, kiválasztás",
      }),
    );
    await waitFor(() =>
      expect(api.createLink).toHaveBeenCalledWith("token-1", {
        assetId: asset(2).id,
        subjectType: "SERVICE_JOB",
        subjectId: "job-1",
      }),
    );
    await waitFor(() => expect(api.links).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a leválasztás előbb kérdez: a Mégsem semmit nem változtat, a Leválasztás a kapcsolat azonosítójával hív", async () => {
    renderCard();
    fireEvent.click(
      await screen.findByRole("button", { name: "Leválasztás: Foto_1.jpg" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Leválasztod a képet erről a rekordról?",
    });
    expect(api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Leválasztás: Foto_1.jpg" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Leválasztás",
      }),
    );
    await waitFor(() =>
      expect(api.removeLink).toHaveBeenCalledWith("token-1", "link-1"),
    );
    await waitFor(() => expect(api.links).toHaveBeenCalledTimes(2));
  });
});
