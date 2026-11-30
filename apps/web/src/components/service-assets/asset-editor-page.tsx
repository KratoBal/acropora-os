"use client";

import {
  Alert,
  Textarea,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotDateField,
  PilotFormField,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import {
  assetLabelCreateProblem,
  hasPermission,
  normalizeAssetLabelCode,
  normalizePerformanceValue,
  PERMISSIONS,
  type AssetCriticality,
  type AssetKind,
  type AssetHierarchyItem,
  type AssetListItem,
  type AssetOwnerOption,
  type AssetOwnerType,
  type AssetPhaseConnection,
  type AssetStatus,
  type UnitOfMeasure,
  type AssetCategory,
  type AssetFunction,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import { ServiceListHeader } from "@/components/service/service-list-chrome";
import { ServiceOfflineNotice } from "@/components/service/service-offline-notice";
import { useReturnTo } from "@/components/navigation-history";
import { assetsApi } from "@/lib/api/assets";
import { assetCategoriesApi } from "@/lib/api/asset-categories";
import { assetFunctionsApi } from "@/lib/api/asset-functions";
import { suppliersApi } from "@/lib/api/suppliers";
import { unitsOfMeasureApi } from "@/lib/api/units-of-measure";
import {
  PERFORMANCE_PROBLEM_MESSAGES,
  performancePairProblem,
  performanceUnitOptions,
} from "./asset-performance-field";
import { buildSiteOptions, type SiteOption } from "@/lib/partners/site-tree";
import {
  assetCriticalityLabel,
  assetKindLabel,
  assetStatusLabel,
} from "./asset-labels";
import {
  ASSET_CURRENT_DRAW_UNIT,
  ASSET_POWER_CONSUMPTION_UNIT,
  assetPhaseConnectionLabel,
  assetUnitApplies,
} from "@acropora/types";
import { AssetUnitAdornment } from "./asset-unit-adornment";
import { AssetMaintenanceCadenceFields } from "./asset-maintenance-cadence-fields";
import {
  emptyMaintenanceCadenceForm,
  maintenanceCadenceFormOf,
  maintenanceCadenceProblem,
  maintenanceMonthsToSave,
} from "./asset-maintenance-form";

import {
  parentAssetRows,
  parentAssetTruncation,
  useParentAssetOptions,
} from "./use-parent-asset-options";

const toIsoDate = (value: string) =>
  value ? `${value}T00:00:00.000Z` : undefined;
const inputDate = (value?: string) => value?.slice(0, 10) ?? "";

const ownerKey = (type: AssetOwnerType, id: string) => `${type}:${id}`;

export function AssetEditorPage({ assetId }: { assetId?: string }) {
  const { session } = useAuth();
  const router = useRouter();
  const backToList = useReturnTo("/szerviz/eszkozok");
  const token = session?.token ?? "";
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_MANAGE),
  );
  const [owners, setOwners] = useState<AssetOwnerOption[]>([]);
  const [units, setUnits] = useState<SiteOption[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [selectedOwner, setSelectedOwner] = useState("");
  const [customerAddressId, setCustomerAddressId] = useState("");
  const [parentAssetId, setParentAssetId] = useState("");
  const [parentSearch, setParentSearch] = useState("");
  /** A választott szülő, hogy a kereső ne ejtse ki a választóból. */
  const [parentChoice, setParentChoice] = useState<AssetHierarchyItem | null>(
    null,
  );
  const [kind, setKind] = useState<AssetKind>("EQUIPMENT");
  const [status, setStatus] = useState<AssetStatus>("ACTIVE");
  const [criticality, setCriticality] = useState<AssetCriticality>("NORMAL");
  const [name, setName] = useState("");
  /**
   * A NÉV-ÜTKÖZÉS FIGYELMEZTETÉSE, CSAK FELVITELNÉL.
   *
   * `null`: nincs megjelenítendő figyelmeztetés (még nem ellenőriztük, vagy
   * nulla találat volt). A NÉV VÁLTOZÁSA MINDIG TÖRLI -- lásd a lenti
   * `useEffect`-et --, mert a figyelmeztetés egy KONKRÉT névre szól, és egy
   * időközben átírt mező mellett a régi találat félrevezetne.
   */
  const [nameDuplicates, setNameDuplicates] = useState<AssetListItem[] | null>(
    null,
  );
  /**
   * A KATEGORIA MOSTANTOL AZONOSITO, NEM SZOVEG.
   *
   * Az ures sztring a „nincs megadva" allapot -- a `null`-t a mentes allitja
   * elo belole. Ket kulon allapotot (ures kontra null) a valaszto nem tud
   * megkulonboztetni, es nem is kell: a `<option value="">` ugyanazt jelenti.
   */
  const [categoryId, setCategoryId] = useState("");
  /**
   * AZ ESZKOZON MOST ALLO KATEGORIA NEVE -- KULON ALLAPOT, ES NEM PAZARLAS.
   *
   * A valaszto a torzsadat AKTIV sorait keri (a kivezetett ott pont azt hozna
   * vissza, ami miatt kivezettuk). Egy eszkozon viszont ALLHAT kivezetett
   * kategoria: a kivezetes a VALASZTOT szukiti, nem a mar rogzitett erteket
   * tunteti el.
   *
   * Enelkul a `<select>` erteke olyan azonosito lenne, amihez nincs `<option>`,
   * es a bongeszo URESET mutatna -- a kezelo azt hinne, nincs kategoria
   * beallitva. Ugyanaz a hiba, amit a matricakodnal mar egyszer megfizettunk.
   */
  const [categoryName, setCategoryName] = useState("");
  const [categories, setCategories] = useState<AssetCategory[]>([]);
  /**
   * A FUNKCIO -- FUGGETLEN A KATEGORIATOL, UGYANAZ AZ ALAK.
   *
   * Balazs kerese, 2026-09-22 (kanban 68add892): „ugyanugy legordulo menube
   * meg kellene jeleniteni". A `functionId`/`functionName` par szo szerint a
   * `categoryId`/`categoryName` par -- lasd ott a teljes indoklast.
   */
  const [functionId, setFunctionId] = useState("");
  const [functionName, setFunctionName] = useState("");
  const [functions, setFunctions] = useState<AssetFunction[]>([]);
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  /**
   * A MEZŐ NEVE 2026-09-23-IG "inventoryNumber" VOLT, A FELIRATA "Leltári
   * szám" -- Balázs kérése (11:55): ez a mező mindig a partner saját kódja
   * volt, a felirat félrevezető. Az igazi leltári szám ÚJ, külön mező (ma
   * még nincs felülete, lásd a séma jegyzetét).
   */
  const [partnerInternalCode, setPartnerInternalCode] = useState("");
  /**
   * AZ ELORE NYOMTATOTT MATRICA KODJA, CSAK FELVITELNEL.
   *
   * KET KULONBOZO AZONOSITO VAN, ES A LAP EDDIG CSAK AZ EGYIKET ISMERTE. Az
   * `Asset.qrToken` az ADATBAZIS alapertelmezese (`@default(uuid())`), tehat
   * minden eszkoz kap egyet, barhonnan is viszik fel -- abbol keszul az adatlap
   * letoltheto QR kepe, es az a beolvasas kulcsa. Az `AssetLabel` ettol
   * fuggetlen: az elore KINYOMTATOTT matricak keszlete (`V2196` alak).
   *
   * BALAZS EZT MERTE VISSZA 2026-09-16 10:32-kor (Discord, Acropora OS szal),
   * szo szerint: "automatikusan egy qr kodot is hzzarendel. de ez igy nem jo,
   * mert nem a qr kod torzsbol veszi". Igaza volt: a szerver oldal es a MOBIL
   * urlap ota kesz, a webes urlapon viszont EGYALTALAN nem volt mezo ra, tehat
   * webrol felvitt eszkozhoz nyomtatott matricat semmilyen uton nem lehetett
   * rendelni.
   *
   * BEIRHATO MEZO, NEM LEGORDULO A SZABAD KODOKBOL. Balazs dontese ugyanabban a
   * korben (10:35): "beirnám kézzel". A `labels/free` vegpont letezik, tehat a
   * legordulo megepitheto lenne -- nem azert nincs, mert nem megy.
   */
  const [labelCode, setLabelCode] = useState("");
  /**
   * A TELJESITMENY ES A MERTEKEGYSEGE -- KET MEZO, EGY ADAT.
   *
   * A ketto EGYUTT mozog: a tablan CHECK all rajta, tehat fel par nem
   * menthetó. Az urlap ezt a szabalyt MEGISMETLI (a mondat a mezo mellett
   * jelenik meg), nem helyettesiti.
   *
   * MIERT SZOVEG A SZAM: a tarolt alak `decimal(19,6)`. Szamma alakitva a
   * bongeszo lebegopontos tipusan menne at, es egy 0,1-es lepeskoz mar
   * `0.30000000000000004` alakban jonne vissza a kezelonek.
   */
  const [performance, setPerformance] = useState("");
  const [performanceUnitId, setPerformanceUnitId] = useState("");
  const [performanceUnits, setPerformanceUnits] = useState<UnitOfMeasure[]>([]);
  /**
   * NEM SIKERULT BETOLTENI a mertekegysegeket -- szemben azzal, hogy NINCS
   * ilyen torzsadat. A ketto eddig ugyanazt a legordulot adta: csak a "Nincs
   * megadva" sort.
   */
  const [performanceUnitsFailed, setPerformanceUnitsFailed] = useState(false);
  /**
   * AZ ESZKOZON MA ALLO EGYSEG, KULON -- MERT LEHET, HOGY MAR KIVEZETTEK.
   *
   * A valaszto az AKTIVAKAT kinalja. Ha az eszkozon egy azota kivezetett
   * egyseg all, es csak az aktivak lennenek a listaban, a legordulo az ELSO
   * elemre esne vissza: a kezelo megnyitja a lapot, egy szot sem ir, ment --
   * es a mertekegyseg megvaltozik. Nemán.
   */
  const [currentUnit, setCurrentUnit] = useState<UnitOfMeasure | undefined>();
  /**
   * A TERFOGAT ES A FOGYASZTAS -- FUGGETLEN A TELJESITMENYTOL, KULON MEZOK.
   *
   * Kanban 8c77cf3e, 2026-09-23: 136 eszkozon EGYSZERRE all teljesitmeny
   * (m3/h) ES fogyasztas (kW), tehat a meglevo performance-part nem lehet
   * ujrahasznositani. Mindket mezo MINDIG egy fix egysegben ertendo (m3,
   * illetve kW), nincs kulon mertekegyseg-valaszto -- ellentetben a
   * teljesitmennyel.
   */
  const [volume, setVolume] = useState("");
  /**
   * AZ ARAMFELVETEL, AMPERBEN -- SZABAD SZOVEG (Balazs, 2026-10-21, kanban
   * 541e2716). A korabbi, kW-ban vezetett `powerConsumption` szam helyett:
   * ugyanolyan alak, mint az eredeti bejegyzes ("6,15/5,5"), de A-ben.
   */
  const [currentDraw, setCurrentDraw] = useState("");
  /** A BEKOTES: egy fazis vagy harom. Ures is lehet. */
  const [phaseConnection, setPhaseConnection] = useState<
    AssetPhaseConnection | ""
  >("");
  /**
   * A FOGYASZTAS EREDETI SZOVEGE, kW-BAN -- ez 2026-10-21 ota a fogyasztas
   * egyetlen tarolt alakja ("0,75 kW", "6,15/5,5").
   */
  const [powerConsumptionRaw, setPowerConsumptionRaw] = useState("");
  /**
   * A TÁBLÁZAT ELSŐ OSZLOPA, NYERS SZÖVEGKÉNT.
   *
   * Balázs kérése, 2026-09-23 (kanban 8c77cf3e), szó szerint: "kapjon saját
   * mezőt" -- a keresőbe beírva ennek a mezőnek kell megtalálnia az
   * eszközt.
   *
   * A FELIRAT MÁSODSZOR VÁLTOZOTT MEG UGYANAZON A NAPON. Eredetileg "MAT
   * kód" állt itt, a forrás táblázat "Teljes lista" lapjának oszlopfejléce
   * alapján -- ez viszont a lapon KÉT különböző helyszíni címke
   * összemosása: az LSS-lapok "MAT kód"-ot, a Biodom lapjai "FP kód"-ot
   * használnak. A mai 16 rögzített eszköz mind a Biodom területéről való,
   * tehát mind FP. Balázs 18:59-kor az EGÉSZ mezőre az FP alakot
   * választotta ("Legyen az FP/Elektromos"), nem csak a Biodomra.
   */
  const [electricalCode, setElectricalCode] = useState("");
  const [installedAt, setInstalledAt] = useState("");
  const [warrantyExpiresAt, setWarrantyExpiresAt] = useState("");
  const [serviceIntervalDays, setServiceIntervalDays] = useState("");
  const [nextServiceAt, setNextServiceAt] = useState("");
  const [cadence, setCadence] = useState(emptyMaintenanceCadenceForm);
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState("");

  const owner = owners.find(
    (item) => ownerKey(item.type, item.id) === selectedOwner,
  );
  const addresses = owner?.addresses ?? [];

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    /**
     * A SORREND itt állítás, nem stílus: előbb az eszköz, utána a lista.
     *
     * A tulajdonos-lista mostantól a szerviz-jelölt partnereké, tehát egy
     * MEGLÉVŐ eszköz tulajdonosa hiányozhat belőle (webshopos vevő vagy nem
     * szerviz-jelölt partner). A szerkesztő ezért megmondja a szervernek, kit
     * kell mindenképp visszaadnia. Enélkül a kötelező mező üresen állna, és a
     * mentés vagy elakadna, vagy csendben más tulajdonost írna oda.
     */
    (assetId
      ? assetsApi.detail(token, assetId, controller.signal)
      : Promise.resolve(null)
    )
      .then(async (asset) => {
        const ownerResult = await assetsApi.owners(
          token,
          controller.signal,
          asset ? { type: asset.owner.type, id: asset.owner.id } : null,
        );
        return [ownerResult, asset] as const;
      })
      .then(([ownerResult, asset]) => {
        setOwners(ownerResult.items);
        if (!asset) return;
        setSelectedOwner(ownerKey(asset.owner.type, asset.owner.id));
        setCustomerAddressId(
          asset.owner.type === "CUSTOMER" ? (asset.address?.id ?? "") : "",
        );
        setDepartmentId(asset.unit?.id ?? "");
        setParentAssetId(asset.parent?.id ?? "");
        setParentChoice(asset.parent ?? null);
        setKind(asset.kind);
        setStatus(asset.status);
        setCriticality(asset.criticality);
        setName(asset.name);
        setCategoryId(asset.categoryId ?? "");
        setCategoryName(asset.category ?? "");
        setFunctionId(asset.functionId ?? "");
        setFunctionName(asset.function ?? "");
        setManufacturer(asset.manufacturer ?? "");
        setModel(asset.model ?? "");
        setSerialNumber(asset.serialNumber ?? "");
        setPartnerInternalCode(asset.partnerInternalCode ?? "");
        setLabelCode(asset.labelCode ?? "");
        setPerformance(asset.performance ?? "");
        setPerformanceUnitId(asset.performanceUnit?.id ?? "");
        // A MOSTANI EGYSEG A VALASZBOL JON, nem a listabol: ha kozben
        // kivezettek, a lista nem tartalmazza, az eszkozon viszont ott all.
        setCurrentUnit(
          asset.performanceUnit
            ? {
                ...asset.performanceUnit,
                kind: "PERFORMANCE",
                isActive: true,
                sortOrder: 0,
              }
            : undefined,
        );
        setVolume(asset.volume ?? "");
        setCurrentDraw(asset.currentDraw ?? "");
        setPhaseConnection(asset.phaseConnection ?? "");
        setPowerConsumptionRaw(asset.powerConsumptionRaw ?? "");
        setElectricalCode(asset.electricalCode ?? "");
        setInstalledAt(inputDate(asset.installedAt));
        setWarrantyExpiresAt(inputDate(asset.warrantyExpiresAt));
        setServiceIntervalDays(asset.serviceIntervalDays?.toString() ?? "");
        setNextServiceAt(inputDate(asset.nextServiceAt));
        setCadence(maintenanceCadenceFormOf(asset));
        setDescription(asset.description ?? "");
        setNotes(asset.notes ?? "");
        setUpdatedAt(asset.updatedAt);
      })
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A partnerlista nem tölthető be.",
          );
      })
      .finally(() => setLoadingOptions(false));
    return () => controller.abort();
  }, [assetId, canManage, token]);

  // AZ ALEGYSEGEK a partner sajat kepernyojerol mar ismert vegponton jonnek: ez
  // ugyanaz a fa, amit ott „Alegysegek" neven szerkesztenek. Vevo tulajdonosnal
  // nincs mit betolteni -- ott a cim a pontositas.
  /**
   * A KATEGORIA-LISTA EGYSZER TOLTODIK BE, a lap eletere.
   *
   * Nem fugg a partnertol vagy az eszkoztol: GLOBALIS torzsadat. Ha a
   * betoltes elhasal, a valaszto URES marad -- es akkor a felvivo nem tud
   * kategoriat adni, de a TOBBI mezot igen. Ez szandekosan nem blokkolja a
   * lapot: a kategoria elhagyhato, es egy fel-betoltott urlap tobbet er, mint
   * egy hibauzenet a helyen.
   */
  useEffect(() => {
    const controller = new AbortController();
    void assetCategoriesApi
      .list(token, false, controller.signal)
      .then((result) => setCategories(result.items))
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A kategóriák nem tölthetők be.",
          );
      });
    return () => controller.abort();
  }, [token]);

  /**
   * A FUNKCIO-LISTA UGYANUGY, ES FUGGETLENUL A KATEGORIATOL toltodik be --
   * lasd a fenti kategoria-effektus fejleceit.
   */
  useEffect(() => {
    const controller = new AbortController();
    void assetFunctionsApi
      .list(token, false, controller.signal)
      .then((result) => setFunctions(result.items))
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A funkciók nem tölthetők be.",
          );
      });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    setUnits([]);
    if (!owner || owner.type !== "SUPPLIER") return;
    const controller = new AbortController();
    void suppliersApi
      .units(token, owner.id, controller.signal)
      .then((result) => setUnits(buildSiteOptions(result.items)))
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A partner helyszínei nem tölthetők be.",
          );
      });
    return () => controller.abort();
  }, [owner, token]);

  /**
   * A TELJESITMENY-EGYSEGEK, EGYSZER.
   *
   * CSAK AZ AKTIVAK jonnek: a kivezetett egyseg a valasztobol esik ki. Az
   * eszkozon MAR allo egyseget ettol fuggetlenul mutatjuk (lasd
   * `performanceUnitOptions`) -- a kivezetes a valasztekot szukiti, nem a
   * multat irja at.
   *
   * A HIBA ITT NEM ALLITJA MEG A LAPOT. Ha a torzsadat nem tolthető be, a
   * tobbi mezo akkor is szerkeszthető marad; a teljesitmeny legordulojen ez
   * annyit jelent, hogy ures. Egy egesz urlapot elvenni egy MELLEKES lista
   * miatt nagyobb kar, mint a hianyzo valaszto.
   */
  useEffect(() => {
    const controller = new AbortController();
    void unitsOfMeasureApi
      .list(token, "PERFORMANCE", { signal: controller.signal })
      .then((result) => setPerformanceUnits(result.items))
      /*
        AZ URLAPOT NEM ALLITJUK MEG (lasd a fenti jegyzetet) -- EZ VALTOZATLAN.

        AMI VALTOZOTT: a HIBA es az URES TORZSADAT eddig ugyanugy nezett ki. A
        legordulo mind a ket esetben csak a "Nincs megadva" sort kinalja, es a
        kezelo abbol azt olvassa ki, hogy nincs mertekegyseg -- nem azt, hogy
        most nem tudtuk lekerdezni. Offline ez lenne az ALAPHELYZET.

        Az `AbortError` NEM hiba: a sajat lemondasunk.
      */
      .catch((cause) => {
        setPerformanceUnits([]);
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setPerformanceUnitsFailed(true);
      });
    return () => controller.abort();
  }, [token]);

  // a felvitellel közös, szűkített lista; ő maga és a leszármazottai nélkül
  const { items: parentAssets, total: parentAssetTotal } =
    useParentAssetOptions({
      token,
      owner,
      departmentId,
      search: parentSearch,
      excludeSubtreeOf: assetId,
      onError: setError,
    });

  useEffect(() => {
    if (assetId) return;
    const interval = Number.parseInt(serviceIntervalDays, 10);
    if (!Number.isInteger(interval) || interval < 1) return;
    const base = installedAt
      ? new Date(`${installedAt}T00:00:00.000Z`)
      : new Date();
    base.setUTCDate(base.getUTCDate() + interval);
    setNextServiceAt(base.toISOString().slice(0, 10));
  }, [assetId, installedAt, serviceIntervalDays]);

  /**
   * A NÉV-ÜTKÖZÉS FIGYELMEZTETÉSE A NÉV VÁLTOZÁSÁVAL ELÉVÜL.
   *
   * Enélkül egy "mentsd mégis" utáni átírás a RÉGI névre kapott találatot
   * mutatná tovább -- vagy fordítva, egy megkerült figyelmeztetés némán
   * érvényben maradna egy már megváltozott névhez.
   *
   * RENDERELÉS KÖZBEN, NEM `useEffect`-BEN: ez a React saját ajánlott
   * mintája arra, hogy egy állapot egy MÁSIK érték változásával nullázódjon
   * (https://react.dev/learn/you-might-not-need-an-effect -- "Adjusting
   * some state when a prop changes"). Egy effektusban hívott `setState`
   * plusz render-kört nyit; ez a forma ugyanabban a körben old fel.
   */
  const [checkedName, setCheckedName] = useState(name);
  if (checkedName !== name) {
    setCheckedName(name);
    setNameDuplicates(null);
  }

  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs jogosultságod eszköz rögzítéséhez"
        description="service.manage jogosultság szükséges."
      />
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!owner || !name.trim()) {
      setError("A partner és az eszköz neve kötelező.");
      return;
    }
    /**
     * SZERVIZ PARTNER TULAJDONOSNÁL AZ ALEGYSÉG KÖTELEZŐ, VEVŐNÉL NEM
     * VÁLASZTHATÓ (lásd a mező `disabled` feltételét lent).
     *
     * Balázs döntése (message_id 1552018256280162385, "1 legyen kotelezo") és
     * a `department_required` migráció (NOT NULL) miatt: ugyanaz a szabály,
     * mint a szerveren (`assetDepartmentPresenceRefusal`,
     * `service-assets.service.ts`), csak itt a küldés ELŐTT jelezzük, hogy a
     * szerelő ne a mentés pillanatában tudja meg. A szerver a végső őr --
     * ez csak a gyorsabb visszajelzés.
     */
    if (owner.type === "SUPPLIER" && !departmentId) {
      setError("Szerviz partner eszközéhez helyszín megadása kötelező.");
      return;
    }
    const interval = serviceIntervalDays
      ? Number.parseInt(serviceIntervalDays, 10)
      : undefined;
    if (
      interval !== undefined &&
      (!Number.isInteger(interval) || interval < 1)
    ) {
      setError("A karbantartási intervallum legalább 1 nap legyen.");
      return;
    }
    const cadenceProblem = maintenanceCadenceProblem(cadence);
    if (cadenceProblem) {
      setError(cadenceProblem);
      return;
    }
    /**
     * A MATRICA-SZABALY UGYANABBOL A FUGGVENYBOL JON, MINT A SZERVERE ES A
     * TELEFONE. Egy harmadik minta itt pontosan ott csuszna el, ahol senki nem
     * nezi: az urlap atengedne, a mentes meg elutasitana.
     *
     * MOSTANTOL MIND A KET AGON FUT. Korabban csak felvitelnel, mert a szerver
     * `UpdateAssetDto`-ja nem ismert `labelCode` mezot -- Balazs 2026-09-16-i
     * kerese ezt megszuntette, tehat a feltetellel egyutt az INDOKA is elavult.
     *
     * ES UGYANEZ A FUGGVENY JO MIND A KETTORE, nem veletlenul: az URES szovegre
     * `null`-t ad (nincs mit ellenorizni), a rossz alakra `malformed`-ot. A
     * felvitelen az ures azt jelenti, hogy nincs matrica; a szerkeszton azt,
     * hogy nem nyultak hozza. A KERDES ugyanaz -- "jo-e, amit beirtak" --, a
     * ket valasz kulonbsege pedig a kuldesnel dol el, nem itt.
     */
    const labelProblem = assetLabelCreateProblem(labelCode);
    if (labelProblem === "missing") {
      setError("Írd be a matrica kódját.");
      return;
    }
    if (labelProblem === "malformed") {
      setError("A matrica kódja egy betű és négy szám, például V2196.");
      return;
    }
    /**
     * A TELJESITMENY-PAR UGYANAZT A SZABALYT MONDJA, MINT A SZERVER ES A TABLA.
     *
     * Harom rétegben all ugyanaz, es ez NEM duplikacio: itt a visszajelzes
     * gyorsasaga (a kezelo a mezo mellett latja), a szerveren a szabaly, a
     * tablan pedig az, amit semmilyen uj vegpont nem tud megkerulni.
     *
     * A SORREND SZAMIT: az alak-hiba elobb all a hianyzo egysegnel. Egy
     * "otszaz" beirasara a "valassz mertekegyseget" mondat felrevezeto lenne.
     */
    const performanceProblem = performancePairProblem(
      performance,
      performanceUnitId,
      normalizePerformanceValue(performance) === null,
    );
    if (performanceProblem) {
      setError(PERFORMANCE_PROBLEM_MESSAGES[performanceProblem]);
      return;
    }
    /**
     * A NÉV-ÜTKÖZÉS ELLENŐRZÉSE, CSAK FELVITELNÉL, A MENTÉS ELŐTT.
     *
     * `nameDuplicates !== null` azt jelenti, hogy a figyelmeztetés MÁR
     * megjelent erre a névre (lásd a `confirmDespiteDuplicateName`-t) -- ekkor
     * nem kérdezünk újra, a felhasználó már döntött. A mező bármilyen
     * változása törli ezt az állapotot (a fenti `useEffect`), tehát egy
     * időközben átírt név mindig friss ellenőrzést kap.
     *
     * HIBÁRA ÁTENGEDI A MENTÉST: ez FIGYELMEZTETÉS, nem kapu -- ha maga a
     * lekérdezés hibázik, az nem lehet ok arra, hogy az eszköz létrehozása
     * elakadjon.
     */
    if (!assetId && nameDuplicates === null) {
      try {
        const matches = await assetsApi.nameCheck(token, name.trim());
        if (matches.length > 0) {
          setNameDuplicates(matches);
          return;
        }
      } catch {
        // lásd a fenti jegyzetet: a mentés enélkül is folytatódik
      }
    }
    await performSave();
  };

  /**
   * A TÉNYLEGES MENTÉS -- KÜLÖN FÜGGVÉNYBEN, mert a "Mentés mégis" gomb ezt
   * hívja közvetlenül, a név-ütközés ellenőrzése NÉLKÜL: azt a kérdést a
   * felhasználó épp az imént megválaszolta.
   */
  const performSave = async () => {
    /*
      MEGISMÉTELT ŐRZŐK, NEM ÚJ SZABÁLYOK: `submit()` ezeket már ellenőrizte,
      mielőtt idáig eljutott -- ez a fordítónak kell, hogy `owner` innentől
      NE lehessen `undefined`, és hogy `interval` egyáltalán létezzen ebben a
      függvényben (a `submit()`-beli `const` a saját blokkjára szólt).
    */
    if (!owner) return;
    const interval = serviceIntervalDays
      ? Number.parseInt(serviceIntervalDays, 10)
      : undefined;
    setBusy(true);
    setError(null);
    try {
      const saved = assetId
        ? await assetsApi.update(token, assetId, {
            ownerType: owner.type,
            ownerId: owner.id,
            customerAddressId: customerAddressId || null,
            departmentId: departmentId || null,
            parentAssetId: parentAssetId || null,
            kind,
            status,
            criticality,
            name: name.trim(),
            categoryId: categoryId || null,
            functionId: functionId || null,
            manufacturer: manufacturer.trim() || null,
            model: model.trim() || null,
            serialNumber: serialNumber.trim() || null,
            partnerInternalCode: partnerInternalCode.trim() || null,
            electricalCode: electricalCode.trim() || null,
            installedAt: toIsoDate(installedAt) ?? null,
            warrantyExpiresAt: toIsoDate(warrantyExpiresAt) ?? null,
            serviceIntervalDays: interval ?? null,
            nextServiceAt: toIsoDate(nextServiceAt) ?? null,
            // a kikapcsolt fajta `null`: a szerver kikapcsolja (a hiányzó mező nem változtatna)
            preventiveIntervalMonths: maintenanceMonthsToSave(
              cadence.PREVENTIVE,
            ),
            generalIntervalMonths: maintenanceMonthsToSave(cadence.GENERAL),
            description: description.trim() || null,
            notes: notes.trim() || null,
            // A NORMALIZALT ALAK MEGY EL, es URES MEZONEL EL SEM MEGY -- a
            // tobbi mezovel ellentetben, ahol az ures ertek `null`-kent
            // TORLEST jelent. A matricat ezen az uton nem lehet leszedni (a
            // szerver `string`-et var), es a mezo leirasa ki is mondja.
            labelCode: normalizeAssetLabelCode(labelCode) ?? undefined,
            // A `null` ITT TORLES, a matricaval ELLENTETBEN -- es a ketto
            // egyutt megy: a szerver a PART nezi, nem a mezot. Ket `null`
            // leszedi a teljesitmenyt, egy `null` elbukik.
            performance: normalizePerformanceValue(performance),
            performanceUnitId: performanceUnitId || null,
            // FUGGETLEN A TELJESITMENYTOL: a `volume` ugyanazt a normalizalast
            // kapja, mint a `performance`. Az `currentDraw` es a
            // `powerConsumptionRaw` szabad szoveg, csak korulvagas.
            volume: normalizePerformanceValue(volume),
            currentDraw: currentDraw.trim() || null,
            phaseConnection: phaseConnection || null,
            powerConsumptionRaw: powerConsumptionRaw.trim() || null,
            expectedUpdatedAt: updatedAt,
          })
        : await assetsApi.create(token, {
            ownerType: owner.type,
            ownerId: owner.id,
            customerAddressId: customerAddressId || undefined,
            departmentId: departmentId || undefined,
            parentAssetId: parentAssetId || undefined,
            kind,
            status,
            criticality,
            name: name.trim(),
            categoryId: categoryId || undefined,
            functionId: functionId || undefined,
            manufacturer: manufacturer.trim() || undefined,
            model: model.trim() || undefined,
            serialNumber: serialNumber.trim() || undefined,
            partnerInternalCode: partnerInternalCode.trim() || undefined,
            electricalCode: electricalCode.trim() || undefined,
            // A NORMALIZALT ALAK MEGY EL, nem a begepelt: a tabla megkotese
            // (`AssetLabel_code_shape_check`) csak nagybetut enged, a bemenet
            // viszont szandekosan megengedobb. Ures mezonel a kulcs EL SEM
            // MEGY -- az ures szoveg nem "nincs matrica", hanem ervenytelen kod.
            labelCode: normalizeAssetLabelCode(labelCode) ?? undefined,
            // FELVITELNEL `undefined`, nem `null`: itt nincs mit torolni, es a
            // ket kulcs EGYUTT marad el, kulonben a szerver fel part latna.
            performance: normalizePerformanceValue(performance) ?? undefined,
            performanceUnitId: performanceUnitId || undefined,
            volume: normalizePerformanceValue(volume) ?? undefined,
            currentDraw: currentDraw.trim() || undefined,
            phaseConnection: phaseConnection || undefined,
            powerConsumptionRaw: powerConsumptionRaw.trim() || undefined,
            installedAt: toIsoDate(installedAt),
            warrantyExpiresAt: toIsoDate(warrantyExpiresAt),
            serviceIntervalDays: interval,
            nextServiceAt: toIsoDate(nextServiceAt),
            preventiveIntervalMonths:
              maintenanceMonthsToSave(cadence.PREVENTIVE) ?? undefined,
            generalIntervalMonths:
              maintenanceMonthsToSave(cadence.GENERAL) ?? undefined,
            description: description.trim() || undefined,
            notes: notes.trim() || undefined,
          });
      router.push(`/szerviz/eszkozok/${saved.id}`);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az eszköz nem menthető.",
      );
    } finally {
      setBusy(false);
    }
  };

  const confirmDespiteDuplicateName = () => {
    setNameDuplicates(null);
    void performSave();
  };

  return (
    <div className="space-y-6">
      <ServiceOfflineNotice state={{ kind: "form" }} />
      <PilotBackLink href={backToList.href} flush>
        {backLinkLabel(backToList, "Eszközök")}
      </PilotBackLink>
      {/* URLAP-FEJLEC: a prototipus a 29 pixeles cimet MODOSITOKENT
          (`.detail-head`) csak az adatlapokra teszi, az urlapokra nem. Az
          eyebrow itt azt mondja meg, MI EZ A LAP, nem azt, hol allunk. */}
      <ServiceListHeader
        eyebrow={assetId ? "Eszközadatok" : "Új bejegyzés"}
        title={assetId ? "Eszköz módosítása" : "Új eszköz"}
        lead="Önálló berendezés vagy egy meglévő rendszer részegységének rögzítése."
      />
      {error ? (
        <Alert
          variant="danger"
          title="A művelet nem sikerült"
          description={error}
        />
      ) : null}
      <form className="space-y-6" onSubmit={submit}>
        <PilotCard>
          <PilotCardHeader title="Hozzárendelés" />
          <div className="p-5">
            <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
              <PilotFormField label="Partner" required>
                <PilotSelect
                  required
                  aria-label="Partner"
                  value={selectedOwner}
                  disabled={loadingOptions}
                  onChange={(value) => {
                    setSelectedOwner(value);
                    setCustomerAddressId("");
                    setParentAssetId("");
                    setParentChoice(null);
                  }}
                >
                  <option value="">Válassz partnert…</option>
                  {owners.map((item) => (
                    <option
                      key={ownerKey(item.type, item.id)}
                      value={ownerKey(item.type, item.id)}
                    >
                      {item.type === "CUSTOMER" ? "Vevő" : "Partner"} ·{" "}
                      {item.displayName} ({item.code})
                      {item.outsideServiceScope
                        ? " · jelenlegi tulajdonos, nem szerviz partner"
                        : ""}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              {/* KET KULON MEZO, KET KULON FOGALOM, es a cimkek is ezt mondjak.
                2026-08-27-ig mindkettot „helyszin" nevre hallgatta valami, es
                pont ebbol lett az elso hiba: az eszkoz-felvitelen a mezo minden
                partnernel ures volt, mert a partner-oldalnak nem is volt
                forrasa. A vevo cimet valaszt, a partner ALEGYSEGET. */}
              <PilotFormField label="Vevő címe">
                <PilotSelect
                  aria-label="Vevő címe"
                  value={customerAddressId}
                  disabled={!owner || owner.type !== "CUSTOMER"}
                  onChange={setCustomerAddressId}
                >
                  <option value="">Nincs pontosítva</option>
                  {addresses.map((address) => (
                    <option key={address.id} value={address.id}>
                      {address.name ? `${address.name} – ` : ""}
                      {address.formatted}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              <PilotFormField
                label={
                  owner?.type === "SUPPLIER"
                    ? "Helyszín (kötelező)"
                    : "Helyszín"
                }
                help="A partner helyszíne, ahol az eszköz áll. Ugyanaz a lista, amit a partner adatlapján Helyszínek néven szerkesztesz. Szerviz partner tulajdonosnál kötelező."
              >
                <PilotSelect
                  aria-label="Helyszín"
                  value={departmentId}
                  // Tulajdonos nelkul nincs mit felajanlani: az eszkoznek
                  // PONTOSAN egy tulajdonosa van (adatbazis-megkotes), es az
                  // alegysegek ahhoz a partnerhez tartoznak.
                  disabled={!owner || owner.type !== "SUPPLIER"}
                  /**
                   * SZÁNDÉKOSAN NINCS NATÍV `required`, A PARTNER ÉS A NÉV
                   * MEZŐVEL ELLENTÉTBEN.
                   *
                   * Mérve: egy natív `required` a form natív validációját
                   * futtatja a submit ESEMÉNY ELŐTT, ami JSDOM-ban (a komponens
                   * tesztekben) CSENDBEN elnyeli a submit-ot -- a `submit`
                   * handler, benne a saját hibaüzenetünkkel, EL SEM INDUL. Ez a
                   * matricakód- és teljesítmény-ellenőrzést is elnyomná, mert
                   * azok is ebben a mezőben hiányoznának a teszt-bemenetből. A
                   * kötelezőséget a `submit` elején álló JS-ellenőrzés adja,
                   * ugyanabban az alakban, mint a matricakód és a
                   * teljesítmény-pár.
                   */
                  onChange={setDepartmentId}
                >
                  <option value="">Nincs pontosítva</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.label}
                      {unit.isActive ? "" : " · archivált"}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              <PilotFormField
                label="Szülőeszköz"
                help="A partner aktív eszközei, a helyszín szerint szűkítve. Keress név, kód vagy matrica szerint. Az eszköz maga és a beépített eszközei nem választhatók."
              >
                <div className="space-y-2">
                  <PilotInput
                    aria-label="Szülőeszköz keresése"
                    value={parentSearch}
                    disabled={!owner}
                    placeholder="Keresés név, kód vagy matrica szerint…"
                    onChange={setParentSearch}
                  />
                  <PilotSelect
                    aria-label="Szülőeszköz"
                    value={parentAssetId}
                    disabled={!owner}
                    onChange={(value) => {
                      setParentAssetId(value);
                      setParentChoice(
                        parentAssets.find((asset) => asset.id === value) ??
                          null,
                      );
                    }}
                  >
                    <option value="">Önálló / főegység</option>
                    {parentAssetRows(parentAssets, parentChoice).map(
                      (asset) => (
                        <option key={asset.id} value={asset.id}>
                          {asset.name} ({asset.assetNumber})
                        </option>
                      ),
                    )}
                  </PilotSelect>
                  {parentAssetTruncation(
                    parentAssets.length,
                    parentAssetTotal,
                  ) ? (
                    <p className="text-xs text-pilot-grey-500">
                      {parentAssetTruncation(
                        parentAssets.length,
                        parentAssetTotal,
                      )}
                    </p>
                  ) : null}
                </div>
              </PilotFormField>
              <PilotFormField label="Típus">
                <PilotSelect
                  aria-label="Eszköztípus"
                  value={kind}
                  onChange={(value) => setKind(value as AssetKind)}
                >
                  {Object.entries(assetKindLabel).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              <PilotFormField label="Státusz">
                <PilotSelect
                  aria-label="Eszköz státusza"
                  value={status}
                  onChange={(value) => setStatus(value as AssetStatus)}
                >
                  {Object.entries(assetStatusLabel).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
            </div>
          </div>
        </PilotCard>

        <PilotCard>
          <PilotCardHeader title="Azonosítás" />
          <div className="p-5">
            <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
              <PilotFormField label="Eszköz neve" required>
                <PilotInput
                  required
                  aria-label="Eszköz neve"
                  value={name}
                  onChange={setName}
                  placeholder="pl. Fóka felnyomó szivattyú"
                />
              </PilotFormField>
              {/*
              LEGORDULO, NEM SZABAD SZOVEG (Balazs kerese, 2026-09-22).

              A szabad szoveg 110 eszkozon TIZ kulonbozo erteket szult, de
              csak HAT volt valodi: a masik negy elgepeles. A „Vízkezelés"
              szuro ezert KET eszkozt hagyott ki, es senki nem vette eszre --
              a lista helyesnek latszott.

              A LISTA CSAK AZ AKTIVAKAT HOZZA. Egy kivezetett kategoria itt
              pont azt hozna vissza, ami miatt kivezettuk. Ami viszont MAR
              rajta all egy eszkozon, az az adatlapon tovabbra is olvashato.
            */}
              <PilotFormField label="Kategória">
                <PilotSelect
                  aria-label="Kategória"
                  value={categoryId}
                  onChange={setCategoryId}
                >
                  <option value="">Nincs megadva</option>
                  {/*
                  A KIVEZETETT, DE MOST IS ERVENYES KATEGORIA SAJAT SORT KAP,
                  MEGJELOLVE.
                  A lista csak az aktivakat hozza, tehat enelkul a `value`
                  olyan azonosito lenne, amihez nincs `option` -- a bongeszo
                  ureset mutatna, es a kezelo azt hinne, nincs kategoria. A
                  jeloles azert kell, hogy a kettot ne keverje ossze: ezt
                  MEGTARTANI szabad, ujat valasztani belole nem.
                */}
                  {categoryId &&
                  !categories.some(
                    (kategoria) => kategoria.id === categoryId,
                  ) ? (
                    <option value={categoryId}>
                      {categoryName
                        ? `${categoryName} (kivezetett)`
                        : "Kivezetett kategória"}
                    </option>
                  ) : null}
                  {categories.map((kategoria) => (
                    <option key={kategoria.id} value={kategoria.id}>
                      {kategoria.name}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              {/*
              A FUNKCIO -- FUGGETLEN A KATEGORIATOL, SZO SZERINT UGYANAZ A
              MINTA, mert Balazs pontosan ezt kerte (kanban 68add892):
              "ugyanugy legordulo menube meg kellene jeleniteni".
            */}
              <PilotFormField label="Funkció">
                <PilotSelect
                  aria-label="Funkció"
                  value={functionId}
                  onChange={setFunctionId}
                >
                  <option value="">Nincs megadva</option>
                  {functionId &&
                  !functions.some((funkcio) => funkcio.id === functionId) ? (
                    <option value={functionId}>
                      {functionName
                        ? `${functionName} (kivezetett)`
                        : "Kivezetett funkció"}
                    </option>
                  ) : null}
                  {functions.map((funkcio) => (
                    <option key={funkcio.id} value={funkcio.id}>
                      {funkcio.name}
                    </option>
                  ))}
                </PilotSelect>
              </PilotFormField>
              <PilotFormField label="Gyártó">
                <PilotInput
                  aria-label="Gyártó"
                  value={manufacturer}
                  onChange={setManufacturer}
                />
              </PilotFormField>
              <PilotFormField label="Modell">
                <PilotInput
                  aria-label="Modell"
                  value={model}
                  onChange={setModel}
                />
              </PilotFormField>
              <PilotFormField label="Sorozatszám">
                <PilotInput
                  aria-label="Sorozatszám"
                  value={serialNumber}
                  onChange={setSerialNumber}
                />
              </PilotFormField>
              {/*
              A KET SZAM, AMI UGYANARROL AZ ESZKOZROL SZOL, DE NEM A MIENK:
              a gyarto sorozatszama es a partner sajat kodja. Egymas mellett
              allnak, mert a kezelo rendszerint mind a kettot ugyanarrol a
              tablarol masolja le.

              A FELIRAT 2026-09-23-IG "Leltári szám" VOLT -- Balazs kerese:
              a mezo mindig a partner sajat kodja volt, a felirat felrevezeto.
              Az IGAZI leltari szam uj, kulon mezo, MA MEG NINCS felulete
              (a kitoltes felulete kesobb epul, lasd a sema jegyzetet).
            */}
              <PilotFormField label="Partner belső kódja">
                <PilotInput
                  aria-label="Partner belső kódja"
                  value={partnerInternalCode}
                  onChange={setPartnerInternalCode}
                />
              </PilotFormField>
              {/*
              A TABLAZAT ELSO OSZLOPA. Balazs kerese, 2026-09-23 (kanban
              8c77cf3e): "kapjon sajat mezot" -- a keresobe beirva ennek
              kell megtalalnia az eszkozt.

              A FELIRAT MASODSZOR VALTOZOTT MEG UGYANAZON A NAPON: "MAT kod"
              csak az LSS-lapok cimkeje, a Biodom lapjai "FP kod"-ot
              hasznalnak -- a mai 16 eszkoz mind Biodom, tehat mind FP.
              Balazs 18:59-kor az EGESZ mezore az FP alakot valasztotta,
              nem csak a Biodomra.
            */}
              <PilotFormField label="FP / Elektromos">
                <PilotInput
                  aria-label="FP / Elektromos"
                  value={electricalCode}
                  onChange={setElectricalCode}
                />
              </PilotFormField>
              {/*
              A TELJESITMENY ES A MERTEKEGYSEGE EGYMAS MELLETT ALL, es ez nem
              elrendezesi kerdes: a ketto EGY adat. Egy "500" mertekegyseg
              nelkul nem informacio, hanem talalgatasra hivas -- es a mentes
              is elutasitja. Ket kulon helyen allva a kezelo nem latna, hogy
              osszetartoznak.

              EZ A MONDAT 2026-09-16-IG TULLOTT A VALOSAGON, ES BALAZS LATTA
              MEG. A ket mezo a forrasban egymas utan allt, a ketoszlopos racs
              viszont KET KULONBOZO SORBA tette oket, mert a "Leltari szam"
              koztuk volt. A komment tehat igazat allitott a sorrendrol es
              hamisat a kepernyorol. A sorrend most mar azt adja, amit a
              mondat igér.
            */}
              <PilotFormField
                label="Teljesítmény"
                help="Tizedesvesszővel is írható (például 0,5)."
              >
                <PilotInput
                  aria-label="Teljesítmény"
                  inputMode="decimal"
                  value={performance}
                  onChange={setPerformance}
                  placeholder="pl. 500"
                />
              </PilotFormField>
              <PilotFormField label="Mértékegység">
                <PilotSelect
                  aria-label="Mértékegység"
                  value={performanceUnitId}
                  onChange={setPerformanceUnitId}
                >
                  <option value="">Nincs megadva</option>
                  {performanceUnitOptions(performanceUnits, currentUnit).map(
                    (unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.code}: {unit.name}
                      </option>
                    ),
                  )}
                </PilotSelect>
                {performanceUnitsFailed ? (
                  <p className="text-xs text-pilot-grey-400">
                    A mértékegységek most nem tölthetők be. Ez NEM azt jelenti,
                    hogy nincs mértékegység: a mező üresen hagyható, a többi
                    adat menthető.
                  </p>
                ) : null}
              </PilotFormField>
              {/*
              A TERFOGAT ES A FOGYASZTAS -- FUGGETLEN A TELJESITMENYTOL.
              Kanban 8c77cf3e, 2026-09-23: 136 eszkozon EGYSZERRE all
              teljesitmeny (m3/h) ES fogyasztas (kW), tehat kulon mezok.
              Mindketto MINDIG fix egysegben ertendo, nincs kulon
              mertekegyseg-valaszto -- ezert a leiras mondja ki az egyseget,
              nem egy legordulo.
            */}
              <PilotFormField
                label="Térfogat"
                help="m³-ben. Tizedesvesszővel is írható (például 0,5)."
              >
                <PilotInput
                  aria-label="Térfogat"
                  inputMode="decimal"
                  value={volume}
                  onChange={setVolume}
                  placeholder="pl. 1.5"
                />
              </PilotFormField>
              {/*
              AZ ARAMFELVETEL (Balazs, 2026-10-21): a korabbi "Fogyasztas" szam
              helyett, A-ben, szabad szovegkent -- ugyanaz az alak, mint az
              eredeti bejegyzesnel ("6,15/5,5"). Nem osszeadhato.
            */}
              <PilotFormField
                label="Áramfelvétel"
                help="A-ben. Két motor esetén per jellel (például 6,15/5,5)."
              >
                <AssetUnitAdornment
                  className="text-sm text-pilot-grey-500"
                  unit={
                    assetUnitApplies(currentDraw)
                      ? ASSET_CURRENT_DRAW_UNIT
                      : undefined
                  }
                >
                  <PilotInput
                    aria-label="Áramfelvétel"
                    value={currentDraw}
                    onChange={setCurrentDraw}
                    placeholder="pl. 6,15/5,5"
                  />
                </AssetUnitAdornment>
              </PilotFormField>
              <PilotFormField
                label="Fogyasztás (eredeti bejegyzés)"
                help="kW-ban, változatlanul. Két motor esetén per jellel (például 6,15/5,5)."
              >
                <AssetUnitAdornment
                  className="text-sm text-pilot-grey-500"
                  unit={
                    assetUnitApplies(powerConsumptionRaw, {
                      onlyPlainNumber: true,
                    })
                      ? ASSET_POWER_CONSUMPTION_UNIT
                      : undefined
                  }
                >
                  <PilotInput
                    aria-label="Fogyasztás (eredeti bejegyzés)"
                    value={powerConsumptionRaw}
                    onChange={setPowerConsumptionRaw}
                    placeholder="pl. 6,15/5,5"
                  />
                </AssetUnitAdornment>
              </PilotFormField>
              <PilotFormField label="Bekötés">
                <PilotSelect
                  aria-label="Bekötés"
                  value={phaseConnection}
                  onChange={(value) =>
                    setPhaseConnection(value as AssetPhaseConnection | "")
                  }
                >
                  <option value="">Nincs megadva</option>
                  {Object.entries(assetPhaseConnectionLabel).map(
                    ([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ),
                  )}
                </PilotSelect>
              </PilotFormField>
              {/*
              A MI MATRICANK, NEM A PARTNERE. A fenti mezo a partner sajat
              szama; ez az altalunk elore kinyomtatott kod.

              A MEZO MIND A KET UTON LATSZIK: felvitelnel es szerkeszteskor is.
              A ket eset csak a LEIRASBAN ter el (lentebb), mert a szerkesztes
              CSERET is megenged, es azt ki kell mondani.

              === EZ A MEGJEGYZES 2026-09-17-IG AZ ELLENKEZOJET ALLITOTTA ===

              Azt irta, hogy a mezo "CSAK FELVITELNEL LATSZIK", mert "a szerver
              meglevo eszkozon nem fogad matricakodot". Egyik fele sem igaz mar,
              es a kod KET helyen cafolja (merve 2026-09-17, a fo agon):

                asset.dto.ts, `UpdateAssetDto`
                  ISMERI a `labelCode` mezot
                service-assets.repository.ts, a frissito ut
                  normalizalja a kapott kodot, es ki is irja

              (SZIMBOLUMRA hivatkozom, nem sorszamra: a sorszam elavul, a nev
              nem.)

              A megkotes a #715-tel szunt meg ("A printed code can be added to an
              asset that already exists"). A megjegyzes viszont ott maradt,
              es egy elavult korlat ROSSZABB a hianyzonal: megnyugtat. Aki ezt
              olvassa, azt hiszi, hogy a szerkesztes-kori matricakod egy meg nem
              megoldott kerdes -- holott mukodik, es teszt is all rajta
              (`asset-editor-page.component.test.tsx`, a `labelCode` allitasok).
            */}
              <PilotFormField
                label="Matrica kódja"
                help={
                  assetId
                    ? "Az előre nyomtatott matricáról, egy betű és négy szám (például V2196). Ha már áll rajta kód, az itt látszik: másikat beírva a régi visszakerül a szabad készletbe. A mező kiürítése nem szedi le a matricát."
                    : "Az előre nyomtatott matricáról, egy betű és négy szám (például V2196). Elhagyható, és utólag ezen a lapon is pótolható."
                }
              >
                <PilotInput
                  aria-label="Matrica kódja"
                  value={labelCode}
                  onChange={setLabelCode}
                  placeholder="V2196"
                />
              </PilotFormField>
              <PilotFormField label="Kritikusság">
                <PilotSelect
                  aria-label="Kritikusság"
                  value={criticality}
                  onChange={(value) =>
                    setCriticality(value as AssetCriticality)
                  }
                >
                  {Object.entries(assetCriticalityLabel).map(
                    ([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ),
                  )}
                </PilotSelect>
              </PilotFormField>
            </div>
            <PilotFormField label="Leírás" className="mt-5">
              <Textarea
                aria-label="Leírás"
                rows={4}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </PilotFormField>
          </div>
        </PilotCard>

        <PilotCard>
          <PilotCardHeader title="Karbantartás" />
          <div className="p-5">
            <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2 xl:grid-cols-4">
              <PilotFormField label="Telepítés dátuma">
                <PilotDateField
                  aria-label="Telepítés dátuma"
                  value={installedAt}
                  onChange={(nextValue) => setInstalledAt(nextValue)}
                />
              </PilotFormField>
              <PilotFormField label="Garancia lejárata">
                <PilotDateField
                  aria-label="Garancia lejárata"
                  value={warrantyExpiresAt}
                  onChange={(nextValue) => setWarrantyExpiresAt(nextValue)}
                />
              </PilotFormField>
              {/* bekapcsolt fajtánál a régi napos intervallum és a kézi dátum nem érvényes: a következő karbantartást a rendszer számolja (acrobot 63934), ezért el vannak rejtve */}
              {cadence.PREVENTIVE.enabled || cadence.GENERAL.enabled ? null : (
                <>
                  <PilotFormField label="Intervallum (nap)">
                    <PilotInput
                      type="number"
                      min={1}
                      max={3650}
                      aria-label="Karbantartási intervallum"
                      value={serviceIntervalDays}
                      onChange={setServiceIntervalDays}
                    />
                  </PilotFormField>
                  <PilotFormField label="Következő karbantartás">
                    <PilotDateField
                      aria-label="Következő karbantartás"
                      value={nextServiceAt}
                      onChange={(nextValue) => setNextServiceAt(nextValue)}
                    />
                  </PilotFormField>
                </>
              )}
            </div>
            <div className="mt-5">
              <AssetMaintenanceCadenceFields
                value={cadence}
                onChange={(kind, next) =>
                  setCadence((current) => ({ ...current, [kind]: next }))
                }
              />
            </div>
            <PilotFormField label="Belső megjegyzés" className="mt-5">
              <Textarea
                aria-label="Belső megjegyzés"
                rows={3}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </PilotFormField>
          </div>
        </PilotCard>

        {/*
          A NÉV-ÜTKÖZÉS FIGYELMEZTETÉSE. Balázs kérése, 2026-09-23: a mentés
          ELÉ kerül, nem utána -- ha utána szólnánk, a válasz már nem "biztos
          vagyok-e", hanem "töröljek ki egy már létrehozott eszközt". A
          `Alert` `action` mezője viszi a két gombot, a `children` pedig a
          találatok felsorolását, mert azok több sorosak.
        */}
        {nameDuplicates && nameDuplicates.length > 0 ? (
          <Alert
            variant="info"
            title="Már létezik ilyen nevű eszköz"
            action={
              <div className="flex shrink-0 gap-2">
                <PilotButton
                  type="button"
                  variant="secondary"
                  onClick={() => setNameDuplicates(null)}
                  disabled={busy}
                >
                  Mégsem
                </PilotButton>
                <PilotButton
                  type="button"
                  onClick={confirmDespiteDuplicateName}
                  disabled={busy}
                >
                  Mentés mégis
                </PilotButton>
              </div>
            }
          >
            <ul className="list-disc space-y-0.5 pl-4">
              {nameDuplicates.map((item) => (
                <li key={item.id}>
                  {item.owner.displayName}
                  {item.unit ? ` (${item.unit.path.join(" / ")})` : ""}
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}

        {/* A "MEGSEM" A MENTES MELLE KERULT: a kilepes a cim folott is ott
            all, de az urlap vegen, a kitoltes utan ott keresik. Ugyanaz az ut,
            a masodik helyen, ahol szukseg van ra. */}
        <div className="flex justify-end gap-2">
          <Link href={backToList.href}>
            <PilotButton type="button" variant="secondary" disabled={busy}>
              Mégsem
            </PilotButton>
          </Link>
          <PilotButton type="submit" disabled={busy || loadingOptions}>
            {busy
              ? "Mentés…"
              : assetId
                ? "Módosítások mentése"
                : "Eszköz létrehozása"}
          </PilotButton>
        </div>
      </form>
    </div>
  );
}
