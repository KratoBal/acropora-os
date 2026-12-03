import { PilotCard, PilotCardHeader } from "@acropora/ui";
import type { QuoteDetailDto, QuoteEventDto } from "@acropora/types";

import { formatDateTimeHu } from "@/lib/format/date";

/** Az esemény neve a lapon (a modell tizenöt fajtája); ismeretlen fajta a nyers nevével jelenik meg, nem tűnik el. */
const EVENT_LABEL: Record<string, string> = {
  CREATED: "Létrehozva",
  VERSION_CREATED: "Új verzió nyitva",
  PUBLISHED: "Publikálva",
  SENT: "Kiküldve",
  SEND_FAILED: "A kiküldés nem sikerült",
  LINK_ISSUED: "Elfogadási link kiadva",
  LINK_REVOKED: "Elfogadási link visszavonva",
  LINK_OPENED: "Az elfogadási linket megnyitották",
  ACCEPTED: "Elfogadva",
  ACCEPTANCE_REVOKED: "Az elfogadás visszavonva",
  REJECTED: "Elutasítva",
  POSTPONED: "Elhalasztva",
  CANCELLED: "Visszavonva",
  HANDOFF_EXECUTED: "Projekt elindítva",
  PROFORMA_PREPARED: "Díjbekérő előkészítve",
};

/** Egy sor szövege: a név, a verzió száma ha van, és a másolat forrása a létrehozásnál. */
export function quoteEventText(
  event: QuoteEventDto,
  quote: QuoteDetailDto,
): string {
  const label = EVENT_LABEL[event.kind] ?? event.kind;
  const versionNumber =
    typeof event.payload?.versionNumber === "number"
      ? event.payload.versionNumber
      : quote.versions.find((v) => v.id === event.versionId)?.versionNumber;
  const source = event.payload?.copiedFromQuoteNumber;
  if (event.kind === "CREATED" && typeof source === "string")
    return `${label} másolatként: ${source}`;
  return versionNumber !== undefined ? `${label} (v${versionNumber})` : label;
}

/**
 * AZ ESEMÉNYEK BLOKK (Luca 2026-12-02, 672b8462): az ajánlat története, a legújabb elöl. Az adat eddig is megjött a szervertől, csak a
 * lap nem mutatta: így látszik, mikor lett publikálva, kiküldve vagy visszavonva, és hogy a másolat nem írta át a forrást.
 */
export function QuoteEventsCard({ quote }: { quote: QuoteDetailDto }) {
  if (!quote.events.length) return null;
  const newestFirst = [...quote.events].reverse();
  return (
    <PilotCard>
      <PilotCardHeader title="Események" />
      <ul data-testid="quote-events" className="divide-y divide-pilot-grey-100">
        {newestFirst.map((event) => (
          <li
            key={event.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm"
          >
            <span className="font-medium text-pilot-grey-900">
              {quoteEventText(event, quote)}
            </span>
            <span className="text-xs text-pilot-grey-500">
              {formatDateTimeHu(event.createdAt)}
              {event.actorName ? ` · ${event.actorName}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </PilotCard>
  );
}
