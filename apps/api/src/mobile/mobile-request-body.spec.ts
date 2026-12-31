import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  dtoMezok,
  forras,
  kodSzoveg,
  mezok,
} from "./mobile-contract-source.js";

/**
 * AMIT A TELEFON A TÖRZSBEN KÜLD, AZ LÉTEZZEN A DTO-N.
 *
 * === A MÉRT HIBA, 2026-09-16 ===
 *
 * A telefonos jegy-nyitás MINDEN esetben elbukott volna, és nyolc zöld kapu
 * közül egyik sem látta. A képernyő `clientOperationId` mezőt küldött a
 * hibajegy törzsében; a `CreateServiceJobDto`-n ilyen mező NEM volt, a globális
 * `ValidationPipe` pedig `whitelist: true` ÉS `forbidNonWhitelisted: true`
 * (`app.configuration.ts`). Vagyis nem levágja a mezőt, hanem 400-zal elutasítja
 * az egész kérést: „property clientOperationId should not exist".
 *
 * Térerőnél ez azonnal látszott volna; térerő NÉLKÜL rosszabb: a bejelentés
 * bekerül a sorba, és a hálózat visszatértekor fut ugyanerre a 400-ra. A
 * szerelő addig azt látja, hogy a jegye „vár feltöltésre".
 *
 * === MIÉRT NEM FOGTA MEG SEMMI ===
 *
 * Az Expo app nem húzhatja be a munkatér csomagjait, tehát a kérés típusait
 * MÁSOLJA. A másolat ÖNMAGÁVAL konzisztens: a mobil typecheck azt méri, hogy a
 * képernyő a saját deklarációt helyesen tölti ki -- azt nem, hogy a deklaráció
 * igaz-e a szerverre. A `mobile-api-routes.spec.ts` az ÚTVONALAT veti össze, és
 * a saját fejlécében ki is mondja, hogy a törzset nem nézi. A
 * `mobile-response-mirror.spec.ts` a VÁLASZ mezőit méri. A KÉRÉS törzsére nem
 * volt semmi. Ez a fájl az.
 *
 * === AZ IRÁNY NEM SZIMMETRIKUS, ÉS EZ SZÁNDÉKOS ===
 *
 * A mobil mezői RÉSZHALMAZT alkotnak, nem egyenlő halmazt. A DTO-n állhat olyan
 * mező, amit csak a web küld (a jegynél például `assigneeIds` -- az iroda
 * delegál, a szerelő nem). Egyenlőséget követelve ez a guard minden webes
 * bővítésnél elbukna, és a következő ember a guardot venné ki, nem a hibát.
 *
 * A fordított irány NÉMA hiba: egy mező, amit a telefon küld és a DTO nem
 * ismer, 400-at ad, a telefonon pedig „nem sikerült" üzenetként jelenik meg.
 *
 * === A HATÁRA, KIMONDVA ===
 *
 * A MEZŐNEVEKET veti össze, nem a típusokat és nem a validátorokat: egy
 * `string` kontra `number` eltérés, vagy egy `@Matches` minta, amibe a telefon
 * értéke nem fér bele, átcsúszik rajta. PADLÓ, nem garancia -- de a mai hibát
 * megfogta volna, mert az NÉV volt.
 */
interface Par {
  mit: string;
  mobil: string;
  mobilNev: string;
  dto: string;
  dtoNev: string;
  /** Ismert mezők: ha ezek eltűnnek, a kiolvasás romlott el, nem a kód. */
  kontroll: readonly string[];
  /**
   * A POZITÍV KONTROLL KÜSZÖBE, PÁRONKÉNT. Alapból 2 és 3; egy EGY MEZŐS
   * kérés-törzsnél a közös küszöb egy HELYES kiolvasásra adna pirosat, és a
   * következő ember a küszöböt venné ki, nem a hibát keresné.
   */
  mobilMinimum?: number;
  dtoMinimum?: number;
}

