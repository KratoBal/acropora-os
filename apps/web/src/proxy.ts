import { vouchForVisitor } from "@acropora/types";
import { NextResponse, type NextRequest } from "next/server";

import { PROXY_BODY_LIMIT_BYTES } from "./lib/proxy-body-limit";

/**
 * THE API'S OWN ANSWER FOR A BODY TOO LARGE, word for word (measured on stage 2026-12-08: a 53 MiB upload sent to the API directly), so a
 * client sees the same 413 whether the web's proxy or the API refused the body (acrobot, task web-proxy-413).
 */
export const BODY_TOO_LARGE = {
  message: "File too large",
  error: "Payload Too Large",
  statusCode: 413,
} as const;

/**
 * A BODY OVER THE REWRITE PROXY'S CAP IS REFUSED AT ONCE (task web-proxy-413). Next does not refuse a body over its cap
 * (`proxyClientMaxBodySize`, src/lib/proxy-body-limit.ts): it cuts it and forwards the rest, the API waits for bytes that never come,
 * and the client gets a bare 500 when the proxy timeout fires (measured on stage 2026-12-08: a 67.69 MiB upload through `/api`, 500
 * after 50.6 s; the same file sent to the API directly, a 413 in 0.7 s).
 *
 * Two ways a body's size is known here:
 * - A declared length (`Content-Length`, what a browser, curl and fetch send for a known body) over the cap: 413 before a byte is
 *   read. A body within it goes on untouched.
 * - No declared length (a chunked body): Next has already buffered it for this proxy, up to the cap. A body that fills the cap was
 *   cut, so it is refused too; a smaller one goes on, and Next hands the route the same buffered body.
 *
 * The browser's upload panel refuses a picture over 50 MB before sending it; this is for every other client of `/api`.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    return Number.isFinite(length) && length > PROXY_BODY_LIMIT_BYTES
      ? tooLarge()
      : goOn(request);
  }
  if (request.body !== null) {
    const received = (await request.arrayBuffer()).byteLength;
    if (received >= PROXY_BODY_LIMIT_BYTES) return tooLarge();
  }
  return goOn(request);
}

/** To the API, with the visitor's address vouched for. The secret is read per call: a RUNTIME value, never built into the image. */
function goOn(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  vouchForVisitor(headers, process.env.OS_WEB_PROXY_SECRET);
  return NextResponse.next({ request: { headers } });
}

function tooLarge(): NextResponse {
  return NextResponse.json(BODY_TOO_LARGE, { status: 413 });
}

/** Only the API's prefix (`API_PREFIX`, src/lib/api/api-prefix.ts): the pages never pass through here. */
export const config = { matcher: "/api/:path*" };
