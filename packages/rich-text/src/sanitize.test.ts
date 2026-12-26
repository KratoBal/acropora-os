import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RICH_TEXT_ALLOWED_TAGS } from "./schema.js";
import {
  isAllowedRichHref,
  sanitizeRichHtml,
  sanitizeRichHtmlReport,
} from "./sanitize.js";
import { richImageIds } from "./schema.js";

describe("a tisztito: ami kiesik", () => {
  it("a script es a style TARTALMAVAL egyutt eltunik", () => {
    assert.equal(
      sanitizeRichHtml("<p>a<script>alert(1)</script><style>p{}</style>b</p>"),
      "<p>ab</p>",
    );
  });

  it("az esemeny-attributum es a style/class kiesik", () => {
    assert.equal(
      sanitizeRichHtml('<p onclick="x()" style="color:red" class="c">a</p>'),
      "<p>a</p>",
    );
  });

  it("az ismeretlen tag eltunik, a szovege marad", () => {
    assert.equal(
      sanitizeRichHtml('<div><img src="https://x/y.png">szoveg</div>'),
      "szoveg",
    );
  });

  it("a javascript: link cime kiesik, a felirata marad", () => {
    assert.equal(
      sanitizeRichHtml('<a href="javascript:alert(1)">ide</a>'),
      "<a>ide</a>",
    );
  });

  /**
   * A BONGESZO A VEZERLOKARAKTERT ATUGORJA A SEMABAN. Ha a tisztito a nyers
   * szovegen kerdezne, a `java\tscript:` atmenne mint "nem javascript".
   */
  it("a vezerlokarakterrel elrejtett javascript: is kiesik", () => {
    for (const cim of ["java\tscript:x", " javascript:x", "JAVASCRIPT:x"])
      assert.equal(sanitizeRichHtml(`<a href="${cim}">i</a>`), "<a>i</a>", cim);
  });

  it("a data: es a relativ cim is kiesik", () => {
    assert.equal(
      sanitizeRichHtml('<a href="data:text/html,x">a</a><a href="/x">b</a>'),
      "<a>a</a><a>b</a>",
    );
  });

  it("a nem engedett helyorzo href-kent kiesik", () => {
    assert.equal(
      sanitizeRichHtml('<a href="{{jegyszam}}">a</a>', {
        hrefPlaceholders: ["jegy_linkje"],
      }),
      "<a>a</a>",
    );
  });

  /**
   * CSAK A PONTOS ALAK MEGY AT. Egy osszetett cel (`{{link}}/../x`) vegeredmenye
   * menteskor nem ellenorizheto.
   */
  it("a helyorzobol es utvonalbol osszerakott href kiesik", () => {
    assert.equal(
      sanitizeRichHtml('<a href="{{jegy_linkje}}/x">a</a>', {
        hrefPlaceholders: ["jegy_linkje"],
      }),
      "<a>a</a>",
    );
  });

  it("a hibas valtozo-jeloles kiesik, a szoveg marad", () => {
    assert.equal(
      sanitizeRichHtml('<span data-variable="a b&quot;">{{a}}</span>'),
      "<span>{{a}}</span>",
    );
  });
});

describe("a tisztito: ami megmarad", () => {
  it("a whitelist minden tagje atmegy", () => {
    for (const tag of Object.keys(RICH_TEXT_ALLOWED_TAGS)) {
      const html =
        tag === "img"
          ? '<img src="acropora-image:logo1" alt="Logó" width="200">'
          : tag === "br" || tag === "hr"
            ? `<${tag}>`
            : `<${tag}>x</${tag}>`;
      assert.equal(sanitizeRichHtml(html), html, tag);
    }
  });

  it("a http, https es mailto link megmarad", () => {
    const html =
      '<a href="https://os.acropora.hu/x?a=1&amp;b=2">a</a><a href="http://x">b</a><a href="mailto:a@b.hu">c</a>';
    assert.equal(sanitizeRichHtml(html), html);
  });

  /**
   * AZ ALAPBEALLITASU js-xss EZT `<a href>`-re csereli (mert, xss@1.0.15).
   * Ha ez az allitas pirosra valt, a link-valtozo menteskor csendben eltunne.
   */
  it("az engedett link-helyorzo href-kent megmarad", () => {
    const html = '<a href="{{jegy_linkje}}">A hibajegy</a>';
    assert.equal(
      sanitizeRichHtml(html, { hrefPlaceholders: ["jegy_linkje"] }),
      html,
    );
  });

  it("a valtozo-csomopont jelolese megmarad", () => {
    const html = '<p><span data-variable="jegyszam">{{jegyszam}}</span></p>';
    assert.equal(sanitizeRichHtml(html), html);
  });

  it("a szovegben allo escape-elt jel escape-elt marad", () => {
    const html = "<p>&lt;b&gt; &amp; {{x}}</p>";
    assert.equal(sanitizeRichHtml(html), html);
  });

  it("idempotens: a tiszta kimenet masodszor nem valtozik", () => {
    const nyers =
      '<p onclick="x">a <strong>b</strong><a href="https://x">c</a><script>d</script></p><ul><li><p>e</p></li></ul>';
    const egyszer = sanitizeRichHtml(nyers);
    assert.equal(sanitizeRichHtml(egyszer), egyszer);
  });
});

