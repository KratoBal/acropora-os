"use client";

import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
} from "@acropora/ui";
import type { QuoteDetailDto, QuoteInternalVersion } from "@acropora/types";
import { useState } from "react";

import {
  formatQuantity,
  formatQuoteDay,
  formatQuoteMoney,
  QUOTE_VERSION_STATUS,
} from "./quote-format";
import { centsToDecimal, itemLineAmounts } from "./quote-gross-price";

/**
 * THE VERSIONS INSIDE THE QUOTE (Balázs, 2026-12-15 12:15 UTC: "A verziókövetés maradjon, de az ajánlaton belül és ott lehessen kattintani
 * a különböző verziók között, hogy meg lehessen nézni az előzőt"). One button per version; the chosen one's lines, read only. The page
 * opens on the version that counts: the accepted one, else the newest published, else the draft. Editing always goes to the newest
 * (the page's Szerkesztés / Új verzió), never to an earlier one.
 */
export function defaultQuoteVersion(
  quote: Pick<QuoteDetailDto, "acceptedVersionId" | "versions">,
): QuoteInternalVersion | null {
  const byNumber = [...quote.versions].sort(
    (a, b) => b.versionNumber - a.versionNumber,
  );
  return (
    byNumber.find((v) => v.id === quote.acceptedVersionId) ??
    byNumber.find((v) => v.status === "PUBLISHED") ??
    byNumber[0] ??
    null
  );
}

/** What a version is to this quote, in a word next to its number. */
export function quoteVersionRole(
  quote: Pick<QuoteDetailDto, "acceptedVersionId">,
  version: Pick<QuoteInternalVersion, "id" | "status">,
): string {
  if (version.id === quote.acceptedVersionId) return "elfogadott";
  if (version.status === "DRAFT") return "piszkozat";
  if (version.status === "PUBLISHED") return "aktuális";
  return "korábbi";
}

export function QuoteVersionContentCard({
  quote,
  onOpenPdf,
}: {
  quote: QuoteDetailDto;
  onOpenPdf: (versionId: string) => void;
}) {
  const fallback = defaultQuoteVersion(quote);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen =
    quote.versions.find((v) => v.id === chosenId) ?? fallback ?? null;
  if (!chosen) return null;
  const newest = Math.max(...quote.versions.map((v) => v.versionNumber));
  const ordered = [...quote.versions].sort(
    (a, b) => a.versionNumber - b.versionNumber,
  );
  const itemBlocks = chosen.blocks.filter((block) => block.items.length > 0);

  return (
    <PilotCard>
      <PilotCardHeader title="Tartalom" />
      <div className="flex flex-col gap-4 p-6 pt-0">
        <div
          role="group"
          aria-label="Verziók"
          className="flex flex-wrap items-center gap-2"
        >
          {ordered.map((v) => (
            <PilotButton
              key={v.id}
              size="regular"
              variant={v.id === chosen.id ? "primary" : "secondary"}
              aria-pressed={v.id === chosen.id}
              onClick={() => setChosenId(v.id)}
            >
              {`v${v.versionNumber} · ${quoteVersionRole(quote, v)}`}
            </PilotButton>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-sm text-pilot-grey-700">
            <PilotBadge variant={QUOTE_VERSION_STATUS[chosen.status].variant}>
              {QUOTE_VERSION_STATUS[chosen.status].label}
            </PilotBadge>
            <span>érvényes: {formatQuoteDay(chosen.validUntil)}</span>
            {chosen.publishedAt ? (
              <span>publikálva: {formatQuoteDay(chosen.publishedAt)}</span>
            ) : null}
          </div>
          <PilotButton
            variant="ghost"
            // not "vN PDF": that name is the versions table's button
            aria-label={`A kiválasztott v${chosen.versionNumber} PDF-je`}
            onClick={() => onOpenPdf(chosen.id)}
          >
            {chosen.status === "DRAFT" ? "Előnézet" : "PDF"}
          </PilotButton>
        </div>

        {chosen.versionNumber < newest ? (
          <p
            role="note"
            className="rounded-md bg-pilot-grey-50 px-3 py-2 text-sm text-pilot-grey-700 ring-1 ring-pilot-grey-200"
          >
            Korábbi verzió, csak olvasható. A módosítás mindig a legújabb
            verzión megy.
          </p>
        ) : null}

        {itemBlocks.length === 0 ? (
          <p className="text-sm text-pilot-grey-600">
            Ebben a verzióban nincs tétel.
          </p>
        ) : (
          itemBlocks.map((block) => (
            // no aria-label: the heading names the block, and a label equal to an item's name would shadow that item's own field
            <section key={block.id} className="flex flex-col gap-2">
              {block.title ? (
                <h3 className="text-sm font-semibold text-pilot-grey-900">
                  {block.title}
                </h3>
              ) : null}
              <ul className="flex flex-col divide-y divide-pilot-grey-100">
                {block.items.map((item) => {
                  const line = itemLineAmounts(
                    item.quantity,
                    item.unitNetPrice,
                    item.vatRatePercent,
                  );
                  return (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm"
                    >
                      <span className="min-w-0 break-words text-pilot-grey-900">
                        {item.name}
                        {item.isOptional ? (
                          <span className="ml-2 text-xs text-pilot-grey-500">
                            opcionális
                          </span>
                        ) : null}
                      </span>
                      <span className="text-pilot-grey-700">
                        {formatQuantity(item.quantity)} {item.unit} ×{" "}
                        {formatQuoteMoney(item.unitNetPrice, chosen.currency)}
                        {line ? (
                          <span className="ml-2 font-semibold text-pilot-grey-900">
                            {formatQuoteMoney(
                              centsToDecimal(line.netCents),
                              chosen.currency,
                            )}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}

        <p className="text-sm font-semibold text-pilot-grey-900">
          Nettó összesen: {formatQuoteMoney(chosen.netTotal, chosen.currency)}
        </p>
      </div>
    </PilotCard>
  );
}
