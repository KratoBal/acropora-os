/**
 * WHAT A SESSION OF ACROPORA ONDEMAND MAY CALL (card 3ed19766): these and nothing else. OnDemand's server keeps the sessions of whoever is
 * signed in there; with this kind, somebody who gets hold of them reaches the video projects, not the whole OS.
 *
 * The names are the routes as the controllers declare them, not the caller's URL. A new OS route is closed to it by itself.
 */
export const ONDEMAND_ROUTES: ReadonlySet<string> = new Set([
  "GET auth/me",
  "POST auth/logout",
  "GET mediatar/projects",
  "POST mediatar/projects",
  "GET mediatar/projects/:id",
  "PATCH mediatar/projects/:id",
]);
