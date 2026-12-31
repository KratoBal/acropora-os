"use client";

import { Alert, PageHeader, PAGE_GUTTER_X } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  POS_MANUAL_VAT_RATES,
  type ProductCreateInput,
} from "@acropora/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import {
  PilotBackLink,
  backLinkLabel,
} from "@/components/pilot/pilot-back-link";
import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
  PilotFormField,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { useReturnTo } from "@/components/navigation-history";
import { ApiError } from "@/lib/api/client";
import { productApi } from "@/lib/api/products";

/**
 * AZ OS "ÚJ TERMÉK" ŰRLAPJA (Balázs, 2026-12-12 12:27 UTC, Acropora OS szál: "Nem kell rá készlet. Lista most nincs, építsétek meg, mert kelleni fog úgyis a webshopos termékekhez is, ha leválunk az
 * UNAS-ról"; kártya 94f8e5d0). ELSŐ KÖR: CSAK BOLTI termék (vízmérés, ozmózisvíz): készlet NÉLKÜL, a webshopba nem kerül, a pénztár eladja és blokkot ad.
 *
 * A WEBSHOPOS TERMÉK (S4, acrobot 71091): a "Webshopra is felkerül" jelölővel a termék piszkozatként bekerül a webshop vetítésébe (`webshopDraft`), eladhatóvá magától nem lesz (a Vásárolható jelölés az
 * adatlapon, előfeltételekkel). A KÉSZLETKEZELÉS a fajtából jön, acrobot döntése szerint: a fizikai webshopos termék készletkezelt, a szolgáltatás készlet nélküli. A pénztár mind a
 * kettőt eladja (`pos-sellable.ts`); a készletkezelt 0 készlettel indul, ezt a jelölő alatt kimondjuk.
 *
 * AMIT AZ ŰRLAP NEM KÉR, MERT A SZERVER ADJA: a cikkszám (`ACR-L-`), az eladhatóság, a webshop-kizárás, a keresési dokumentum. A fajta két értéke (Szolgáltatás, Fizikai termék): az élő állat nem
 * ezen az úton megy. Az űrlap a webshopos termékhez is ez az út lesz (a `webshopDraft` és a készletkezelés kapcsolója a bemeneten már megvan), de ma csak a bolti termék épül.
 */
const PRODUCT_TYPE_OPTIONS = [
  { value: "SERVICE", label: "Szolgáltatás (pl. vízmérés)" },
  { value: "PHYSICAL", label: "Fizikai termék (pl. ozmózisvíz)" },
] as const;

