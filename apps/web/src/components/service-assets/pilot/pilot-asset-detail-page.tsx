"use client";

import {
  PAGE_GUTTER_X,
  Alert,
  ConfirmDialog,
  Icon,
  PageHeader,
  PilotFileInput,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type AssetDetail,
  type AssetDocumentType,
  type AssetQrCode,
  ASSET_CURRENT_DRAW_UNIT,
  ASSET_POWER_CONSUMPTION_UNIT,
  assetPhaseConnectionLabel,
  withAssetUnit,
  uploadAccept,
} from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo, useStepTo } from "@/components/navigation-history";
import {
  canOverrideRetention,
  DocumentDeleteReasonDialog,
  retentionOverrideOf,
} from "@/components/documents/document-delete-reason-dialog";
import { ServiceDocumentGallery } from "@/components/service/service-document-gallery";
import { ServiceOfflineNotice } from "@/components/service/service-offline-notice";
import { assetsApi } from "@/lib/api/assets";
import { PilotAssetStepper, useAssetNeighbors } from "./pilot-asset-stepper";
import {
  maintenanceCadenceRows,
  mostUrgentMaintenanceKind,
} from "../asset-maintenance-form";
import { startMaintenanceHref } from "../maintenance-due-url";
import {
  assetEventLabel,
  assetStatusLabel,
  assetStatusPilotVariant,
} from "../asset-labels";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

/**
 * A FIGMA MAKE TERV ÁTÜLTETÉSE -- ESZKÖZ ADATLAP (7. kör, 2/3 rész).
 *
 * Brief: `exchange/figma-eszkozok-atultetes-brief-2026-09-25.md`, forrás:
 * `exchange/figma-eszkozok-make-7/src/EszközScreen.tsx` (`EszközDetail`,
 * 455-747. sor).
 *
 * === A "VARRAT": MI KAP FIGMA-STÍLUST, MI MARAD RÉGI ===
 *
 * A mai (nem pilot) adatlap ÖSSZETETT, valódi funkciójú alrendszereket
 * ágyaz be: dokumentum-galéria + feltöltés (`ServiceDocumentGallery`,
 * ugyanaz a komponens, amit a hibajegy és a munkalap lapja is használ),
 * QR-csere, kivezetés és végleges törlés -- mindegyik megerősítő ablakkal
 * (`ConfirmDialog`). Ezek a mai kinézetükben maradnak, a Hibajegyek/
 * Akváriumok köröknél már bevált mintát követve: a kártya KERETE Figma-
 * stílust kap, a BELSEJE nem.
 *
 * === NÉGY KÜLÖN KÁRTYA A FIGMA SZERINT, EGY HELYETT ===
 *
 * A mai adatlap egyetlen, nagy `<dl>`-rácsban mutatja az Azonosítás/
 * Technikai/Hozzárendelés/Karbantartás mezőket. A Figma-terv ezt négy
 * külön kártyára bontja (Azonosítás, Technikai adatok, Hozzárendelés,
 * Karbantartás) -- ez csak MEGJELENÍTÉS, nem adatvesztés, mert minden mező
 * MEGVAN az `AssetDetail`-ben, csak máshogy csoportosítva jelenik meg.
 *
 * === EGY MEZŐ, AMIT A FIGMA KÉTSZER KÉR, ÉS EZ ÖSSZEVONVA MARAD ===
 *
 * A Figma "Hozzárendelés" kártyája "Tulajdonos" ÉS "Partner" mezőt is kér
 * -- a valóságban ez UGYANAZ az adat (`asset.owner.displayName`), a
 * tulajdonos lehet vevő vagy szállító partner, de nincs KÉT külön mező.
 * Ez a kártya ezért csak EGYSZER mutatja, "Tulajdonos" néven.
 *
 * === EGY MENTÉS: AZ ÁLLAPOT IS AZ ADATLAP RÉSZE (Picasso 3.20-a) ===
 *
 * Eddig két mentés volt: az "Eszköz módosítása" szerkesztője, és az oldalsáv
 * "Helyszíni állapot" kártyája a saját "Állapot mentése" gombjával, ugyanarra
 * a három mezőre (státusz, következő karbantartás, belső megjegyzés), amit a
 * szerkesztő is ír. Most ezek CSAK a szerkesztőben módosíthatók, egy mentéssel;
 * az adatlap olvasva mutatja őket: a státuszt a fejléc jelvénye, a következő
 * karbantartást a "Karbantartás" kártya, a belső megjegyzést az oldalsáv.
 * A státusz-váltás eseménye (STATUS_CHANGED) a szerver frissítésében
 * keletkezik, akármelyik lap hívja, tehát a szerkesztő mentésével is megmarad.
 *
 * === TÖBBSZINTŰ HIERARCHIA, NEM CSAK EGY SZÜLŐ ===
 *
 * A Figma mintaadata csak EGY szülőt ismer. A valódi `AssetDetail.ancestors`
 * a TELJES felmenő láncot adja (nem csak a közvetlen szülőt) -- ez a
 * képesség megmarad, nem szűkül egyetlen szülőre.
 */

