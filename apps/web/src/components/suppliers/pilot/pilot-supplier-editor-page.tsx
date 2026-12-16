"use client";
import {
  Alert,
  ConfirmDialog,
  PageHeader,
  Skeleton,
  PAGE_GUTTER_X,
  PilotBadge,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  SUPPLIER_DOCUMENT_ROLES,
  type SupplierDocumentRole,
  type SupplierSummary,
  type WorksheetDepartmentSummary,
  type ViesVatLookupResult,
  navFill,
  viesFill,
  type ViesFillField,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  OwnedDocumentsCard,
  type OwnedDocumentsApi,
} from "@/components/documents/owned-documents-card";
import { SUPPLIER_DOCUMENT_ROLE_LABEL } from "../supplier-labels";
import {
  ViesConflicts,
  type ViesConflict,
} from "@/components/vies/vies-conflicts";
import { ViesMissingDetails } from "@/components/vies/vies-missing-details";
import { useReturnTo } from "@/components/navigation-history";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import { PilotPartnerDeleteButton } from "./pilot-partner-delete-button";
import {
  COUNTRY_OPTIONS,
  inferCountryFromTaxNumber,
} from "@/components/customers/country-options";
import { ApiError } from "@/lib/api/client";
import { navTaxpayerApi } from "@/lib/api/nav-taxpayer";
import { postalCodeApi } from "@/lib/api/postal-code";
import { suppliersApi } from "@/lib/api/suppliers";
import { buildSiteTree } from "@/lib/partners/site-tree";
import { viesVatApi } from "@/lib/api/vies-vat";
import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";

/** The supplier's document roles, as the upload offers them, in the order of the shared list; the first is the default. */
const SUPPLIER_DOCUMENT_ROLE_OPTIONS = SUPPLIER_DOCUMENT_ROLES.map((value) => ({
  value,
  label: SUPPLIER_DOCUMENT_ROLE_LABEL[value],
}));

/**
 * A FIGMA MAKE TERV ÁTÜLTETÉSE -- PARTNER ADATLAP (ÉS ÚJ FELVITEL).
 *
 * Forrás: `exchange/figma-partnerek-make-13/src/PartnersScreen.tsx`
 * `PartnerDetailPage` (773-1198. sor). A régi (nem pilot) `SupplierEditorPage`
 * kártya-SORRENDJE már eddig is pontosan a terv szerint állt (Alapadatok →
 * Helyszínek → Bankszámla → Cím → Ügyintéző), ezért ez a port ELSŐSORBAN
 * stílus-váltás: `@acropora/ui` `Card`/`Button`/`Input`/`Select`/`FormField`
 * helyett a megosztott pilot komponensek, ugyanazzal az adattal, hívással,
 * validációval és jogosultsággal, ami eddig is itt állt.
 *
 * A TERV DEMO-ÁLLAPOTAI (a törlés-panel `hasReferences` kapcsolója, a
 * `handleSave` `setTimeout`-ja, a VIES `handleVies` véletlen toggle-je) NEM
 * KERÜLTEK ÁT: a mai kód a VALÓDI törlési tervet kérdezi le a szervertől
 * (`PilotPartnerDeleteButton`), a VALÓDI VIES-választ mutatja
 * (`viesVatApi.check`), és a mentés a VALÓDI hívás állapotát tükrözi.
 */
