"use client";

import { PilotBadge } from "@acropora/ui";
import {
  BILLING_DOCUMENT_STATUS_LABELS,
  BILLING_EMAIL_STATUS_LABELS,
  type BillingDocumentStatus as Status,
  type BillingEmailStatus,
} from "@acropora/types";

const STATUS_VARIANT: Record<Status, "grey" | "amber" | "success" | "danger"> =
  {
    DRAFT: "grey",
    ISSUING: "amber",
    ISSUED: "success",
    ISSUE_FAILED: "danger",
  };

/**
 * A BIZONYLAT ÁLLAPOTA ÉS, KÜLÖN SORBAN, A KIKÜLDÉSÉ (brief 4. és 20. pont). A
 * kettő nem keveredik: egy kiállított számla, amelynek a levele elbukott,
 * "Kiállítva" marad, és alatta áll, hogy a kiküldés sikertelen. A kiküldés
 * sora csak akkor látszik, ha van mondanivalója (küldés alatt, elküldve,
 * sikertelen); a "nem szükséges" és a "kiküldésre vár" a lista zaja lenne.
 */
export function BillingDocumentStatus({
  status,
  emailStatus,
  emailSentAt = null,
  emailUnanswered = false,
}: {
  status: Status;
  emailStatus: BillingEmailStatus | null;
  /** A legutóbbi sikeres kiküldés ideje (kártya ac1ac9b8): az "Elküldve" mellé, hogy látsszon, mikor. */
  emailSentAt?: string | null;
  /** The FAILED comes from a send with no answer: the letter may have arrived. */
  emailUnanswered?: boolean;
}) {
  const showEmail =
    emailStatus === "SENDING" ||
    emailStatus === "SENT" ||
    emailStatus === "FAILED";
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <PilotBadge variant={STATUS_VARIANT[status]}>
        {BILLING_DOCUMENT_STATUS_LABELS[status]}
      </PilotBadge>
      {showEmail && emailStatus ? (
        <span
          className={`text-xs ${
            emailStatus === "FAILED"
              ? "font-medium text-pilot-red-700"
              : "text-pilot-blue-700"
          }`}
        >
          {emailUnanswered
            ? "Nem tudni, kiment-e"
            : BILLING_EMAIL_STATUS_LABELS[emailStatus]}
          {emailStatus === "SENT" && emailSentAt
            ? ` ${new Date(emailSentAt).toLocaleString("hu-HU", {
                timeZone: "Europe/Budapest",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })}`
            : null}
        </span>
      ) : null}
    </span>
  );
}
