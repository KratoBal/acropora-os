/**
 * The client of the AquaWiz KH Controller's cloud (card af1c6852, PR 1 of 3). A pure module: the HTTP call is INJECTED, nothing here
 * reads the environment, the database or a logger, and no request is made until a caller connects.
 *
 * THERE IS NO OFFICIAL OR DOCUMENTED API. The shapes below were read, letter for letter, from two public unofficial clients that use the
 * manufacturer's own web application (read through the quarantine reader's code mode on 2026-12-11):
 *
 *   - rudovjan/my-reef `lib/aquawiz.mjs` (MIT; its author checked it on a real controller on 2026-10-11): the sign-in, `all_field` and the
 *     POST `graphs` history, with a minimal header set (JSON content type and the Bearer token).
 *   - datalexum/aquawiz_homeassistant `custom_components/aquawiz/api.py` + `const.py` (MIT): the same sign-in, the history rows with
 *     the pH fields, and the token expiry handling.
 *
 * WHAT IS NOT CONFIRMED (the card's open questions, and the reason this module returns raw converted fields and decides nothing):
 *   - which of `field27` and `field28` is the pH (the Home Assistant client calls them `ph` and `ph_o`; only that client reads them);
 *   - the Gen4 field layout in general: the first real sign-in, with the owner's consent, decides it;
 *   - how the server cuts `date` on the history request (my-reef sends an ISO instant seven days back, the Home Assistant client a local
 *     midnight written with a Z): this client sends an ISO instant and the caller must not rely on a day boundary;
 *   - the token lifetime and any rate limit (hence the separate RATE_LIMITED code, and a sequential, polite client).
 *
 * SECRETS: the password and the token live in private fields of one client object. Errors carry a CODE and nothing else: not the URL,
 * not the request body, not the response text, not the wrapped network error (which can quote the URL).
 *
 * REDIRECTS ARE NOT FOLLOWED (`redirect: "manual"` on every call; barracuda, #3433). The closed server list only fixes the FIRST hop:
 * `fetch` follows a 307 or 308 by default and sends the same POST body, the sign-in body with the password in it, to whatever address the
 * answer names. A 3xx is therefore an answer like any other non-2xx one: HTTP_OTHER, its body never read.
 */

export const AQUAWIZ_SERVERS = {
  global: "https://server.aquawiz.net",
  china: "https://server.aquawiz.cn",
} as const;

/** The server is chosen from this closed list, never from free text: no caller can point the client (and the password) elsewhere. */
export type AquaWizRegion = keyof typeof AQUAWIZ_SERVERS;

export const AQUAWIZ_CLIENT_ERROR_CODES = [
  "INPUT_INVALID",
  "SERIAL_INVALID",
  "NOT_CONNECTED",
  "LOGIN_FAILED",
  "SESSION_INVALID",
  "HTTP_401",
  "RATE_LIMITED",
  "HTTP_4XX",
  "HTTP_5XX",
  "HTTP_OTHER",
  "NETWORK_FAILED",
  "TIMEOUT",
  "RESPONSE_INVALID",
] as const;

export type AquaWizClientErrorCode =
  (typeof AQUAWIZ_CLIENT_ERROR_CODES)[number];

export class AquaWizClientError extends Error {
  constructor(readonly code: AquaWizClientErrorCode) {
    super(code);
    this.name = "AquaWizClientError";
  }
}

export type AquaWizFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export interface AquaWizClientOptions {
  region?: AquaWizRegion;
  /** The one place the network is reached. Default: the global `fetch`, looked up at call time. */
  fetchImpl?: AquaWizFetch;
  /** Epoch milliseconds. Default: `Date.now`. */
  now?: () => number;
  timeoutMs?: number;
}

/** The latest reading the controller holds (`all_field`). `null` where the controller sent nothing usable. */
export interface AquaWizLatest {
  /** The time of the measurement (`latest_time`, epoch ms), or null when it is missing or implausible. */
  measuredAt: Date | null;
  /** `latest_kh / 1000`, in dKH; null when missing or not above zero. */
  kh: number | null;
  /** `field8 / 1000`, the KH target in dKH. */
  targetKh: number | null;
}

/**
 * One row of the history (`graphs`). `field27` and `field28` are the raw values divided by 1000, UNNAMED on purpose: which of them is
 * the pH is an open question (see the header).
 */
