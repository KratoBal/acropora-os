"use client";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  Alert,
  ConfirmDialog,
  PageHeader,
  Skeleton,
  Textarea,
  PilotCard,
  PilotFileInput,
  PilotFormField,
  PilotInput,
  PilotSelect,
  PilotBadge,
  PilotButton,
} from "@acropora/ui";
import {
  brandTemplateErrors,
  hasPermission,
  PERMISSIONS,
  servedNavigationFeatures,
  type BrandDetail,
} from "@acropora/types";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { ApiError } from "@/lib/api/client";
import { brandsApi } from "@/lib/api/brands";
import { homepageContentApi } from "@/lib/api/homepage-content";
import { BrandShopPageStatus } from "./brand-shop-page-status";
import {
  BrandTemplateCard,
  brandTemplateFormOf,
  brandTemplateInputOf,
  emptyBrandTemplateForm,
} from "./brand-template-card";

/** The alias source in words: the stored values are `MANUAL` and `UNAS`, any other value shows as it is. */
/**
 * The webshop reads a light (white) logo from the END of its address: `#logo-vilagos` makes the brand page put it on a chip in the brand's colour. The flag is part of
 * the stored address, so a re-upload or a retyped address silently drops it (the white logo is then invisible on the white chip).
 */
const LIGHT_LOGO_FLAG = "#logo-vilagos";

export function lightLogoHint(
  savedLogoUrl: string | null | undefined,
  logoUrl: string,
): string | null {
  if (logoUrl.endsWith(LIGHT_LOGO_FLAG)) {
    return `A cím végén álló ${LIGHT_LOGO_FLAG} jelzi a webshopnak, hogy a logó világos (fehér): a márkaoldalon a márka színén áll. Logócsere után a jelzőt vissza kell tenni a cím végére.`;
  }
  if (savedLogoUrl?.endsWith(LIGHT_LOGO_FLAG)) {
    return `A mentett logó világos jelzővel (${LIGHT_LOGO_FLAG}) állt, a cím végéről ez elveszett. Ha az új logó is világos (fehér), tedd vissza, különben a márkaoldalon láthatatlan lesz.`;
  }
  return null;
}

export function aliasSourceLabel(source: string): string {
  return source === "MANUAL" ? "Kézi" : source;
}

