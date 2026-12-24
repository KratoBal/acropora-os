"use client";

import { Alert, PageHeader, PAGE_GUTTER_X } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type ContractKind,
  type WorksheetDepartmentSummary,
  uploadAccept,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { UnsavedChangesGuard } from "@/components/common/unsaved-changes-guard";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import {
  contractJobPartlyDone,
  keepsContractJobOperationId,
  newContractJobOperationId,
} from "@/components/service-jobs/contract-job-operation";
import { JobAssetPicker } from "@/components/service-jobs/job-asset-picker";
import { buildSiteOptions } from "@/lib/partners/site-tree";
import { ApiError } from "@/lib/api/client";
import { contractsApi, type ContractSummary } from "@/lib/api/contracts";
import {
  maintenanceOrdersApi,
  type MaintenanceOrderSummary,
} from "@/lib/api/maintenance-orders";
import {
  contractItemRemovalBlocker,
  contractItemsWithOrders,
  isUnsavedItem,
  isValidContractItem,
  NEW_ITEM_PREFIX,
  repairFeeSummary,
  repairFeesPayload,
  repairFeesValid,
} from "./contract-items";
import {
  defaultOrderLine,
  orderLinePayload,
  orderLineProblem,
  type OrderLineDraft,
} from "./order-lines";
import {
  ContractKindSwitch,
  CONTRACT_ITEM_GRID,
  ContractItemDescriptionInput,
  QuantityUnitSelect,
  useQuantityUnits,
} from "./contract-kind";
import { ContractItemAmounts } from "./contract-item-amounts";
import { ContractRepairFees } from "./contract-repair-fees";
import {
  CONTRACT_INVOICE_HANDOFF_PARAM,
  contractInvoiceHandoffLines,
  writeContractInvoiceHandoff,
} from "@/components/billing/contract-invoice-handoff";
import { ContractBillingSummary } from "./contract-billing-summary";
import { formatHuNumber } from "@/lib/format/number";
import { worksheetsApi } from "@/lib/api/worksheets";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

const ORDER_STATUS_LABEL: Record<MaintenanceOrderSummary["status"], string> = {
  ISSUED: "Kiállítva",
  SIGNED: "Aláírva",
  REVOKED: "Visszavonva",
};

const ORDER_STATUS_BADGE: Record<
  MaintenanceOrderSummary["status"],
  "amber" | "teal" | "danger"
> = {
  ISSUED: "amber",
  SIGNED: "teal",
  REVOKED: "danger",
};

/**
 * A `save()` A `number`/`title`/`validFrom` MEZŐT MINDIG ELKÜLDI --
 * ha a felhasználó kiüríti valamelyiket, az API `@MinLength`/`@IsDateString`
 * hibája angolul jelenne meg (lásd `pilot-contracts-page.tsx` `missingFields`
 * fejlécét, ugyanaz a hibaosztály). Ez a gomb-tiltást tápláló ellenőrzés.
 */
export function missingContractFields(contract: {
  number: string;
  title: string;
  validFrom: string;
  /** A fajta dönti el, melyik tételmező kötelező (hétfői lista M4). */
  kind?: ContractKind;
  /**
   * A TÉTELEK IS, MERT 2026-10-05 ÓTA SZERKESZTHETŐK (kártya c014db6f): a
   * mentés MINDEN tételt elküld, tehát mindnek a szerver szabályát kell
   * teljesítenie, nem csak egynek, mint az új szerződés űrlapján.
   */
  items?: readonly {
    description: string;
    unitNet: string;
    quantity: string;
    vatRatePercent: string;
    occasionsPerYear: string | number | null;
    unitOfMeasureId?: string | null;
    repairFeeWorkdayHours?: string | null;
    repairFeeWorkdayOffHours?: string | null;
    repairFeeHoliday?: string | null;
    repairWeight?: string | null;
    repairTotal?: string | null;
  }[];
}): string[] {
  const list: string[] = [];
  if (!contract.number.trim()) list.push("Szerződésszám");
  if (!contract.title.trim()) list.push("Szerződés címe");
  if (!contract.validFrom) list.push("Érvényesség kezdete");
  // az utolsó tétel nem törölhető a felületen, tehát üres listát nem itt kell
  // kizárni; ami van, annak mind érvényesnek kell lennie
  const kind = contract.kind ?? "MAINTENANCE";
  // a nyíl kell: az `every` a második argumentumban az indexet adná a fajta helyére
  if (
    contract.items &&
    !contract.items.every((item) => isValidContractItem(item, kind))
  )
    list.push("minden tétel kitöltése");
  if (
    kind !== "PURCHASE" &&
    contract.items &&
    !contract.items.every(repairFeesValid)
  )
    list.push("a javítási díjak csak számok lehetnek");
  return list;
}

/**
 * A MENTÉS TÖRZSE, EGY HELYEN: ugyanez megy a szervernek (`save()`), és ebből készül a
 * "van-e elmentetlen változás" összevetés is. Két külön leírás előbb-utóbb eltérne, és
 * akkor a jelzés olyat állítana, amit a mentés nem tesz.
 *
 * A TELJES TÉTEL-LISTÁT KÜLDJÜK, MERT AZ `update()` A `items` MEZŐT EGYBEN CSERÉLI
 * (`contracts.service.ts`: `items: patch.items ?? existing...`): ha csak a helyszínt vagy
 * az eszközöket küldenénk, a többi mező (leírás, ár, mennyiség) elveszne.
 */
export function contractSavePayload(
  contract: ContractSummary,
  departmentIdByItem: Record<string, string>,
  assetIdsByItem: Record<string, string[]>,
) {
  return {
    number: contract.number,
    title: contract.title,
    validFrom: contract.validFrom,
    validTo: contract.validTo ?? null,
    status: contract.status,
    kind: contract.kind,
    notes: contract.notes ?? null,
    organizationalUnitName: contract.organizationalUnitName ?? null,
    contactPersonName: contract.contactPersonName ?? null,
    items: contract.items.map((item) => ({
      // az új, még el nem mentett tétel azonosító nélkül megy: a szerver
      // abból új sort hoz létre
      ...(isUnsavedItem(item.id) ? {} : { id: item.id }),
      description: item.description,
      unitNet: item.unitNet,
      quantity: item.quantity,
      vatRatePercent: item.vatRatePercent,
      // a fajta saját mezői (hétfői lista M4); a másikét a szerver üríti
      ...(contract.kind === "PURCHASE"
        ? {
            occasionsPerYear: null,
            unitOfMeasureId: item.unitOfMeasureId,
          }
        : {
            occasionsPerYear: item.occasionsPerYear,
            unitOfMeasureId: null,
            departmentId: departmentIdByItem[item.id] || null,
            assetIds: assetIdsByItem[item.id] ?? [],
            ...repairFeesPayload(item),
          }),
    })),
  };
}

