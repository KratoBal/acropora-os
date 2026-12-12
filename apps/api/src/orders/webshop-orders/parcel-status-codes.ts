import type {
  CarrierMode,
  TrackingEvent,
} from "../../integrations/carriers/carrier.types.js";
import {
  observedFromTally,
  orderedEvents,
  parcelErrorCode,
  tallyParcelEvents,
  type ObservedTally,
  type ParcelStatusSyncReport,
  type ParcelSyncCarrier,
} from "./webshop-parcel-status-sync.js";

/**
 * THE CARRIERS' STATUS CODES, OBSERVED ON REAL PARCELS (cards ef84489d and 17fe0cfd; acrobot 60378, 60381).
 *
 * The parcel status sync closes an order on a DELIVERED code, and which code that is is configuration
 * (`FOXPOST_DELIVERED_STATUS_CODES`, `GLS_DELIVERED_STATUS_CODES`), empty until someone has seen a real parcel
 * delivered. The OS itself makes parcels only for webshop orders, and the webshop is not live, so the sync has
 * nothing real to watch. Real parcel numbers are already in the database, from the carriers' own settlements
 * (`FoxpostSettlementLine.parcelBarcode`, `GlsInvoiceParcel.parcelNumber`): this asks the carrier's tracking for
 * the newest of them and counts the codes. It READS ONLY: tracking calls, no parcel made, nothing written.
 *
 * What leaves it is the same as the sync's observe mode, by the same rule (`observedFromTally`): codes, a short
 * description only where it repeats on several parcels, counts. No parcel number, name or address; a failure is a
 * code and a count.
 */
export const OBSERVE_DEFAULT_LIMIT = 20;
export const OBSERVE_MAX_LIMIT = 50;

/**
 * THE MODE AS THE OPERATOR SET IT, not the carrier-system class (acrobot 70256): `live-read` (the live system, tracking only: no parcel is
 * made or cancelled) used to be reported as `live`, which reads as "writes allowed". `carrierMode` still says `live` for the host; this adds
 * the read-only fact, the same word the start-up line prints.
 */
export type ObserveMode = Exclude<CarrierMode, "stub"> | "live-read";

export interface ParcelStatusCodeObservation {
  carrier: ParcelSyncCarrier;
  /** which carrier system answered: a stub never reaches here */
  mode: ObserveMode;
  /** distinct parcel numbers asked */
  asked: number;
  /** parcels the carrier answered with at least one event */
  answered: number;
  /** parcels the carrier answered with no event (for example too old) */
  empty: number;
  /** failed tracking calls, by error code */
  failed: { error: string; parcels: number }[];
  observed: ParcelStatusSyncReport["observed"];
  /** the delivered codes this observation looked for (`observeDeliveredCodes`) */
  deliveredCodes: string[];
  /** parcels that had one of them */
  deliveredParcels: number;
  /**
   * WHICH CODES FOLLOW A DELIVERY (task os-gls-zaras-legutobbi-esemeny, acrobot 70260): on the parcels that had a delivered code, every code of
   * an event after the FIRST delivered event (in time order, `orderedEvents`), counted once per parcel. Code and count only, never a text: the
   * data for the harmless-after-delivery list (`GLS_HARMLESS_AFTER_DELIVERED_CODES`) and for the return codes the latest-event rule excludes.
   */
  afterDelivered: { code: string; parcels: number }[];
  /**
   * answered parcels with an event that has no usable time (missing or unparsable): their order is unknown, so the sync never closes
   * them and they are left out of `deliveredParcels` and `afterDelivered`
   */
  noTimeParcels: number;
}

/**
 * THE DELIVERED CODES THE OBSERVER LOOKS FOR (acrobot 70260): configuration, `GLS_OBSERVE_DELIVERED_CODES` (default `05`, the code the first
 * live observation showed as "Kiszállítva") and `FOXPOST_OBSERVE_DELIVERED_CODES` (default empty, not known yet). Separate from the sync's
 * delivered list, which closes orders: observing a code changes nothing. Unset or EMPTY means the default (the env templates carry the
 * name with no value, and a copied template must not turn the count off).
 */
export const OBSERVE_DELIVERED_CODES_DEFAULT: Record<
  ParcelSyncCarrier,
  string
