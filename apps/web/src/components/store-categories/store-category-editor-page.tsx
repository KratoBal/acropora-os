"use client";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  Alert,
  ConfirmDialog,
  PageHeader,
  PilotButton,
  PilotCard,
  PilotFileInput,
  PilotFormField,
  PilotInput,
  PilotSelect,
  Skeleton,
  Textarea,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  servedNavigationFeatures,
  STORE_CATEGORY_LIMITS,
  type StoreCategoryAdminDetail,
  type StoreCategoryAdminInput,
  type StoreCategoryAdminNode,
} from "@acropora/types";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { useReturnTo } from "@/components/navigation-history";
import { ApiError } from "@/lib/api/client";
import { homepageContentApi } from "@/lib/api/homepage-content";
import { storeCategoriesApi } from "@/lib/api/store-categories";
import { parentOptions } from "./store-category-tree";

/** The storefront's category path, the one the slug change's 301 leaves from (`storefrontCategoryPath`). */
export function storefrontCategoryAddress(slug: string): string {
  return `/hu/categories/${slug}`;
}

/** Why a category can not be deleted, in words; `null` when it can. The API refuses the same cases (and a projected one). */
export function deleteBlocker(
  category: Pick<StoreCategoryAdminNode, "childCount" | "productCount">,
): string | null {
  if (category.childCount > 0)
    return `${category.childCount} alkategóriája van. Előbb azokat helyezd át vagy töröld, vagy inaktiváld ezt a kategóriát.`;
  if (category.productCount > 0)
    return `${category.productCount} termék van benne. Csak üres kategória törölhető; a termékes kategóriát inaktiváld.`;
  return null;
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span className="font-medium text-dusk-900">{label}</span>
        <span className="block text-xs text-dusk-500">{hint}</span>
      </span>
    </label>
  );
}

