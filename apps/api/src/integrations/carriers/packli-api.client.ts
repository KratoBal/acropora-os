import {
  type CarrierClient,
  CarrierError,
  type CarrierErrorCode,
  type CarrierMode,
  type CreateParcelInput,
  type ParcelRef,
  type TrackingEvent,
} from "./carrier.types.js";

/**
 * MPL A PACKLIN AT (card 0588e52b, acrobot 71066-71069). The Packli API v3 (OpenAPI 3.0.3 "Packli API" 3.0.0, docs.packli.hu, read
 * through the quarantine reader on 2026-12-12; no account and no token yet, so NOTHING below is measured against the service):
 *   POST   /v3/parcels               ParcelCreateRequest      -> 201 { data: ParcelCreated }
 *   GET    /v3/labels?ids[]=<id>                              -> 200 { filename, data: base64 }
 *   GET    /v3/parcels/{id}                                   -> 200 { data: ParcelList } (status, foreign_tracking_id)
 *   DELETE /v3/parcels/{id}                                   -> 200 { success }
 * Authentication: `Authorization: Bearer <token>` (Laravel Sanctum). The documentation names only the production server; there is no
 * sandbox in it, so `test` needs its own address (PACKLI_API_TEST_URL), and without one it is NOT_CONFIGURED, never the live host.
 *
 * NOTHING IS HARD-CODED THAT THE ACCOUNT DECIDES (acrobot 71069): the three MPL services (home, Postapont, parcel locker) are Packli
 * `service_id`s that only the account shows (there is no service list endpoint in the documentation), and the HUF currency id comes
 * from `/v3/countries`; all four are configuration. A missing one stops the call with NOT_CONFIGURED.
 *
 * WHAT IS NOT DONE HERE, ON PURPOSE: the Packli "order" (POST /v3/orders {ids}) that hands the parcels over. Whether a label needs it
 * first, and what it commits, is not in the documentation; it is decided after the account is measured read-only. A label asked for
 * before that may come back as "no label" (404): that is LABEL_FAILED, said as such.
 */
export const PACKLI_LIVE_URL = "https://app.packli.hu/api";

const REQUEST_TIMEOUT_MS = 20_000;
/** the customer note's limit (ParcelCreateRequest.customer_note maxLength 50) */
const NOTE_MAX = 50;

/** Which MPL service a parcel uses: to the door, to a Postapont, or to a parcel locker. */
export type PackliServiceKind = "home" | "postapont" | "locker";

export interface PackliApiConfig {
  baseUrl: string;
  token: string;
  services: Record<PackliServiceKind, number>;
  hufCurrencyId: number;
}

const positiveInt = (value: string | undefined): number | null => {
  const text = value?.trim() ?? "";
  if (!/^[1-9]\d{0,9}$/.test(text)) return null;
  return Number(text);
};

/** The setting from the environment; null when anything is missing (a state, not a throw). */
export function packliApiConfig(
  mode: Exclude<CarrierMode, "stub">,
  environment: NodeJS.ProcessEnv = process.env,
): PackliApiConfig | null {
  const baseUrl =
    mode === "live"
      ? PACKLI_LIVE_URL
      : environment.PACKLI_API_TEST_URL?.trim() || null;
  const token = environment.PACKLI_API_TOKEN?.trim();
  const home = positiveInt(environment.PACKLI_MPL_SERVICE_ID_HOME);
  const postapont = positiveInt(environment.PACKLI_MPL_SERVICE_ID_POSTAPONT);
  const locker = positiveInt(environment.PACKLI_MPL_SERVICE_ID_LOCKER);
  const huf = positiveInt(environment.PACKLI_HUF_CURRENCY_ID);
  if (!baseUrl || !token || !home || !postapont || !locker || !huf) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    token,
    services: { home, postapont, locker },
    hufCurrencyId: huf,
  };
}

type Logger = { warn(message: string): void };

