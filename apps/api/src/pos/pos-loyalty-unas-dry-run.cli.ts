import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import { UnasApiClient } from "../imports/unas/unas-api.client.js";
import { UnasAuthService } from "../imports/unas/unas-auth.service.js";
import { UnasConnectionRepository } from "../imports/unas/unas-connection.repository.js";
import { UnasCredentialCryptoService } from "../imports/unas/unas-credential-crypto.service.js";
import { UnasCredentialProvider } from "../imports/unas/unas-credential.provider.js";
import { UnasClock } from "../imports/unas/unas-login-expiry.js";
import {
  DRY_RUN_USAGE,
  runPosLoyaltyUnasDryRun,
} from "./pos-loyalty-unas-dry-run.mag.js";
import { PosLoyaltyUnasRepository } from "./pos-loyalty-unas.repository.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import { UnasPointsAdapter } from "./pos-loyalty-unas.unas.js";

/**
 * The command line form only (the body is the `.mag.ts`). The same graph the POS module builds: the environment's OWN UNAS
 * connection. It only reads: `dryRun` never writes, whatever the switches say.
 */
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    process.stdout.write(DRY_RUN_USAGE);
    process.exit(0);
  }
  const api = new UnasApiClient();
  const auth = new UnasAuthService(
    api,
    new UnasCredentialProvider(
      new UnasConnectionRepository(),
      new UnasCredentialCryptoService(),
    ),
    new UnasClock(),
  );
  const service = new PosLoyaltyUnasService(
    new PosLoyaltyUnasRepository(),
    new UnasPointsAdapter(api, auth),
  );
  const code = await runPosLoyaltyUnasDryRun(args, service, {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
  await prisma.$disconnect();
  process.exit(code);
}
