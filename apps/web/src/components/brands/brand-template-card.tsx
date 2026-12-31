"use client";
import {
  PilotButton,
  PilotCard,
  PilotFileInput,
  PilotFormField,
  PilotInput,
} from "@acropora/ui";
import {
  BRAND_ACCENT_MIN_CONTRAST,
  BRAND_CATEGORY_IMAGES_MAX,
  BRAND_FACTS_MAX,
  BRAND_GALLERY_MAX,
  BRAND_HERO_FOCUS_DEFAULT,
  BRAND_TAGLINE_MAX,
  brandTemplateErrors,
  contrastWithWhite,
  formatNumber,
  isBrandHexColor,
  splitHeroFocus,
  withHeroFocus,
  type BrandDetail,
  type BrandTemplateInput,
} from "@acropora/types";

/**
 * A MÁRKAOLDAL SABLON SZERKESZTŐJE (kártya 15b5ad54, O2; Picasso terve `exchange/markaoldal/MARKA-TERV.md`). A mezők mind OPCIONÁLISAK: ami üres, azt a webshop nem rajzolja ki. A szabályokat egy helyen
 * mondja ki a `brandTemplateErrors` (`@acropora/types`): a szerver mentéskor ugyanazt a mondatot adja, itt előbb, helyben látszik (a szín kontrasztja gépelés közben). A képek a webshop saját tárhelyére
 * töltődnek (ugyanaz a végpont, mint a logóé), a mező a visszakapott címet kapja.
 */
export interface BrandTemplateForm {
  accentColor: string;
  heroImageUrl: string;
  heroImageMobileUrl: string;
  tagline: string;
  facts: { value: string; label: string }[];
  gallery: { url: string; alt: string }[];
  categoryImages: { handle: string; url: string }[];
  showTileSection: boolean;
}

export const emptyBrandTemplateForm = (): BrandTemplateForm => ({
  accentColor: "",
  heroImageUrl: "",
  heroImageMobileUrl: "",
  tagline: "",
  facts: [],
  gallery: [],
  categoryImages: [],
  showTileSection: true,
});

export const brandTemplateFormOf = (brand: BrandDetail): BrandTemplateForm => ({
  accentColor: brand.accentColor ?? "",
  heroImageUrl: brand.heroImageUrl ?? "",
  heroImageMobileUrl: brand.heroImageMobileUrl ?? "",
  tagline: brand.tagline ?? "",
  facts: (brand.facts ?? []).map((fact) => ({ ...fact })),
  gallery: (brand.gallery ?? []).map((picture) => ({ ...picture })),
  categoryImages: Object.entries(brand.categoryImages ?? {}).map(
    ([handle, url]) => ({ handle, url }),
  ),
  showTileSection: brand.showTileSection !== false,
});

/** The save payload: an emptied field is `null` (the webshop clears it), a list without a filled row is `null` too. */
export function brandTemplateInputOf(
  form: BrandTemplateForm,
): BrandTemplateInput {
  const text = (value: string) => (value.trim() ? value.trim() : null);
  const facts = form.facts
    .map((fact) => ({ value: fact.value.trim(), label: fact.label.trim() }))
    .filter((fact) => fact.value || fact.label);
  const gallery = form.gallery
    .map((picture) => ({ url: picture.url.trim(), alt: picture.alt.trim() }))
    .filter((picture) => picture.url || picture.alt);
  const categoryImages = Object.fromEntries(
    form.categoryImages
      .map((row) => [row.handle.trim(), row.url.trim()] as const)
      .filter(([handle, url]) => handle || url),
  );
  return {
    accentColor: text(form.accentColor),
    heroImageUrl: text(form.heroImageUrl),
    heroImageMobileUrl: text(form.heroImageMobileUrl),
    tagline: text(form.tagline),
    facts: facts.length > 0 ? facts : null,
    gallery: gallery.length > 0 ? gallery : null,
    categoryImages:
      Object.keys(categoryImages).length > 0 ? categoryImages : null,
    showTileSection: form.showTileSection,
  };
}