const PAROK: readonly Par[] = [
  {
    // Vevői megkeresések on the phone (task beszerzes-s3): the quick entry; the DTO's header fields stand in its base
    mit: "vevői megkeresés felvétele",
    mobil: "../mobile/src/lib/sourcing/types.ts",
    mobilNev: "CreateSourcingRequestInput",
    dto: "src/sourcing-requests/dto/sourcing-request.dto.ts",
    dtoNev: "CreateSourcingRequestDto",
    kontroll: ["channel", "items", "contactName"],
  },
  {
    // the quick entry's one item, and the expected day saved with the "Megrendeltem" step
    mit: "vevői megkeresés tétele",
    mobil: "../mobile/src/lib/sourcing/types.ts",
    mobilNev: "SourcingItemInput",
    dto: "src/sourcing-requests/dto/sourcing-request.dto.ts",
    dtoNev: "SourcingItemDto",
    kontroll: ["description", "quotedPrice", "expectedArrivalOn"],
  },
  {
    mit: "vevői megkeresés tételének lépése",
    mobil: "../mobile/src/lib/sourcing/types.ts",
    mobilNev: "SourcingStatusInput",
    dto: "src/sourcing-requests/dto/sourcing-request.dto.ts",
    dtoNev: "SourcingStatusDto",
    kontroll: ["status", "fromStatus", "lostReason"],
  },
  {
    mit: "vevői megkeresés jegyzete",
    mobil: "../mobile/src/lib/sourcing/types.ts",
    mobilNev: "SourcingNoteInput",
    dto: "src/sourcing-requests/dto/sourcing-request.dto.ts",
    dtoNev: "SourcingNoteDto",
    kontroll: ["text", "channel"],
    mobilMinimum: 2,
    dtoMinimum: 2,
  },
  {
    // the employee's own day on the phone (t-20261201-jelenleti-sajat-nap): the manager's shape, on the own route
    mit: "saját jelenléti nap",
    mobil: "../mobile/src/lib/api/attendance.ts",
    mobilNev: "SaveMyAttendanceDayInput",
    dto: "src/attendance/dto/attendance.dto.ts",
    dtoNev: "SaveOwnAttendanceDayDto",
    kontroll: ["kind", "start", "end"],
  },
  {
    // a day's note, own and the manager's (t-20261201-jelenleti-sajat-nap): one field, one type for both routes
    mit: "jelenléti nap megjegyzése",
    mobil: "../mobile/src/lib/api/attendance.ts",
    mobilNev: "SaveAttendanceNoteInput",
    dto: "src/attendance/dto/attendance.dto.ts",
    dtoNev: "SaveAttendanceDayNoteDto",
    kontroll: ["note"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    // anyone's day on the phone, under attendance.manage (t-20261130-jelenleti-iv-mobil)
    mit: "jelenléti nap jelölése (kezelő)",
    mobil: "../mobile/src/lib/api/attendance.ts",
    mobilNev: "SaveAttendanceDayInput",
    dto: "src/attendance/dto/attendance.dto.ts",
    dtoNev: "SaveAttendanceDayDto",
    kontroll: ["kind", "start", "end"],
  },
  {
    mit: "hibajegy felvitele",
    mobil: "../mobile/src/lib/service-jobs/types.ts",
    mobilNev: "CreateServiceJobInput",
    dto: "src/service-jobs/dto.ts",
    dtoNev: "CreateServiceJobDto",
    /** Ismert mezők: ha ezek eltűnnek, a kiolvasás romlott el, nem a kód. */
    kontroll: ["title", "originAssetId"],
  },
  {
    mit: "eszköz felvitele",
    mobil: "../mobile/src/lib/api/assets.ts",
    mobilNev: "CreateAssetInput",
    dto: "src/service-assets/dto/asset.dto.ts",
    dtoNev: "CreateAssetDto",
    kontroll: ["name", "ownerType"],
  },
  {
    mit: "eszköz módosítása",
    mobil: "../mobile/src/lib/assets/asset-fields.ts",
    mobilNev: "UpdateAssetInput",
    dto: "src/service-assets/dto/asset.dto.ts",
    dtoNev: "UpdateAssetDto",
    kontroll: ["ownerType", "expectedUpdatedAt"],
  },
  {
    mit: "munkalap felvitele",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "CreateWorksheetInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "CreateWorksheetDto",
    kontroll: ["customerId", "departmentId"],
  },
  {
    /**
     * UJ ALEGYSEG FELVITELE HELYSZINEN (2026-09-25, Figma 8. kor, acrobot
     * dontese). A torzs NEVESITETT tipussal megy (`CreateWorksheetDepartmentInput`),
     * tehat PAR lett belole itt, nem a hivohelyek kozott.
     */
    mit: "alegység felvitele",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "CreateWorksheetDepartmentInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "CreateWorksheetDepartmentDto",
    kontroll: ["code", "name"],
  },
  {
    /**
     * A FELELŐSÖK ÁTÍRÁSA. 2026-09-17-én került ide, amikor a telefonra
     * megjött a kiosztás-szerkesztő: a lenti darabszám elmozdult, és a guard
     * saját üzenete kérte a döntést. A válasz IGEN, mert a törzs NEVESÍTETT
     * típussal megy -- tehát van mihez kötni.
     */
    mit: "hibajegy-fénykép felirata",
    mobil: "../mobile/src/lib/api/service-jobs.ts",
    mobilNev: "SetServiceJobDocumentCaptionInput",
    dto: "src/service-jobs/service-job-documents.dto.ts",
    dtoNev: "UpdateServiceJobDocumentCaptionDto",
    kontroll: ["caption"],
    /* EGY MEZOS TORZS: a kozos kuszob itt egy HELYES kiolvasasra adna pirosat. */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /**
     * AZ ESZKÖZ-FÉNYKÉP FELIRATA. 2026-09-18-án került ide, amikor a telefonra
     * megjött az eszköz-galéria feliratozása -- a lenti darabszám elmozdult, és
     * a guard saját üzenete kérte a döntést. A válasz IGEN, ugyanabból az
     * okból, mint a hibajegynél: a törzs NEVESÍTETT típussal megy.
     *
     * ÉS AMIÉRT KÜLÖN PÁR, NEM A HIBAJEGYÉ ÚJRAHASZNÁLVA: két külön végpont,
     * két külön DTO. Egy közös bejegyzés azt állítaná, hogy a kettő együtt
     * változik -- és amikor az egyik elmozdul, a guard a MÁSIKAT nevezné meg.
     */
    mit: "eszköz-fénykép felirata",
    mobil: "../mobile/src/lib/api/assets.ts",
    mobilNev: "SetAssetDocumentCaptionInput",
    dto: "src/service-assets/dto/asset.dto.ts",
    dtoNev: "UpdateAssetDocumentCaptionDto",
    kontroll: ["caption"],
    /* EGY MEZOS TORZS, ugyanazert, amiert a hibajegynel. */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    mit: "felelősök átírása",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "SetWorksheetAssigneesInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "SetWorksheetAssigneesDto",
    kontroll: ["userIds"],
    /**
     * EGY MEZŐS MIND A KÉT OLDALON. A kontroll ereje itt nem a darabszámból
     * jön, hanem a `kontroll` mezőből: az NÉV szerint mondja meg, hogy a
     * kiolvasás tényleg lát -- és egy rossz útvonalnál a `forras()`
     * hossz-ellenőrzése szól előbb.
     */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /**
     * UGYANAZ A CSALAD, MINT A FELELOSOK ATIRASA -- kulon par, mert kulon
     * vegpont es kulon DTO (`worksheets.controller.ts` `PUT :id/assets`).
     */
    mit: "érintett eszközök átírása",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "SetWorksheetAssetsInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "SetWorksheetAssetsDto",
    kontroll: ["assetIds"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /** Az általános karbantartás egy lépése (e8d15fd8): kiszerelés, szervizben, visszaszerelés, beüzemelés, a telefon idejével. */
    mit: "általános karbantartás lépése",
    mobil: "../mobile/src/lib/api/service-jobs.ts",
    mobilNev: "RecordMaintenanceStepInput",
    dto: "src/service-jobs/dto.ts",
    dtoNev: "RecordMaintenanceStepDto",
    kontroll: ["step", "at"],
    mobilMinimum: 2,
    dtoMinimum: 2,
  },
  {
    /** A karbantartás kezdése a telefonon (593d8014): a telefon ideje. */
    mit: "karbantartás kezdése",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "StartWorksheetWorkInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "StartWorksheetWorkDto",
    kontroll: ["at"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /** A karbantartás befejezése (593d8014): a leírás, és a kezdés ideje, ha a kezdés a sorban még nem ért be. */
    mit: "karbantartás befejezése",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "FinishWorksheetWorkInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "FinishWorksheetWorkDto",
    kontroll: ["at", "startedAt", "description"],
    mobilMinimum: 3,
    dtoMinimum: 3,
  },
  {
    /**
     * A MUNKALAP ALAIRASA -- ES EZ A PAR EGY KET-PR-ES SZETVALASZTAS MIATT KELL.
     *
     * A belsos alairas SZERVER-oldala (852) es a TELEFON gombja (854) ket kulon
     * korben keszult, es a ketto kozott EGYETLEN kapcsolodasi pont van: a
     * `signSelf` mezo NEVE. Mind a ket oldalon sztring, tehat egy elgepeles
     * barmelyik oldalon forditasidoben NEMA -- a keres kimegy, a szerver a
     * mezot nem ismeri fel, es a nev nelkuli agra fut. A hiba hangos, de CSAK
     * telefonon derul ki.
     *
     * A KONTROLLBAN KET MEZO ALL: a `signSelf` a belsos ag, a `signerUserId` a
     * partner-ag. Ha barmelyik kiesik a kiolvasasbol, a par ket ures halmazt
     * vetne ossze, zolden.
     */
    mit: "munkalap aláírása",
    mobil: "../mobile/src/lib/api/worksheets.ts",
    mobilNev: "SignWorksheetInput",
    dto: "src/worksheets/dto/worksheet.dto.ts",
    dtoNev: "SignWorksheetVersionDto",
    kontroll: ["signSelf", "signerUserId"],
    mobilMinimum: 4,
    dtoMinimum: 5,
  },
  {
    /**
     * ANYAGIGENYLES A MUNKALAPROL, MOBIL SZELET (2026-09-23). A torzs
     * NEVESITETT tipussal megy (`CreateMaterialRequestInput`), tehat PAR lett
     * belole itt, nem a hivohelyek kozott.
     */
    mit: "anyagigénylés felvitele",
    mobil: "../mobile/src/lib/api/material-requests.ts",
    mobilNev: "CreateMaterialRequestInput",
    dto: "src/material-requests/dto/material-request.dto.ts",
    dtoNev: "CreateMaterialRequestDto",
    kontroll: ["items"],
    /* EGY MEZOS TORZS mind a ket oldalon, ugyanugy, mint a felelosok atirasanal. */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  /**
   * ANYAGIGÉNY V2 ON THE PHONE (2026-10-02): the three actions that carry a
   * body. Each is a one-field body on both sides.
   */
  {
    mit: "anyagigény részleges beérkezése",
    mobil: "../mobile/src/lib/material-requests/types.ts",
    mobilNev: "MaterialRequestReceiveItemsInput",
    dto: "src/material-requests/dto/material-request.dto.ts",
    dtoNev: "MaterialRequestReceiveItemsDto",
    kontroll: ["items"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    mit: "anyagigény átadása",
    mobil: "../mobile/src/lib/material-requests/types.ts",
    mobilNev: "MaterialRequestReassignInput",
    dto: "src/material-requests/dto/material-request.dto.ts",
    dtoNev: "MaterialRequestReassignDto",
    kontroll: ["handlerId"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    mit: "anyagigény megjegyzése",
    mobil: "../mobile/src/lib/material-requests/types.ts",
    mobilNev: "MaterialRequestCommentInput",
    dto: "src/material-requests/dto/material-request.dto.ts",
    dtoNev: "MaterialRequestCommentDto",
    kontroll: ["body"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /**
     * AKVARIUM FELVITELE, MOBIL SZELET (2026-09-24, murena, Balazs 13:01-i
     * dontese). A torzs NEVESITETT tipussal megy (`CreateAquariumInput`),
     * tehat PAR lett belole itt, nem a hivohelyek kozott.
     *
     * A DTO OLDALON EGY MEZO MODOSULT EMIATT: a `systemVolumeIsManual`
     * eredetileg tipusjeloles nelkul allt (`= false;`), es a `dtoMezok()`
     * kiolvasasa KETTOSPONTOT var a mezonev utan -- tipusjeloles nelkul
     * NEMAN kimaradt volna, es ez a par HAMIS pirosat adott volna ra ("a
     * telefon olyan mezot kuld, amit a DTO nem ismer"), holott a mezo
     * letezik. A javitas `: boolean` hozzaadasa, viselkedest nem valtoztat.
     */
    mit: "akvárium felvitele",
    mobil: "../mobile/src/lib/api/aquariums.ts",
    mobilNev: "CreateAquariumInput",
    dto: "src/aquariums/dto/aquarium.dto.ts",
    dtoNev: "CreateAquariumDto",
    kontroll: ["ownershipType", "name"],
  },
  {
    /**
     * AKVARIUM ESZKOZ FELVITELE, LISTA+ADATLAP KOR (2026-09-24, acrobot
     * 14:13-i dontese: "felvitel lista nelkul nem adhato ki"). Kulon vegpont
     * (`POST /aquariums/:id/equipment`), kulon DTO -- nem az akvarium
     * letrehozas DTO-ja.
     *
     * UGYANAZ A HIBA MEGISMETLODOTT VOLNA, MINT A `systemVolumeIsManual`-nal:
     * a `quantity = 1;` tipusjeloles nelkul allt, a `dtoMezok()` kiolvasasa
     * pedig kettospontot var a mezonev utan. Ugyanazzal a lepessel javitva
     * (`: number` hozzaadasa), amit murena a szomszed parnal tett.
     */
    mit: "akvárium eszköz felvitele",
    mobil: "../mobile/src/lib/api/aquariums.ts",
    mobilNev: "CreateAquariumEquipmentInput",
    dto: "src/aquariums/dto/aquarium.dto.ts",
    dtoNev: "CreateAquariumEquipmentDto",
    kontroll: ["kind"],
    /* A KOZOS MEZO A `kind` -- a tobbi opcionalis mindket oldalon. */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /**
     * VIZMERESI ALKALOM FELVITELE, VIZERTEKEK KOR (2026-09-24, murena #1055-os
     * API-ja + a mobil felviteli kepernyo). A torzs NEVESITETT tipussal megy
     * (`CreateAquariumMeasurementInput`), tehat PAR lett belole itt.
     */
    mit: "vízmérési alkalom felvitele",
    mobil: "../mobile/src/lib/api/aquariums.ts",
    mobilNev: "CreateAquariumMeasurementInput",
    dto: "src/aquariums/dto/aquarium-measurement.dto.ts",
    dtoNev: "CreateAquariumMeasurementDto",
    kontroll: ["values"],
    /* A KOZOS KOTELEZO MEZO A `values` -- a tobbi (measuredAt, source,
       notes, clientOperationId) mindket oldalon opcionalis. */
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    /**
     * AZ ÜZEMELTETÉSI NAPLÓ BEJEGYZÉSÉNEK RÖGZÍTÉSE (2026-11-13, task os-uzemeltetesi-naplo, S2c). A törzs NEVESÍTETT típussal megy
     * (`CreateOperationsEntryInput`), tehát PÁR lett belőle itt. A telefon egy külön, import nélküli fájlban tartja a típust
     * (`lib/operations-log/types.ts`), hogy a tiszta logika a hálózati kliens nélkül fordulhasson.
     */
    mit: "üzemeltetési napló bejegyzés rögzítése",
    mobil: "../mobile/src/lib/operations-log/types.ts",
    mobilNev: "CreateOperationsEntryInput",
    dto: "src/operations-log/dto/operations-log-entry.dto.ts",
    dtoNev: "CreateOperationsLogEntryDto",
    kontroll: ["templateId", "templateFieldKeys"],
  },
  /**
   * AZ ÜZENETEK A TELEFONON (2026-10-05, kártya 51d7aba0): a küldés, az új
   * beszélgetés és az olvasottnak jelölés. Mindhárom nevesített típussal megy.
   */
  {
    mit: "üzenet küldése",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "SendMessageInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "SendMessageDto",
    kontroll: ["text", "clientMessageId"],
    /* KÉT MEZŐS TÖRZS mindkét oldalon: a szöveg és a kliens-azonosító. */
    dtoMinimum: 2,
  },
  {
    mit: "új beszélgetés",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "CreateConversationInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "CreateConversationDto",
    kontroll: ["memberIds"],
  },
  {
    mit: "olvasottnak jelölés",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "MarkReadInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "MarkReadDto",
    kontroll: ["messageId"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  /** A 2. fázis (2026-10-05): a saját üzenet szerkesztése és a reakció. */
  {
    mit: "üzenet szerkesztése",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "EditMessageInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "EditMessageDto",
    kontroll: ["text"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    mit: "reakció",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "ReactionInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "ReactionDto",
    kontroll: ["reaction"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  /** A 3. fázis (2026-10-05): a továbbítás és az értesítési beállítás. */
  {
    mit: "továbbítás",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "ForwardMessageInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "ForwardMessageDto",
    kontroll: ["conversationId", "clientMessageId"],
    mobilMinimum: 2,
    dtoMinimum: 2,
  },
  {
    mit: "értesítési beállítás",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "NotificationSettingInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "NotificationSettingDto",
    kontroll: ["mode"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  /** A 4. fázis (2026-10-05): kapcsolás munkalaphoz vagy hibajegyhez, és tag felvétele. */
  {
    mit: "kapcsolás",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "LinkContextInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "LinkContextDto",
    kontroll: ["type", "id"],
    mobilMinimum: 2,
    dtoMinimum: 2,
  },
  {
    mit: "tag felvétele",
    mobil: "../mobile/src/lib/api/messages.ts",
    mobilNev: "AddMembersInput",
    dto: "src/messages/dto/messages.dto.ts",
    dtoNev: "AddMembersDto",
    kontroll: ["userIds"],
    mobilMinimum: 1,
    dtoMinimum: 1,
  },
  {
    mit: "piszkozat elfogadása",
    mobil: "../mobile/src/lib/service-drafts/types.ts",
    mobilNev: "AcceptServiceDraftInput",
    dto: "src/service-drafts/service-drafts.controller.ts",
    dtoNev: "AcceptDraftDto",
    kontroll: ["departmentId", "reporterPersonName"],
    mobilMinimum: 2,
    dtoMinimum: 2,
  },
];

/**
 * A FORRASOLVASOK A `mobile-contract-source.ts` MODULBAN ALLNAK, ES NEM ITT.
 *
 * Ket orzo hasznalja oket: ez, es a `mobile-request-call-site.spec.ts`, ami a
 * HIVAS helyen kiirt kulcsokat meri. Ket masolat az elso napon egyezne, es
 * utana elcsuszna -- pontosan az a hiba, amit ezek az orzok kerülnek.
 */

/**
 * AMIT EZ AZ ORZO NEM FED LE, KIMONDVA -- ES EGY SZAM, AMI SZOL, HA NO A LISTA.
 *
 * A fenti parok NEVESITETT tipusokat vetnek ossze. A telefon nehany irasa
 * viszont HELYBEN megirt objektum-tipussal megy (`{ to, note }`, `{ body }`,
 * `{ id, description, quantity, unit }`), es azoknak nincs mihez kotni a
 * nevuket. Ezeket ma nem meri semmi.
 *
 * A LISTA NEM MARADHAT CSENDBEN: ha egy UJ iras-hivas keletkezik, ez a szam
 * elmozdul, es a teszt megnevezi, hogy dontesre var -- vagy par lesz belole
 * fent, vagy tudatosan itt marad. Enelkul a kovetkezo uj mezo pontosan ugyanigy
 * menne at nyolc zold kapun, mint 2026-09-17-en a `clientOperationId`.
 *
 * MIERT A SZAM ES NEM A NEVEK: egy nev-lista karbantartasa maga is elavul, es a
 * hianyat semmi nem jelzi. Egy szam viszont NEM tud csendben elavulni.
 */
/**
 * 2026-09-18: 13 -> 14. Az új hívás az ESZKÖZ fényképének FELIRATA
 * (`setAssetDocumentCaption`). A guard saját üzenete kérte a döntést, és a
 * válasz IGEN: a törzs NEVESÍTETT típust kapott
 * (`SetAssetDocumentCaptionInput`), tehát PÁR lett belőle fent.
 *
 * ÉS EZ A GUARD PONTOSAN AZT TETTE, AMIÉRT MEGÍRTÁK: a mai munkám a mobil
 * tükrét és a képernyőt írta át, és a beégetett szám volt az EGYETLEN, ami
 * megállított, hogy a törzsről is döntsek. Sem a fordító, sem a mobil
 * teszt-készlet nem szólt volna -- a 2026-09-17-i `clientOperationId` pontosan
 * ugyanígy ment át nyolc zöld kapun.
 */
/**
 * 2026-09-17: 12 -> 13. Az új hívás a hibajegy fényképének FELIRATA
 * (`setServiceJobDocumentCaption`). A guard saját üzenete kérte a döntést, és a
 * válasz IGEN: a törzs NEVESÍTETT típust kapott
 * (`SetServiceJobDocumentCaptionInput`), tehát PÁR lett belőle fent -- nem a
 * „nem mérjük" halmazba került. Egy mezős törzs, ezért a páron a küszöbök
 * EGYRE mennek: a közös kettes-hármas küszöb egy HELYES kiolvasásra adna
 * pirosat.
 */
/**
 * 2026-09-17: 11 -> 12. Az új hívás a munkalap FELELŐSEINEK átírása
 * (`setWorksheetAssignees`). NEM csak a szám mozdult: a törzs nevesített
 * típust kapott (`SetWorksheetAssigneesInput`), és PÁR is lett belőle fent --
 * vagyis a hívás nem a „nem mérjük" halmazba került.
 */
/**
 * 2026-09-21: 14 -> 15. Az uj hivas az ATADAS jelolese
 * (`setWorksheetHandedOver`, `lib/api/worksheets.ts`). A guard sajat uzenete
 * kerte a dontest, es a valasz NEM: a torzs HELYBEN kiirt kulcs
 * (`{ handedOver }`), nincs nevesitett tipusa, tehat nincs mihez PARBA
 * allitani itt. A hivas ettol nem meretlen: a szomszed orzo a HIVOHELYEK
 * kozott meri, kulcs szerint, a `SetWorksheetHandedOverDto`-hoz.
 *
 * Ez tehat az az eset, amit a ket szam kulon mozgasarol szolo jegyzet lent
 * leir, csak FORDITVA: itt MIND A KETTO mozdult (a hivas a `lib/api`-ban van),
 * de PAR csak az egyikben lett belole.
 */
/**
 * 2026-09-21: 15 -> 16. Az uj hivas a KIKULDES ALAIRASRA
 * (`sendWorksheetForSignature`, `lib/api/worksheets.ts`). A guard sajat
 * uzenete kerte a dontest, es a valasz UGYANAZ, mint az atadasnal: NEM. A
 * torzs HELYBEN kiirt kulcs (`{ signerUserId }`), nincs nevesitett tipusa,
 * tehat nincs mihez PARBA allitani ITT.
 *
 * A HIVAS ETTOL NEM MERETLEN, es ezt ki kell mondani, kulonben a kovetkezo
 * olvaso hianynak veszi: a szomszed orzo a HIVOHELYEK kozott meri, kulcs
 * szerint, a `SendWorksheetForSignatureDto`-hoz -- oda fel is vettem.
 */
/**
 * 2026-09-23: 16 -> 17. Az uj hivas az ANYAGIGENYLES FELVITELE
 * (`createMaterialRequest`, `lib/api/material-requests.ts`). A guard sajat
 * uzenete kerte a dontest, es a valasz IGEN: a torzs NEVESITETT tipussal megy
 * (`CreateMaterialRequestInput`), tehat PAR lett belole fent.
 */
/**
 * 2026-09-24: 17 -> 18. Az uj hivas az AKVARIUM FELVITELE
 * (`createAquarium`, `lib/api/aquariums.ts`). A guard sajat uzenete kerte a
 * dontest, es a valasz IGEN: a torzs NEVESITETT tipussal megy
 * (`CreateAquariumInput`), tehat PAR lett belole fent.
 */
/**
 * 2026-09-24: 18 -> 19. Az uj hivas az AKVARIUM ESZKOZ FELVITELE
 * (`addAquariumEquipment`, `lib/api/aquariums.ts`, lista+adatlap kor). A
 * torzs NEVESITETT tipussal megy (`CreateAquariumEquipmentInput`), tehat
 * PAR lett belole fent.
 */
/**
 * 2026-09-24: 19 -> 20. Az uj hivas a VIZMERESI ALKALOM FELVITELE
 * (`createAquariumMeasurement`, `lib/api/aquariums.ts`, vizertekek kor). A
 * torzs NEVESITETT tipussal megy (`CreateAquariumMeasurementInput`), tehat
 * PAR lett belole fent.
 */
/**
 * 2026-09-25: 21 -> 22. KET UJ HIVAS EGYSZERRE, KET KULON PR-BOL, EGY
 * REBASE-BEN TALALKOZVA: `setWorksheetAssets` (Erintett eszkozok kartya) es
 * `createWorksheetDepartment` (Uj alegyseg inline urlap). Mindketto
 * nevesitett tipussal megy, mindketto PAR fent.
 */
/**
 * 2026-10-02: 22 -> 25. Anyagigény V2 on the phone: `receiveMaterialRequestItems`,
 * `reassignMaterialRequest`, `commentOnMaterialRequest`. All three go with a
 * named type, all three are PAIRS above.
 */
/**
 * 2026-10-05: 25 -> 28. Az Üzenetek a telefonon: `sendMessage`,
 * `createConversation`, `markConversationRead`. Mind a három nevesített
 * típussal megy, mind a három PÁR fent.
 */
// 2026-10-05: 28 -> 30, az Üzenetek 2. fázisa: szerkesztés és reakció, mindkettő párral
// 2026-10-05: 30 -> 32, az Üzenetek 3. fázisa: továbbítás és értesítési beállítás, mindkettő párral
// 2026-10-05: 32 -> 34, az Üzenetek 4. fázisa: kapcsolás és tag felvétele, mindkettő párral
// 2026-10-06: 34 -> 35, a Cápasuli piszkozat elfogadása a telefonon (kártya 49210cdd), párral;
// az elvetésnek nincs törzse
// 2026-11-13: 35 -> 36, a saját jelenléti jelölés a telefonon (os-jelenleti-iv, S3b), párral; a törlésnek nincs törzse
// 2026-11-13: 36 -> 37, az üzemeltetési napló bejegyzés rögzítése a telefonon (task os-uzemeltetesi-naplo, S2c), párral;
// a kép feltöltése multipart (FormData), nem JSON-törzs, ide nem számít
// 2026-11-30: 37 -> 38, bármely munkatárs napjának jelölése a telefonon, attendance.manage joggal
// (t-20261130-jelenleti-iv-mobil), párral; a visszaállításnak (DELETE) nincs törzse
// 2026-11-30: 38 -> 40, a karbantartás kezdése és befejezése a telefonon (593d8014), mindkettő párral; a fázisos kép multipart
// 2026-11-30: 40 -> 41, az általános karbantartás egy lépése a telefonon (e8d15fd8), párral; a szerviz munkalap multipart
// 2026-12-01: 41 -> 43, a nap megjegyzése a telefonon, a saját és a kezelői úton (t-20261201-jelenleti-sajat-nap), egy
// párral (SaveAttendanceNoteInput); a saját nap törzse ugyanaz a hívás, mint eddig, csak bővebb párral
// 2026-12-15: 43 -> 47, a vevői megkeresések a telefonon (task beszerzes-s3): felvétel, a tétel várható napja, a lépés
// és a jegyzet; mind a négy nevesített típussal megy, mind a négy PÁR fent
const IRAS_HIVASOK_MA = 47;

describe("a mobil kérés-törzsei a szerver DTO-ihoz mérve", () => {
  it(`ma pontosan ${IRAS_HIVASOK_MA} JSON-törzset küld a telefon`, () => {
    const konyvtar = "../mobile/src/lib/api";
    const fajlok = readdirSync(konyvtar).filter(
      (f) => f.endsWith(".ts") && !f.endsWith(".spec.ts"),
    );
    // POZITIV KONTROLL: rossz konyvtarnal a szamlalas nullat adna, es egy
    // nullara allitott varakozas mellett ez zolden atmenne.
    assert.ok(fajlok.length >= 4, `gyanúsan kevés fájl: ${fajlok.join(", ")}`);
    let db = 0;
    for (const f of fajlok) {
      const t = kodSzoveg(readFileSync(`${konyvtar}/${f}`, "utf8"));
      db += t.split("body: JSON.stringify").length - 1;
    }
    assert.equal(
      db,
      IRAS_HIVASOK_MA,
      "a telefon írás-hívásainak száma megváltozott. Ha ÚJ hívás született, " +
        "döntsd el, hogy bekerül-e a fenti párok közé (nevesített típusnál igen), " +
        "és csak azután írd át ezt a számot.",
    );
  });

  for (const par of PAROK) {
    it(`POZITÍV KONTROLL: a(z) ${par.mit} két halmaza nem üres`, () => {
      const mobilMezok = mezok(forras(par.mobil), par.mobilNev);
      const dto = dtoMezok(forras(par.dto), par.dtoNev);
      /**
       * A MOBIL KÜSZÖB IS PÁRONKÉNT ÁLL: egy egy mezős kérés-törzsnél a `>= 2`
       * ugyanúgy hamis pirosat adna, mint a DTO oldalán a `>= 3`.
       */
      const mobilMinimum = par.mobilMinimum ?? 2;
      const dtoMinimum = par.dtoMinimum ?? 3;
      assert.ok(
        mobilMezok.size >= mobilMinimum,
        `mobil oldal: ${[...mobilMezok]}`,
      );
      assert.ok(dto.size >= dtoMinimum, `DTO oldal: ${[...dto]}`);
      for (const ismert of par.kontroll)
        assert.ok(
          dto.has(ismert),
          `a DTO kiolvasásából hiányzik egy ISMERT mező (${ismert}): ${[...dto].sort().join(", ")}`,
        );
    });

    it(`a(z) ${par.mit} minden küldött mezője létezik a DTO-n`, () => {
      const mobilMezok = mezok(forras(par.mobil), par.mobilNev);
      const dto = dtoMezok(forras(par.dto), par.dtoNev);
      const ismeretlen = [...mobilMezok].filter((m) => !dto.has(m)).sort();
      assert.deepEqual(
        ismeretlen,
        [],
        `a telefon olyan mezőt küld, amit a DTO nem ismer -- a ValidationPipe ` +
          `(whitelist + forbidNonWhitelisted) ezt 400-zal utasítja el: ${ismeretlen.join(", ")}`,
      );
    });
  }
});