/** One category of the store tree (card adf9ee85): new when there is no id, with `?szulo=` as its parent. */
export function StoreCategoryEditorPage({
  categoryId,
}: {
  categoryId?: string;
}) {
  const { session } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const backToList = useReturnTo("/admin/kategoriak");
  const [category, setCategory] = useState<StoreCategoryAdminDetail | null>(
    null,
  );
  const [nodes, setNodes] = useState<StoreCategoryAdminNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [parentId, setParentId] = useState(searchParams.get("szulo") ?? "");
  const [isActive, setIsActive] = useState(true);
  const [showInMenu, setShowInMenu] = useState(true);
  const [showOnHomepage, setShowOnHomepage] = useState(false);
  const [intro, setIntro] = useState("");
  const [descriptionBottom, setDescriptionBottom] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [seoTitle, setSeoTitle] = useState("");
  const [metaDescription, setMetaDescription] = useState("");
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );
  const token = session?.token ?? "";
  /*
    THE IMAGE UPLOAD goes the brand logo's way: the home page editor's image endpoint puts it into the web shop's file storage, so it
    is offered only where that editor is served (the test shop; production answers 404). The address can always be typed in.
  */
  const canUpload = servedNavigationFeatures(session?.navigation).has(
    "homepage-content",
  );
  const [uploading, setUploading] = useState(false);

  const fill = (next: StoreCategoryAdminDetail) => {
    setCategory(next);
    setName(next.name);
    setSlug(next.slug);
    setParentId(next.parentId ?? "");
    setIsActive(next.isActive);
    setShowInMenu(next.showInMenu);
    setShowOnHomepage(next.showOnHomepage);
    setIntro(next.intro ?? "");
    setDescriptionBottom(next.descriptionBottom ?? "");
    setImageUrl(next.imageUrl ?? "");
    setSeoTitle(next.seoTitle ?? "");
    setMetaDescription(next.metaDescription ?? "");
  };
  const load = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [tree, detail] = await Promise.all([
        storeCategoriesApi.tree(token),
        categoryId ? storeCategoriesApi.detail(token, categoryId) : null,
      ]);
      setNodes(tree);
      if (detail) fill(detail);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kategória nem tölthető be.",
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [categoryId, token]);

  const parents = useMemo(
    () => parentOptions(nodes, categoryId ?? null),
    [nodes, categoryId],
  );

  if (!canManage)
    return (
      <Alert
        variant="danger"
        title="Nincs szerkesztési jogosultságod"
        description="A kategóriák módosításához products.manage szükséges."
      />
    );

  const uploadImage = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      setImageUrl((await homepageContentApi.uploadImage(token, file)).url);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A kép feltöltése sikertelen.",
      );
    } finally {
      setUploading(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("A kategória neve kötelező.");
      return;
    }
    setBusy(true);
    setError(null);
    const fields: StoreCategoryAdminInput = {
      name: name.trim(),
      parentId: parentId || null,
      isActive,
      showInMenu,
      showOnHomepage,
      intro: intro || null,
      descriptionBottom: descriptionBottom || null,
      imageUrl: imageUrl.trim() || null,
      seoTitle: seoTitle || null,
      metaDescription: metaDescription || null,
    };
    try {
      if (category) {
        fill(
          await storeCategoriesApi.update(token, category.id, {
            ...fields,
            ...(slug.trim() && slug.trim() !== category.slug
              ? { slug: slug.trim() }
              : {}),
            expectedUpdatedAt: category.updatedAt,
          }),
        );
      } else {
        const created = await storeCategoriesApi.create(token, {
          ...fields,
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
        });
        router.push(`/admin/kategoriak/${created.id}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "A mentés sikertelen.");
      // a newer save in between: show what is stored now, the message says so
      if (cause instanceof ApiError && cause.status === 409 && categoryId)
        await load();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!category) return;
    setConfirmDelete(false);
    setBusy(true);
    setError(null);
    try {
      await storeCategoriesApi.remove(token, category.id);
      router.push("/admin/kategoriak");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "A törlés sikertelen.");
    } finally {
      setBusy(false);
    }
  };

  if (loading)
    return (
      <div aria-label="Kategória betöltése">
        <Skeleton className="h-96" />
      </div>
    );

  const slugChanged = Boolean(
    category && slug.trim() && slug.trim() !== category.slug,
  );
  const blocker = category ? deleteBlocker(category) : null;

  return (
    <div className="space-y-6">
      <div>
        <PilotBackLink href={backToList.href}>
          {backLinkLabel(backToList, "Kategóriák")}
        </PilotBackLink>
        <PageHeader
          title={category ? category.name : "Új kategória"}
          description={
            category
              ? `${category.productCount} termék, ${category.childCount} alkategória.`
              : "A webshop kategóriafájának új eleme."
          }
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
          <h2 className="font-semibold">Alapadatok</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <PilotFormField label="Kategória neve">
              <PilotInput
                aria-label="Kategória neve"
                maxLength={STORE_CATEGORY_LIMITS.name}
                value={name}
                onChange={setName}
              />
            </PilotFormField>
            <PilotFormField label="Szülő kategória">
              <PilotSelect
                aria-label="Szülő kategória"
                value={parentId}
                onChange={setParentId}
              >
                <option value="">Nincs (főkategória)</option>
                {parents.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </PilotSelect>
            </PilotFormField>
            <PilotFormField label="Keresőbarát URL (webcím)">
              <PilotInput
                aria-label="Webcím"
                maxLength={STORE_CATEGORY_LIMITS.slug}
                placeholder={category ? undefined : "Üresen a névből készül"}
                value={slug}
                onChange={setSlug}
              />
            </PilotFormField>
          </div>
          {slugChanged && category ? (
            <p
              className="mt-2 text-sm text-dusk-700"
              data-testid="store-category-redirect-note"
            >
              Mentéskor a régi címről (
              {storefrontCategoryAddress(category.slug)}) 301-es átirányítás
              készül az újra.
            </p>
          ) : null}
          <div className="mt-4 grid gap-3">
            <Toggle
              label="Publikus"
              hint="Kikapcsolva a kategória és az alkategóriái nem látszanak a webshopban. Termékes kategóriánál ez a törlés helyett javasolt."
              checked={isActive}
              onChange={setIsActive}
            />
            <Toggle
              label="Megjelenik a menüben"
              hint="A webshop fejléc-menüje."
              checked={showInMenu}
              onChange={setShowInMenu}
            />
            <Toggle
              label="Nyitólapon oldalt (bal oszlop)"
              hint="A kezdőlap bal oldali kategória-oszlopa."
              checked={showOnHomepage}
              onChange={setShowOnHomepage}
            />
          </div>
        </PilotCard>
        <PilotCard className="p-6">
          <h2 className="font-semibold">Tartalom</h2>
          <p className="mt-1 text-sm text-dusk-500">
            Sima szöveg, a sortörések megmaradnak.
          </p>
          <div className="mt-4 grid gap-4">
            <PilotFormField label="Lista feletti tartalom">
              <Textarea
                aria-label="Lista feletti tartalom"
                className="min-h-24"
                maxLength={STORE_CATEGORY_LIMITS.text}
                value={intro}
                onChange={(event) => setIntro(event.target.value)}
              />
            </PilotFormField>
            <PilotFormField label="Lista alatti tartalom">
              <Textarea
                aria-label="Lista alatti tartalom"
                className="min-h-24"
                maxLength={STORE_CATEGORY_LIMITS.text}
                value={descriptionBottom}
                onChange={(event) => setDescriptionBottom(event.target.value)}
              />
            </PilotFormField>
            <PilotFormField label="Kategória kép (URL)">
              <PilotInput
                type="url"
                aria-label="Kategória kép (URL)"
                maxLength={STORE_CATEGORY_LIMITS.imageUrl}
                value={imageUrl}
                onChange={setImageUrl}
              />
            </PilotFormField>
            <div className="flex flex-wrap items-center gap-4">
              {imageUrl ? (
                <img
                  src={imageUrl}
                  alt="A kategória képe"
                  className="h-20 w-32 rounded bg-white object-contain p-1 ring-1 ring-dusk-200"
                />
              ) : null}
              {canUpload ? (
                <label className="text-sm">
                  <span className="sr-only">Kép feltöltése</span>
                  <PilotFileInput
                    accept="image/png,image/jpeg,image/webp"
                    aria-label="Kép feltöltése"
                    disabled={uploading}
                    onChange={(event) => {
                      void uploadImage(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
              ) : null}
              {uploading ? (
                <span className="text-sm text-dusk-500">Feltöltés…</span>
              ) : canUpload ? (
                <span className="text-xs text-dusk-500">
                  PNG, JPEG vagy WebP, legfeljebb 8 MB.
                </span>
              ) : null}
            </div>
          </div>
        </PilotCard>
        <PilotCard className="p-6">
          <h2 className="font-semibold">Keresőoptimalizálás</h2>
          <div className="mt-4 grid gap-4">
            <PilotFormField label="TITLE (oldalcím)">
              <PilotInput
                aria-label="TITLE (oldalcím)"
                maxLength={STORE_CATEGORY_LIMITS.seoTitle}
                value={seoTitle}
                onChange={setSeoTitle}
              />
            </PilotFormField>
            <PilotFormField label="DESCRIPTION (meta leírás)">
              <Textarea
                aria-label="DESCRIPTION (meta leírás)"
                maxLength={STORE_CATEGORY_LIMITS.metaDescription}
                value={metaDescription}
                onChange={(event) => setMetaDescription(event.target.value)}
              />
            </PilotFormField>
          </div>
        </PilotCard>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {category ? (
            <div className="mr-auto flex flex-wrap items-center gap-3">
              <PilotButton
                variant="danger"
                disabled={busy || blocker !== null}
                title={blocker ?? undefined}
                onClick={() => setConfirmDelete(true)}
              >
                Kategória törlése
              </PilotButton>
              {blocker ? (
                <span
                  className="text-xs text-dusk-500"
                  data-testid="store-category-delete-blocker"
                >
                  {blocker}
                </span>
              ) : null}
            </div>
          ) : null}
          <PilotButton type="submit" disabled={busy}>
            {busy ? "Mentés…" : category ? "Változások mentése" : "Létrehozás"}
          </PilotButton>
        </div>
      </form>
      <ConfirmDialog
        open={confirmDelete}
        title={
          category
            ? `Törlöd ezt a kategóriát: ${category.name}?`
            : "Törlöd ezt a kategóriát?"
        }
        consequence="A kategória és a webcím-története törlődik, a UNAS-leképezése megszűnik. Ha már kint van a webshopban, a törlést a rendszer megtagadja: akkor inaktiváld."
        recovery="Ugyanilyen nevű és webcímű kategória később újra létrehozható."
        confirmLabel="Kategória törlése"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
