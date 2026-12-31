import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  hasPermission,
  isNavigationEntryVisible,
  NAVIGATION_FEATURES,
  USER_ROLES,
  type NavigationEntryView,
  type UserRole,
} from "@acropora/types";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WEBSHOP_SETTINGS_AREAS,
  type SettingsLink,
} from "./settings-overview-page";
import { WebshopSettingsPage } from "./webshop-settings-page";

// the pages draw PilotThemeRoot since Picasso 3.16, and its font is a build-time asset
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub", variable: "pilot-inter" }),
}));

/*
  THE WEBSHOP SETTINGS PAGE (Balázs, 2026-10-26 13:05 UTC, msg
  1564263673932026020; acrobot's decision). WHAT TURNS RED: a card links to a
  page that does not exist; a card shows to someone its own entry or right
  would hide it from; a feature-gated card (the home page, the coupons) ignores
  its served switch; the menu entry's rule drifts from the union of its cards.
*/
const auth = vi.hoisted(() => ({
  role: "OWNER" as UserRole,
  navigation: [] as Pick<NavigationEntryView, "id">[],
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token-1",
      user: { id: "user-1", email: "b@acropora.local", role: auth.role },
      navigation: auth.navigation,
    },
  }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const APP = join(process.cwd(), "src", "app", "(shell)");
const oldalFajlja = (href: string) =>
  join(
    APP,
    ...href.replace(/^\//, "").replace(/\?.*$/, "").split("/"),
    "page.tsx",
  );

const links = WEBSHOP_SETTINGS_AREAS.flatMap((area) => area.links);
const ALL_FEATURES = new Set(NAVIGATION_FEATURES);
const linkVisible = (link: SettingsLink, role: UserRole) =>
  "entryId" in link
    ? isNavigationEntryVisible(link.entryId, { role }, ALL_FEATURES)
    : hasPermission({ role }, link.permission);

const hrefsOnScreen = () =>
  screen.queryAllByRole("link").map((elem) => elem.getAttribute("href"));

beforeEach(() => {
  auth.role = "OWNER";
  auth.navigation = [];
});

describe("Webshop beállítások", () => {
  it("holds the cards acrobot listed, each pointing at an existing page", () => {
    expect(links.map((link) => link.href)).toEqual([
      "/admin/integrations/unas/connection",
      "/admin/integrations/unas",
      // the read-only run list of the relation rebuild (task os-kapcsolat-ujraepites-futasok): no menu entry, the endpoint asks products.view
      "/admin/integrations/unas/kapcsolat-ujraepites",
      "/admin/integrations/medusa/connection",
      // the stored price stops list (task t-20261117-arstop-web): no menu entry, the endpoint asks inventory.view
      "/admin/integrations/medusa/price-stops",
      "/admin/integrations/medusa/redirect-plan",
      "/beallitasok/rendeles-elavulas",
      "/beallitasok/levelsablonok?csoport=webshop",
      // the legal texts of the order confirmation (acrobot 77757): saved in the OS, a live confirmation holds until all four are there
      "/beallitasok/webshop-jogi-szovegek",
      // the customer mail switches (card cdb171a9): behind their own served switch
      "/webshop/ertesitesek",
      // the coupons (card 393ae5cb): behind their own served switch, like the home page
      "/webshop/kuponok",
      // the customer discount (card 20713f62): the same switch and right as the coupons
      "/webshop/egyedi-kedvezmenyek",
      // the gift cards (card 495c0007): behind their own served switch
      "/webshop/ajandekkartyak",
      // deleting an account at the customer's request (card 73bc282f): where there is a webshop
      "/webshop/fiok-torlese",
      // the shipping fees and payment methods (card e0e2378b): behind their own served switch
      "/webshop/szallitas-fizetes",
      // the loyalty redemption and the Omnibus threshold (acrobot 60467): behind their own served switch
      "/webshop/arszabalyok",
      // the customer texts (card 7bfca4eb): behind their own served switch
      "/webshop/vevoi-szovegek",
      "/admin/kezdolap",
    ]);
    expect(links.filter((link) => !existsSync(oldalFajlja(link.href)))).toEqual(
      [],
    );
    // control: the existence check can see a missing page
    expect(existsSync(oldalFajlja("/nincs-ilyen-oldal?csoport=x"))).toBe(false);
    expect(existsSync(oldalFajlja("/webshop/beallitasok"))).toBe(true);
  });

  it("shows the owner every card, the home page and the coupon ones only with their served switches", () => {
    render(<WebshopSettingsPage />);
    expect(screen.getByRole("heading", { name: "Webshop beállítások" }));
    const without = hrefsOnScreen();
    expect(without).not.toContain("/admin/kezdolap");
    expect(without).not.toContain("/webshop/kuponok");
    expect(without).not.toContain("/webshop/egyedi-kedvezmenyek");
    expect(without).not.toContain("/webshop/szallitas-fizetes");
    expect(without).not.toContain("/webshop/ertesitesek");
    expect(without).not.toContain("/webshop/ajandekkartyak");
    expect(without).not.toContain("/webshop/fiok-torlese");
    expect(without).not.toContain("/webshop/arszabalyok");
    expect(without).not.toContain("/webshop/vevoi-szovegek");
    expect(without).toContain("/admin/integrations/medusa/connection");
  });

  it("the served switches bring their cards", () => {
    auth.navigation = [
      { id: "homepage-content" },
      { id: "webshop-coupons" },
      { id: "webshop-shipping-settings" },
      { id: "webshop-mail-events" },
      { id: "webshop-price-rules" },
      { id: "webshop-customer-texts" },
      { id: "webshop-gift-cards" },
      { id: "webshop-account-deletion" },
    ];
    render(<WebshopSettingsPage />);
    expect(hrefsOnScreen().sort()).toEqual(
      links.map((link) => link.href).sort(),
    );
  });

  it("shows each role exactly the cards its rights reach", () => {
    auth.navigation = [
      { id: "homepage-content" },
      { id: "webshop-coupons" },
      { id: "webshop-shipping-settings" },
      { id: "webshop-mail-events" },
      { id: "webshop-price-rules" },
      { id: "webshop-customer-texts" },
      { id: "webshop-gift-cards" },
      { id: "webshop-account-deletion" },
    ];
    for (const role of USER_ROLES) {
      auth.role = role;
      const { unmount } = render(<WebshopSettingsPage />);
      expect([role, hrefsOnScreen().sort()]).toEqual([
        role,
        links
          .filter((link) => linkVisible(link, role))
          .map((link) => link.href)
          .sort(),
      ]);
      unmount();
    }
  });

  /*
    THE MENU ENTRY'S RULE IS products.view, AND THAT IS THE UNION OF ITS
    CARDS for every role today (measured: whoever holds settings.manage or
    orders.view also holds products.view). If a role ever gets a card without
    products.view, this turns red, and the entry needs a wider rule.
  */
  it("the menu entry shows exactly when at least one card does, for every role", () => {
    for (const role of USER_ROLES) {
      expect([
        role,
        isNavigationEntryVisible("webshop-settings", { role }, ALL_FEATURES),
      ]).toEqual([role, links.some((link) => linkVisible(link, role))]);
    }
    // control: the loop sees both outcomes
    expect(
      USER_ROLES.some((role) => links.some((l) => linkVisible(l, role))),
    ).toBe(true);
    expect(
      USER_ROLES.some((role) => !links.some((l) => linkVisible(l, role))),
    ).toBe(true);
  });

  // t-20261203-torzskartya-szoveg-eles (acrobot 65429): in production the Customer texts page holds the card's group alone, and the tile must say so
  it("the Customer texts card tells the truth: the shop's texts where they are on the page, the loyalty card's alone where only the card is on", () => {
    auth.role = "OWNER";
    auth.navigation = [
      { id: "webshop-customer-texts" },
      { id: "webshop-customer-texts-shop" },
    ];
    const { unmount } = render(<WebshopSettingsPage />);
    expect(screen.getByText(/Pénztár, rendelés, elállás/)).toBeTruthy();
    unmount();
    // production: the card is on, the webshop texts' switch is off
    auth.navigation = [{ id: "webshop-customer-texts" }];
    render(<WebshopSettingsPage />);
    expect(screen.queryByText(/Pénztár, rendelés, elállás/)).toBeNull();
    expect(screen.getByText(/Apple Wallet, Google Wallet/)).toBeTruthy();
    // the card still leads to the same page
    expect(hrefsOnScreen()).toContain("/webshop/vevoi-szovegek");
  });
});
