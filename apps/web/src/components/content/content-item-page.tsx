"use client";

import { PageHeader } from "@acropora/ui";
import Link from "next/link";

import { ContentDetailPanel } from "./content-detail-panel";

/**
 * EGY TARTALMI TÉTEL OLDALA (S2b): a naptár bejegyzései ide mutatnak (`/tartalom/<azonosító>`), és eddig itt nem volt oldal. A részletet a már meglévő
 * panel adja (szöveg, beszélgetés, napló, javaslatok); itt a Facebook-poszt párosítás is megjelenik, ahol a döntés vár.
 */
export function ContentItemPage({ contentId }: { contentId: string }) {
  return (
    <div className="space-y-6">
      <PageHeader title="Tartalmi tétel" description="A tétel részletei." />
      <p className="text-sm">
        <Link href="/tartalom" className="underline underline-offset-2">
          Vissza a tartalomhoz
        </Link>
      </p>
      <ContentDetailPanel id={contentId} />
    </div>
  );
}