/** A betöltött/mentett szerződés hely- és eszköz-térképe: ugyanaz, amit `applyContractDetail` állít be. */
function itemMapsOf(detail: ContractSummary) {
  return {
    departments: Object.fromEntries(
      detail.items.map((item) => [item.id, item.departmentId ?? ""]),
    ) as Record<string, string>,
    assets: Object.fromEntries(
      detail.items.map((item) => [
        item.id,
        item.assets.map((asset) => asset.assetId),
      ]),
    ) as Record<string, string[]>,
  };
}

let nextNewItem = 0;

/**
 * A FIGMA MAKE TERV ÁTÜLTETÉSE -- SZERZŐDÉS ADATLAP.
 *
 * Forrás: `exchange/figma-partnerek-make-13/src/PartnersScreen.tsx`
 * `ContractDetailPage` (1514-1716. sor). A régi (nem pilot)
 * `ContractDetailPage` kártya-sorrendje (Szerződés adatai → Szerződéses
 * tételek → Megrendelőlapok) már eddig is a terv szerint állt -- ez a port
 * a `@acropora/ui` `Card`/`Button`/`Input`/`Select`/`FormField`-et cseréli
 * pilot komponensekre, VÁLTOZATLAN adattal, hívással és validációval.
 *
 * A TÉTELEK ÉS A MEGRENDELŐLAPOK A MAI KÓDBÓL JÖNNEK: a terv csak egy
 * demo `issueOrder()`-t szimulál helyben; a valódi kód a szervertől kéri
 * le/állítja ki a megrendelőlapokat (`maintenanceOrdersApi`), és a Word
 * fájlt a #1162 óta a partner saját sablonjából tölti ki -- ez a
 * működés nem változik.
 */
