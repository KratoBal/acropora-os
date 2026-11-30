"use client";

import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  Alert,
  PageHeader,
  PAGE_GUTTER_X,
  PilotField,
  PilotFormActions,
  PilotFormCard,
  PilotFormLayout,
} from "@acropora/ui";
import {
  assetLabelCreateProblem,
  hasPermission,
  normalizeAssetLabelCode,
  normalizePerformanceValue,
  PERMISSIONS,
  type AssetCriticality,
  type AssetKind,
  type AssetListItem,
  type AssetOwnerOption,
  type AssetOwnerType,
  type AssetPhaseConnection,
  type AssetStatus,
  type UnitOfMeasure,
  type AssetCategory,
  type AssetFunction,
  type AquariumSummary,
  ASSET_CURRENT_DRAW_UNIT,
  ASSET_POWER_CONSUMPTION_UNIT,
  assetPhaseConnectionLabel,
  assetUnitApplies,
} from "@acropora/types";
import { AssetUnitAdornment } from "../asset-unit-adornment";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { ServiceOfflineNotice } from "@/components/service/service-offline-notice";
import { assetsApi } from "@/lib/api/assets";
import { assetCategoriesApi } from "@/lib/api/asset-categories";
import { assetFunctionsApi } from "@/lib/api/asset-functions";
import { aquariumsApi } from "@/lib/api/aquariums";
import { suppliersApi } from "@/lib/api/suppliers";
import { unitsOfMeasureApi } from "@/lib/api/units-of-measure";
import {
  PERFORMANCE_PROBLEM_MESSAGES,
  performancePairProblem,
  performanceUnitOptions,
} from "../asset-performance-field";
import {
  applyCategorySuggestion,
  newAssetCreateOperationId,
  useCategorySuggestion,
} from "./use-category-suggestion";
import { buildSiteOptions, type SiteOption } from "@/lib/partners/site-tree";
import {
  assetCriticalityLabel,
  assetKindLabel,
  assetStatusLabel,
} from "../asset-labels";
import {
  parentAssetTruncation,
  useParentAssetOptions,
} from "../use-parent-asset-options";
import {
  PilotButton,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { PilotWaitingField } from "@/components/pilot/pilot-waiting-field";
import { AssetMaintenanceCadenceFields } from "../asset-maintenance-cadence-fields";
import {
  emptyMaintenanceCadenceForm,
  maintenanceCadenceProblem,
  maintenanceMonthsToSave,
} from "../asset-maintenance-form";

/**
 * A FIGMA MAKE TERV ÁTÜLTETÉSE -- ÚJ ESZKÖZ ŰRLAP (7. kör, 3/3 rész).
 *
 * Brief: `exchange/figma-eszkozok-atultetes-brief-2026-09-25.md`, forrás:
 * `exchange/figma-eszkozok-make-7/src/EszközScreen.tsx` (`UjEszköz`,
 * 776-914. sor). Ez a HARMADIK a három oldalból (lista #1086, adatlap
 * #1088[jav.], új eszköz -- ez a PR).
 *
 * === A VALÓDI ŰRLAP LOGIKÁJA VÁLTOZATLAN, CSAK A STÍLUS FIGMA ===
 *
 * A validáció, a mentés (`assetsApi.create`), a mezők közötti függés
 * (Helyszín csak szerviz partnernél, Vevő címe csak vevőnél, a
 * kategória/funkció/mértékegység törzsadatok, a névütközés figyelmeztetés,
 * a matricakód- és teljesítmény-pár ellenőrzés) SZÓ SZERINT a mai
 * `asset-editor-page.tsx` create-ágából jön -- ez háromszorosan tesztelt
 * (szerver, tábla, a régi űrlap saját teszt-sora), egy negyedik, saját
 * másolat csak elszakadási kockázatot vinne. A KIVEZETETT kategória/funkció
 * megőrzését ez a lap NEM viszi át: az az adatlap szerkesztés-ágának
 * problémája (egy MÁR létező eszközön állhat kivezetett érték), új
 * eszköznél a választó induláskor üres, és csak az aktív listából
 * választhat -- ez nem egyszerűsítés adatvesztéssel, hanem a helyzet, ami
 * create módban egyáltalán nem áll elő.
 *
 * === A NÉGY KÁRTYA A FIGMA SZERINT, A VALÓDI MEZŐK A LEHETŐ
 *     LEGKÖZELEBBI KÁRTYÁBA SOROLVA ===
 *
 * A Figma `UjEszköz` négy kártyát rajzol (Azonosítás, Eszköz adatai,
 * Hozzárendelés, Karbantartás), összesen 16 mezővel. A mai valódi
 * felvitel ennél TÖBB mezőt kér (Típus, Státusz, Kritikusság, Vevő címe,
 * Térfogat, Fogyasztás -- két alakban --, FP/Elektromos kód, Leírás,
 * Belső megjegyzés, Következő karbantartás). Egyik sem hagyható el (rule
 * 1: "ami mögött van adat/funkció, azt nem lehet kihagyni"), és a Figma
 * egyiket sem rajzolja -- ezért mind bekerül a TARTALMILAG legközelebbi
 * kártyába:
 *
 *   Eszköz adatai   +Kritikusság, Térfogat, Fogyasztás (mindkét mező),
 *                    FP/Elektromos kód, Leírás
 *   Hozzárendelés   +Vevő címe, Típus, Státusz
 *   Karbantartás    +Következő karbantartás, Belső megjegyzés
 *
 * === KÉT MEZŐ, AHOL A FIGMA SZABAD SZÖVEGET RAJZOL, A VALÓSÁG
 *     TÖRZSADATOT ===
 *
 * A Figma "Funkció" sima input, "Teljesítmény mértékegysége" pedig egy
 * rögzített `['W','kW','VA','l/h','l']` lista. A mai valóság mindkettőt
 * törzsadatból tölti (`assetFunctionsApi`, illetve
 * `unitsOfMeasureApi.list(..., 'PERFORMANCE')`) -- ez NEM a terv hibája,
 * hanem pont az a fajta eltérés, amit a brief 3. pontja mond: ha a terv
 * másképp mutat, mint a mai működés, az kérdés, nem döntés. A valódi
 * törzsadatot választottam (rule 1: valódi adat, mai működés), és itt
 * jelzem, nem csendben.
 *
 * === EGY MEZŐ, AMIT A FIGMA KÉTSZER NEVEZ, DE CSAK EGY VAN ===
 *
 * A Figma "Matrica kódja" ÉS "Partner belső kódja" két külön mezőt kér --
 * ez helyes, mindkettő valódi és külön (`labelCode`, illetve
 * `partnerInternalCode`). Ahol a Figma-leírás KORÁBBI, javítatlan
 * változata ("Leltári szám" címkével) egyszer már összemosta ezt a kettőt
 * (lásd a figma-kor skill buktatóját), ez a Make-export már a javított
 * leírásból készült, tehát itt a két mező helyesen külön áll -- nincs
 * mit javítani.
 */

const toIsoDate = (value: string) =>
  value ? `${value}T00:00:00.000Z` : undefined;

const ownerKey = (type: AssetOwnerType, id: string) => `${type}:${id}`;

export function PilotAssetCreatePage() {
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
  /** A kiválasztott szülő sora, hogy egy új keresés után is látsszon. */
  const [parentChoice, setParentChoice] = useState<AssetListItem | null>(null);
  const [aquariumId, setAquariumId] = useState("");
  const [aquariums, setAquariums] = useState<AquariumSummary[]>([]);
  const [kind, setKind] = useState<AssetKind>("EQUIPMENT");
  const [status, setStatus] = useState<AssetStatus>("ACTIVE");
  const [criticality, setCriticality] = useState<AssetCriticality>("NORMAL");
  const [name, setName] = useState("");
  const [nameDuplicates, setNameDuplicates] = useState<AssetListItem[] | null>(
    null,
  );
  const [categoryId, setCategoryId] = useState("");
  /*
    A JEV KATEGORIA-JAVASLAT (V1 pilot, #1199 P-012/P-013).

    EGY URLAP, EGY MUVELET-AZONOSITO: a szerver ezzel koti a javaslat futasat a
    mentett eszkozhoz, es ezzel stabil a 10%-os rejtett kontroll is. A mentes
    ugyanezt kuldi.

    AZ ELOTOLTES CSAK ADDIG EL, AMIG AZ EMBER NEM NYULT A KATEGORIAHOZ. Utana
    semmi nem irja felul a valasztasat. Ha a javaslat elmarad (a mezok
    valtoztak, es az uj javaslat rejtett), a korabban elotoltott ertek is
    kiurul -- kulonben a mentes egy olyan javaslatot rogzitene elfogadottkent,
    ami mar nem ervenyes.

    A KATEGORIAT AZ EMBER MENTI: az elotoltes csak a valaszto kezdoerteke.
  */
  const [clientOperationId] = useState(newAssetCreateOperationId);
  const [kategoriaErintve, setKategoriaErintve] = useState(false);
  const [elotoltott, setElotoltott] = useState<string | null>(null);
  const [categories, setCategories] = useState<AssetCategory[]>([]);
  const [functionId, setFunctionId] = useState("");
  const [functions, setFunctions] = useState<AssetFunction[]>([]);
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [partnerInternalCode, setPartnerInternalCode] = useState("");
  const [labelCode, setLabelCode] = useState("");
  const [performance, setPerformance] = useState("");
  const [performanceUnitId, setPerformanceUnitId] = useState("");
  const [performanceUnits, setPerformanceUnits] = useState<UnitOfMeasure[]>([]);
  const [performanceUnitsFailed, setPerformanceUnitsFailed] = useState(false);
  const [volume, setVolume] = useState("");
  /** Az aramfelvetel (A, szabad szoveg) es a bekotes -- Balazs, 2026-10-21. */
  const [currentDraw, setCurrentDraw] = useState("");
  const [phaseConnection, setPhaseConnection] = useState<
    AssetPhaseConnection | ""
  >("");
  const [powerConsumptionRaw, setPowerConsumptionRaw] = useState("");
  const [electricalCode, setElectricalCode] = useState("");
  const [installedAt, setInstalledAt] = useState("");
  const [warrantyExpiresAt, setWarrantyExpiresAt] = useState("");
  const [serviceIntervalDays, setServiceIntervalDays] = useState("");
  const [nextServiceAt, setNextServiceAt] = useState("");
  const [cadence, setCadence] = useState(emptyMaintenanceCadenceForm);
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");
  /*
    A SZOVEGMEZOK A MEZO ELHAGYASAKOR KULDIK AZ ERTEKUKET, NEM GEPELES KOZBEN
    (acrobot staging-merese, 2026-09-28: a "Homoks", "Homoksz" reszszavakra is
    futas keletkezett, a 400 ms kesleltetes lassu gepelesnel keves). A
    valasztok (tipus, egyseg, szulo, alegyseg) azonnal kuldenek: ott nincs
    gepeles, tehat nincs csonk.

    Az urlap `onBlur`-je buborekol: barmelyik mezo elhagyasa rogziti a
    szovegmezok aktualis erteket.
  */
  const [rogzitett, setRogzitett] = useState({
    name: "",
    manufacturer: "",
    model: "",
    performance: "",
  });
  const rogzit = () => setRogzitett({ name, manufacturer, model, performance });
  const javaslat = useCategorySuggestion({
    token,
    clientOperationId,
    fields: {
      name: rogzitett.name.trim(),
      manufacturer: rogzitett.manufacturer.trim() || undefined,
      model: rogzitett.model.trim() || undefined,
      kind,
      performance:
        normalizePerformanceValue(rogzitett.performance) ?? undefined,
      performanceUnitId: performanceUnitId || undefined,
      parentAssetId: parentAssetId || undefined,
      departmentId: departmentId || undefined,
    },
    delayMs: 150,
  });
  useEffect(() => {
    const kovetkezo = applyCategorySuggestion({
      categoryId,
      prefilled: elotoltott,
      touched: kategoriaErintve,
      suggestion: javaslat,
    });
    setCategoryId(kovetkezo.categoryId);
    setElotoltott(kovetkezo.prefilled);
    // Csak a javaslat valtozasara: a kategoria-ertek maga nem inditja ujra.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [javaslat, kategoriaErintve]);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const owner = owners.find(
    (item) => ownerKey(item.type, item.id) === selectedOwner,
  );
  const addresses = owner?.addresses ?? [];

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    void assetsApi
      .owners(token, controller.signal, null)
      .then((result) => setOwners(result.items))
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
  }, [canManage, token]);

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

  useEffect(() => {
    const controller = new AbortController();
    void unitsOfMeasureApi
      .list(token, "PERFORMANCE", { signal: controller.signal })
      .then((result) => setPerformanceUnits(result.items))
      .catch((cause) => {
        setPerformanceUnits([]);
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setPerformanceUnitsFailed(true);
      });
    return () => controller.abort();
  }, [token]);

  // a szülőeszköz-lista szűkítve, a szerkesztővel közös (lásd a hook jegyzetét)
  const { items: parentAssets, total: parentAssetTotal } =
    useParentAssetOptions({
      token,
      owner,
      departmentId,
      search: parentSearch,
      onError: setError,
    });

  /**
   * AZ AKVÁRIUM CSAK VEVŐ TULAJDONOSNÁL ÉRTELMEZETT (a szerver
   * `validateReferences`-e szerviz partnernél elutasítja) -- a lista ezért
   * csak akkor tölt, és csak AHHOZ a vevőhöz szűkítve, hogy a választó ne
   * ajánlhasson fel olyat, amit a mentés úgyis visszadobna.
   */
  useEffect(() => {
    setAquariums([]);
    if (!owner || owner.type !== "CUSTOMER") return;
    const controller = new AbortController();
    const aquariumQuery = new URLSearchParams({
      page: "1",
      pageSize: "100",
      customerId: owner.id,
    });
    void aquariumsApi
      .list(token, aquariumQuery, controller.signal)
      .then((result) => setAquariums(result.items))
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A vevő akváriumai nem tölthetők be.",
          );
      });
    return () => controller.abort();
  }, [owner, token]);

  useEffect(() => {
    const interval = Number.parseInt(serviceIntervalDays, 10);
    if (!Number.isInteger(interval) || interval < 1) return;
    const base = installedAt
      ? new Date(`${installedAt}T00:00:00.000Z`)
      : new Date();
    base.setUTCDate(base.getUTCDate() + interval);
    setNextServiceAt(base.toISOString().slice(0, 10));
  }, [installedAt, serviceIntervalDays]);

  /**
   * A NÉV-ÜTKÖZÉS FIGYELMEZTETÉSE A NÉV VÁLTOZÁSÁVAL ELÉVÜL -- lásd a
   * megjegyzést a `asset-editor-page.tsx`-ben, szó szerint ugyanaz az ok.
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

  // a hiányzó kötelező mezők és a dobozuk (ide görget a halvány mentés gomb), a közös űrlap-váz szerint (leltár 3.21)
  const missingFields: { label: string; fieldId: string }[] = [];
  if (!name.trim())
    missingFields.push({ label: "Eszköz neve", fieldId: "eszkoz-nev-mezo" });
  if (!owner)
    missingFields.push({ label: "Partner", fieldId: "eszkoz-partner-mezo" });
  if (owner?.type === "SUPPLIER" && !departmentId)
    missingFields.push({ label: "Helyszín", fieldId: "eszkoz-helyszin-mezo" });
  const missing = missingFields.map((field) => field.label);
  const errorOf = (label: string, sentence: string) =>
    showErrors && missing.includes(label) ? sentence : null;
  const onSubmitClick = () => {
    if (busy || loadingOptions) return;
    if (missing.length === 0) {
      void submit();
      return;
    }
    setShowErrors(true);
    const box = document.getElementById(missingFields[0]!.fieldId);
    box?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    box
      ?.querySelector<HTMLElement>("input, select, textarea, button")
      ?.focus({ preventScroll: true });
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!owner || !name.trim()) {
      setError("A partner és az eszköz neve kötelező.");
      return;
    }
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
    const labelProblem = assetLabelCreateProblem(labelCode);
    if (labelProblem === "missing") {
      setError("Írd be a matrica kódját.");
      return;
    }
    if (labelProblem === "malformed") {
      setError("A matrica kódja egy betű és négy szám, például V2196.");
      return;
    }
    const performanceProblem = performancePairProblem(
      performance,
      performanceUnitId,
      normalizePerformanceValue(performance) === null,
    );
    if (performanceProblem) {
      setError(PERFORMANCE_PROBLEM_MESSAGES[performanceProblem]);
      return;
    }
    if (nameDuplicates === null) {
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

  const performSave = async () => {
    if (!owner) return;
    const interval = serviceIntervalDays
      ? Number.parseInt(serviceIntervalDays, 10)
      : undefined;
    setBusy(true);
    setError(null);
    try {
      const saved = await assetsApi.create(token, {
        clientOperationId,
        ownerType: owner.type,
        ownerId: owner.id,
        customerAddressId: customerAddressId || undefined,
        departmentId: departmentId || undefined,
        parentAssetId: parentAssetId || undefined,
        aquariumId: aquariumId || undefined,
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
        labelCode: normalizeAssetLabelCode(labelCode) ?? undefined,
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
    <PilotThemeRoot bleed className="min-h-screen bg-pilot-grey-50">
      <div className={`${PAGE_GUTTER_X} pt-6`}>
        <PilotBackLink href={backToList.href}>
          {backToList.fromWithinApp ? "Vissza" : "Eszköznyilvántartás"}
        </PilotBackLink>
        <PageHeader
          title="Új eszköz"
          description="Önálló berendezés vagy egy meglévő rendszer részegységének rögzítése."
        />
      </div>

      <div className={`${PAGE_GUTTER_X} py-6`}>
        {/* az Enter is a gombsor útját járja (hiány a mezőnél, betöltés alatt semmi), nem a submit-et közvetlenül (barracuda, #2968) */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitClick();
          }}
          onBlur={rogzit}
        >
          <PilotFormLayout
            top={
              <>
                <ServiceOfflineNotice state={{ kind: "form" }} pilot />
                {error ? (
                  <Alert
                    variant="danger"
                    title="A művelet nem sikerült"
                    description={error}
                  />
                ) : null}
              </>
            }
            afterText="Mentés után megnyílik az eszköz adatlapja: ott kap matricát, ha most nem adtál meg, ott vehető fel munkalapra vagy hibajegyre, és ott látszik a karbantartási előzménye."
            actions={
              <PilotFormActions
                missing={missing}
                busy={busy}
                submitLabel="Eszköz létrehozása"
                busyLabel="Mentés…"
                onCancel={() => router.push(backToList.href)}
                onSubmit={onSubmitClick}
              />
            }
          >
            <PilotFormCard title="Melyik eszköz?">
              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                <PilotField
                  id="eszkoz-nev-mezo"
                  requirement="required"
                  label="Eszköz neve"
                  error={errorOf("Eszköz neve", "Add meg az eszköz nevét.")}
                >
                  <PilotInput
                    value={name}
                    onChange={setName}
                    placeholder="pl. Fóka felnyomó szivattyú"
                    aria-label="Eszköz neve"
                  />
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Matrica kódja"
                  help="Az előre nyomtatott matricáról, egy betű és négy szám (például V2196). Elhagyható, és utólag ezen a lapon is pótolható."
                >
                  <PilotInput
                    value={labelCode}
                    onChange={setLabelCode}
                    placeholder="V2196"
                    aria-label="Matrica kódja"
                  />
                </PilotField>
                <PilotField requirement="optional" label="Partner belső kódja">
                  <PilotInput
                    value={partnerInternalCode}
                    onChange={setPartnerInternalCode}
                    aria-label="Partner belső kódja"
                  />
                </PilotField>
                <PilotField requirement="optional" label="Sorozatszám">
                  <PilotInput
                    value={serialNumber}
                    onChange={setSerialNumber}
                    aria-label="Sorozatszám"
                  />
                </PilotField>
              </div>
            </PilotFormCard>

            <PilotFormCard title="Milyen eszköz?">
              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                <PilotField requirement="optional" label="Kategória">
                  <PilotSelect
                    value={categoryId}
                    onChange={(ertek) => {
                      setKategoriaErintve(true);
                      setCategoryId(ertek);
                    }}
                    aria-label="Kategória"
                  >
                    <option value="">Nincs megadva</option>
                    {categories.map((kategoria) => (
                      <option key={kategoria.id} value={kategoria.id}>
                        {kategoria.name}
                      </option>
                    ))}
                  </PilotSelect>
                  {!kategoriaErintve &&
                  elotoltott &&
                  categoryId === elotoltott ? (
                    <p className="mt-1 text-xs text-dusk-500">
                      Javasolt kategória. Ellenőrizd, mielőtt mented.
                    </p>
                  ) : null}
                </PilotField>
                <PilotField requirement="optional" label="Funkció">
                  <PilotSelect
                    value={functionId}
                    onChange={setFunctionId}
                    aria-label="Funkció"
                  >
                    <option value="">Nincs megadva</option>
                    {functions.map((funkcio) => (
                      <option key={funkcio.id} value={funkcio.id}>
                        {funkcio.name}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotField>
                <PilotField requirement="optional" label="Gyártó">
                  <PilotInput
                    value={manufacturer}
                    onChange={setManufacturer}
                    aria-label="Gyártó"
                  />
                </PilotField>
                <PilotField requirement="optional" label="Modell">
                  <PilotInput
                    value={model}
                    onChange={setModel}
                    aria-label="Modell"
                  />
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Teljesítmény"
                  help="Tizedesvesszővel is írható (például 0,5)."
                >
                  <div className="flex gap-2">
                    <PilotInput
                      value={performance}
                      onChange={setPerformance}
                      inputMode="decimal"
                      placeholder="pl. 500"
                      aria-label="Teljesítmény"
                    />
                    {/* 160 px, nyíllal: a 112 px-es választó az első opciót ("Nincs megadva") "Nincs m"-re vágta. */}
                    <PilotSelect
                      chevron
                      className="w-40 shrink-0"
                      value={performanceUnitId}
                      onChange={setPerformanceUnitId}
                      aria-label="Mértékegység"
                    >
                      <option value="">Nincs megadva</option>
                      {performanceUnitOptions(performanceUnits, undefined).map(
                        (unit) => (
                          <option key={unit.id} value={unit.id}>
                            {unit.code}
                          </option>
                        ),
                      )}
                    </PilotSelect>
                  </div>
                  {performanceUnitsFailed ? (
                    <p className="text-xs text-pilot-grey-400">
                      A mértékegységek most nem tölthetők be. Ez NEM azt
                      jelenti, hogy nincs mértékegység: a mező üresen hagyható,
                      a többi adat menthető.
                    </p>
                  ) : null}
                </PilotField>
                <PilotField requirement="optional" label="FP / Elektromos">
                  <PilotInput
                    value={electricalCode}
                    onChange={setElectricalCode}
                    aria-label="FP / Elektromos"
                  />
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Térfogat"
                  help="m³-ben. Tizedesvesszővel is írható (például 0,5)."
                >
                  <PilotInput
                    value={volume}
                    onChange={setVolume}
                    inputMode="decimal"
                    placeholder="pl. 1.5"
                    aria-label="Térfogat"
                  />
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Áramfelvétel"
                  help="A-ben. Két motor esetén per jellel (például 6,15/5,5)."
                >
                  <AssetUnitAdornment
                    unit={
                      assetUnitApplies(currentDraw)
                        ? ASSET_CURRENT_DRAW_UNIT
                        : undefined
                    }
                    className="text-sm text-pilot-grey-500"
                  >
                    <PilotInput
                      value={currentDraw}
                      onChange={setCurrentDraw}
                      placeholder="pl. 6,15/5,5"
                      aria-label="Áramfelvétel"
                    />
                  </AssetUnitAdornment>
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Fogyasztás (eredeti bejegyzés)"
                  help="kW-ban, változatlanul. Két motor esetén per jellel (például 6,15/5,5)."
                >
                  <AssetUnitAdornment
                    unit={
                      assetUnitApplies(powerConsumptionRaw, {
                        onlyPlainNumber: true,
                      })
                        ? ASSET_POWER_CONSUMPTION_UNIT
                        : undefined
                    }
                    className="text-sm text-pilot-grey-500"
                  >
                    <PilotInput
                      value={powerConsumptionRaw}
                      onChange={setPowerConsumptionRaw}
                      placeholder="pl. 6,15/5,5"
                      aria-label="Fogyasztás (eredeti bejegyzés)"
                    />
                  </AssetUnitAdornment>
                </PilotField>
                <PilotField requirement="optional" label="Bekötés">
                  <PilotSelect
                    value={phaseConnection}
                    onChange={(value) =>
                      setPhaseConnection(value as AssetPhaseConnection | "")
                    }
                    aria-label="Bekötés"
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
                </PilotField>
                <PilotField requirement="optional" label="Kritikusság">
                  <PilotSelect
                    value={criticality}
                    onChange={(value) =>
                      setCriticality(value as AssetCriticality)
                    }
                    aria-label="Kritikusság"
                  >
                    {Object.entries(assetCriticalityLabel).map(
                      ([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ),
                    )}
                  </PilotSelect>
                </PilotField>
              </div>
              <div className="px-5 pb-5">
                <PilotField requirement="optional" label="Leírás">
                  <textarea
                    rows={4}
                    aria-label="Leírás"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    className="w-full resize-none rounded-md px-3 py-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-200 placeholder:text-pilot-grey-300 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
                  />
                </PilotField>
              </div>
            </PilotFormCard>

            <PilotFormCard title="Kié és hol áll?">
              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                <PilotField
                  id="eszkoz-partner-mezo"
                  requirement="required"
                  label="Partner"
                  error={errorOf("Partner", "Válassz partnert.")}
                >
                  <PilotSelect
                    value={selectedOwner}
                    disabled={loadingOptions}
                    onChange={(value) => {
                      setSelectedOwner(value);
                      setCustomerAddressId("");
                      // a site belongs to one service partner: kept across an owner change it went out with another owner,
                      // and since the field waits in place (PilotWaitingField) it was not even visible (barracuda review, #3067)
                      setDepartmentId("");
                      setParentAssetId("");
                      setParentChoice(null);
                      setParentSearch("");
                      setAquariumId("");
                    }}
                    aria-label="Partner"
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
                </PilotField>
                {/*
                  A FÜGGŐ MEZŐ A HELYÉN, KIKAPCSOLVA, BENNE AMIRE VÁR (Picasso 3.21, acrobot 63427; a hibajegy és a karbantartás
                  ugyanígy, PilotWaitingField): eddig egy kikapcsolt választó "Nincs pontosítva" felirattal állt itt, ami nem
                  mondta meg, miért nem választható.
                */}
                <PilotField
                  requirement="optional"
                  label="Vevő címe"
                  htmlFor={
                    owner?.type === "CUSTOMER"
                      ? undefined
                      : "eszkoz-vevo-cime-var"
                  }
                >
                  {owner?.type === "CUSTOMER" ? (
                    <PilotSelect
                      value={customerAddressId}
                      onChange={setCustomerAddressId}
                      aria-label="Vevő címe"
                    >
                      <option value="">Nincs pontosítva</option>
                      {addresses.map((address) => (
                        <option key={address.id} value={address.id}>
                          {address.name ? `${address.name} – ` : ""}
                          {address.formatted}
                        </option>
                      ))}
                    </PilotSelect>
                  ) : (
                    <PilotWaitingField
                      id="eszkoz-vevo-cime-var"
                      waitingFor={
                        owner
                          ? "Csak vevő eszközénél adható meg"
                          : "Előbb válassz partnert"
                      }
                    />
                  )}
                </PilotField>
                {/*
                CSAK VEVŐ TULAJDONOSNÁL LÁTSZIK, NEM CSAK LETILTVA -- a
                szerver szerviz partnernél egyáltalán nem fogadja el az
                akváriumot (`validateReferences`), tehát egy letiltott, de
                látható mező itt félrevezetne.
              */}
                {owner?.type === "CUSTOMER" ? (
                  <PilotField requirement="optional" label="Akvárium">
                    <PilotSelect
                      value={aquariumId}
                      onChange={setAquariumId}
                      aria-label="Akvárium"
                    >
                      <option value="">Nincs akváriumhoz kötve</option>
                      {aquariums.map((aquarium) => (
                        <option key={aquarium.id} value={aquarium.id}>
                          {aquarium.name} ({aquarium.aquariumNumber})
                        </option>
                      ))}
                    </PilotSelect>
                  </PilotField>
                ) : null}
                <PilotField
                  id="eszkoz-helyszin-mezo"
                  label="Helyszín"
                  requirement={
                    owner?.type === "SUPPLIER" ? "required" : "optional"
                  }
                  error={errorOf(
                    "Helyszín",
                    "Szerviz partner eszközéhez válassz helyszínt.",
                  )}
                  help="A partner helyszíne, ahol az eszköz áll. Ugyanaz a lista, amit a partner adatlapján Helyszínek néven szerkesztesz."
                  htmlFor={
                    owner?.type === "SUPPLIER"
                      ? undefined
                      : "eszkoz-helyszin-var"
                  }
                >
                  {owner?.type === "SUPPLIER" ? (
                    <PilotSelect
                      value={departmentId}
                      onChange={setDepartmentId}
                      aria-label="Helyszín"
                    >
                      <option value="">Nincs pontosítva</option>
                      {units.map((unit) => (
                        <option key={unit.id} value={unit.id}>
                          {unit.label}
                          {unit.isActive ? "" : " · archivált"}
                        </option>
                      ))}
                    </PilotSelect>
                  ) : (
                    <PilotWaitingField
                      id="eszkoz-helyszin-var"
                      waitingFor={
                        owner
                          ? "Csak szerviz partner eszközénél adható meg"
                          : "Előbb válassz partnert"
                      }
                    />
                  )}
                </PilotField>
                <PilotField requirement="optional" label="Típus">
                  <PilotSelect
                    value={kind}
                    onChange={(value) => setKind(value as AssetKind)}
                    aria-label="Eszköztípus"
                  >
                    {Object.entries(assetKindLabel).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotField>
                <PilotField requirement="optional" label="Státusz">
                  <PilotSelect
                    value={status}
                    onChange={(value) => setStatus(value as AssetStatus)}
                    aria-label="Eszköz státusza"
                  >
                    {Object.entries(assetStatusLabel).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotField>
                <PilotField
                  requirement="optional"
                  label="Szülőeszköz"
                  className="md:col-span-2"
                  htmlFor={owner ? undefined : "eszkoz-szulo-var"}
                >
                  {!owner ? (
                    <PilotWaitingField
                      id="eszkoz-szulo-var"
                      waitingFor="Előbb válassz partnert"
                    />
                  ) : (
                    <div className="space-y-2">
                      <PilotInput
                        value={parentSearch}
                        onChange={setParentSearch}
                        placeholder="Keresés név, kód vagy matrica szerint…"
                        aria-label="Szülőeszköz keresése"
                      />
                      <PilotSelect
                        value={parentAssetId}
                        onChange={(value) => {
                          setParentAssetId(value);
                          setParentChoice(
                            parentAssets.find((asset) => asset.id === value) ??
                              null,
                          );
                        }}
                        aria-label="Szülőeszköz"
                      >
                        <option value="">Önálló / főegység</option>
                        {parentChoice &&
                        !parentAssets.some(
                          (asset) => asset.id === parentChoice.id,
                        ) ? (
                          <option value={parentChoice.id}>
                            {parentChoice.name} ({parentChoice.assetNumber})
                          </option>
                        ) : null}
                        {parentAssets.map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.name} ({asset.assetNumber})
                          </option>
                        ))}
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
                  )}
                </PilotField>
              </div>
            </PilotFormCard>

            <PilotFormCard title="Mikor kell karbantartani?">
              <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2 xl:grid-cols-4">
                <PilotField requirement="optional" label="Telepítés dátuma">
                  <PilotInput
                    type="date"
                    value={installedAt}
                    onChange={setInstalledAt}
                    aria-label="Telepítés dátuma"
                  />
                </PilotField>
                <PilotField requirement="optional" label="Garancia lejárata">
                  <PilotInput
                    type="date"
                    value={warrantyExpiresAt}
                    onChange={setWarrantyExpiresAt}
                    aria-label="Garancia lejárata"
                  />
                </PilotField>
                {/* bekapcsolt fajtánál a régi napos intervallum és a kézi dátum nem érvényes: a következő karbantartást a rendszer számolja (acrobot 63934) */}
                {cadence.PREVENTIVE.enabled ||
                cadence.GENERAL.enabled ? null : (
                  <>
                    <PilotField
                      requirement="optional"
                      label="Intervallum (nap)"
                    >
                      <PilotInput
                        type="number"
                        min={1}
                        max={3650}
                        value={serviceIntervalDays}
                        onChange={setServiceIntervalDays}
                        placeholder="pl. 30"
                        aria-label="Karbantartási intervallum"
                      />
                    </PilotField>
                    <PilotField
                      requirement="optional"
                      label="Következő karbantartás"
                    >
                      <PilotInput
                        type="date"
                        value={nextServiceAt}
                        onChange={setNextServiceAt}
                        aria-label="Következő karbantartás"
                      />
                    </PilotField>
                  </>
                )}
              </div>
              <div className="px-5 pb-5">
                <AssetMaintenanceCadenceFields
                  value={cadence}
                  onChange={(kind, next) =>
                    setCadence((current) => ({ ...current, [kind]: next }))
                  }
                />
              </div>
              <div className="px-5 pb-5">
                <PilotField requirement="optional" label="Belső megjegyzés">
                  <textarea
                    rows={3}
                    aria-label="Belső megjegyzés"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    className="w-full resize-none rounded-md px-3 py-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-200 placeholder:text-pilot-grey-300 focus:outline-none focus:ring-2 focus:ring-pilot-aqua-500"
                  />
                </PilotField>
              </div>
            </PilotFormCard>

            {nameDuplicates && nameDuplicates.length > 0 ? (
              <Alert
                variant="info"
                title="Már létezik ilyen nevű eszköz"
                action={
                  <div className="flex shrink-0 gap-2">
                    <PilotButton
                      variant="secondary"
                      onClick={() => setNameDuplicates(null)}
                      disabled={busy}
                    >
                      Mégse
                    </PilotButton>
                    <PilotButton
                      variant="primary"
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
          </PilotFormLayout>
        </form>
      </div>
    </PilotThemeRoot>
  );
}
