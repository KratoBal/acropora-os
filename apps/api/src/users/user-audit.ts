/**
 * MI KERUL AZ AUDITNAPLOBA EGY FELHASZNALO-MODOSITASNAL.
 *
 * === MIERT KULON, TISZTA FUGGVENY ===
 *
 * A repository a Prisma klienst importalja, tehat barmi, ami ott all, csak elo
 * adatbazissal merheto -- es a felhasznaloi modositas naplozasa NEM
 * adatbazis-kerdes, hanem dontes: mit ir le a nyom, es mit hagy ki.
 *
 * === A KET ALAK, ES MIERT NEM UGYANAZ ===
 *
 * Minden mezot a NEVEVEL naplozunk (`changedFields`), es egy becenevnel ez
 * eleg: az erteke nem ad jogot senkinek.
 *
 * A `customerId` MAS FAJTA. Abbol szamolja a `partnerScopeOf`, hogy az illeto
 * mit lat: aki kap egy vevot, az annak a vevonek a sorait latja es csak azokat;
 * aki elveszti, az BELSOSSE valik es MINDENT lat. Egy "customerId megvaltozott"
 * bejegyzes epp arra a kerdesre nem valaszol, amiert az auditnaplot kinyitjak:
 * MELYIK vevorol MELYIKRE, es kulonosen azt, hogy a kotes MEGSZUNT-e.
 *
 * A `role` UGYANEZ A FAJTA, es 2026-12-31 ota ugyanigy all a nyomban, ha
 * tenyleg megvaltozott: abbol derul ki, hogy tobb jogot ad-e, mint az elozo
 * (`account-changes/account-change-notice.ts`).
 */

import type { UserRole } from "@acropora/types";

/**
 * `type`, ES NEM `interface` -- ES EZ NEM STILUS.
 *
 * A napló mezoje a Prisma `JsonObject` tipusat varja, aminek INDEX-SZIGNATURAJA
 * van. A TypeScript egy `type` alias objektum-alakjahoz ad implicit
 * index-szignaturat, egy `interface`-hez NEM (az utolag bovithetо, tehat a
 * fordito nem tudja garantalni, hogy minden kulcsa JSON marad).
 *
 * A kezenfekvo megoldas egy `as Prisma.JsonObject` kaszt lett volna. Az
 * ugyanazt a kenyelmet adja, es ugyanazt veszi el: a fordito tobbe nem
 * mondana meg, ha a naplo alakja elcsuszik attol, amit a Prisma elfogad.
 */
export type UserAuditMetadata = {
  changedFields: string[];
  customerId?: { from: string | null; to: string | null };
  /** only when it really changed: the admins are told about a role that gives more */
  role?: { from: UserRole; to: UserRole };
  email?: { from: string; to: string };
  /** an owner's or an admin's role or address changed: where the person is written to about it, the address before */
  adminEmail?: string;
};

/** Who is told about the changes of accounts (`account-changes/`). */
export const isAdminRole = (role: UserRole): boolean =>
  role === "OWNER" || role === "ADMIN";

/**
 * A NAPLO-BEJEGYZES EGY MODOSITASHOZ.
 *
 * A `changedFields` a beerkezett mezok neve, az `expectedUpdatedAt` NELKUL: az
 * a versenyhelyzet-vedelem parametere, nem valtoztatott mezo. Ha bekerulne,
 * MINDEN modositas ugy nezne ki, mintha valtoztatott volna rajta valamit.
 *
 * A `customerId` elotti-utani erteke CSAK akkor kerul be, ha a hivo egyaltalan
 * KULDTE a mezot. Enelkul minden modositas azt allitana, hogy a kotes
 * "valtozott null-rol null-ra" -- egy nyom, ami minden soron ott van, ugyanannyit
 * mond, mint a semmi.
 */
export function userAuditMetadata(input: {
  fields: Record<string, unknown>;
  before: { customerId: string | null; role: UserRole; email: string };
  after: { customerId: string | null; role: UserRole; email: string };
}): UserAuditMetadata {
  const changedFields = Object.keys(input.fields).filter(
    (key) => key !== "expectedUpdatedAt",
  );
  const roleChanged = input.before.role !== input.after.role;
  const emailChanged = input.before.email !== input.after.email;
  return {
    changedFields,
    ...(input.fields.customerId !== undefined && {
      customerId: { from: input.before.customerId, to: input.after.customerId },
    }),
    ...(roleChanged && {
      role: { from: input.before.role, to: input.after.role },
    }),
    ...(emailChanged && {
      email: { from: input.before.email, to: input.after.email },
    }),
    ...((roleChanged || emailChanged) &&
      isAdminRole(input.before.role) && { adminEmail: input.before.email }),
  };
}