export function PilotContractDetailPage({
  contractId,
}: {
  contractId: string;
}) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const router = useRouter();
  // a számla vázlatát a `billing.create` jog hozza létre (hétfői lista M4)
  const canInvoice = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_CREATE),
  );
  /** A szerver utolsó válasza: a számla a MENTETT tételekből készül. */
  const [saved, setSaved] = useState<ContractSummary | null>(null);
  const [contract, setContract] = useState<ContractSummary | null>(null);
  /** A szerver utolsó válaszából készült mentés-törzs: ehhez képest van-e elmentetlen változás. */
  const [baseline, setBaseline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [numberError, setNumberError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // a hiba a lap tetején áll, a tételek alatti mentés-gomb pedig messze van tőle: a hibához görgetünk
  const errorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  const [orders, setOrders] = useState<MaintenanceOrderSummary[] | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  /** The signed order whose missing sheet is being made: its button is closed meanwhile. */
  const [makingSheetFor, setMakingSheetFor] = useState<string | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(
    new Set(),
  );
  const [issuing, setIssuing] = useState(false);
  /** Tételenként külön karbantartási lap és munkalap (Luca, 2026-11-13), nem egy közös. */
  const [separateJobs, setSeparateJobs] = useState(false);
  /** A tételenként külön létrehozott lapok azonosítói: nem visz tovább egyre, hanem felsorolja őket. */
  const [createdJobIds, setCreatedJobIds] = useState<string[]>([]);
  /** A megrendelőlap tételenkénti darab- és alkalomszáma; ami nincs benne, az alap (lásd `order-lines.ts`). */
  const [orderLines, setOrderLines] = useState<Record<string, OrderLineDraft>>(
    {},
  );
  const [creatingJob, setCreatingJob] = useState(false);
  const [uploadingCustomerForm, setUploadingCustomerForm] = useState(false);
  const jobOperationId = useRef(newContractJobOperationId());
  /**
   * THE ITEMS OF A JOB REQUEST WITH AN UNKNOWN OUTCOME (no answer or 5xx; the
   * key was kept, so the job may exist with THESE items). Until the retry
   * resolves, the page shows and sends this snapshot, not the live selection
   * (barracuda, #1711 review): a changed selection under the old key would be
   * answered with the old job and lost without a word. A snapshot and not only
   * disabled boxes, because a save (`applyContractDetail`) re-selects all items.
   */
  const [pendingJobItemIds, setPendingJobItemIds] = useState<string[] | null>(
    null,
  );
  /** That request is partly done, and the server's message says what is ready (`contractJobPartlyDone`). */
  const [jobPartlyDone, setJobPartlyDone] = useState(false);
  const chosenItemIds = useMemo(
    () => (pendingJobItemIds ? new Set(pendingJobItemIds) : selectedItemIds),
    [pendingJobItemIds, selectedItemIds],
  );

  /**
   * A TÉTELEK HELYSZÍNE ÉS ESZKÖZEI -- acrobot kérése (2026-09-24 20:36,
   * élesben blokkoló): a szerver mindig is tudta a
   * `ContractItem.departmentId`-t és az eszköz-hozzárendelést
   * (`contracts.service.ts` `normalize()`, `dto.ts` `ContractItemDto`), de
   * a webes felületen SEHOL nem volt mező hozzá -- csak egy figyelmeztetés
   * a Megrendelőlapok kártyán ("nincs helyszín megadva").
   *
   * KÜLÖN ÁLLAPOT, NEM A `contract` OBJEKTUMBA ÍRVA: a `contract.items` a
   * SZERVER válasza, és a mentés után onnan frissül -- ha közvetlenül azt
   * módosítanánk szerkesztés közben, egy sikertelen mentés után nem
   * lehetne visszaállni a betöltött állapotra.
   */
  const [itemDepartmentId, setItemDepartmentId] = useState<
    Record<string, string>
  >({});
  const [itemAssetIds, setItemAssetIds] = useState<Record<string, string[]>>(
    {},
  );
  const [departments, setDepartments] = useState<WorksheetDepartmentSummary[]>(
    [],
  );
  const [departmentsLoaded, setDepartmentsLoaded] = useState(false);

  /**
   * A TÉTEL-KULCSOS ÁLLAPOT EGYETLEN FORRÁSBÓL, AKÁR BETÖLTÉSKOR, AKÁR
   * MENTÉS UTÁN -- Balázs éles hibája (2026-09-24 21:48, Állatkert): a
   * `save()` eddig csak a `contract` state-et frissítette a szerver
   * válaszából, a `selectedItemIds`/`itemDepartmentId`/`itemAssetIds` a
   * RÉGI tétel-id-ken maradt. A repository mostantól ugyan stabilan tartja
   * a meglévő tételek id-jét (`contracts.repository.ts` `update()`), de a
   * hívás mindkét helyen UGYANEBBŐL a válaszból induljon, hogy egy
   * jövőbeli eltérés ne tudjon csendben visszatérni.
   */
  const applyContractDetail = (detail: ContractSummary) => {
    setContract(detail);
    setSaved(detail);
    const maps = itemMapsOf(detail);
    setBaseline(
      JSON.stringify(
        contractSavePayload(detail, maps.departments, maps.assets),
      ),
    );
    // ALAPÉRTELMEZÉSBEN AZ ÖSSZES TÉTEL KI VAN VÁLASZTVA -- Balázs
    // döntése (2026-09-24): egy kiállítás a szerződés összes tételéből
    // visz egy-egy alkalmat, de tételenként kivehető.
    setSelectedItemIds(new Set(detail.items.map((item) => item.id)));
    setItemDepartmentId(
      Object.fromEntries(
        detail.items.map((item) => [item.id, item.departmentId ?? ""]),
      ),
    );
    setItemAssetIds(
      Object.fromEntries(
        detail.items.map((item) => [
          item.id,
          item.assets.map((asset) => asset.assetId),
        ]),
      ),
    );
  };

  const load = async () => {
    try {
      const detail = await contractsApi.detail(token, contractId);
      applyContractDetail(detail);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A szerződés nem tölthető be.",
      );
    }
  };

  const loadDepartments = useCallback(
    async (customerId: string, signal?: AbortSignal) => {
      try {
        const response = await worksheetsApi.departments(
          token,
          customerId,
          signal,
        );
        // the archived ones too: an item may stand on one, and it is named, not shown as "no site"
        setDepartments(response.items);
        setDepartmentsLoaded(true);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError("A partner helyszínei nem tölthetők be.");
      }
    },
    [token],
  );
  useEffect(() => {
    if (!contract) return;
    const controller = new AbortController();
    void loadDepartments(contract.customerId, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contract?.customerId, loadDepartments]);

  const departmentOptions = useMemo(
    () => buildSiteOptions(departments),
    [departments],
  );
  const loadOrders = async () => {
    try {
      setOrders(await maintenanceOrdersApi.list(token, contractId));
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A megrendelőlapok nem tölthetők be.",
      );
    }
  };
  /**
   * NEM `if (token)` -- Balázs éles hibája (2026-09-24 17:39): a
   * `Session.token` OPCIONÁLIS (`packages/types/src/auth.ts`), mert
   * éles (jelszavas) bejelentkezésnél a böngésző httpOnly sütije
   * hitelesít, a kliens oldalon nincs olvasható token. `session?.token ??
   * ""` ilyenkor MINDIG üres string, tehát egy `if (token)` feltétel a
   * `load()`-ot SOHA nem futtatná le -- az adatlap örökre "Szerződés
   * betöltése…" marad. Az `apiRequest` üres token mellett is helyesen
   * hagyatkozik a sütire (lásd `client.ts` fejlécét); a lista oldal
   * (`pilot-contracts-page.tsx`) ezért működik: az nem feltételez tokent.
   */
  useEffect(() => {
    void load();
    void loadOrders();
  }, [contractId, token]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!contract) return;
    setSaving(true);
    setError(null);
    setNumberError(null);
    try {
      const next = await contractsApi.update(
        token,
        contract.id,
        contractSavePayload(contract, itemDepartmentId, itemAssetIds),
      );
      applyContractDetail(next);
    } catch (cause) {
      /*
        UGYANAZ A MINTA, MINT A `pilot-contracts-page.tsx` `create()`-jén: a
        duplikált szerződésszám a mező alatt jelenik meg, nem egy általános
        dobozban -- Balázs éles hibája (2026-09-24 20:31).

        A `save()`-nek (ellentétben a `create()`-tel) MA KÉT `ConflictException`
        (409) forrása van: a szerződésszám egyedi megkötése, ÉS a tételek
        törlés+újraépítése, ha valamelyikhez már készült megrendelőlap (P2003,
        lásd `contracts.service.ts`). A második NEM a szerződésszámról szól,
        tehát a mező alatti helyre tenni félrevezető lenne -- ezért csak a
        szám-ütközés üzenetét irányítjuk a mezőhöz, a másikat az általános
        hibadobozba.
      */
      if (
        cause instanceof ApiError &&
        cause.status === 409 &&
        cause.message.startsWith("Ez a szerződésszám már létezik")
      ) {
        setNumberError(cause.message);
        return;
      }
      setError(
        cause instanceof Error ? cause.message : "A szerződés nem menthető.",
      );
    } finally {
      setSaving(false);
    }
  };

  /*
    A TÉTEL TÖRLÉSE (kártya c014db6f): a tétel kikerül a szerkesztett
    listából, és a "Módosítások mentése" a megmaradókat az azonosítójukkal
    küldi -- a szerver a kimaradtat törli, a többiek azonosítója változatlan.
    A kijelölésből is kikerül, különben a megrendelőlap-kiállítás egy nem
    létező tételt kérne.
  */
  const lockedItemIds =
    orders === null ? null : contractItemsWithOrders(orders);
  // a már számlázott tétel sem törölhető (feladat d510)
  const invoicedItemIds = useMemo(
    () =>
      new Set(
        (saved?.billing?.items ?? [])
          .filter((row) => Number(row.invoicedQuantity) !== 0)
          .map((row) => row.contractItemId),
      ),
    [saved],
  );
  /*
    A TÉTEL SZERKESZTÉSE ÉS FELVÉTELE (kártya c014db6f, Ág Luca, 2026-10-05:
    mentés és újranyitás után is szerkeszthetők legyenek). A változás a
    `contract` állapotba kerül, és a "Módosítások mentése" küldi.
  */
  const editItem = (
    itemId: string,
    patch: Partial<ContractSummary["items"][number]>,
  ) => {
    if (!contract) return;
    setContract({
      ...contract,
      items: contract.items.map((item) =>
        item.id === itemId ? { ...item, ...patch } : item,
      ),
    });
  };
  const addItem = () => {
    if (!contract) return;
    setContract({
      ...contract,
      items: [
        ...contract.items,
        {
          id: `${NEW_ITEM_PREFIX}${++nextNewItem}`,
          position: contract.items.length + 1,
          description: "",
          unitNet: "",
          quantity: "1",
          occasionsPerYear: contract.kind === "PURCHASE" ? null : 1,
          vatRatePercent: "27",
          unitOfMeasureId: null,
          unitOfMeasure: null,
          departmentId: null,
          assets: [],
          repairFeeWorkdayHours: null,
          repairFeeWorkdayOffHours: null,
          repairFeeHoliday: null,
          repairWeight: null,
          repairTotal: null,
        },
      ],
    });
  };

  const removeItem = (itemId: string) => {
    if (!contract) return;
    setContract({
      ...contract,
      items: contract.items.filter((item) => item.id !== itemId),
    });
    setSelectedItemIds((current) => {
      const next = new Set(current);
      next.delete(itemId);
      return next;
    });
  };

  const toggleItem = (itemId: string) => {
    setSelectedItemIds((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const issue = async () => {
    if (!contract || chosenItemIds.size === 0) return;
    setIssuing(true);
    setOrderError(null);
    try {
      await maintenanceOrdersApi.issue(token, {
        contractId: contract.id,
        itemIds: [...chosenItemIds],
        lines: contract.items
          .filter((item) => chosenItemIds.has(item.id))
          .map((item) =>
            orderLinePayload(
              item.id,
              orderLines[item.id] ?? defaultOrderLine(item),
            ),
          ),
      });
      // a következő kiállítás újra az alapról indul
      setOrderLines({});
      await loadOrders();
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A megrendelőlap nem állítható ki.",
      );
    } finally {
      setIssuing(false);
    }
  };

  /**
   * A KÉT ÚJ ÚT UGYANARRÓL A KIJELÖLÉSRŐL (karbantartási felmérés S7): a
   * karbantartási lap megrendelőlap nélkül (S4), és a vevő saját
   * megrendelőlapja (S6). Mindkettő a kijelölt tételekből megy, ugyanúgy, mint
   * a kiállítás, és ugyanaz az alkalomkeret védi.
   */
  const createJob = async () => {
    if (!contract || chosenItemIds.size === 0) return;
    setCreatingJob(true);
    setOrderError(null);
    try {
      const { serviceJobId, serviceJobIds } =
        await maintenanceOrdersApi.createContractJob(token, {
          contractId: contract.id,
          itemIds: [...chosenItemIds],
          clientOperationId: jobOperationId.current,
          lines: contract.items
            .filter((item) => chosenItemIds.has(item.id))
            .map((item) =>
              orderLinePayload(
                item.id,
                orderLines[item.id] ?? defaultOrderLine(item),
              ),
            ),
          ...(separateJobs ? { separate: true } : {}),
        });
      // the request is answered: its items are no longer held, and the warning about it goes (the separate sheets stay on this page)
      setPendingJobItemIds(null);
      setJobPartlyDone(false);
      if (separateJobs && (serviceJobIds?.length ?? 0) > 1) {
        // több önálló lap: nem visszük el az elsőre, hanem felsoroljuk őket
        setCreatedJobIds(serviceJobIds!);
        // the sheets stand: the next press must not open them again out of habit (card 61294fa7)
        setSelectedItemIds(new Set());
        setOrderLines({});
        jobOperationId.current = newContractJobOperationId();
        setCreatingJob(false);
        return;
      }
      router.push(`/szerviz/karbantartas/${serviceJobId}`);
    } catch (cause) {
      const keep = keepsContractJobOperationId(cause);
      if (!keep) jobOperationId.current = newContractJobOperationId();
      setPendingJobItemIds(keep ? [...chosenItemIds] : null);
      setJobPartlyDone(contractJobPartlyDone(cause));
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A karbantartási lap nem jött létre.",
      );
      setCreatingJob(false);
    }
  };

  const uploadCustomerForm = async (file: File) => {
    if (!contract || chosenItemIds.size === 0) return;
    setUploadingCustomerForm(true);
    setOrderError(null);
    try {
      await maintenanceOrdersApi.uploadCustomerForm(token, {
        contractId: contract.id,
        itemIds: [...chosenItemIds],
        file,
      });
      await loadOrders();
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A vevő megrendelőlapja nem tölthető fel.",
      );
    } finally {
      setUploadingCustomerForm(false);
    }
  };

  const revoke = async (orderId: string) => {
    setOrderError(null);
    try {
      await maintenanceOrdersApi.revoke(token, orderId);
      await loadOrders();
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A megrendelőlap nem vonható vissza.",
      );
      // the refusal is often someone else's change (already signed): show the list as it stands
      await loadOrders();
    }
  };

  const uploadSigned = async (orderId: string, file: File) => {
    setOrderError(null);
    try {
      await maintenanceOrdersApi.uploadSignedDocument(token, orderId, file);
      await loadOrders();
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "Az aláírt PDF nem tölthető fel.",
      );
      await loadOrders();
    }
  };

  const createMissingSheet = async (orderId: string) => {
    setOrderError(null);
    setMakingSheetFor(orderId);
    try {
      await maintenanceOrdersApi.createMissingSheet(token, orderId);
      await loadOrders();
    } catch (cause) {
      setOrderError(
        cause instanceof Error
          ? cause.message
          : "A karbantartási lap nem készült el.",
      );
      await loadOrders();
    } finally {
      setMakingSheetFor(null);
    }
  };

  const download = async (
    orderId: string,
    documentId: string,
    fileName: string,
  ) => {
    try {
      const blob = await maintenanceOrdersApi.downloadDocument(
        token,
        orderId,
        documentId,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setOrderError(
        cause instanceof Error ? cause.message : "A PDF nem tölthető le.",
      );
    }
  };

  const selectedCount = chosenItemIds.size;
  /** a kiválasztott tételek darab- és alkalomszám-hibái (a kiállítás gombja addig tiltott) */
  const orderLineProblems = (contract?.items ?? [])
    .filter((item) => chosenItemIds.has(item.id) && !isUnsavedItem(item.id))
    .flatMap((item) => {
      const problem = orderLineProblem(
        orderLines[item.id] ?? defaultOrderLine(item),
        item,
      );
      return problem ? [`${item.position}. tétel: ${problem}`] : [];
    });

  /**
   * UGYANAZ A HIBAOSZTÁLY, MINT AZ ÚJ SZERZŐDÉS ŰRLAPON
   * (`pilot-contracts-page.tsx` `missingFields`): a `number`/`title`/`validFrom`
   * mezőket a `save()` MINDIG elküldi, tehát ha a felhasználó kiüríti
   * őket, az API `@IsDateString`/`@MinLength` hibája angolul jelenne meg.
   * Itt a gomb-tiltás előzi meg.
   */
  const missing = useMemo(
    () => (contract ? missingContractFields(contract) : []),
    [contract],
  );
  /**
   * VAN-E ELMENTETLEN VÁLTOZÁS (Luca, 2026-11-13: "nem egyértelmű, hogy ha új tételt viszek fel,
   * akkor mikor menti el a változtatásokat"). A tételek és a mezők csak a "Módosítások mentése"
   * gombra mennek el, és az a lap tetején áll; a tételek alatt eddig semmi nem mondta meg, hogy
   * a felvitt sor még csak a böngészőben van. Az összevetés a mentés törzsét méri, ugyanazt,
   * amit a szerver kap (`contractSavePayload`), nem külön mezőlistát.
   */
  const dirty = useMemo(
    () =>
      contract !== null &&
      baseline !== null &&
      JSON.stringify(
        contractSavePayload(contract, itemDepartmentId, itemAssetIds),
      ) !== baseline,
    [contract, baseline, itemDepartmentId, itemAssetIds],
  );
  const purchase = contract?.kind === "PURCHASE";
  const quantityUnits = useQuantityUnits(token, purchase);

  /*
    A „SZÁMLA” GOMB (hétfői lista M4): a beszerzési szerződésből kitöltött Új
    számlát nyit (`contract-invoice-handoff.ts`). A MENTETT állapotból, mert a
    számla a szerződésre hivatkozik: egy el nem mentett tétel a szerződésen
    nem létezik.
  */
  // A RÉSZTELJESÍTÉS (feladat d510): a teljesen kiszámlázott szerződés lezárt,
  // új számla nem nyílik belőle; a részben számlázottból csak a maradék
  const savedBilling = saved?.billing ?? null;
  const invoiceBlocker = !canInvoice
    ? "A számla nyitásához billing.create jog kell."
    : saved?.kind !== "PURCHASE"
      ? "Előbb mentsd a szerződést Beszerzésként."
      : saved.items.length === 0
        ? "A szerződésnek nincs tétele."
        : savedBilling?.state === "FULL"
          ? "A szerződés teljesen ki van számlázva: lezárva, új számla nem készül belőle."
          : null;
  const openInvoice = () => {
    if (invoiceBlocker !== null || !saved) return;
    const key = writeContractInvoiceHandoff(() => window.sessionStorage, {
      contractId: saved.id,
      customerId: saved.customerId,
      contractNumber: saved.number,
      lines: contractInvoiceHandoffLines(saved.items, savedBilling),
    });
    if (key === null) {
      setInvoiceError(
        "A böngésző nem engedi a webhely-adatot, ezért a szerződés tételeit nem tudom átadni a számlázásnak. Engedélyezd a webhely-adatot ennél az oldalnál, vagy készítsd el a számlát kézzel.",
      );
      return;
    }
    setInvoiceError(null);
    router.push(
      `/penzugy/szamlazas/uj?${CONTRACT_INVOICE_HANDOFF_PARAM}=${encodeURIComponent(key)}`,
    );
  };

  if (error && !contract)
    return (
      <PilotThemeRoot>
        <Alert variant="danger" title="Betöltési hiba" description={error} />
      </PilotThemeRoot>
    );
  if (!contract)
    return (
      <PilotThemeRoot>
        <p className="text-sm text-pilot-grey-400">Szerződés betöltése…</p>
      </PilotThemeRoot>
    );
  return (
    <PilotThemeRoot bleed>
      <div className="flex min-h-full flex-col">
        <div className={`${PAGE_GUTTER_X} pt-6`}>
          <PilotBackLink href="/partnerek/szerzodesek">
            Szerződések
          </PilotBackLink>
          <PageHeader
            title={contract.number}
            description={contract.customer.displayName}
          />
        </div>

        {/* az elmentetlen tételek elvesznek, ha kilépsz: lap-bezárás és az alkalmazáson belüli hivatkozások is */}
        <UnsavedChangesGuard
          when={dirty}
          consequence="A felvitt tételek és az átírt mezők, amelyeket még nem mentettél, elvesznek."
          recovery="Nem szerezhetők vissza: a szerződés a legutóbbi mentett állapotában marad."
        />
        <div className={`flex flex-1 flex-col gap-4 ${PAGE_GUTTER_X} py-6`}>
          {error ? (
            <div ref={errorRef}>
              <Alert
                variant="danger"
                title="Mentési hiba"
                description={error}
              />
            </div>
          ) : null}
          {invoiceError ? (
            <Alert
              variant="danger"
              title="A számla nem nyitható meg"
              description={invoiceError}
            />
          ) : null}
          <PilotCard>
            <PilotCardHeader title="Szerződés adatai" />
            <div className="flex flex-col gap-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <PilotFormField
                  label="Szerződésszám"
                  required
                  help={numberError ?? undefined}
                >
                  <PilotInput
                    aria-label="Szerződésszám *"
                    value={contract.number}
                    onChange={(value) => {
                      setContract({ ...contract, number: value });
                      setNumberError(null);
                    }}
                  />
                </PilotFormField>
                <PilotFormField label="Szerződés címe" required>
                  <PilotInput
                    aria-label="Szerződés címe *"
                    value={contract.title}
                    onChange={(value) =>
                      setContract({ ...contract, title: value })
                    }
                  />
                </PilotFormField>
                <PilotFormField label="Érvényesség kezdete" required>
                  <PilotInput
                    aria-label="Érvényesség kezdete *"
                    type="date"
                    value={contract.validFrom.slice(0, 10)}
                    onChange={(value) =>
                      setContract({ ...contract, validFrom: value })
                    }
                  />
                </PilotFormField>
                <PilotFormField
                  label="Érvényesség vége"
                  help="Opcionális: üresen hagyva határozatlan idejű."
                >
                  <PilotInput
                    aria-label="Érvényesség vége"
                    type="date"
                    value={contract.validTo?.slice(0, 10) ?? ""}
                    onChange={(value) =>
                      setContract({
                        ...contract,
                        validTo: value || null,
                      })
                    }
                  />
                </PilotFormField>
                <PilotFormField label="Állapot">
                  <PilotSelect
                    aria-label="Állapot"
                    value={contract.status}
                    onChange={(value) =>
                      setContract({
                        ...contract,
                        status: value as ContractSummary["status"],
                      })
                    }
                  >
                    <option value="DRAFT">Piszkozat</option>
                    <option value="ACTIVE">Aktív</option>
                    <option value="EXPIRED">Lejárt</option>
                    <option value="TERMINATED">Megszűnt</option>
                  </PilotSelect>
                </PilotFormField>
              </div>
              <ContractKindSwitch
                value={contract.kind}
                onChange={(kind) => setContract({ ...contract, kind })}
                maintenanceOrderCount={Math.max(
                  contract._count?.maintenanceOrders ?? 0,
                  orders?.length ?? 0,
                )}
                invoiceCount={contract.invoiceCount ?? 0}
              />
              {quantityUnits.error && purchase ? (
                <p className="text-xs text-red-600">{quantityUnits.error}</p>
              ) : null}
              {/*
                A KÉT MEZŐ A MEGRENDELŐLAPRA MEGY, ÉS MI TÖLTJÜK KI -- Balázs
                döntése (2026-09-24): a vevő szervezeti egysége és kapcsolattartója
                egy visszatérő ügyfélnél ismert egy korábbi megrendelésből, nem a
                vevőre vár. Lásd
                exchange/nautilus-megrendelolap-lekepezesi-terv-2026-09-24.md.
              */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <PilotFormField label="Vevő szervezeti egysége (megrendelőlapon)">
                  <PilotInput
                    aria-label="Vevő szervezeti egysége (megrendelőlapon)"
                    placeholder="Szervezeti egység megnevezése"
                    value={contract.organizationalUnitName ?? ""}
                    onChange={(value) =>
                      setContract({
                        ...contract,
                        organizationalUnitName: value || null,
                      })
                    }
                  />
                </PilotFormField>
                <PilotFormField label="Vevő kapcsolattartója (megrendelőlapon)">
                  <PilotInput
                    aria-label="Vevő kapcsolattartója (megrendelőlapon)"
                    placeholder="Ügyintéző"
                    value={contract.contactPersonName ?? ""}
                    onChange={(value) =>
                      setContract({
                        ...contract,
                        contactPersonName: value || null,
                      })
                    }
                  />
                </PilotFormField>
              </div>
              <PilotFormField label="Megjegyzés">
                <PilotInput
                  aria-label="Megjegyzés"
                  value={contract.notes ?? ""}
                  onChange={(value) =>
                    setContract({ ...contract, notes: value || null })
                  }
                />
              </PilotFormField>
              <div className="flex flex-col gap-2">
                <div className="flex justify-end">
                  <PilotButton
                    type="button"
                    variant="primary"
                    disabled={saving || missing.length > 0}
                    onClick={() => void save()}
                  >
                    {saving ? "Mentés…" : "Módosítások mentése"}
                  </PilotButton>
                </div>
                {missing.length > 0 ? (
                  <p className="text-right text-xs font-medium text-red-600">
                    Hiányzik: {missing.join(", ")}.
                  </p>
                ) : null}
              </div>
            </div>
          </PilotCard>
          <PilotCard>
            <PilotCardHeader title="Szerződéses tételek" />
            {/*
              A HELYSZÍN ÉS AZ ESZKÖZ ITT SZERKESZTHETŐ -- acrobot kérése
              (2026-09-24 20:36, élesben blokkoló): a szerver mindig is tudta
              ezt a két mezőt (`ContractItem.departmentId`,
              `ContractItemAsset`), de a webes felületen sehol nem volt hozzá
              mező. A mentés a lap tetején lévő "Módosítások mentése" gombbal
              megy, ugyanabban a körben, mint a többi mező.
            */}
            <div className="flex flex-col gap-4 p-5">
              {purchase ? null : !departmentsLoaded ? (
                <p className="text-sm text-pilot-grey-400">
                  Helyszínek betöltése…
                </p>
              ) : !departmentOptions.some((option) => option.isActive) ? (
                <p className="text-sm text-pilot-grey-400">
                  Ehhez a partnerhez nincs felvéve helyszín.
                </p>
              ) : null}
              <ul className="flex flex-col gap-4 text-sm">
                {contract.items.map((item, index) => (
                  <li
                    key={item.id}
                    className="flex flex-col gap-2 border-b border-pilot-grey-100 pb-3 last:border-0"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-pilot-grey-600">
                        {/* a tétel NEVE kiemelve, hogy a számok és a leírások között is rögtön látszon (Luca, 2026-11-13) */}
                        <strong
                          data-testid="contract-item-name"
                          className="text-base font-semibold text-pilot-grey-900"
                        >
                          {index + 1}. {item.description}
                        </strong>
                        {purchase
                          ? `: ${item.unitNet} Ft × ${item.quantity} ${item.unitOfMeasure?.code ?? ""}, ${item.vatRatePercent}% ÁFA`
                          : `: ${item.unitNet} Ft × ${item.quantity} db × ${item.occasionsPerYear ?? "?"} alkalom / év, ${item.vatRatePercent}% ÁFA`}
                        <ContractItemAmounts item={item} kind={contract.kind} />
                      </p>
                      {contract.items.length > 1 ? (
                        <PilotButton
                          variant="secondary"
                          size="action"
                          aria-label={`${index + 1}. tétel törlése`}
                          disabled={
                            saving ||
                            contractItemRemovalBlocker(
                              item.id,
                              lockedItemIds,
                              invoicedItemIds,
                            ) !== null
                          }
                          title={
                            contractItemRemovalBlocker(
                              item.id,
                              lockedItemIds,
                              invoicedItemIds,
                            ) ?? undefined
                          }
                          onClick={() => removeItem(item.id)}
                        >
                          Törlés
                        </PilotButton>
                      ) : null}
                    </div>
                    {contract.items.length > 1 &&
                    contractItemRemovalBlocker(
                      item.id,
                      lockedItemIds,
                      invoicedItemIds,
                    ) ? (
                      <p className="text-xs text-pilot-grey-400">
                        {contractItemRemovalBlocker(
                          item.id,
                          lockedItemIds,
                          invoicedItemIds,
                        )}
                      </p>
                    ) : null}
                    <div className={CONTRACT_ITEM_GRID}>
                      <PilotFormField label="Leírás">
                        <ContractItemDescriptionInput
                          ariaLabel={`${index + 1}. tétel leírása`}
                          value={item.description}
                          onChange={(value) =>
                            editItem(item.id, { description: value })
                          }
                        />
                      </PilotFormField>
                      <PilotFormField label="Nettó egységár">
                        <PilotInput
                          aria-label={`${index + 1}. tétel nettó egységára`}
                          value={item.unitNet}
                          onChange={(value) =>
                            editItem(item.id, { unitNet: value })
                          }
                        />
                      </PilotFormField>
                      <PilotFormField label="Darabszám">
                        <PilotInput
                          aria-label={`${index + 1}. tétel darabszáma`}
                          value={item.quantity}
                          onChange={(value) =>
                            editItem(item.id, { quantity: value })
                          }
                        />
                      </PilotFormField>
                      {purchase ? (
                        <QuantityUnitSelect
                          label="Menny. egység"
                          ariaLabel={`${index + 1}. tétel mennyiségi egysége`}
                          units={quantityUnits.units}
                          value={item.unitOfMeasureId ?? ""}
                          current={item.unitOfMeasure}
                          onChange={(value) =>
                            editItem(item.id, {
                              unitOfMeasureId: value || null,
                            })
                          }
                        />
                      ) : (
                        <PilotFormField label="Alkalom / év">
                          <PilotInput
                            aria-label={`${index + 1}. tétel alkalma évente`}
                            value={
                              item.occasionsPerYear === null ||
                              Number.isNaN(item.occasionsPerYear)
                                ? ""
                                : String(item.occasionsPerYear)
                            }
                            onChange={(value) =>
                              editItem(item.id, {
                                occasionsPerYear:
                                  value.trim() === ""
                                    ? Number.NaN
                                    : Number(value),
                              })
                            }
                          />
                        </PilotFormField>
                      )}
                      <PilotFormField label="ÁFA %">
                        <PilotInput
                          aria-label={`${index + 1}. tétel ÁFA-kulcsa`}
                          value={item.vatRatePercent}
                          onChange={(value) =>
                            editItem(item.id, { vatRatePercent: value })
                          }
                        />
                      </PilotFormField>
                    </div>
                    {!purchase &&
                    repairFeeSummary(item, (v) => formatHuNumber(v)) ? (
                      <p className="text-xs text-pilot-grey-600">
                        {repairFeeSummary(item, (v) => formatHuNumber(v))}
                      </p>
                    ) : null}
                    {purchase ? null : (
                      <ContractRepairFees
                        values={item}
                        ariaPrefix={`${index + 1}. tétel `}
                        onChange={(key, value) =>
                          editItem(item.id, { [key]: value })
                        }
                      />
                    )}
                    {!purchase && departmentOptions.length > 0 ? (
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        <PilotFormField label="Helyszín">
                          <PilotSelect
                            aria-label="Helyszín"
                            value={itemDepartmentId[item.id] ?? ""}
                            onChange={(value) =>
                              setItemDepartmentId((current) => ({
                                ...current,
                                [item.id]: value,
                              }))
                            }
                          >
                            <option value="">Nincs megadva</option>
                            {departmentOptions
                              .filter(
                                (option) =>
                                  option.isActive ||
                                  option.id === itemDepartmentId[item.id],
                              )
                              .map((option) => (
                                <option
                                  key={option.id}
                                  value={option.id}
                                  disabled={!option.isActive}
                                >
                                  {option.isActive
                                    ? option.label
                                    : `${option.label} (archivált)`}
                                </option>
                              ))}
                          </PilotSelect>
                        </PilotFormField>
                        <div className="flex flex-col gap-1">
                          <span className="text-sm font-semibold text-pilot-grey-900">
                            Érintett eszközök
                          </span>
                          <JobAssetPicker
                            departmentId={itemDepartmentId[item.id] ?? ""}
                            selected={itemAssetIds[item.id] ?? []}
                            onChange={(assetIds) =>
                              setItemAssetIds((current) => ({
                                ...current,
                                [item.id]: assetIds,
                              }))
                            }
                          />
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
              <div>
                <PilotButton
                  type="button"
                  variant="ghost"
                  disabled={saving}
                  onClick={addItem}
                >
                  Tétel hozzáadása
                </PilotButton>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-pilot-grey-200 pt-4">
                <p
                  role="status"
                  className={`text-sm ${dirty ? "font-semibold text-pilot-amber-700" : "text-pilot-grey-600"}`}
                >
                  {dirty
                    ? "Van elmentetlen változtatás: a tételek addig csak ezen a lapon vannak."
                    : "Minden változtatás el van mentve."}
                </p>
                <PilotButton
                  type="button"
                  variant="primary"
                  disabled={saving || missing.length > 0 || !dirty}
                  onClick={() => void save()}
                >
                  {saving ? "Mentés…" : "Szerződés mentése"}
                </PilotButton>
              </div>
              {missing.length > 0 && dirty ? (
                <p className="text-right text-xs font-medium text-red-600">
                  Hiányzik: {missing.join(", ")}.
                </p>
              ) : null}
            </div>
          </PilotCard>
          {/* a beszerzési szerződésből számla készül, nem megrendelőlap (hétfői lista M4) */}
          {purchase ? (
            <PilotCard>
              <PilotCardHeader title="Számla" />
              <div className="flex flex-col gap-2 p-5">
                {savedBilling ? (
                  <ContractBillingSummary
                    billing={savedBilling}
                    items={saved?.items ?? []}
                  />
                ) : null}
                <p className="text-sm text-pilot-grey-600">
                  {invoiceBlocker ??
                    (savedBilling?.state === "PARTIAL"
                      ? "Az Új számla csak a még nem számlázott mennyiséggel nyílik, a vevővel és a szerződés számával; a kiállítás ott, megerősítéssel megy."
                      : "Az Új számla a mentett tételekkel, a vevővel és a szerződés számával nyílik; a kiállítás ott, megerősítéssel megy.")}
                </p>
                <div>
                  <PilotButton
                    type="button"
                    variant="primary"
                    disabled={invoiceBlocker !== null}
                    onClick={openInvoice}
                  >
                    Számla
                  </PilotButton>
                </div>
              </div>
            </PilotCard>
          ) : (
            <PilotCard>
              <PilotCardHeader title="Megrendelőlapok" />
              <div className="flex flex-col gap-4 p-5">
                {orderError ? (
                  <Alert
                    variant="danger"
                    title="Megrendelőlap-hiba"
                    description={orderError}
                  />
                ) : null}
                <div>
                  <p className="mb-2 text-sm text-pilot-grey-400">
                    Válaszd ki, mely tételekből visz egy-egy alkalmat a
                    kiállítás (alapból az összes ki van jelölve):
                  </p>
                  <ul className="flex flex-col gap-1 text-sm">
                    {contract.items
                      .filter((item) => !isUnsavedItem(item.id))
                      .map((item) => (
                        <li key={item.id}>
                          <label className="flex cursor-pointer items-center gap-2 py-1">
                            <input
                              type="checkbox"
                              checked={chosenItemIds.has(item.id)}
                              disabled={pendingJobItemIds !== null}
                              onChange={() => toggleItem(item.id)}
                              className="h-4 w-4 rounded accent-pilot-aqua-600"
                            />
                            <span className="font-semibold text-pilot-grey-900">
                              {item.position}. {item.description}
                            </span>
                            {item.departmentId ? null : (
                              <span className="text-xs text-red-600">
                                (nincs helyszín megadva, nem állítható ki
                                belőle)
                              </span>
                            )}
                          </label>
                          {chosenItemIds.has(item.id) ? (
                            <div className="ml-6 flex flex-wrap items-center gap-3 pb-1 text-xs text-pilot-grey-600">
                              <span>A megrendelőlapra és a munkalapra:</span>
                              <label className="flex items-center gap-1">
                                Darab
                                <PilotInput
                                  disabled={pendingJobItemIds !== null}
                                  aria-label={`${item.position}. tétel darabszáma a megrendelőlapon`}
                                  inputMode="decimal"
                                  className="w-20"
                                  value={
                                    (
                                      orderLines[item.id] ??
                                      defaultOrderLine(item)
                                    ).quantity
                                  }
                                  onChange={(value) =>
                                    setOrderLines((current) => ({
                                      ...current,
                                      [item.id]: {
                                        ...(current[item.id] ??
                                          defaultOrderLine(item)),
                                        quantity: value,
                                      },
                                    }))
                                  }
                                />
                              </label>
                              <label className="flex items-center gap-1">
                                Alkalom
                                <PilotInput
                                  disabled={pendingJobItemIds !== null}
                                  aria-label={`${item.position}. tétel alkalma a megrendelőlapon`}
                                  inputMode="numeric"
                                  className="w-20"
                                  value={
                                    (
                                      orderLines[item.id] ??
                                      defaultOrderLine(item)
                                    ).occasions
                                  }
                                  onChange={(value) =>
                                    setOrderLines((current) => ({
                                      ...current,
                                      [item.id]: {
                                        ...(current[item.id] ??
                                          defaultOrderLine(item)),
                                        occasions: value,
                                      },
                                    }))
                                  }
                                />
                              </label>
                            </div>
                          ) : null}
                        </li>
                      ))}
                  </ul>
                  {orderLineProblems.length > 0 ? (
                    <p
                      role="status"
                      className="mt-2 text-xs font-medium text-red-600"
                    >
                      A megrendelőlap nem állítható ki:{" "}
                      {orderLineProblems.join("; ")}.
                    </p>
                  ) : null}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <PilotButton
                      type="button"
                      variant="primary"
                      disabled={
                        issuing ||
                        selectedCount === 0 ||
                        orderLineProblems.length > 0
                      }
                      onClick={() => void issue()}
                    >
                      {issuing
                        ? "Kiállítás…"
                        : `Megrendelőlap kiállítása (${selectedCount} tétel)`}
                    </PilotButton>
                    {/*
                      A MEGRENDELŐLAP NÉLKÜLI LAP CSAK MENTETT KARBANTARTÁSI
                      SZERZŐDÉSBŐL: a javításiból a szerver nem készít lapot,
                      és egy el nem mentett fajtaváltás még nem él.
                    */}
                    {saved?.kind === "MAINTENANCE" ? (
                      <PilotButton
                        type="button"
                        variant="secondary"
                        disabled={
                          creatingJob ||
                          selectedCount === 0 ||
                          orderLineProblems.length > 0
                        }
                        onClick={() => void createJob()}
                      >
                        {creatingJob
                          ? "Lap létrehozása…"
                          : `Karbantartási lap megrendelőlap nélkül (${selectedCount} tétel)`}
                      </PilotButton>
                    ) : null}
                    {saved?.kind === "MAINTENANCE" ? (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-pilot-grey-700">
                        <input
                          type="checkbox"
                          checked={separateJobs}
                          disabled={pendingJobItemIds !== null}
                          onChange={(event) =>
                            setSeparateJobs(event.target.checked)
                          }
                          className="h-4 w-4 rounded accent-pilot-aqua-600"
                        />
                        Tételenként külön lap és munkalap
                      </label>
                    ) : null}
                    {createdJobIds.length > 0 ? (
                      <div className="w-full text-xs text-pilot-grey-800">
                        <p className="font-semibold">
                          Létrejött {createdJobIds.length} önálló lap, mindegyik
                          a saját munkalapjával:
                        </p>
                        <ul className="mt-1 flex flex-col gap-0.5">
                          {createdJobIds.map((jobId, index) => (
                            <li key={jobId}>
                              <Link
                                href={`/szerviz/karbantartas/${jobId}`}
                                className="font-medium text-pilot-aqua-700 underline"
                              >
                                {index + 1}. karbantartási lap
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {pendingJobItemIds && jobPartlyDone ? (
                      <p className="w-full text-xs font-medium text-pilot-grey-800">
                        A kérés egy része elkészült, a részletek és a teendő a
                        hibaüzenetben. A tételek kijelölése itt nem módosítható.
                      </p>
                    ) : pendingJobItemIds ? (
                      <p className="w-full text-xs font-medium text-red-600">
                        Az előző kérés eredménye ismeretlen, a lap
                        létrejöhetett. Előbb próbáld újra, és ne frissítsd az
                        oldalt: frissítés után egy új kérés második lapot
                        nyithat. A tételek kijelölése addig nem módosítható.
                      </p>
                    ) : null}
                    {/*
                      A FÁJLVÁLASZTÓ A FELIRATBAN, ugyanúgy, mint az aláírt PDF
                      feltöltésénél: kijelölés nélkül nem nyílik meg, mert a
                      szerver üres tétel-listát nem fogad.
                    */}
                    <label
                      className={
                        uploadingCustomerForm || selectedCount === 0
                          ? "text-xs font-medium text-pilot-grey-400"
                          : "cursor-pointer text-xs font-medium text-pilot-aqua-700 underline"
                      }
                    >
                      {uploadingCustomerForm
                        ? "Feltöltés…"
                        : `Vevő megrendelőlapjának feltöltése (${selectedCount} tétel)`}
                      <input
                        type="file"
                        accept={uploadAccept(["pdf"])}
                        className="hidden"
                        disabled={uploadingCustomerForm || selectedCount === 0}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void uploadCustomerForm(file);
                          event.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                </div>
                <div className="flex flex-col gap-3">
                  {orders === null ? (
                    <p className="text-sm text-pilot-grey-400">
                      Megrendelőlapok betöltése…
                    </p>
                  ) : orders.length === 0 ? (
                    <p className="text-sm text-pilot-grey-400">
                      Ehhez a szerződéshez még nem állítottunk ki
                      megrendelőlapot.
                    </p>
                  ) : (
                    orders.map((order) => (
                      <div
                        key={order.id}
                        className="flex flex-col gap-2 rounded-lg bg-pilot-grey-50 px-3 py-2 ring-1 ring-pilot-grey-100"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-xs text-pilot-grey-700">
                              {order.number}
                            </span>
                            <span className="text-xs text-pilot-grey-400">
                              {order.occasionYear}
                            </span>
                            <PilotBadge
                              variant={ORDER_STATUS_BADGE[order.status]}
                            >
                              {ORDER_STATUS_LABEL[order.status]}
                            </PilotBadge>
                            {order.source === "CUSTOMER_FORM" ? (
                              <span className="text-xs text-pilot-grey-600">
                                Vevő megrendelőlapja
                              </span>
                            ) : null}
                            {order.serviceJobId ? (
                              <Link
                                href={`/szerviz/karbantartas/${order.serviceJobId}`}
                                className="text-xs font-medium text-pilot-aqua-700 underline"
                              >
                                Karbantartási lap
                              </Link>
                            ) : null}
                          </div>
                          {order.status === "ISSUED" ? (
                            <div className="flex items-center gap-2">
                              <label className="cursor-pointer text-xs font-medium text-pilot-aqua-700 underline">
                                Aláírt PDF feltöltése
                                <input
                                  type="file"
                                  accept={uploadAccept(["pdf"])}
                                  className="hidden"
                                  onChange={(event) => {
                                    const file = event.target.files?.[0];
                                    if (file) void uploadSigned(order.id, file);
                                    event.target.value = "";
                                  }}
                                />
                              </label>
                              <PilotButton
                                type="button"
                                variant="secondary"
                                onClick={() => void revoke(order.id)}
                              >
                                Visszavonás
                              </PilotButton>
                            </div>
                          ) : null}
                        </div>
                        {order.status === "SIGNED" && !order.serviceJobId ? (
                          <div
                            role="alert"
                            className="flex flex-col items-start gap-2 rounded-lg bg-pilot-red-50 px-3 py-2 text-xs text-pilot-red-700"
                          >
                            <p>
                              <span className="font-semibold">
                                A karbantartási lap nem készült el.
                              </span>{" "}
                              {order.missingSheetReason}
                            </p>
                            <PilotButton
                              type="button"
                              variant="secondary"
                              disabled={makingSheetFor !== null}
                              onClick={() => void createMissingSheet(order.id)}
                            >
                              {makingSheetFor === order.id
                                ? "Készül…"
                                : "Karbantartási lap elkészítése"}
                            </PilotButton>
                          </div>
                        ) : null}
                        <ul className="flex flex-col gap-1">
                          {order.documents.map((documentSummary) => (
                            <li key={documentSummary.id}>
                              <button
                                type="button"
                                className="text-xs font-medium text-pilot-aqua-700 underline"
                                onClick={() =>
                                  void download(
                                    order.id,
                                    documentSummary.id,
                                    documentSummary.fileName,
                                  )
                                }
                              >
                                {documentSummary.type === "SIGNED_FORM"
                                  ? "Aláírt megrendelőlap"
                                  : documentSummary.type === "CUSTOMER_FORM"
                                    ? "Vevő megrendelőlapja"
                                    : "Generált megrendelőlap"}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </PilotCard>
          )}
        </div>
      </div>
    </PilotThemeRoot>
  );
}