export function ProductCreatePage() {
  const { session } = useAuth();
  const router = useRouter();
  const backToList = useReturnTo("/products");
  const [name, setName] = useState("");
  const [productType, setProductType] = useState<"SERVICE" | "PHYSICAL">(
    "SERVICE",
  );
  const [price, setPrice] = useState("");
  const [vatRate, setVatRate] = useState(String(POS_MANUAL_VAT_RATES[0]));
  const [unit, setUnit] = useState("db");
  const [webshop, setWebshop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!session) return;
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setError("A név legalább két karakter legyen.");
      return;
    }
    const priceText = price.trim().replace(/\s/g, "");
    if (!/^[1-9]\d{0,8}$/.test(priceText)) {
      setError(
        "Az ár pozitív egész forint legyen (például 12990), különben a pénztár nem tud eladni.",
      );
      return;
    }
    const unitText = unit.trim() || "db";
    if (unitText.length > 16) {
      setError("A mértékegység legfeljebb 16 karakter.");
      return;
    }
    const input: ProductCreateInput = {
      name: trimmedName,
      productType,
      sellingGrossPrice: priceText,
      vatRate: Number(vatRate),
      unit: unitText,
      // bolti termék: készlet nélkül, a webshopot a szerver kihagyja (webshopDraft nélkül). Webshopos termék: piszkozatként bekerül a vetítésbe; a fizikai termék készletkezelt, a szolgáltatás nem.
      stockTracked: webshop && productType === "PHYSICAL",
      ...(webshop ? { webshopDraft: true } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const created = await productApi.create(session.token ?? "", input);
      router.push(`/products/${encodeURIComponent(created.id)}`);
    } catch (cause) {
      setError(
        cause instanceof ApiError || cause instanceof Error
          ? cause.message
          : "A termék létrehozása nem sikerült.",
      );
      setBusy(false);
    }
  };

  return (
    <PilotThemeRoot bleed>
      <div className="flex min-h-full flex-col">
        <div className={`${PAGE_GUTTER_X} pt-6`}>
          <PilotBackLink href={backToList.href}>
            {backLinkLabel(backToList, "Termékek")}
          </PilotBackLink>
          <PageHeader
            eyebrow="Termékek"
            title="Új termék"
            description={
              webshop
                ? "Webshopos termék: piszkozatként bekerül a webshop vetítésébe, a Vásárolható jelölést az adatlapon kell bekapcsolni."
                : "Bolti termék, amit a pénztár elad: készlet nélkül, a webshopba nem kerül."
            }
          />
        </div>
        <div className={`flex flex-1 flex-col gap-4 ${PAGE_GUTTER_X} py-6`}>
          {error ? (
            <Alert
              variant="danger"
              title="A termék nem hozható létre"
              description={error}
            />
          ) : null}
          {session && !canManage ? (
            <Alert
              variant="info"
              title="Nincs jogosultságod"
              description="Új terméket a Termékek kezelése joggal lehet felvenni."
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
                    placeholder="pl. Ozmózisvíz"
                  />
                </PilotFormField>
                <PilotFormField label="Fajta">
                  <PilotSelect
                    aria-label="Fajta"
                    value={productType}
                    onChange={(value) =>
                      setProductType(
                        value === "PHYSICAL" ? "PHYSICAL" : "SERVICE",
                      )
                    }
                  >
                    {PRODUCT_TYPE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </PilotSelect>
                </PilotFormField>
              </div>
              <div className="px-5 pb-5">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    aria-label="Webshopra is felkerül"
                    checked={webshop}
                    onChange={(event) => setWebshop(event.target.checked)}
                    disabled={busy}
                  />
                  Webshopra is felkerül
                </label>
                {webshop ? (
                  <p className="mt-2 text-sm text-pilot-grey-600">
                    {productType === "PHYSICAL"
                      ? "A fizikai webshopos termék készletkezelt: a pénztár eladja, és az eladás levonja a készletét. A készlete 0-ról indul, a darabszámot a termék lapján, a Készlet javításánál írd be."
                      : "A szolgáltatás készlet nélküli."}{" "}
                    Képet, kategóriát és leírást az adatlapon adhatsz hozzá; a
                    Vásárolható jelölés csak a teljes terméken kapcsolható be.
                  </p>
                ) : null}
              </div>
            </PilotCard>
            <PilotCard>
              <PilotCardHeader title="Eladás a pénztárban" />
              <div className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-3">
                <PilotFormField
                  label="Bruttó eladási ár (Ft)"
                  help="Egész forint; a pénztár ezzel tölti ki a sort, és ott felülírható."
                >
                  <PilotInput
                    aria-label="Bruttó eladási ár (Ft)"
                    inputMode="numeric"
                    value={price}
                    onChange={setPrice}
                    placeholder="pl. 12990"
                  />
                </PilotFormField>
                <PilotFormField label="ÁFA-kulcs (%)">
                  <PilotSelect
                    aria-label="ÁFA-kulcs (%)"
                    value={vatRate}
                    onChange={setVatRate}
                  >
                    {POS_MANUAL_VAT_RATES.map((rate) => (
                      <option key={rate} value={String(rate)}>
                        {rate}%
                      </option>
                    ))}
                  </PilotSelect>
                </PilotFormField>
                <PilotFormField label="Mértékegység">
                  <PilotInput
                    aria-label="Mértékegység"
                    value={unit}
                    onChange={setUnit}
                    placeholder="db"
                  />
                </PilotFormField>
              </div>
              <p className="px-5 pb-5 text-sm text-pilot-grey-600">
                {webshop && productType === "PHYSICAL"
                  ? "A termék készletkezelt: az eladása készletmozgást ír, és a leltárba kerül."
                  : "A termék készlet nélküli: az eladása nem ír készletmozgást, és nem kerül a leltárba."}{" "}
                {webshop
                  ? "A cikkszámot a rendszer adja."
                  : "A webshopba nem kerül, a cikkszámot a rendszer adja."}
              </p>
            </PilotCard>
            <div className="flex justify-end gap-3 pb-8">
              <Link href={backToList.href}>
                <PilotButton type="button" variant="secondary">
                  Mégsem
                </PilotButton>
              </Link>
              <PilotButton
                type="submit"
                variant="primary"
                disabled={busy || !canManage}
              >
                {busy ? "Létrehozás…" : "Termék létrehozása"}
              </PilotButton>
            </div>
          </form>
        </div>
      </div>
    </PilotThemeRoot>
  );
}
