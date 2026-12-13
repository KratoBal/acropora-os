import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ARTICLE_IMAGE_PUBLIC_PATH } from "./article-image.service.js";
import {
  FRESH_EXCERPT_MAX,
  freshExcerpt,
  freshLinkAllowed,
  freshPostRecords,
  imageHostAllowed,
  imageSourceKey,
  isFreshCandidate,
  planImage,
  type FreshSourceRow,
} from "./content-mirror-image.js";

/*
  THE "FRISS A BOLTBÓL" ROW'S RULES (os-friss-a-boltbol). WHAT TURNS RED: a post without the tag, with a longer tag (`#acroporafrissitett`,
  also with an accented letter after it), older than 60 days or not sent counted into the row; a host other than Facebook's image servers
  fetched; the query (Facebook's re-signature) counted as another image; an absent key touching the stored image, or a post outside the row
  planned for a copy; the excerpt keeping the tag, a control character or more than 280 characters; the row longer than six, not newest
  first, carrying a post without our image or without an https link, or built without the public base; the image address not the article
  images' public path.
*/

const NOW = new Date("2026-12-13T12:00:00.000Z");
const DAY = 86_400_000;

describe("isFreshCandidate", () => {
  const at = new Date(NOW.getTime() - DAY);
  it("sent, tagged as a whole word (any case), not older than 60 days", () => {
    const one = (
      body: string | null,
      over: { state?: string; at?: Date } = {},
    ) =>
      isFreshCandidate(
        { state: over.state ?? "SENT", body, at: over.at ?? at },
        NOW,
      );
    assert.deepEqual(
      {
        tagged: one("Új halak! #acroporafriss"),
        upper: one("#AcroporaFriss a végén"),
        punct: one("#acroporafriss, megjöttek"),
        none: one("Új halak"),
        nullBody: one(null),
        longer: one("#acroporafrissitett"),
        accented: one("#acroporafrissé"),
        underscore: one("#acroporafriss_2"),
        scheduled: one("#acroporafriss", { state: "SCHEDULED" }),
        day60: one("#acroporafriss", {
          at: new Date(NOW.getTime() - 60 * DAY),
        }),
        day61: one("#acroporafriss", {
          at: new Date(NOW.getTime() - 61 * DAY),
        }),
      },
      {
        tagged: true,
        upper: true,
        punct: true,
        none: false,
        nullBody: false,
        longer: false,
        accented: false,
        underscore: false,
        scheduled: false,
        day60: true,
        day61: false,
      },
    );
  });
});

describe("imageHostAllowed and imageSourceKey", () => {
  it("only https on Facebook's image servers; the key is host and path without the query", () => {
    assert.deepEqual(
      {
        fbcdn: imageHostAllowed(
          "https://scontent-vie1-1.xx.fbcdn.net/v/1_n.jpg?oe=1",
        ),
        http: imageHostAllowed("http://scontent.xx.fbcdn.net/a.jpg"),
        lookalike: imageHostAllowed("https://fbcdn.net.evil.example/a.jpg"),
        bare: imageHostAllowed("https://fbcdn.net/a.jpg"),
        port: imageHostAllowed("https://scontent.xx.fbcdn.net:8443/a.jpg"),
        user: imageHostAllowed("https://u:p@scontent.xx.fbcdn.net/a.jpg"),
        junk: imageHostAllowed("nem cím"),
        key: imageSourceKey(
          "https://Scontent.XX.fbcdn.net/v/1_n.jpg?oe=1&_nc_ohc=2",
        ),
        keyHttp: imageSourceKey("http://scontent.xx.fbcdn.net/v/1_n.jpg"),
      },
      {
        fbcdn: true,
        http: false,
        lookalike: false,
        bare: false,
        port: false,
        user: false,
        junk: false,
        key: "scontent.xx.fbcdn.net/v/1_n.jpg",
        keyHttp: null,
      },
    );
  });
});