> = {
  gls: "05",
  foxpost: "",
  // not known yet (card 0588e52b): the first MPL parcels decide
  mpl: "",
};
export const observeDeliveredCodes = (
  env: NodeJS.ProcessEnv,
  carrier: ParcelSyncCarrier,
): ReadonlySet<string> =>
  new Set(
    (
      (carrier === "foxpost"
        ? env.FOXPOST_OBSERVE_DELIVERED_CODES
        : carrier === "mpl"
          ? env.MPL_OBSERVE_DELIVERED_CODES
          : env.GLS_OBSERVE_DELIVERED_CODES
      )?.trim() || OBSERVE_DELIVERED_CODES_DEFAULT[carrier]
    )
      .split(",")
      .map((code) => code.trim())
      .filter((code) => code !== ""),
  );

export async function observeParcelStatusCodes(
  carrier: ParcelSyncCarrier,
  mode: ObserveMode,
  parcelNumbers: readonly string[],
  tracking: (parcelNumber: string) => Promise<TrackingEvent[]>,
  delivered: ReadonlySet<string> = new Set(),
): Promise<ParcelStatusCodeObservation> {
  const distinct = [
    ...new Set(parcelNumbers.map((n) => n.trim()).filter((n) => n !== "")),
  ];
  const seen: ObservedTally = new Map();
  const failed = new Map<string, number>();
  let answered = 0;
  let empty = 0;
  let deliveredParcels = 0;
  let noTimeParcels = 0;
  const after = new Map<string, number>();
  // one after another: a few dozen read calls, and no burst at the carrier
  for (const parcelNumber of distinct) {
    try {
      const events = await tracking(parcelNumber);
      if (events.length === 0) {
        empty += 1;
        continue;
      }
      answered += 1;
      tallyParcelEvents(seen, events);
      const ordered = orderedEvents(events);
      if (!ordered) {
        noTimeParcels += 1;
        continue;
      }
      const first = ordered.findIndex((event) => delivered.has(event.status));
      if (first >= 0) {
        deliveredParcels += 1;
        for (const code of new Set(
          ordered.slice(first + 1).map((event) => event.status),
        ))
          after.set(code, (after.get(code) ?? 0) + 1);
      }
    } catch (error) {
      const code = parcelErrorCode(error);
      failed.set(code, (failed.get(code) ?? 0) + 1);
    }
  }
  return {
    carrier,
    mode,
    asked: distinct.length,
    answered,
    empty,
    failed: [...failed]
      .map(([error, parcels]) => ({ error, parcels }))
      .sort((a, b) => b.parcels - a.parcels || a.error.localeCompare(b.error)),
    observed: observedFromTally(seen),
    deliveredCodes: [...delivered],
    deliveredParcels,
    noTimeParcels,
    afterDelivered: [...after]
      .map(([code, parcels]) => ({ code, parcels }))
      .sort((a, b) => b.parcels - a.parcels || a.code.localeCompare(b.code)),
  };
}

const OBSERVE_LABEL: Record<ParcelSyncCarrier, string> = {
  gls: "GLS",
  foxpost: "Foxpost",
  mpl: "MPL",
};

/**
 * The observation as ONE log text (the server's own schedule, `parcel-status-observe.scheduler.ts`): the counts that say what was asked
 * and what came back, then the OBSERVE MODE line in the sync's own wording (codes, a short description only where it repeats on several
 * parcels, how many parcels). No parcel number, order identifier, name or address; a failed call is its error code and a count.
 */
export function describeObservation(
  observation: ParcelStatusCodeObservation,
): string {
  const label = OBSERVE_LABEL[observation.carrier];
  const failed = observation.failed
    .map((f) => `${f.error} (${f.parcels})`)
    .join(", ");
  const lines = [
    `${label} status observe: ${observation.asked} settled parcels asked, ${observation.answered} answered, ${observation.empty} without events${failed ? `, failed: ${failed}` : ""}.`,
  ];
  if (observation.observed.length > 0)
    lines.push(
      `OBSERVE MODE: no order was moved, nothing was written. Statuses seen: ` +
        observation.observed
          .map(
            (o) =>
              `${o.code}${o.description ? ` "${o.description}"` : ""} (${o.parcels})`,
          )
          .join("; ") +
        ".",
    );
  return lines.join("\n");
}
