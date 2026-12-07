import {
  hasPermission,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaLinkSubjectType,
} from "@acropora/types";

import { partnerScopeOf } from "../auth/partner-scope.util.js";

/**
 * THE SUBJECT OF THE LIBRARY ROUTES' REFUSAL (task os-mediatar-belsos-kapu): `requireInternalWriter(user, LIBRARY)` answers a partner
 * "A Mediatár könyvtára belsős lépés: partnerként nem végezhető el." on every route that opens the library on `mediatar.view`.
 */
export const LIBRARY = "A Mediatár könyvtára";

/**
 * WHO MAY DO WHAT TO A LINK, BY THE KIND OF THE RECORD IT NAMES (task os-mediatar-szerviz-foto; acrobot 68282, 68285; barracuda on #3269).
 *
 * One place, so the four routes (list, create, remove, the picture through a link) cannot each decide a little differently:
 *
 *   `read`    see the links of a record and the thumbnails of their pictures
 *   `create`  attach a library picture to a record (the person chooses from the library, so `mediatar.view` too)
 *   `remove`  detach one
 *
 *   PRODUCT          read `mediatar.view`; create and remove `mediatar.view` and `products.manage`; internal only
 *   SERVICE_JOB      read `service.view`; create `service.manage` and `mediatar.view`; remove `service.manage`
 *   WORKSHEET        the same as the service ticket
 *
 * THE SERVICE KINDS ARE FOR THE COMPANY'S OWN STAFF ONLY (acrobot 68285): a partner account is refused whatever rights it carries. The
 * `PARTNER_SERVICE` role carries `service.view` and `service.manage` (and sees its own sites' tickets), and a picture of the library is
 * the company's own material (the shop, the shelves, a colleague's work): a rights check alone would hand it to a partner. A service
 * person without `mediatar.view` still sees the pictures of THEIR records, through the link: the library does not open for them.
 *
 * THE PRODUCT KIND IS INTERNAL ONLY TOO (task os-mediatar-belsos-kapu, barracuda 68309 point 1): until then a partner given `mediatar.view`
 * by hand read a product's links and, through `links/:id/thumbnail`, their pictures, which are library pictures. No partner surface
 * reads them (the partner app does not call the Mediatár), so the refusal takes nothing away, and it can be widened later by decision.
 *
 * A right that is missing is never told apart from a link that does not exist (the callers answer both with the same 404): a partner,
 * or a person without the right, learns nothing about which ids exist.
 */
/** An account bound to a customer or a supplier is a partner; one bound to both is a data error, and counts as NOT internal (a refusal, not a crash). */
function isInternal(user: AuthenticatedUser): boolean {
  try {
    return partnerScopeOf(user).kind === "internal";
  } catch {
    return false;
  }
}

export type LinkRight = "read" | "create" | "remove";

export function mayUseLinks(
  user: AuthenticatedUser,
  kind: MediaLinkSubjectType,
  right: LinkRight,
): boolean {
  const has = (permission: Parameters<typeof hasPermission>[1]) =>
    hasPermission(user, permission);
  switch (kind) {
    case "PRODUCT":
      if (!isInternal(user)) return false;
      if (right === "read") return has(PERMISSIONS.MEDIATAR_VIEW);
      return has(PERMISSIONS.MEDIATAR_VIEW) && has(PERMISSIONS.PRODUCTS_MANAGE);
    case "SERVICE_JOB":
    case "WORKSHEET": {
      if (!isInternal(user)) return false;
      if (right === "read") return has(PERMISSIONS.SERVICE_VIEW);
      if (right === "remove") return has(PERMISSIONS.SERVICE_MANAGE);
      return has(PERMISSIONS.SERVICE_MANAGE) && has(PERMISSIONS.MEDIATAR_VIEW);
    }
  }
}

/** Does the user see ANY kind for this right: what a route needs to let the request in at all (the service then decides by kind). */
export function mayUseAnyLinks(
  user: AuthenticatedUser,
  right: LinkRight,
): boolean {
  return (["PRODUCT", "SERVICE_JOB", "WORKSHEET"] as const).some((kind) =>
    mayUseLinks(user, kind, right),
  );
}