/** The Packli validation error's first field, as our code (422 `errors.<field>[]`); anything else is REJECTED. */
export function packliFieldErrorCode(
  field: string | undefined,
): CarrierErrorCode {
  const f = (field ?? "").toLowerCase();
  if (f === "place_id") return "INVALID_POINT";
  if (f === "weight" || f === "size") return "INVALID_SIZE";
  if (f.startsWith("contact_")) return "INVALID_ADDRESS";
  return "REJECTED";
}

const isPdf = (bytes: Buffer) =>
  bytes.subarray(0, 5).toString("latin1") === "%PDF-";

export class PackliApiClient implements CarrierClient {
  readonly carrier = "mpl" as const;

  constructor(
    private readonly config: PackliApiConfig | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly logger: Logger = console,
  ) {}

  private requireConfig(): PackliApiConfig {
    if (!this.config) throw new CarrierError("NOT_CONFIGURED", "mpl");
    return this.config;
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const config = this.requireConfig();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchImpl(`${config.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          Accept: "application/json",
          Authorization: `Bearer ${config.token}`,
        },
      });
    } catch (cause) {
      const timeout = (cause as { name?: string })?.name === "AbortError";
      throw new CarrierError(
        timeout ? "TIMEOUT" : "SERVICE_UNAVAILABLE",
        "mpl",
        String(cause),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** A failed answer as our code; the provider's text goes to the log only, never to the page. */
  private async failure(
    response: Response,
    what: string,
  ): Promise<CarrierError> {
    const body = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403)
      return new CarrierError(
        "NOT_CONFIGURED",
        "mpl",
        `${what}: HTTP ${response.status}`,
      );
    if (response.status >= 500)
      return new CarrierError(
        "SERVICE_UNAVAILABLE",
        "mpl",
        `${what}: HTTP ${response.status}`,
      );
    if (response.status === 422) {
      let field: string | undefined;
      try {
        field = Object.keys(
          (JSON.parse(body) as { errors?: Record<string, unknown> }).errors ??
            {},
        )[0];
      } catch {
        field = undefined;
      }
      return new CarrierError(
        packliFieldErrorCode(field),
        "mpl",
        `${what}: HTTP 422 field ${field ?? "?"}`,
      );
    }
    return new CarrierError(
      "REJECTED",
      "mpl",
      `${what}: HTTP ${response.status} ${body.slice(0, 300)}`,
    );
  }

  private parcelId(parcel: ParcelRef): string {
    const id = parcel.carrierParcelId?.trim();
    if (!id || !/^\d+$/.test(id)) throw new CarrierError("NO_PARCEL", "mpl");
    return id;
  }

  async createParcel(input: CreateParcelInput): Promise<ParcelRef> {
    const config = this.requireConfig();
    if (!input.size)
      throw new CarrierError("INVALID_SIZE", "mpl", "createParcel: no size");
    if (!input.weightKg || input.weightKg < 0.1 || input.weightKg > 40)
      throw new CarrierError(
        "INVALID_SIZE",
        "mpl",
        `createParcel: weight ${input.weightKg ?? "missing"}`,
      );
    const destination = input.destination;
    let placeAndService: Record<string, unknown>;
    if (destination.kind === "home") {
      placeAndService = {
        service_id: config.services.home,
        contact_zip: destination.zip,
        contact_city: destination.city,
        contact_address: destination.address,
      };
    } else {
      // the point is Packli's own place id (GET /v3/provider-places data[].id), an integer; its kind picks the MPL service
      const placeId = positiveInt(destination.pointId);
      if (!placeId)
        throw new CarrierError(
          "INVALID_POINT",
          "mpl",
          "createParcel: place id is not a number",
        );
      placeAndService = {
        service_id:
          destination.pointKind === "locker"
            ? config.services.locker
            : config.services.postapont,
        place_id: placeId,
      };
    }
    const note = input.courierNote?.trim()
      ? Array.from(input.courierNote.trim()).slice(0, NOTE_MAX).join("")
      : null;
    const request: Record<string, unknown> = {
      ...placeAndService,
      custom_id: input.reference,
      // the whole name in one field: splitting a Hungarian name into family and given name would be a guess
      contact_family_name: input.recipient.name,
      contact_first_name: null,
      contact_phone: input.recipient.phone,
      contact_email: input.recipient.email,
      weight: input.weightKg,
      size: input.size,
      cod: input.codHuf ? Math.round(input.codHuf) : 0,
      cod_currency_id: config.hufCurrencyId,
      insurance: 0,
      insurance_currency_id: config.hufCurrencyId,
      is_fragile: false,
      is_amorf: false,
      customer_note: note,
    };
    const response = await this.request("/v3/parcels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw await this.failure(response, "createParcel");
    const body = (await response.json().catch(() => null)) as {
      data?: { id?: unknown; foreign_tracking_id?: unknown };
    } | null;
    const id = body?.data?.id;
    if (typeof id !== "number" && typeof id !== "string") {
      this.logger.warn(
        `packli createParcel: answer keys ${body ? Object.keys(body).join(", ") : "(none)"}`,
      );
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "mpl",
        "createParcel: no data.id",
      );
    }
    const tracking = body?.data?.foreign_tracking_id;
    return {
      // the MPL number comes later (foreign_tracking_id); until then the Packli id, marked as such
      parcelNumber:
        typeof tracking === "string" && tracking.trim()
          ? tracking.trim()
          : `PACKLI-${id}`,
      carrierParcelId: String(id),
    };
  }

  async labelPdf(parcel: ParcelRef): Promise<Buffer> {
    const id = this.parcelId(parcel);
    const response = await this.request(
      `/v3/labels?ids[]=${encodeURIComponent(id)}`,
      { method: "GET" },
    );
    if (response.status === 404)
      throw new CarrierError(
        "LABEL_FAILED",
        "mpl",
        "labelPdf: no label (not handed over yet?)",
      );
    if (!response.ok) throw await this.failure(response, "labelPdf");
    const body = (await response.json().catch(() => null)) as {
      data?: unknown;
    } | null;
    const bytes =
      typeof body?.data === "string"
        ? Buffer.from(body.data, "base64")
        : Buffer.alloc(0);
    if (!isPdf(bytes))
      throw new CarrierError(
        "LABEL_FAILED",
        "mpl",
        "labelPdf: the answer is not a PDF",
      );
    return bytes;
  }

  async tracking(parcel: ParcelRef): Promise<TrackingEvent[]> {
    const id = this.parcelId(parcel);
    const response = await this.request(
      `/v3/parcels/${encodeURIComponent(id)}`,
      { method: "GET" },
    );
    if (response.status === 404) throw new CarrierError("NO_PARCEL", "mpl");
    if (!response.ok) throw await this.failure(response, "tracking");
    const body = (await response.json().catch(() => null)) as {
      data?: {
        status?: {
          status_code?: unknown;
          status_description?: unknown;
          status_date?: unknown;
        } | null;
      };
    } | null;
    const status = body?.data?.status;
    if (
      !status ||
      status.status_code === undefined ||
      status.status_code === null
    )
      return [];
    const at =
      typeof status.status_date === "string"
        ? new Date(status.status_date)
        : null;
    return [
      {
        status: String(status.status_code),
        statusText:
          typeof status.status_description === "string"
            ? status.status_description
            : "",
        at: at && !Number.isNaN(at.getTime()) ? at : null,
      },
    ];
  }

  async cancelParcel(parcel: ParcelRef): Promise<void> {
    const id = this.parcelId(parcel);
    const response = await this.request(
      `/v3/parcels/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    if (response.status === 404) throw new CarrierError("NO_PARCEL", "mpl");
    if (!response.ok) throw await this.failure(response, "cancelParcel");
    const body = (await response.json().catch(() => null)) as {
      success?: unknown;
    } | null;
    if (body?.success !== true)
      throw new CarrierError(
        "REJECTED",
        "mpl",
        "cancelParcel: success is not true",
      );
  }
}
