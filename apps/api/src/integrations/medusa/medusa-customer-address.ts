import type { MedusaCustomerDetail } from "./medusa-admin.client.js";

/** The shop's mark for an address its owner has confirmed: the address itself, lower-case (written by the shop's server alone). */
const CONFIRMED_ADDRESS_KEY = "acropora_verified_email";
/** The shop's customer import: whose record it is, as the import found out (`imported`, or an existing account it checked). */
const IMPORT_IDENTITY_KEY = "unas_identity";
const IMPORT_IDENTITIES: readonly unknown[] = ["imported", "verified"];

/**
 * WHETHER THE SHOP HAS SEEN THAT THE ACCOUNT'S ADDRESS BELONGS TO WHOEVER HOLDS THE ACCOUNT (task kartya-kotes-megerositett). An
 * account is opened by typing an address, so the address alone says nothing about the person. What says something:
 *
 *   the shop's own mark, while it names the CURRENT address (a later change makes it stale by itself);
 *   a customer brought over from the old shop: that address comes from our own records.
 *
 * Both are read from the customer's metadata, where a client cannot write them. Anything else, a missing metadata included, is no.
 */
export function hasConfirmedAddress(
  customer: Pick<MedusaCustomerDetail, "email" | "metadata">,
): boolean {
  const metadata = customer.metadata ?? {};
  if (IMPORT_IDENTITIES.includes(metadata[IMPORT_IDENTITY_KEY])) return true;
  const confirmed = metadata[CONFIRMED_ADDRESS_KEY];
  return (
    typeof confirmed === "string" &&
    confirmed !== "" &&
    confirmed === customer.email.trim().toLowerCase()
  );
}