export interface AquaWizHistoryPoint {
  measuredAt: Date;
  /** `field22 / 1000`, in dKH. */
  kh: number | null;
  field27: number | null;
  field28: number | null;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_CHARS = 2_000_000;
const MAX_HISTORY_POINTS = 5_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const MAX_TOKEN_LIFETIME_S = 30 * 86_400;
// The serial number goes into a URL path: a closed alphabet (and encodeURIComponent on top). Looser than the vendor's own device-list
// pattern on purpose: the Gen4 serial layout is not confirmed.
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
// The earliest plausible measurement time (2000-01-01) and the tolerated clock skew into the future.
const EARLIEST_MS = 946_684_800_000;
const FUTURE_SKEW_MS = 5 * 60_000;

function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** A raw controller value in thousandths, as a positive number, or null: zero and below mean "no reading", not a reading of 0. */
function thousandths(value: unknown): number | null {
  const raw = numeric(value);
  return raw !== null && raw > 0 ? raw / 1000 : null;
}

function plausibleTime(value: unknown, now: number): Date | null {
  let epoch: number | null = null;
  if (typeof value === "number") epoch = value;
  else if (typeof value === "string") {
    epoch = /^\d{12,14}$/.test(value) ? Number(value) : Date.parse(value);
  }
  if (
    epoch === null ||
    !Number.isFinite(epoch) ||
    epoch < EARLIEST_MS ||
    epoch > now + FUTURE_SKEW_MS
  )
    return null;
  return new Date(epoch);
}

/**
 * The expiry of a token as epoch ms, from `tokenExp`, which the manufacturer sends in more than one shape (the Home Assistant client
 * handles all three): milliseconds since the epoch, seconds since the epoch, or a lifetime in seconds (capped at 30 days).
 * null when it is not a positive number.
 */
export function tokenExpiryMs(tokenExp: unknown, now: number): number | null {
  const exp = numeric(tokenExp);
  if (exp === null || exp <= 0) return null;
  if (exp > 1_000_000_000_000) return exp;
  if (exp > 86_400 * 365) return exp * 1000;
  return now + Math.min(exp, MAX_TOKEN_LIFETIME_S) * 1000;
}

function statusError(status: number): AquaWizClientError {
  if (status === 429) return new AquaWizClientError("RATE_LIMITED");
  if (status >= 400 && status < 500) return new AquaWizClientError("HTTP_4XX");
  if (status >= 500 && status < 600) return new AquaWizClientError("HTTP_5XX");
  return new AquaWizClientError("HTTP_OTHER");
}

export class AquaWizClient {
  readonly #base: string;
  readonly #fetch: AquaWizFetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  #username: string | null = null;
  #password: string | null = null;
  #token: string | null = null;
  #expiresAtMs = 0;

  constructor(options: AquaWizClientOptions = {}) {
    const region = options.region ?? "global";
    if (!Object.hasOwn(AQUAWIZ_SERVERS, region))
      throw new AquaWizClientError("INPUT_INVALID");
    this.#base = AQUAWIZ_SERVERS[region];
    this.#fetch =
      options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Signs in and returns the device serial numbers the account lists (strings of the closed serial alphabet). The credentials are kept
   * for the one re-sign-in a 401 or an expiring token may need, and for nothing else.
   */
  async connect(username: string, password: string): Promise<string[]> {
    const user = typeof username === "string" ? username.trim() : "";
    if (
      !user ||
      user.length > 254 ||
      typeof password !== "string" ||
      !password ||
      password.length > 1024
    )
      throw new AquaWizClientError("INPUT_INVALID");
    this.#username = user;
    this.#password = password;
    return this.#signIn();
  }

  /** The latest reading: `all_field` of one device. */
  async readLatest(serial: string): Promise<AquaWizLatest> {
    const data = await this.#authorized(
      `/api/v1/KH/${this.#serialPath(serial)}/all_field`,
      {},
    );
    const now = this.#now();
    return {
      measuredAt: plausibleTime(data.latest_time, now),
      kh: thousandths(data.latest_kh),
      targetKh: thousandths(data.field8),
    };
  }

