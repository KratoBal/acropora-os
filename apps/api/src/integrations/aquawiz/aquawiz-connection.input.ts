import {
  AquaWizConnectionError,
  type NormalizedAquaWizUpdate,
} from "./aquawiz-connection.types.js";

const KEYS = ["username", "password", "serialNumber", "aquariumId"] as const;
// The serial number goes into the path of the manufacturer's endpoint, so the alphabet is closed (no slash, dot, space or percent).
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const USERNAME_MAX = 200;
const PASSWORD_MAX = 256;
const AQUARIUM_ID_MAX = 64;

function invalid(): never {
  throw new AquaWizConnectionError("AQUAWIZ_CONNECTION_INPUT_INVALID");
}

/**
 * Validates the partial update of the AquaWiz connection. A key that is absent stays untouched; an empty `password` also means "keep the
 * stored one" (the settings page never has the old password to send back), so it is dropped here and the service sees no password at all.
 */
export function normalizeAquaWizUpdate(
  value: unknown,
): NormalizedAquaWizUpdate {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (!(KEYS as readonly string[]).includes(key)) invalid();

  const normalized: NormalizedAquaWizUpdate = {};

  if (input.username !== undefined) {
    if (typeof input.username !== "string") invalid();
    const username = input.username.trim();
    if (!username || username.length > USERNAME_MAX) invalid();
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(username)) invalid();
    normalized.username = username;
  }

  if (input.password !== undefined) {
    if (typeof input.password !== "string") invalid();
    if (input.password.length > PASSWORD_MAX) invalid();
    if (input.password !== "") normalized.password = input.password;
  }

  if (input.serialNumber !== undefined) {
    if (typeof input.serialNumber !== "string") invalid();
    const serialNumber = input.serialNumber.trim();
    if (!SERIAL_PATTERN.test(serialNumber)) invalid();
    normalized.serialNumber = serialNumber;
  }

  if (input.aquariumId !== undefined) {
    if (input.aquariumId === null) normalized.aquariumId = null;
    else {
      if (typeof input.aquariumId !== "string") invalid();
      const aquariumId = input.aquariumId.trim();
      if (!aquariumId || aquariumId.length > AQUARIUM_ID_MAX) invalid();
      normalized.aquariumId = aquariumId;
    }
  }

  return normalized;
}
