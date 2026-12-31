const HOUR = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Budapest",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * NIGHT IS FROM 22:00 TO 08:00 IN BUDAPEST. A phone rings then for a real alarm only: an owner's or an admin's account, a new admin or key of the
 * webshop. The rest waits for 08:00 and goes in one notice, its e-mail with it: whether somebody has been told is one mark for both.
 */
export function isNight(at: Date): boolean {
  const hour = Number(HOUR.format(at));
  return hour < 8 || hour >= 22;
}
