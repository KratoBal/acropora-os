import { prisma } from "@acropora/database";

import { MedusaConnectionRepository } from "./medusa-connection.repository.js";
import { MedusaConnectionService } from "./medusa-connection.service.js";
import { MedusaConnectionError } from "./medusa-connection.types.js";
import { MedusaCredentialCryptoService } from "./medusa-credential-crypto.service.js";
import { storedCredentialProvider } from "./medusa-projection.credentials.js";
import { redactedKey, runKeyCommand } from "./medusa-key.command.js";

const credentials = storedCredentialProvider();
const service = new MedusaConnectionService(
  new MedusaConnectionRepository(),
  credentials,
  new MedusaCredentialCryptoService(),
);

let code: number;
try {
  code = await runKeyCommand(
    process.argv.slice(2),
    service,
    () =>
      credentials.resolve().then(
        ({ apiKey }) => redactedKey(apiKey),
        () => null,
      ),
    (line) => process.stdout.write(`${line}\n`),
  );
} catch (error) {
  // the code only: an unexpected error may carry the parameters of the write
  process.stdout.write(
    `nem ment: ${error instanceof MedusaConnectionError ? error.code : error instanceof Error ? error.name : "ismeretlen"}\n`,
  );
  code = 1;
}
await prisma.$disconnect();
process.exit(code);
