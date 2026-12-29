import { API_PREFIX } from "./api-prefix";

const CSRF_COOKIE_NAME = "acropora_csrf";
const CSRF_HEADER_NAME = "X-CSRF-Token";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** the server's machine-readable code (`{ code, message }` bodies), when it sent one */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Reads the CSRF cookie the production (password-based) login sets. Only
 * ever present when using cookie-based session auth — the development
 * login never sets it, so this is a harmless no-op in development.
 */
function readCsrfCookie(): string | undefined {
  if (typeof document === "undefined") return undefined;
  for (const part of document.cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === CSRF_COOKIE_NAME) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

/**
 * Builds the authentication headers shared by fetch- and XHR-based API
 * calls. Production relies on the session cookie and mirrors the readable
 * CSRF cookie on mutating requests; development uses a Bearer token.
 */
export function apiAuthHeaders(
  token: string,
  method = "GET",
): Record<string, string> {
  const csrfToken = SAFE_METHODS.has(method.toUpperCase())
    ? undefined
    : readCsrfCookie();

  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(csrfToken ? { [CSRF_HEADER_NAME]: csrfToken } : {}),
  };
}

/**
 * A JSON body needs the header to go with it. Without it `fetch` labels a
 * string body `text/plain`, the API's JSON parser leaves it alone, and the
 * request arrives with an empty body — so every field fails validation at
 * once, exactly as if the form had been submitted blank. The header belongs
 * here rather than in each caller: leaving it out is a silent mistake that
 * only surfaces on screen, in front of whoever was filling the form.
 *
 * A non-string body is left alone. `FormData` (the asset document upload)
 * carries a boundary the browser writes itself, and a hand-written header
 * would break that upload.
 */
function jsonContentType(
  body: BodyInit | null | undefined,
): Record<string, string> {
  return typeof body === "string" ? { "Content-Type": "application/json" } : {};
}

/**
 * A NEM SIKERES VÁLASZ HIBÁJA (a szerver mondata, vagy a közös szöveg), EGY HELYEN: az `apiRequest` és a karbantartási csomag letöltése ugyanezt hívja (Luca, 2026-11-18:
 * a letöltés a szerver pontos okát, "nincs teljesítési igazolás", eldobta). A többi fájl-letöltő kliens ma még rögzített mondatot dob; ezt hívhatják.
 *
 * `changes`: a kérés írhatott. Ha ilyenkor nem az API válaszolt (lent), a művelet a háttérben végigmehetett, és ezt ki kell mondani: az OS előtti proxy
 * 50 másodperc után bontja a kérést, egy lemondás vagy levonás pedig ettől még lefut (kártya 52fe30b1).
 */
export async function apiErrorOf(
  response: Response,
  changes = false,
): Promise<ApiError> {
  if (response.status === 401) {
    return new ApiError("A munkamenet lejárt. Jelentkezz be újra.", 401);
  }
  if (response.status === 403) {
    return new ApiError("Nincs jogosultságod ehhez a művelethez.", 403);
  }
  let serverMessage: string | undefined;
  let serverCode: string | undefined;
  try {
    const payload = (await response.json()) as {
      message?: string | string[];
      code?: unknown;
    };
    if (typeof payload.code === "string") serverCode = payload.code;
    // One line per complaint. Joined with a space, a failed form comes back
    // as a single run-on sentence: three validator messages behind the
    // first one, with nothing to say where one ends and the next begins.
    serverMessage = Array.isArray(payload.message)
      ? payload.message.join("\n")
      : payload.message;
  } catch {
    serverMessage = undefined;
  }
  // 404 comes from every endpoint (an asset, a ticket, a measurement), so its
  // sentence names no entity: it used to say "import batch" everywhere (219b4806).
  const fallback: Record<number, string> = {
    400: "A megadott adatok nem érvényesek.",
    404: "A keresett elem nem található.",
    409: "Az adat időközben megváltozott. Frissítsd a listát.",
    422: "A művelet üzleti feltételei nem teljesülnek.",
  };
  /**
   * AZ ÁLTALÁNOS HIBASZÖVEG KIÍRJA A STÁTUSZT IS (2026-10-21, Balázs egy
   * bejövő számla jóváhagyásánál). Az API minden hibája JSON, tehát ez a
   * szöveg csak akkor jelenik meg, ha a válasz NEM az API-tól jött vagy nem
   * JSON: a Next rewrite-proxy időtúllépése (csupasz 500), egy megszakadt
   * kapcsolat (szintén 500), vagy a Traefik 502/503/504 oldala. Státusz
   * nélkül a három megkülönböztethetetlen volt, és a hibát nem lehetett
   * visszakeresni.
   */
  return new ApiError(
    serverMessage ??
      fallback[response.status] ??
      (changes && response.status >= 500
        ? `Nem jött rendes válasz a szervertől (HTTP ${response.status}). A művelet ettől még lefuthatott: töltsd újra az oldalt, és nézd meg, mielőtt újra próbálod.`
        : `A kérés feldolgozása nem sikerült (HTTP ${response.status}).`),
    response.status,
    serverCode,
  );
}

