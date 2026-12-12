import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { main } from "./supplier-bank-account-fill.cli.js";

/*
  A PARANCSSOR ELUTASÍTÁSA ÍRÁS ELŐTT (barracuda, #3458). MI PIROSÍT: ha egy elírt vagy ismeretlen argumentum mellett a parancs mégis megkezdené a futást (a terv kiírása, adatbázis-olvasás, írás); ha a
  kilépési kód nem 2; ha a hibaüzenet nem nevezné meg az argumentumot. A teszt adatbázis NÉLKÜL fut: ha a `main` tovább menne a parsernél, az első adatbázis-hívásnál elbukna, nem csendben.
  A KONTROLL a kapcsolók tesztje (`supplier-bank-account-fill.spec.ts`): a helyes alak problémamentesen értelmeződik, ezért az elutasítás nem az összes bemenetre szól.
*/
async function run(argv: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((text: string) => {
    stdout.push(String(text));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((text: string) => {
    stderr.push(String(text));
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await main(argv);
    return { code, stdout: stdout.join(""), stderr: stderr.join("") };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

describe("billing:supplier-account-fill command line", () => {
  it("exits 2 with a message and prints nothing else for a misspelt or unknown argument", async () => {
    for (const argv of [
      ["--apply", "--onyl", "hu:12345678"],
      ["--apply", "-only", "hu:12345678"],
      ["--apply", "--foo"],
      ["--apply", "--only"],
      ["--apply", "--undo"],
    ]) {
      const result = await run(argv);
      assert.equal(result.code, 2, argv.join(" "));
      assert.equal(result.stdout, "", argv.join(" "));
      assert.match(result.stderr, /semmi nem íródott/, argv.join(" "));
    }
    const typo = await run(["--apply", "--onyl", "hu:12345678"]);
    assert.match(typo.stderr, /Ismeretlen argumentum: --onyl/);
  });

  it("an --undo without ids exits 2 as before", async () => {
    const result = await run(["--undo"]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /legalább egy érték kell|--undo-hoz/);
  });
});
