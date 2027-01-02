import { ASSIGNABLE_ROLES, type UserRole } from "./auth.js";

/**
 * WHO MAY CHANGE WHOSE ACCOUNT. The same order the personal permissions
 * already follow (`permissionOverrideChangeProblem`): an owner's account is an
 * owner's to change, an admin's is an admin's or an owner's, and nobody but an
 * owner changes their own role. The screen and the server read this one file.
 *
 * It covers what decides who can sign in and as what: the role, the e-mail
 * address, the password, whether the account is active, and the machine mark.
 * A name or a notification setting is not access, and stays open to everyone
 * who manages accounts.
 */

const LEVEL: Partial<Record<UserRole, number>> = { OWNER: 2, ADMIN: 1 };
const levelOf = (role: UserRole) => LEVEL[role] ?? 0;

const OWNER_ACCOUNT =
  "Tulajdonos fiókjának szerepkörét, e-mail címét, jelszavát és állapotát csak tulajdonos módosíthatja.";
const ADMIN_ACCOUNT =
  "Adminisztrátor fiókjának szerepkörét, e-mail címét, jelszavát és állapotát csak tulajdonos vagy adminisztrátor módosíthatja.";

export const OWN_ROLE_PROBLEM = "A saját szerepkörödet nem módosíthatod.";
export const LAST_OWNER_PROBLEM =
  "Ez az utolsó aktív tulajdonos, ezért a szerepköre és az állapota nem módosítható. Előbb legyen egy másik aktív tulajdonos.";

/** Why this person may not change the access of an account with this role; `null`: they may. */
export function accountAccessProblem(
  actorRole: UserRole,
  targetRole: UserRole,
): string | null {
  if (levelOf(actorRole) >= levelOf(targetRole)) return null;
  return targetRole === "OWNER" ? OWNER_ACCOUNT : ADMIN_ACCOUNT;
}

/** The roles this person may give somebody else. */
export function rolesGivenBy(actorRole: UserRole): readonly UserRole[] {
  return ASSIGNABLE_ROLES.filter((role) => levelOf(role) <= levelOf(actorRole));
}

/** Why a role may not be changed so; `null`: it may, or it does not change. `from` is `null` for a new account. */
export function roleChangeProblem(input: {
  actorRole: UserRole;
  /** the person changes their own account; required, so no caller forgets it */
  self: boolean;
  from: UserRole | null;
  to: UserRole;
}): string | null {
  const { actorRole, self, from, to } = input;
  if (from === to) return null;
  if (self && actorRole !== "OWNER") return OWN_ROLE_PROBLEM;
  const problem = from && accountAccessProblem(actorRole, from);
  if (problem) return problem;
  if (levelOf(actorRole) >= levelOf(to)) return null;
  return to === "OWNER"
    ? "Tulajdonos szerepkört csak tulajdonos adhat."
    : "Adminisztrátor szerepkört csak tulajdonos vagy adminisztrátor adhat.";
}
