import { parseBudapestTime } from "../../dashboard/budapest-day.js";
import {
  type CarrierClient,
  CarrierError,
  type CarrierErrorCode,
  type CarrierMode,
  type CreateParcelInput,
  type ParcelRef,
  type ParcelStanding,
  type TrackingEvent,
  requireSize,
} from "./carrier.types.js";

/**
 * A FOXPOST WEB API KLIENSE (FoxWeb API 1.2.14; a hivatalos OpenAPI:
 * https://webapi.foxpost.hu/v3/api-docs, a teszt-host:
 * https://webapi-test.foxpost.hu/v3/api-docs, letoltve 2026-10-05).
 *
 * A HASZNALT HIVASOK, a leiras szerint:
 *   POST   /api/parcel?isWeb=<elesben true> CreateParcelRequest[] -> CreateResponse (201)
 *   POST   /api/label/{A6}        ["<barcode>"]          -> application/pdf
 *   GET    /api/tracking/{barcode}                       -> Tracking
 *   DELETE /api/parcel/{barcode}                         -> 200 / 204
 * Hitelesites: HTTP Basic (az e-kereskedelmi kod es jelszo) ES `api-key` fejlec
 * (store/.foxpost-credentials: ecomm_kod, ecomm_jelszo, ecomm_api_kulcs).
 *
 * MERT ES KOVETKEZTETETT, kulon:
 * - A `barcode` mezonevet acrobot merte elesen, OLVASO hivassal egy mar
 *   letezo csomagra (2026-10-05, 26358): GET /api/label/info/{barcode} es
 *   GET /api/tracking/{barcode} valasza. A LETREHOZAS valaszaban a csomag
 *   elemei (`Package`) a leirasban ures objektumkent allnak; a szam kulcsat
 *   ket eles proba adta (`foxpostParcelNumber`). Ha egyik kulcson sincs szam,
 *   hangos hiba (UNEXPECTED_RESPONSE), es a naplo csak a kulcsneveket kapja meg.
 * - A tracking valasz kulcsait (clFox, traces[{statusDate, shortName,
 *   longName, status}], ...) ugyanaz a meres adta.
 */
export const FOXPOST_API_URL: Record<Exclude<CarrierMode, "stub">, string> = {
  test: "https://webapi-test.foxpost.hu",
  live: "https://webapi.foxpost.hu",
};

const REQUEST_TIMEOUT_MS = 20_000;

/** The `error` of the answer about a parcel Foxpost does not have. */
const FOXPOST_NOT_FOUND = "NOT_FOUND_PARCEL";

/**
 * `isWeb`, by Foxpost's own guide: whether the parcel shows on foxpost.hu under „Csomagjaim”; the sandbox takes only `false`. Sent as
 * false to the live system too, the first trial order's parcel existed there and the shop could not see it (2027-01-01, card 2d34bba5).
 */
const createPath = (baseUrl: string): string =>
  `/api/parcel?isWeb=${baseUrl === FOXPOST_API_URL.live}`;

export interface FoxpostApiConfig {
  baseUrl: string;
  user: string;
  password: string;
  apiKey: string;
}

/** A beallitas a kornyezetbol; hianyzo kulcsnal null (nem dobas: allapot). */
export function foxpostApiConfig(
  mode: Exclude<CarrierMode, "stub">,
  environment: NodeJS.ProcessEnv = process.env,
): FoxpostApiConfig | null {
  const user = environment.FOXPOST_API_USER?.trim();
  const password = environment.FOXPOST_API_PASSWORD?.trim();
  const apiKey = environment.FOXPOST_API_KEY?.trim();
  if (!user || !password || !apiKey) return null;
  return { baseUrl: FOXPOST_API_URL[mode], user, password, apiKey };
}

type Logger = { warn(message: string): void };

/**
 * A szolgaltato hibajabol a mi kodunk. A mezo-hiba (FieldError {field,
 * message} a leirasban) a mezo neve alapjan kap kodot; minden mas
 * REJECTED, a technikai reszlet csak naplozasra.
 */
export function foxpostFieldErrorCode(
  field: string | undefined,
): CarrierErrorCode {
  const f = (field ?? "").toLowerCase();
  if (f === "destination") return "INVALID_POINT";
  if (f === "size") return "INVALID_SIZE";
  if (f.startsWith("recipient")) return "INVALID_ADDRESS";
  return "REJECTED";
}

