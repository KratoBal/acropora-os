/**
 * WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (t-20261230-webshop-fiok-torles-os). A törlést a webshop végzi
 * (`POST /admin/customers/:id/delete-account`), ugyanazt, mint a vevő saját gombja; az OS kérdez, megerősíttet, és megjegyzi, ki tette.
 */
export type WebshopAccountToDelete = {
  id: string;
  email: string;
  name: string | null;
  /** hamis: egy vendég rendelés adata, nem fiók; itt nem törölhető */
  hasAccount: boolean;
  /** a régi webáruházban tiltott vevő: a jel a fiókkal együtt elvész */
  blocked: boolean;
  /** a megszűnő pontok; null: most nem olvasható */
  points: number | null;
};

/** Mi lett a vevő levelével; a bolt szavai, plusz `other` arra, amit ez a változat nem ismer. */
export const WEBSHOP_DELETION_MAILS = [
  "sent",
  "queued",
  "live_account",
  "address_gone",
  "address_not_known",
  "other",
] as const;
export type WebshopDeletionMail = (typeof WEBSHOP_DELETION_MAILS)[number];

export type WebshopAccountDeletion = {
  /** a törlés korábban elkezdődött, ez a hívás fejezte be */
  repeated: boolean;
  pointsForfeited: number;
  newsletterLeft: boolean;
  mail: WebshopDeletionMail;
};

export type WebshopAccountDeletionInput = {
  /** a fiók e-mail-címe, ahogy a munkatárs beírta: a bolt összeveti a tárolttal */
  email: string;
  /** a kérés a fiók saját címéről jött, vagy az arra küldött kérdésre igen volt a válasz */
  askedByOwner: true;
};

export type WebshopAccountDeletionParse =
  | { ok: true; value: WebshopAccountDeletionInput }
  | { ok: false; errors: Record<string, string> };

export const isWebshopCustomerId = (id: unknown): id is string =>
  typeof id === "string" && /^cus_[0-9A-Z]{8,64}$/.test(id);

/** Ugyanaz a szabály az űrlapon és az API-ban. */
export function parseWebshopAccountDeletionInput(
  raw: unknown,
): WebshopAccountDeletionParse {
  const input = (raw ?? {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const email = typeof input.email === "string" ? input.email.trim() : "";
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 320)
    errors.email = "Írd be a fiók e-mail-címét.";
  if (input.askedByOwner !== true)
    errors.askedByOwner =
      "Csak a fiók saját e-mail-címéről jött kérésre törölhetsz.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { email, askedByOwner: true } };
}
