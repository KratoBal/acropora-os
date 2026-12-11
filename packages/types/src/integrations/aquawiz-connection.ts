/** What the AquaWiz settings page may read. The password is never part of it: only whether one is stored. */
export interface AquaWizConnectionView {
  username: string | null;
  serialNumber: string | null;
  aquariumId: string | null;
  /** True when an encrypted password is stored. */
  passwordSet: boolean;
  modifiedAt: string | null;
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
