"use client";

import {
  Alert,
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import type { CatalogOption, ProductDetail } from "@acropora/types";
import { type FormEvent, useEffect, useState } from "react";

import { ProductDescriptionEditor } from "@/components/products/product-description-editor";
import { productApi } from "@/lib/api/products";

/**
 * A termék üzleti mezőinek szerkesztője: név, rövid és hosszú leírás,
 * kategória, márka és vásárolhatóság.
 *
 * Ezek egy űrlapon vannak, és ez döntés volt: a tulajdonjoguk EGYSZERRE került
 * át a webshoptól, tehát ugyanaz a szabály vonatkozik rájuk. Külön szerkesztők
 * azt sugallnák, hogy külön kérdések, és a következő mezőnél megint el kellene
 * dönteni, hova tartozik.
 *
 * A szerkesztő NEM dönti el, hogy szabad-e írni: azt a szerver mondja meg. Ez a
 * komponens csak akkor jelenik meg, ha a törzsadat gazdája az Acropora OS, de a
 * tiltás attól még a szolgáltatásban áll, nem itt. Egy felület, ami maga őrzi a
 * szabályt, pontosan addig őrzi, amíg valaki meg nem kerüli.
 */
/** Az ures szerkeszto kimenete (`<p></p>`) nem leiras. */
const leirasUres = (html: string) => !html.replace(/<p><\/p>/g, "").trim();

export function ProductBasicsEditor({
  token,
  product,
  canManage,
  onSaved,
}: {
  token: string;
  product: ProductDetail;
  canManage: boolean;
  onSaved: (product: ProductDetail) => void;
}) {
  const [name, setName] = useState(product.name);
  const [description, setDescription] = useState(product.description ?? "");
  /*
    A LEIRAS CSAK AKKOR MEGY A MENTESBE, HA A SZERKESZTOBEN VALTOZOTT. A
    szerkeszto a betoltott HTML-t a teljes profilra normalizalja (a UNAS-bol
    atvett `style`, `div` es tarsai eltunnek), es a szerver is igy tisztit; egy
    csak a nevet modosito mentes ezert nem nyulhat a leirashoz. A rovid es a
    hosszu szoveg kulon jelzi: az egyik javitasa a masikat sem irhatja at.
  */
  const [descriptionEdited, setDescriptionEdited] = useState(false);
  const [descriptionLong, setDescriptionLong] = useState(
    product.descriptionLong ?? "",
  );
  const [descriptionLongEdited, setDescriptionLongEdited] = useState(false);
  const [primaryCategoryId, setPrimaryCategoryId] = useState(
    product.primaryCategory?.id ?? "",
  );
  const [webshopSellable, setWebshopSellable] = useState(
    product.webshopSellable,
  );
  const [categories, setCategories] = useState<CatalogOption[]>([]);
  // A MÁRKA (kártya 94f8e5d0, S2): a márka-lista a szerverről jön, és csak akkor megy a mentésbe, ha a választás változott (a többi mező mentése nem nyúl a márkához).
  const currentBrandId = product.brand?.id ?? "";
  const [brandId, setBrandId] = useState(currentBrandId);
  const [brands, setBrands] = useState<CatalogOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void productApi
      .categoryOptions(token)
      .then((options) => {
        if (active) setCategories(options);
      })
      .catch(() => {
        if (active) setCategories([]);
      });
    void productApi
      .brandOptions(token)
      .then((options) => {
        if (active) setBrands(options);
      })
      .catch(() => {
        if (active) setBrands([]);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    let saved = false;
    setBusy(true);
    setError(null);
    setNotice(null);
    /*
      THE MARKS COME OFF BEFORE THE REQUEST, NOT AFTER THE ANSWER (barracuda, #3750): the two editors stay open while
      the save runs, and what is typed then marks itself again, so the next save sends it. A failed save puts back the
      marks of what it had sent.
    */
    setDescriptionEdited(false);
    setDescriptionLongEdited(false);
    try {
      await productApi.update(token, product.id, {
        name,
        ...(descriptionEdited
          ? { description: leirasUres(description) ? null : description }
          : {}),
        ...(descriptionLongEdited
          ? {
              descriptionLong: leirasUres(descriptionLong)
                ? null
                : descriptionLong,
            }
          : {}),
        primaryCategoryId: primaryCategoryId || null,
        ...(brandId !== currentBrandId ? { brandId: brandId || null } : {}),
        webshopSellable,
      });
      saved = true;

      /**
       * A mentés után VISSZAOLVASSUK a terméket, és azt tesszük ki a
       * képernyőre. Nem a helyi állapotot, és nem is a mentés válaszát: az még
       * abból a tranzakcióból származik, ami írt. Amit itt látunk, az az, amit
       * a szerver bárki másnak is kiadna.
       */
      const fresh = await productApi.detail(token, product.id);
      /*
        THE EDITORS TOO: a picture the save dropped would otherwise stay in the
        editor after "Mentve". What was typed while the save ran is kept.
      */
      setDescription((now) =>
        now === description ? (fresh.description ?? "") : now,
      );
      setDescriptionLong((now) =>
        now === descriptionLong ? (fresh.descriptionLong ?? "") : now,
      );
      onSaved(fresh);
      setNotice(
        "A név, a két leírás, a kategória és a vásárolhatóság a szerverről visszaolvasva látszik.",
      );
    } catch (cause) {
      // after a stored save only the reading back failed: nothing is left to send
      if (!saved) {
        if (descriptionEdited) setDescriptionEdited(true);
        if (descriptionLongEdited) setDescriptionLongEdited(true);
      }
      setError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };

  // A korai kilépés a hookok UTÁN áll, szándékosan: a hookok számának és
  // sorrendjének minden renderben azonosnak kell lennie.
  if (!canManage) return null;

  return (
    <PilotCard>
      <PilotCardHeader title="Alapadatok szerkesztése" />
      <div className="p-5">
        <p className="text-xs text-dusk-500">
          A név, a két leírás és a kategória az Acropora OS tulajdona ezen a
          terméken.
        </p>

        {error ? (
          <Alert
            className="mt-3"
            variant="danger"
            title="A mentés nem sikerült"
            description={error}
          />
        ) : null}
        {notice ? (
          <Alert
            className="mt-3"
            variant="info"
            title="Mentve"
            description={notice}
          />
        ) : null}

        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => void submit(event)}
        >
          <PilotFormField label="Név" htmlFor="product-name">
            <PilotInput
              id="product-name"
              value={name}
              onChange={setName}
              disabled={busy}
            />
          </PilotFormField>
          {/*
          A szöveg azt mondja meg, MI TÖRTÉNIK egy törléssel. A különbség itt
          nagyobb, mint máshol: ezt a terméket a webshop szinkronja kihagyja,
          tehát az eredeti szöveget SEMMI nem hozza vissza. Egy UNAS-gazdájú
          terméknél a következő szinkron helyrerakná; itt nincs ilyen háló.
        */}
          <div className="space-y-3">
            <p className="text-xs text-dusk-500">
              A webshop termékoldalán a két leírás egymás után látszik, elöl a
              rövid; a táblázatok a Műszaki adatok fülre kerülnek. Ha az egyik
              szöveg teljes egészében benne van a másikban, csak a bővebb
              látszik. Az előnézet a kettőt együtt mutatja; ami módosításkor
              eltűnne, az ott sem látszik.{" "}
              {product.origin === "LOCAL"
                ? "A törölt szöveget és formázást nem lehet visszahozni: ez a termék csak az OS-ben él, nincs szinkron, ami visszaírná."
                : "A törölt szöveget és formázást a szinkron nem hozza vissza: ezt a terméket már mi gondozzuk."}
            </p>
            <ProductDescriptionEditor
              token={token}
              product={product}
              short={description}
              long={descriptionLong}
              onShortChange={(html) => {
                setDescription(html);
                setDescriptionEdited(true);
              }}
              onLongChange={(html) => {
                setDescriptionLong(html);
                setDescriptionLongEdited(true);
              }}
            />
          </div>
          {/*
          A felirat szándékosan "elsődleges", nem "kategória": egy termék TÖBB
          kategóriához is tartozhat, és a lista szűrője MINDEGYIK alatt megtalálja
          (mérve: a szűrő a kapcsolat-táblára megy, nem a skalárra). Ez a mező
          csak azt mondja meg, melyik az elsődleges.
        */}
          <PilotFormField
            label="Elsődleges kategória"
            htmlFor="product-primary-category"
            help="A termék több kategóriához is tartozhat; ez azt állítja be, melyik az elsődleges."
          >
            <PilotSelect
              id="product-primary-category"
              value={primaryCategoryId}
              onChange={setPrimaryCategoryId}
              disabled={busy}
            >
              <option value="">Nincs kategória</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </PilotSelect>
          </PilotFormField>
          <PilotFormField
            label="Márka"
            htmlFor="product-brand"
            help="A webshopban a márka gyűjteményébe kerül a termék."
          >
            <PilotSelect
              id="product-brand"
              value={brandId}
              onChange={setBrandId}
              disabled={busy}
            >
              <option value="">Nincs márka</option>
              {brands.map((brand) => (
                <option key={brand.id} value={brand.id}>
                  {brand.label}
                </option>
              ))}
            </PilotSelect>
          </PilotFormField>
          <PilotFormField
            label="Vásárolható"
            htmlFor="product-webshop-sellable"
            help="A termék megvehető-e a saját webshopunkban. Nem azonos az Aktív állapottal: az az archiválásról szól."
          >
            <label className="flex items-center gap-2 text-sm">
              <input
                id="product-webshop-sellable"
                type="checkbox"
                checked={webshopSellable}
                onChange={(event) => setWebshopSellable(event.target.checked)}
                disabled={busy}
              />
              Vásárolható a webshopban
            </label>
          </PilotFormField>
          <PilotButton type="submit" disabled={busy}>
            {busy ? "Mentés…" : "Mentés"}
          </PilotButton>
        </form>
      </div>
    </PilotCard>
  );
}
