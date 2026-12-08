/**
 * How much of a request body the Next.js rewrite proxy passes on to the API.
 *
 * Next keeps a copy of every request body for the `/api/*` rewrite, and its
 * default cap on that copy is 10 MiB (`experimental.proxyClientMaxBodySize`).
 * Above the cap it does not refuse the request: it logs a warning and ENDS the
 * forwarded body early. The API then waits for bytes that never come, and the
 * browser gets a bare 500 when the proxy timeout fires (measured on stage,
 * 2026-12-08: an 11.9 MB picture upload through `/api` failed after 50 s, the
 * same file sent to the API directly was stored in 1 s; 10.4 MB still passed).
 *
 * So this cap must sit above the largest body any API route accepts, with room
 * for the multipart envelope: the Mediatár upload takes one 50 MB picture a
 * request (MEDIA_UPLOAD_LIMITS), the imports 25 MB, the PDF extraction 20 MB.
 * The API's own per-route limits stay the ones that refuse a file with a
 * message; this one only must not cut it first.
 *
 * Next holds the copy in memory until the request is forwarded, so the value
 * is also the most one request can cost the web server. It is not raised
 * further than the routes need.
 */
export const PROXY_BODY_LIMIT_BYTES = 64 * 1024 * 1024;
