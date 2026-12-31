import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  measurementListSearch,
  measurementPageQuery,
} from "./measurement-list-query";

/*
  THE APP'S MEASUREMENT PAGE QUERY (task os-meresnaplo-lapozas). WHAT TURNS THIS RED: "all" sent as a source, a page without its limit,
  the cursor not sent or sent unencoded (a "+" in an ISO offset would become a space), or a query string where there is none.
*/
describe("the app's measurement list query", () => {
  it("no query is no query string: the full list, as an old build asks", () => {
    assert.equal(measurementListSearch(), "");
    assert.equal(measurementListSearch({}), "");
  });

  it("a page: 20 occasions, the source only when not All, the cursor encoded", () => {
    assert.equal(
      measurementListSearch(measurementPageQuery("all", null)),
      "?limit=20",
    );
    assert.equal(
      measurementListSearch(measurementPageQuery("manual", undefined)),
      "?source=manual&limit=20",
    );
    assert.equal(
      measurementListSearch(
        measurementPageQuery("aquawiz", "2026-11-01T08:00:00.000Z"),
      ),
      "?source=aquawiz&limit=20&before=2026-11-01T08%3A00%3A00.000Z",
    );
    assert.equal(
      measurementListSearch({ before: "2026-11-01T08:00:00+01:00" }),
      "?before=2026-11-01T08%3A00%3A00%2B01%3A00",
    );
  });
});
