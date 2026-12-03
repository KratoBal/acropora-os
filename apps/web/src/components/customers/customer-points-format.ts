import { formatNumber } from "@acropora/types";

/** A pontszám a közös számformával ("12 345 pont"). */
export const formatPoints = (balance: number): string =>
  `${formatNumber(balance, 0)} pont`;

/** Az olvasás ideje Budapest szerint. */
export const formatReadAt = (iso: string): string =>
  new Intl.DateTimeFormat("hu-HU", {
    timeZone: "Europe/Budapest",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
