import { vouchForVisitor } from "@acropora/types";
import { NextResponse, type NextRequest } from "next/server.js";

/**
 * THE VISITOR'S ADDRESS ON ITS WAY TO THE API (card b859d35a; the rules: `visitor-address.ts` of @acropora/types). The portal's `/api` rewrite
 * calls the API by its public name, so without this every partner's wrong password counts against one address, the portal's own.
 *
 * Two paths: the sign-in, and the settings page's password and signing code, whose wrong tries the API counts with the same brake
 * (`account-settings.service.ts`). Of what the portal calls, the API counts these by address. The rest goes the way it went.
 */
export function proxy(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // read per call: a RUNTIME value, never built into the image
  vouchForVisitor(headers, process.env.OS_WEB_PROXY_SECRET);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/api/auth/:path*", "/api/account/:path*"],
};