const documentTypeLabel: Record<AssetDocumentType, string> = {
  INVOICE: "Számla",
  WARRANTY: "Garanciajegy",
  MANUAL: "Használati utasítás",
  OTHER: "Egyéb",
  PHOTO: "Fénykép",
  SERVICE_WORKSHEET: "Szerviz munkalap",
};

type PendingConfirm =
  | { kind: "rotate-qr" }
  | { kind: "retire" }
  | { kind: "delete-asset" }
  | { kind: "delete-document"; documentId: string; fileName: string };

function performanceText(value?: string, unitCode?: string) {
  if (!value) return undefined;
  return unitCode ? `${value} ${unitCode}` : value;
}
function formatDate(value?: string) {
  return value
    ? new Intl.DateTimeFormat("hu-HU", { dateStyle: "medium" }).format(
        new Date(value),
      )
    : undefined;
}
function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("hu-HU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

/**
 * One field of the data card. An empty one is left out, except where the empty value is itself information
 * (`shownEmpty`): the category and the label code (acrobot 44775, barracuda 44772). The category migration leaves on
 * purpose every asset NULL whose old text matched no category, and that set is the one to review; hidden, an empty
 * category looks like a page that does not show it. The empty mark is the pilot one (`PilotDataRow`'s "Nincs megadva").
 */
function Field({
  label,
  value,
  shownEmpty = false,
}: {
  label: string;
  value?: string | null;
  shownEmpty?: boolean;
}) {
  if (!value && !shownEmpty) return null;
  return (
    <div>
      <p className="mb-0.5 text-[11px] text-pilot-grey-400">{label}</p>
      {value ? (
        <p className="text-sm text-pilot-grey-800">{value}</p>
      ) : (
        <p className="text-sm italic text-pilot-grey-300">Nincs megadva</p>
      )}
    </div>
  );
}

export function PilotAssetDetailPage({ assetId }: { assetId: string }) {
  const backToList = useReturnTo("/szerviz/eszkozok");
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_MANAGE),
  );
  const canDelete = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SERVICE_ASSET_DELETE),
  );

  const [asset, setAsset] = useState<AssetDetail | null>(null);
  const [qr, setQr] = useState<AssetQrCode | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  // the second step of a document deletion: the server refused it for retention, and an administrator may give a reason
  const [retained, setRetained] = useState<{
    documentId: string;
    fileName: string;
    message: string;
  } | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [documentType, setDocumentType] =
    useState<AssetDocumentType>("INVOICE");
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  // The real file field: emptied after an upload, or it would keep showing the uploaded file's name.
  const documentInput = useRef<HTMLInputElement>(null);
  const neighbors = useAssetNeighbors(token, assetId, canView && !deleted);
  const stepTo = useStepTo();
  const step = (id: string) => {
    setNotice(null);
    stepTo(`/szerviz/eszkozok/${id}`);
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        const [detail, code] = await Promise.all([
          assetsApi.detail(token, assetId, signal),
          assetsApi.qr(token, assetId, signal),
        ]);
        setAsset(detail);
        setQr(code);
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "Az eszköz adatlapja nem tölthető be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [assetId, canView, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const retire = async () => {
    if (!asset || busy) return;
    setPending(null);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await assetsApi.update(token, asset.id, {
        status: "RETIRED",
        expectedUpdatedAt: asset.updatedAt,
      });
      setAsset(updated);
      setNotice(
        "Az eszköz kivezetve. Az aktív listákban nem jelenik meg, de megmaradt, és bármikor visszaállítható az Eszköz módosítása lapon, a Státusz mezőben.",
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kivezetés nem menthető.",
      );
    } finally {
      setBusy(false);
    }
  };

  const removeAsset = async () => {
    if (!asset || busy) return;
    setPending(null);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await assetsApi.remove(token, asset.id);
      setDeleted(true);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az eszköz nem törölhető.",
      );
    } finally {
      setBusy(false);
    }
  };

  const rotateQr = async () => {
    if (!asset || busy) return;
    setPending(null);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await assetsApi.rotateQr(token, asset.id);
      const code = await assetsApi.qr(token, asset.id);
      setAsset(updated);
      setQr(code);
      setNotice("Új QR-kód készült. A régi matrica már nem használható.");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A QR-kód nem cserélhető le.",
      );
    } finally {
      setBusy(false);
    }
  };

  const downloadQr = () => {
    if (!qr) return;
    const url = URL.createObjectURL(
      new Blob([qr.svg], { type: "image/svg+xml;charset=utf-8" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${qr.assetNumber}-qr.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const uploadDocument = async () => {
    if (!asset || !documentFile || busy) return;
    setBusy(true);
    setError(null);
    try {
      await assetsApi.uploadDocument(
        token,
        asset.id,
        documentType,
        documentFile,
      );
      setDocumentFile(null);
      if (documentInput.current) documentInput.current.value = "";
      await load();
      setNotice("A dokumentum feltöltve.");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A dokumentum nem tölthető fel.",
      );
    } finally {
      setBusy(false);
    }
  };

  const downloadDocument = async (documentId: string, fileName: string) => {
    if (!asset) return;
    try {
      const blob = await assetsApi.downloadDocument(
        token,
        asset.id,
        documentId,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A dokumentum nem tölthető le.",
      );
    }
  };

  const deleteDocument = async (
    documentId: string,
    fileName: string,
    reason?: string,
  ) => {
    if (!asset || busy) return;
    setPending(null);
    setBusy(true);
    try {
      await assetsApi.deleteDocument(token, asset.id, documentId, reason);
      setRetained(null);
      await load();
      setNotice("A dokumentum törölve.");
    } catch (cause) {
      const overridable = retentionOverrideOf(cause);
      if (overridable && !reason && canOverrideRetention(session?.user))
        setRetained({ documentId, fileName, message: overridable });
      else {
        setRetained(null);
        setError(
          cause instanceof Error
            ? cause.message
            : "A dokumentum nem törölhető.",
        );
      }
    } finally {
      setBusy(false);
    }
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed az eszközadathoz"
        description="service.view jogosultság szükséges."
      />
    );
  if (loading && !asset)
    return (
      <PilotThemeRoot bleed className="min-h-screen bg-pilot-grey-50 p-8">
        {/* without a connection the page says why it stays empty (the old page's notice, kanban 0baba3b9) */}
        <ServiceOfflineNotice state={{ kind: "empty" }} pilot />
        <Skeleton className="h-72" />
      </PilotThemeRoot>
    );

  return (
    <PilotThemeRoot bleed className="min-h-screen bg-pilot-grey-50">
      {/*
        THE OFFLINE NOTICE, BACK (kanban 0baba3b9, acrobot 44748): the old asset page said why its data stood still or was
        missing without a connection; the pilot page had lost it. The same notice the other pilot pages draw.
      */}
      <ServiceOfflineNotice
        state={asset ? { kind: "loaded" } : { kind: "empty" }}
        pilot
      />
      {deleted ? (
        <div className="p-8">
          <PilotCard>
            <div className="p-6 text-sm text-pilot-grey-700">
              Az eszköz törölve. Visszatérés az{" "}
              <Link
                className="text-pilot-aqua-600 underline"
                href="/szerviz/eszkozok"
              >
                eszközlistához
              </Link>
              .
            </div>
          </PilotCard>
        </div>
      ) : asset ? (
        <>
          <div className={`${PAGE_GUTTER_X} pt-6`}>
            <div className="mb-3 flex items-center justify-between gap-4">
              <Link
                href={backToList.href}
                className="flex items-center gap-1.5 text-xs text-pilot-grey-400 transition-colors hover:text-pilot-grey-700"
              >
                <Icon name="chevron-left" size={12} />
                {backToList.fromWithinApp ? "Vissza" : "Eszköznyilvántartás"}
              </Link>
              <PilotAssetStepper
                neighbors={neighbors}
                onStep={step}
                position="top"
              />
            </div>
            <PageHeader
              title={asset.name}
              description={`${asset.owner.displayName}${asset.unit ? ` · ${asset.unit.path.join(" / ")}` : ""}`}
              meta={
                <>
                  <PilotBadge variant={assetStatusPilotVariant(asset.status)}>
                    {assetStatusLabel[asset.status]}
                  </PilotBadge>
                  <p className="font-mono text-xs text-pilot-grey-400">
                    {asset.assetNumber}
                    {asset.partnerInternalCode
                      ? ` · ${asset.partnerInternalCode}`
                      : ""}
                  </p>
                </>
              }
              actions={
                canManage ? (
                  <>
                    {/*
                      "UJ ESZKOZ" GOMB -- a terv szerint (EszközScreen.tsx:524-528)
                      az adatlap fejleceben IS ott all, nem csak a listan.
                      Masodlagos stilus (ellentetben az "Eszkoz modositasa"
                      elsodleges gombjaval), ugyanaz a jogosultsagi felteteles
                      ag, mint a listaoldalon.
                    */}
                    {/* A KARBANTARTÁS INDÍTÁSA AZ ESZKÖZ LAPJÁRÓL (kártya c8f4ec0c, Balázs 2026-11-30 21:13 UTC): az előtöltött új karbantartási lap, a legsürgősebb bekapcsolt fajtával */}
                    <Link
                      href={startMaintenanceHref(
                        asset.id,
                        mostUrgentMaintenanceKind(
                          maintenanceCadenceRows(asset, new Date()),
                        ),
                      )}
                    >
                      <PilotButton variant="secondary">
                        <Icon name="plus" size={12} />
                        Karbantartás indítása
                      </PilotButton>
                    </Link>
                    <Link href="/szerviz/eszkozok/uj">
                      <PilotButton variant="secondary">
                        <Icon name="plus" size={12} />
                        Új eszköz
                      </PilotButton>
                    </Link>
                    <Link href={`/szerviz/eszkozok/${asset.id}/szerkesztes`}>
                      <PilotButton variant="primary">
                        <Icon name="pencil" size={12} />
                        Eszköz módosítása
                      </PilotButton>
                    </Link>
                  </>
                ) : undefined
              }
            />
          </div>

          {error ? (
            <div className={`${PAGE_GUTTER_X} pt-4`}>
              <Alert
                variant="danger"
                title="A művelet nem sikerült"
                description={error}
              />
            </div>
          ) : null}
          {asset.atService ? (
            <div className={`${PAGE_GUTTER_X} pt-4`}>
              <Alert
                variant="info"
                title="Szervizben"
                description={`Az eszközt az általános karbantartás miatt kiszerelték és szervizbe vitték (${new Intl.DateTimeFormat("hu-HU", { dateStyle: "medium" }).format(new Date(asset.atService.since))}), visszaszerelve még nincs. Karbantartási lap: ${asset.atService.jobNumber}.`}
              />
              <Link
                href={`/szerviz/karbantartas/${asset.atService.serviceJobId}`}
                className="mt-1 inline-block text-sm text-pilot-blue-700 hover:underline"
              >
                Ugrás a karbantartási lapra
              </Link>
            </div>
          ) : null}
          {notice ? (
            <div className={`${PAGE_GUTTER_X} pt-4`}>
              <Alert variant="info" title="Mentve" description={notice} />
            </div>
          ) : null}

          <div
            className={`grid grid-cols-1 items-start gap-6 ${PAGE_GUTTER_X} py-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]`}
          >
            <div className="flex flex-col gap-5 lg:col-start-1 lg:row-start-1">
              <PilotCard>
                <PilotCardHeader title="Azonosítás" />
                <div className="grid grid-cols-2 gap-x-8 gap-y-4 p-5">
                  <Field label="Partnerkód" value={asset.owner.code} />
                  <Field
                    label="Partner belső kódja"
                    value={asset.partnerInternalCode}
                  />
                  <Field label="Sorozatszám" value={asset.serialNumber} />
                  <Field
                    label="Matricakód"
                    value={asset.labelCode}
                    shownEmpty
                  />
                </div>
              </PilotCard>

              <PilotCard>
                <PilotCardHeader title="Technikai adatok" />
                <div className="grid grid-cols-2 gap-x-8 gap-y-4 p-5">
                  <Field label="Kategória" value={asset.category} shownEmpty />
                  <Field label="Funkció" value={asset.function} />
                  <Field label="Gyártó" value={asset.manufacturer} />
                  <Field label="Modell" value={asset.model} />
                  <Field
                    label="Teljesítmény"
                    value={performanceText(
                      asset.performance,
                      asset.performanceUnit?.code,
                    )}
                  />
                  <Field
                    label="Áramfelvétel"
                    value={withAssetUnit(
                      asset.currentDraw,
                      ASSET_CURRENT_DRAW_UNIT,
                    )}
                  />
                  <Field
                    label="Fogyasztás (eredeti bejegyzés)"
                    value={withAssetUnit(
                      asset.powerConsumptionRaw,
                      ASSET_POWER_CONSUMPTION_UNIT,
                      { onlyPlainNumber: true },
                    )}
                  />
                  <Field
                    label="Bekötés"
                    value={
                      asset.phaseConnection
                        ? assetPhaseConnectionLabel[asset.phaseConnection]
                        : undefined
                    }
                  />
                  <Field
                    label="Térfogat"
                    value={performanceText(asset.volume, "m³")}
                  />
                  <Field label="FP / Elektromos" value={asset.electricalCode} />
                  {/*
                    A FIGMA-TERV NEM KÉR "TERMÉKTÖRZS", "ÁRAMFELVÉTEL",
                    "FOGYASZTÁS (EREDETI BEJEGYZÉS)" ÉS "BEKÖTÉS" MEZŐT, DE
                    EZEK VALÓS ADATOK (Balázs, 2026-10-21): nem hagyjuk el
                    csendben.
                  */}
                  <Field label="Terméktörzs" value={asset.product?.name} />
                </div>
                {asset.description ? (
                  <div className="border-t border-pilot-grey-100 px-5 py-4">
                    <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-pilot-grey-400">
                      Leírás
                    </p>
                    <p className="whitespace-pre-wrap text-sm leading-6 text-pilot-grey-700">
                      {asset.description}
                    </p>
                  </div>
                ) : null}
              </PilotCard>

              <PilotCard>
                <PilotCardHeader title="Hozzárendelés" />
                <div className="grid grid-cols-2 gap-x-8 gap-y-4 p-5">
                  <Field label="Tulajdonos" value={asset.owner.displayName} />
                  <Field label="Akvárium" value={asset.aquarium?.name} />
                  {asset.owner.type === "SUPPLIER" ? (
                    <Field
                      label="Helyszín"
                      value={
                        asset.unit
                          ? `${asset.unit.path.join(" / ")} (${asset.unit.code})`
                          : asset.address?.formatted
                            ? `Nincs pontosítva. A partner címe látszik helyette: ${asset.address.formatted}`
                            : "Nincs pontosítva."
                      }
                    />
                  ) : (
                    <Field label="Vevő címe" value={asset.address?.formatted} />
                  )}
                </div>
              </PilotCard>

              <PilotCard>
                <PilotCardHeader title="Karbantartás" />
                {/* ÜRES KÁRTYATÖRZS HELYETT EGY MONDAT (Picasso 3.20): ha egy mező sincs kitöltve, a kártya felirat nélküli üres doboz volt */}
                {!asset.installedAt &&
                !asset.warrantyExpiresAt &&
                !asset.serviceIntervalDays &&
                !asset.preventiveIntervalMonths &&
                !asset.generalIntervalMonths &&
                !asset.nextServiceAt ? (
                  <p className="p-5 text-sm text-pilot-grey-500">
                    Még nincs karbantartási adat: telepítés, garancia és
                    intervallum a szerkesztésben adható meg.
                  </p>
                ) : null}
                <div className="grid grid-cols-2 gap-x-8 gap-y-4 p-5 empty:hidden">
                  <Field
                    label="Telepítés"
                    value={formatDate(asset.installedAt)}
                  />
                  <Field
                    label="Garancia"
                    value={formatDate(asset.warrantyExpiresAt)}
                  />
                  <Field
                    label="Intervallum (napokban)"
                    value={
                      asset.serviceIntervalDays
                        ? `${asset.serviceIntervalDays} nap`
                        : undefined
                    }
                  />
                  {/*
                    A "KÖVETKEZŐ KARBANTARTÁS" ITT CSAK OLVASHATÓ -- lásd a
                    fájl fejlécét: az "Eszköz módosítása" szerkesztőjében
                    módosítható, a többi adattal egy mentéssel.
                  */}
                  <Field
                    label="Következő karbantartás"
                    value={formatDate(asset.nextServiceAt)}
                  />
                  {/* A KARBANTARTÁS FAJTÁI (kártya c8f4ec0c): a bekapcsolt fajta gyakorisága, utolsó elvégzése és esedékessége */}
                  {maintenanceCadenceRows(asset, new Date()).map((row) => (
                    <Field
                      key={row.kind}
                      label={row.label}
                      value={
                        row.lastDoneAt
                          ? `${row.frequencyText}. Utolsó: ${formatDate(row.lastDoneAt)}. Esedékes: ${formatDate(row.dueAt)}${row.due ? " (esedékes)" : ""}.`
                          : `${row.frequencyText}. Még nem volt elvégezve, azonnal esedékes.`
                      }
                    />
                  ))}
                </div>
              </PilotCard>

              {/*
                A DOKUMENTUM-GALÉRIA ÉS A FELTÖLTÉS A RÉGI KINÉZETÉBEN MARAD
                ("varrat") -- lásd a fájl fejlécét: ugyanaz a komponens, amit
                a hibajegy és a munkalap lapja is használ.
              */}
              <PilotCard>
                <PilotCardHeader title="Dokumentumok" />
                <div className="p-5">
                  <p className="mb-4 text-sm text-pilot-grey-500">
                    Számla, garanciajegy és használati utasítás PDF formátumban,
                    legfeljebb 10 MB méretben. A telefonról feltöltött fényképek
                    is itt jelennek meg.
                  </p>
                  <ServiceDocumentGallery
                    items={asset.documents}
                    loadBlob={(documentId) =>
                      assetsApi.downloadDocumentThumbnail(
                        token,
                        asset.id,
                        documentId,
                      )
                    }
                    onDownload={(item) =>
                      void downloadDocument(item.id, item.fileName)
                    }
                    onDelete={
                      canManage
                        ? (item) =>
                            setPending({
                              kind: "delete-document",
                              documentId: item.id,
                              fileName: item.fileName,
                            })
                        : undefined
                    }
                    onSaveCaption={
                      canManage
                        ? async (item, caption) => {
                            await assetsApi.setDocumentCaption(
                              token,
                              asset.id,
                              item.id,
                              caption,
                            );
                            await load();
                          }
                        : undefined
                    }
                    itemLabel={(item) => documentTypeLabel[item.type]}
                    emptyText="Ehhez az eszközhöz még nincs dokumentum feltöltve."
                  />
                  {canManage ? (
                    <div className="mt-5 grid grid-cols-1 gap-3 border-t border-pilot-grey-100 pt-5 md:grid-cols-[180px_minmax(0,1fr)_auto] md:items-end">
                      <PilotFormField label="Dokumentumtípus">
                        <PilotSelect
                          aria-label="Dokumentumtípus"
                          value={documentType}
                          onChange={(value) =>
                            setDocumentType(value as AssetDocumentType)
                          }
                        >
                          {Object.entries(documentTypeLabel).map(
                            ([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ),
                          )}
                        </PilotSelect>
                      </PilotFormField>
                      <PilotFormField label="Fénykép vagy PDF">
                        <PilotFileInput
                          ref={documentInput}
                          accept={uploadAccept(["jpeg", "png", "pdf"])}
                          aria-label="Fénykép vagy PDF"
                          onChange={(event) =>
                            setDocumentFile(event.target.files?.[0] ?? null)
                          }
                        />
                      </PilotFormField>
                      <PilotButton
                        disabled={!documentFile || busy}
                        onClick={() => void uploadDocument()}
                      >
                        Feltöltés
                      </PilotButton>
                    </div>
                  ) : null}
                </div>
              </PilotCard>

              <PilotCard>
                <PilotCardHeader title="Előzmények" />
                <div className="flex flex-col gap-0 p-5">
                  {asset.events.map((event, index) => (
                    <div
                      key={event.id}
                      className="relative flex gap-3 pb-4 last:pb-0"
                    >
                      <div className="flex flex-col items-center">
                        <div
                          className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                            event.type === "CREATED"
                              ? "bg-pilot-aqua-500"
                              : "bg-pilot-grey-300"
                          }`}
                        />
                        {index < asset.events.length - 1 ? (
                          <div className="mt-1 w-px flex-1 bg-pilot-grey-100" />
                        ) : null}
                      </div>
                      <div className="min-h-0 pb-0">
                        <p className="text-xs text-pilot-grey-700">
                          {assetEventLabel[event.type]}
                        </p>
                        <p className="mt-0.5 text-[10px] text-pilot-grey-400">
                          {formatDateTime(event.occurredAt)}
                          {event.actor ? ` · ${event.actor.displayName}` : ""}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </PilotCard>
            </div>

            <div className="flex flex-col gap-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <PilotCard>
                <PilotCardHeader title="QR-azonosító" />
                <div className="flex flex-col items-center gap-3 p-5">
                  {qr ? (
                    <>
                      <div
                        className="flex h-28 w-28 items-center justify-center rounded-lg bg-pilot-grey-50 p-2 ring-1 ring-pilot-grey-200"
                        aria-label={`${asset.assetNumber} QR-kódja`}
                        dangerouslySetInnerHTML={{ __html: qr.svg }}
                      />
                      <p className="text-center font-mono text-[10px] text-pilot-grey-400">
                        {asset.labelCode ?? asset.assetNumber}
                      </p>
                      <PilotButton variant="secondary" onClick={downloadQr}>
                        <Icon name="download" size={12} />
                        QR letöltése (SVG)
                      </PilotButton>
                      {canManage ? (
                        <button
                          type="button"
                          onClick={() => setPending({ kind: "rotate-qr" })}
                          disabled={busy}
                          className="cursor-pointer text-xs font-medium text-pilot-grey-400 transition-colors hover:text-pilot-grey-700 disabled:cursor-not-allowed"
                        >
                          QR-kód lecserélése
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </PilotCard>

              {/* the internal note, read here and edited with the rest of the asset (Picasso 3.20-a); only for who edits, as before */}
              {canManage ? (
                <PilotCard>
                  <PilotCardHeader title="Belső megjegyzés" />
                  <p
                    className={`whitespace-pre-line p-5 text-sm ${
                      asset.notes
                        ? "text-pilot-grey-800"
                        : "text-pilot-grey-500"
                    }`}
                  >
                    {asset.notes ||
                      "Nincs belső megjegyzés; az Eszköz módosítása lapon adható meg."}
                  </p>
                </PilotCard>
              ) : null}

              {asset.ancestors.length > 0 || asset.children.length > 0 ? (
                <PilotCard>
                  <PilotCardHeader title="Eszközhierarchia" />
                  <div className="flex flex-col gap-4 p-5">
                    {asset.ancestors.length > 0 ? (
                      <div>
                        <p className="mb-1.5 text-[11px] text-pilot-grey-400">
                          Főegységek
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {asset.ancestors.map((ancestor) => (
                            <Link
                              key={ancestor.id}
                              href={`/szerviz/eszkozok/${ancestor.id}`}
                              className="flex items-center gap-2 text-sm text-pilot-aqua-600 transition-colors hover:text-pilot-aqua-800"
                            >
                              <Icon name="box" size={12} />
                              {ancestor.name}
                            </Link>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {asset.children.length > 0 ? (
                      <div>
                        <p className="mb-1.5 text-[11px] text-pilot-grey-400">
                          Beépített részegységek
                        </p>
                        <div className="flex flex-col gap-2">
                          {asset.children.map((child) => (
                            <Link
                              key={child.id}
                              href={`/szerviz/eszkozok/${child.id}`}
                              className="flex items-center gap-2 text-sm text-pilot-aqua-600 transition-colors hover:text-pilot-aqua-800"
                            >
                              <Icon name="box" size={12} />
                              <div>
                                <p>{child.name}</p>
                                <p className="font-mono text-[10px] text-pilot-grey-400">
                                  {child.assetNumber}
                                </p>
                              </div>
                            </Link>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </PilotCard>
              ) : null}
            </div>

            {/*
              A VESZÉLYES SZAKASZ A LEGUTOLSÓ (acrobot 63509, murena képe 390 px-en): telefonon a két oszlop egymás alá kerül, és a
              kivezetés eddig a bal oszlop alján, a QR-kártya és a Belső megjegyzés ELŐTT állt. Most külön rácselem a végén: telefonon az
              utolsó, széles képernyőn a második sorban a bal oszlop alatt (a jobb oszlop két sort fog át, az első sor a bal oszlop
              magassága), tehát ott a helye nem változik.
            */}
            <div className="flex flex-col gap-5 empty:hidden lg:col-start-1 lg:row-start-2">
              {/*
                  A KIVEZETÉS/TÖRLÉS A RÉGI GOMB- ÉS MEGERŐSÍTŐ-LOGIKÁVAL MARAD
                  ("varrat") -- lásd a mai adatlap fejlécét: a törlés
                  szándékosan NEM egyenrangú a kivezetéssel, egy lépéssel
                  bentebb áll.
                */}
              {canManage ? (
                <PilotCard>
                  <div className="border-b border-pilot-grey-100 px-5 py-4">
                    <h3 className="text-sm font-semibold text-red-700">
                      Eszköz kivezetése
                    </h3>
                  </div>
                  <div className="p-5">
                    <p className="mb-3 text-xs text-pilot-grey-500">
                      A kivezetett eszköz megmarad a nyilvántartásban a teljes
                      történetével együtt, csak az aktív listákból kerül ki.
                    </p>
                    <PilotButton
                      variant="secondary"
                      disabled={busy || asset.status === "RETIRED"}
                      onClick={() => setPending({ kind: "retire" })}
                    >
                      {asset.status === "RETIRED"
                        ? "Már kivezetett"
                        : "Eszköz kivezetése"}
                    </PilotButton>
                    {asset.status === "RETIRED" && canDelete ? (
                      <p className="mt-3 text-sm">
                        <button
                          type="button"
                          className="cursor-pointer text-pilot-grey-500 underline"
                          onClick={() => setPending({ kind: "delete-asset" })}
                        >
                          Végleges törlés
                        </button>
                      </p>
                    ) : null}
                  </div>
                </PilotCard>
              ) : null}
            </div>
          </div>
          <div className={`flex justify-end ${PAGE_GUTTER_X} pb-8`}>
            <PilotAssetStepper
              neighbors={neighbors}
              onStep={step}
              position="bottom"
            />
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={pending?.kind === "rotate-qr"}
        title="Lecseréled az eszköz QR-kódját?"
        consequence="A korábbi matricán lévő kód azonnal érvénytelen lesz: a régi matricát beolvasva az alkalmazás nem találja meg az eszközt."
        recovery="A régi kód nem állítható vissza. Az új kódot ki kell nyomtatni, és a régi matricát le kell cserélni az eszközön."
        confirmLabel="QR-kód cseréje"
        busy={busy}
        onConfirm={() => void rotateQr()}
        onCancel={() => setPending(null)}
      />
      <ConfirmDialog
        open={pending?.kind === "retire"}
        title="Kivezeted ezt az eszközt?"
        consequence="Az eszköz kikerül az aktív listákból, és új munkához nem lesz felajánlva. Az adatlapja, az eseménynaplója és a dokumentumai megmaradnak."
        recovery="Visszavonható: az állapot bármikor visszaállítható aktívra ezen az adatlapon, az állapot mezőben."
        confirmLabel="Kivezetés"
        busy={busy}
        onConfirm={() => void retire()}
        onCancel={() => setPending(null)}
      >
        {canDelete ? (
          <button
            type="button"
            className="text-sm underline"
            onClick={() => setPending({ kind: "delete-asset" })}
          >
            Ez az eszköz téves felvitel? Végleges törlés.
          </button>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={pending?.kind === "delete-asset"}
        title="Véglegesen törlöd ezt az eszközt?"
        consequence="Az eszköz, az eseménynaplója és a hozzá feltöltött dokumentumok megszűnnek."
        recovery="Nem vonható vissza. Ha az eszköz létezett és dolgoztak rajta, a kivezetés a helyes lépés."
        confirmLabel="Végleges törlés"
        busy={busy}
        onConfirm={() => void removeAsset()}
        onCancel={() => setPending(null)}
      />
      <ConfirmDialog
        open={pending?.kind === "delete-document"}
        title={
          pending?.kind === "delete-document"
            ? `Törlöd ezt a dokumentumot: ${pending.fileName}?`
            : "Törlöd ezt a dokumentumot?"
        }
        consequence="A fájl lekerül az eszköz adatlapjáról, és a tárolóból is törlődik."
        recovery="Nem vonható vissza: ha újra kell, fel kell tölteni egy másolatot."
        confirmLabel="Végleges törlés"
        busy={busy}
        onConfirm={() => {
          if (pending?.kind === "delete-document")
            void deleteDocument(pending.documentId, pending.fileName);
        }}
        onCancel={() => setPending(null)}
      />
      <DocumentDeleteReasonDialog
        fileName={retained?.fileName ?? null}
        serverMessage={retained?.message ?? ""}
        busy={busy}
        onConfirm={(reason) => {
          if (retained)
            void deleteDocument(retained.documentId, retained.fileName, reason);
        }}
        onCancel={() => setRetained(null)}
      />
    </PilotThemeRoot>
  );
}
