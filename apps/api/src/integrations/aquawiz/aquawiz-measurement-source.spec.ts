import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { AQUAWIZ_MEASUREMENT_SOURCE } from "@acropora/types";

/*
  WHAT TURNS THIS RED (task os-aquawiz-meresnaplo-szuro): the source the AquaWiz import writes on its rows and the one the measurement
  log's filter looks for drifting apart. The import names it in its own file (`const SOURCE`); the filter takes it from @acropora/types.
  A one-sided change would leave the "AquaWiz" filter empty and the "Manual" one full of controller rows, with nothing failing.
*/
const SERVICE = join(
  process.cwd(),
  "src",
  "integrations",
  "aquawiz",
  "aquawiz-sync.service.ts",
);

describe("the AquaWiz rows' source", () => {
  it("the import writes the source the measurement log's filter looks for", () => {
    const written = /const SOURCE = "([^"]+)"/.exec(
      readFileSync(SERVICE, "utf8"),
    )?.[1];
    assert.equal(written, AQUAWIZ_MEASUREMENT_SOURCE);
  });
});
