import { serviceJobReporterName } from "@acropora/types";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { partnerScopeOf } from "../auth/partner-scope.util.js";
import { TicketMailService } from "../notifications/mail/ticket-mail.service.js";
import { hiddenRowsWhere } from "../common/hidden-rows.js";
import { serviceJobVisibilityWhere } from "./service-job-visibility.js";
import { ertesitendoDelegaltak } from "./ertesitendo-delegaltak.js";
import { mayWriteServiceJob } from "./service-job-write-scope.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import {
  descriptionEditBlockerMessage,
  descriptionEditBlocker,
} from "./description-edit-boundary.js";
import { mayAssignUnit } from "./visibility-assignment.js";
import { serviceJobNoun } from "./service-job-noun.js";
import { needsWorksheetFacts, statusFields } from "./common-status-where.js";

import {
  applyMaintenanceStep,
  commonJobStatus,
  hasPermission,
  MAINTENANCE_STEP_LABELS,
  PERMISSIONS,
  personDisplayName,
  serviceJobTimeline,
  type ServiceJobDetail,
  type ServiceJobListItem,
  type ServiceJobListFacets,
  type ServiceJobListResponse,
  partnerServiceJobDetail,
  partnerServiceJobListItem,
  type ServiceJobPartnerDetail,
} from "@acropora/types";

import type {
  CreateServiceJobDto,
  MoveServiceJobDto,
  ServiceJobListQueryDto,
  SetServiceJobAssigneesDto,
  RecordMaintenanceStepDto,
  SetMaintenanceKindDto,
  SetServiceJobPlacementDto,
  UpdateServiceJobFieldsDto,
} from "./dto.js";
import { normalizeAssetIds } from "../common/assets-in-department.js";
import { normalizeAssigneeIds } from "../common/service-assignment.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import {
  nextServiceJobNumber,
  serviceJobNumberPrefix,
} from "./service-job-number.js";
import { mayWorksheetJoinTicket } from "../common/worksheet-under-ticket.js";
import { sumWorksheetLaborHours } from "../worksheets/worksheet-labor.js";
import {
  worksheetsBlockingTicketClose,
  type TicketCloseBlockReason,
} from "../common/worksheet-signature-gate.js";
import {
  allowedServiceJobSteps,
  isServiceJobStepAllowed,
} from "./service-job-transitions.js";
import {
  maintenanceBlock,
  type MaintenanceBlockedAction,
} from "./maintenance-guard.js";
import { serviceJobSource } from "./service-job-source.js";
import { createdDayRange } from "../worksheets/worksheet-created-range.js";
import {
  LIST_PAGE_SIZE,
  ServiceJobsRepository,
} from "./service-jobs.repository.js";

@Injectable()
export class ServiceJobsService {
  constructor(
    private readonly repository: ServiceJobsRepository,
    /**
     * AZ ERTESITO ELHAGYHATO, ugyanazzal az indokkal, mint a munkalapnal: a
     * modul hat meglevo specje allitja elo ezt a szolgaltatast, es egyik sem
     * kuld ertesitest. Kotelezove teve mind a hatot at kellene irni, holott
     * egyikuk targya sem ez.
     *
     * AMI VISZONT NEM MARADT KIMONDATLAN: egy elhagyhato fuggoseg NEMA. Ha a
     * modul elfelejtene bekotni, a delegalas lefutna, ertesites nelkul, es
     * semmi nem szolna rola. Ezert all ra kulon allitas
     * (`service-job-assignees.spec.ts`, "a modul bekoti az ertesitot"), ami a
     * modul metaadatat olvassa -- nem azt, hogy a mezo letezik.
     */
    @Optional() private readonly notifications?: NotificationsService,
    /**
     * A LEVELEZO UGYANUGY ELHAGYHATO, mint az ertesito, es ugyanabbol az okbol:
     * a felvitel nem bukhat el attol, hogy a levelezes nincs bekotve.
     *
     * ES UGYANUGY NEMA, ha a modul elfelejti: ezert all ra kulon allitas, ami a
     * modul metaadatat olvassa, nem azt, hogy a mezo letezik.
     */
    @Optional() private readonly ticketMail?: TicketMailService,
  ) {}

  private readonly logger = new Logger(ServiceJobsService.name);

