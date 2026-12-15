import { pathToFileURL } from "node:url";

import { generateSessionToken } from "../auth/session-token.util.js";
import {
  parseServiceTokenCommand,
  ServiceTokenCommandError,
} from "./service-token.command.js";
import { ServiceTokenRepository } from "./service-token.repository.js";

/** A raw token taken from the environment must look like one the generator makes: the `svc_` prefix and at least this many characters after it (the generator's 32 bytes are 43). */
export const RAW_TOKEN_PREFIX = "svc_";
export const RAW_TOKEN_MIN_BODY = 32;
export const RAW_TOKEN_NOT_PRINTED = "(env-ből, nem írjuk ki)";

export interface ServiceTokenCliOutput {
  stdout(value: string): void;
  stderr(value: string): void;
}

const processOutput: ServiceTokenCliOutput = {
  stdout: (value) => process.stdout.write(value),
  stderr: (value) => process.stderr.write(value),
};

/**
 * Operator tool for minting and revoking the credentials used by
 * `POST /tasks/ingest`. There is deliberately no admin UI: with a handful
 * of tokens, a screen for managing them would be more attack surface than
 * convenience.
 *
 * The raw token is printed exactly once, here, and never stored - only its
 * SHA-256 hash reaches the database. If it is lost, mint a new one and
 * revoke the old; it cannot be recovered.
 *
 * `--user <e-mail>` binds the token to an existing account, and that binding
 * is what the content-agent entrance requires: a token without one is refused
 * there rather than falling back to some default author. Task ingest does not
 * look at it, so the tokens minted before this option keep working unchanged.
 */
export async function main(
  argv: readonly string[],
  repository: ServiceTokenRepository = new ServiceTokenRepository(),
  output: ServiceTokenCliOutput = processOutput,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  try {
    const command = parseServiceTokenCommand(argv);

    if (command.action === "list") {
      output.stdout(`${JSON.stringify(await repository.list(), null, 2)}\n`);
      return 0;
    }

    if (command.action === "create") {
      const fromEnvironment = command.rawTokenEnv !== null;
      const rawToken = fromEnvironment
        ? rawTokenFromEnvironment(environment, command.rawTokenEnv as string)
        : generateSessionToken(RAW_TOKEN_PREFIX);
      const created = await repository.create({
        name: command.name,
        slug: command.slug,
        rawToken,
        dailyLimit: command.dailyLimit,
        userEmail: command.userEmail,
      });
      // from the environment the token is never printed: the output may land in a log (acrobot 74784)
      output.stdout(
        `${JSON.stringify(
          {
            ...created,
            token: fromEnvironment ? RAW_TOKEN_NOT_PRINTED : rawToken,
          },
          null,
          2,
        )}\n`,
      );
      output.stderr(
        fromEnvironment
          ? `A nyers token a(z) ${command.rawTokenEnv} környezeti változóban van, nem lett kiírva; az adatbázisban csak a lenyomata van.\n`
          : "A fenti token csak most olvasható ki. Mentsd el biztonságos helyre; az adatbázisban csak a lenyomata van.\n",
      );
      return 0;
    }

    const revoked = await repository.revoke(command.slug);
    if (!revoked) {
      output.stderr(`Nincs ilyen token: ${command.slug}\n`);
      return 1;
    }
    output.stdout(`${JSON.stringify(revoked, null, 2)}\n`);
    return 0;
  } catch (error) {
    output.stderr(
      `${
        error instanceof ServiceTokenCommandError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Ismeretlen hiba."
      }\n`,
    );
    return 1;
  }
}

/** The raw token from the named variable, checked for shape; the message names the VARIABLE and the rule, never the value. */
function rawTokenFromEnvironment(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (!value)
    throw new ServiceTokenCommandError(
      `A(z) ${name} környezeti változó nincs beállítva vagy üres.`,
    );
  if (
    !value.startsWith(RAW_TOKEN_PREFIX) ||
    value.length - RAW_TOKEN_PREFIX.length < RAW_TOKEN_MIN_BODY
  )
    throw new ServiceTokenCommandError(
      `A(z) ${name} értéke nem service token alakú: ${RAW_TOKEN_PREFIX} előtag és legalább ${RAW_TOKEN_MIN_BODY} karakter kell.`,
    );
  return value;
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch(() => process.exit(1));
}