describe("planImage", () => {
  const A = "https://scontent.xx.fbcdn.net/v/1_n.jpg?oe=1";
  const none = { mirrorImageId: null, mirrorImageSource: null };
  const stored = {
    mirrorImageId: "img1",
    mirrorImageSource: "scontent.xx.fbcdn.net/v/1_n.jpg",
  };
  it("absent keeps, null clears what is there, a row post copies when the key differs or nothing is stored", () => {
    assert.deepEqual(
      {
        absent: planImage(stored, undefined, true),
        nullStored: planImage(stored, null, true),
        nullNone: planImage(none, null, true),
        fresh: planImage(none, A, true),
        resigned: planImage(
          stored,
          "https://scontent.xx.fbcdn.net/v/1_n.jpg?oe=9",
          true,
        ),
        other: planImage(
          stored,
          "https://scontent.xx.fbcdn.net/v/2_n.jpg",
          true,
        ),
        keyWithoutImage: planImage(
          { mirrorImageId: null, mirrorImageSource: stored.mirrorImageSource },
          A,
          true,
        ),
        outsideRow: planImage(none, A, false),
        notHttps: planImage(
          none,
          "http://scontent.xx.fbcdn.net/v/1_n.jpg",
          true,
        ),
      },
      {
        absent: { kind: "keep" },
        nullStored: { kind: "clear" },
        nullNone: { kind: "keep" },
        fresh: {
          kind: "copy",
          url: A,
          source: "scontent.xx.fbcdn.net/v/1_n.jpg",
        },
        resigned: { kind: "keep" },
        other: {
          kind: "copy",
          url: "https://scontent.xx.fbcdn.net/v/2_n.jpg",
          source: "scontent.xx.fbcdn.net/v/2_n.jpg",
        },
        keyWithoutImage: {
          kind: "copy",
          url: A,
          source: "scontent.xx.fbcdn.net/v/1_n.jpg",
        },
        outsideRow: { kind: "keep" },
        notHttps: { kind: "keep" },
      },
    );
  });
});

describe("freshLinkAllowed", () => {
  it("https on facebook.com, www. or m. only (the shop refuses the whole record for another, murena 71611)", () => {
    assert.deepEqual(
      [
        "https://www.facebook.com/111/posts/1",
        "https://facebook.com/x",
        "https://m.facebook.com/x",
        "https://web.facebook.com/x",
        "https://www.facebook.com.evil.example/x",
        "http://www.facebook.com/x",
        "https://www.facebook.com:8443/x",
        `https://www.facebook.com/${"a".repeat(2000)}`,
        null,
      ].map((url) => freshLinkAllowed(url)),
      [true, true, true, false, false, false, false, false, false],
    );
  });
});

describe("freshExcerpt", () => {
  it("drops the tag and control characters, joins the lines, and cuts at a word with an ellipsis", () => {
    const long = `${"szó ".repeat(100)}vége`;
    const cut = freshExcerpt(long);
    assert.deepEqual(
      {
        tag: freshExcerpt("Új halak #AcroporaFriss\n\nmegjöttek\u0007 ma"),
        onlyTag: freshExcerpt("#acroporafriss"),
        nul: freshExcerpt(null),
        keepsLonger: freshExcerpt("#acroporafrissitett"),
        cutLength: cut.length <= FRESH_EXCERPT_MAX,
        cutEnd: cut.endsWith("szó…"),
      },
      {
        tag: "Új halak megjöttek ma",
        onlyTag: "",
        nul: "",
        keepsLonger: "#acroporafrissitett",
        cutLength: true,
        cutEnd: true,
      },
    );
  });
});

describe("freshPostRecords", () => {
  const BASE = "https://api.example.test";
  const rowAt = (
    n: number,
    over: Partial<FreshSourceRow> = {},
  ): FreshSourceRow => ({
    state: "SENT",
    body: `Poszt ${n} #acroporafriss`,
    sentAt: new Date(NOW.getTime() - n * DAY),
    externalUrl: `https://www.facebook.com/111/posts/${n}`,
    mirrorImageId: `img${n}`,
    ...over,
  });
  it("the newest six with our image and an https link, as the shop's record carries them", () => {
    const rows = [
      rowAt(9),
      rowAt(1),
      rowAt(2, { mirrorImageId: null }),
      rowAt(3, { externalUrl: null }),
      rowAt(4, { externalUrl: "http://www.facebook.com/x" }),
      rowAt(0.5, { externalUrl: "https://www.facebook.com.evil.example/x" }),
      rowAt(5, { body: "címke nélkül" }),
      rowAt(70),
      rowAt(6),
      rowAt(7),
      rowAt(8),
      rowAt(10),
    ];
    const records = freshPostRecords(rows, BASE, NOW);
    assert.deepEqual(
      {
        order: records.map((r) => r.url.split("/").pop()),
        first: records[0],
        noBase: freshPostRecords(rows, null, NOW),
      },
      {
        order: ["1", "6", "7", "8", "9", "10"],
        first: {
          image_url: `${BASE}${ARTICLE_IMAGE_PUBLIC_PATH}/img1`,
          text: "Poszt 1",
          url: "https://www.facebook.com/111/posts/1",
          published_at: new Date(NOW.getTime() - DAY).toISOString(),
        },
        noBase: [],
      },
    );
  });
});
