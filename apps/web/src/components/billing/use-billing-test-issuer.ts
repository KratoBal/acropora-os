"use client";

import { useEffect, useState } from "react";

import { billingDocumentsApi } from "@/lib/api/billing-documents";

/**
 * TESZT-SZERVER-E (barracuda 76010, acrobot 76012): a kiállítás megerősítő ablaka ezt az összegzőtől függetlenül kérdezi meg, hogy a
 * TESZT-jelzés akkor is látszódjon, ha az összegző elutasít (eltérés, több partner, NAV). Ha a kérdés nem megy át (nincs jog, hálózat),
 * `false`: ilyenkor az összegző jelzése marad az egyetlen forrás, mint eddig.
 */
export function useBillingTestIssuer(token: string, open: boolean): boolean {
  const [testIssuer, setTestIssuer] = useState(false);
  useEffect(() => {
    // not on the token: the production session is a cookie, its token is empty (card 6f8e6f23)
    if (!open) return;
    let live = true;
    Promise.resolve()
      .then(() => billingDocumentsApi.issueMode(token))
      .then((mode) => {
        if (live) setTestIssuer(mode?.testIssuer === true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, token]);
  return testIssuer;
}
