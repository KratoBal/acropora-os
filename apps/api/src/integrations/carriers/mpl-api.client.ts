import { randomUUID } from "node:crypto";

import {
  type CarrierClient,
  CarrierError,
  type CarrierErrorCode,
  type CarrierMode,
  type CreateParcelInput,
  type ParcelRef,
  type ParcelSize,
  type TrackingEvent,
} from "./carrier.types.js";

/**
 * MPL STRAIGHT FROM THE MAGYAR POSTA (card 0588e52b; Balázs, 2026-12-12: MPL directly, not through Packli; acrobot 71129, 71135).
 * A 200 CAN STILL BE A REFUSAL: the create, the cancel and the close answers all carry an `errors` list, and each is read here.
 * The MPL API v2 (MPLAPI_openapi.yaml, OAuth2_openapi.yaml, MPLAPI_tracking_pull_1_openapi.yaml and the technical description V2.3,
 * www.posta.hu/api, read through the quarantine reader on 2026-12-12):
 *   POST   /oauth2/token                          Basic client id and secret, grant_type=client_credentials -> access_token, expires_in
 *   POST   /v2/mplapi/shipments                   [ShipmentCreateRequest] (at most 100)  -> [{ trackingNumber, label, errors }]
 *   GET    /v2/mplapi/shipments/label             ?trackingNumbers&labelType&labelFormat -> the label
 *   DELETE /v2/mplapi/shipments/{trackingNumber}  until the day is closed
 *   POST   /v2/mplapi/shipments/close             THE DAY'S CLOSE: without it no parcel is handed over -> [{ manifest, trackingNrPrices }]
 *   POST   /v2/nyomkovetes/registered             { ids, state, language } -> { trackAndTrace: [{ c9 (the last event), ... }] }
 * Every MPL API call carries the bearer token, `X-Accounting-Code` (the customer code) and a fresh `X-Request-Id` GUID.
 *
 * NOTHING HERE IS MEASURED AGAINST THE POSTA: there are no keys yet. The shapes are the spec's as the quarantine reader summarised
 * them, and the codes' meanings are read from their names: delivery mode HA home, PM post office, PP Postapont, CS parcel locker. The
 * first sandbox call must measure them.
 *
 * THE HOSTS ARE FIXED, by the mode: `test` is the Posta's sandbox, `live` its production; nothing comes from a configured URL. Every
 * call has a time limit and follows no redirect (the token request carries the client secret; barracuda, commerce #978).
 *
 * CASH ON DELIVERY IS REFUSED HERE, on purpose: the shop offers none with MPL (Balázs's open decision), and its code (K_UVT) and the
 * settlement mode (UV_AT, UV_KP) are not measured. A parcel with a COD amount is REJECTED before any call.
 */
export const MPL_API_HOSTS: Readonly<
  Record<Exclude<CarrierMode, "stub">, string>
> = {
  test: "https://sandbox.api.posta.hu",
  live: "https://core.api.posta.hu",
};

const REQUEST_TIMEOUT_MS = 20_000;
/** Renew the token this long before the answer says it expires (the spec's text says 3600 s, its example 1799). */
const TOKEN_MARGIN_MS = 60_000;
/** Who integrates, as the API asks it (`developer`, 1 to 40 characters). */
const DEVELOPER = "Acropora OS";
const LABEL_TYPE = "A5";

export interface MplApiConfig {
  host: string;
  clientId: string;
  clientSecret: string;
  /** The customer code (`X-Accounting-Code`). */
  accountingCode: string;
  /** The contract's agreement code (`sender.agreement`, exactly 8 characters). */
  agreement: string;
  /** The basic service code the contract names (`services.basic`, e.g. A_175_UZL); never guessed. */
  basicService: string;
  sender: {
    name: string;
    postCode: string;
    city: string;
    address: string;
    phone: string | null;
    email: string | null;
  };
}

const clean = (value: string | undefined) => value?.trim() || null;