  /**
   * A DELEGALTAK MAR ITT KIOSZTHATOK, es ez nem kenyelmi rovidites.
   *
   * Az iroda nyitja a jegyet a szervizesnek: a delegalas abban a pillanatban
   * ismert, amikor a jegy megszuletik. Kulon lepesre bizva a felvivo azt hiszi,
   * kiadta a munkat, kozben a jegy senki listajan nem jelenik meg -- es errol
   * semmi nem szol, mert a delegalatlan jegy nem hibas allapot.
   *
   * A KOLLEGAK ELLENORZESE A LETREHOZAS ELOTT FUT: egy ismeretlen azonosito igy
   * NEM hoz letre semmit, ahelyett hogy egy mar megszuletett jegyet hagyna
   * delegalatlanul. Ugyanaz a sorrend, mint a munkalapnal.
   */
  async create(
    input: CreateServiceJobDto,
    actor: AuthenticatedUser | string,
    now: Date = new Date(),
  ) {
    const actorUserId = typeof actor === "string" ? actor : actor.id;
    const partnerScope =
      typeof actor === "string"
        ? { kind: "internal" as const }
        : partnerScopeOf(actor);
    /**
     * A HELYSZINI BEJELENTES KULCSA A LEGELSO KERDES, MINDEN MAS ELOTT.
     *
     * A telefon terero nelkul sorba teszi a jegyet, es a sor a halozati hibat
     * SZANDEKOSAN ujraprobalja -- offline az a normalis allapot. Epp ott lehet
     * viszont, hogy ez a metodus MAR lefutott, es csak a valasz veszett el.
     * Kulcs nelkul az ujrakuldes MASODIK jegyet nyitna ugyanarrol a hibarol.
     *
     * ES MIERT ITT, NEM A TARBAN (az eszkoznel ott all): harom dolog tortenne
     * meg fololegesen, es a HARMADIK nem is artalmatlan.
     *   - a delegaltak ujra-ellenorzese: egy felesleges kor,
     *   - egy JEGYSZAM elhasznalasa: a sorszam a kereses utan tovabb lep,
     *   - ES UJABB ERTESITES a delegaltaknak ugyanarrol a jegyrol. Az mar a
     *     kollega telefonjan csorren meg masodszor, ugyanarra a munkara.
     *
     * A KERESES NEM ONMAGABAN A VEDELEM: ket parhuzamos keres a kereses es a
     * beszuras kozott elcsuszhat. Azt az esetet az EGYEDI INDEX vagja el, es a
     * tar `create` metodusa forditja vissza ugyanarra a valaszra.
     */
    const kulcs = input.clientOperationId?.trim() || null;
    if (kulcs) {
      const meglevo = await this.repository.byClientOperationId(kulcs);
      if (meglevo) return meglevo;
    }

    const assigneeIds = normalizeAssigneeIds(input.assigneeIds ?? []);
    // who does the work is ours to decide; an empty list is what the web editor always sends
    if (typeof actor !== "string" && assigneeIds.length > 0)
      requireInternalWriter(actor, "Felelős megadása");
    await this.requireAssignableUsers(assigneeIds);

    const year = now.getFullYear();
    // a szám a létrehozáskor kapott FAJTA szerint keletkezik: a karbantartási lap KT-, a hibajegy HJ-sorozatból (Balázs, 2026-11-18)
    const numberKind = input.kind ?? "REPAIR";
    const noun = serviceJobNoun(numberKind);
    const last = await this.repository.lastNumberOfYear(
      serviceJobNumberPrefix(year, numberKind),
    );
    /**
     * AMIT A TELEFON NEM TUD MEGADNI, AZT AZ ESZKOZBOL VEZETJUK LE.
     *
     * A helyszinen a szerelo EGY eszkoz elott all, es abbol a partner es a
     * helyszin mar kovetkezik. A megadott ertek viszont ELSOBBSEGET elvez: ez
     * a mezo POTOL, nem felulir.
     */
    const honnan = input.originAssetId?.trim() || null;
    const eredet = honnan
      ? await this.repository.placementOfAsset(honnan)
      : null;
    if (honnan && !eredet) {
      if (partnerScope.kind === "customer") {
        throw new BadRequestException(
          `${noun.accusativeCapital} csak a saját cégéhez lehet nyitni.`,
        );
      }
      throw new BadRequestException(
        `A megadott eszköz nem található, ezért nem tudom, hova tartozik a ${noun.short}.`,
      );
    }
    /*
      MEGKÜLÖNBÖZTETVE TÁROLVA, MERT A LENTI KAPUNAK KELL: ez a MEGADOTT
      (nem az eszközből levezetett) partner, mielőtt a `|| eredet?.customerId`
      elfedné, honnan jött a végleges érték.
    */
    const explicitCustomerId = input.customerId?.trim() || null;
    let customerId = explicitCustomerId || eredet?.customerId || null;
    if (partnerScope.kind === "customer") {
      if (customerId !== null && customerId !== partnerScope.customerId)
        throw new BadRequestException(
          `${noun.accusativeCapital} csak a saját cégéhez lehet nyitni.`,
        );
      customerId = partnerScope.customerId;
    }
    if (partnerScope.kind === "supplier")
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    // A karbantartási lap belső tétel (a Karbantartás menü, a szerződés, a TIG): a partner a javítási hibajegyet nyithatja. A PARTNER_SERVICE szerep a `service.manage` jogot is viseli, ezért
    // a kérés eddig átment, és a felelősök "Új hibajegyet nyitott" push-t kaptak a karbantartási lapról (hibajegy-maradek lista, acrobot 56144).
    if (partnerScope.kind === "customer" && input.kind === "MAINTENANCE")
      throw new BadRequestException(
        "Karbantartási lapot csak a szerviz nyithat: a partner javítási hibajegyet nyithat.",
      );

    /**
     * AZ EREDET-ESZKOZ ES A JEGY PARTNERE NEM MONDHAT ELLENT EGYMASNAK.
     *
     * BALAZS DONTESE, 2026-09-21 10:48:51 UTC (Discord, fo csatorna,
     * message_id 1551545743054082049), szo szerint: "utasitsa el. johet a
     * kovetkezo". A kerdes az volt, mi tortenjen, ha valaki MASIK partner
     * gepet ad meg egy hibajegy eredetekent.
     *
     * === EZ EGY KORABBI, SZANDEKOS VISELKEDEST IR AT ===
     *
     * A fenti "POTOL, nem felulir" elv VALTOZATLANUL all, es nem is szabad
     * elvenni: a helyszinen a szerelo tenyleg nem tud partnert megadni, es
     * akkor az eszkozbol kell levezetni. Amit ez a kapu elutasit, az nem a
     * POTLAS, hanem a ket ertek ELLENTMONDASA. Harom eset van, es csak a
     * harmadik hibas:
     *
     *   csak eszkoz               az eszkozbol jon a partner       -- marad
     *   csak partner              nincs mit osszevetni             -- marad
     *   mind a ketto, ES ELTER    ELUTASITAS
     *
     * === MIERT A HELYSZINHEZ VISZONYITUNK, NEM AZ ESZKOZ SAJAT customerId-JEHEZ ===
     *
     * Audit-lelet (2026-09-24, kanban f5e6f34d, ugyanaz a csapda, mint a
     * szerzodes-tetel eszkozvalasztojanal, #1077): az `eredet.customerId` az
     * ESZKOZ SAJAT, denormalizalt mezoje. Ha ugyanahhoz a valos partnerhez
     * (pl. duplikalt Allatkert-rekord) KET `Customer` sor tartozik, ez a mezo
     * es az eszkoz VALODI helyszine (`eredet.departmentId`) szetcsuszhat --
     * es a regi `!==` osszevetes mindig a rossz oldalra dolt: elutasitotta
     * azt is, amit a helyszin szerint helyesen kellett volna engednie.
     *
     * A megoldas ugyanaz az irany, mint a #1077-ben: a HELYSZIN alapjan
     * dontunk (`departmentBelongsToCustomer`), nem az eszkoz sajat mezoje
     * alapjan. Ha az eszkoznek (kivetelesen) nincs helyszine, a regi
     * customerId-osszevetes marad a tartalek -- lasd lent.
     *
     * === A NEGYEDIK ESET, AMI NEM ELLENTMONDAS: A GAZDATLAN ESZKOZ ===
     *
     * Ha az eszkoznek NINCS tulajdonosa (`eredet.customerId === null`) ES
     * nincs helyszine sem, nincs mivel osszevetni -- egy HIANYT tolt ki a
     * megadott partner, es pontosan erre valo a potlas. Ezt a sort tehat
     * atengedjuk, es ez a legkozelebbi teveszes: egy `!=` osszevetes null
     * mellett elutasitana, es epp a POTLAST venne el.
     *
     * === MIERT ELUTASITAS, ES NEM CSENDES FIGYELMEN KIVUL HAGYAS ===
     *
     * Ez nem tamadas, hanem ELGEPELES: egy belsos kollega a teljes listabol
     * valaszt, a jegy partnere kozben mas ceg. Az elutasitas AZONNAL latszik
     * es javithato; ha az eszkozt csendben hagynank el, a jegy letrejonne, es
     * senki nem tudna meg, hogy hianyzik rola a gep.
     *
     * === A HELYE: A MEGADOTT ERTEKEN MER, NEM A LEVEZETETTEN ===
     *
     * Ez a kapu csak akkor fut, ha a hivo (vagy a partner-hatokor
     * kenyszeritese) TENYLEGESEN allitott valamit -- `explicitCustomerId`,
     * ill. partner-fioknal a sajat `partnerScope.customerId`. Ha a partner
     * kizarolag az ESZKOZBOL szarmazik (a "csak eszkoz" eset), nincs kivel
     * osszevetni: az eszkoz sajat (esetleg mar amugy is elavult) mezojet a
     * SAJAT helyszinehez hasonlitani korkoros vizsgalat lenne, nem
     * ellentmondas-kereses.
     */
    const assertedCustomerId =
      partnerScope.kind === "customer"
        ? partnerScope.customerId
        : explicitCustomerId;
    if (eredet && assertedCustomerId) {
      const contradiction = eredet.departmentId
        ? !(await this.repository.departmentBelongsToCustomer(
            eredet.departmentId,
            assertedCustomerId,
          ))
        : eredet.customerId !== null &&
          eredet.customerId !== assertedCustomerId;
      if (contradiction)
        throw new BadRequestException(
          `A megadott eszköz másik partnerhez tartozik, mint a ${noun.nominative} partnere. Vagy a partnert javítsd, vagy az eszközt.`,
        );
    }
    const departmentId =
      input.departmentId?.trim() || eredet?.departmentId || null;
    /**
     * A HELYSZIN A MEGADOTT PARTNERE LEGYEN, ES EZ A SZERVEREN DOL EL.
     *
     * A felulet ma csak a kivalasztott partner egysegeit kinalja, tehat
     * "normalis uton" ez nem allhat elo. De a felulet nem hataroz meg
     * korlatot: a vegpontra barmi beirhato, es egy IDEGEN egyseghez kotott
     * jegy a kepernyon URESNEK latszana, nem hibasnak -- a lista a sajat
     * partner egysegeit rajzolja, es az idegen id egyszeruen nem lenne
     * kozottuk. Nema keveredes, ami kesobb a lathatosagot is elviszi.
     *
     * A PARTNER NELKULI HELYSZIN KULON AG: nem "ismeretlen egyseg", hanem
     * ertelmetlen keres. Megnevezve, mert a ket hiba mas javitast ker.
     */
    if (departmentId) {
      if (!customerId) {
        throw new BadRequestException(
          "Helyszínt csak partnerrel együtt lehet megadni.",
        );
      }
      const belongs = await this.repository.departmentBelongsToCustomer(
        departmentId,
        customerId,
      );
      if (!belongs) {
        throw new BadRequestException(
          "A megadott helyszín nem ehhez a partnerhez tartozik.",
        );
      }
      /**
       * ES A KERO SAJAT HELYSZINEI IS SZAMITANAK (Balazs dontese, 2026-09-22:
       * "idegen helyszinre nem is tud jegyet nyitni").
       *
       * A FENTI ELLENORZES CSAK AZ UGYFELET NEZTE, es enelkul a dontes FELE
       * valosulna meg: a valaszto mar nem ajanlja fel az idegen helyszint, de
       * egy kozvetlen hivas atmenne rajta.
       *
       * ES AMIERT EZ NEM CSAK ELMELETI: elesben MAR LETEZIK egy ilyen jegy
       * (merve 2026-09-22) -- egy partner-fiok olyan helyszinre nyitotta, ami
       * nincs nala. A kovetkezmenye nem a nyitas, hanem az, amit UTANA lat: a
       * jegyet igen (a nyito-tengelyen), a munkalapjait viszont nem, mert ott
       * nincs nyito-tengely. "Az en jegyem, es nem latom, mit csinaltak rajta."
       *
       * A SZUKITES CSAK A VEVO-HATOKORRE SZOL. A belsos felhasznalok NULLA
       * hozzarendelessel dolgoznak (elesben mind a hat ilyen), tehat rajuk
       * alkalmazva a sajat szerelonk EGYETLEN helyszinre sem nyithatna jegyet.
       *
       * A HIBAUZENET MEGNEVEZI AZ OKOT, es ez tudatos: a kero a sajat
       * ugyfelenek a partnere, es a helyszin-lista amugy is csak a sajatjait
       * adja -- egy "nem ehhez a partnerhez tartozik" alaku valasz itt nem
       * vedene tobbet, csak felrevezetne.
       */
      if (partnerScope.kind === "customer") {
        /**
         * A TAROLON AT, NEM A MODUL-SZINTU LEKERDEZESSEL -- ES EZ NEM STILUS.
         * Az `assignedUnitIdsFor` a `prisma` peldanyt kozvetlenul hasznalja,
         * tehat egy duplaval dolgozo spec nem tudna megkerulni: a meres
         * adatbazishoz kotodne. A tarolo metodusa ugyanazt hivja, de VARRAT --
         * ezen a hatokor-szabaly egyseg-teszttel merheto.
         */
        const sajatHelyszinek =
          await this.repository.assignedUnitIds(actorUserId);
        if (!sajatHelyszinek.includes(departmentId)) {
          throw new BadRequestException(
            `Erre a helyszínre nem nyithatsz ${noun.accusative}: nincs hozzád rendelve.`,
          );
        }
      }
    }
    /**
     * AZ ESZKOZOK A VALASZTOTT HELYSZINEN ALLJANAK, A RESZFAT IS BELEERTVE.
     *
     * A HELYSZIN NELKULI ESZKOZ-LISTA SAJAT AG, sajat uzenettel: nem
     * "ismeretlen eszkoz", hanem hianyzo helyszin. A ket hiba mas teendot ker
     * attol, aki belefut.
     *
     * A DUPLA AZONOSITO NEM HIBA, csak zaj: a kapcsolotablan `@@unique`
     * ([serviceJobId, assetId]) all, tehat ket azonos sor amugy is elhasalna --
     * itt egyszeruen kiszurjuk, mielott a tarolohoz erne.
     */
    const valasztott = normalizeAssetIds(input.assetIds);
    /*
      HELYSZIN NELKUL NINCS JEGY (Balazs dontese, 2026-09-22; az oszlop `NOT NULL`). Az eszkozbol levezetett helyszin is szamit,
      ezert a kapu itt all, a levezetes utan. Kimondott 400 nelkul a keres 500-zal bukott, amit az urlap elveszett valasznak vesz
      (barracuda, #3679). Az eszkozos keres a sajat, lenti mondatat kapja.
    */
    if (!departmentId && valasztott.length === 0) {
      throw new BadRequestException(
        `${noun.accusativeCapital} csak helyszínnel lehet nyitni.`,
      );
    }
    if (valasztott.length > 0) {
      if (!departmentId) {
        throw new BadRequestException(
          "Eszközt csak helyszínnel együtt lehet megadni.",
        );
      }
      await this.requireAssetsOnDepartment(valasztott, departmentId);
    }
    /**
     * AZ EREDET-ESZKOZ AKKOR IS FELKERUL, HA NINCS HELYSZINE -- ES EZ ELTER A
     * VALASZTOTT ESZKOZOK SZABALYATOL, SZANDEKOSAN.
     *
     * A "csak helyszinnel egyutt" szabaly oka az, hogy a VALASZTHATO halmaz
     * maga a helyszin eszkozeibol all: helyszin nelkul a felhasznalo nem tudna
     * mibol valasztani. Az eredet-eszkoznel nincs halmaz -- a szerelo MEGNEVEZI
     * azt az egyet, ami elott all.
     *
     * ES A HELYSZIN NELKULI ESZKOZ NEM ELMELETI: az `Asset.departmentId`
     * opcionalis. Ha ilyenkor elutasitanank, a szerelo epp arrol a gepről nem
     * tudna jegyet nyitni, aminek meg nincs rogzitve a helye -- vagy nyitna
     * egyet, ami CSENDBEN nem emliti az eszkozt. A masodik a rosszabb.
     */
    const assetIds = honnan
      ? [...new Set([...valasztott, honnan])]
      : valasztott;
    const kind = input.kind ?? "REPAIR";
    // a karbantartás fajtája csak karbantartási lapon van értelmezve (a CHECK az adatbázisban is kimondja)
    const maintenanceKind = input.maintenanceKind ?? null;
    if (maintenanceKind !== null && kind !== "MAINTENANCE")
      throw new BadRequestException(
        "A karbantartás fajtája csak karbantartási laphoz adható meg.",
      );
    const contractId = input.contractId?.trim() || null;
    if (contractId) {
      if (kind !== "MAINTENANCE")
        throw new BadRequestException(
          "Szerződés csak karbantartási laphoz kapcsolható.",
        );
      if (!customerId)
        throw new BadRequestException(
          "Szerződéshez partner megadása kötelező.",
        );
      const contractKind = await this.repository.contractKindForCustomer(
        contractId,
        customerId,
      );
      if (contractKind === null)
        throw new BadRequestException(
          "A megadott szerződés nem ehhez a partnerhez tartozik.",
        );
      // a beszerzési és a javítási szerződéshez nem tartozik karbantartási lap
      // (felmérés S0/3 és S4, barracuda 31612)
      if (contractKind !== "MAINTENANCE")
        throw new BadRequestException(
          "Csak karbantartási szerződés kapcsolható karbantartási laphoz.",
        );
    }
    const title = input.title.trim();
    const created = await this.repository.create({
      jobNumber: nextServiceJobNumber({
        year,
        lastNumber: last,
        kind: numberKind,
      }),
      title,
      description: input.description?.trim() || null,
      ...(input.reporterPersonName !== undefined
        ? { reporterPersonName: input.reporterPersonName?.trim() || null }
        : {}),
      customerId,
      departmentId,
      assetIds,
      actorUserId,
      assigneeIds,
      kind,
      maintenanceKind,
      contractId,
      clientOperationId: kulcs,
    });

    /*
      ERTESITES CSAK AZUTAN, hogy a jegy tarolva van. Felvitelkor minden
      delegalt uj, tehat a lista maga a kulonbseg.

      A FELTETEL A SZURT LISTARA ALL, NEM A NYERSRE, es ez nem stilus: ha
      valaki EGYEDUL sajat magat teszi a jegyre, a szures utan URES lista
      marad. A nyers hosszra kotott feltetel mellett egy ures nevsorral hivnank
      az ertesitot -- egy kuldes, aminek nincs cimzettje.
    */
    const ertesitendok = ertesitendoDelegaltak({
      jeloltek: assigneeIds,
      cselekvo: actorUserId,
    });
    if (ertesitendok.length > 0)
      this.notifications?.notifyServiceJobAssignment({
        serviceJobId: created.id,
        subject: title,
        userIds: ertesitendok,
        ...(kind === "MAINTENANCE" ? { kind } : {}),
      });

    /**
     * UGYFEL NYITOTTA A JEGYET -> ERTESITES A FELELOS-SZEREP BIRTOKOSAINAK.
     *
     * Balazs kerese, 2026-09-22 (ertesitesi folyamat, 1. pont).
     *
     * A FELTETEL A HATOKOR, NEM A DELEGALT-LISTA. A partner-urlap ma egyaltalan
     * nem kuld delegaltat (merve: `createTicket` a partner kliensben negy mezot
     * kuld, `assigneeIds` nincs kozte), tehat a fenti ag ilyenkor URES -- de a
     * feltetel akkor sem a lista hossza lenne: egy belsos kollega is nyithat
     * jegyet delegalt nelkul, es arrol NEM szol ez az ertesites.
     *
     * A KET KULDES EGY HALMAZT KAP. A cimzetteket EGYSZER kerdezzuk le, es
     * ugyanazt adjuk a push-nak es a levelnek -- ket kulon lekerdezes kozott a
     * halmaz megvaltozhatna, es a ketto mas embernek menne ki ugyanarrol a
     * jegyrol.
     */
    if (partnerScope.kind === "customer")
      await this.ertesitsUgyfelBejelentesrol(created.id, title, actorUserId);

    return created;
  }

