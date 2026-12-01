import { Prisma } from "@acropora/database";
import {
  assetCombinedNextDue,
  type AssetMaintenanceCadence,
  type AssetMaintenanceKind,
} from "@acropora/types";

/**
 * EGY ALÁÍRT KARBANTARTÁSI MUNKALAP LÉPTETI AZ ESZKÖZ UTOLSÓ ELVÉGZÉSÉT (kártya c8f4ec0c, Balázs 2026-11-30 21:20 UTC): a
 * következő esedékes nap az utolsó ELVÉGZETT (aláírt) ilyen fajtájú karbantartás napjából jön. Az "aláírt" a munkalap-verzió
 * elfogadott aláírása (`WorksheetVersionSignature.signedAt`), nem a karbantartási lap állapota.
 *
 * A számítás tiszta függvény (a tesztje adatbázis nélkül fut), az írás a `advanceAssetMaintenance`-ben van.
 */

export interface AssetMaintenanceState {
  preventiveIntervalMonths: number | null;
  generalIntervalMonths: number | null;
  preventiveLastDoneAt: Date | null;
  generalLastDoneAt: Date | null;
  lastServicedAt: Date | null;
  serviceIntervalDays: number | null;
}

/**
 * AMIT A KÖVETKEZŐ ÁLLAPOTBA ÍRNI KELL, VAGY `null`, HA NINCS MIT. Csak előre mozdul: egy régebbi aláírás (például egy
 * késve beérkező, korábbi lap) nem húzza vissza sem a fajta utolsó elvégzését, sem a legutóbbi szerviz idejét.
 *
 * A KÖVETKEZŐ ESEDÉKESSÉG a bekapcsolt fajták legkorábbija. Ha egyik fajta sincs bekapcsolva az eszközön, a régi napos
 * szabály marad (utolsó szerviz plusz a napok száma), tehát egy napos beállítású eszköz esedékessége is követi az
 * aláírást, és egy beállítás nélküli eszközé nem keletkezik a semmiből (`undefined` = a mező nem változik).
 */
export function assetMaintenanceAdvance(
  state: AssetMaintenanceState,
  kind: AssetMaintenanceKind,
  signedAt: Date,
  now: Date,
): Prisma.AssetUncheckedUpdateInput | null {
  const previous =
    kind === "PREVENTIVE"
      ? state.preventiveLastDoneAt
      : state.generalLastDoneAt;
  const kindMoves = previous === null || previous < signedAt;
  const servicedMoves =
    state.lastServicedAt === null || state.lastServicedAt < signedAt;
  if (!kindMoves && !servicedMoves) return null;

  const preventiveLastDoneAt =
    kind === "PREVENTIVE" && kindMoves ? signedAt : state.preventiveLastDoneAt;
  const generalLastDoneAt =
    kind === "GENERAL" && kindMoves ? signedAt : state.generalLastDoneAt;
  const lastServicedAt = servicedMoves ? signedAt : state.lastServicedAt;

  const kindDue = assetCombinedNextDue(
    [
      {
        intervalMonths: state.preventiveIntervalMonths,
        lastDoneAt: preventiveLastDoneAt,
      },
      {
        intervalMonths: state.generalIntervalMonths,
        lastDoneAt: generalLastDoneAt,
      },
    ],
    now,
  );
  let nextServiceAt: Date | undefined;
  if (kindDue !== null) nextServiceAt = kindDue;
  else if (state.serviceIntervalDays !== null && lastServicedAt !== null) {
    nextServiceAt = new Date(
      lastServicedAt.getTime() + state.serviceIntervalDays * 86_400_000,
    );
  }

  return {
    ...(kind === "PREVENTIVE"
      ? { preventiveLastDoneAt }
      : { generalLastDoneAt }),
    ...(servicedMoves ? { lastServicedAt } : {}),
    ...(nextServiceAt ? { nextServiceAt } : {}),
  };
}

type Transaction = Pick<
  Prisma.TransactionClient,
  "serviceJob" | "worksheetAsset" | "serviceJobAsset" | "asset" | "$queryRaw"
>;

/**
 * A MUNKALAP ALÁÍRÁSÁNAK TRANZAKCIÓJÁBAN FUT (a `WorksheetsRepository.sign`-ból), tehát az aláírás és az esedékesség
 * lépése együtt van vagy együtt nincs.
 *
 * MELY KARBANTARTÁSI LAPHOZ TARTOZIK A MUNKALAP: a közvetlen jegye, vagy ha egy meglévő munkalapot kapcsoltak egy
 * karbantartási laphoz, az a lap. Csak az a lap számít, amelyiknek VAN fajtája: a fajta nélküli (régi, szerződésből
 * nyitott, vagy hibajegy) nem léptet semmit.
 *
 * MELY ESZKÖZÖKET: a munkalap saját eszközeit, mert egy karbantartási lap több tételt fed, és az egyik tétel munkalapjának
 * aláírása nem teheti elvégzetté a másik tétel eszközeit. Ha a munkalapnak nincs saját eszköze, a lap eszközei.
 */