/** The setting from the environment; null when anything required is missing or malformed (a state, not a throw). */
export function mplApiConfig(
  mode: Exclude<CarrierMode, "stub">,
  environment: NodeJS.ProcessEnv = process.env,
): MplApiConfig | null {
  const clientId = clean(environment.MPL_API_CLIENT_ID);
  const clientSecret = clean(environment.MPL_API_CLIENT_SECRET);
  const accountingCode = clean(environment.MPL_ACCOUNTING_CODE);
  const agreement = clean(environment.MPL_AGREEMENT_CODE);
  const basicService = clean(environment.MPL_BASIC_SERVICE);
  const name = clean(environment.MPL_SENDER_NAME);
  const postCode = clean(environment.MPL_SENDER_POSTCODE);
  const city = clean(environment.MPL_SENDER_CITY);
  const address = clean(environment.MPL_SENDER_ADDRESS);
  if (
    !clientId ||
    !clientSecret ||
    !accountingCode ||
    !agreement ||
    agreement.length !== 8 ||
    !basicService ||
    !/^A_\d+_[A-Z]+$/.test(basicService) ||
    !name ||
    !postCode ||
    !/^\d{4}$/.test(postCode) ||
    !city ||
    !address
  )
    return null;
  return {
    host: MPL_API_HOSTS[mode],
    clientId,
    clientSecret,
    accountingCode,
    agreement,
    basicService,
    sender: {
      name,
      postCode,
      city,
      address,
      phone: clean(environment.MPL_SENDER_PHONE),
      email: clean(environment.MPL_SENDER_EMAIL),
    },
  };
}

type Logger = { warn(message: string): void };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isPdf = (bytes: Buffer) =>
  bytes.subarray(0, 5).toString("latin1") === "%PDF-";

/** Our sizes as the Posta's (`Item.size`: S, M, L); XL has no MPL size. */
const SIZE: Readonly<Record<ParcelSize, string | null>> = {
  xs: "S",
  s: "S",
  m: "M",
  l: "L",
  xl: null,
};

/** A Posta error's parameter as our code; the text never leaves the log, and the log takes only the code and the parameter. */
export function mplErrorCode(parameter: unknown): CarrierErrorCode {
  const p = typeof parameter === "string" ? parameter.toLowerCase() : "";
  if (p.includes("parcelpickupsite") || p.includes("deliverymode"))
    return "INVALID_POINT";
  if (p.includes("weight") || p.includes("size")) return "INVALID_SIZE";
  if (
    p.includes("recipient") ||
    p.includes("address") ||
    p.includes("postcode") ||
    p.includes("city") ||
    p.includes("contact")
  )
    return "INVALID_ADDRESS";
  return "REJECTED";
}

/** The answer's errors as one line for the log: code and parameter only (no text, no recipient data). */
const errorSummary = (errors: unknown[]) =>
  errors
    .filter(isRecord)
    .map((e) => `${String(e.code ?? "?")}:${String(e.parameter ?? "?")}`)
    .join(",");

/** The Posta's "no parcel to close" (measured on the sandbox, 2026-12-28). */
const NOTHING_TO_CLOSE = "205";

/** The Posta's last successful close, in its own (Budapest) time. */
export interface MplLastClose {
  day: string;
  time: string;
  parcels: number;
}

/**
 * The 205's parameter is `2026. 12. 28. 18:31:50;4;<request id>`: the last successful close of yesterday and today. It is how a close
 * whose answer was lost can still be learnt of. Null when it is not in this shape.
 */
export function mplLastClose(parameter: unknown): MplLastClose | null {
  const match =
    typeof parameter === "string"
      ? /^(\d{4}\. \d{2}\. \d{2}\.) (\d{2}:\d{2}):\d{2};(\d+);/.exec(parameter)
      : null;
  return match
    ? { day: match[1]!, time: match[2]!, parcels: Number(match[3]) }
    : null;
}

/** The close was refused because no parcel is open. */
export class MplNothingToCloseError extends CarrierError {
  constructor(readonly lastClose: MplLastClose | null) {
    super("REJECTED", "mpl", "closeDay: nothing to close");
  }
}

/** The close names the PACKAGE (26 characters, measured on the sandbox 2026-12-28); our orders hold the SHIPMENT's number, its first 13. */
const shipmentNumberOf = (value: string) =>
  value.length === 26 ? value.slice(0, 13) : value;

export interface MplDayClose {
  /** The handover lists (feladójegyzék), PDF: they go with the parcels to the post office. */
  manifests: Buffer[];
  /** The parcels closed, with the Posta's indicative price (the final price is set at the handover). */
  parcels: { trackingNumber: string; price: number | null }[];
  /** How many errors the Posta named beside what it did close; the rest of the day is still open. */
  refused: number;
}

