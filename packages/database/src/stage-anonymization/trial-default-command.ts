import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * THE BUILT-IN TRIAL'S COMMAND (task b7b-teszt-anonimizalas, the CLI in the API image). The anonymization command starts the trial as
 * a separate program. COMPILED (the caller's module is a `.js` file: node from `dist`, as in the API image, where there is no pnpm
 * workspace and no tsx): the sibling `trial.js` under the same node. FROM SOURCE (`tsx`, the repository): the package script, as
 * before.
 */
export function builtInTrialCommand(
  callerUrl: string,
  nodePath: string = process.execPath,
): [string, ...string[]] {
  const here = fileURLToPath(callerUrl);
  return here.endsWith(".js")
    ? [nodePath, join(dirname(here), "trial.js")]
    : ["pnpm", "--filter", "@acropora/database", "stage:trial"];
}