export function BrandTemplateCard({
  form,
  onChange,
  canUpload,
  uploading,
  onUpload,
}: {
  form: BrandTemplateForm;
  onChange: (next: BrandTemplateForm) => void;
  canUpload: boolean;
  uploading: boolean;
  /** Uploads a picture to the webshop's storage and gives its address; the caller shows a failure. */
  onUpload: (file: File) => Promise<string | null>;
}) {
  const set = (patch: Partial<BrandTemplateForm>) =>
    onChange({ ...form, ...patch });
  const color = form.accentColor.trim();
  const contrast = isBrandHexColor(color) ? contrastWithWhite(color) : null;
  const colorMessage =
    color === ""
      ? null
      : contrast === null
        ? "A szín #rrggbb alakú legyen (például #6b2f8f)."
        : contrast < BRAND_ACCENT_MIN_CONTRAST
          ? `Túl világos: a fehér szöveg ${formatNumber(contrast, 2)}:1 kontrasztot kap, legalább ${BRAND_ACCENT_MIN_CONTRAST}:1 kell.`
          : null;
  // a beírt fókusz a cím végén áll (`#fokusz-70`); az alapérték (50) és a jelző nélküli cím ugyanazt jelenti: üres mező
  const heroFocus = splitHeroFocus(form.heroImageUrl).focus;
  const heroFocusText =
    typeof heroFocus === "number" && heroFocus !== BRAND_HERO_FOCUS_DEFAULT
      ? String(heroFocus)
      : "";
  const upload = (apply: (url: string) => void) => async (file?: File) => {
    if (!file) return;
    const url = await onUpload(file);
    if (url) apply(url);
  };
  const uploadButton = (label: string, apply: (url: string) => void) =>
    canUpload ? (
      <PilotFileInput
        accept="image/png,image/jpeg,image/webp"
        aria-label={label}
        disabled={uploading}
        onChange={(event) => {
          void upload(apply)(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
    ) : null;
  const problems = brandTemplateErrors(brandTemplateInputOf(form));

  return (
    <div data-testid="brand-template-card">
      <PilotCard className="p-6">
        <h2 className="font-semibold">Márkaoldal sablon</h2>
        <p className="mt-1 text-sm text-dusk-500">
          Minden mező elhagyható: ami üres, azt a webshop nem rajzolja ki, és ha
          az egész üres, a márka oldala a régi marad. A képek a webshop saját
          tárhelyére kerülnek; gyártói képet csak engedéllyel töltsünk fel.
        </p>
        <div className="mt-4 grid gap-4">
          <PilotFormField label="A márka színe">
            <div className="flex flex-wrap items-center gap-3">
              <PilotInput
                aria-label="A márka színe"
                maxLength={7}
                placeholder="#6b2f8f"
                value={form.accentColor}
                onChange={(value) => set({ accentColor: value })}
              />
              {contrast !== null && contrast >= BRAND_ACCENT_MIN_CONTRAST ? (
                <span
                  className="inline-flex h-8 items-center rounded px-3 text-sm text-white"
                  style={{ backgroundColor: color }}
                  data-testid="brand-color-preview"
                >
                  Fehér szöveg ezen ({formatNumber(contrast, 1)}:1)
                </span>
              ) : null}
            </div>
            {colorMessage ? (
              <p
                className="mt-1 text-sm text-red-700"
                data-testid="brand-color-error"
              >
                {colorMessage}
              </p>
            ) : null}
            <p className="mt-1 text-xs text-dusk-500">
              Csak a logó-chipen, a tények sávjának csíkján és a „Kérdezz
              tőlünk” sáv halvány hátterén jelenik meg; a gomb narancs marad.
            </p>
          </PilotFormField>
          <PilotFormField label="Rövid mondat a márkáról (hero)">
            <PilotInput
              aria-label="Rövid mondat a márkáról"
              maxLength={BRAND_TAGLINE_MAX}
              value={form.tagline}
              onChange={(value) => set({ tagline: value })}
            />
          </PilotFormField>
          <PilotFormField label="Hero kép (asztali)">
            <div className="grid gap-2">
              <PilotInput
                aria-label="Hero kép címe"
                placeholder="üres: egyszínű hero"
                value={form.heroImageUrl}
                onChange={(value) => set({ heroImageUrl: value })}
              />
              {/* a cserélt kép megtartja a beállított fókuszt: a gyártó új bannerének kompozíciója ritkán tér el, és a jelző nélkül a középre vágás térne vissza */}
              {uploadButton("Hero kép feltöltése", (url) =>
                set({
                  heroImageUrl: withHeroFocus(
                    url,
                    splitHeroFocus(form.heroImageUrl).focus ?? null,
                  ),
                }),
              )}
              <div className="grid gap-1">
                <label
                  htmlFor="hero-fokusz"
                  className="text-sm font-medium text-dusk-700"
                >
                  Hero fókusz (vízszintes, 0-100)
                </label>
                <PilotInput
                  id="hero-fokusz"
                  aria-label="Hero fókusz"
                  inputMode="numeric"
                  placeholder={`${BRAND_HERO_FOCUS_DEFAULT} (közép)`}
                  value={heroFocusText}
                  onChange={(value) =>
                    set({
                      heroImageUrl: withHeroFocus(
                        form.heroImageUrl,
                        value.trim() === "" || !/^\d{1,3}$/.test(value.trim())
                          ? null
                          : Number(value.trim()),
                      ),
                    })
                  }
                />
                <p className="text-xs text-dusk-500">
                  Azt állítja, a kép melyik részét hagyja meg a hero, ha
                  vízszintesen le kell vágnia (0: a kép bal széle, 50: közép,
                  100: jobb széle). Csak ott hat, ahol a kép szélesebb arányú a
                  keretnél: telefonon és keskeny ablaknál, ha nincs külön
                  telefonos kép. Az asztali nézeten a 16:9-es gyártói banner a
                  keret szélességéhez illeszkedik, ott vízszintesen nincs mit
                  levágni, ezért a fókusz nem mozdít semmit. Ha van külön
                  telefonos kép, azt a fókusz nem mozdítja, így 16:9-es
                  bannernél gyakorlatilag nincs hatása. A beállítás a kép
                  címének végére kerül (#fokusz-70), a kép fájlja érintetlen.
                </p>
              </div>
            </div>
          </PilotFormField>
          <PilotFormField label="Hero kép (telefon, álló vágás)">
            <div className="grid gap-2">
              <PilotInput
                aria-label="Hero kép címe telefonra"
                placeholder="üres: az asztali kép"
                value={form.heroImageMobileUrl}
                onChange={(value) => set({ heroImageMobileUrl: value })}
              />
              {uploadButton("Telefonos hero kép feltöltése", (url) =>
                set({ heroImageMobileUrl: url }),
              )}
            </div>
          </PilotFormField>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">
              Tények (legfeljebb {BRAND_FACTS_MAX}; üres: nincs sáv)
            </legend>
            {form.facts.map((fact, index) => (
              <div className="flex flex-wrap gap-2" key={index}>
                <PilotInput
                  aria-label={`Tény ${index + 1} értéke`}
                  maxLength={40}
                  placeholder="2000"
                  value={fact.value}
                  onChange={(value) =>
                    set({
                      facts: form.facts.map((f, i) =>
                        i === index ? { ...f, value } : f,
                      ),
                    })
                  }
                />
                <PilotInput
                  aria-label={`Tény ${index + 1} címkéje`}
                  maxLength={60}
                  placeholder="alapítva"
                  value={fact.label}
                  onChange={(label) =>
                    set({
                      facts: form.facts.map((f, i) =>
                        i === index ? { ...f, label } : f,
                      ),
                    })
                  }
                />
                <PilotButton
                  variant="secondary"
                  onClick={() =>
                    set({ facts: form.facts.filter((_, i) => i !== index) })
                  }
                >
                  {`Tény ${index + 1} törlése`}
                </PilotButton>
              </div>
            ))}
            {form.facts.length < BRAND_FACTS_MAX ? (
              <div>
                <PilotButton
                  variant="secondary"
                  onClick={() =>
                    set({ facts: [...form.facts, { value: "", label: "" }] })
                  }
                >
                  Tény hozzáadása
                </PilotButton>
              </div>
            ) : null}
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">
              Galéria (legfeljebb {BRAND_GALLERY_MAX} kép, mindegyikhez alt
              szöveg)
            </legend>
            {form.gallery.map((picture, index) => (
              <div
                className="grid gap-2 rounded border border-dusk-200 p-3"
                key={index}
              >
                <PilotInput
                  aria-label={`Galéria ${index + 1}. kép címe`}
                  value={picture.url}
                  onChange={(url) =>
                    set({
                      gallery: form.gallery.map((p, i) =>
                        i === index ? { ...p, url } : p,
                      ),
                    })
                  }
                />
                {uploadButton(`Galéria ${index + 1}. kép feltöltése`, (url) =>
                  set({
                    gallery: form.gallery.map((p, i) =>
                      i === index ? { ...p, url } : p,
                    ),
                  }),
                )}
                <PilotInput
                  aria-label={`Galéria ${index + 1}. kép alt szövege`}
                  maxLength={200}
                  placeholder="mit mutat a kép"
                  value={picture.alt}
                  onChange={(alt) =>
                    set({
                      gallery: form.gallery.map((p, i) =>
                        i === index ? { ...p, alt } : p,
                      ),
                    })
                  }
                />
                <div>
                  <PilotButton
                    variant="secondary"
                    onClick={() =>
                      set({
                        gallery: form.gallery.filter((_, i) => i !== index),
                      })
                    }
                  >
                    {`Galéria ${index + 1}. kép törlése`}
                  </PilotButton>
                </div>
              </div>
            ))}
            {form.gallery.length < BRAND_GALLERY_MAX ? (
              <div>
                <PilotButton
                  variant="secondary"
                  onClick={() =>
                    set({ gallery: [...form.gallery, { url: "", alt: "" }] })
                  }
                >
                  Kép hozzáadása a galériához
                </PilotButton>
              </div>
            ) : null}
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">
              Kategória-képek (a kategória-csempékhez; üres: az első termék
              fotója)
            </legend>
            {form.categoryImages.map((row, index) => (
              <div className="flex flex-wrap gap-2" key={index}>
                <PilotInput
                  aria-label={`Kategória ${index + 1} azonosítója (handle)`}
                  placeholder="tengeri-so"
                  value={row.handle}
                  onChange={(handle) =>
                    set({
                      categoryImages: form.categoryImages.map((r, i) =>
                        i === index ? { ...r, handle } : r,
                      ),
                    })
                  }
                />
                <PilotInput
                  aria-label={`Kategória ${index + 1} képének címe`}
                  value={row.url}
                  onChange={(url) =>
                    set({
                      categoryImages: form.categoryImages.map((r, i) =>
                        i === index ? { ...r, url } : r,
                      ),
                    })
                  }
                />
                {uploadButton(
                  `Kategória ${index + 1} képének feltöltése`,
                  (url) =>
                    set({
                      categoryImages: form.categoryImages.map((r, i) =>
                        i === index ? { ...r, url } : r,
                      ),
                    }),
                )}
                <PilotButton
                  variant="secondary"
                  onClick={() =>
                    set({
                      categoryImages: form.categoryImages.filter(
                        (_, i) => i !== index,
                      ),
                    })
                  }
                >
                  {`Kategória ${index + 1} törlése`}
                </PilotButton>
              </div>
            ))}
            {form.categoryImages.length < BRAND_CATEGORY_IMAGES_MAX ? (
              <div>
                <PilotButton
                  variant="secondary"
                  onClick={() =>
                    set({
                      categoryImages: [
                        ...form.categoryImages,
                        { handle: "", url: "" },
                      ],
                    })
                  }
                >
                  Kategória-kép hozzáadása
                </PilotButton>
              </div>
            ) : null}
          </fieldset>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.showTileSection}
              onChange={(event) =>
                set({ showTileSection: event.target.checked })
              }
            />
            A kategória-csempék szakasz látszik az oldalon
          </label>
          {problems.length > 0 ? (
            <ul
              className="list-disc pl-5 text-sm text-red-700"
              data-testid="brand-template-errors"
            >
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </PilotCard>
    </div>
  );
}
