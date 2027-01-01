import {
  mergeQueuedAssetUpdate,
  readQueuedAssetUpdate,
  type QueuedAssetUpdate,
} from "./asset-update-queue";
import { offlineDatabase } from "./database";
import {
  OWN_ROW_SQL,
  ownerValues,
  prepareEnqueue,
  type SaveStarter,
} from "./queue-owner";
import { readPhotoPayload, type PhotoPayload } from "./queue-order";
import {
  summarizeQueuedGeneralMaintenance,
  type GeneralMaintenanceStep,
  type QueuedJobStep,
} from "../service-jobs/general-maintenance";
import {
  summarizeQueuedMaintenance,
  type QueuedWorksheetStep,
  type WorksheetPhotoPhase,
} from "../worksheets/maintenance-steps";
import {
  isSyncEntityType,
  type SyncQueueRow,
  type SyncState,
} from "./sync-queue";

/**
 * A SOR ÍRÁSA ÉS OLVASÁSA. Ez az a réteg, ami eddig hiányzott: a döntések
 * megvoltak (`sync-queue.ts`, `queue-drain.ts`, `queue-runner.ts`), de senki
 * nem nyúlt a táblához.
 *
 * === EGY DOLOGBAN ELTÉR AZ `asset-cache.ts`-TŐL, ÉS EZ SZÁNDÉKOS ===
 *
 * Ott az írás hibáját ELNYELJÜK: egy elhasalt gyorsítótár-mentés nem ronthat el
 * egy működő, online képernyőt, mert a másolat kényelem, nem bizonyíték.
 *
 * ITT FORDÍTVA. Ez a sor a felvitel EGYETLEN létező példánya: ha a beszúrás
 * elbukik és elnyeljük, a kolléga „elmentve" üzenetet lát, és a rögzítés SEHOL
 * nem létezik. Ezért az `enqueue` a hibát VISSZAADJA, és a hívó mondja meg a
 * kollégának, hogy a felvitel elveszett (`describeQueueWrite`).
 */

const KULDHETO: SyncState[] = ["pending", "failed"];

export interface EnqueueInput {
  /** A KLIENS-generalt muvelet-azonosito (`operationId`). */
  id: string;
  payload: unknown;
  createdAt: string;
}

export type EnqueueResult =
  { ok: true; operationId: string } | { ok: false; error: string };

/**
 * EGY ELAKADT FELVITEL JAVITASA ES UJRAKULDESE.
 *
 * A DONTES a `queue-resend.ts`-ben all (melyik sor javithato, es mit valtoztat
 * az ujrakuldes) -- ez a fuggveny csak vegrehajt.
 *
 * A `WHERE` NEM CSAK AZ AZONOSITOT NEZI, HANEM AZ ALLAPOTOT IS, es ez nem
 * ovintezkedes-izles: a kepernyo es ez az iras kozott eltelik ido, es a sor
 * kozben elindulhat (`syncing`) egy masik kiuritessel. Ha csak az azonositora
 * irnank, egy epp UTON LEVO felvitel torzset irnank at -- a szerver a regit
 * kapja meg, a keszuleken pedig az uj all, es a ketto kozul az egyik nemán
 * elveszik.
 *
 * A visszaadott darabszam mondja meg, tortent-e valami: nulla annyit tesz,
 * hogy a sor kozben elmozdult, es a hivonak ujra kell olvasnia.
 */
