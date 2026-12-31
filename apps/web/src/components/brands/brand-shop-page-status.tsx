"use client";

import { useEffect, useRef, useState } from "react";
import type { BrandDetail, BrandShopPage } from "@acropora/types";

import { brandsApi } from "@/lib/api/brands";

const ASK_AGAIN_MS = 2_000;
const ASK_AT_MOST = 15;

const time = (iso: string) => new Date(iso).toLocaleString("hu-HU");

/** `late`: we have asked for half a minute and it is still on its way. */
export function brandShopPageSentence(
  page: BrandShopPage,
  late = false,
): string | null {
  switch (page.state) {
    case "off":
      return null;
    case "archived":
      return "Archivált márka: az oldala lekerül a webshopból.";
    case "no-product":
      return "A webshopban még nincs oldala: ennek a márkának nincs olyan terméke, ami a webshopba megy.";
    case "waiting":
      return late
        ? "A mentés megvan, de a webshopba még nem ment ki. A rendszer magától újra próbálja, nem kell újra menteni."
        : "A mentés megvan, a webshop oldala most frissül.";
    case "failed":
      return `A mentés megvan, de a webshopba még nem ment ki (utolsó próba: ${time(page.failedAt)}). A rendszer magától újra próbálja, nem kell újra menteni.`;
    case "carried":
      return `A webshopban a mentett változat látszik${page.carriedAt ? ` (kiment: ${time(page.carriedAt)})` : ""}.`;
  }
}

/**
 * WHERE THE BRAND'S PAGE IN THE WEBSHOP STANDS (card 5f75af52). The save sends the page out by itself, a moment after the answer, so while it is on its
 * way the line asks again, for half a minute. Only the line changes: what is being typed on the page is not touched, and an answer about another saved
 * version (somebody else's save) is left out.
 */
export function BrandShopPageStatus({
  brand,
  token,
}: {
  brand: BrandDetail;
  token: string;
}) {
  const [asked, setAsked] = useState<{
    version: string;
    page: BrandShopPage;
    times: number;
  } | null>(null);
  const version = `${brand.id} ${brand.updatedAt}`;
  const mine = asked?.version === version ? asked : null;
  const page = mine?.page ?? brand.shopPage;
  const times = mine?.times ?? 0;
  const waiting = page?.state === "waiting" && times < ASK_AT_MOST;
  const current = useRef(version);
  current.current = version;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(async () => {
      const next = await brandsApi.detail(token, brand.id).catch(() => null);
      if (current.current !== version) return;
      setAsked({
        version,
        page:
          next?.shopPage && next.updatedAt === brand.updatedAt
            ? next.shopPage
            : { state: "waiting" },
        times: times + 1,
      });
    }, ASK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [waiting, times, version, token, brand.id, brand.updatedAt]);
  const sentence =
    page && brandShopPageSentence(page, page.state === "waiting" && !waiting);
  if (!sentence) return null;
  const held =
    page!.state === "failed" || (page!.state === "waiting" && !waiting);
  return (
    <p
      className={`mt-2 text-sm ${held ? "text-amber-800" : "text-dusk-500"}`}
      data-testid="brand-shop-page"
      role="status"
    >
      {sentence}
    </p>
  );
}
