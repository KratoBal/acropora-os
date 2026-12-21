import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PRODUCT_ONLY_FLAG,
  runProjectCommand,
} from "./medusa-project-command.js";

/**
 * THE MANUAL medusa:project RUNS THE PRICE TOO (card f368acfc). WHAT TURNS RED: the price run is left out after a product run;
 * it gets different arguments (or the flag); `--csak-termek` or `--forget-link` still runs it; a failed price run hides behind a
 * clean product run, or the other way round.
 */
describe("runProjectCommand", () => {
  const record = (codes: { projection: number; pricing: number }) => {
    const calls: [string, string[]][] = [];
    const lines: string[] = [];
    return {
      calls,
      lines,
      out: {
        stdout: (value: string) => lines.push(value),
        stderr: (value: string) => lines.push(value),
      },
      runners: {
        projection: async (args: string[]) => {
          calls.push(["projection", args]);
          return codes.projection;
        },
        pricing: async (args: string[]) => {
          calls.push(["pricing", args]);
          return codes.pricing;
        },
      },
    };
  };

  it("runs the price projection after the product projection, on the same arguments", async () => {
    const r = record({ projection: 0, pricing: 0 });
    const code = await runProjectCommand(
      ["prod-1", "sku:ABC"],
      r.out,
      r.runners,
    );
    assert.equal(code, 0);
    assert.deepEqual(r.calls, [
      ["projection", ["prod-1", "sku:ABC"]],
      ["pricing", ["prod-1", "sku:ABC"]],
    ]);
  });

  it("--csak-termek: the product only, the flag not passed on, and it says the price did not go", async () => {
    const r = record({ projection: 0, pricing: 0 });
    await runProjectCommand([PRODUCT_ONLY_FLAG, "prod-1"], r.out, r.runners);
    assert.deepEqual(r.calls, [["projection", ["prod-1"]]]);
    assert.match(r.lines.join(""), /Az ár NEM ment ki/);
  });

  it("--forget-link: no price run (a link removal has no price)", async () => {
    const r = record({ projection: 0, pricing: 0 });
    await runProjectCommand(["--forget-link", "prod-1"], r.out, r.runners);
    assert.deepEqual(r.calls, [["projection", ["--forget-link", "prod-1"]]]);
  });

  it("the exit code is the worse of the two", async () => {
    for (const [projection, pricing, expected] of [
      [0, 1, 1],
      [1, 0, 1],
      [2, 1, 2],
    ] as const) {
      const r = record({ projection, pricing });
      assert.equal(
        await runProjectCommand(["prod-1"], r.out, r.runners),
        expected,
      );
    }
  });
});
