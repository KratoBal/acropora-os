import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { builtInTrialCommand } from "./trial-default-command.js";

describe("the built-in trial's command", () => {
  it("runs the compiled sibling under the same node when the caller is compiled (the API image has no pnpm workspace)", () => {
    assert.deepEqual(
      builtInTrialCommand(
        "file:///app/node_modules/@acropora/database/dist/stage-anonymization/cli/anonymize.js",
        "/usr/local/bin/node",
      ),
      [
        "/usr/local/bin/node",
        "/app/node_modules/@acropora/database/dist/stage-anonymization/cli/trial.js",
      ],
    );
  });

  it("uses the package script when the caller is TypeScript source (the repository, under tsx)", () => {
    assert.deepEqual(
      builtInTrialCommand(
        "file:///work/packages/database/src/stage-anonymization/cli/anonymize.ts",
      ),
      ["pnpm", "--filter", "@acropora/database", "stage:trial"],
    );
  });
});
