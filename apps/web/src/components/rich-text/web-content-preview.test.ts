import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import {
  WebContentPreview,
  renderWebContentHtml,
  splitStorefrontTabs,
  type PreviewProductCard,
} from "./web-content-preview";

/**
 * AZ ELONEZET A TISZTITOTT KIMENETET ALAKITJA, NEM A NYERSET. A termekkartya
 * adata a szerverrol jon (nev, ar, kep), es minden mezo escape-elve kerul a
 * HTML-be; a feloldatlan kartya a tarolt tartalek-nevet mutatja.
 */
describe("renderWebContentHtml", () => {
  const kartyak = new Map<string, PreviewProductCard>([
    [
      "clx0abc123",
      {
        id: "clx0abc123",
        name: '<img src=x onerror="alert(1)">Kaja',
        priceLabel: "1 990 Ft",
        imageUrl: "javascript:alert(1)",
      },
    ],
  ]);

  it("a feloldott kártya adata escape-elve, a nem https kép nélkül kerül be", () => {
    const html = renderWebContentHtml(
      '<div data-product-card="clx0abc123">Kaja</div>',
      kartyak,
    );
    expect(html).toBe(
      '<div data-preview-card="clx0abc123"><div><strong>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;Kaja</strong><span>1 990 Ft</span></div></div>',
    );
  });

  it("a feloldatlan kártya a tárolt nevet mutatja", () => {
    expect(
      renderWebContentHtml(
        '<div data-product-card="clx0zzz999">Tartalék &amp; név</div>',
        kartyak,
      ),
    ).toContain("<strong>Tartalék &amp; név</strong>");
  });

  it("előbb a szerver tisztítója fut: szkript és on* nem jut az előnézetbe", () => {
    const html = renderWebContentHtml(
      '<p onclick="x()">a<script>alert(1)</script><a href="https://x.hu">l</a></p><iframe srcdoc="x"></iframe>',
      kartyak,
    );
    expect(html).toBe(
      '<p>a<a target="_blank" rel="noopener noreferrer" href="https://x.hu">l</a></p>',
    );
  });
});

/*
  A SHOP PATH IN THE PREVIEW (card 838f5567). What turns this red: the path opens
  at the OS address, a link leaves the tab with the unsaved text, or another
  link's address changes.
*/
describe("renderWebContentHtml: a link to a path of the shop", () => {
  const SZOVEG =
    '<p><a href="/hu/termek/x?a=1&amp;b=2">bolt</a> <a href="https://x.hu/a">kint</a> <a href="mailto:a@x.hu">levél</a></p>';
  const linkek = (shopOrigin?: string | null) => {
    const doboz = document.createElement("div");
    doboz.innerHTML = renderWebContentHtml(
      SZOVEG,
      new Map(),
      undefined,
      shopOrigin,
    );
    return [...doboz.querySelectorAll("a")].map((a) => ({
      href: a.getAttribute("href"),
      target: a.getAttribute("target"),
      title: a.getAttribute("title"),
    }));
  };
  const KINTI = [
    { href: "https://x.hu/a", target: "_blank", title: null },
    { href: "mailto:a@x.hu", target: "_blank", title: null },
  ];

  it("with the shop's address it opens in the shop, in a new tab", () => {
    expect(linkek("https://shop-staging.example.hu")).toEqual([
      {
        href: "https://shop-staging.example.hu/hu/termek/x?a=1&b=2",
        target: "_blank",
        title: null,
      },
      ...KINTI,
    ]);
  });

  it("without it the link leads nowhere and says where it points in the shop", () => {
    for (const nincs of [undefined, null])
      expect(linkek(nincs)).toEqual([
        {
          href: null,
          target: "_blank",
          title: "A webshopban: /hu/termek/x?a=1&b=2",
        },
        ...KINTI,
      ]);
  });
});

describe("WebContentPreview", () => {
  it("üres tartalomra a hívó szövegét mutatja, nem egy üres keretet", () => {
    render(
      createElement(WebContentPreview, {
        html: '<p></p><p onclick="x()"></p>',
        emptyText: "Ez a blokk még üres.",
      }),
    );
    expect(screen.getByText("Ez a blokk még üres.")).toBeTruthy();
    expect(screen.queryByTestId("web-content-preview-body")).toBeNull();
  });

  it("a tisztított tartalmat rajzolja ki", () => {
    render(
      createElement(WebContentPreview, {
        html: '<h2>Cím</h2><img src="http://x.hu/a.png"><p>szöveg</p>',
      }),
    );
    expect(screen.getByTestId("web-content-preview-body").innerHTML).toBe(
      "<h2>Cím</h2><p>szöveg</p>",
    );
  });
});

describe("splitStorefrontTabs", () => {
  it("a táblázatok külön fülre kerülnek, mint a kirakatban", () => {
    expect(
      splitStorefrontTabs(
        "<p>a</p><table><tbody><tr><td>1</td></tr></tbody></table><p>b</p>",
      ),
    ).toEqual({
      tables: "<table><tbody><tr><td>1</td></tr></tbody></table>",
      prose: "<p>a</p><p>b</p>",
    });
  });
});

describe("renderWebContentHtml a mentés hoszt-listájával", () => {
  // ugyanaz a lista, amivel a mentés tisztít: az előnézet sem mutat mást
  it("csak a listán álló hoszt képét tartja meg", () => {
    const html =
      '<p><img src="https://static.acropora.hu/a.webp" alt="a"><img src="https://cdn.unas.hu/b.jpg" alt="b"></p>';
    const kesz = renderWebContentHtml(html, new Map(), ["static.acropora.hu"]);
    expect(kesz).toContain("static.acropora.hu/a.webp");
    expect(kesz).not.toContain("cdn.unas.hu");
    expect(renderWebContentHtml(html, new Map(), [])).not.toContain("<img");
  });
});
