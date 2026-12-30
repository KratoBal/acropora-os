import {
  effectivePermissions,
  ROLE_LABELS,
  USER_ROLES,
  type UserRole,
} from "@acropora/types";

/**
 * WHICH CHANGES THE ADMINS ARE TOLD ABOUT, AND IN WHAT WORDS: a new account, one that gets more rights than it had, a password set by somebody
 * else, a machine token, a replaced key of a connection. What takes rights away, and an ordinary edit, says nothing: a notice that comes every
 * day is not read on the day it matters.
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

/** The change in a few words, or `null` when nobody has to be told. `name`: whose account it is. */
export function accountChangeText(row: AuditRow, name: string): string | null {
  const data = object(row.metadata);
  switch (row.action) {
    case "user.created":
      return `Új felhasználó: ${name} (${roleName(data.role)})`;
    case "user.activated":
      return `Újra bekapcsolt fiók: ${name}`;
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
        ...("to" in role && roleGivesMore(role.from, role.to)
          ? [`${roleName(role.from)} helyett ${roleName(role.to)}`]
          : []),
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

/** Lines of one push; the rest is a number. */
export const LINES_IN_A_PUSH = 4;

export interface AccountChange {
  text: string;
  /** `null`: a command on the server, no signed-in person */
  actor: string | null;
  at: Date;
}

export function accountChangePush(changes: readonly AccountChange[]): {
  title: string;
  body: string;
} {
  const lines = changes
    .slice(0, LINES_IN_A_PUSH)
    .map(
      ({ text, actor, at }) =>
        `${text}. ${actor ?? "Szerverparancs"}, ${MOMENT.format(at)}`,
    );
  const rest = changes.length - lines.length;
  return {
    title:
      changes.length === 1
        ? "Változás a hozzáférésekben"
        : `${changes.length} változás a hozzáférésekben`,
    body: [...lines, ...(rest > 0 ? [`és még ${rest}`] : [])].join("\n"),
  };
}
