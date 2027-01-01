import { forgetOfflineAssets } from "./asset-cache";
import { forgetAssetFormCache } from "./asset-form-cache";
import { offlineDatabase } from "./database";
import {
  forgetDownloadedFiles,
  forgetPickedFiles,
} from "./forget-downloaded-files";
import { forgetExpiredDrafts } from "./operations-draft-store";
import { forgetOperationsLogCache } from "./operations-cache";
import { forgetOfflineServiceJobs } from "./service-job-cache";
import { forgetCachedWorksheets } from "./worksheet-cache";
import { forgetWorksheetDepartments } from "./worksheet-department-cache";

/**
 * A MUNKAMENET VÉGÉN (KIJELENTKEZÉS, LEJÁRAT, VISSZAVONÁS) ÉS FELHASZNÁLÓ-VÁLTÁSKOR MINDEN HELYI MÁSOLAT MEGY, EGY HELYRŐL.
 *
 * === MIÉRT KÜLÖN MODUL, ÉS MIÉRT NEM AZ ESZKÖZ-MÁSOLATBAN BŐVÍTVE ===
 *
 * A kijelentkezés eddig a `forgetOfflineAssets` függvényt hívta, és az a NEVE
 * szerint az eszközökről szól. Egy második tábla törlését beletenni azt
 * jelentené, hogy a név hazudik -- a következő olvasó pedig, aki egy HARMADIK
 * másolatot ír, nem ott keresné a takarítást, ahol van.
 *
 * Ez a modul az a hely, ahol keresni fogja. A `sign-out.ts` szerződése
 * (`forgetOfflineData`) már így is nevezi a lépést; eddig egyetlen tábláról
 * szólt, mert csak egy volt.
 *
 * === AMI NEM KERÜL IDE: A SOR ===
 *
 * A `sync_queue` NEM másolat, hanem a felvitel EGYETLEN létező példánya. Egy
 * kijelentkezés, ami törli, a szerelő rögzítését semmisítené meg -- azt, amit
 * a telefon még nem tudott felküldeni. Ha más veszi át a készüléket, a sor
 * gazdája dönt arról, ki küldheti fel (`queue-owner.ts`), nem a törlés. A
 * sorban álló képek fájljai ugyanezért maradnak.
 */
export async function forgetOfflineData(): Promise<void> {
  // FIRST, not last (barracuda, #2088): it never throws, and a failing step below (an SQLite error) would otherwise leave the
  // downloaded invoice PDFs, attachments and pictures on the phone
  await forgetDownloadedFiles();
  await forgetOfflineAssets();
  await forgetOfflineServiceJobs();
  await forgetCachedWorksheets();
  await forgetWorksheetDepartments();
  await forgetAssetFormCache();
  await forgetOperationsLogCache();
  await forgetPickedUploads();
}

/**
 * The picked files are read against the queue and the unfinished forms. If
 * those cannot be read, nothing is deleted: a queued photo exists only there.
 */
async function forgetPickedUploads(): Promise<void> {
  const database = await offlineDatabase();
  await forgetExpiredDrafts(database);
  const rows = await database.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM sync_queue
     UNION ALL SELECT payload_json FROM operations_entry_drafts`,
  );
  forgetPickedFiles(rows.map((row) => row.payload_json));
}