describe("isAllowedRichHref", () => {
  it("ugyanazt mondja, mint a tisztito", () => {
    const opciok = { hrefPlaceholders: ["jegy_linkje"] };
    for (const href of [
      "https://x.hu",
      "mailto:a@b.hu",
      "{{jegy_linkje}}",
      "{{jegyszam}}",
      "javascript:x",
      "java\tscript:x",
      "/relativ",
    ]) {
      const html = `<a href="${href}">a</a>`;
      const megmaradt = sanitizeRichHtml(html, opciok) !== "<a>a</a>";
      assert.equal(isAllowedRichHref(href, opciok), megmaradt, href);
    }
  });
});

/**
 * A KEP (2026-09-28). A `src` CSAK a sajat hivatkozas lehet: egy kulso cim a
 * vevo levelezojeben nyomkoveto keppe valna, a `data:` URI-t a Gmail nem mutatja.
 */
describe("a tisztito: a kep", () => {
  it("a sajat hivatkozasu kep alt szoveggel es szelesseggel megmarad", () => {
    const html =
      '<p><img src="acropora-image:logo1" alt="Acropora &lt;logó&gt;" width="200"></p>';
    assert.equal(sanitizeRichHtml(html), html);
  });

  for (const src of [
    "https://example.com/pixel.png",
    "http://example.com/x.png",
    "//example.com/x.png",
    "data:image/png;base64,AAAA",
    "javascript:alert(1)",
    "acropora-image:../x",
    "acropora-image:",
    "cid:logo1@acropora",
  ])
    it(`idegen forrasu kep egeszeben kiesik: ${src}`, () => {
      assert.equal(
        sanitizeRichHtml(`<p>a<img src="${src}" alt="x">b</p>`),
        "<p>ab</p>",
      );
    });

  it("a forras nelkuli kep egeszeben kiesik", () => {
    assert.equal(sanitizeRichHtml('<p>a<img alt="x">b</p>'), "<p>ab</p>");
  });

  it("a cid: hivatkozas CSAK kuldeskor, kulon kerve megy at", () => {
    const html = '<p><img src="cid:logo1@acropora" alt="Logó"></p>';
    assert.equal(sanitizeRichHtml(html, { allowCidImages: true }), html);
    assert.equal(sanitizeRichHtml(html), "<p></p>");
  });

  it("a tul szeles, a nem szam es a nulla szelesseg kiesik, a kep marad", () => {
    for (const w of ["601", "9000", "50%", "auto", "0", "-5"])
      assert.equal(
        sanitizeRichHtml(`<img src="acropora-image:logo1" width="${w}">`),
        '<img src="acropora-image:logo1">',
        w,
      );
  });

  it("az esemeny-attributum es a stilus a keprol is kiesik", () => {
    assert.equal(
      sanitizeRichHtml(
        '<img src="acropora-image:logo1" onerror="alert(1)" style="width:9000px">',
      ),
      '<img src="acropora-image:logo1">',
    );
  });

  it("idempotens a keppel is", () => {
    const egyszer = sanitizeRichHtml(
      '<p><img src="acropora-image:logo1" alt="a &amp; b" width="120"></p>',
    );
    assert.equal(sanitizeRichHtml(egyszer), egyszer);
  });

  it("richImageIds: a hivatkozott kepek, ismetles nelkul, sorrendben", () => {
    assert.deepEqual(
      richImageIds(
        '<p><img src="acropora-image:b2"><img src="acropora-image:a1"><img src="acropora-image:b2"></p>',
      ),
      ["b2", "a1"],
    );
    assert.deepEqual(richImageIds("<p>nincs kep</p>"), []);
  });
});

