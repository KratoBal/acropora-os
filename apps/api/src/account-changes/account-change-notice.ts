import {
  effectivePermissions,
  ROLE_LABELS,
  USER_ROLES,
  type UserRole,
} from "@acropora/types";

import type { AccessNotice } from "./admin-notice.service.js";

/**
 * WHICH CHANGES THE ADMINS ARE TOLD ABOUT, AND IN WHAT WORDS: a new account, one that gets more rights than it had, a password set by somebody
 * else, every change of an owner's or an admin's role, address and state, a machine token, a replaced key of a connection. An ordinary edit
 * says nothing: a notice that comes every day is not read on the day it matters.
 */
export interface AuditRow {
  id: string;
  action: string;
  entityId: string | null;
  userId: string | null;
  metadata: unknown;
  createdAt: Date;
}

const CONNECTIONS: Readonly<Record<string, string>> = {
  "medusa.connection.credential-rotated": "a webshop kulcsa",
  "szamlazz.connection.credential-rotated": "a Számlázz.hu kulcsa",
  "nav.connection.credential-rotated": "a NAV-kapcsolat adatai",
  "unas.connection.credential-rotated": "az UNAS kulcsa",
};

/** What the reader asks the audit log for. `entityTypes` is there for the index: the log has none on the action. */
export const WATCHED = {
  entityTypes: [
    "User",
    "ServiceToken",
    "MedusaConnectionSetting",
    "SzamlazzConnectionSetting",
    "NavConnectionSetting",
    "UnasConnectionSetting",
  ],
  actions: [
    "user.created",
    "user.updated",
    "user.activated",
    "user.deactivated",
    "user.password-changed",
    "user.permissions-changed",
    "service_token.created",
    ...Object.keys(CONNECTIONS),
  ],
} as const;

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const isRole = (value: unknown): value is UserRole =>
  (USER_ROLES as readonly unknown[]).includes(value);

const roleName = (value: unknown): string =>
  isRole(value) ? ROLE_LABELS[value] : "ismeretlen szerep";

/** Whether the second role may do anything the first may not. */
export function roleGivesMore(from: unknown, to: unknown): boolean {
  if (!isRole(from) || !isRole(to)) return from !== to;
  const had = new Set(effectivePermissions({ role: from }));
  return effectivePermissions({ role: to }).some((right) => !had.has(right));
}

/** The address of the owner or admin whose role, address or account was changed: that person is told too. `null`: nobody. */
export function concernedEmail(row: AuditRow): string | null {
  const { adminEmail } = object(row.metadata);
  return typeof adminEmail === "string" ? adminEmail : null;
}

/** An account as the notice needs it. */
export interface AccountPerson {
  name: string;
  email: string;
  /** an owner or an admin today */
  isAdmin: boolean;
}

/** Whose account a machine token works for, `null` when it stands for itself. */
export function boundUserId(row: AuditRow): string | null {
  const id = object(row.metadata).boundUserId;
  return row.action === "service_token.created" && typeof id === "string"
    ? id
    : null;
}

/**
 * A REAL ALARM, told at night too: whatever is told about an account that is an owner's or an admin's, or was until this change, and a token
 * that works for one.
 */
export function isAlarm(
  row: AuditRow,
  people: ReadonlyMap<string, AccountPerson>,
): boolean {
  const whose = boundUserId(row) ?? row.entityId ?? "";
  return concernedEmail(row) !== null || people.get(whose)?.isAdmin === true;
}

/** The change in a few words, or `null` when nobody has to be told. `name`: whose account it is. */
export function accountChangeText(row: AuditRow, name: string): string | null {
  const data = object(row.metadata);
  switch (row.action) {
    case "user.created":
      return `Új felhasználó: ${name} (${roleName(data.role)})`;
    case "user.activated":
      return `Újra bekapcsolt fiók: ${name}`;
    case "user.deactivated":
      return concernedEmail(row) ? `Kikapcsolt admin fiók: ${name}` : null;
    case "user.password-changed":
      // one's own is an ordinary day
      return row.userId === row.entityId
        ? null
        : `Más állított új jelszót: ${name}`;
    case "user.permissions-changed": {
      const gained = Array.isArray(data.gained) ? data.gained.length : 0;
      return gained > 0 ? `${name}: ${gained} új jog` : null;
    }
    case "user.updated": {
      const role = object(data.role);
      const customer = object(data.customerId);
      const parts = [
        ...("to" in role &&
        (concernedEmail(row) || roleGivesMore(role.from, role.to))
          ? [`${roleName(role.from)} helyett ${roleName(role.to)}`]
          : []),
        ...(concernedEmail(row) && "email" in data ? ["új e-mail cím"] : []),
        // an account that belonged to a customer saw only that customer's; without it, everything its role may
        ...(customer.from && !customer.to ? ["már nem vevőhöz kötött"] : []),
      ];
      return parts.length ? `${name}: ${parts.join(", ")}` : null;
    }
    case "service_token.created":
      return `Új gépi token: ${String(data.name ?? data.slug ?? "névtelen")}`;
    default: {
      const connection = CONNECTIONS[row.action];
      return connection ? `Kicserélve: ${connection}` : null;
    }
  }
}

const MOMENT = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Month, day, hour and minute, by the Budapest clock. */
export const momentOf = (at: Date): string => MOMENT.format(at);

/** Lines of one push; the rest is a number, and an e-mail has them all. */
export const LINES_IN_A_PUSH = 4;

export interface AccountChange {
  id: string;
  text: string;
  /** `null`: a command on the server, no signed-in person */
  actor: string | null;
  at: Date;
  /** see `isAlarm` */
  alarm: boolean;
}

/** One line of a notice, and the rows of the audit log it tells about. */
export interface NoticeLine {
  text: string;
  ids: readonly string[];
}

/** The whole list, and `short` when a push cannot hold it. `closing`: a last sentence, in both. */
export function noticeOf(
  title: string,
  lines: readonly NoticeLine[],
  closing?: string,
): AccessNotice {
  const subjects = (of: readonly NoticeLine[]) =>
    of.flatMap(({ ids }) =>
      ids.map((id) => ({ type: "AuditLog" as const, id })),
    );
  const body = (of: readonly NoticeLine[], ...more: string[]) =>
    [
      ...of.map(({ text }) => text),
      ...more,
      ...(closing ? [closing] : []),
    ].join("\n");
  const shown = lines.slice(0, LINES_IN_A_PUSH);
  return {
    subjects: subjects(lines),
    title,
    body: body(lines),
    ...(lines.length > shown.length && {
      short: {
        subjects: subjects(shown),
        body: body(
          shown,
          `és még ${lines.length - shown.length}, a teljes lista e-mailben`,
        ),
      },
    }),
  };
}

/** All the changes, one line each. */
export function accountChangeNotice(
  changes: readonly Omit<AccountChange, "alarm">[],
): AccessNotice {
  return noticeOf(
    changes.length === 1
      ? "Változás a hozzáférésekben"
      : `${changes.length} változás a hozzáférésekben`,
    changes.map(({ id, text, actor, at }) => ({
      ids: [id],
      text: `${text}. ${actor ?? "Szerverparancs"}, ${momentOf(at)}`,
    })),
  );
}