  /**
   * A KET ERTESITES EGY HELYEN, es SOHA nem buktathatja el a felvitelt.
   *
   * A jegy MAR TAROLVA van, amikor ez fut. Egy ertesitesi hiba (nincs token,
   * nem megy a levelezo) nem teheti meg nem tortentte a bejelentest -- a
   * bejelento ilyenkor ujra bekuldene, es ket jegy lenne ugyanarrol.
   */
  /** After draft acceptance commits, fire the existing customer-opened notification path. */
  notifyAcceptedDraft(
    serviceJobId: string,
    subject: string,
    openedById: string,
  ) {
    return this.ertesitsUgyfelBejelentesrol(serviceJobId, subject, openedById);
  }

  private async ertesitsUgyfelBejelentesrol(
    serviceJobId: string,
    subject: string,
    actorUserId: string | null,
  ): Promise<void> {
    try {
      const cimzettek =
        await this.repository.notificationRoleRecipients("SERVICE_JOB_OPENED");
      if (cimzettek.length === 0) return;

      const partnerCode = await this.repository.partnerCodeOf(serviceJobId);

      this.notifications?.notifyServiceJobOpened({
        serviceJobId,
        subject,
        partnerCode,
        userIds: cimzettek.map((cimzett) => cimzett.id),
      });

      await this.ticketMail?.deliverServiceJobOpened({
        serviceJobId,
        actorUserId,
        recipients: cimzettek,
      });
    } catch (cause) {
      this.logger.warn(
        `Az ügyfél-bejelentés értesítése nem sikerült (${serviceJobId}): ${
          cause instanceof Error ? cause.message : "ismeretlen hiba"
        }`,
      );
    }
  }

