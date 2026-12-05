"use client";

import { Alert, PAGE_GUTTER_X, PageHeader, Skeleton } from "@acropora/ui";
import {
  hasPermission,
  PARTNER_DOCUMENT_ROLES,
  PERMISSIONS,
  type CustomerDetail,
  type PartnerDocumentRole,
} from "@acropora/types";
import { useEffect, useMemo, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  OwnedDocumentsCard,
  type OwnedDocumentsApi,
} from "@/components/documents/owned-documents-card";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { customersApi } from "@/lib/api/customers";
import { PARTNER_DOCUMENT_ROLE_LABEL } from "../customer-document-labels";

/** The partner's document roles, as the upload offers them, in the order of the shared list; the first is the default. */
const PARTNER_DOCUMENT_ROLE_OPTIONS = PARTNER_DOCUMENT_ROLES.map((value) => ({
  value,
  label: PARTNER_DOCUMENT_ROLE_LABEL[value],
}));

/**
 * THE PARTNER'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the partner slice): the contract and other files of one customer row, on a page of
 * their own, at `/vevok/[customerId]/dokumentumok`.
 *
 * WHY A PAGE AND NOT A CARD ON THE CUSTOMER PAGE: the customer page is an older, non-pilot screen, and the repo's guard
 * (`no-dusk-twin-in-pilot.test.ts`) keeps the two styles apart: a pilot card inside it would make it a mixed file, and the lists of mixed files can only shrink.
 * The shared `OwnedDocumentsCard` is pilot, so it gets a pilot page, and the customer page carries one link to it.
 *
 * A customer row that only MIRRORS a supplier's profile (`partnerMirror`) shows its documents read-only: the API takes no new upload on it, and the
 * real record is the supplier's page.
 */
export function PilotCustomerDocumentsPage({
  customerId,
}: {
  customerId: string;
}) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CUSTOMERS_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CUSTOMERS_MANAGE),
  );
  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    const controller = new AbortController();
    customersApi
      .detail(token, customerId, controller.signal)
      .then((detail) => {
        setCustomer(detail);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error ? cause.message : "A partner nem tölthető be.",
        );
      });
    return () => controller.abort();
  }, [canView, token, customerId]);

  // memoised, because the card reloads when its api changes
  const documentsApi = useMemo<OwnedDocumentsApi<PartnerDocumentRole>>(
    () => ({
      list: (signal) => customersApi.documents(token, customerId, signal),
      upload: (role, files) =>
        customersApi.uploadDocuments(token, customerId, role, files),
      download: (id) => customersApi.downloadDocument(token, customerId, id),
      thumbnail: (id) =>
        customersApi.downloadDocumentThumbnail(token, customerId, id),
      setCaption: (id, caption) =>
        customersApi.setDocumentCaption(token, customerId, id, caption),
      remove: (id) => customersApi.deleteDocument(token, customerId, id),
    }),
    [token, customerId],
  );

  if (!canView)
    return (
      <PilotThemeRoot>
        <Alert
          variant="danger"
          title="Nincs jogosultságod a partner dokumentumaihoz"
          description="A partnerek megtekintéséhez customers.view szükséges."
        />
      </PilotThemeRoot>
    );

  const mirror = customer?.partnerMirror === true;
  const name = customer
    ? (customer.companyName ?? customer.displayName)
    : "Partner";

  return (
    <PilotThemeRoot bleed>
      <div className="flex min-h-full flex-col">
        <div className={`${PAGE_GUTTER_X} pt-6`}>
          <PilotBackLink href={`/vevok/${encodeURIComponent(customerId)}`}>
            Vissza a partner adatlapjára
          </PilotBackLink>
          <PageHeader
            eyebrow="Partnerek"
            title={name}
            description="Szerződések és más dokumentumok."
          />
        </div>
        <div className={`flex flex-1 flex-col gap-4 ${PAGE_GUTTER_X} py-6`}>
          {error ? (
            <Alert
              variant="danger"
              title="A partner nem tölthető be"
              description={error}
            />
          ) : null}
          {mirror ? (
            <Alert
              variant="info"
              title="Szállítói profil tükör-sora"
              description="Új dokumentum a partner (szállítói) lapján vehető fel; itt a már meglévők láthatók."
            />
          ) : null}
          {customer || error ? (
            <OwnedDocumentsCard
              api={documentsApi}
              roles={PARTNER_DOCUMENT_ROLE_OPTIONS}
              canManage={canManage && !mirror}
              ownerLabel="a partnerről"
              emptyText="Ehhez a partnerhez még nincs szerződés vagy más dokumentum."
            />
          ) : (
            <Skeleton className="h-48" />
          )}
        </div>
      </div>
    </PilotThemeRoot>
  );
}