export function BrandEditorPage({ brandId }: { brandId?: string }) {
  const { session } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const backToList = useReturnTo("/admin/brands");
  const [brand, setBrand] = useState<BrandDetail | null>(null);
  const [loading, setLoading] = useState(Boolean(brandId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [pendingAlias, setPendingAlias] = useState<{
    id: string;
    alias: string;
  } | null>(null);
  const [name, setName] = useState(searchParams.get("name") ?? "");
  const [description, setDescription] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const logoHint = lightLogoHint(brand?.logoUrl, logoUrl);
  const [seoTitle, setSeoTitle] = useState("");
  const [metaDescription, setMetaDescription] = useState("");
  const [intro, setIntro] = useState("");
  const [merchantBrandName, setMerchantBrandName] = useState("");
  const [template, setTemplate] = useState(emptyBrandTemplateForm());
  const [alias, setAlias] = useState(searchParams.get("sourceName") ?? "");
  const [aliasSource, setAliasSource] = useState(
    searchParams.get("source") ?? "MANUAL",
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );
  const token = session?.token ?? "";
  /*
    THE LOGO UPLOAD (kezdolap-marka-sav, 2026-10-27) goes to the web shop's file
    storage through the home page editor's image endpoint, so it is offered only
    where that editor is served (the test shop; production answers 404). The
    answer is an address, written into the URL field; the save stores it.
  */
  const canUpload = servedNavigationFeatures(session?.navigation).has(
    "homepage-content",
  );
  const [uploading, setUploading] = useState(false);
  const uploadLogo = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      setLogoUrl((await homepageContentApi.uploadImage(token, file)).url);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A logó feltöltése sikertelen.",
      );
    } finally {
      setUploading(false);
    }
  };
  /** A sablon képe is a webshop tárhelyére megy (ugyanaz a végpont, mint a logóé); a hibát a lap hibasora mondja. */
  const uploadTemplateImage = async (file: File): Promise<string | null> => {
    setUploading(true);
    setError(null);
    try {
      return (await homepageContentApi.uploadImage(token, file)).url;
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kép feltöltése sikertelen.",
      );
      return null;
    } finally {
      setUploading(false);
    }
  };
  const load = async () => {
    if (!brandId || !session) return;
    setLoading(true);
    try {
      const next = await brandsApi.detail(token, brandId);
      setBrand(next);
      setName(next.name);
      setDescription(next.description ?? "");
      setWebsiteUrl(next.websiteUrl ?? "");
      setLogoUrl(next.logoUrl ?? "");
      setSeoTitle(next.seoTitle ?? "");
      setMetaDescription(next.metaDescription ?? "");
      setIntro(next.intro ?? "");
      setMerchantBrandName(next.merchantBrandName ?? "");
      setTemplate(brandTemplateFormOf(next));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A márka nem tölthető be.",
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [brandId, token]);
  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs szerkesztési jogosultságod"
        description="A márkaadatok módosításához products.manage szükséges."
      />
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("A kanonikus név kötelező.");
      return;
    }
    // the template's rules are said here, before the request (the card lists them all; the server says the same sentences)
    const templateProblems = brand
      ? brandTemplateErrors(brandTemplateInputOf(template))
      : [];
    if (templateProblems.length > 0) {
      setError(`A márkaoldal sablonja nem menthető: ${templateProblems[0]}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (brand)
        setBrand(
          await brandsApi.update(token, brand.id, {
            name,
            description: description || null,
            websiteUrl: websiteUrl || null,
            logoUrl: logoUrl || null,
            seoTitle: seoTitle || null,
            metaDescription: metaDescription || null,
            intro: intro || null,
            merchantBrandName: merchantBrandName || null,
            ...brandTemplateInputOf(template),
            expectedUpdatedAt: brand.updatedAt,
          }),
        );
      else {
        const created = await brandsApi.create(token, {
          name,
          description: description || undefined,
          websiteUrl: websiteUrl || undefined,
          logoUrl: logoUrl || undefined,
          aliases: alias.trim() ? [{ alias, source: aliasSource }] : [],
        });
        const returnTo = searchParams.get("returnTo");
        router.push(
          returnTo
            ? `${returnTo}${returnTo.includes("?") ? "&" : "?"}brandCreated=${created.id}`
            : `/admin/brands/${created.id}`,
        );
      }
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 409
          ? "A név vagy alias már használatban van, illetve az adat időközben megváltozott."
          : cause instanceof Error
            ? cause.message
            : "A mentés sikertelen.",
      );
      if (cause instanceof ApiError && cause.status === 409 && brandId)
        await load();
    } finally {
      setBusy(false);
    }
  };
  const addAlias = async () => {
    if (!brand || !alias.trim()) return;
    setBusy(true);
    try {
      setBrand(
        await brandsApi.addAlias(token, brand.id, {
          alias,
          source: aliasSource,
        }),
      );
      setAlias("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az alias nem menthető.",
      );
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    if (!brand) return;
    setBusy(true);
    try {
      setBrand(
        brand.isActive
          ? await brandsApi.archive(token, brand.id)
          : await brandsApi.restore(token, brand.id),
      );
      setConfirmArchive(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Az állapot nem módosítható.",
      );
    } finally {
      setBusy(false);
    }
  };
  if (loading)
    return (
      <div aria-label="Márka betöltése">
        <Skeleton className="h-96" />
      </div>
    );
  return (
    <div className="space-y-6">
      <div>
        <PilotBackLink href={backToList.href}>
          {backLinkLabel(backToList, "Márkák")}
        </PilotBackLink>
        <PageHeader
          title={brand ? brand.name : "Új márka"}
          description="Kanonikus identitás, megjelenés, aliasok és forráskapcsolatok."
        />
      </div>
      {error ? (
        <Alert
          variant="danger"
          title="A művelet nem sikerült"
          description={error}
        />
      ) : null}
      <form className="space-y-6" onSubmit={submit}>
        <PilotCard className="p-6">
          <h2 className="font-semibold">Identitás</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <PilotFormField label="Kanonikus név">
              <PilotInput
                aria-label="Kanonikus név"
                value={name}
                onChange={setName}
              />
            </PilotFormField>
            <PilotFormField label="Slug">
              <PilotInput
                disabled
                value={brand?.slug ?? "Mentéskor generálódik"}
              />
            </PilotFormField>
          </div>
          {brand ? (
            <div className="mt-4 flex items-center gap-2">
              <PilotBadge variant={brand.isActive ? "success" : "grey"}>
                {brand.isActive ? "Aktív" : "Archivált"}
              </PilotBadge>
              <span className="text-xs text-dusk-500">
                Normalizált kulcs: {brand.normalizedName}
              </span>
            </div>
          ) : null}
        </PilotCard>
        <PilotCard className="p-6">
          <h2 className="font-semibold">Megjelenés</h2>
          <div className="mt-4 grid gap-4">
            <PilotFormField label="Leírás">
              <Textarea
                aria-label="Leírás"
                className="min-h-24"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </PilotFormField>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <PilotFormField label="Weboldal URL">
                <PilotInput
                  type="url"
                  value={websiteUrl}
                  onChange={setWebsiteUrl}
                />
              </PilotFormField>
              <PilotFormField label="Logó URL">
                <PilotInput type="url" value={logoUrl} onChange={setLogoUrl} />
              </PilotFormField>
            </div>
            {logoHint ? (
              <p
                className="text-xs text-dusk-500"
                data-testid="brand-logo-hint"
              >
                {logoHint}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-4">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="A márka logója"
                  className="h-12 w-32 rounded bg-white object-contain p-1 ring-1 ring-dusk-200"
                />
              ) : null}
              {canUpload ? (
                <label className="text-sm">
                  <span className="sr-only">Logó feltöltése</span>
                  <PilotFileInput
                    accept="image/png,image/jpeg,image/webp"
                    aria-label="Logó feltöltése"
                    disabled={uploading}
                    onChange={(event) => {
                      void uploadLogo(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
              ) : null}
              {uploading ? (
                <span className="text-sm text-dusk-500">Feltöltés…</span>
              ) : canUpload ? (
                <span className="text-xs text-dusk-500">
                  PNG, JPEG vagy WebP, legfeljebb 8 MB. A kezdőlap logósávja
                  fekete-fehéren mutatja, egér alatt színesen.
                </span>
              ) : null}
            </div>
          </div>
        </PilotCard>
        {brand ? (
          <PilotCard className="p-6">
            <h2 className="font-semibold">Márkaoldal a webshopban</h2>
            <p className="mt-1 text-sm text-dusk-500">
              Üresen hagyva a webshop a márka nevét és leírását használja. A
              bevezető szöveg és a logó akkor jelenik meg az oldalon, ha lent, a
              Márkaoldal sablonban legalább egy mező ki van töltve.
            </p>
            <BrandShopPageStatus brand={brand} token={token} />
            <div className="mt-4 grid gap-4">
              <PilotFormField label="Oldalcím (SEO)">
                <PilotInput
                  aria-label="Oldalcím (SEO)"
                  maxLength={120}
                  value={seoTitle}
                  onChange={setSeoTitle}
                />
              </PilotFormField>
              <PilotFormField label="Meta leírás">
                <Textarea
                  aria-label="Meta leírás"
                  maxLength={320}
                  value={metaDescription}
                  onChange={(event) => setMetaDescription(event.target.value)}
                />
              </PilotFormField>
              <PilotFormField label="Bevezető szöveg">
                <Textarea
                  aria-label="Bevezető szöveg"
                  className="min-h-24"
                  value={intro}
                  onChange={(event) => setIntro(event.target.value)}
                />
              </PilotFormField>
              <PilotFormField label="Márkanév a Merchant feedben">
                <PilotInput
                  aria-label="Márkanév a Merchant feedben"
                  maxLength={120}
                  placeholder={name}
                  value={merchantBrandName}
                  onChange={setMerchantBrandName}
                />
              </PilotFormField>
            </div>
          </PilotCard>
        ) : null}
        {brand ? (
          <BrandTemplateCard
            form={template}
            onChange={setTemplate}
            canUpload={canUpload}
            uploading={uploading}
            onUpload={uploadTemplateImage}
          />
        ) : null}
        {/*
          A MENTÉS HATÓKÖRE EGY MONDATBAN (picasso leltár 3.23, 2026-11-26): a gomb a lap közepén áll, alatta még az Aliasok, a Használat
          és az Audit; nem derült ki, hogy azokra is vonatkozik-e. Nem: az alias a saját gombjával azonnal felkerül, az archiválás külön
          művelet.
        */}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {brand ? (
            <p
              className="mr-auto text-sm text-pilot-grey-500"
              data-testid="brand-save-scope"
            >
              A Változások mentése a fenti adatokat menti. Az aliasok a saját
              gombjukkal azonnal felkerülnek, az archiválás külön művelet.
            </p>
          ) : null}
          <PilotButton type="submit" disabled={busy}>
            {busy ? "Mentés…" : "Változások mentése"}
          </PilotButton>
        </div>
      </form>
      {brand ? (
        <>
          <PilotCard className="p-6">
            <h2 className="font-semibold">Aliasok</h2>
            {/* a gomb nem törhet két sorra (leltár 3.23): a választó keskeny, a gomb nem zsugorodik; telefonon egymás alatt */}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <PilotInput
                aria-label="Új alias"
                value={alias}
                onChange={setAlias}
                placeholder="Forrásnév"
              />
              <PilotSelect
                aria-label="Alias forrása"
                className="sm:w-40 sm:shrink-0"
                value={aliasSource}
                onChange={setAliasSource}
              >
                <option value="MANUAL">{aliasSourceLabel("MANUAL")}</option>
                <option value="UNAS">{aliasSourceLabel("UNAS")}</option>
              </PilotSelect>
              <div className="shrink-0 whitespace-nowrap">
                <PilotButton
                  disabled={busy || !alias.trim()}
                  onClick={() => void addAlias()}
                >
                  Alias hozzáadása
                </PilotButton>
              </div>
            </div>
            <div className="mt-4 space-y-2">
              {brand.aliases.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded-lg border p-3"
                >
                  <div>
                    <strong>{item.alias}</strong>{" "}
                    <PilotBadge>{aliasSourceLabel(item.source)}</PilotBadge>
                  </div>
                  <PilotButton
                    variant="ghost"
                    size="action"
                    onClick={() =>
                      setPendingAlias({ id: item.id, alias: item.alias })
                    }
                  >
                    Eltávolítás
                  </PilotButton>
                </div>
              ))}
            </div>
          </PilotCard>
          <PilotCard className="p-6">
            <h2 className="font-semibold">Használat és források</h2>
            <p className="mt-2 text-sm">
              {brand.usage.productCount} termék ·{" "}
              {brand.usage.reviewReferenceCount} review hivatkozás
            </p>
            <div className="mt-3">
              {brand.externalMappings.map((mapping) => (
                <PilotBadge key={mapping.id}>
                  {mapping.system}: {mapping.externalId}
                </PilotBadge>
              ))}
            </div>
          </PilotCard>
          <PilotCard className="p-6">
            <h2 className="font-semibold">Audit</h2>
            <p className="mt-2 text-sm text-dusk-500">
              Létrehozva: {new Date(brand.createdAt).toLocaleString("hu-HU")} ·
              Frissítve: {new Date(brand.updatedAt).toLocaleString("hu-HU")}
              {brand.archivedAt
                ? ` · Archiválva: ${new Date(brand.archivedAt).toLocaleString("hu-HU")}`
                : ""}
            </p>
            <div className="mt-4">
              <PilotButton
                variant={brand.isActive ? "danger" : "secondary"}
                onClick={() =>
                  brand.isActive ? setConfirmArchive(true) : void archive()
                }
              >
                {brand.isActive ? "Archiválás" : "Visszaállítás"}
              </PilotButton>
            </div>
          </PilotCard>
        </>
      ) : null}
      {confirmArchive ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="archive-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-dusk-950/40 p-4"
        >
          <PilotCard className="max-w-lg p-6">
            <h2 id="archive-title" className="font-semibold">
              Márka archiválása
            </h2>
            <p className="mt-2 text-sm">
              A márkát {brand?.usage.productCount ?? 0} termék használja. A
              meglévő termékkapcsolatok és importelőzmények megmaradnak, de
              automatikus új hozzárendelés nem történhet.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <PilotButton
                variant="secondary"
                onClick={() => setConfirmArchive(false)}
              >
                Mégse
              </PilotButton>
              <PilotButton
                variant="danger"
                disabled={busy}
                onClick={() => void archive()}
              >
                Archiválás megerősítése
              </PilotButton>
            </div>
          </PilotCard>
        </div>
      ) : null}

      {/*
        Az alias eltávolítása nem látszik súlyosnak, de a következménye
        pontosan megnevezhető: a jövőbeli import nem ismeri fel többé ezen a
        néven a márkát. A szöveg ezt mondja meg, nem azt, hogy „biztos vagy
        benne".
      */}
      <ConfirmDialog
        open={pendingAlias !== null}
        title={
          pendingAlias
            ? `Eltávolítod ezt az aliast: ${pendingAlias.alias}?`
            : "Eltávolítod ezt az aliast?"
        }
        consequence="A behozott adatokban ez a névalak többé nem kapcsolódik ehhez a márkához: a következő import ismeretlen márkaként hozza fel."
        recovery="Ugyanez az alias később kézzel újra felvehető ezen az oldalon."
        confirmLabel="Alias eltávolítása"
        onConfirm={() => {
          if (!brand || !pendingAlias) return;
          const aliasId = pendingAlias.id;
          setPendingAlias(null);
          void brandsApi
            .removeAlias(token, brand.id, aliasId)
            .then(setBrand)
            .catch((cause) =>
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Az alias nem törölhető.",
              ),
            );
        }}
        onCancel={() => setPendingAlias(null)}
      />
    </div>
  );
}
