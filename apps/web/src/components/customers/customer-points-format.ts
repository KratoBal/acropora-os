import { formatNumber } from "@acropora/types";

/**
 * A pontszám a közös számformával ("12 345 pont"), LEFELÉ KEREKÍTVE (acrobot 65561): a UNAS törtpontot is tárol (902.7), az OS
 * pontosan tükrözi, a felület egész pontot mutat. A kerekítés lefelé megy, nem a legközelebbire: 902.7 pont 902, nem 903.
 */
export const formatPoints = (balance: number): string =>
  `${formatNumber(Math.floor(balance), 0)} pont`;

/** Az olvasás ideje Budapest szerint. */
export const formatReadAt = (iso: string): string =>
  new Intl.DateTimeFormat("hu-HU", {
    timeZone: "Europe/Budapest",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