/**
 * A LETREHOZASI VALASZ KULCSNEVEI, ERTEK NELKUL: a valasze, es az elso
 * csomag-eleme kulcsonkent azzal, hogy URES-e vagy VAN-E erteke (`=empty`,
 * `=set`). Ha a `parcels` nem tomb vagy ures, azt mondja ki, nem talal ki
 * kulcsot.
 *
 * MIERT A JELOLES (acrobot merese, 2026-10-06 17:41, kartya 6077cda9): egy
 * ervenytelen pontra kuldott, csomagot NEM letrehozo hivas valaszaban a
 * `barcode` kulcs ott all (mellette `barcodeTof`, `clFoxId`, `uniqueBarcode`,
 * `orderId`, `sendCode` es tarsai). Az eles probanal tehat valoszinuleg URES
 * volt, es az azonosito egy masik kulcson allt. Hogy melyiken, azt a
 * kovetkezo valasz ebbol a jelolesbol egy lepesben megmondja.
 */
export function foxpostAnswerKeys(body: unknown): string {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const kind = (value: unknown) =>
    `(${value === null ? "null" : Array.isArray(value) ? "array" : typeof value})`;
  const empty = (value: unknown) =>
    value === null ||
    value === undefined ||
    (typeof value === "string" && !value.trim()) ||
    (Array.isArray(value) && value.length === 0) ||
    (isObject(value) && Object.keys(value).length === 0);
  const answer = isObject(body)
    ? Object.keys(body).join(", ") || "(none)"
    : kind(body);
  const parcels = isObject(body) ? body.parcels : undefined;
  const element = Array.isArray(parcels) ? parcels[0] : undefined;
  const parcel = !Array.isArray(parcels)
    ? parcels === undefined
      ? "(missing)"
      : kind(parcels)
    : parcels.length === 0
      ? "(empty list)"
      : !isObject(element)
        ? kind(element)
        : Object.entries(element)
            .map(([key, value]) => `${key}=${empty(value) ? "empty" : "set"}`)
            .join(", ") || "(none)";
  return `answer keys: ${answer}; parcel keys: ${parcel}`;
}

/**
 * THE PARCEL NUMBER IN THE CREATE ANSWER (card 6077cda9). The documentation describes no key, so two live creations decide:
 * on 2026-10-06 the answer had no usable `barcode`, and on 2026-12-17 the number stood under `clFoxId`, and the DELETE with that
 * number was accepted (204, the parcel was gone). `barcode` stays first, because the read-only endpoints call the number that.
 * THE 12-17 CALL WAS MADE WITH `isWeb=false`, the live system now gets true (`createPath`). NOT MEASURED: whether the answer to that one
 * has the number under the same key; the first live parcel after the change shows it, and a missing number is a loud error with the keys.
 * The label asked with the `clFoxId` value is good (first live trial order, 2027-01-01).
 */
