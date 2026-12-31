import { IcpReadError } from "../icp-lab-adapter.js";

/** `DD.MM.YYYY` in the line that starts with the label, as `YYYY-MM-DD`: how both of Oceamo's reports print their days. */
export function oceamoDay(lines: readonly string[], label: RegExp): string {
  const line = lines.find((l) => label.test(l)) ?? "";
  const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(line);
  if (!m) throw new IcpReadError("DATE_UNREADABLE");
  const [, day, month, year] = m as unknown as [string, string, string, string];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  )
    throw new IcpReadError("DATE_UNREADABLE");
  return `${year}-${month}-${day}`;
}
