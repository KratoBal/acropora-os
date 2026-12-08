import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

/*
  THE ERASED-PICTURE GATE STAYS IN FRONT OF EVERY LIBRARY CALL (os-mediatar-eltunt-kepek PR 3a, barracuda 69045). The gate covers every
  route only because the module hands it out as THE `ImmichClient` and nothing makes another. What turns this red: the module's
  `ImmichClient` provider without `ErasedFilteringImmichClient` around the factory's client; a library client made anywhere else (a
  `new ImmichHttpClient(`, a `new ImmichStubClient(` or an `immichClientFor(` outside the factory and the module).
  Read from `src/` (cwd-relative from apps/api), as the CI runs the compiled spec from test-dist.
*/
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

describe("the erased-picture gate is the module's library client", () => {
  it("the module's ImmichClient is the gate around the factory's client", () => {
    const module = readFileSync("src/mediatar/mediatar.module.ts", "utf8");
    assert.match(
      module,
      /provide: ImmichClient,\s*useFactory: \(erased: MediaErasedRegistry\) =>\s*new ErasedFilteringImmichClient\(immichClientFor\(\), erased\),\s*inject: \[MediaErasedRegistry\],/,
    );
  });

  it("no library client is made anywhere else in the API", () => {
    const makers =
      /new ImmichHttpClient\(|new ImmichStubClient\(|immichClientFor\(/;
    const where = files("src")
      .filter((path) => makers.test(readFileSync(path, "utf8")))
      .sort();
    assert.deepEqual(where, [
      "src/mediatar/immich.client.factory.ts",
      "src/mediatar/mediatar.module.ts",
    ]);
  });
});