  /**
   * A JEGY DELEGALTJAINAK BEALLITASA, A FELVITEL UTAN.
   *
   * KET UT KELL, es nem az egyik a masik rovidítese: a felvitelkor az iroda mar
   * tudja, kinek adja, kesobb viszont ATSZERVEZ -- valaki szabadsagra megy,
   * valaki besegit. Egy jegy elete alatt a nevsor tobbszor valtozik, es az
   * ujranyitas nem valasz ra.
   *
   * A BEKULDOTT LISTA A TELJES NEVSOR: aki nincs rajta, lekerul. Ures listat
   * kuldeni szabad -- az kimondott szandek, nem elgepeles (a mezo maga
   * kotelezo, epp ezert).
   *
   * ERTESITEST CSAK AZ UJAK KAPNAK. Aki mar a jegyen allt, annak a telefonja
   * hallgat: egy masodik kollega hozzaadasa nem hir annak, aki mar dolgozik
   * rajta.
   */
  async setAssignees(
    id: string,
    input: SetServiceJobAssigneesDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail> {
    this.requireWriteScope(user);
    const userIds = normalizeAssigneeIds(input.userIds);
    // a már rajta lévők maradhatnak (egy rájuk kiosztott gépi fiók sem akadályoz), csak az ÚJAK mennek át a szűrőn
    await this.requireAssignableUsers(
      userIds,
      await this.repository.currentAssigneeIds(id),
    );

    const updated = await this.repository.setAssignees({
      serviceJobId: id,
      userIds,
      actorUserId: user.id,
    });
    if (!updated.ok)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    const detail = await this.internalDetail(id, user);

    /*
      A MASIK HIVOHELY, ES A BEMENET MAST JELENT: itt CSAK a hozzaadottak
      allnak a listan, nem a teljes nevsor. A szures szabalya ugyanaz, a
      jelentese nem -- ezert all mind a kettore KULON allitas.
    */
    const ujErtesitendok = ertesitendoDelegaltak({
      jeloltek: updated.added,
      cselekvo: user.id,
    });
    if (ujErtesitendok.length > 0)
      this.notifications?.notifyServiceJobAssignment({
        serviceJobId: id,
        subject: detail.title,
        userIds: ujErtesitendok,
        ...(detail.kind === "MAINTENANCE" ? { kind: detail.kind } : {}),
      });

    return detail;
  }

  /**
   * KIT LEHET DELEGALNI. A hibauzenet EGY mondat a ket okra (nincs ilyen
   * kollega / a szerepkore nem engedi), es ez szandekos: a kettot
   * szetvalasztva a valasz elarulna, letezik-e egy adott azonosito.
   */
  private async requireAssignableUsers(
    userIds: readonly string[],
    keep: ReadonlySet<string> = new Set(),
  ) {
    const asked = userIds.filter((userId) => !keep.has(userId));
    if (asked.length === 0) return;
    const assignable = await this.repository.assignableUserIds(asked);
    const rejected = asked.filter((userId) => !assignable.has(userId));
    if (rejected.length > 0) {
      throw new BadRequestException(
        "A delegált kolléga nem található, vagy a szerepköre nem engedi a szerviz-munka kezelését.",
      );
    }
  }

  /**
   * AZ ESZKOZOK A MEGADOTT HELYSZIN RESZFAJAN ALLJANAK.
   *
   * KOZOS METODUS, mert KET ut kerdezi ugyanezt: a felvitel es a
   * `setPlacement`. Ket kulon leirt valtozat addig egyezne, amig valaki az
   * egyiket javitja -- es a kulonbseg NEMA lenne: az egyik uton bejutna a
   * jegyre egy idegen helyszinen allo eszkoz.
   *
   * A HIBAUZENET A DARABSZAMOT MONDJA, NEM AZ AZONOSITOKAT: egy azonosito-lista
   * a kepernyon semmit nem jelent annak, aki olvassa, es kozben elarulna, hany
   * eszkoz letezik egyaltalan.
   */
  private async requireAssetsOnDepartment(
    assetIds: readonly string[],
    departmentId: string,
  ): Promise<void> {
    const missing = await this.repository.assetsOutsideDepartment(
      assetIds,
      departmentId,
    );
    if (missing.length > 0) {
      throw new BadRequestException(
        `Ez a ${missing.length} eszköz nem a megadott helyszínen áll.`,
      );
    }
  }

  /**
   * MELYIK KOTOTT LAPON MELYIK ESZKOZ ESNE AZ UJ HELYSZINEN KIVULRE.
   *
   * A VALASZ MONDATOK LISTAJA, NEM DARABSZAM. Egy "nehany eszkoz kivul esne"
   * mondat ugyanannyit er, mint a csend: a felhasznalo nem tud donteni belole.
   * Ezert all mindegyikben, hogy MELYIK LAP, MELYIK ESZKOZ, es HOL ALL MA.
   *
   * A lap megnevezese a SZAMA, ha van -- de itt definicio szerint nincs (csak
   * szam nelkuli lapot mozgatunk), tehat a TARGYA all ott. Ha az sincs, a
   * szoveg akkor is megmondja, hany lapról van szo, nem hallgat el egy sort.
   */
  private async worksheetAssetsOutsideSite(
    sheets: {
      id: string;
      number: string | null;
      subject: string | null;
      assets: {
        assetId: string;
        assetNumber: string;
        assetName: string;
        assetDepartmentId: string | null;
      }[];
    }[],
    departmentId: string,
  ): Promise<string[]> {
    const mind = [
      ...new Set(
        sheets.flatMap((sheet) => sheet.assets.map((eszkoz) => eszkoz.assetId)),
      ),
    ];
    if (mind.length === 0) return [];

    const kivul = new Set(
      await this.repository.assetsOutsideDepartment(mind, departmentId),
    );
    if (kivul.size === 0) return [];

    // AZ UTAK KOTEGBEN JONNEK, nem eszkozonkent: egy hivas, akarhany sor.
    const utak = await this.repository.unitPathsOf(
      sheets.flatMap((sheet) =>
        sheet.assets.map((eszkoz) => eszkoz.assetDepartmentId),
      ),
    );

    const mondatok: string[] = [];
    for (const sheet of sheets) {
      const lap = sheet.number ?? sheet.subject ?? "Névtelen munkalap";
      for (const eszkoz of sheet.assets) {
        if (!kivul.has(eszkoz.assetId)) continue;
        const ut = eszkoz.assetDepartmentId
          ? utak.get(eszkoz.assetDepartmentId)
          : null;
        /**
         * A HELY HIANYA SAJAT MONDATOT KAP. A "nincs megadva" nem ugyanaz,
         * mint egy ismert, de masik egyseg -- es a ket esetben a felhasznalo
         * teendoje is mas.
         */
        const hol = ut?.length
          ? `a(z) ${ut.join(" / ")} egységen áll`
          : "helyszín nélkül áll";
        mondatok.push(
          `${lap}: ${eszkoz.assetName} (${eszkoz.assetNumber}) ${hol}, ami az új helyszínen kívül esik. A lapon marad.`,
        );
      }
    }
    return mondatok;
  }

  /**
   * A JEGY HELYSZINE ES AZ OTT ALLO ESZKOZOK, A FELVITEL UTAN.
   *
   * Balazs kerese, 2026-09-16: a meglevo jegyhez is lehessen eszkozt adni, es a
   * helyszint is lehessen modositani.
   *
   * EGY MUVELET A KETTORE, es az indok a DTO jegyzeteben all. Ami itt szamit: a
   * bekuldott eszkoz-lista a TELJES halmaz, es az uj helyszinre kell
   * ervenyesnek lennie. Helyszin-valtaskor tehat a felulet MEGNEVEZI, melyik
   * eszkoz esne le, es amit a felhasznalo jovahagy, az utazik a keresben --
   * a szerver soha nem szed le olyat, amit o nem latott.
   *
   * A PARTNER-ELLENORZES UGYANAZ, MINT A FELVITELEN: a helyszin a jegy
   * partnerehez tartozzon. Enelkul egy elgepelt vagy atmasolt azonosito MAS
   * partner egysegere akasztana ra a jegyet, es a felulet ezt soha nem mutatna
   * meg -- a lista a sajat partnere egysegeit rajzolja, tehat egy idegen egyseg
   * ott egyszeruen URESKENT jelenne meg.
   *
   * A PARTNER NELKULI JEGY SAJAT AGAT KAP: nem "ismeretlen egyseg", hanem
   * ertelmetlen keres, es a teendo is mas (elobb partnert kell allitani).
   */
  /**
   * A JEGY MEZOINEK SZERKESZTESE (ma: a leiras).
   *
   * === NINCS `requireWriteScope`, ES EZ A LEGFONTOSABB SOR ITT ===
   *
   * A kezenfekvo valasztas az lenne: ott all az ot szomszed iro ut elso
   * soraban. Csak epp BINARIS -- belsos vagy sem --, itt viszont a hatokor nem
   * KIZAR, hanem MEGVALASZTJA a hatart. Ha itt allna, a partner 404-et kapna,
   * MIELOTT a hatar-fuggveny szohoz jutna, es csendben kiesne pont az, amit
   * Balazs kert.
   *
   * ELLENORZES EGY MONDATBAN: ha egy partner hivo 404-et kap egy munkalap
   * nelkuli, NYITOTT jegyen, az orzo rossz helyen all -- akkor is, ha a belsos
   * ag zold.
   *
   * A LATHATOSAGOT VISZONT AZ `internalDetail` ELINTEZI: a nem lathato jegy
   * ugyanazt a 404-et adja, mint a nem letezo, es ez a meglevo viselkedes.
   */
  async updateFields(
    id: string,
    input: UpdateServiceJobFieldsDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail | ServiceJobPartnerDetail> {
    const jegy = await this.internalDetail(id, user);

    /**
     * A MUNKALAP-JELENLET KULON LEKERDEZES, ES A TELJES HALMAZT SZAMOLJA.
     * Nem a reszletlapbol jon: a `ServiceJobDetail` NEM visel `worksheets`
     * mezot (a lapjai a `timeline`-ba olvadnak). A szamlalo a REJTETT lapokat
     * is beleveszi -- egy rejtett lap is LAP, es a hatar a letezeserol szol,
     * nem a lathatosagarol.
     */
    const akadaly = descriptionEditBlocker(partnerScopeOf(user), {
      status: jegy.status,
      hasWorksheet: await this.repository.hasWorksheet(id),
    });
    if (akadaly !== null) {
      const mondat = descriptionEditBlockerMessage(akadaly, jegy.kind);
      /**
       * KET KULON HIBAKOD, MERT KET KULON DOLGOT MOND.
       *
       * A ket ALLAPOT-hatar (lezart jegy, mar van lapja) 409: a keres helyes,
       * csak a jegy mai allapota nem engedi -- holnap vagy egy masik jegyen
       * ugyanez a keres atmegy. A HATOKOR viszont 403: azon nem valtoztat sem
       * ido, sem allapot.
       */
      throw akadaly === "OUT_OF_SCOPE"
        ? new ForbiddenException(mondat)
        : new ConflictException(mondat);
    }

    /**
     * A HIANYZO MEZO ES A `null` MAST JELENT: az elso azt, hogy NE NYULJ
     * hozza, a masodik azt, hogy URITSD KI. Ha semmi nem jott, nem irunk -- es
     * naplosort sem: egy "modosult" bejegyzes valtozas nelkul hazugsag lenne.
     */
    const mezok: { title?: string; description?: string | null } = {};
    const valtozott: string[] = [];

    if (input.title !== undefined) {
      const cim = input.title.trim();
      /**
       * A `@MinLength(1)` A NYERS ERTEKET NEZI, tehat a csupa szokozt
       * ATENGEDI -- es a `title` a semaban `String`, nem `String?`. Egy
       * szokozokre irt cim ures cimet tarolna, es a jegy a listaban nevtelenul
       * allna. A DTO-t ez nem tudja megfogni: a trim UTANI allapotrol szol.
       */
      if (cim.length === 0)
        throw new BadRequestException(
          `A ${serviceJobNoun(jegy.kind).nominative} címét nem lehet üresen hagyni.`,
        );
      mezok.title = cim;
      valtozott.push("címe");
    }

    if (input.description !== undefined) {
      mezok.description =
        input.description === null ? null : input.description.trim() || null;
      valtozott.push("leírása");
    }

    if (valtozott.length === 0) return this.detail(id, user);

    const ok = await this.repository.updateFields({
      serviceJobId: id,
      fields: mezok,
      /**
       * A NAPLOSOR MEGNEVEZI, MI VALTOZOTT. Egy allando "modosult" mondat
       * ugyanazt mondana egy cim-javitasra es egy leiras-uritesre -- a naplo
       * pont attol hasznalhato, hogy a kettot meg lehet kulonboztetni.
       */
      note: `A ${serviceJobNoun(jegy.kind).nominative} ${valtozott.join(" és ")} módosult.`,
      actorUserId: user.id,
    });
    if (!ok)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    return this.detail(id, user);
  }

  /**
   * A KARBANTARTÁSI LAP FAJTÁJÁNAK ÁTÁLLÍTÁSA (kártya c8f4ec0c, acrobot 63898): a szerződésből nyitott lap alapból megelőző, és az aláírás előtt
   * általánosra állítható. Csak belső író, csak karbantartási lap, csak nyitott lap, és csak amíg nincs elfogadott aláírás a lap munkalapjain
   * (az már léptette az eszközöket a régi fajtára, és a dátum nem vonódna vissza).
   */
  async setMaintenanceKind(
    id: string,
    input: SetMaintenanceKindDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail> {
    this.requireWriteScope(user);
    const job = await this.internalDetail(id, user);
    if (job.kind !== "MAINTENANCE")
      throw new BadRequestException(
        "A karbantartás fajtája csak karbantartási lapon állítható.",
      );
    if (job.status === "COMPLETED" || job.status === "CANCELLED")
      throw new ConflictException(
        "A lezárt karbantartási lap fajtája már nem módosítható.",
      );
    if (job.maintenanceKind === input.maintenanceKind) return job;
    // az általános karbantartás lépései csak az általános lapon állhatnak (a CHECK is kimondja): rögzített lépés mellett a fajta nem vehető el
    if (Object.values(job.maintenanceSteps ?? {}).some((value) => value))
      throw new ConflictException(
        "Az általános karbantartás lépéseit már rögzítették, ezért a karbantartás fajtája nem módosítható.",
      );
    const label = (kind: "PREVENTIVE" | "GENERAL" | null | undefined) =>
      kind === "PREVENTIVE"
        ? "megelőző"
        : kind === "GENERAL"
          ? "általános"
          : "nincs megadva";
    // az aláírás és a rögzített lépések ellenőrzése a lap sorának zárja ALATT dől el (az aláírás ugyanezt a sort zárolja): a döntés itt a tárolóé
    const outcome = await this.repository.setMaintenanceKind({
      serviceJobId: id,
      maintenanceKind: input.maintenanceKind,
      note: `A karbantartás fajtája módosult: ${label(job.maintenanceKind)} → ${label(input.maintenanceKind)}.`,
      actorUserId: user.id,
    });
    if (outcome === "SIGNED")
      throw new ConflictException(
        "A lap munkalapját már aláírták, ezért a karbantartás fajtája nem módosítható: az aláírás a régi fajtára léptette az eszközöket.",
      );
    if (outcome === "STEPS_RECORDED")
      throw new ConflictException(
        "Az általános karbantartás lépéseit már rögzítették, ezért a karbantartás fajtája nem módosítható.",
      );
    if (outcome === "NOT_FOUND")
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    return (await this.internalDetail(id, user)) as ServiceJobDetail;
  }

  /**
   * AZ ÁLTALÁNOS KARBANTARTÁS EGY LÉPÉSE (kártya e8d15fd8, nautilus 63909): kiszerelve, szervizben, visszaszerelve, beüzemelve. Az idő a telefoné (`at`), a szerver a mostanira vágja; egy későbbi lépés
   * kitölti a hiányzó korábbiakat ugyanazzal az idővel (a sor sorrendje nem garantált, és egy 409 emberre várna); az újraküldés no-op. A 409 csak: nem általános karbantartási lap, vagy lezárt lap.
   */
  async recordMaintenanceStep(
    id: string,
    input: RecordMaintenanceStepDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail> {
    this.requireWriteScope(user);
    const job = await this.internalDetail(id, user);
    if (job.kind !== "MAINTENANCE" || job.maintenanceKind !== "GENERAL")
      throw new ConflictException(
        "A lépések csak az általános fajtájú karbantartási lapon rögzíthetők.",
      );
    if (job.status === "COMPLETED" || job.status === "CANCELLED")
      throw new ConflictException(
        "A lezárt karbantartási lapon a lépések már nem rögzíthetők.",
      );
    const state = await this.repository.maintenanceStepState(id);
    if (!state)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    const now = new Date();
    const result = applyMaintenanceStep({
      current: state.steps,
      step: input.step,
      at: input.at ? new Date(input.at) : now,
      now,
      floor: state.createdAt,
    });
    if (result.changed.length === 0) return job;
    const field = {
      REMOVED: "removedAt",
      AT_SERVICE: "atServiceAt",
      REINSTALLED: "reinstalledAt",
      COMMISSIONED: "commissionedAt",
    } as const;
    const data: Record<string, Date> = {};
    for (const step of result.changed) {
      const value = result.values[step];
      if (value) data[field[step]] = value;
    }
    const outcome = await this.repository.setMaintenanceSteps({
      serviceJobId: id,
      data,
      note: `Az általános karbantartás lépése: ${result.changed
        .map((step) => MAINTENANCE_STEP_LABELS[step].toLowerCase())
        .join(", ")}.`,
      actorUserId: user.id,
    });
    if (outcome === "NOT_GENERAL")
      throw new ConflictException(
        "A lap fajtáját közben átállították, a lépések csak az általános fajtájú karbantartási lapon rögzíthetők.",
      );
    if (outcome === "NOT_FOUND")
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    return this.internalDetail(id, user);
  }

  async setPlacement(
    id: string,
    input: SetServiceJobPlacementDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail> {
    this.requireWriteScope(user);
    const job = await this.repository.jobAttachState(id);
    if (!job)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    if (!job.customerId)
      throw new BadRequestException(
        "Helyszínt csak partnerrel együtt lehet megadni.",
      );

    const departmentId = input.departmentId.trim();
    const belongs = await this.repository.departmentBelongsToCustomer(
      departmentId,
      job.customerId,
    );
    if (!belongs)
      throw new BadRequestException(
        "A megadott helyszín nem ehhez a partnerhez tartozik.",
      );

    const assetIds = normalizeAssetIds(input.assetIds);
    if (assetIds.length > 0)
      await this.requireAssetsOnDepartment(assetIds, departmentId);

    /**
     * A HELYSZIN A KOTOTT LAPOKRA IS ATMEGY -- DE CSAK ARRA, AMINEK NINCS SZAMA.
     *
     * Balazs merese, 2026-09-16: "a hibajegynel meg tudtam valtoztatni a
     * helyszint. de a mar hozzakotott munkalapnal nem valtozott meg".
     *
     * A HATAR A SZAM, NEM AZ ALLAPOT-NEV: a munkalap-szamot a lezaras osztja
     * ki, es az elso tagja a HELYSZIN KODJA. Egy mar szamozott lap mozgatasa
     * olyan szamot hagyna hatra, ami mas helyszint nevez meg, mint ahol a lap
     * all -- es a szam a lap azonossaga, kinyomtatva es atadva.
     */
    const sheets = await this.repository.worksheetsForPlacement(id);
    const movable = sheets.filter((sheet) => sheet.number === null);

    /**
     * ES HA EGY MOZGATOTT LAPON OLYAN ESZKOZ ALL, AMI AZ UJ REszfan KIVUL ESIK,
     * A MUVELET MEGALL, ES MEGNEVEZI.
     *
     * Acrobot dontese (2026-09-16) a harom alak kozul: az eszkozok a lapon
     * MARADNAK, de a valtas nem mehet at csendben. Az a) (maradnak, szo nelkul)
     * csendben sertene azt a szabalyt, amit a lap felvitele kikenyszerit; a b)
     * (lekerulnek) csendben vinne el a szerelo munkajat. A megallas az egyetlen,
     * ahol a dontes ott szuletik, ahol EMBER all.
     *
     * ES CSAK AKKOR ALL MEG, HA VAN MIROL DONTENI. Egy megerosito kerdes, ami
     * minden mentesnel feljon, ket het alatt reflexbol elkattintott ablakka
     * valik -- es akkor a valodi utkozest sem olvassa el senki.
     */
    if (!input.acceptWorksheetAssetsOutsideSite) {
      const utkozesek = await this.worksheetAssetsOutsideSite(
        movable,
        departmentId,
      );
      if (utkozesek.length > 0) throw new ConflictException(utkozesek);
    }

    const ok = await this.repository.setPlacement({
      serviceJobId: id,
      departmentId,
      assetIds,
      worksheetIds: movable.map((sheet) => sheet.id),
      actorUserId: user.id,
    });
    if (!ok)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    return this.internalDetail(id, user);
  }

  /**
   * A LISTA MINDKÉT ÁLLAPOTOT VISZI: a belsőt és a partnernek látszót.
   *
   * Nem redundancia. A belső szerint dolgozunk (egy alkatrészre váró jegyet
   * máshogy kezelünk, mint egy ütemezettet), a látszó pedig az, amit a partner
   * felé bármikor kimondhatunk. Ha csak az egyiket adnánk vissza, a hívó
   * kezdené el képezni a másikat - és a leképezés attól a pillanattól két
   * helyen állna.
   *
   * A VISSZATÉRÉSI TÍPUS KI VAN ÍRVA, és ez nem díszítés: a felület ugyanezt a
   * típust importálja a közös csomagból. Kiírás nélkül a szerver alakja
   * elmozdulhatna (egy átnevezett mező mindkét oldalon lefordul), és a
   * képernyőn `undefined` jelenne meg, hibaüzenet nélkül.
   */
  /**
   * A LATHATOSAG A LEKERDEZESBEN DOL EL, NEM A VALASZ SZUKITESEVEL.
   *
   * Ket lepes, es a sorrend szamit: eloszor a hozzarendelt egysegek (reszfaval),
   * aztan a szuro. Belsos hivonal a masodik lepes ures objektumot ad, tehat az
   * elso lekerdezest sem inditjuk el feleslegesen.
   */
  /**
   * AZ IRAS KAPUJA, ES AZ IRAS ELOTT.
   *
   * MINDEN IRASI UT ELSO SORA, es szandekosan EGY helyen: ha az ot ut
   * kulon-kulon dontene, negy helyes es egy tagabb valtozat is eloallhatna --
   * es epp ez tortent 2026-09-14-ig, csak akkor mind az ot volt tagabb.
   *
   * A HELYE A LENYEG, NEM A MEGLETE. A `setAssignees` eddig is adott 404-et egy
   * partner-hatokoru hivonak, csak KESON: a valasz osszeallitasakor, amikor az
   * iras a tranzakcioban MAR megtortent. Egy hatokor-ellenorzes a valasz
   * oldalan nem hatokor-ellenorzes, hanem elfedes.
   */
  /**
   * A KARBANTARTÁS-ŐR A HTTP-BELÉPŐKÖN (t-20261118-karbantartas-szerver-tiltas). A vezérlő hívja a tiltott műveletek ELŐTT; a
   * metódusok maguk NEM, mert a `MaintenanceOrdersService` belsőleg is lép (`move`, CANCELLED egy tétel nélküli karbantartási lapon),
   * és az a rendszer saját lépése, nem kézi hibajegy-kezelés.
   *
   * A SORREND A METÓDUSOKÉ: előbb az írási jogkör (a partner 404-et kap, a létezést sem tudja meg), aztán a létezés (404), és csak
   * ezután a fajta (409). Így a tiltás nem árul el többet a jegyről, mint amit a hívó a művelettől egyébként is megtudna.
   */
  async rejectIfMaintenance(
    id: string,
    action: MaintenanceBlockedAction,
    user: AuthenticatedUser,
  ): Promise<void> {
    this.requireWriteScope(user);
    const kind = await this.repository.kindOf(id);
    if (kind === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    const reason = maintenanceBlock(kind, action);
    if (reason) throw new ConflictException(reason);
  }

  private requireWriteScope(user: AuthenticatedUser): void {
    if (!mayWriteServiceJob(partnerScopeOf(user)))
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
  }

  /**
   * MEGALL, HA A JEGY ALATT ALAIRATLAN MUNKALAP ALL.
   *
   * A MONDAT MEGNEVEZI A LAPOT, es ez nem kenyelem: egy jegy alatt tobb lap is
   * allhat, es a „nem zarhato le" onmagaban keresesre kuldi a kezelot.
   *
   * ES KIMONDJA, HA A LAP REJTETT. A jegy alatti lista szandekosan nem mutatja
   * a rejtett lapokat (`worksheetsForPlacement`), tehat a kezelo ott hiaba
   * keresi. Enelkul a hibauzenet IGAZ lenne es hasznalhatatlan -- pontosan az
   * a fajta hamis diagnozis, ami orakra rossz iranyba visz.
   *
   * A KIUTAT IS MEGMONDJA, mert ketto van, es a helyes valasztas a lapon mulik:
   * ha a munka megtortent, ala kell iratni; ha a lap nem ide tartozik, le kell
   * valasztani a jegyrol.
   */
  private async requireClosableWorksheets(
    serviceJobId: string,
    to: "COMPLETED" | "CANCELLED",
  ): Promise<void> {
    const rows = await this.repository.worksheetSignatureStates(serviceJobId);
    const blocking = worksheetsBlockingTicketClose({
      worksheets: rows.map((row) => ({
        id: row.id,
        number: row.number,
        currentVersionStatus: row.versions[0]?.status ?? null,
        hidden: row.hiddenAt !== null,
        handedOver: row.handedOverAt !== null,
      })),
      to,
    });
    if (blocking.length === 0) return;
    // a maintenance sheet is no ticket (acrobot 56118): the sentences name the job by its kind; asked only when the step is refused
    const lap = await this.jobWords(serviceJobId);

    const nev = (sheet: { number: string | null; hidden: boolean }): string => {
      const alap = sheet.number ?? "szám nélküli munkalap";
      return sheet.hidden ? `${alap} (rejtett)` : alap;
    };
    const nevekAhol = (ok: TicketCloseBlockReason): string =>
      blocking
        .filter((tetel) => tetel.reasons.includes(ok))
        .map((tetel) => nev(tetel.sheet))
        .join(", ");

    /**
     * MIND A KET FELTETEL EGY MONDATBAN MEGY KI.
     *
     * Ha csak az elso dobo feltetelt mondanank el, a kezelo megjavitana,
     * visszajonne, es a MASODIKON allna meg: ugyanaz az ut ketszer, es a
     * masodik megallas ugyanolyan indokolatlannak latszana, mint az elso.
     * Az ara vallalt: a mondat hosszabb, es emlithet olyan feltetelt, ami azt
     * a kezelot epp nem erinti.
     */
    const reszek: string[] = [];
    const alairatlan = nevekAhol("unsigned");
    if (alairatlan)
      reszek.push(
        `Nincs aláírva: ${alairatlan}. Írasd alá a lapot, vagy ha nem ide tartozik, vedd le ${lap.rol}.`,
      );
    const jeloletlen = nevekAhol("not-handed-over");
    if (jeloletlen)
      reszek.push(
        `Az átadás nincs rögzítve: ${jeloletlen}. Jelöld meg a lapon, hogy az átadás megtörtént, vagy vedd le ${lap.rol}.`,
      );
    if (blocking.some((tetel) => tetel.sheet.hidden))
      reszek.push(
        `A rejtett lap ${lap.alatt} nem látszik: a munkalap-listán, a „Rejtettek is” jelölővel találod meg.`,
      );

    const nyito =
      to === "COMPLETED"
        ? `${lap.ez} nem zárható le.`
        : `${lap.ez} nem állítható elállt állapotba.`;
    throw new BadRequestException([nyito, ...reszek].join(" "));
  }

  /** A jegy szavai a fajtája szerint (a közös `serviceJobNoun`-ból): a karbantartási lap nem hibajegy (Balázs, 2026-11-18 11:31 UTC; acrobot 56118). */
  private async jobWords(
    id: string,
  ): Promise<{ a: string; ez: string; rol: string; alatt: string }> {
    const noun = serviceJobNoun(await this.repository.kindOf(id));
    return {
      a: `A ${noun.nominative}`,
      ez: `Ez a ${noun.nominative}`,
      rol: `a ${noun.delative}`,
      alatt: `a ${noun.nominative} alatt`,
    };
  }

  private async visibilityFor(
    user: AuthenticatedUser,
  ): Promise<Prisma.ServiceJobWhereInput> {
    const scope = partnerScopeOf(user);
    if (scope.kind === "internal") return {};
    return serviceJobVisibilityWhere({
      scope,
      userId: user.id,
      unitIds: await this.repository.assignedUnitIds(user.id),
    });
  }

  /**
   * A LATHATOSAGI HOZZARENDELES BEALLITASA -- MINDIG A MI OLDALUNKROL.
   *
   * Balazs megkotese (2026-08-26 22:10, szo szerint acrobot atadasaban): "mindig
   * mi allitjuk". A partner sajat vezetoje SOHA nem allithat, es ezert nincs
   * partner-oldali valtozata ennek a hivasnak: a jogkort
   * (`service.visibility.assign`) egyetlen partner-szerep sem kapja meg.
   *
   * A HIBAUZENETEK KULONBOZNEK, ES EZ NEM KOZLEKENYSEG: a harom eset TEENDOJE
   * mas. Tukor nelkul a partnert kell szerviznek jelolni; masik partner
   * alegysegenel masik egyseget kell valasztani; sajat kollegan pedig nincs mit
   * szukiteni. Egy osszevont "nem lehet" mindharomnal rossz iranyba kuldene.
   */
  async assignUnit(userId: string, departmentId: string) {
    const context = await this.repository.assignmentContext(
      userId,
      departmentId,
    );
    if (context === null)
      throw new NotFoundException(
        "A felhasználó vagy az alegység nem található.",
      );

    const check = mayAssignUnit(context);
    if (!check.ok) {
      throw new BadRequestException(
        check.reason === "not-partner-user"
          ? "Ez a fiók nem partner-oldali: belső hatókörrel amúgy is mindent lát."
          : check.reason === "no-mirror"
            ? "A partnernek nincs tükör-vevő sora, ezért alegysége sincs. Előbb szerviz partnernek kell jelölni."
            : /**
               * A VEVOS AGNAK SAJAT MONDATA VAN, es ez nem stilus: a
               * `tukor-vevo` szo egy vevohoz kotott fioknal ertelmetlen, a
               * "masik partnerhez tartozik" pedig rossz helyre kuld -- ott nem
               * partnert kell valtani, hanem a SAJAT vevo alegysegei kozul
               * valasztani.
               */
              check.reason === "other-customer"
              ? "Ez az alegység másik vevőhöz tartozik. Ehhez a fiókhoz csak a saját vevője alegységei rendelhetők."
              : "Ez az alegység másik partnerhez tartozik.",
      );
    }
    return this.repository.addAssignment(userId, departmentId);
  }

  async unassignUnit(userId: string, departmentId: string) {
    const removed = await this.repository.removeAssignment(
      userId,
      departmentId,
    );
    if (!removed)
      throw new NotFoundException("Ez a hozzárendelés nem található.");
    return { removed: true };
  }

  /**
   * A VALASZTHATO ALEGYSEGEK. A HIANYZO FELHASZNALO NEM URES LISTA.
   *
   * Egy ures tomb azt mondana, hogy a fiok letezik es nincs mit valasztani --
   * egy elgepelt azonositora pedig a felulet ures legordulot mutatna, hiba
   * nelkul, es a kezelo azt hinne, a partnernek nincs alegysege.
   */
  async selectableUnits(userId: string) {
    const units = await this.repository.selectableUnits(userId);
    if (units === null)
      throw new NotFoundException("A felhasználó nem található.");
    return { items: units };
  }

  listAssignments(userId: string) {
    return this.repository.listAssignments(userId);
  }

  /**
   * THE MENU NUMBER: open repair tickets assigned to the user, with the
   * list's own visibility and hidden-row rule (hidden rows never count).
   */
  async navigationCount(user: AuthenticatedUser): Promise<number> {
    const visibility: Prisma.ServiceJobWhereInput = {
      AND: [
        await this.visibilityFor(user),
        hiddenRowsWhere(
          partnerScopeOf(user),
          false,
          hasPermission(user, PERMISSIONS.SERVICE_HIDE),
        ),
      ],
    };
    return this.repository.countAssignedOpen(visibility, user.id);
  }

  /**
   * A LISTA LÁTHATÓSÁGI SZŰRŐJE EGY HELYEN (barracuda, #2883 javaslata): a hozzárendelés szerinti láthatóság, a rejtés és a létrehozás napjának
   * tól-ig tartománya. A lista, a számlálók ÉS a szűrő-lehetőségek (`listFacets`) ugyanezt kapják, hogy szerkezetileg ne csússzanak szét:
   * egy második, szó szerint másolt blokk az egyik oldalon elmaradó változtatást csendben engedné át. Hibás vagy fordított tartomány: 400.
   */
  private async listVisibility(
    query: ServiceJobListQueryDto,
    user: AuthenticatedUser,
  ): Promise<Prisma.ServiceJobWhereInput> {
    const created = createdDayRange(query.createdFrom, query.createdTo);
    return {
      AND: [
        await this.visibilityFor(user),
        hiddenRowsWhere(
          partnerScopeOf(user),
          query.includeHidden,
          hasPermission(user, PERMISSIONS.SERVICE_HIDE),
        ),
        ...(created ? [{ createdAt: created }] : []),
      ],
    };
  }

  async list(
    query: ServiceJobListQueryDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobListResponse> {
    /**
     * EGY LATHATOSAGI SZURO, KET LEKERDEZES.
     *
     * A szamlalok UGYANAZT a szurot kapjak, mint a lista -- kulonben egy
     * partner a HAZ osszesitojet latna a sajatja helyett, es a szam nem is
     * nezne ki hibasnak. Ezert all egy valtozoban: ket kulon hivas ket kulon
     * helyen elobb-utobb elcsuszna.
     */
    /**
     * A REJTES A LATHATOSAGI FELTETEL RESZE, ES EZ NEM KENYELMI DONTES.
     *
     * A lista es a szamlalo KET kulon hivas, es ugyanazt a `visibility` agat
     * kapja. Ha a rejtes kulon argumentum lenne, EGYIKBOL kimaradhatna: a
     * lista ures maradna, a csempeken allo szam mellette nem nulla. Igy
     * viszont szerkezetileg nem tud szetcsuszni.
     *
     * A KAPCSOLOT A HATOKOR ERTELMEZI, nem a hivo (`hiddenRowsWhere`): a
     * partner portaljan a rejtett jegy soha nem ertelmezett, akarmit kuld.
     */
    /*
      A LÉTREHOZÁS NAPJA (Luca, 2026-11-20) UGYANEBBE AZ ÁGBA KERÜL, ugyanazért, amiért a rejtés: a lista és a számlálók egy
      változóból kapják, tehát a csempéken álló szám a szűrt listáé, nem az egészé. Hibás vagy fordított tartomány: 400.
    */
    const visibility = await this.listVisibility(query, user);
    const kind = query.kind ?? "REPAIR";
    // a `page` megadása kapcsolja be a lapozást; nélküle a régi alak (a legújabb kétszáz sor és a `truncated`) marad
    const paged = query.page !== undefined;
    const pageSize = query.pageSize ?? LIST_PAGE_SIZE;
    const [
      { rows, truncated, totalItems },
      counts,
      commonCounts,
      maintenanceCounts,
    ] = await Promise.all([
      this.repository.list(
        query.scope ?? "open",
        visibility,
        query.search,
        kind,
        user.id,
        query.maintenanceState,
        {
          statuses: query.statuses,
          commonStatuses: query.commonStatuses,
          customerId: query.customerId,
          departmentId: query.departmentId,
          page: query.page,
          pageSize: paged ? pageSize : undefined,
          sort: query.sort,
          direction: query.direction,
        },
      ),
      this.repository.countsByStatus(visibility, query.search, kind),
      this.repository.commonCounts(visibility, query.search, kind),
      // the maintenance list's tabs count by the badge's rule, not by the ticket status (f4590db6)
      kind === "MAINTENANCE"
        ? this.repository.maintenanceStateCounts(visibility, query.search)
        : Promise.resolve(undefined),
    ]);
    /*
      A PARTNER SAJAT ALAKOT KAP (kartya a0660885): ugyanaz a `!== "internal"`
      elagazas, mint a reszletlapon, tehat a szallito is a szukebb iranyba esik.
    */
    const partner = partnerScopeOf(user).kind !== "internal";
    // the common status (card 7f23785c): the sheets are read in one batch, only for the rows whose status depends on them
    const facts = await this.repository.commonWorksheetFacts(
      rows.filter(needsWorksheetFacts).map((row) => row.id),
    );
    const items: ServiceJobListItem[] = rows.map((row) => ({
      id: row.id,
      jobNumber: row.jobNumber,
      title: row.title,
      kind: row.kind,
      maintenanceKind: row.maintenanceKind ?? null,
      status: row.status,
      // the partner's four words come from the same derived state (card 7f23785c, slice 4)
      ...statusFields(
        commonJobStatus(row.status, facts.get(row.id) ?? [], row.kind),
      ),
      customerName: row.customerName,
      reporterPersonName: row.reporterPersonName ?? null,
      reporterName: row.reporterName ?? null,
      departmentPath: row.departmentPath,
      departmentCode: row.departmentCode,
      // UGYANAZ A NEV-FORDITAS, MINT A RESZLETLAPON (`detail()`): a
      // becenev, ha van -- lasd `personDisplayName` fejleceet.
      assignees: row.assignees.map((assignee) => ({
        userId: assignee.userId,
        name: personDisplayName(assignee.user),
        assignedAt: assignee.assignedAt.toISOString(),
      })),
      worksheetCount: row.worksheetCount,
      ...(row.maintenanceDone === undefined
        ? {}
        : { maintenanceDone: row.maintenanceDone }),
      createdAt: row.createdAt.toISOString(),
      hidden: row.hiddenAt !== null,
    }));
    return {
      counts,
      commonCounts,
      ...(maintenanceCounts ? { maintenanceCounts } : {}),
      truncated,
      ...(paged && totalItems !== undefined
        ? {
            pagination: {
              page: query.page ?? 1,
              pageSize,
              totalItems,
              totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
            },
          }
        : {}),
      items: partner ? items.map(partnerServiceJobListItem) : items,
    };
  }

  /**
   * A SZŰRŐ-LEHETŐSÉGEK (`GET /service/jobs/facets`): ugyanaz a láthatósági szűrő és hatókör, mint a listán, a partner- és helyszín-szűrő
   * nélkül. A partner portálján a lista saját szűkítése érvényes, tehát csak a saját helyszínei látszanak.
   */
  async listFacets(
    query: ServiceJobListQueryDto,
    user: AuthenticatedUser,
  ): Promise<ServiceJobListFacets> {
    const visibility = await this.listVisibility(query, user);
    return this.repository.listFacets(
      query.scope ?? "open",
      visibility,
      query.search,
      query.kind ?? "REPAIR",
      user.id,
      query.maintenanceState,
      query.statuses,
      query.commonStatuses,
    );
  }

  /**
   * A RÉSZLETLAP: A JEGY, ÉS AMI TÖRTÉNT VELE.
   *
   * HÁROM KÜLÖN LISTÁT AD VISSZA, nem egy összefésült sort. Ez a ház mintája
   * (a munkalap részletlapja is így teszi), az összefésülés viszont NEM a
   * kliensé: a `serviceJobTimeline` a közös csomagban áll, mert a web és a
   * mobil külön fésülve két helyen tartaná ugyanazt a sorrend-szabályt.
   *
   * AZ IDŐPONTOK A NAPLÓBÓL JÖNNEK. A jegyen ott van `startedAt` és
   * `completedAt` is, de azokat ma semmi nem írja, és ha ez a metódus írná
   * őket, két írónk lenne egy tényre. Az elcsúszásuk néma hiba volna.
   */
  /**
   * A BELSO ALAK, KULON METODUSBAN -- ES CSAK IRASRA JOGOSULT HIVONAK.
   *
   * A `setAssignees`, a `setPlacement` es a `move` valasza 2026-09-17 ota a
   * TELJES reszletlap, es mind a harom `requireWriteScope`-pal kezdodik. Az
   * pedig `mayWriteServiceJob` = `scope.kind === "internal"` -- vagyis partner
   * ezekre az utakra EL SEM JUT (sajat specje van:
   * `service-jobs.write-scope.spec.ts`).
   *
   * EZERT NEM VETIT EZ A METODUS: nem "elfelejtettuk", hanem a hivoi kore
   * kizarolag belso. A PRIVAT lathatosag tartja igy: aki uj publikus utat nyit
   * ra, annak a `detail()`-t kell hivnia, vagy sajat orzot tennie.
   */
  private async internalDetail(
    id: string,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail> {
    /**
     * A NEM LATHATO JEGY UGYANAZT A VALASZT ADJA, MINT A NEM LETEZO.
     *
     * Szandekos: egy kulon "nincs jogod" uzenet elarulna, hogy a jegy LETEZIK --
     * a szamabol pedig egy partner vegigprobalhatna, mennyi jegyunk van.
     */
    const row = await this.repository.detail(
      id,
      await this.visibilityFor(user),
    );
    if (row === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    /**
     * A TOROLT CSATOLMANYOK NYOMA -- A LATHATOSAG UTAN, NEM ELOTTE.
     *
     * A sorrend nem izles: ha a jegy nem lathato a hivonak, a fenti `null` mar
     * kivetelt dobott, tehat ide csak olyan azonositoval jutunk el, amit a
     * hivo LATHAT. Igy a naplo-lekerdezes nem kaphat sajat lathatosagi szurot
     * -- es nem is kell neki egy MASIK, amit kulon karban kellene tartani.
     */
    const removals = await this.repository.documentRemovals(row.id);
    // AZ UT A SORRAL EGYUTT ERKEZIK a tarolobol -- lasd ott az indokot.
    const ut = row.departmentPath ?? null;

    const belso: ServiceJobDetail = {
      id: row.id,
      jobNumber: row.jobNumber,
      previousNumber: row.previousNumber ?? null,
      kind: row.kind,
      maintenanceKind: row.maintenanceKind ?? null,
      maintenanceSteps:
        row.kind === "MAINTENANCE" && row.maintenanceKind === "GENERAL"
          ? {
              removedAt: row.removedAt?.toISOString() ?? null,
              atServiceAt: row.atServiceAt?.toISOString() ?? null,
              reinstalledAt: row.reinstalledAt?.toISOString() ?? null,
              commissionedAt: row.commissionedAt?.toISOString() ?? null,
            }
          : null,
      serviceWorksheets:
        row.kind === "MAINTENANCE" && row.maintenanceKind === "GENERAL"
          ? (await this.repository.serviceWorksheetsOf(row.id)).map(
              (document) => ({
                documentId: document.id,
                assetId: document.assetId,
                assetNumber: document.asset.assetNumber,
                assetName: document.asset.name,
                fileName: document.fileName,
                contentType: document.contentType,
                sizeBytes: document.sizeBytes,
                createdAt: document.createdAt.toISOString(),
              }),
            )
          : [],
      title: row.title,
      description: row.description,
      reporterPersonName: row.reporterPersonName ?? null,
      reporterName: serviceJobReporterName(
        row.openedById
          ? await this.repository.openerDisplayName(row.openedById)
          : null,
        row.reporterPersonName,
      ),
      /**
       * A RESZLETLAP REJTETT JEGYNEL IS ELERHETO, tehat itt mind a ket ertek
       * elofordulhat -- a lista-elemen alapbol mindig hamis.
       */
      hidden: row.hiddenAt !== null,
      status: row.status,
      ...statusFields(
        commonJobStatus(
          row.status,
          needsWorksheetFacts(row)
            ? ((await this.repository.commonWorksheetFacts([row.id])).get(
                row.id,
              ) ?? [])
            : [],
          row.kind,
        ),
      ),
      customerName: row.customer?.displayName ?? null,
      customerId: row.customerId,
      departmentId: row.departmentId,
      /**
       * A TELJES UT, NEM CSAK A SZULO. Ez a mezo korabban EGY szintet fuzott a
       * nev ele -- harom szintnel viszont ugyanugy nem mondja meg, melyik agrol
       * van szo, es a ket eset kivulrol egyforman nez ki.
       */
      departmentPath: ut,
      // A REGI MEZO MARAD, es most az UT osszefuzott alakja. A mobil csomag
      // sajat tipusdeklaraciokat tart, tehat ott a tomb nem jelenik meg
      // magatol -- ez a sor az, ami ott is javul.
      departmentName: ut ? ut.join(" / ") : null,
      createdAt: row.createdAt.toISOString(),
      // A tábla `readonly` tömböt ad (nem írható felül kívülről); a válasz
      // sima tömb, ezért itt másolat készül róla.
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      allowedSteps: [...allowedServiceJobSteps(row.status)],
      // AZ ÖSSZEFÉSÜLÉS ITT TÖRTÉNIK, NEM A KLIENSBEN. A sorrend szabály, és a
      // mobil csomag nem is éri el ezt a közös függvényt (nem függ a
      // `@acropora/types`-tól), tehát ott újraíródna - két kliens, két
      // sorrend, és a különbség néma, mert mindkettő hihetően néz ki.
      timeline: serviceJobTimeline({
        // A `toStatus` a naplo tablajan 2026-09-02 ota nullazhato (ADR-013),
        // mert a munkalap-esemenyeknek nincs cel-allapotuk. IDE OLYAN SOR NEM
        // ERHET, aminek nincs: a lekerdezes `STATUS_CHANGE`-re szur, es az
        // adatbazis CHECK-je szerint egy ilyen sor cel-allapot nelkul nem is
        // keletkezhet. Ez a sor tehat KET fuggetlen garancia utan all itt --
        // es azert eldobassal, nem kivetellel, mert egy olvasasi uton egy
        // lehetetlen sor miatt nem szabad a teljes reszletlapot elvenni.
        events: row.events.flatMap((event) =>
          event.toStatus === null
            ? []
            : [
                {
                  id: event.id,
                  fromStatus: event.fromStatus,
                  toStatus: event.toStatus,
                  note: event.note,
                  actorName: event.actor?.displayName ?? null,
                  createdAt: event.createdAt.toISOString(),
                },
              ],
        ),
        worksheets: row.worksheets.map((worksheet) => ({
          id: worksheet.id,
          number: worksheet.number,
          /*
            AZ URES STRING ITT NEM NEVTELENSEGET ALLIT, hanem azt, hogy a
            laphoz nem tartozik verzio, tehat nincs honnan tudni a nevet. A
            rajzolo ezt a ket esetet egyforman kezeli (visszaesik a szamra),
            de a null helyett azert all ures string, mert a mezo NEM
            elhagyhato: egy `null` a kliensekben kulon agat nyitna arra, ami
            ugyanaz a hiany.
          */
          subject: worksheet.versions[0]?.subject ?? "",
          createdAt: worksheet.createdAt.toISOString(),
          handedOverAt: worksheet.handedOverAt?.toISOString() ?? null,
          /*
            A SHEET WITHOUT A VERSION cannot occur through the service (a sheet
            is created with its first version), but the read must not throw
            on one: it reads as an empty draft, the same fallback the subject
            takes above.
          */
          status: worksheet.versions[0]?.status ?? "DRAFT",
          lineCount: worksheet.versions[0]?._count.lines ?? 0,
          laborHours: sumWorksheetLaborHours(
            worksheet.versions[0]?.lines ?? [],
          ).toString(),
        })),
        assets: row.assets.map((link) => ({
          id: link.id,
          assetId: link.assetId,
          assetNumber: link.asset.assetNumber,
          assetName: link.asset.name,
          assetCategoryName: link.asset.categoryRef?.name ?? null,
          attachedAt: link.createdAt.toISOString(),
        })),
        /**
         * A FAJLNEV A NAPLO SAJAT MASOLATABOL JON, es nem lehet mashonnan: a
         * dokumentum sora a torleskor megszunt. A `metadata` szabad alaku
         * JSON, tehat a kiolvasas OVATOS -- egy hianyzo vagy mas tipusu mezo
         * nem donthet el egy reszletlapot, ezert nevesitett helyettesitest kap.
         */
        documentRemovals: removals.map((removal) => {
          const meta =
            removal.metadata &&
            typeof removal.metadata === "object" &&
            !Array.isArray(removal.metadata)
              ? (removal.metadata as Record<string, unknown>)
              : {};
          return {
            id: removal.id,
            fileName:
              typeof meta.fileName === "string"
                ? meta.fileName
                : "ismeretlen fájl",
            /*
              A TIPUS VISSZAESESE `OTHER`, NEM `PHOTO`. A regebbi naplo-sorokban
              (a mai valtozas elottrol) nincs `documentType`, es egy hianyzo
              mezobol nem szabad fenykepet allitani -- az tobbet mondana, mint
              amit tudunk. Az `OTHER` az az ertek, ami nem allit semmit.
            */
            documentType: meta.documentType === "PHOTO" ? "PHOTO" : "OTHER",
            actorName: removal.user?.displayName ?? null,
            removedAt: removal.createdAt.toISOString(),
            /*
              A FELTOLTES ADATAI A NAPLO SAJAT MASOLATABOL -- mashonnan nem is
              jöhetnenek: a dokumentum sora, ami ezeket hordozta, a torleskor
              megszunt. A `null` itt azt mondja, hogy NEM TUDJUK (regebbi
              bejegyzes), nem azt, hogy nem volt feltoltve.
            */
            uploadedByName:
              typeof meta.uploadedByName === "string"
                ? meta.uploadedByName
                : null,
            uploadedAt:
              typeof meta.uploadedAt === "string" ? meta.uploadedAt : null,
          } as const;
        }),
        // az általános karbantartás lépései az idővonalra is felkerülnek (kártya e8d15fd8, acrobot 63965)
        maintenanceSteps:
          row.kind === "MAINTENANCE" && row.maintenanceKind === "GENERAL"
            ? {
                removedAt: row.removedAt?.toISOString() ?? null,
                atServiceAt: row.atServiceAt?.toISOString() ?? null,
                reinstalledAt: row.reinstalledAt?.toISOString() ?? null,
                commissionedAt: row.commissionedAt?.toISOString() ?? null,
              }
            : null,
      }),
      /**
       * ES UGYANEZ SAJAT LISTAKENT IS. NEM duplikacio: a naplo az IDORENDET
       * mondja meg, ez a HALMAZT -- es a hibajegybol nyitott munkalap ezt a
       * halmazt orokli. A naplobol kiolvasva a felvitel egy megjelenitesi
       * dontestol fuggne.
       */
      assets: row.assets.map((link) => ({
        id: link.id,
        assetId: link.assetId,
        assetNumber: link.asset.assetNumber,
        assetName: link.asset.name,
        assetCategoryName: link.asset.categoryRef?.name ?? null,
        attachedAt: link.createdAt.toISOString(),
      })),
      // A DELEGALT A BECENEVEN SZEREPEL, nem a hivatalos neven: a delegalas
      // belso munkaszervezes, nem dokumentum-tartalom. Ugyanaz a valasztas,
      // mint a munkalap felelosenel.
      assignees: row.assignees.map((assignee) => ({
        userId: assignee.userId,
        name: personDisplayName(assignee.user),
        assignedAt: assignee.assignedAt.toISOString(),
        // `null`, HA A DELEGALO AZONOSITOJA HIANYZIK (`assignedById` opcionalis
        // a semaban) VAGY A FELHASZNALO AZOTA TOROLVE LETT -- ugyanaz a
        // szabaly, mint a tobbi "azota torolt szemely" mezonel ezen a lapon
        // (pl. `ServiceJobStatusEvent.actorName`).
        assignedByName: assignee.assignedBy
          ? personDisplayName(assignee.assignedBy)
          : null,
      })),
      source: serviceJobSource(row),
    };

    /**
     * A PARTNER SAJAT ALAKOT KAP, NEM A BELSOT MEGSZURVE.
     *
     * Balazs dontese, 2026-09-21 12:07:32 UTC (message_id 1551565542886740020).
     * Az indok, amit elfogadott: a "nem latja" NEM vedelem -- a bongeszo
     * fejlesztoi ablaka elolvassa a valaszt, es ezek a mezok EGYETLEN feluleti
     * valtozasnyira vannak attol, hogy ki is rajzolodjanak.
     *
     * A VETITES A KOZOS CSOMAGBAN ALL (`partnerServiceJobDetail`), tehat a
     * partner KLIENS ugyanazt a tipust latja, amit a szerver eloallit.
     *
     * ES A SZALLITO IS PARTNER: a `supplier` hatokor ide el sem jut (a fenti
     * lathatosagi szuro eldobja), de ha egyszer eljutna, a `!== "internal"`
     * alak a SZUKEBB iranyba esik -- a `=== "customer"` alak csendben a belso
     * valaszt adna neki.
     */
    return belso;
  }

  /**
   * A RESZLETLAP, A HIVO HATOKORE SZERINT.
   *
   * A partner SAJAT ALAKOT kap, nem a belsot megszurve (Balazs dontese,
   * 2026-09-21 12:07:32 UTC, message_id 1551565542886740020). Az indok, amit
   * elfogadott: a "nem latja" NEM vedelem -- a bongeszo fejlesztoi ablaka
   * elolvassa a valaszt.
   *
   * ES A SZALLITO IS PARTNER: a `supplier` hatokor ide ma el sem jut (a
   * lathatosagi szuro eldobja), de ha egyszer eljutna, a `!== "internal"` alak
   * a SZUKEBB iranyba esik. A `=== "customer"` alak csendben a belso valaszt
   * adna neki.
   */
  async detail(
    id: string,
    user: AuthenticatedUser,
  ): Promise<ServiceJobDetail | ServiceJobPartnerDetail> {
    const belso = await this.internalDetail(id, user);
    return partnerScopeOf(user).kind === "internal"
      ? belso
      : partnerServiceJobDetail(belso);
  }

  /**
   * EGY MEGLEVO MUNKALAP A JEGY ALA.
   *
   * EZ A FOLYAMAT MASODIK FELE, es nelkule az elso fele sem teljes: a lap
   * keletkezhet hibajegy nelkul (a szerelo karbantartas kozben veszi fel), es a
   * jegy NALUNK szuletik meg utolag - akar hetekkel kesobb. Ha a mar meglevo
   * lapot nem lehet a jegy ala tenni, az az ut a felenel megall.
   *
   * HAROM KIMENET, ES MINDHAROM MAS MONDAT:
   *   nincs ilyen jegy vagy lap  -> nem talalhato
   *   a lap MAR jegy alatt all   -> utkozes, es MEGMONDJUK, hogy melyik alatt
   *   sikeres                    -> nyugta
   *
   * A MASODIKAT azert nem nyeljuk el: aki csatolni akar, es a lap mar mashol
   * van, annak nem az a kerdese, hogy "sikerult-e", hanem hogy HOL van.
   */
  async attachWorksheet(
    jobId: string,
    worksheetId: string,
    user: AuthenticatedUser,
  ) {
    this.requireWriteScope(user);
    const job = await this.repository.jobAttachState(jobId);
    if (job === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    const sheet = await this.repository.worksheetAttachState(worksheetId);
    if (sheet === null)
      throw new NotFoundException("A munkalap nem található.");
    if (sheet.serviceJobId !== null)
      throw new ConflictException(
        sheet.serviceJobId === jobId
          ? "Ez a munkalap már ehhez a hibajegyhez tartozik."
          : "Ez a munkalap már egy másik hibajegyhez tartozik.",
      );

    /*
     * A PARTNERNEK EGYEZNIE KELL, ES A KET ELTERESRE KET KULONBOZO MONDAT JAR,
     * mert a felhasznalonak KET KULONBOZO teendot adnak:
     *
     *   kulonbozo partner  -> a LAP a rossz: masikat kell valasztani
     *   a jegynek nincs    -> a JEGY hianyos: eloszor a partneret kell beallitani
     *
     * Egy kozos uzenet mindkettore ugyanaz a hiba lenne, mint a gondolatjel a
     * hiany helyen: elmondja, hogy valami nincs rendben, azt nem, hogy mit tegyen.
     *
     * MIERT NEM MEHET PARTNER NELKULI JEGY ALA (acrobot dontese, 2026-09-02; a
     * gazda ele MEG NEM jutott el, tehat NEM az o dontese): a
     * jegy CSENDBEN megkapna egy partner tulajdonat, esemeny nelkul -- epp abban
     * a rendszerben, ahol most epitjuk a naplot, hogy minden valtozasnak legyen
     * nyoma. A megengedo iranyban KET rossz allitas keletkezne egy muveletbol
     * (rossz helyen a lap ES rossz partnernel a jegy), es egyik sem kerdezett.
     *
     * MI NYITNA MEG: ha a partner nelkuli jegy GYAKORINAK bizonyul elesben, es
     * a plusz lepes zavaro. Akkor sem a csendes atvetel jonne, hanem egy
     * KIMONDOTT alak: a csatolas felajanlja a jegy partnerenek beallitasat, es
     * a felhasznalo megerositi. Ez ma nem dontheto el maskepp: nulla adatunk
     * van rola, mert a modul meg nem all elesben.
     */
    /**
     * A SZABALY KOZOS A LAP-NYITASSAL (`common/worksheet-under-ticket.ts`), a
     * MONDAT viszont ezé az uté: itt egy MAR LETEZO lap kerul a jegy ala, tehat
     * a felhasznalo masik lapot valaszt. A nyitasnal ugyanez a helyzet mast
     * jelent, es mas a teendo is.
     */
    const check = mayWorksheetJoinTicket({
      ticketCustomerId: job.customerId,
      worksheetCustomerId: sheet.customerId,
    });
    if (!check.ok)
      throw new BadRequestException(
        check.reason === "ticket-has-no-partner"
          ? "Ehhez a hibajegyhez még nincs partner. Először állítsd be a hibajegy partnerét."
          : "Ez a munkalap másik partnerhez tartozik, mint a hibajegy.",
      );

    const attached = await this.repository.attachWorksheet({
      serviceJobId: jobId,
      worksheetId,
      actorUserId: user.id,
    });
    // A FELTETEL A `WHERE`-BEN IS OTT VOLT: ha kozben mas csatolta, itt derul
    // ki, es nem irjuk felul csendben.
    if (!attached.ok)
      throw new ConflictException(
        "A munkalap időközben egy hibajegy alá került. Töltsd újra.",
      );
    return { ok: true };
  }

  /**
   * PARTNER EGY MEG PARTNER NELKULI JEGYRE.
   *
   * MIERT KELL: a felvitel nem koveteli meg a partnert (a jegy tipikusan egy
   * mar meglevo lapbol szuletik, aminek van partnere), a CSATOLAS viszont
   * igen. Enelkul az ut nelkul egy partner nelkul megnyitott jegy BENT RAGAD:
   * soha nem tud lapot fogadni, es a feluleten nincs kiut. Ez rosszabb, mint a
   * hiany, mert ELOALL es UTANA ALL.
   *
   * ES AMI EZ NEM: ATSOROLAS. Egy jegy, aminek MAR van partnere, ezen az uton
   * nem valtoztathato meg, es ez KIMONDOTT dontes, nem mellekhatas:
   *
   *   - a partner megvaltoztatasa egy MAR CSATOLT lappal rendelkezo jegyen
   *     azonnal eltérest csinalna a jegy es a lap partnere kozott -- pont azt a
   *     rest nyitna ujra, amit a csatolas-ellenorzes bezart, csak egy masik
   *     ajton;
   *   - egy jegynek pedig csak akkor lehet lapja, ha VAN partnere (a csatolas
   *     ezt koveteli), tehat a "partner megvaltoztatasa" gyakorlatilag mindig
   *     olyan jegyet erint, ami mar dolgozik -- az pedig ATSOROLAS, ugyanazokkal
   *     a nyitott kerdesekkel, mint a lap athelyezese masik jegy ala.
   *
   * A TILTAS TEHAT HANGOS: a felhasznalo megtudja, hogy amit akar, az mas
   * muvelet. A megengedo irany NEMA lenne: ket partner egy jegyen, es senki
   * nem keresi.
   */
  async setPartner(jobId: string, customerId: string, user: AuthenticatedUser) {
    this.requireWriteScope(user);
    const job = await this.repository.jobAttachState(jobId);
    if (job === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    if (job.customerId !== null)
      throw new ConflictException(
        "Ennek a hibajegynek már van partnere. A partner megváltoztatása átsorolás, arra ma nincs út.",
      );

    if (!(await this.repository.customerExists(customerId)))
      throw new NotFoundException("A partner nem található.");

    const updated = await this.repository.setPartner({
      id: jobId,
      customerId,
    });
    // A FELTETEL A `WHERE`-BEN IS OTT VOLT: ha kozben mas allitotta be, itt
    // derul ki, es nem irjuk felul csendben.
    if (!updated.ok)
      throw new ConflictException(
        "A hibajegy időközben partnert kapott. Töltsd újra, és nézd meg, mi történt.",
      );
    return { ok: true };
  }

  /**
   * A LAP LEVALASZTASA A JEGYROL -- A CSATOLAS VISSZAUTJA.
   *
   * MIERT KELL: a csatolas egy legordulobol valaszt, a lapokat pedig sokszor
   * sorszam nelkul kell megkulonboztetni (a piszkozatnak nincs szama). Egy
   * rossz valasztas enelkul OROKRE ott hagyna a lapot, es meg egy masik
   * csatolassal sem lenne javithato -- azt a sajat utkozes-orzonk zarja ki.
   *
   * ES AMI EZ NEM: ATSOROLAS. Ez az allapot, ahova visszavisz (a lap jegy
   * nelkul), a modellben amugy is letezik es rendes: a lap keletkezhet jegy
   * nelkul. Az atsorolas ezzel szemben uj kerdeseket nyitna (mi legyen a regi
   * jegy naplojaval, mit lat a partner), es azokra ma nincs dontes.
   */
  async detachWorksheet(
    jobId: string,
    worksheetId: string,
    user: AuthenticatedUser,
  ) {
    this.requireWriteScope(user);
    // A LEVALASZTAS NEM NEZI A PARTNERT, es ez nem feledekenyseg: a partner-
    // egyezes a BEKERULES feltetele. Egy mar csatolt lapot levenni akkor is
    // szabad kell hogy legyen, ha a partner idokozben elmozdult -- kulonben
    // epp a hibas allapotot zarnank be.
    const job = await this.repository.jobAttachState(jobId);
    if (job === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    const sheet = await this.repository.worksheetAttachState(worksheetId);
    if (sheet === null)
      throw new NotFoundException("A munkalap nem található.");
    if (sheet.serviceJobId !== jobId)
      throw new ConflictException(
        sheet.serviceJobId === null
          ? "Ez a munkalap nem tartozik hibajegyhez."
          : "Ez a munkalap egy másik hibajegyhez tartozik.",
      );

    const detached = await this.repository.detachWorksheet({
      serviceJobId: jobId,
      worksheetId,
    });
    if (!detached.ok)
      throw new ConflictException(
        "A munkalap időközben elmozdult. Töltsd újra, és nézd meg, mi történt.",
      );
    return { ok: true };
  }

  /**
   * EGY LÉPÉS A JEGYEN, A TÁBLA SZERINT.
   *
   * A SZABÁLYT A TISZTA FÜGGVÉNY MONDJA MEG, nem ez a metódus: itt csak az
   * dől el, mi történjen az elutasítással. Így az átmenetek szabálya
   * adatbázis nélkül is mérhető marad.
   *
   * AZ ELUTASÍTÁS MEGNEVEZI, MI MEHETNE HELYETTE. Egy puszta „nem lehet"
   * arra kényszerítené a felhasználót, hogy sorra próbálgassa a gombokat -
   * és a válasz úgyis a szerveren áll, tehát olcsóbb kimondani.
   */
  /**
   * A JEGY ELREJTESE VAGY VISSZAALLITASA.
   *
   * UGYANAZ AZ ALAK, MINT A MUNKALAPNAL: egy metodus ket iranyra, es a
   * hatokor-korlat itt all, nem a kontrolleren. A `requireWriteScope` az a
   * meglevo ellenorzes, ami mar ma kimondja, hogy iras csak belso utrol jon --
   * nem irtam melle masodikat.
   *
   * ES AMIT EZ SZANDEKOSAN NEM CSINAL: nem rejti el a jegy MUNKALAPJAIT. Egy
   * jegy alatt allhat valodi lap, es a lanc (jegy -> lap -> teljesitesi
   * igazolas -> szamla) ep marad. A rejtes per sor megy.
   */
  async setHidden(
    id: string,
    hidden: boolean,
    user: AuthenticatedUser,
  ): Promise<void> {
    /**
     * KET KULONBOZO KERDES, ES MIND A KETTO KELL.
     *
     * A `requireWriteScope` a PARTNERT zarja ki (csak belso utrol jon iras); a
     * `SERVICE_HIDE` a sajat szerelo kollegainkat, akik `SERVICE_MANAGE`-et
     * viselnek. Egyik sem helyettesiti a masikat: a `SERVICE_MANAGE` jogot a
     * partner-fiokok is viselik, tehat jog-ellenorzes onmagaban nem zarna ki
     * oket.
     *
     * A kontrolleren is all `SERVICE_HIDE` kapu. Ez a sor azt vedi, ami a
     * dekoratort megkerulne: egy masodik hivo (utemezes, import, masik
     * vegpont).
     */
    this.requireWriteScope(user);
    if (!hasPermission(user, PERMISSIONS.SERVICE_HIDE))
      throw new ForbiddenException(
        "A hibajegy elrejtése admin jogkör: ehhez a művelethez nincs jogosultságod.",
      );
    /**
     * A LETEZES ELLENORZESE ELOSZOR. Enelkul egy ismeretlen azonositora a
     * Prisma `update` dobna, es a hivo nyers adatbazis-hibat kapna a "nem
     * talalhato" helyett.
     */
    const status = await this.repository.statusOf(id);
    if (status === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );
    await this.repository.setHidden(id, hidden ? new Date() : null, user.id);
  }

  /**
   * A RENDSZER SAJÁT VISSZAVONÁSA egy sikertelen létrehozásnál (kártya f1c14dcb; acrobot 56144, 56153): a karbantartási lap létrehozása közben a szerződés alkalomkeretét egy párhuzamos
   * foglalás elvitte, a lap és a munkalap-piszkozatai viszont már léteznek. NEM esik a felhasználói lezárási kapu alá (`move` -> `requireClosableWorksheets`): az a vevő eszközét védi, ez a
   * lap másodperce jött létre, gép nem érkezett. A lap LEMONDVA marad (nyom marad róla), az érintetlen piszkozatai el vannak rejtve. Csak NEW állapotú lapot ír át: ha közben más
   * lépett, vagy már lemondták, nem nyúl hozzá (nem hiba: a hívó a saját hibáját dobja tovább). Felhasználói útról nem hívható: nincs végpontja.
   */
  async cancelFailedCreation(
    id: string,
    note: string,
    actorUserId: string,
  ): Promise<void> {
    const from = await this.repository.statusOf(id);
    if (from !== "NEW") return;
    const result = await this.repository.cancelFailedCreation({
      id,
      note,
      actorUserId,
    });
    if (!result.ok)
      this.logger.warn(
        `A sikertelen létrehozás visszavonása kimaradt (${id}): közben más állapotba lépett.`,
      );
  }

  async move(
    id: string,
    input: MoveServiceJobDto,
    actorUserId: string,
    user: AuthenticatedUser,
  ) {
    this.requireWriteScope(user);
    const from = await this.repository.statusOf(id);
    if (from === null)
      throw new NotFoundException(
        "A hibajegy vagy karbantartási lap nem található.",
      );

    if (!isServiceJobStepAllowed(from, input.to)) {
      const lehet = allowedServiceJobSteps(from);
      throw new BadRequestException(
        lehet.length === 0
          ? `${(await this.jobWords(id)).ez} lezárult, nincs több lépése.`
          : `Ebből az állapotból ezek a lépések mehetnek: ${lehet.join(", ")}.`,
      );
    }

    /**
     * A LEZARAS KAPUJA: ALAIRATLAN MUNKALAP FOLOTT NEM ZARHATO LE A JEGY.
     *
     * Balazs, 2026-09-18 18:06:13 UTC: „Ha nem kerul ala munkalap, akkor
     * lezarhato. Ha kerul ala munkalap, akkor csak ugy zarhato le ha a munkalap
     * ala van irva."
     *
     * KET FELTETEL, KET KULONBOZO HATOKORREL -- a reszletes indok a policy
     * fejleceben all (`worksheet-signature-gate.ts`), itt csak a lenyeg:
     *
     *   alairas  CSAK a `COMPLETED` lepesre. Nautilus indoka (2026-09-18)
     *            valtozatlanul all: az elallt jegyre epp az a jellemzo, hogy
     *            NEM lett belole munka.
     *   atadas   a `CANCELLED` lepesre IS. Az atadas a GEPROL szol, ami nem
     *            allt el: ha elallunk, mikozben a vevo eszkoze nalunk van, a
     *            jegy kikerul az aktiv listabol, es SEMMI nem koveti tovabb.
     *
     * A HIVAS EZERT ATADJA A CELALLAPOTOT, nem a hivohely donti el, melyik
     * feltetel all. Igy a ket hatokor EGY helyen latszik, es nem lehet az
     * egyiket a masik elgepelesenek nezni.
     */
    if (input.to === "COMPLETED" || input.to === "CANCELLED")
      await this.requireClosableWorksheets(id, input.to);

    /**
     * A CSUPA SZOKOZ UGYANAZ, MINT A SEMMI. A megjegyzes ELHAGYHATO (Balazs
     * dontese, 2026-09-03), de ha be van irva, akkor tartalom legyen: egy
     * szokozokbol allo szoveg kitoltott mezonek latszik, es ures sort vinne a
     * jegy tortenetebe. A `|| null` ezert all itt: a hianyt EGYFELE alak
     * jelolje, ne ketfele.
     */
    const note = input.note?.trim() || null;

    const moved = await this.repository.move({
      id,
      from,
      to: input.to,
      note,
      actorUserId,
    });
    // A LÉPÉS FELTÉTELE A `from` VOLT: ha közben más lépett, nem írjuk felül
    // csendben, hanem megmondjuk, hogy elmozdult alattunk.
    if (!moved.ok)
      throw new ConflictException(
        `${(await this.jobWords(id)).a} időközben másik állapotba került. Töltsd újra, és nézd meg, mi történt.`,
      );

    /**
     * A VÁLASZ A TELJES RÉSZLETLAP, NEM NYUGTA -- ÉS EZ ÉLES HIBÁBÓL JÖN.
     *
     * 2026-09-17-ig `{ ok: true }` ment vissza, a telefon kliense viszont
     * `ServiceJobDetail` típusúnak DEKLARÁLTA ugyanezt a választ. A fordító
     * ezt nem láthatta: az Expo app nem húzhatja be a munkatér csomagjait,
     * tehát a válasz típusait MÁSOLJA, és egy másolat önmagával konzisztens.
     * A képernyő a nyugtát tette a gyorsítótárba, a következő kirajzolás
     * pedig `detail.assets.length` értéken állt meg -- React Native-ben ez
     * nem hibaüzenet, hanem KILÉPÉS. Balázs jelentése: „a hibajegynél ha
     * allapotot leptetek kilep az alkalmazas".
     *
     * UGYANAZ AZ ALAK, mint a `setAssignees` és a `setPlacement` fölött:
     * nyugta után a felület MÉG egy lekérdezést indítana, és a két válasz
     * között a jegy már mozdulhatott. Egy körből friss lap jön, és a napló
     * új sora -- a lépés bizonyítéka -- rajta van.
     */
    return this.internalDetail(id, user);
  }
}