/**
 * A TELJES PROFIL (termekleiras, blogcikk, ReefClub cikk, kezdolap blokk).
 * Ket iranyban mer: ami a weboldali blokkokbol atmegy, es hogy a levelsablon
 * (alapertelmezett profil) ugyanazokat a blokkokat tovabbra is eldobja.
 */
describe("a tisztito: a teljes profil", () => {
  const teljes = (html: string) => sanitizeRichHtml(html, { profile: "full" });

  it("a tablazat, a galeria es a termekkartya atmegy", () => {
    const html =
      '<table><tbody><tr><th colspan="2">Fej</th></tr><tr><td><p>a</p></td><td rowspan="3"><p>b</p></td></tr></tbody></table>' +
      '<div data-gallery=""><img src="https://cdn.example.hu/a.jpg" alt="A"><img src="https://cdn.example.hu/b.jpg" alt="B"></div>' +
      '<div data-product-card="clx0abc123">Korallkaja</div>' +
      '<blockquote><p>idezet</p></blockquote><h2 data-align="center">Cim</h2>' +
      '<p data-cta="" data-align="center"><a href="https://x.hu">Gomb</a></p>';
    assert.equal(teljes(html), html);
  });

  it("a levelsablon profilja ugyanezt a blokkot tovabbra is eldobja", () => {
    assert.equal(
      sanitizeRichHtml(
        '<table><tbody><tr><td>a</td></tr></tbody></table><div data-gallery="">b</div><img src="https://cdn.example.hu/a.jpg">',
      ),
      "ab",
    );
  });

  it("csak https: kep megy at; a sajat hivatkozas, a http, a data: es a relativ nem", () => {
    for (const src of [
      "acropora-image:abc123",
      "http://cdn.example.hu/a.jpg",
      "data:image/png;base64,AAAA",
      "/kep.png",
      "javascript:alert(1)",
      "https:alert(1)",
    ])
      assert.equal(
        teljes(`<p>x<img src="${src}" alt="a"></p>`),
        "<p>x</p>",
        src,
      );
  });

  it("a script, az iframe, az svg tartalmaval egyutt kiesik", () => {
    assert.equal(
      teljes(
        '<p>a<script>alert(1)</script><iframe src="https://x.hu">i</iframe><svg><text>s</text></svg>b</p>',
      ),
      "<p>ab</p>",
    );
  });

  /*
    A JS-XSS KORLATA, MERVE: egymasba agyazott tartalommal-egyutt tageknel
    (`<svg><script>..</script>..</svg>`) a belso zaras utani szoveg szovegkent
    megmarad. Ez nem kod: tag nem marad, a szoveg escape-elve all. Az allitas
    ezert a tag hianyat meri, nem a pontos kimenetet.
  */
  it("egymasba agyazott svg es script utan sem marad tag", () => {
    const kimenet = teljes(
      '<p>a<svg><script>x</script><text onload="y()">s</text></svg>b</p>',
    );
    assert.equal(kimenet.replace(/<\/?p>/g, "").includes("<"), false, kimenet);
  });

  it("az on* es a style a weboldali blokkokrol is kiesik", () => {
    assert.equal(
      teljes(
        '<div data-gallery="" onclick="x()" style="position:fixed"><img src="https://cdn.example.hu/a.jpg" onerror="x()"></div><table style="width:9px"><tbody><tr><td onmouseover="x()" class="c">a</td></tr></tbody></table>',
      ),
      '<div data-gallery=""><img src="https://cdn.example.hu/a.jpg"></div><table><tbody><tr><td>a</td></tr></tbody></table>',
    );
  });

  it("a rossz termek-azonosito es a rossz osszevonas kiesik, a tartalom marad", () => {
    assert.equal(
      teljes('<div data-product-card="x&quot; onclick=&quot;y">N</div>'),
      "<div>N</div>",
    );
    assert.equal(
      teljes(
        '<table><tbody><tr><td colspan="99">a</td><td rowspan="x">b</td><td colspan="1">c</td></tr></tbody></table>',
      ),
      "<table><tbody><tr><td>a</td><td>b</td><td>c</td></tr></tbody></table>",
    );
  });

  it("a kep szelessegenek felso hatara a teljes profilban 1600", () => {
    assert.equal(
      teljes('<img src="https://cdn.example.hu/a.jpg" width="1600">'),
      '<img src="https://cdn.example.hu/a.jpg" width="1600">',
    );
    assert.equal(
      teljes('<img src="https://cdn.example.hu/a.jpg" width="1601">'),
      '<img src="https://cdn.example.hu/a.jpg">',
    );
  });

  it("a jelentes megnevezi, amit a teljes profil eldobott", () => {
    const { removed } = sanitizeRichHtmlReport(
      '<div class="x"><iframe></iframe><span style="a">s</span><img src="http://x/a.png"></div>',
      { profile: "full" },
    );
    assert.deepEqual([...removed].sort(), [
      "div class",
      "iframe",
      "img",
      "img src",
      "span style",
    ]);
  });

  it("idempotens a teljes profilban is", () => {
    const html =
      '<div data-gallery=""><img src="https://cdn.example.hu/a.jpg" alt="&quot;a&quot;"></div><table><tbody><tr><td colspan="2">x &lt; y</td></tr></tbody></table>';
    assert.equal(teljes(teljes(html)), teljes(html));
  });
});