  /**
   * The history rows the server returns for a request dated `since`, oldest first, one per instant, at most the last 5000. Rows with no
   * usable value, or an implausible time, are dropped. The server's own cut of `date` is not confirmed: filter by time on the caller's side.
   */
  async readHistory(
    serial: string,
    since: Date,
  ): Promise<AquaWizHistoryPoint[]> {
    if (!(since instanceof Date) || Number.isNaN(since.getTime()))
      throw new AquaWizClientError("INPUT_INVALID");
    const data = await this.#authorized(
      `/api/v1/query/device/${this.#serialPath(serial)}/graphs`,
      { date: since.toISOString() },
    );
    if (!Array.isArray(data.results))
      throw new AquaWizClientError("RESPONSE_INVALID");
    const now = this.#now();
    const byInstant = new Map<number, AquaWizHistoryPoint>();
    for (const row of data.results as unknown[]) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const fields = row[1];
      if (!fields || typeof fields !== "object" || Array.isArray(fields))
        continue;
      const measuredAt = plausibleTime(row[0], now);
      if (!measuredAt) continue;
      const record = fields as Record<string, unknown>;
      const point: AquaWizHistoryPoint = {
        measuredAt,
        kh: thousandths(record.field22),
        field27: thousandths(record.field27),
        field28: thousandths(record.field28),
      };
      if (point.kh === null && point.field27 === null && point.field28 === null)
        continue;
      byInstant.set(measuredAt.getTime(), point);
    }
    return [...byInstant.values()]
      .sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime())
      .slice(-MAX_HISTORY_POINTS);
  }

  #serialPath(serial: string): string {
    if (typeof serial !== "string" || !SERIAL_PATTERN.test(serial))
      throw new AquaWizClientError("SERIAL_INVALID");
    return encodeURIComponent(serial);
  }

  async #signIn(): Promise<string[]> {
    if (this.#username === null || this.#password === null)
      throw new AquaWizClientError("NOT_CONNECTED");
    const now = this.#now();
    const response = await this.#post(
      "/api/v1/KH/auth",
      {
        user: this.#username,
        password: this.#password,
        token: { access_token: "" },
      },
      null,
    );
    if (response.status === 401 || response.status === 403) {
      this.#clearSession();
      throw new AquaWizClientError("LOGIN_FAILED");
    }
    if (response.status < 200 || response.status >= 300)
      throw statusError(response.status);
    const data = response.data;
    const token = data.access_token;
    const expiresAt = tokenExpiryMs(data.tokenExp, now);
    if (typeof token !== "string" || token === "")
      throw new AquaWizClientError("RESPONSE_INVALID");
    if (expiresAt === null || expiresAt <= now) {
      this.#clearSession();
      throw new AquaWizClientError("SESSION_INVALID");
    }
    this.#token = token;
    this.#expiresAtMs = expiresAt;
    const user = data.user;
    const devices =
      user && typeof user === "object" && !Array.isArray(user)
        ? (user as { devices?: unknown }).devices
        : undefined;
    return Array.isArray(devices)
      ? devices.filter(
          (device): device is string =>
            typeof device === "string" && SERIAL_PATTERN.test(device),
        )
      : [];
  }

  /**
   * One authorized read. Signs in again BEFORE the call when the token is within five minutes of its end, and once AFTER a 401 (then the
   * call is repeated once): a second 401 is an error, never a loop.
   */
  async #authorized(
    path: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.#username === null) throw new AquaWizClientError("NOT_CONNECTED");
    if (
      this.#token === null ||
      this.#now() >= this.#expiresAtMs - REFRESH_MARGIN_MS
    )
      await this.#signIn();
    let response = await this.#authorizedPost(path, body);
    if (response.status === 401) {
      await this.#signIn();
      response = await this.#authorizedPost(path, body);
      if (response.status === 401) throw new AquaWizClientError("HTTP_401");
    }
    if (response.status < 200 || response.status >= 300)
      throw statusError(response.status);
    this.#takeNewToken(response.data);
    return response.data;
  }

  #authorizedPost(path: string, body: Record<string, unknown>) {
    return this.#post(
      path,
      {
        user: this.#username,
        password: "",
        appid: 1,
        ...body,
        token: { access_token: this.#token },
      },
      this.#token,
    );
  }

  /** The server may send a rotated token in a read response: take it when it is usable, ignore it when it is not. */
  #takeNewToken(data: Record<string, unknown>): void {
    const token = data.access_token;
    const expiresAt = tokenExpiryMs(data.tokenExp, this.#now());
    if (typeof token === "string" && token !== "" && expiresAt !== null) {
      this.#token = token;
      this.#expiresAtMs = expiresAt;
    }
  }

  #clearSession(): void {
    this.#token = null;
    this.#expiresAtMs = 0;
  }

  async #post(
    path: string,
    body: Record<string, unknown>,
    token: string | null,
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token !== null) headers.Authorization = `Bearer ${token}`;
    let status: number;
    let text: string;
    try {
      const response = await this.#fetch(`${this.#base}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      status = response.status;
      // A non-2xx answer is judged by its status alone: its body is not even read. And a 2xx body that announces itself as too large is
      // refused before it is read (the length is checked again after, for an answer that does not announce one).
      if (status < 200 || status >= 300) return { status, data: {} };
      const announced = Number(response.headers.get("content-length"));
      if (Number.isFinite(announced) && announced > MAX_RESPONSE_CHARS)
        throw new AquaWizClientError("RESPONSE_INVALID");
      text = await response.text();
    } catch (error) {
      if (error instanceof AquaWizClientError) throw error;
      // The wrapped error is dropped on purpose: a network error can quote the URL, and nothing of the exchange may leave this module.
      const name = (error as { name?: unknown } | null)?.name;
      throw new AquaWizClientError(
        name === "TimeoutError" || name === "AbortError"
          ? "TIMEOUT"
          : "NETWORK_FAILED",
      );
    }
    if (text.length > MAX_RESPONSE_CHARS)
      throw new AquaWizClientError("RESPONSE_INVALID");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AquaWizClientError("RESPONSE_INVALID");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new AquaWizClientError("RESPONSE_INVALID");
    return { status, data: parsed as Record<string, unknown> };
  }
}
