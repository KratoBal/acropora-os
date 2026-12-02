import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * TESZT-TANÚSÍTVÁNYOK az OpenSSL-lel (csak teszthez): egy "WWDR" CA és egy aláíró (Pass Type ID helyett), eldobható könyvtárban. A
 * kulcsok sehova nem kerülnek, a könyvtár a teszt végén törlődik. Ha nincs `openssl`, a hívó kihagyja a tesztet (kimondva).
 */
export const opensslAvailable = (): boolean =>
  spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;

export interface TestPki {
  directory: string;
  caPem: string;
  signerCertPem: string;
  signerKeyPem: string;
  /** Egy leválasztott DER aláírás ellenőrzése az OpenSSL-lel a CA ellen; a kimenet az OpenSSL szövege, hibánál `ok: false`. */
  verify(signature: Buffer, content: Buffer): { ok: boolean; output: string };
  /** A DER aláírás szöveges kiírása (pkcs7 -print), a szerkezet vizsgálatához. */
  print(signature: Buffer): string;
  cleanup(): void;
}

const run = (args: string[], cwd: string) =>
  execFileSync("openssl", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

export function createTestPki(): TestPki {
  const directory = mkdtempSync(join(tmpdir(), "wallet-pki-"));
  run(
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "ca.key",
      "-out",
      "ca.pem",
      "-subj",
      "/CN=Teszt WWDR/O=Teszt",
      "-days",
      "2",
    ],
    directory,
  );
  run(
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "signer.key",
      "-out",
      "signer.csr",
      "-subj",
      "/CN=Pass Type ID: teszt/O=Teszt/C=HU",
    ],
    directory,
  );
  run(
    [
      "x509",
      "-req",
      "-in",
      "signer.csr",
      "-CA",
      "ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      "signer.pem",
      "-days",
      "2",
    ],
    directory,
  );
  const read = (name: string) => readFileSync(join(directory, name), "utf8");
  return {
    directory,
    caPem: read("ca.pem"),
    signerCertPem: read("signer.pem"),
    signerKeyPem: read("signer.key"),
    verify(signature, content) {
      writeFileSync(join(directory, "sig.der"), signature);
      writeFileSync(join(directory, "content.bin"), content);
      const result = spawnSync(
        "openssl",
        [
          "smime",
          "-verify",
          "-binary",
          "-inform",
          "DER",
          "-in",
          "sig.der",
          "-content",
          "content.bin",
          "-CAfile",
          "ca.pem",
          "-purpose",
          "any",
          "-out",
          "/dev/null",
        ],
        { cwd: directory, encoding: "utf8" },
      );
      return {
        ok: result.status === 0,
        output: `${result.stdout}${result.stderr}`,
      };
    },
    print(signature) {
      writeFileSync(join(directory, "sig.der"), signature);
      return run(
        ["pkcs7", "-inform", "DER", "-in", "sig.der", "-print"],
        directory,
      ).toString("utf8");
    },
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}