export function foxpostParcelNumber(
  parcel: Record<string, unknown> | undefined,
): string | null {
  for (const value of [parcel?.barcode, parcel?.clFoxId])
    if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

export class FoxpostApiClient implements CarrierClient {
  readonly carrier = "foxpost" as const;

  constructor(
    private readonly config: FoxpostApiConfig | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly logger: Logger = console,
  ) {}

  private requireConfig(): FoxpostApiConfig {
    if (!this.config) throw new CarrierError("NOT_CONFIGURED", "foxpost");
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
          Authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`,
          "api-key": config.apiKey,
        },
      });
    } catch (cause) {
      const timeout = (cause as { name?: string })?.name === "AbortError";
      throw new CarrierError(
        timeout ? "TIMEOUT" : "SERVICE_UNAVAILABLE",
        "foxpost",
        String(cause),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async failure(
    response: Response,
    what: string,
  ): Promise<CarrierError> {
    const body = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      return new CarrierError(
        "NOT_CONFIGURED",
        "foxpost",
        `${what}: HTTP ${response.status}`,
      );
    }
    if (response.status >= 500) {
      return new CarrierError(
        "SERVICE_UNAVAILABLE",
        "foxpost",
        `${what}: HTTP ${response.status}`,
      );
    }
    // ApiError {timestamp, error, status}: a szoveg naplozasra megy, a feluletre nem
    return new CarrierError(
      "REJECTED",
      "foxpost",
      `${what}: HTTP ${response.status} ${body.slice(0, 300)}`,
    );
  }

  async createParcel(input: CreateParcelInput): Promise<ParcelRef> {
    requireSize("foxpost", input);
    const request: Record<string, unknown> = {
      recipientName: input.recipient.name,
      recipientPhone: input.recipient.phone,
      recipientEmail: input.recipient.email,
      refCode: input.reference,
      size: input.size,
      ...(input.codHuf ? { cod: Math.round(input.codHuf) } : {}),
      ...(input.destination.kind === "point"
        ? { destination: input.destination.pointId }
        : {
            recipientZip: input.destination.zip,
            recipientCity: input.destination.city,
            recipientAddress: input.destination.address,
            // a hazhoz szallito futarnak; a mezo 50 karakteres (teszt-API, v1.2.14)
            ...(input.courierNote
              ? {
                  deliveryNote: Array.from(input.courierNote.trim())
                    .slice(0, 50)
                    .join(""),
                }
              : {}),
          }),
    };

    const response = await this.request(
      createPath(this.requireConfig().baseUrl),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([request]),
      },
    );
    if (!response.ok) throw await this.failure(response, "createParcel");

    const body = (await response.json().catch(() => null)) as {
      valid?: boolean;
      parcels?: Record<string, unknown>[];
    } | null;
    const parcel = body?.parcels?.[0];
    const errors =
      (parcel?.errors as { field?: string; message?: string }[] | undefined) ??
      [];
    if (body?.valid === false || errors.length) {
      const first = errors[0];
      throw new CarrierError(
        foxpostFieldErrorCode(first?.field),
        "foxpost",
        `createParcel invalid: ${errors.map((e) => `${e.field}: ${e.message}`).join("; ")}`,
      );
    }
    const parcelNumber = foxpostParcelNumber(parcel);
    if (!parcelNumber) {
      /*
        A HIBA MAGA HORDOZZA A VALASZ KULCSNEVEIT (kartya 6077cda9): ha a szam
        egyik ismert kulcson sincs, a kulcs nevet csak a valasz mondhatja
        meg -- a leiras a csomag-elemet uresen adja. Kulcsnev megy, ertek
        (szemelyes adat, csomagszam) nem; a hivo a reszletet naplozza.
      */
      const keys = foxpostAnswerKeys(body);
      this.logger.warn(
        `Foxpost createParcel: no barcode in the answer; ${keys}`,
      );
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "foxpost",
        `no barcode in the create answer; ${keys}`,
      );
    }
    return { parcelNumber };
  }

  async labelPdf({ parcelNumber }: ParcelRef): Promise<Buffer> {
    const response = await this.request("/api/label/A6", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/pdf",
      },
      body: JSON.stringify([parcelNumber]),
    });
    if (!response.ok) {
      const error = await this.failure(response, "labelPdf");
      throw error.code === "REJECTED"
        ? new CarrierError("LABEL_FAILED", "foxpost", error.detail)
        : error;
    }
    const pdf = Buffer.from(await response.arrayBuffer());
    if (pdf.subarray(0, 4).toString("latin1") !== "%PDF") {
      throw new CarrierError(
        "LABEL_FAILED",
        "foxpost",
        "the label answer is not a PDF",
      );
    }
    return pdf;
  }

  async tracking({ parcelNumber }: ParcelRef): Promise<TrackingEvent[]> {
    const response = await this.request(
      `/api/tracking/${encodeURIComponent(parcelNumber)}`,
      {
        method: "GET",
      },
    );
    if (!response.ok) throw await this.failure(response, "tracking");
    const body = (await response.json().catch(() => null)) as {
      traces?: {
        statusDate?: string;
        shortName?: string;
        longName?: string;
        status?: string;
      }[];
    } | null;
    return (body?.traces ?? []).map((trace) => ({
      status: trace.status ?? "",
      statusText: trace.longName || trace.shortName || trace.status || "",
      // Foxpost writes its own local time without a zone (card d5dbd4d0)
      at: trace.statusDate ? parseBudapestTime(trace.statusDate) : null,
    }));
  }

  /**
   * At least one CREATE is needed to call it untouched: an answer without the event list, or an empty one, decides nothing. That a made
   * and labelled parcel has CREATE alone, and that a deleted one is answered with NOT_FOUND_PARCEL, was measured live (2027-01-01).
   */
  async standing({ parcelNumber }: ParcelRef): Promise<ParcelStanding> {
    const response = await this.request(
      `/api/tracking/${encodeURIComponent(parcelNumber)}`,
      { method: "GET" },
    );
    if (!response.ok) {
      const answer = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: unknown } | null;
      if (response.status < 500 && answer?.error === FOXPOST_NOT_FOUND)
        return { at: "gone", said: FOXPOST_NOT_FOUND };
      throw await this.failure(response, "standing");
    }
    const body = (await response.json().catch(() => null)) as {
      traces?: unknown;
    } | null;
    if (!Array.isArray(body?.traces))
      throw new CarrierError(
        "UNEXPECTED_RESPONSE",
        "foxpost",
        "standing: no traces",
      );
    const codes = body.traces.map((trace) =>
      String((trace as { status?: unknown } | null)?.status ?? "?"),
    );
    return {
      at: !codes.length
        ? "unknown"
        : codes.every((code) => code === "CREATE")
          ? "untouched"
          : "moved",
      said: `tracking: ${codes.join(", ") || "empty"}`,
    };
  }

  async cancelParcel({ parcelNumber }: ParcelRef): Promise<void> {
    const response = await this.request(
      `/api/parcel/${encodeURIComponent(parcelNumber)}`,
      {
        method: "DELETE",
      },
    );
    if (!response.ok) throw await this.failure(response, "cancelParcel");
  }
}