/**
 * A #1875 REVIEW KET MEGJEGYZESE (barracuda): a kep hosztja es a termekkartya
 * belseje. Mindkettot a teljes profilban meri.
 */
describe("a tisztito: a teljes profil kep-hosztja es a kartya belseje", () => {
  const kep = (src: string) => `<p><img src="${src}" alt="a"></p>`;

  it("megadott hoszt-listaval csak a pontos hosztnev kepe marad", () => {
    const hosztok = ["static.acropora.hu"];
    const teljes = (html: string) =>
      sanitizeRichHtml(html, { profile: "full", allowedImageHosts: hosztok });
    assert.equal(
      teljes(kep("https://static.acropora.hu/a.jpg")),
      kep("https://static.acropora.hu/a.jpg"),
    );
    assert.equal(
      teljes(kep("https://STATIC.acropora.hu/a.jpg")),
      kep("https://STATIC.acropora.hu/a.jpg"),
    );
    for (const idegen of [
      "https://tracker.example/p.gif",
      "https://static.acropora.hu.evil.example/a.jpg",
      "https://evil.example/static.acropora.hu/a.jpg",
      "https://static.acropora.hu@evil.example/a.jpg",
    ])
      assert.equal(teljes(kep(idegen)), "<p></p>", idegen);
  });

  it("az ures hoszt-lista minden kepet elutasit, a galeriaban is", () => {
    assert.equal(
      sanitizeRichHtml(
        kep("https://static.acropora.hu/a.jpg") +
          '<div data-gallery=""><img src="https://static.acropora.hu/b.jpg"></div>',
        { profile: "full", allowedImageHosts: [] },
      ),
      '<p></p><div data-gallery=""></div>',
    );
  });

  it("hoszt-lista nelkul a mai viselkedes marad: barmely https", () => {
    assert.equal(
      sanitizeRichHtml(kep("https://cdn.example.hu/a.jpg"), {
        profile: "full",
      }),
      kep("https://cdn.example.hu/a.jpg"),
    );
  });

  it("a termekkartya belsejebol minden tag kiesik, a szoveg es a kartya zarasa marad", () => {
    const { html, removed } = sanitizeRichHtmlReport(
      '<div data-product-card="clx0abc123"><strong>Korall</strong><div data-gallery=""><img src="https://cdn.example.hu/a.jpg"></div> kaja</div><p>utana</p>',
      { profile: "full" },
    );
    assert.equal(
      html,
      '<div data-product-card="clx0abc123">Korall kaja</div><p>utana</p>',
    );
    assert.ok(removed.includes("div data-product-card strong"));
    assert.ok(removed.includes("div data-product-card div"));
  });

  it("a kartyan kivuli div es a level profilja erintetlen", () => {
    assert.equal(
      sanitizeRichHtml(
        '<div data-gallery=""><img src="https://cdn.example.hu/a.jpg"></div><div><strong>a</strong></div>',
        { profile: "full" },
      ),
      '<div data-gallery=""><img src="https://cdn.example.hu/a.jpg"></div><div><strong>a</strong></div>',
    );
    assert.equal(
      sanitizeRichHtml('<div data-product-card="x"><strong>a</strong></div>'),
      "<strong>a</strong>",
    );
  });
});

/**
 * A ROVID PROFIL (Balazs megbizasa, 2026-10-26, 4. pont): bekezdes, felkover,
 * dolt, link, felsorolas. A kirakat kotott helyeire es a lablec bemutatkozasara.
 */