export async function apiRequest<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  let response: Response;
  const method = (init?.method ?? "GET").toUpperCase();
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...jsonContentType(init?.body),
        // With a production (cookie-based) session there is no
        // client-readable token — the browser sends the httpOnly session
        // cookie automatically instead. Only attach a Bearer header when
        // there's an actual token (the development login path); sending
        // `Authorization: Bearer ` with an empty value would otherwise
        // make the API guard reject the request before it ever falls
        // back to checking the cookie.
        ...apiAuthHeaders(token, method),
        ...init?.headers,
      },
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError")
      throw cause;
    throw new ApiError("A szerver nem érhető el. Ellenőrizd a kapcsolatot.", 0);
  }

  if (!response.ok) throw await apiErrorOf(response, !SAFE_METHODS.has(method));

  /**
   * A VÁLASZ TESTE LEHET ÜRES -- EGY `void`-OT VISSZAADÓ VÉGPONTNÁL EZ A
   * NORMÁLIS ESET, NEM HIBA.
   *
   * Mérve 2026-09-25 (Balázs jelzése az akvárium vízmérés-törlésnél,
   * eredetileg a #1100 alá könyvelve, valójában ITT lakott): a NestJS
   * Express-adapter `void`-ot visszaadó handlernél (`RouterResponseController.
   * reply` -> `isNil(body)` ág, `@nestjs/platform-express`
   * `express-adapter.js`) `response.send()`-et hív ARGUMENTUM NÉLKÜL --
   * ez 200-as státusszal, TELJESEN ÜRES törzset küld. A régi
   * `(await response.json()) as T` erre `SyntaxError: Unexpected end of
   * JSON input`-ot dobott, amit a hívó nem `ApiError`-ként fogott el, tehát
   * a törlés utáni sikeres ág (nálunk a `load()` újratöltés) SOSE futott le
   * -- a szerver oldali törlés MEGTÖRTÉNT, a felület mégis hibát mutatott,
   * és a lista addig maradt a régi állapotban, amíg valaki oldalt nem
   * frissített. Ugyanez a hiba érinti MINDEN `apiRequest<void>` hívót
   * (aquariums.ts equipment- és measurement-törlés, service-jobs.ts
   * hidden-váltás, units-of-measure.ts törlés) -- a javítás ezért a KÖZÖS
   * függvényben áll, nem egy hívóban.
   *
   * A JAVÍTÁS: a törzset SZÖVEGKÉNT olvassuk, és csak akkor értelmezzük
   * JSON-ként, ha van benne bármi. Üres törzsnél `undefined`-ot adunk vissza
   * -- ez pontosan az, amit egy `void` visszatérésű hívó vár.
   */
  const text = await response.text();
  return (text ? (JSON.parse(text) as T) : undefined) as T;
}