export class MplApiClient implements CarrierClient {
  readonly carrier = "mpl" as const;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: MplApiConfig | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly logger: Logger = console,
    private readonly now: () => number = Date.now,
  ) {}

  private requireConfig(): MplApiConfig {
    if (!this.config) throw new CarrierError("NOT_CONFIGURED", "mpl");
    return this.config;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (cause) {
      const timeout = (cause as { name?: string })?.name === "TimeoutError";
      throw new CarrierError(
        timeout ? "TIMEOUT" : "SERVICE_UNAVAILABLE",
        "mpl",
        String((cause as { name?: string })?.name ?? "fetch failed"),
      );
    }
  }

  private async bearer(config: MplApiConfig): Promise<string> {
    if (this.token && this.token.expiresAt > this.now())
      return this.token.value;
    const basic = Buffer.from(
      `${config.clientId}:${config.clientSecret}`,
    ).toString("base64");
    const response = await this.send(`${config.host}/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: "grant_type=client_credentials",
    });
    if (response.status === 401 || response.status === 403)
      throw new CarrierError(
        "NOT_CONFIGURED",
        "mpl",
        `token: HTTP ${response.status}`,
      );
    if (!response.ok)
      throw new CarrierError(
        response.status >= 500 ? "SERVICE_UNAVAILABLE" : "NOT_CONFIGURED",
        "mpl",
        `token: HTTP ${response.status}`,
      );
    const payload: unknown = await response.json().catch(() => null);
    const value =
      isRecord(payload) && typeof payload.access_token === "string"
        ? payload.access_token
        : null;
    const seconds = isRecord(payload) ? Number(payload.expires_in) : NaN;
    if (!value || !Number.isFinite(seconds) || seconds <= 0)
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "token: no access_token or expires_in",
      );
    this.token = {
      value,
      expiresAt: this.now() + seconds * 1000 - TOKEN_MARGIN_MS,
    };
    return value;
  }

  /** An MPL API call with the token, the customer code and a fresh request id; one new token and one more try on a 401. */
  private async api(
    path: string,
    init: { method: string; body?: unknown; accept?: string },
  ): Promise<Response> {
    const config = this.requireConfig();
    for (let attempt = 0; ; attempt++) {
      const bearer = await this.bearer(config);
      const response = await this.send(`${config.host}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${bearer}`,
          "X-Accounting-Code": config.accountingCode,
          "X-Request-Id": randomUUID(),
          Accept: init.accept ?? "application/json",
          ...(init.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      if (response.status === 401 && attempt === 0) {
        this.token = null;
        continue;
      }
      return response;
    }
  }

  /** A failed answer as our code; nothing of the body is logged (it may hold the recipient). */
  private failure(response: Response, what: string): CarrierError {
    if (response.status === 401 || response.status === 403)
      return new CarrierError(
        "NOT_CONFIGURED",
        "mpl",
        `${what}: HTTP ${response.status}`,
      );
    if (response.status === 404)
      return new CarrierError("NO_PARCEL", "mpl", `${what}: HTTP 404`);
    if (response.status >= 500)
      return new CarrierError(
        "SERVICE_UNAVAILABLE",
        "mpl",
        `${what}: HTTP ${response.status}`,
      );
    return new CarrierError(
      "REJECTED",
      "mpl",
      `${what}: HTTP ${response.status}`,
    );
  }

  /** The errors inside a 200 answer as our REJECTED; code and parameter only, as everywhere here. */
  private refuseIfErrors(errors: unknown[], what: string): void {
    if (!errors.length) return;
    this.logger.warn(`mpl ${what} refused: ${errorSummary(errors)}`);
    throw new CarrierError(
      "REJECTED",
      "mpl",
      `${what}: ${errorSummary(errors)}`,
    );
  }

  async createParcel(input: CreateParcelInput): Promise<ParcelRef> {
    const config = this.requireConfig();
    if (input.codHuf)
      throw new CarrierError(
        "REJECTED",
        "mpl",
        "createParcel: cash on delivery is not wired for MPL",
      );
    if (!input.weightKg || input.weightKg < 0.1 || input.weightKg > 40)
      throw new CarrierError(
        "INVALID_SIZE",
        "mpl",
        `createParcel: weight ${input.weightKg ?? "missing"}`,
      );
    const size = input.size ? SIZE[input.size] : undefined;
    if (size === null)
      throw new CarrierError(
        "INVALID_SIZE",
        "mpl",
        `createParcel: size ${input.size} has no MPL size`,
      );

    const destination = input.destination;
    let deliveryMode: string;
    let address: Record<string, string>;
    if (destination.kind === "home") {
      deliveryMode = "HA";
      address = {
        postCode: destination.zip,
        city: destination.city,
        address: destination.address,
      };
    } else {
      // the point's type at the Posta is its delivery mode (stored on the order by the shop, commerce #978); a locker is CS
      deliveryMode =
        destination.postaPointType ??
        (destination.pointKind === "locker" ? "CS" : "");
      if (!deliveryMode || !destination.pointAddress)
        throw new CarrierError(
          "INVALID_POINT",
          "mpl",
          "createParcel: the point has no Posta type or address",
        );
      address = {
        postCode: destination.pointAddress.zip,
        city: destination.pointAddress.city,
        address: destination.pointAddress.address,
        parcelPickupSite: destination.pointId,
      };
    }

    const shipment = {
      developer: DEVELOPER,
      sender: {
        agreement: config.agreement,
        contact: {
          name: config.sender.name,
          ...(config.sender.phone ? { phone: config.sender.phone } : {}),
          ...(config.sender.email ? { email: config.sender.email } : {}),
        },
        address: {
          postCode: config.sender.postCode,
          city: config.sender.city,
          address: config.sender.address,
        },
      },
      webshopId: input.reference,
      orderId: input.reference.slice(0, 50),
      labelType: LABEL_TYPE,
      labelFormat: "PDF",
      recipient: {
        contact: {
          name: input.recipient.name,
          email: input.recipient.email,
          phone: input.recipient.phone,
        },
        address,
      },
      item: [
        {
          customData1: input.reference,
          weight: { value: Math.round(input.weightKg * 1000), unit: "g" },
          ...(size ? { size } : {}),
          services: { basic: config.basicService, deliveryMode },
        },
      ],
    };

    const response = await this.api("/v2/mplapi/shipments", {
      method: "POST",
      body: [shipment],
    });
    if (!response.ok) throw this.failure(response, "createParcel");
    const payload: unknown = await response.json().catch(() => null);
    const result =
      Array.isArray(payload) && isRecord(payload[0]) ? payload[0] : null;
    if (!result)
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "createParcel: no result",
      );
    const errors = Array.isArray(result.errors) ? result.errors : [];
    if (errors.length) {
      const first = errors.find(isRecord);
      this.logger.warn(`mpl createParcel refused: ${errorSummary(errors)}`);
      throw new CarrierError(
        mplErrorCode(first?.parameter),
        "mpl",
        `createParcel: ${errorSummary(errors)}`,
      );
    }
    const trackingNumber =
      typeof result.trackingNumber === "string" && result.trackingNumber.trim()
        ? result.trackingNumber.trim()
        : null;
    if (!trackingNumber)
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "createParcel: no trackingNumber",
      );
    return { parcelNumber: trackingNumber, carrierParcelId: trackingNumber };
  }

  async labelPdf(parcel: ParcelRef): Promise<Buffer> {
    const number = parcel.parcelNumber?.trim();
    if (!number) throw new CarrierError("NO_PARCEL", "mpl");
    const query = new URLSearchParams({
      trackingNumbers: number,
      labelType: LABEL_TYPE,
      labelFormat: "PDF",
    });
    const response = await this.api(`/v2/mplapi/shipments/label?${query}`, {
      method: "GET",
      accept: "application/pdf, application/json",
    });
    if (!response.ok) {
      const error = this.failure(response, "labelPdf");
      throw error.code === "REJECTED"
        ? new CarrierError("LABEL_FAILED", "mpl", error.detail)
        : error;
    }
    // the answer's form is not measured: a PDF itself, or JSON with the label in base64 (as the create answer carries it)
    const bytes = Buffer.from(await response.arrayBuffer());
    if (isPdf(bytes)) return bytes;
    let label: unknown = null;
    try {
      const payload: unknown = JSON.parse(bytes.toString("utf8"));
      const first = Array.isArray(payload) ? payload[0] : payload;
      label = isRecord(first) ? first.label : null;
    } catch {
      label = null;
    }
    const decoded =
      typeof label === "string" ? Buffer.from(label, "base64") : null;
    if (!decoded || !isPdf(decoded))
      throw new CarrierError(
        "LABEL_FAILED",
        "mpl",
        "labelPdf: no PDF in the answer",
      );
    return decoded;
  }

  async tracking(parcel: ParcelRef): Promise<TrackingEvent[]> {
    const number = parcel.parcelNumber?.trim();
    if (!number) throw new CarrierError("NO_PARCEL", "mpl");
    const response = await this.api("/v2/nyomkovetes/registered", {
      method: "POST",
      body: { ids: number, state: "all", language: "hu" },
    });
    if (!response.ok) throw this.failure(response, "tracking");
    const payload: unknown = await response.json().catch(() => null);
    const rows =
      isRecord(payload) && Array.isArray(payload.trackAndTrace)
        ? payload.trackAndTrace
        : null;
    if (!rows)
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "tracking: no trackAndTrace",
      );
    // c9 is the event (the spec: "the last event, the most important field"); its time field is not measured, so no time is claimed
    return rows
      .filter(isRecord)
      .map((row) => (typeof row.c9 === "string" ? row.c9.trim() : ""))
      .filter(Boolean)
      .map((text) => ({ status: text, statusText: text, at: null }));
  }

  /** Only until the day is closed (the Posta's rule); after it the Posta refuses, and that is said as REJECTED. */
  async cancelParcel(parcel: ParcelRef): Promise<void> {
    const number = parcel.parcelNumber?.trim();
    if (!number) throw new CarrierError("NO_PARCEL", "mpl");
    const response = await this.api(
      `/v2/mplapi/shipments/${encodeURIComponent(number)}`,
      {
        method: "DELETE",
        accept: "application/json, text/plain",
      },
    );
    if (!response.ok) throw this.failure(response, "cancelParcel");
    // the parcel would be cancelled only on our side: the answer is JSON or plain text, and an empty one is the plain success
    const payload: unknown = await response.json().catch(() => null);
    this.refuseIfErrors(
      isRecord(payload) && Array.isArray(payload.errors) ? payload.errors : [],
      "cancelParcel",
    );
  }

  /**
   * THE DAY'S CLOSE (Balázs, 2026-12-12 17:29 UTC: "mi megnyomjuk", the parcels go to the post office): every open parcel is closed,
   * and the handover list comes back as PDF, to be taken with the parcels. A close is a write: it is never called by the read-only
   * connection (`ReadOnlyCarrierClient` has no such method) nor automatically.
   */
  async closeDay(): Promise<MplDayClose> {
    const response = await this.api("/v2/mplapi/shipments/close", {
      method: "POST",
      body: { checkList: true, checkListWithPrice: true, singleFile: true },
    });
    if (!response.ok) throw this.failure(response, "closeDay");
    const payload: unknown = await response.json().catch(() => null);
    if (!Array.isArray(payload))
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "closeDay: not a list",
      );
    const manifests: Buffer[] = [];
    const parcels: MplDayClose["parcels"] = [];
    const errors: unknown[] = [];
    for (const item of payload.filter(isRecord)) {
      if (Array.isArray(item.errors)) errors.push(...item.errors);
      if (typeof item.manifest === "string") {
        const pdf = Buffer.from(item.manifest, "base64");
        if (!isPdf(pdf))
          throw new CarrierError(
            "UNEXPECTED_RESPONSE",
            "mpl",
            "closeDay: a manifest is no PDF",
          );
        manifests.push(pdf);
      }
      for (const row of Array.isArray(item.trackingNrPrices)
        ? item.trackingNrPrices.filter(isRecord)
        : []) {
        if (typeof row.trackingNumber !== "string") continue;
        const price = Number(row.price);
        parcels.push({
          trackingNumber: shipmentNumberOf(row.trackingNumber),
          price: Number.isFinite(price) ? price : null,
        });
      }
    }
    // nothing closed is a refusal; a part closed must still give its handover list, so the errors are counted beside it
    if (!manifests.length && !parcels.length) {
      const nothing = errors
        .filter(isRecord)
        .find((e) => String(e.code) === NOTHING_TO_CLOSE);
      if (nothing)
        throw new MplNothingToCloseError(mplLastClose(nothing.parameter));
      this.refuseIfErrors(errors, "closeDay");
    } else if (errors.length)
      this.logger.warn(`mpl closeDay in part: ${errorSummary(errors)}`);
    return { manifests, parcels, refused: errors.length };
  }
}