export async function advanceAssetMaintenance(
  transaction: Transaction,
  input: { worksheetId: string; jobIds: readonly string[]; signedAt: Date },
): Promise<{ jobId: string; assetIds: string[] } | null> {
  if (input.jobIds.length === 0) return null;
  /*
    A LAP SORÁT ZÁROLJUK, MIELŐTT A FAJTÁJÁT OLVASSUK (barracuda, #3086; acrobot 64045): a fajta átállítása (`ServiceJobsRepository.setMaintenanceKind`) ugyanezt a sort zárolja, és az elfogadott aláírás
    meglétét a zár alatt nézi. A két művelet így sorba áll: vagy az aláírás előbb zár (az átállítás a zár után már látja az aláírást, és elutasít), vagy az átállítás előbb (az aláírás az
    ÚJ fajtát olvassa). Zár nélkül egy pont akkor beérkező aláírás a régi fajtára léptethetett volna, miközben a lap már az újra állt. Azonosító szerinti sorrend: két lap egyszerre sem akadhat össze.
  */
  await transaction.$queryRaw`SELECT "id" FROM "ServiceJob" WHERE "id" IN (${Prisma.join([...input.jobIds].sort())}) ORDER BY "id" FOR UPDATE`;
  const candidates = await transaction.serviceJob.findMany({
    where: {
      id: { in: [...input.jobIds] },
      kind: "MAINTENANCE",
      maintenanceKind: { not: null },
    },
    select: { id: true, maintenanceKind: true },
  });
  // ha a közvetlen jegye ÉS a kapcsolt lapja is fajtás karbantartási lap, a `jobIds` sorrendje dönt (a közvetlen jegy elöl: barracuda, #3085)
  const job = input.jobIds
    .map((id) => candidates.find((candidate) => candidate.id === id))
    .find((candidate) => candidate !== undefined);
  if (!job?.maintenanceKind) return null;

  const own = await transaction.worksheetAsset.findMany({
    where: { worksheetId: input.worksheetId },
    select: { assetId: true },
  });
  const assetIds = (
    own.length > 0
      ? own
      : await transaction.serviceJobAsset.findMany({
          where: { serviceJobId: job.id },
          select: { assetId: true },
        })
  ).map((row) => row.assetId);
  if (assetIds.length === 0) return null;

  const assets = await transaction.asset.findMany({
    where: { id: { in: assetIds } },
    select: {
      id: true,
      preventiveIntervalMonths: true,
      generalIntervalMonths: true,
      preventiveLastDoneAt: true,
      generalLastDoneAt: true,
      lastServicedAt: true,
      serviceIntervalDays: true,
    },
  });
  const now = new Date();
  for (const asset of assets) {
    const data = assetMaintenanceAdvance(
      asset,
      job.maintenanceKind,
      input.signedAt,
      now,
    );
    if (data) await transaction.asset.update({ where: { id: asset.id }, data });
  }
  return { jobId: job.id, assetIds };
}

/**
 * A `nextServiceAt` ÉRTÉKE EGY ESZKÖZ-SZERKESZTÉSNÉL (kártya c8f4ec0c), tiszta függvényként, hogy a tesztje adatbázis
 * nélkül fusson. A visszatérés: `Date` = erre állítsd, `null` = törölve, `undefined` = a mező nem változik.
 *
 * A SORREND A SZABÁLY:
 * 1. Ha van bekapcsolt fajta, és a kérés a fajtákat, a következő dátumot vagy a régi napos beállításokat érinti, a
 *    bekapcsolt fajták legkorábbi esedékessége nyer (a kézzel küldött dátum nem: az űrlap a régi értéket is visszaküldi).
 * 2. Egyébként a kézzel küldött dátum.
 * 3. Egyébként, ha a napos beállítás vagy a fajták változtak (az utolsó fajta kikapcsolása is ide tartozik), a régi napos
 *    szabály: bázis plusz napok, vagy `null`, ha nincs napos beállítás.
 * 4. Egyébként nem nyúlunk hozzá.
 */
export function assetNextServiceAtOnUpdate(input: {
  cadences: readonly [AssetMaintenanceCadence, AssetMaintenanceCadence];
  kindsTouched: boolean;
  /** A kérésben küldött dátum, már feldolgozva; `undefined`, ha nem küldték. */
  sentNextServiceAt: Date | null | undefined;
  /** A napos beállítás, az utolsó szerviz vagy a telepítés változott. */
  legacyInputsChanged: boolean;
  intervalDays: number | null;
  /** Az utolsó szerviz, ennek híján a telepítés, ennek híján a mai nap. */
  baseDate: Date;
  now: Date;
}): Date | null | undefined {
  const kindDue = assetCombinedNextDue(input.cadences, input.now);
  if (
    kindDue !== null &&
    (input.kindsTouched ||
      input.sentNextServiceAt !== undefined ||
      input.legacyInputsChanged)
  )
    return kindDue;
  if (input.sentNextServiceAt !== undefined) return input.sentNextServiceAt;
  if (input.legacyInputsChanged || input.kindsTouched)
    return input.intervalDays
      ? new Date(input.baseDate.getTime() + input.intervalDays * 86_400_000)
      : null;
  return undefined;
}
