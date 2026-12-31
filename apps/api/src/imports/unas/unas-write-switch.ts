import { szamlazzAgentStubMode } from "../../integrations/szamlazz/szamlazz-agent-stub.client.js";

/**
 * MAY THIS SERVER WRITE TO UNAS AT ALL (card 8dddea07, acrobot 79401, barracuda). The test server's UNAS key points at the LIVE
 * shop, and switching the stock worker off is not enough: the order refresh publishes that order's rows on its own, with the
 * worker's flag forced on. So every write (stock push, scheduled or targeted, and the store points on the UNAS balance) asks
 * this first.
 *
 * Blocked, said out loud: `UNAS_WRITE=off`, or the test server's declared stub invoice issuer (`SZAMLAZZ_AGENT_MODE=stub`, which
 * production never sets: together with `BILLING_ISSUE_ENABLED=true` it stops invoicing). Unset or `on`: today's behaviour, so
 * production needs no new variable. Any other value fails the start, like `UNAS_IMPORT`.
 */
export type UnasWriteBlock = "UNAS_WRITE=off" | "SZAMLAZZ_AGENT_MODE=stub";

export function unasWriteBlock(
  environment: NodeJS.ProcessEnv = process.env,
): UnasWriteBlock | null {
  const value = environment.UNAS_WRITE?.trim().toLowerCase();
  if (value && value !== "on" && value !== "off")
    throw new Error("INVALID_UNAS_WRITE");
  if (value === "off") return "UNAS_WRITE=off";
  return szamlazzAgentStubMode(environment) ? "SZAMLAZZ_AGENT_MODE=stub" : null;
}
