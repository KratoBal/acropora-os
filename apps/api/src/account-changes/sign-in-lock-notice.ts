import type { UserRole } from "@acropora/types";

import { isAdminRole } from "../users/user-audit.js";
import {
  momentOf,
  type NoticeLine,
  noticeOf,
} from "./account-change-notice.js";
import type { AccessNotice } from "./admin-notice.service.js";

/** One lock of the sign-in brake, as the audit log keeps it. `account`: `null` when an address was locked. */
export interface SignInLock {
  id: string;
  at: Date;
  account: { id: string; name: string; role: UserRole } | null;
}

/** This many locks of colleagues' accounts together are told; fewer are people who mistyped. */
export const LOCKS_WORTH_TELLING = 3;

/**
 * WHAT THE ADMINS ARE TOLD ABOUT THE LOCKED SIGN-INS, or `null` for an ordinary day: at once about an owner's or an admin's account and about an
 * address (thirty wrong passwords from one place), about the others when there are several. One line per account, the admins' first.
 */
export function signInLockNotice(
  locks: readonly SignInLock[],
): AccessNotice | null {
  const worth =
    locks.length >= LOCKS_WORTH_TELLING ||
    locks.some(({ account }) => !account || isAdminRole(account.role));
  if (!worth) return null;

  const groups = new Map<string, SignInLock[]>();
  for (const lock of locks) {
    const key = lock.account?.id ?? "";
    groups.set(key, [...(groups.get(key) ?? []), lock]);
  }
  const weight = ({ account }: SignInLock) =>
    !account ? 1 : isAdminRole(account.role) ? 0 : 2;
  const lines = [...groups.values()]
    .sort(([a], [b]) => weight(a!) - weight(b!))
    .map((group): NoticeLine => {
      const [{ account }] = group as [SignInLock];
      const last = momentOf(
        new Date(Math.max(...group.map(({ at }) => at.getTime()))),
      );
      return {
        ids: group.map(({ id }) => id),
        text: account
          ? `Zárolt belépés: ${account.name}${isAdminRole(account.role) ? " (admin)" : ""}, ${group.length} alkalommal, utoljára ${last}`
          : `Címek zárolása túl sok hibás belépés miatt, ${group.length} alkalommal, utoljára ${last}`,
      };
    });
  return noticeOf(
    "Sok hibás belépési próba",
    lines,
    `A zárolás magától feloldódik.${
      locks.some(({ account }) => account)
        ? " Kérdezd meg az érintettet, ő próbálkozott-e."
        : ""
    }`,
  );
}
