import {
  type CarrierClient,
  type CarrierCode,
  carrierMode,
  carrierReadOnly,
} from "./carrier.types.js";
import { FoxpostApiClient, foxpostApiConfig } from "./foxpost-api.client.js";
import { GlsApiClient, glsApiConfig } from "./gls-api.client.js";
import { MplApiClient, mplApiConfig } from "./mpl-api.client.js";
import { PackliApiClient, packliApiConfig } from "./packli-api.client.js";
import { ReadOnlyCarrierClient } from "./read-only-carrier.client.js";
import { StubCarrierClient } from "./stub-carrier.client.js";

/**
 * MPL: WHICH CONNECTION (card 0588e52b; acrobot 71135: the Packli code stays, a switch decides). `MPL_CARRIER_SOURCE=posta` is the
 * Magyar Posta's own MPL API, under `MPL_API_MODE`; anything else (unset too) keeps Packli under `PACKLI_API_MODE`.
 */
export const mplCarrierSource = (
  environment: NodeJS.ProcessEnv = process.env,
): "posta" | "packli" =>
  environment.MPL_CARRIER_SOURCE?.trim() === "posta" ? "posta" : "packli";

/**
 * A KAPCSOLO (nautilus 26359): `FOXPOST_API_MODE`, `GLS_API_MODE` es (MPL, a Packlin at, kartya 0588e52b) `PACKLI_API_MODE`, ertekuk
 * `stub` | `test` | `live` | `live-read` (az eles rendszer csak olvasva, kartya 6ae05968). Minden mas ertek, a hiany is, az alszolgaltato:
 * a valodi szolgaltatohoz csak kifejezett beallitas visz. Beallitott mod, de
 * hianyzo hozzaferes eseten a kliens NOT_CONFIGURED hibaval all meg az elso
 * hivasnal, nem esik vissza csendben az alszolgaltatora.
 */
export function carrierClientFor(
  carrier: CarrierCode,
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): CarrierClient {
  // literal reads, so the env-template coverage spec sees every name
  const posta = carrier === "mpl" && mplCarrierSource(environment) === "posta";
  const setting =
    carrier === "foxpost"
      ? environment.FOXPOST_API_MODE
      : posta
        ? environment.MPL_API_MODE
        : carrier === "mpl"
          ? environment.PACKLI_API_MODE
          : environment.GLS_API_MODE;
  const mode = carrierMode(setting);
  if (mode === "stub") return new StubCarrierClient(carrier);
  const client =
    carrier === "foxpost"
      ? new FoxpostApiClient(foxpostApiConfig(mode, environment), fetchImpl)
      : posta
        ? new MplApiClient(mplApiConfig(mode, environment), fetchImpl)
        : carrier === "mpl"
          ? new PackliApiClient(packliApiConfig(mode, environment), fetchImpl)
          : new GlsApiClient(glsApiConfig(mode, environment), fetchImpl);
  // `live-read` (card 6ae05968): the live system for the tracking, never a shipment created or cancelled
  return carrierReadOnly(setting) ? new ReadOnlyCarrierClient(client) : client;
}