export async function applyQueueResend(
  id: string,
  patch: { payloadJson: string; attemptCount: number; lastError: null },
): Promise<{ ok: true; changed: number } | { ok: false; error: string }> {
  try {
    const db = await offlineDatabase();
    const result = await db.runAsync(
      `UPDATE sync_queue
          SET payload_json = ?, state = 'pending', attempt_count = ?, last_error = NULL
        WHERE id = ? AND state = 'conflict' AND ${OWN_ROW_SQL}`,
      [patch.payloadJson, patch.attemptCount, id],
    );
    return { ok: true, changed: result.changes };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * EGY ELAKADT FELVITEL ELVETESE.
 *
 * A DONTES es a megerosites szovege a `queue-discard.ts`-ben all -- ez a
 * fuggveny csak vegrehajt.
 *
 * NEM `DELETE`, HANEM `UPDATE`. Ha a sor eltunne, az kivulrol
 * megkulonboztethetetlen lenne attol, mintha sikeresen kiment volna: ugyanaz a
 * felvitel hianyzik a szerverrol, es senki nem tudna megmondani, hogy
 * elvetettek-e vagy elveszett. Az allapot maga a nyom, es a torzs meg a
 * hibauzenet ott marad mellette.
 *
 * A `WHERE` AZ ALLAPOTRA IS SZUR, ugyanabbol az okbol, mint a javitasnal: a
 * keperno es az iras kozott a sor elindulhat egy masik kiuritessel, es egy
 * EPP FELMENO felvitelt nem szabad elvetettnek jelolni -- a szerveren letre
 * jonne, a telefonon elvetettkent allna, es a ketto egymasnak mondana ellent.
 *
 * A nulla mozdult sor NEM siker: a hivo mondja meg, hogy a sor kozben
 * elmozdult.
 */
export async function discardQueueRow(
  id: string,
): Promise<{ ok: true; changed: number } | { ok: false; error: string }> {
  try {
    const db = await offlineDatabase();
    const result = await db.runAsync(
      `UPDATE sync_queue SET state = 'discarded'
        WHERE id = ? AND state = 'conflict' AND ${OWN_ROW_SQL}`,
      [id],
    );
    return { ok: true, changed: result.changes };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY FELVITELT.
 *
 * `INSERT OR IGNORE`: ugyanaz a muvelet-azonosito ketszer NEM hiba es NEM
 * masodik sor. A ketszer megnyomott gomb ugyanazt a kulcsot adja (a kulcs a
 * tartalombol szuletik), tehat a masodik beszuras csendben elesik -- es ez a
 * KIVANT viselkedes, nem egy elnyelt hiba.
 */
export async function enqueueAssetCreate(
  input: EnqueueInput & { startedBy: SaveStarter },
): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'asset', NULL, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY ESZKOZ-MODOSITAST -- ES OSSZEFESUL, HA MAR ALL OTT EGY.
 *
 * === MIERT NEM `INSERT OR IGNORE`, MINT A HAROM FELVITELNEL ===
 *
 * A felvitelnel az azonos kulcsu masodik sor ugyanaz a felvitel, tehat a
 * csendes elejtes a KIVANT viselkedes. A modositasnal nem: ugyanarrol a
 * verziorol ket kulon szerkesztes ket kulon MEZOT allithat at, es az `IGNORE`
 * a masodikat nyelne el -- a szerelo "elmentve" uzenetet latna, es a javitasa
 * sehol nem lenne. Ezert a torzsek osszefesulnek
 * (`mergeQueuedAssetUpdate`), es a kesobbi ertek nyer mezonkent.
 *
 * === AZ ALLAPOT-FELTETEL AZ `UPDATE`-EN NEM OVINTEZKEDES-IZLES ===
 *
 * Ugyanaz az ok, mint a javitasnal es az elvetesnel: a kepernyo es ez az iras
 * kozott a sor elindulhat egy masik kiuritessel (`syncing`). Egy epp UTON LEVO
 * torzs atirasa azt jelentene, hogy a szerver a REGIT kapja meg, a keszuleken
 * pedig az uj all -- es a ketto kozul az egyik nemán elveszik.
 *
 * Ezert ha a sor kozben elmozdult, ez a fuggveny NEM ir, hanem HIBAT AD, es a
 * kepernyo mondja meg a szerelonek, hogy probalja ujra. Egy elmaradt mentes,
 * amirol tud, jobb, mint egy elveszett, amirol nem.
 */
export async function enqueueAssetUpdate(input: {
  startedBy: SaveStarter;
  /** A muvelet kulcsa: `assetUpdateOperationId`. */
  id: string;
  /** A MODOSITOTT eszkoz szerver-oldali azonositoja. Mar letezik. */
  assetId: string;
  payload: QueuedAssetUpdate;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    const letezo = await db.getFirstAsync<{
      payload_json: string;
      state: string;
    }>(`SELECT payload_json, state FROM sync_queue WHERE id = ?`, [input.id]);

    if (!letezo) {
      await db.runAsync(
        `INSERT INTO sync_queue
           (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
         VALUES (?, 'update', 'asset', ?, ?, ?, 0, NULL, 'pending', ?, ?)`,
        [
          input.id,
          input.assetId,
          JSON.stringify(input.payload),
          input.createdAt,
          ...ownerValues(input.startedBy),
        ],
      );
      return { ok: true, operationId: input.id };
    }

    if (letezo.state !== "pending" && letezo.state !== "failed")
      return {
        ok: false,
        error: `az előző módosítás állapota most: ${letezo.state}`,
      };

    /**
     * AZ OLVASHATATLAN ELOZO TORZS NEM VESZHET EL CSENDBEN. Ha nem tudjuk
     * ertelmezni, nem "fesuljuk ossze" ures alapon: az pontosan az a felulras
     * lenne, ami ellen ez az ag szol.
     */
    const elozo = readQueuedAssetUpdate(letezo.payload_json);
    if (elozo === null)
      return {
        ok: false,
        error: "az előző módosítás törzse olvashatatlan",
      };

    const osszefesult = mergeQueuedAssetUpdate(elozo, input.payload);
    const result = await db.runAsync(
      `UPDATE sync_queue
          SET payload_json = ?, created_at = ?, state = 'pending', attempt_count = 0, last_error = NULL
        WHERE id = ? AND state IN ('pending', 'failed')`,
      [JSON.stringify(osszefesult), input.createdAt, input.id],
    );
    if (result.changes === 0)
      return {
        ok: false,
        error: "az előző módosítás közben elindult a feltöltés",
      };
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * A KARBANTARTÁS KEZDÉSE VAGY BEFEJEZÉSE A SORBA (kártya 593d8014; acrobot 63878: a Befejezés térerő nélkül is lezárható).
 *
 * `update` sor a MÁR LÉTEZŐ munkalapon: senkire nem vár, és senkit nem várakoztat (`nextBatch`). A sorrend a kezdés és a befejezés között
 * nem garantált, és nem is kell: a befejezés a kezdés idejét is viszi, a szerver abból pótolja a hiányzó kezdést.
 *
 * LAPONKÉNT ÉS LÉPÉSENKÉNT EGY SOR (`worksheetStepOperationId`). Ha a lépés még nem indult el, az újabb megnyomás a TÖRZSET cseréli (a
 * befejezés leírását a szerelő javíthatta); ha közben elindult, hibát adunk, ugyanazért, amiért az eszköz-módosításnál.
 */
export async function enqueueWorksheetStep(input: {
  startedBy: SaveStarter;
  id: string;
  worksheetId: string;
  payload: QueuedWorksheetStep;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    const letezo = await db.getFirstAsync<{ state: string }>(
      `SELECT state FROM sync_queue WHERE id = ?`,
      [input.id],
    );
    if (!letezo) {
      await db.runAsync(
        `INSERT INTO sync_queue
           (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
         VALUES (?, 'update', 'worksheet', ?, ?, ?, 0, NULL, 'pending', ?, ?)`,
        [
          input.id,
          input.worksheetId,
          JSON.stringify(input.payload),
          input.createdAt,
          ...ownerValues(input.startedBy),
        ],
      );
      return { ok: true, operationId: input.id };
    }
    const result = await db.runAsync(
      `UPDATE sync_queue
          SET payload_json = ?, created_at = ?, state = 'pending', attempt_count = 0, last_error = NULL
        WHERE id = ? AND state IN ('pending', 'failed')`,
      [JSON.stringify(input.payload), input.createdAt, input.id],
    );
    if (result.changes === 0)
      return {
        ok: false,
        error: `az előző lépés állapota most: ${letezo.state}`,
      };
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY MUNKALAPOT.
 *
 * UGYANAZ A TABLA, MAS ENTITAS. A kulcs a tartalombol szuletik
 * (`worksheetOperationId`), es ugyanez a kulcs megy fel a szervernek is
 * `clientOperationId` neven -- tehat egy megszakadt kuldes ujrakuldese a
 * MEGLEVO lapot adja vissza, nem masodikat hoz letre.
 */
export async function enqueueWorksheetCreate(
  input: EnqueueInput & {
    startedBy: SaveStarter;
    /**
     * A JEGY, AMI ALA A LAP KERUL -- HA AZ MAGA IS A SORBAN ALL.
     *
     * Elhagyhato, es a ket eset KULONBOZIK. Ha a jegy mar fent van, az
     * azonositoja a payloadban all (`serviceJobId`), es ez a mezo ures marad.
     * Ha a jegy MEG A SORBAN van, akkor az azonositoja MEG NEM LETEZIK: a sor
     * a jegy MUVELET-azonositojara var, es az `attachRecordingResult` irja be a
     * payload `serviceJobId` kulcsara, amint a jegy felment.
     *
     * A CEL A PAYLOAD, NEM AZ `entity_id`, es ez nem izles: a lap felvitele a
     * jegyet a TORZSBEN kuldi. Az `entity_id` azt mondana meg, MELYIK MAR
     * LETEZO rekordot modositjuk -- itt viszont uj lap keletkezik.
     */
    dependsOnServiceJobOperationId?: string | null;
  },
): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    const fuggoseg = input.dependsOnServiceJobOperationId?.trim() || null;
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state,
          depends_on_operation_id, depends_on_target, owner_user_id, owner_name)
       VALUES (?, 'create', 'worksheet', NULL, ?, ?, 0, NULL, 'pending', ?, ?, ?, ?)`,
      [
        input.id,
        JSON.stringify(input.payload),
        input.createdAt,
        fuggoseg,
        /**
         * A CEL CSAK AKKOR ALL A SORON, HA VAN MIRE VARNI. Fuggoseg nelkul egy
         * kitoltott cel-mezo azt allitana, hogy a sor var valamire -- es a
         * `dependencyResolved` egy soha ki nem toltendo kulcsot nezne.
         */
        fuggoseg === null ? null : "serviceJobId",
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY TETELT EGY MAR LETEZO MUNKALAPRA.
 *
 * === AMIBEN ELTER A MASIK KETTOTOL: A GAZDA MAR MEGVAN ===
 *
 * Az eszkoznel es a munkalapnal az `entity_id` `NULL`, mert a szerver-oldali
 * azonosito csak a felmenetelkor keletkezik. ITT FORDITVA: tetelt csak MEGLEVO
 * lapra lehet felvenni, tehat a lap azonositoja mar a sorba tetelkor ismert, es
 * a sor ezt hordozza. A kuldes ebbol tudja, MELYIK lap sor-vegpontjara menjen.
 *
 * === A SOR AZONOSITOJA MAGA A TETEL AZONOSITOJA ===
 *
 * Nem ket kulcs: a `worksheetLineId` egyszer keletkezik, es ugyanaz megy a
 * sorba kulcskent ES a szerverre a tetel `id` mezojekent. A szerver erre
 * IDEMPOTENS (`alreadyPresent`): ha a valasz elveszett es a sor ujrakuld, a
 * MEGLEVO tetelt talalja meg, nem masodikat hoz letre. Ket kulon kulcs mellett
 * epp ez a vedelem esne ki.
 */
/**
 * UJ HIBAJEGY A SORBA -- ES A SOR AZONOSITOJA A SZERVER IDEMPOTENCIA-KULCSA.
 *
 * A kulcs a TARTALOMBOL szuletik (`serviceJobOperationId`), nem veletlenbol: egy
 * ketszer megnyomott gomb kulonben KET jegyet nyitna ugyanarrol a hibarol, es a
 * szerelo a listan ketszer latna ugyanazt.
 *
 * A FUGGOSEG MEZOI ITT MEG URESEK: a jegy senkire nem var, O az, akire varni
 * fognak (a fenykep es a munkalap a kovetkezo darabban).
 */
export async function enqueueServiceJobCreate(input: {
  startedBy: SaveStarter;
  id: string;
  payload: unknown;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'service-job', NULL, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY AKVARIUMOT -- ES AZ UGYFELET IS EGYUTT.
 *
 * UGYANAZ AZ ALAK, MINT A HIBAJEGYNEL: `INSERT OR IGNORE`, a muvelet-
 * azonosito a tartalombol, fuggoseg nelkul. Az UJ UGYFEL adatai a
 * `payload.newCustomer` mezoben utaznak EBBEN az egy sorban -- nem kulon
 * sorba tett muveletkent -- mert a szerver `POST /aquariums` egyetlen
 * hivasban visel mindkettot. Ket kulon sorba tett lepes azt kockaztatna,
 * hogy az akvarium sora a meg fel nem ment ugyfelre hivatkozna.
 */
export async function enqueueAquariumCreate(input: {
  startedBy: SaveStarter;
  id: string;
  payload: unknown;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'aquarium', NULL, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY VÍZMÉRÉSI ALKALMAT -- A GAZDA AKVÁRIUM MÁR LÉTEZIK.
 *
 * UGYANAZ AZ ALAK, MINT A MUNKALAP-TÉTELNÉL: az `entity_id` a GAZDA
 * (akvárium) szerver-oldali azonosítója, mert az a felvitel pillanatában
 * már megvan -- ellentétben az akvárium saját felvitelével, ahol az
 * `entity_id` NULL, mert MAGA az akvárium még nem létezik.
 */
export async function enqueueAquariumMeasurement(input: {
  startedBy: SaveStarter;
  /** A mérési alkalom művelet-azonosítója, egyben a sor kulcsa. */
  id: string;
  /** A GAZDA akvárium szerver-oldali azonosítója. Már létezik. */
  aquariumId: string;
  payload: unknown;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'aquarium-measurement', ?, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        input.aquariumId,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY ÜZEMELTETÉSI NAPLÓ BEJEGYZÉST (task os-uzemeltetesi-naplo, S2c).
 *
 * UGYANAZ AZ ALAK, MINT AZ ESZKÖZ FELVITELÉNÉL: a bejegyzés ÚJ entitás, az `entity_id` ezért `NULL`, és a szerver-azonosító a
 * felmenetelkor lép át a varraton (a sorban álló képek ezt kapják meg). Az eszköz és a sablon azonosítója a payloadban van, mert a
 * szerver a törzsből olvassa.
 */
export async function enqueueOperationsEntry(input: {
  startedBy: SaveStarter;
  /** A bejegyzés művelet-azonosítója, egyben a sor kulcsa. */
  id: string;
  payload: unknown;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'operations-entry', NULL, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function enqueueWorksheetLine(input: {
  startedBy: SaveStarter;
  /** A tetel azonositoja, egyben a sor kulcsa. */
  id: string;
  /** A GAZDA lap szerver-oldali azonositoja. Mar letezik. */
  worksheetId: string;
  payload: unknown;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
       VALUES (?, 'create', 'worksheet-line', ?, ?, ?, 0, NULL, 'pending', ?, ?)`,
      [
        input.id,
        input.worksheetId,
        JSON.stringify(input.payload),
        input.createdAt,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * SORBA TESZ EGY FENYKEPET, EGY MEG FEL NEM MENT ROGZITESHEZ.
 *
 * UGYANAZ A TABLA, MASIK `operation` -- a ket menet sorrendjet a
 * `queue-order.ts` `nextBatch` adja, nem a tabla szerkezete.
 *
 * AZ `entity_id` ITT SZANDEKOSAN `NULL`: a szerver-oldali eszkoz-azonosito a
 * rogzites felmenetelekor keletkezik, es a kep sorba tetelekor MEG NEM
 * LETEZIK. Azt a `attachRecordingResult` irja ra kesobb, es amig nincs ott, a
 * kepet nincs is HOVA felkuldeni.
 */
export async function enqueuePhoto(input: {
  startedBy: SaveStarter;
  id: string;
  payload: PhotoPayload;
  createdAt: string;
  /**
   * MIHEZ TARTOZIK A KEP. A sor ebbol tudja, MELYIK vegpontra kell kuldeni:
   * eszkoz-dokumentum vagy munkalap-dokumentum. Nem uj mezo a payloadban --
   * a sor mar hordozza a gazdat, es ket helyen tarolva a ketto elcsuszhatna.
   */
  entityType: SyncQueueRow["entityType"];
  /**
   * A GAZDA SZERVER-AZONOSITOJA, HA MAR LETEZIK.
   *
   * KET UT VAN, es a kulonbseguk nem kenyelmi: egy UJ felvitel kepe a rogzites
   * felmenetelekor kapja meg az azonositot (`attachRecordingResult`), egy MAR
   * LETEZO gazdae viszont MOST, a sorba tetelkor. A masodik esetben a sor
   * SENKIRE NEM VAR, tehat fuggoseg sem kerul ra -- egy kitalalt
   * rogzites-azonosito ott azt jelentene, hogy a sor orokre var valamire, ami
   * soha nem jon.
   */
  ownerId?: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    await db.runAsync(
      /**
       * A FUGGOSEG MOSTANTOL OSZLOPBAN ALL, NEM CSAK A PAYLOADBAN.
       *
       * A `recordingOperationId` a payloadban MARAD (a regi sorok is abbol
       * dolgoznak, es a kep-azonosito kepzese is hasznalja), de az UJ sorok
       * kiirjak az oszlopba is. Igy a `nextBatch` altalanos szabalya mar rajuk
       * is all, es a payload-olvasas csak a REGI sorok miatt kell.
       *
       * A cel `entityId`: a kep a sajat `entity_id` mezojebe kapja a rogzites
       * szerver-azonositojat -- ez az a mezo, amibol a kuldes tudja, HOVA megy.
       */
      `INSERT OR IGNORE INTO sync_queue
         (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state,
          depends_on_operation_id, depends_on_target, owner_user_id, owner_name)
       VALUES (?, 'upload-photo', ?, ?, ?, ?, 0, NULL, 'pending', ?, 'entityId', ?, ?)`,
      [
        input.id,
        input.entityType,
        /**
         * A MAR LETEZO GAZDA AZONOSITOJA MOST KERUL BE, nem a rogzites
         * felmenetelekor -- es ettol a `kepetKuld` mar az elso menetben tudja,
         * HOVA kuldje a kepet.
         */
        input.ownerId ?? null,
        JSON.stringify(input.payload),
        input.createdAt,
        /**
         * FUGGOSEG CSAK AKKOR, HA TENYLEG VAN MIRE VARNI. A ketto egyutt jar:
         * ahol a gazda mar letezik, ott nincs rogzites-azonosito, es forditva.
         */
        input.payload.recordingOperationId ?? null,
        ...ownerValues(input.startedBy),
      ],
    );
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * A ROGZITES FELMENT: A HOZZA TARTOZO KEPEK MEGKAPJAK A SZERVER AZONOSITOT.
 *
 * EZ AZ EGYETLEN HELY, AHOL A KET MENET OSSZEER. A rogzites sora a nyugtazas
 * utan torlodik, tehat ha ez a lepes elmarad, a kepek OROKRE cimzetlenul
 * maradnak: nem hibaznak, nem akadnak el, egyszeruen sosem mennek fel -- es a
 * sor kozben "kiurul" a rogzitesektol.
 *
 * A PAROSITAS JS-BEN MEGY, NEM SQL-BEN: a `payload_json`-bol kellene
 * `json_extract`-tel kiszedni a rogzites azonositojat, es azzal a lekerdezes
 * az SQLite JSON1 kiterjesztesetol fuggne. Nehany varakozo sorrol van szo,
 * tehat az olvasas ara elhanyagolhato, a fuggese viszont nem.
 *
 * @returns hany kep kapta meg az azonositot.
 */
export async function attachRecordingResult(
  recordingOperationId: string,
  assetId: string,
): Promise<number> {
  const db = await offlineDatabase();
  /**
   * A KERESES MOSTANTOL A FUGGOSEGRE MEGY, NEM A MUVELET TIPUSARA.
   *
   * Eddig `operation = 'upload-photo'` allt itt, tehat a visszairas a KEPEKRE
   * volt kotve. Egy munkalap, ami egy epp most felment JEGYRE var, ugyanigy
   * potolando -- es a regi alak ra sem nezett volna.
   *
   * A REGI SOROKAT A MASODIK FELTETEL HOZZA: azokon az oszlop `NULL`, es a
   * fuggoseg a payloadban all. Amig ilyen sor letezhet, ez az ag kell.
   *
   * AZ `entity_id IS NULL` MIND A KET AGON OTT ALL, ES EZT EGY MEGLEVO ALLITAS
   * KOVETELTE VISSZA: enelkul egy MAR CIMZETT sorra ujabb azonosito kerulne. Az
   * elso alakom csak a regi agon orizte -- a szurest altalanositottam, de ezt a
   * feltetelt kozben elejtettem rola. A varo sorok `entity_id`-je amugy is
   * `NULL` (meg nem letezik, amire varnak), tehat a feltetel nem szukit semmit,
   * amit meg kellene engednunk.
   */
  const rows = await db.getAllAsync<{
    id: string;
    payload_json: string;
    depends_on_operation_id: string | null;
    depends_on_target: string | null;
    operation: string;
  }>(
    `SELECT id, payload_json, depends_on_operation_id, depends_on_target, operation
       FROM sync_queue
      WHERE (depends_on_operation_id = ? AND entity_id IS NULL)
         OR (depends_on_operation_id IS NULL AND operation = 'upload-photo' AND entity_id IS NULL)`,
    [recordingOperationId],
  );
  let erintett = 0;
  for (const row of rows) {
    const fuggoseg =
      row.depends_on_operation_id ??
      readPhotoPayload(row.payload_json)?.recordingOperationId ??
      null;
    if (fuggoseg !== recordingOperationId) continue;

    /**
     * HOVA KERUL AZ AZONOSITO: a sor mondja meg.
     *
     * `entityId` -- a sajat cel-mezojebe (a kepek igy, es a REGI sorok is, mert
     * ott a cel hianyzik, es ez volt az egyetlen viselkedes).
     * barmi mas  -- a payload EZEN a kulcsan, mert a hivasnak a TORZSBEN kell
     * vinnie a szulot (egy munkalap a jegy azonositojat a torzsben kuldi).
     */
    const cel = row.depends_on_target ?? "entityId";
    if (cel === "entityId") {
      await db.runAsync(`UPDATE sync_queue SET entity_id = ? WHERE id = ?`, [
        assetId,
        row.id,
      ]);
    } else {
      /**
       * A PAYLOAD JS-BEN EPUL UJRA, NEM SQL-BEN. A `json_set` a SQLite JSON1
       * kiterjeszteseto fuggene, es ezt a fuggest a modul mashol is kerui --
       * nehany varakozo sorrol van szo, tehat az olvasas ara elhanyagolhato.
       */
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      } catch {
        // SERULT SOR: nem irunk bele. A kuldes ugyis elbukik rajta, es ott
        // legalabb megnevezett hibat ad, nem egy felig atirt torzset.
        continue;
      }
      payload[cel] = assetId;
      await db.runAsync(`UPDATE sync_queue SET payload_json = ? WHERE id = ?`, [
        JSON.stringify(payload),
        row.id,
      ]);
    }
    erintett += 1;
  }
  return erintett;
}

/** Amit el LEHET kuldeni: a `pending` es a `failed` sorok, regi elore. */
export async function pendingQueueRows(): Promise<SyncQueueRow[]> {
  const db = await offlineDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    operation: string;
    entity_type: string;
    entity_id: string | null;
    payload_json: string;
    created_at: string;
    attempt_count: number;
    last_error: string | null;
    last_attempt_at: string | null;
    state: string;
    depends_on_operation_id: string | null;
    depends_on_target: string | null;
    owner_user_id: string | null;
    owner_name: string | null;
  }>(
    `SELECT * FROM sync_queue
      WHERE state IN (${KULDHETO.map(() => "?").join(", ")}) AND ${OWN_ROW_SQL}
      ORDER BY created_at ASC`,
    KULDHETO,
  );
  return rows.filter(ismertSor).map((r) => ({
    id: r.id,
    operation: r.operation as SyncQueueRow["operation"],
    entityType: r.entity_type as SyncQueueRow["entityType"],
    entityId: r.entity_id,
    payloadJson: r.payload_json,
    createdAt: r.created_at,
    attemptCount: r.attempt_count,
    lastError: r.last_error,
    lastAttemptAt: r.last_attempt_at,
    state: r.state as SyncState,
    /**
     * A REGI SOROKON EZ `undefined`, NEM `null`: az oszlop a sor keletkezese
     * UTAN kerult a tablaba, es a `SELECT *` ilyenkor is ad mezot -- de a
     * `??` kell ahhoz, hogy a tipus `null` legyen, ne `undefined`. A kettot a
     * `dependencyOf` nem kulonbozteti meg, de a tipus igen.
     */
    dependsOnOperationId: r.depends_on_operation_id ?? null,
    dependsOnTarget: r.depends_on_target ?? null,
    ownerUserId: r.owner_user_id ?? null,
  }));
}

/** A szerver nyugtazta: a helyi bizonyitek mehet. CSAK ilyenkor. */
export async function removeQueueRow(id: string): Promise<void> {
  const db = await offlineDatabase();
  await db.runAsync(`DELETE FROM sync_queue WHERE id = ?`, [id]);
}

export async function markQueueRetry(
  id: string,
  attemptCount: number,
  lastError: string,
): Promise<void> {
  const db = await offlineDatabase();
  await db.runAsync(
    /**
     * AZ IDOPONT IS FELKERUL, ES E NELKUL A VARAKOZTATAS NEM LETEZIK. Az
     * `attempt_count` megmondja, HANYSZOR probaltuk; a varakoztatashoz azt kell
     * tudni, MIKOR volt az utolso.
     */
    `UPDATE sync_queue
        SET state = 'failed', attempt_count = ?, last_error = ?, last_attempt_at = ?
      WHERE id = ?`,
    [attemptCount, lastError, new Date().toISOString(), id],
  );
}

/**
 * A SZERVER SOKADSZORRA IS HIBAT ADOTT: A SOR MEGALL, ES EMBERRE VAR.
 *
 * NEM torles: a felvitel egyetlen letezo peldanya tovabbra is a keszuleken van.
 * Es nem `conflict`: ott a FELVITELT kell javitani, itt a szerverrel van baj --
 * a felulet a ket esetrol mast mond.
 */
export async function markQueueStalled(
  id: string,
  attemptCount: number,
  lastError: string,
): Promise<void> {
  const db = await offlineDatabase();
  await db.runAsync(
    `UPDATE sync_queue
        SET state = 'stalled', attempt_count = ?, last_error = ?, last_attempt_at = ?
      WHERE id = ?`,
    [attemptCount, lastError, new Date().toISOString(), id],
  );
}

export async function markQueueConflict(
  id: string,
  lastError: string,
): Promise<void> {
  const db = await offlineDatabase();
  await db.runAsync(
    `UPDATE sync_queue SET state = 'conflict', last_error = ? WHERE id = ?`,
    [lastError, id],
  );
}

/**
 * Hany sor var, es hany akadt el. A felulet ebbol mondja meg, mi van hatra.
 *
 * A VARAKOZOK KETFELE BONTVA IS MEGJONNEK (`recordings`, `photos`), es ez nem
 * kenyelmi bontas: egy sor, ami kiurult a ROGZITESEKTOL, "sikeres
 * szinkronnak" latszik, mikozben csak kepek maradtak benne. A `pending` a
 * kettot EGYUTT szamolja, tehat a ket szamot NEM szabad egymas melle irni --
 * a `describeQueueBacklog` epp ezert nem hasznalja a `pending` erteket.
 */
export async function queueCounts(): Promise<{
  pending: number;
  conflict: number;
  stalled: number;
  recordings: number;
  photos: number;
  /** Rows another user recorded on this phone: they wait for that user. */
  foreign: number;
}> {
  const db = await offlineDatabase();
  const rows = await db.getAllAsync<{
    state: string;
    operation: string;
    own: number;
    db: number;
  }>(
    `SELECT state, operation, ${OWN_ROW_SQL} AS own, COUNT(*) AS db
       FROM sync_queue
      GROUP BY state, operation, own`,
  );
  const szam = (allapotok: string[], muvelet?: string) =>
    rows
      .filter(
        (r) =>
          r.own !== 0 &&
          allapotok.includes(r.state) &&
          (muvelet === undefined || r.operation === muvelet),
      )
      .reduce((sum, r) => sum + r.db, 0);
  // A `syncing` a VARAKOZOKHOZ szamit: elindult, de meg nem ert celba, es a
  // kollega szempontjabol ugyanugy "meg nem ment fel".
  const varakozo = ["pending", "failed", "syncing"];
  return {
    pending: szam(varakozo),
    conflict: szam(["conflict"]),
    /**
     * A MEGALLT SOROK KULON SZAMBAN: nem varakoznak (nem indulnak el maguktol)
     * es nem is elutasitottak. Ha a `pending` alatt allnanak, a felulet azt
     * mondana rolok, hogy fel fognak menni.
     */
    stalled: szam(["stalled"]),
    recordings: szam(varakozo, "create"),
    photos: szam(varakozo, "upload-photo"),
    foreign: rows
      .filter((r) => r.own === 0 && r.state !== "discarded")
      .reduce((sum, r) => sum + r.db, 0),
  };
}

/**
 * AZ ÁLTALÁNOS KARBANTARTÁS LÉPÉSE A SORBA (e8d15fd8): `update` sor a MÁR LÉTEZŐ karbantartási lapon, lépésenként egy. Ha még nem indult el,
 * az újabb megnyomás az időt cseréli; a szerver az ismétlést amúgy is no-opnak veszi.
 */
export async function enqueueJobStep(input: {
  startedBy: SaveStarter;
  id: string;
  jobId: string;
  payload: QueuedJobStep;
  createdAt: string;
}): Promise<EnqueueResult> {
  try {
    const db = await offlineDatabase();
    const foreign = await prepareEnqueue(db, input.id, input.startedBy);
    if (foreign) return { ok: false, error: foreign };
    const letezo = await db.getFirstAsync<{ state: string }>(
      `SELECT state FROM sync_queue WHERE id = ?`,
      [input.id],
    );
    if (!letezo) {
      await db.runAsync(
        `INSERT INTO sync_queue
           (id, operation, entity_type, entity_id, payload_json, created_at, attempt_count, last_error, state, owner_user_id, owner_name)
         VALUES (?, 'update', 'service-job', ?, ?, ?, 0, NULL, 'pending', ?, ?)`,
        [
          input.id,
          input.jobId,
          JSON.stringify(input.payload),
          input.createdAt,
          ...ownerValues(input.startedBy),
        ],
      );
      return { ok: true, operationId: input.id };
    }
    const result = await db.runAsync(
      `UPDATE sync_queue
          SET payload_json = ?, created_at = ?, state = 'pending', attempt_count = 0, last_error = NULL
        WHERE id = ? AND state IN ('pending', 'failed')`,
      [JSON.stringify(input.payload), input.createdAt, input.id],
    );
    if (result.changes === 0)
      return {
        ok: false,
        error: `az előző lépés állapota most: ${letezo.state}`,
      };
    return { ok: true, operationId: input.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** A karbantartási lapon mi vár még a telefonon: a lépések és a külső szerviz-munkalapok (e8d15fd8). Az eldobott sorok kimaradnak. */
export async function queuedGeneralMaintenanceState(jobId: string): Promise<{
  steps: Partial<Record<GeneralMaintenanceStep, string>>;
  serviceWorksheets: number;
}> {
  const db = await offlineDatabase();
  const stepRows = await db.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM sync_queue
      WHERE entity_type = 'service-job' AND entity_id = ? AND operation = 'update' AND state <> 'discarded' AND ${OWN_ROW_SQL}`,
    [jobId],
  );
  const worksheetRows = await db.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM sync_queue
      WHERE entity_type = 'asset' AND operation = 'upload-photo' AND state <> 'discarded'
        AND payload_json LIKE '%SERVICE_WORKSHEET%' AND ${OWN_ROW_SQL}`,
  );
  return summarizeQueuedGeneralMaintenance(stepRows, worksheetRows, jobId);
}

/**
 * A LAP KARBANTARTÁSÁBÓL MI VÁR MÉG A TELEFONON (593d8014): fázisonként a sorban álló képek, és a sorban álló kezdés vagy befejezés. A
 * képernyő ebből tudja, hogy a sorba tett Előtte kép után a Kezdés gomb mehet, és hogy a lap a telefonon már elkezdettnek számít. Az
 * eldobott sorok kimaradnak, ugyanazért, amiért a tételeknél.
 */
export async function queuedMaintenanceState(worksheetId: string): Promise<{
  photos: Partial<Record<WorksheetPhotoPhase, number>>;
  start: QueuedWorksheetStep | null;
  finish: QueuedWorksheetStep | null;
}> {
  const db = await offlineDatabase();
  const rows = await db.getAllAsync<{
    operation: string;
    payload_json: string;
  }>(
    `SELECT operation, payload_json FROM sync_queue
      WHERE entity_type = 'worksheet' AND entity_id = ? AND state <> 'discarded'
        AND operation IN ('upload-photo', 'update') AND ${OWN_ROW_SQL}`,
    [worksheetId],
  );
  return summarizeQueuedMaintenance(rows);
}

/**
 * HANY TETEL VAR MEG FELTOLTESRE EGY ADOTT LAPHOZ.
 *
 * A MONDAT a `worksheet-line.ts`-ben all (`describeQueuedWorksheetLines`), ez
 * csak a szam. A `discarded` sorok KIMARADNAK: azokat a szerelo eldobta, es
 * nem fognak felmenni -- egy kozos szamban a lapon ugy latszananak, mintha meg
 * varnanak.
 */
export async function queuedWorksheetLineCount(
  worksheetId: string,
): Promise<number> {
  const db = await offlineDatabase();
  const row = await db.getFirstAsync<{ db: number }>(
    `SELECT COUNT(*) AS db FROM sync_queue
      WHERE operation = 'create' AND entity_type = 'worksheet-line'
        AND entity_id = ? AND state <> 'discarded' AND ${OWN_ROW_SQL}`,
    [worksheetId],
  );
  return row?.db ?? 0;
}

/**
 * CSAK AZT KULDJUK EL, AMIT ISMERUNK -- ES EZ KET MEZORE ALL.
 *
 * A muvelet nevet eddig `"create"`-re, az entitast `"asset"`-re ALLITOTTUK a
 * beolvasasnal, nem olvastuk. Amig egyfele sor volt, mind a ketto igaz is volt.
 * Egy `upload-photo` sor igy rogzitesnek latszott volna, egy MUNKALAP sor pedig
 * eszkoznek -- es a szinkron a munkalap payloadjaval hivta volna az ESZKOZ
 * vegpontjat. A hiba a SZERVEREN jelent volna meg, ertelmetlen elutasitaskent.
 *
 * Az ISMERETLENT nem toroljuk es nem talalgatjuk: a sorban marad (egy ujabb
 * valtozat irhatta oda), csak nem kuldjuk el.
 */
function ismertSor(row: { operation: string; entity_type: string }): boolean {
  const muvelet =
    row.operation === "create" ||
    row.operation === "update" ||
    row.operation === "upload-photo";
  /**
   * AZ ISMERT FAJTAK LISTAJA A `sync-queue.ts`-BEN ALL, NEM ITT.
   *
   * Korabban ez a sor sajat felsorolast vezetett (`=== "asset" || ===
   * "worksheet"`), es ez a szures NEMA: egy uj fajta bekerult volna a tipusba,
   * a fordito hallgatott volna, es a sorai innen CSENDBEN kiestek volna --
   * sem a kuldesbe, sem a listaba nem jutnak be, tehat a felvitel ugy tunt
   * volna el, mintha soha nem is lett volna.
   */
  return muvelet && isSyncEntityType(row.entity_type);
}

/**
 * HANY KISERLET UTAN MONDJUK KI, HOGY EZ A TETEL ISMETELTEN ELBUKIK.
 *
 * A HATAR NEM IDO, HANEM ESEMENY, es ezert alacsony. A kiuritest a kezdolap
 * inditja: egy kiserlet nagyjabol egy app-indulas vagy egy offline-online
 * atmenet. Harom kiserlet tehat HAROM KULON alkalom, amikor volt halozat es
 * megsem ment fel -- az mar nem "eppen nincs terero".
 *
 * EZ CSAK A KIMONDAS HATARA. Nem allit meg semmit: a felso hatar es a backoff
 * kulon szelet (cde22311), mas kockazattal.
 */
export const ISMETLODO_HIBA_HATAR = 3;

export interface RepeatedFailures {
  /** Hany varakozo sor bukott el legalabb a hatarnyi alkalommal. */
  rows: number;
  /** A legtobbszor probalt sor kiserletszama. */
  maxAttempts: number;
  /** Annak a sornak az utolso hibaja. `null`, ha nincs ilyen sor. */
  lastError: string | null;
}

/**
 * AZ ISMETELTEN ELBUKO SOROK -- AZ AZ ADAT, AMI EDDIG IROTT, DE OLVASATLAN VOLT.
 *
 * Az `attempt_count` mezot a sor minden bukasnal noveli, a `last_error` mezobe
 * beirja a hibat, es 2026-09-03-ig EGYIKET SEM olvasta senki. Emiatt egy tetel,
 * ami SOSEM fog atmenni, a telefonon PONTOSAN ugyanugy nezett ki, mint az, ami
 * csak terero nelkul var.
 *
 * A `conflict` sorok KIMARADNAK: azoknak mar van sajat mondatuk (a szerver
 * elutasitotta, ember kell hozza), es ket mondat ugyanarrol a sorrol azt
 * sugallna, hogy ket kulon baj van.
 */
export async function repeatedFailures(
  threshold: number = ISMETLODO_HIBA_HATAR,
): Promise<RepeatedFailures> {
  const db = await offlineDatabase();
  const rows = await db.getAllAsync<{
    attempt_count: number;
    last_error: string | null;
  }>(
    `SELECT attempt_count, last_error FROM sync_queue
      WHERE state IN ('pending', 'failed', 'syncing') AND attempt_count >= ?
        AND ${OWN_ROW_SQL}
      ORDER BY attempt_count DESC`,
    [threshold],
  );
  const elso = rows[0];
  return {
    rows: rows.length,
    maxAttempts: elso?.attempt_count ?? 0,
    lastError: elso?.last_error ?? null,
  };
}

/**
 * A SOR MINDEN SORA, ALLAPOTTOL FUGGETLENUL -- A LISTANAK, NEM A KULDESNEK.
 *
 * A `pendingQueueRows` SZANDEKOSAN szur (csak amit el LEHET kuldeni). Ez a
 * fuggveny az ellenkezoje: a szerelo epp azokat akarja latni, amik NEM mennek
 * -- a megallt es az elakadt sorokat.
 *
 * A `syncing` is bekerul: az elindult, es a kollega szempontjabol ugyanugy
 * „meg nem ment fel".
 */
export async function allQueueRows(): Promise<SyncQueueRow[]> {
  const db = await offlineDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    operation: string;
    entity_type: string;
    entity_id: string | null;
    payload_json: string;
    created_at: string;
    attempt_count: number;
    last_error: string | null;
    last_attempt_at: string | null;
    state: string;
    depends_on_operation_id: string | null;
    depends_on_target: string | null;
    owner_user_id: string | null;
    owner_name: string | null;
    own: number;
  }>(`SELECT *, ${OWN_ROW_SQL} AS own FROM sync_queue ORDER BY created_at ASC`);
  return rows.filter(ismertSor).map((r) => ({
    id: r.id,
    operation: r.operation as SyncQueueRow["operation"],
    entityType: r.entity_type as SyncQueueRow["entityType"],
    entityId: r.entity_id,
    payloadJson: r.payload_json,
    createdAt: r.created_at,
    attemptCount: r.attempt_count,
    lastError: r.last_error,
    lastAttemptAt: r.last_attempt_at,
    state: r.state as SyncState,
    /**
     * A REGI SOROKON EZ `undefined`, NEM `null`: az oszlop a sor keletkezese
     * UTAN kerult a tablaba, es a `SELECT *` ilyenkor is ad mezot -- de a
     * `??` kell ahhoz, hogy a tipus `null` legyen, ne `undefined`. A kettot a
     * `dependencyOf` nem kulonbozteti meg, de a tipus igen.
     */
    dependsOnOperationId: r.depends_on_operation_id ?? null,
    dependsOnTarget: r.depends_on_target ?? null,
    ownerUserId: r.owner_user_id ?? null,
    ownerName: r.owner_name ?? null,
    foreign: r.own === 0,
  }));
}

/**
 * KEZI UJRAPROBALAS: A MEGALLT SOR VISSZAKERUL A VARAKOZOK KOZE.
 *
 * A KISERLETSZAM NULLAZODIK, es ez nem kozmetika: e nelkul a nyolcas hatar a
 * kovetkezo bukasnal AZONNAL ujra elsulne, es a gomb semmit nem erne. A kezi
 * ujraprobalas azt jelenti, hogy egy EMBER azt mondja: a szerver rendben van.
 *
 * A varakoztatas belyege is torlodik, kulonben a sor a felórás backoff vegeig
 * meg akkor sem indulna el, amikor a szerelo epp most kerte.
 *
 * A `last_error` MEGMARAD: a lista tovabbra is mutassa, mi volt a baj, amig az
 * ujrakuldes eredmenye meg nem erkezik.
 */
export async function retryQueueRow(id: string): Promise<void> {
  const db = await offlineDatabase();
  await db.runAsync(
    `UPDATE sync_queue
        SET state = 'pending', attempt_count = 0, last_attempt_at = NULL
      WHERE id = ? AND ${OWN_ROW_SQL}`,
    [id],
  );
}