describe("a tisztito: a rovid profil", () => {
  const rovid = (html: string) => sanitizeRichHtml(html, { profile: "short" });

  it("a bekezdes, a felkover, a dolt, a link es a listak atmennek", () => {
    const html =
      '<p><strong>a</strong> <em>b</em><br><a href="https://x.hu">c</a> <a href="/store">bolt</a> <a href="mailto:a@b.hu">m</a></p><ul><li>d</li></ul><ol><li>e</li></ol>';
    assert.equal(rovid(html), html);
  });

  it("minden mas kiesik, a szovege marad: cimsor, idezet, kep, tablazat, alahuzas, igazitas, gomb", () => {
    assert.equal(
      rovid(
        '<h2>c</h2><blockquote>i</blockquote><p data-align="center" data-cta="">x<img src="https://x.hu/a.jpg"><u>u</u></p><table><tbody><tr><td>t</td></tr></tbody></table><div data-gallery="">g</div>',
      ),
      "c" + "i" + "<p>xu</p>" + "t" + "g",
    );
  });

  it("a bolti utvonal a rovid es a teljes profilban megy at, a levelben nem", () => {
    for (const profile of ["short", "full"] as const) {
      for (const jo of [
        "/store",
        "/hu/termek/x",
        "/hu/tudastar",
        "/hu/termek/x?a=1&amp;b=2#leiras",
      ])
        assert.equal(
          sanitizeRichHtml(`<a href="${jo}">x</a>`, { profile }),
          `<a href="${jo}">x</a>`,
          `${profile} ${jo}`,
        );
      assert.equal(isAllowedRichHref("/hu/termek/x", { profile }), true);
    }
    assert.equal(sanitizeRichHtml('<a href="/store">x</a>'), "<a>x</a>");
    assert.equal(
      sanitizeRichHtml('<a href="/store">x</a>', { profile: "email" }),
      "<a>x</a>",
    );
    assert.equal(isAllowedRichHref("/store"), false);
  });

  it("ami a bongeszoben idegen hosztta valna, az egyik profilban sem utvonal", () => {
    for (const profile of ["short", "full"] as const)
      for (const rossz of [
        "//evil.example",
        "/\\evil.example",
        "/\t/evil.example",
        "/ /evil.example",
        "/\n/evil.example",
        "/&#47;evil.example",
        "/&#x2F;evil.example",
        "/&sol;evil.example",
        "/&bsol;evil.example",
        "/&#9;/evil.example",
        "/&Tab;/evil.example",
        "/a b",
        "javascript:alert(1)",
        "java\tscript:alert(1)",
        "relativ/ut",
        "./ut",
      ]) {
        assert.equal(
          sanitizeRichHtml(`<a href="${rossz}">x</a>`, { profile }),
          "<a>x</a>",
          `${profile} ${JSON.stringify(rossz)}`,
        );
        assert.equal(
          isAllowedRichHref(rossz, { profile }),
          false,
          `${profile} ${JSON.stringify(rossz)}`,
        );
      }
  });

  it("idempotens", () => {
    const html = '<p>a &lt; b <a href="/store?x=1&amp;y=2">x</a></p>';
    assert.equal(rovid(rovid(html)), rovid(html));
  });
});

describe("a tisztito: a rovid profil mailto celja", () => {
  it("cim kell a mailto: utan, szokoz nelkul; a targy maradhat", () => {
    const rovid = (href: string) =>
      sanitizeRichHtml(`<a href="${href}">x</a>`, { profile: "short" });
    assert.equal(
      rovid("mailto:info@acropora.hu"),
      '<a href="mailto:info@acropora.hu">x</a>',
    );
    assert.equal(
      rovid("mailto:info@acropora.hu?subject=Kérdés"),
      '<a href="mailto:info@acropora.hu?subject=Kérdés">x</a>',
    );
    for (const rossz of [
      "mailto:",
      "mailto:?subject=x",
      "mailto:a b@c.hu",
      "mailto:a@b.hu#x",
      "mailto:a@b.hu?subject=a#b",
    ])
      assert.equal(rovid(rossz), "<a>x</a>", rossz);
    assert.equal(isAllowedRichHref("mailto:", { profile: "short" }), false);
  });

  it("a level profilja valtozatlan: ott a cim nelkuli mailto: is atmegy", () => {
    assert.equal(
      sanitizeRichHtml('<a href="mailto:">x</a>'),
      '<a href="mailto:">x</a>',
    );
  });
});
