/** One aquarium the AquaWiz import may write to: an INTERNAL one (no ReefClub owner), nothing of a customer's. */
export interface AquaWizTargetAquarium {
  id: string;
  aquariumNumber: string;
  name: string;
}

/**
 * The server's encryption key for the AquaWiz password (card bcd5481e): `CONFIGURED`, `NOT_CONFIGURED` (the active version or its key is
 * not set) or `INVALID` (set, but not a 32 byte base64 key of a known version). Only the state: never the key or a part of it.
 */
export type AquaWizCredentialKeyState =
  "CONFIGURED" | "NOT_CONFIGURED" | "INVALID";

/** What the AquaWiz settings page may read. The password is never part of it: only whether one is stored. */
export interface AquaWizConnectionView {
  username: string | null;
  serialNumber: string | null;
  aquariumId: string | null;
  /** True when an encrypted password is stored. */
  passwordSet: boolean;
  modifiedAt: string | null;
  /** Whether a password can be stored now: without the key a save fails, so the page says why and holds the button. */
  credentialKey: AquaWizCredentialKeyState;
}

/**
 * The partial update of the AquaWiz connection. A key that is absent is left as it is; `aquariumId: null` clears the mapping. An absent
 * or empty `password` keeps the stored one (the page never has the old password to send back).
 */
export interface AquaWizConnectionUpdateInput {
  username?: string;
  password?: string;
  serialNumber?: string;
  aquariumId?: string | null;
}

/** What one run of the hourly import came to; the reasons there is no row are told apart so a monitor (and the settings page) can say why. */
export type AquaWizSyncOutcome =
  | "WRITTEN"
  | "ALREADY_PRESENT"
  | "NO_COMPLETE_READING"
  | "STALE_READING"
  | "VALUE_IMPLAUSIBLE"
  | "NOT_CONFIGURED"
  | "FAILED"
  | "SKIPPED_RUNNING";

export interface AquaWizSyncRunView {
  at: string;
  outcome: AquaWizSyncOutcome;
  /** A closed code, never a message. */
  code: string | null;
  /** The controller's own time of the reading that was written or found. */
  measuredAt: string | null;
  consecutiveProblems: number;
}

/** `GET /integrations/aquawiz/sync`: the import's switch (set on the server, not on the page) and the last real run. */
export interface AquaWizSyncStatusView {
  enabled: boolean;
  intervalMinutes: number;
  description: string;
  /** When the server process started: the counters below count from here (they live in memory). */
  startedAt: string;
  lastRun: AquaWizSyncRunView | null;
  /** The time of the last run that wrote a row or found it already there. */
  lastSuccessAt: string | null;
  /** Readings refused by the plausibility window since `startedAt`. */
  implausibleReadings: number;
}