export function PilotSupplierEditorPage({
  supplierId,
}: {
  supplierId?: string;
}) {
  const { session } = useAuth();
  const router = useRouter();
  const [supplier, setSupplier] = useState<SupplierSummary | null>(null);
  const [loading, setLoading] = useState(Boolean(supplierId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [taxNumber, setTaxNumber] = useState("");
  const [country, setCountry] = useState("HU");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [paymentDueDays, setPaymentDueDays] = useState("");
  /** A new record starts as a supplier, the same way the column defaults, so
   * that recording a supplier stays a matter of typing the name. */
  const [isSupplier, setIsSupplier] = useState(true);
  const [isService, setIsService] = useState(false);
  const [worksheetPartnerCode, setWorksheetPartnerCode] = useState("");
  const [units, setUnits] = useState<WorksheetDepartmentSummary[]>([]);
  const [newUnit, setNewUnit] = useState({
    parentId: "",
    code: "",
    name: "",
  });
  const [unitError, setUnitError] = useState<string | null>(null);
  /**
   * MELYIK SORT SZERKESZTJUK, es mi all a mezoben.
   *
   * Soronkenti allapot, nem egy kozos "szerkesztes" jelolo: ket sort egyszerre
   * atnevezni ugyis nem lehet, es egy kozos piszkozat-nev a MASIK sorra is
   * ratapadna, amikor a felhasznalo atkattint.
   */
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [unitDraftName, setUnitDraftName] = useState("");
  /** Amelyik sor ARCHIVALASARA a megerosito kerdes vonatkozik. */
  const [pendingArchive, setPendingArchive] =
    useState<WorksheetDepartmentSummary | null>(null);
  const [unitBusy, setUnitBusy] = useState(false);
  const [iban, setIban] = useState("");
  const [swiftCode, setSwiftCode] = useState("");
  const [bankAccountNumber, setBankAccountNumber] = useState("");
  const [contactPersonName, setContactPersonName] = useState("");
  const [contactPersonPhone, setContactPersonPhone] = useState("");
  const [contactPersonEmail, setContactPersonEmail] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [city, setCity] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [viesBusy, setViesBusy] = useState(false);
  const [viesConflicts, setViesConflicts] = useState<ViesConflict[]>([]);
  /** the NAV lookup of a Hungarian partner (the same behaviour as the customer form's "Kitöltés a NAV-ból") */
  const [navBusy, setNavBusy] = useState(false);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [navConflicts, setNavConflicts] = useState<ViesConflict[]>([]);
  const latestTaxNumber = useRef(taxNumber);
  latestTaxNumber.current = taxNumber;
  const [viesResult, setViesResult] = useState<ViesVatLookupResult | null>(
    null,
  );
  const backToList = useReturnTo("/partnerek");
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PARTNERS_MANAGE),
  );
  const token = session?.token ?? "";
  // the supplier's documents (t-20261204-dokumodell-tar, step 2); memoised, because the card reloads when its api changes
  const documentsApi = useMemo<OwnedDocumentsApi<SupplierDocumentRole> | null>(
    () =>
      supplierId
        ? {
            list: (signal) => suppliersApi.documents(token, supplierId, signal),
            upload: (role, files) =>
              suppliersApi.uploadDocuments(token, supplierId, role, files),
            download: (id) =>
              suppliersApi.downloadDocument(token, supplierId, id),
            thumbnail: (id) =>
              suppliersApi.downloadDocumentThumbnail(token, supplierId, id),
            setCaption: (id, caption) =>
              suppliersApi.setDocumentCaption(token, supplierId, id, caption),
            remove: (id) => suppliersApi.deleteDocument(token, supplierId, id),
          }
        : null,
    [token, supplierId],
  );
  const isEu = country.trim().toUpperCase() !== "HU";

  useEffect(() => {
    if (!supplierId || !session) return;
    setLoading(true);
    suppliersApi
      .detail(token, supplierId)
      .then((next) => {
        setSupplier(next);
        setName(next.name);
        setTaxNumber(next.taxNumber ?? "");
        setCountry(next.country);
        setEmail(next.email ?? "");
        setPhone(next.phone ?? "");
        setWebsiteUrl(next.websiteUrl ?? "");
        setPaymentDueDays(
          next.paymentDueDays === undefined ? "" : String(next.paymentDueDays),
        );
        setIsSupplier(next.isSupplier);
        setIsService(next.isService);
        setWorksheetPartnerCode(next.worksheetPartnerCode ?? "");
        void suppliersApi
          .units(token, next.id)
          .then((response) => setUnits(response.items))
          .catch(() => setUnitError("A helyszínek nem tölthetők be."));
        setIban(next.iban ?? "");
        setSwiftCode(next.swiftCode ?? "");
        setBankAccountNumber(next.bankAccountNumber ?? "");
        setContactPersonName(next.contactPersonName ?? "");
        setContactPersonPhone(next.contactPersonPhone ?? "");
        setContactPersonEmail(next.contactPersonEmail ?? "");
        setPostalCode(next.postalCode ?? "");
        setCity(next.city ?? "");
        setAddressLine1(next.addressLine1 ?? "");
        setAddressLine2(next.addressLine2 ?? "");
      })
      .catch((cause) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "A beszállító nem tölthető be.",
        );
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supplierId, token]);

  useEffect(() => {
    // Az irányítószám → város lookup egy magyar irányítószám-adatbázisra épül
    // (lásd postal-code.ts), EU-s beszállítónál a négyjegyű szám nem magyar
    // irányítószám, ne írjon ki tévesen magyar településnevet.
    if (isEu) return;
    const zip = postalCode.trim();
    if (!/^\d{4}$/.test(zip)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      postalCodeApi
        .lookup(token, zip, controller.signal)
        .then((result) => {
          // Legjobb-erőfeszítés kényelmi funkció, mint a Vevő űrlapon - nem
          // ír felül egy már kitöltött várost.
          if (result.city && !city.trim()) setCity(result.city);
        })
        .catch(() => {
          // Hiba esetén a Város mező kézzel kitöltendő marad.
        });
    }, 500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postalCode, isEu, token]);

  // A fa felepitese a lapos listabol. Memoizalva, mert minden ujrarajzolasnal
  // ket helyen kell (a lista es a szulo-valaszto), es ugyanazt a sorrendet kell
  // adnia mindkettonek.
  //
  // ES AMIERT ITT ALL, NEM LEJJEBB A HASZNALATA MELLETT: alatta ket korai
  // visszateres van (jogosultsag, toltes). Egy hook azok ALATT feltetelesen
  // futna, es a React a kovetkezo rajzolasnal mas hook-sorrendet latna --
  // ezt a hibat a komponens-teszt ures kepernyokent mutatta, nem uzenetkent.
  const unitRows = useMemo(() => buildSiteTree(units), [units]);
  /**
   * AMIT A SZULO-VALASZTO FELAJANL: csak az AKTIV helyszinek.
   *
   * A dontes acrobote (2026-09-02 21:13), es az indoka nem a valoszinuseg,
   * hanem hogy MELYIK TEVEDES MARAD REJTVE. Ha egy uj, AKTIV alegyseg egy
   * archivalt ag ala kerul, a sajat `isActive` mezoje igaz lesz, tehat a
   * munkalap-valasztoban MEGJELENIK -- vagyis az archivalt ag egy gyereken
   * keresztul csendben visszater a munkaba, hibauzenet nelkul. A forditott
   * tevedes (valaki nem tud archivalt ag ala felvinni) HANGOS: azonnal szol.
   *
   * A LISTA (`unitRows`) SZANDEKOSAN MARAD TELJES: a mar letezo, archivalt
   * helyszinek es a rajtuk allo gyerekek tovabbra is lathatok. A szigor csak
   * azt zarja ki, hogy UJAT tegyunk melle -- a meglevot nem veszi el.
   */
  const parentOptions = useMemo(
    () => unitRows.filter(({ unit }) => unit.isActive),
    [unitRows],
  );

  if (!canManage)
    return (
      <PilotThemeRoot>
        <Alert
          variant="danger"
          title="Nincs jogosultságod partner rögzítéséhez"
          description="A partnerek kezeléséhez partners.manage szükséges."
        />
      </PilotThemeRoot>
    );
  if (loading)
    return (
      <PilotThemeRoot>
        <div aria-label="Beszállító betöltése">
          <Skeleton className="h-96" />
        </div>
      </PilotThemeRoot>
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("A név megadása kötelező.");
      return;
    }
    const dueDaysText = paymentDueDays.trim();
    if (dueDaysText && !/^\d{1,3}$/.test(dueDaysText)) {
      setError("A fizetési határidő 0 és 365 közötti egész szám (nap).");
      return;
    }
    const dueDays = dueDaysText ? Number(dueDaysText) : undefined;
    if (dueDays !== undefined && dueDays > 365) {
      setError("A fizetési határidő 0 és 365 közötti egész szám (nap).");
      return;
    }
    setBusy(true);
    setError(null);
    const payload = {
      name: name.trim(),
      isSupplier,
      isService,
      // Empty stays empty rather than becoming "": the column is unique, so
      // two partners "without a code" would collide on the empty string.
      worksheetPartnerCode: worksheetPartnerCode.trim() || undefined,
      taxNumber: taxNumber.trim() || undefined,
      country: country.trim().toUpperCase(),
      email: email.trim() || undefined,
      phone: phone.trim() || undefined,
      websiteUrl: websiteUrl.trim() || undefined,
      paymentDueDays: dueDays,
      iban: isEu ? iban.trim() || undefined : undefined,
      swiftCode: isEu ? swiftCode.trim() || undefined : undefined,
      bankAccountNumber: isEu
        ? undefined
        : bankAccountNumber.trim() || undefined,
      contactPersonName: contactPersonName.trim() || undefined,
      contactPersonPhone: contactPersonPhone.trim() || undefined,
      contactPersonEmail: contactPersonEmail.trim() || undefined,
      postalCode: postalCode.trim() || undefined,
      city: city.trim() || undefined,
      addressLine1: addressLine1.trim() || undefined,
      addressLine2: addressLine2.trim() || undefined,
    };
    // A KÓD CSAK AKKOR MEGY EL, HA VÁLTOZOTT, és ez nem takarékosság.
    //
    // Egy változatlan mező visszaküldése azt jelenti, hogy MINDEN jövőbeli
    // szigorítás a mező szabályán egyszerre kiterjed a partner ÖSSZES TÖBBI
    // mezőjének szerkesztésére is: a kérés a validáción bukik el, mielőtt
    // bármit elérne, és a szerkesztő nem érti, mert ő a kódhoz nem is nyúlt.
    // Ez nem elméleti: a négy karakteres szabály bevezetésekor (#183) pontosan
    // ez fenyegetett, és csak azért nem történt meg, mert élesben nulla ilyen
    // sor volt. A következő szigorítás nem biztos, hogy ilyen szerencsés.
    //
    // A kihagyott mező a szervernek "változatlan" jelentésű (a DTO-ban
    // opcionális), az üresre törölt viszont `null`, tehát a törlés továbbra is
    // működik.
    const storedCode = supplier?.worksheetPartnerCode ?? null;
    const nextCode = worksheetPartnerCode.trim() || null;
    const codeChanged = nextCode !== storedCode;

    try {
      if (supplier) {
        setSupplier(
          await suppliersApi.update(token, supplier.id, {
            ...payload,
            worksheetPartnerCode: codeChanged ? nextCode : undefined,
            taxNumber: payload.taxNumber ?? null,
            email: payload.email ?? null,
            phone: payload.phone ?? null,
            websiteUrl: payload.websiteUrl ?? null,
            paymentDueDays: payload.paymentDueDays ?? null,
            iban: payload.iban ?? null,
            swiftCode: payload.swiftCode ?? null,
            bankAccountNumber: payload.bankAccountNumber ?? null,
            contactPersonName: payload.contactPersonName ?? null,
            contactPersonPhone: payload.contactPersonPhone ?? null,
            contactPersonEmail: payload.contactPersonEmail ?? null,
            postalCode: payload.postalCode ?? null,
            city: payload.city ?? null,
            addressLine1: payload.addressLine1 ?? null,
            addressLine2: payload.addressLine2 ?? null,
            expectedUpdatedAt: supplier.updatedAt,
          }),
        );
      } else {
        const created = await suppliersApi.create(token, payload);
        router.push(`/partnerek/${created.id}`);
      }
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 409
          ? "A beszállítót időközben módosították, vagy a kód már foglalt. Frissítsd az oldalt."
          : cause instanceof Error
            ? cause.message
            : "A beszállító nem menthető.",
      );
      if (cause instanceof ApiError && cause.status === 409 && supplierId) {
        const fresh = await suppliersApi.detail(token, supplierId);
        setSupplier(fresh);
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * A KET MUVELET EGY HELYEN, mert ugyanaz a vegpont es ugyanaz a
   * hiba-kezeles. A kulonbseg csak a torzsben van, es a hivo mondja meg.
   */
  const applyUnitChange = async (
    unitId: string,
    input: { name?: string; isActive?: boolean },
  ) => {
    if (!supplier) return;
    setUnitError(null);
    setUnitBusy(true);
    try {
      const updated = await suppliersApi.updateUnit(
        token,
        supplier.id,
        unitId,
        input,
      );
      setUnits((current) =>
        current.map((unit) => (unit.id === updated.id ? updated : unit)),
      );
      setEditingUnitId(null);
    } catch (cause) {
      setUnitError(
        cause instanceof Error
          ? cause.message
          : "A helyszín módosítása nem sikerült.",
      );
    } finally {
      setUnitBusy(false);
    }
  };

  /** A unit is added on its own, not with the partner's other fields: it is a
   * separate record, and folding it into the save would mean a half-typed unit
   * could block a name change that has nothing to do with it. */
  const addUnit = async () => {
    if (!supplier) return;
    setUnitError(null);
    try {
      const created = await suppliersApi.createUnit(token, supplier.id, {
        // Ures ertek = a fa legfelso szintje. A mezot NEM kuldjuk ki uresen:
        // a szerver a hianyt jelenti gyokernek, egy ures szoveg viszont
        // ismeretlen szulonek latszana.
        ...(newUnit.parentId ? { parentId: newUnit.parentId } : {}),
        code: newUnit.code.trim().toUpperCase(),
        name: newUnit.name.trim(),
      });
      setUnits((current) => [...current, created]);
      // A SZULO BENT MARAD, a kod es a nev urul: egy fat rendszerint egymas
      // utan tolt fel valaki ugyanazon a szinten, es a legyakoribb muvelet ne
      // keryen ujra ugyanazt a valasztast.
      setNewUnit((current) => ({
        parentId: current.parentId,
        code: "",
        name: "",
      }));
    } catch (cause) {
      setUnitError(
        cause instanceof Error
          ? cause.message
          : "A helyszín felvitele nem sikerült.",
      );
    }
  };

  /**
   * THE VIES ANSWER INTO THE FORM (card 600575a0): empty fields are filled,
   * a field holding another value is offered, never overwritten unasked.
   */
  const viesSetters: Record<ViesFillField, (value: string) => void> = {
    name: setName,
    country: setCountry,
    addressLine1: setAddressLine1,
    postalCode: setPostalCode,
    city: setCity,
  };
  const applyVies = (fields: Partial<Record<ViesFillField, string>>) => {
    for (const [field, value] of Object.entries(fields) as Array<
      [ViesFillField, string]
    >)
      viesSetters[field](value);
  };

  const checkVies = async () => {
    if (!taxNumber.trim() || viesBusy) return;
    setViesBusy(true);
    setViesResult(null);
    setViesConflicts([]);
    try {
      const asked = taxNumber.trim();
      const result = await viesVatApi.check(token, asked);
      // the number was changed while VIES answered: this answer is not its
      if (latestTaxNumber.current.trim() !== asked) return;
      setViesResult(result);
      if (result.valid) {
        const { fill, conflicts } = viesFill(
          { name, country, addressLine1, postalCode, city },
          { name: result.name, address: result.address, taxNumber },
        );
        applyVies(fill);
        setViesConflicts(conflicts);
      }
    } catch (cause) {
      setViesResult({
        message:
          cause instanceof Error
            ? cause.message
            : "A VIES ellenőrzés nem sikerült.",
      });
    } finally {
      setViesBusy(false);
    }
  };

  /**
   * THE NAV ANSWER INTO THE FORM (Balázs, 2026-12-16: the partner form had only VIES, the customer form had the NAV fill):
   * empty fields are filled, a field holding another value is offered, never overwritten unasked; the tax number is written
   * back in the NAV's full form (`12345678-1-42`).
   */
  const checkNav = async () => {
    if (!taxNumber.trim() || navBusy) return;
    setNavBusy(true);
    setNavNotice(null);
    setNavConflicts([]);
    try {
      const asked = taxNumber.trim();
      // the NAV knows the number without its country code
      const result = await navTaxpayerApi.lookup(
        token,
        asked.replace(/^HU\s*/i, ""),
      );
      // the number was changed while the NAV answered: this answer is not its
      if (latestTaxNumber.current.trim() !== asked) return;
      if (!result.valid || !result.data) {
        setNavNotice(
          result.validityUnknown
            ? "A NAV most nem mondta ki, hogy az adószám érvényes-e."
            : "A NAV szerint ez az adószám nem érvényes.",
        );
        return;
      }
      const { fill, conflicts } = navFill(
        { name, addressLine1, postalCode, city },
        { name: result.data.name, address: result.data.address },
      );
      applyVies(fill);
      setNavConflicts(conflicts);
      if (result.data.taxNumber) setTaxNumber(result.data.taxNumber);
      setNavNotice("Cégadatok betöltve a NAV nyilvántartásából.");
    } catch (cause) {
      setNavNotice(
        cause instanceof Error && cause.message
          ? cause.message
          : "A cégadatok nem kérdezhetők le.",
      );
    } finally {
      setNavBusy(false);
    }
  };

  return (
    <PilotThemeRoot bleed>
      <div className="flex min-h-full flex-col">
        <div className={`${PAGE_GUTTER_X} pt-6`}>
          {/*
            Oda vissza, ahonnan a kolléga jött - egy partner adatlapjára a
            munkalap felől is be lehet lépni, és onnan a partner-lista nem
            "vissza", hanem egy harmadik hely. Ha nincs honnan jönni
            (közvetlen cím, újratöltés), a lista a tartalék, ahogy eddig.
          */}
          <PilotBackLink href={backToList.href}>
            {backLinkLabel(backToList, "Partnerek")}
          </PilotBackLink>
          <PageHeader
            eyebrow="Partnerek"
            title={supplier ? supplier.name : "Új felvitele"}
            description="Törzsadatok, bankszámla és kapcsolattartó a beszerzési számlák rögzítéséhez."
            meta={
              supplier ? (
                <PilotBadge variant={supplier.isActive ? "success" : "grey"}>
                  {supplier.isActive ? "Aktív" : "Inaktív"}
                </PilotBadge>
              ) : null
            }
          />
        </div>

        <div className={`flex flex-1 flex-col gap-4 ${PAGE_GUTTER_X} py-6`}>
          {error ? (
            <Alert
              variant="danger"
              title="A művelet nem sikerült"
              description={error}
            />
          ) : null}
          {supplier && canManage ? (
            <PilotPartnerDeleteButton
              token={token}
              partnerId={supplier.id}
              partnerName={supplier.name}
              onDeleted={backToList.goBack}
            />
          ) : null}
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <PilotCard>
              <PilotCardHeader title="Alapadatok" />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <PilotFormField label="Név">
                  <PilotInput
                    aria-label="Név"
                    value={name}
                    onChange={setName}
                  />
                </PilotFormField>
                <PilotFormField label="Ország">
                  <PilotSelect
                    aria-label="Ország"
                    value={country}
                    onChange={setCountry}
                  >
                    {COUNTRY_OPTIONS.map((option) => (
                      <option key={option.code} value={option.code}>
                        {option.label}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotFormField>
                <PilotFormField
                  label="Adószám"
                  help="Az Ország mezőt az adószám alapján automatikusan kitöltjük; szükség esetén felülírható."
                >
                  <div className="flex gap-2">
                    <PilotInput
                      aria-label="Adószám"
                      value={taxNumber}
                      onChange={(value) => {
                        setTaxNumber(value);
                        setViesResult(null);
                        setViesConflicts([]);
                        setNavNotice(null);
                        setNavConflicts([]);
                        const inferred = inferCountryFromTaxNumber(value);
                        if (inferred) setCountry(inferred);
                      }}
                      placeholder={isEu ? "pl. DE123456789" : "12345678-1-42"}
                    />
                    {isEu ? (
                      <PilotButton
                        type="button"
                        variant="secondary"
                        disabled={!taxNumber.trim() || viesBusy}
                        onClick={() => void checkVies()}
                      >
                        {viesBusy ? "Ellenőrzés…" : "VIES ellenőrzés"}
                      </PilotButton>
                    ) : (
                      <PilotButton
                        type="button"
                        variant="secondary"
                        disabled={!taxNumber.trim() || navBusy}
                        onClick={() => void checkNav()}
                      >
                        {navBusy ? "Lekérdezés…" : "Kitöltés a NAV-ból"}
                      </PilotButton>
                    )}
                  </div>
                  {navNotice ? (
                    <p className="mt-1 text-xs text-pilot-grey-600">
                      {navNotice}
                    </p>
                  ) : null}
                  <ViesConflicts
                    source="NAV"
                    conflicts={navConflicts}
                    onApply={(taken) => {
                      applyVies(
                        Object.fromEntries(taken.map((c) => [c.field, c.vies])),
                      );
                      setNavConflicts((all) =>
                        all.filter((c) => !taken.includes(c)),
                      );
                    }}
                  />
                  {viesResult ? (
                    viesResult.valid === undefined ? (
                      <p className="mt-1 text-xs text-amber-600">
                        {viesResult.message}
                      </p>
                    ) : (
                      <div className="mt-1 flex items-center gap-2">
                        <PilotBadge
                          variant={viesResult.valid ? "success" : "danger"}
                        >
                          {viesResult.valid
                            ? "Érvényes EU-s adószám"
                            : "Érvénytelen EU-s adószám"}
                        </PilotBadge>
                        {viesResult.valid &&
                        (viesResult.name || viesResult.address) ? (
                          <span className="text-xs text-pilot-grey-500">
                            {[viesResult.name, viesResult.address]
                              .filter(Boolean)
                              .join(" - ")}
                          </span>
                        ) : null}
                      </div>
                    )
                  ) : null}
                  <ViesMissingDetails
                    taxNumber={taxNumber}
                    result={viesResult}
                  />
                  <ViesConflicts
                    conflicts={viesConflicts}
                    onApply={(taken) => {
                      applyVies(
                        Object.fromEntries(taken.map((c) => [c.field, c.vies])),
                      );
                      setViesConflicts((all) =>
                        all.filter((c) => !taken.includes(c)),
                      );
                    }}
                  />
                </PilotFormField>
                <PilotFormField
                  label="E-mail cím"
                  help={
                    isService
                      ? "Szerviz partnernél ez a számlázási e-mail: a számla erre megy."
                      : undefined
                  }
                >
                  <PilotInput
                    type="email"
                    aria-label="E-mail cím"
                    value={email}
                    onChange={setEmail}
                  />
                </PilotFormField>
                <PilotFormField label="Telefonszám">
                  <PilotInput
                    aria-label="Telefonszám"
                    value={phone}
                    onChange={setPhone}
                  />
                </PilotFormField>
                <PilotFormField label="Weboldal">
                  <PilotInput
                    type="url"
                    aria-label="Weboldal"
                    placeholder="https://"
                    value={websiteUrl}
                    onChange={setWebsiteUrl}
                  />
                </PilotFormField>
                <PilotFormField label="Fizetési határidő (nap)">
                  <PilotInput
                    inputMode="numeric"
                    aria-label="Fizetési határidő (nap)"
                    placeholder="8"
                    value={paymentDueDays}
                    onChange={setPaymentDueDays}
                  />
                </PilotFormField>
              </div>
              <div className="flex flex-wrap gap-4 px-5 pb-5">
                <label className="flex items-center gap-2 text-sm text-pilot-grey-900">
                  <input
                    type="checkbox"
                    checked={isSupplier}
                    onChange={(event) => setIsSupplier(event.target.checked)}
                    className="h-4 w-4 rounded accent-pilot-aqua-600"
                  />
                  Beszállító
                </label>
                <label className="flex items-center gap-2 text-sm text-pilot-grey-900">
                  <input
                    type="checkbox"
                    checked={isService}
                    onChange={(event) => setIsService(event.target.checked)}
                    className="h-4 w-4 rounded accent-pilot-aqua-600"
                  />
                  Szerviz
                </label>
              </div>
              {/* Only shown for a service partner: closing a worksheet requires the
                  abbreviation, and a partner we only buy from never gets a
                  worksheet. Not required, on purpose -- ticking "Szerviz" should
                  not turn into "invent an abbreviation right now". The worksheet
                  picker leaves partners without a code out instead, so the gap
                  costs nothing until somebody wants a sheet. */}
              {isService ? (
                <div className="px-5 pb-5 sm:w-1/2">
                  <PilotFormField
                    label="Partnerkód"
                    help="A partner rövidítése, pontosan négy karakter, betűvel kezdve (például FANK). Munkalap csak akkor írható a partnernek, ha ez ki van töltve."
                  >
                    <PilotInput
                      aria-label="Partnerkód"
                      value={worksheetPartnerCode}
                      onChange={(value) =>
                        setWorksheetPartnerCode(value.toUpperCase().slice(0, 4))
                      }
                      placeholder="FANK"
                    />
                  </PilotFormField>
                </div>
              ) : null}
            </PilotCard>
            {/* Bank details are what we need in order to PAY a partner, so they
                belong to the supplier side. A service partner has none of this,
                and showing the block anyway would read as data somebody forgot to
                fill in. Nothing here was ever required, so hiding it takes no
                validation away. */}
            {/* Only for a partner that already exists: a unit hangs off the
                partner, and until the partner is saved there is nothing to hang it
                on. Only for a service partner, because a unit gives the worksheet
                number its first segment, and a partner we only buy from never
                gets a worksheet. */}
            {supplier && isService ? (
              <PilotCard>
                <PilotCardHeader title="Helyszínek" />
                <div className="px-5 pt-3">
                  <p className="text-xs text-pilot-grey-400">
                    A helyszín kódja a munkalapszám első tagja (például a BIO a
                    BIO-2026-001 számban). Legfeljebb három betű vagy szám, a
                    kettő keverhető is.
                  </p>
                </div>
                {unitError ? (
                  <div className="px-5 pt-3">
                    <Alert
                      variant="danger"
                      title="Hiba"
                      description={unitError}
                    />
                  </div>
                ) : null}
                {unitRows.length ? (
                  <ul className="px-5 py-3 text-sm">
                    {unitRows.map(({ unit, depth }) => (
                      <li
                        key={unit.id}
                        className="flex items-center gap-2 py-1.5"
                        // A behuzas a MELYSEGET mutatja. Stilus helyett szamolt
                        // ertek, mert a fa tetszoleges melysegu lehet, es egy
                        // elore megirt osztalylista a negyedik szinten elfogyna.
                        style={{ paddingLeft: `${depth * 1.25}rem` }}
                      >
                        <span className="rounded bg-pilot-grey-100 px-1.5 py-0.5 font-mono text-xs text-pilot-grey-600">
                          {unit.code}
                        </span>
                        {editingUnitId === unit.id ? (
                          <>
                            <PilotInput
                              aria-label="Helyszín új neve"
                              value={unitDraftName}
                              onChange={setUnitDraftName}
                            />
                            <PilotButton
                              type="button"
                              variant="primary"
                              disabled={unitBusy || !unitDraftName.trim()}
                              onClick={() =>
                                void applyUnitChange(unit.id, {
                                  name: unitDraftName.trim(),
                                })
                              }
                            >
                              Mentés
                            </PilotButton>
                            <PilotButton
                              type="button"
                              variant="ghost"
                              onClick={() => setEditingUnitId(null)}
                            >
                              Mégsem
                            </PilotButton>
                          </>
                        ) : (
                          <>
                            {/* The name keeps an element of its own: beside the code a
                                bare text node merges with it, and a search for the
                                name alone stops matching. */}
                            <span className="flex-1 text-pilot-grey-900">
                              {unit.name}
                            </span>
                            {/* AZ ARCHIVALT SOR NEM TUNIK EL A LISTABOL. A partner
                                adatlapja a TELJES fat mutatja: ha eltunne, a
                                gyerekei szulo nelkul maradnanak a kepernyon, es a
                                felhasznalo nem tudna visszaallitani sem. */}
                            {unit.isActive ? null : (
                              <PilotBadge variant="grey">archivált</PilotBadge>
                            )}
                            <PilotButton
                              type="button"
                              variant="ghost"
                              aria-label={`${unit.name} átnevezése`}
                              onClick={() => {
                                setEditingUnitId(unit.id);
                                setUnitDraftName(unit.name);
                              }}
                            >
                              Átnevezés
                            </PilotButton>
                            {unit.isActive ? (
                              <PilotButton
                                type="button"
                                variant="ghost"
                                aria-label={`${unit.name} archiválása`}
                                onClick={() => setPendingArchive(unit)}
                              >
                                Archiválás
                              </PilotButton>
                            ) : (
                              <PilotButton
                                type="button"
                                variant="ghost"
                                aria-label={`${unit.name} visszaállítása`}
                                disabled={unitBusy}
                                onClick={() =>
                                  void applyUnitChange(unit.id, {
                                    isActive: true,
                                  })
                                }
                              >
                                Visszaállítás
                              </PilotButton>
                            )}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-5 py-4 text-sm text-pilot-grey-400">
                    Ehhez a partnerhez még nincs helyszín.
                  </p>
                )}
                <div className="grid grid-cols-1 gap-4 border-t border-pilot-grey-100 p-5 sm:grid-cols-[12rem_8rem_minmax(0,1fr)_auto]">
                  <PilotFormField label="Hova kerül">
                    {/* A gyoker az ELSO es alapertelmezett valasztas: a mai
                        helyszinek mind ilyenek, es egy uj partnernel is ez a
                        gyakori eset. */}
                    <PilotSelect
                      aria-label="Szülő helyszín"
                      value={newUnit.parentId}
                      onChange={(value) =>
                        setNewUnit((current) => ({
                          ...current,
                          parentId: value,
                        }))
                      }
                    >
                      <option value="">Legfelső szint</option>
                      {parentOptions.map(({ unit, depth }) => (
                        <option key={unit.id} value={unit.id}>
                          {`${" ".repeat(depth * 2)}${unit.code} - ${unit.name}`}
                        </option>
                      ))}
                    </PilotSelect>
                  </PilotFormField>
                  <PilotFormField label="Kód">
                    <PilotInput
                      aria-label="Helyszín kódja"
                      value={newUnit.code}
                      onChange={(value) =>
                        setNewUnit((current) => ({
                          ...current,
                          code: value.toUpperCase().slice(0, 3),
                        }))
                      }
                      placeholder="BIO"
                    />
                  </PilotFormField>
                  <PilotFormField label="Megnevezés">
                    <PilotInput
                      aria-label="Helyszín neve"
                      value={newUnit.name}
                      onChange={(value) =>
                        setNewUnit((current) => ({ ...current, name: value }))
                      }
                      placeholder="Biológiai labor"
                    />
                  </PilotFormField>
                  <div className="flex items-end">
                    <PilotButton
                      type="button"
                      variant="secondary"
                      disabled={!newUnit.code.trim() || !newUnit.name.trim()}
                      onClick={() => void addUnit()}
                    >
                      Hozzáadás
                    </PilotButton>
                  </div>
                </div>
              </PilotCard>
            ) : null}
            {/*
              AZ ARCHIVALAS MEGERositO KERDEST KAP, ES EZT KIMONDOTTAN IRJUK MEG.
              A repo halója (`confirm-usage.component.test.ts`) a torlo-jellegu
              hivasokat a `method: "DELETE"` alapjan ismeri fel; ez PATCH, tehat a
              halo NEM kerdezne szamon, ha kimaradna. Az egyetlen, ami orzi, a
              hozza tartozo allitas ebben a mappaban.

              A kovetkezmeny nem "biztos vagy benne", hanem az, ami tenylegesen
              megszunik: uj munkalapot nem lehet ra nyitni. A visszaut pedig
              LETEZIK, es ki is van irva -- ez az a mezo, ami a fejlesztovel
              feltéteti a kerdest, hogy van-e egyaltalan.
            */}
            <ConfirmDialog
              open={pendingArchive !== null}
              title={
                pendingArchive
                  ? `Archiválod ezt a helyszínt: ${pendingArchive.name}?`
                  : "Archiválod ezt a helyszínt?"
              }
              consequence="Új munkalapot nem lehet rá nyitni, és a választókban nem jelenik meg. A már meglévő munkalapokon ott marad, ahol eddig is volt."
              recovery="Ugyanitt visszaállítható: az archivált sor a listában marad, Visszaállítás gombbal."
              confirmLabel="Helyszín archiválása"
              busy={unitBusy}
              onConfirm={() => {
                const unit = pendingArchive;
                setPendingArchive(null);
                if (unit) void applyUnitChange(unit.id, { isActive: false });
              }}
              onCancel={() => setPendingArchive(null)}
            />
            {isSupplier ? (
              <PilotCard>
                <PilotCardHeader title="Bankszámla" />
                <div className="px-5 pt-3">
                  <p className="text-xs text-pilot-grey-400">
                    {isEu
                      ? "EU-n belüli beszállítónál nemzetközi átutaláshoz IBAN és SWIFT/BIC szükséges."
                      : "Belföldi beszállítónál a hazai formátumú bankszámlaszám."}
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                  {isEu ? (
                    <>
                      <PilotFormField label="IBAN">
                        <PilotInput
                          aria-label="IBAN"
                          value={iban}
                          onChange={setIban}
                          placeholder="DE89 3704 0044 0532 0130 00"
                        />
                      </PilotFormField>
                      <PilotFormField label="SWIFT / BIC kód">
                        <PilotInput
                          aria-label="SWIFT / BIC kód"
                          value={swiftCode}
                          onChange={setSwiftCode}
                          placeholder="pl. COBADEFFXXX"
                        />
                      </PilotFormField>
                    </>
                  ) : (
                    <PilotFormField label="Bankszámlaszám">
                      <PilotInput
                        aria-label="Bankszámlaszám"
                        value={bankAccountNumber}
                        onChange={setBankAccountNumber}
                        placeholder="12345678-12345678-12345678"
                      />
                    </PilotFormField>
                  )}
                </div>
              </PilotCard>
            ) : null}
            <PilotCard>
              <PilotCardHeader title="Cím" />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <PilotFormField label="Irányítószám">
                  <PilotInput
                    aria-label="Irányítószám"
                    value={postalCode}
                    onChange={setPostalCode}
                  />
                </PilotFormField>
                <PilotFormField label="Város">
                  <PilotInput
                    aria-label="Város"
                    value={city}
                    onChange={setCity}
                  />
                </PilotFormField>
                <div className="sm:col-span-2">
                  <PilotFormField label="Utca, házszám">
                    <PilotInput
                      aria-label="Utca, házszám"
                      value={addressLine1}
                      onChange={setAddressLine1}
                    />
                  </PilotFormField>
                </div>
                <div className="sm:col-span-2">
                  <PilotFormField label="Cím kiegészítés">
                    <PilotInput
                      aria-label="Cím kiegészítés"
                      value={addressLine2}
                      onChange={setAddressLine2}
                    />
                  </PilotFormField>
                </div>
              </div>
            </PilotCard>
            <PilotCard>
              <PilotCardHeader title="Ügyintéző" />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <PilotFormField label="Ügyintéző neve">
                    <PilotInput
                      aria-label="Ügyintéző neve"
                      value={contactPersonName}
                      onChange={setContactPersonName}
                    />
                  </PilotFormField>
                </div>
                <PilotFormField label="Ügyintéző telefonszáma">
                  <PilotInput
                    aria-label="Ügyintéző telefonszáma"
                    value={contactPersonPhone}
                    onChange={setContactPersonPhone}
                  />
                </PilotFormField>
                <PilotFormField label="Ügyintéző e-mail címe">
                  <PilotInput
                    type="email"
                    aria-label="Ügyintéző e-mail címe"
                    value={contactPersonEmail}
                    onChange={setContactPersonEmail}
                  />
                </PilotFormField>
              </div>
            </PilotCard>
            {/*
              "VISSZA" A MENTÉS-SORON IS, A TERV SZERINT (2026-09-25,
              barracuda újramérése): a terv a mentés-sorban KÉT gombot ad
              (`PartnerDetailPage`, 1180-1184. sor) -- "Vissza" másodlagos
              és a mentés elsődleges gomb egymás mellett. Eddig csak a
              fejlécben állt "Vissza"; ugyanoda navigál, mint az ottani
              gomb (`backToList.href`).
            */}
            <div className="flex justify-end gap-3 pb-8">
              <Link href={backToList.href}>
                <PilotButton type="button" variant="secondary">
                  {backToList.fromWithinApp ? "Vissza" : "Vissza a listához"}
                </PilotButton>
              </Link>
              <PilotButton type="submit" variant="primary" disabled={busy}>
                {busy
                  ? "Mentés…"
                  : supplier
                    ? "Változások mentése"
                    : // Not "Beszállító létrehozása": the checkboxes above decide
                      // what is being created, and the button must not contradict
                      // them when someone records a service partner.
                      "Partner létrehozása"}
              </PilotButton>
            </div>
          </form>
          {documentsApi && canManage ? (
            <OwnedDocumentsCard
              api={documentsApi}
              roles={SUPPLIER_DOCUMENT_ROLE_OPTIONS}
              canManage={canManage}
              ownerLabel="a partnerről"
              emptyText="Ehhez a partnerhez még nincs szerződés, árlista vagy más dokumentum."
            />
          ) : null}
        </div>
      </div>
    </PilotThemeRoot>
  );
}
