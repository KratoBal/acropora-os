"use client";

import { Alert, PageHeader, PAGE_GUTTER_X } from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type PosQrSheetItem,
  type PosQrSheetResponse,
} from "@acropora/types";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotButton, PilotThemeRoot } from "@/components/pilot/pilot-ui";
import { productApi } from "@/lib/api/products";

/**
 * A BOLTI TERMÉKEK QR-LAPJA (Balázs, 2026-12-12 19:21 UTC, OS szál: "mivel ezeknek nincs vonalkódjuk, generálhatna az OS QR-kódot, kinyomtatnánk egy oldalra mondjuk 10 termék kódját, és amikor megveszi a vevő,
 * a lapról csippantjuk le, és nem kell keresni"). A termékek a listán kijelölve érkeznek (`?ids=`); a szerver a bolti termékekre ad kódot (a QR tartalma a cikkszám, amit a pénztár keresője közvetlen találatként
 * kezel), a többit megnevezve kihagyja. Az A4 lap 2 oszlop x 5 sor, azaz 10 kód oldalanként, mindegyik alatt a név és az ár nagy betűvel.
 */
export const QR_PER_PAGE = 10;

const SKIP_REASONS: Record<
  PosQrSheetResponse["skipped"][number]["reason"],
  string
> = {
  NOT_FOUND: "nincs ilyen termék",
  NOT_SHOP_ONLY:
    "nem bolti termék (készletkezelt vagy nem az OS-ben felvett): a pénztár ezt a kódot nem adná el",
  NO_VARIANT: "nincs aktív változata",
};

export const chunk = <T,>(items: readonly T[], size: number): T[][] => {
  const pages: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    pages.push(items.slice(index, index + size));
  return pages;
};

/** Nyomtatott ár: ezres tagolás szóközzel minden négyjegyűnél is (a hu-HU nyelvi szabály a 10 000 alattit összeírná: "2500 Ft"; a lapon "2 500 Ft" olvasható messziről). */
const price = (value: string | null) =>
  value === null
    ? "ár nélkül"
    : `${Math.round(Number(value))
        .toString()
        .replace(/\B(?=(\d{3})+(?!\d))/g, " ")} Ft`;

function QrCell({ item }: { item: PosQrSheetItem }) {
  return (
    <figure className="qr-cell">
      <div
        className="qr-code"
        role="img"
        aria-label={`QR-kód: ${item.sku}`}
        // a szerver által generált, saját SVG (nincs külső tartalom)
        dangerouslySetInnerHTML={{ __html: item.qrSvg }}
      />
      <figcaption>
        <b className="qr-name">{item.name}</b>
        <span className="qr-price">{price(item.grossPrice)}</span>
        <small className="qr-sku">{item.sku}</small>
      </figcaption>
    </figure>
  );
}

const PRINT_CSS = `
.qr-sheet{display:grid;gap:24px}
.qr-page{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(5,1fr);gap:0;border:1px solid #d9e0e6;background:#fff;width:210mm;min-height:297mm;padding:10mm;box-sizing:border-box}
.qr-cell{display:grid;grid-template-columns:38mm 1fr;gap:4mm;align-items:center;margin:0;padding:3mm;border:1px dashed #b9c4ce;break-inside:avoid}
.qr-code svg{width:38mm;height:38mm;display:block}
.qr-name{display:block;font-size:14pt;line-height:1.15}.qr-price{display:block;font-size:20pt;font-weight:800;margin-top:2mm}.qr-sku{display:block;font-size:8pt;color:#667386;margin-top:1mm}
@page{size:A4;margin:0}
@media print{body *{visibility:hidden}.qr-sheet,.qr-sheet *{visibility:visible}.qr-sheet{position:absolute;left:0;top:0;gap:0}.qr-page{border:0;break-after:page;width:210mm;height:297mm}.qr-cell{border:1px dashed #999}}
`;

export function ProductQrSheetPage() {
  const { session } = useAuth();
  const params = useSearchParams();
  const ids = (params.get("ids") ?? "").split(",").filter(Boolean);
  const [sheet, setSheet] = useState<PosQrSheetResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_VIEW),
  );
  const idsKey = ids.join(",");

  useEffect(() => {
    if (!canView || !idsKey) return;
    let active = true;
    void productApi
      .posQrSheet(session?.token ?? "", idsKey.split(","))
      .then((response) => {
        if (active) setSheet(response);
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "A QR-lap nem tölthető be.",
          );
      });
    return () => {
      active = false;
    };
  }, [canView, idsKey, session?.token]);

  return (
    <PilotThemeRoot bleed>
      <div className={`${PAGE_GUTTER_X} py-6`}>
        <style>{PRINT_CSS}</style>
        <div className="no-print">
          <PageHeader
            eyebrow="Termékek"
            title="QR-lap a bolti termékekhez"
            description="Egy A4 lapon 10 kód: nyomtasd ki, és a pénztárnál a lapról csippantsd le a terméket."
          />
          {!canView ? (
            <Alert
              variant="info"
              title="Nincs jogosultságod"
              description="A QR-laphoz a Termékek megtekintése jog kell."
            />
          ) : null}
          {canView && !idsKey ? (
            <Alert
              variant="info"
              title="Nincs kijelölt termék"
              description="A termékek listáján jelölj ki bolti termékeket, és onnan nyisd meg a QR-lapot."
            />
          ) : null}
          {error ? (
            <Alert
              variant="danger"
              title="A QR-lap nem készíthető el"
              description={error}
            />
          ) : null}
          {sheet && sheet.skipped.length > 0 ? (
            <Alert
              variant="info"
              title={`${sheet.skipped.length} termékre nem készült kód`}
              description={sheet.skipped
                .map(
                  (entry) =>
                    `${entry.productId}: ${SKIP_REASONS[entry.reason]}`,
                )
                .join("; ")}
            />
          ) : null}
          {sheet && sheet.items.length > 0 ? (
            <div className="my-4 flex items-center gap-3">
              <PilotButton onClick={() => window.print()}>
                Nyomtatás
              </PilotButton>
              <span className="text-sm text-pilot-grey-600">
                {sheet.items.length} kód,{" "}
                {Math.ceil(sheet.items.length / QR_PER_PAGE)} oldal
              </span>
              <Link
                href="/products?bolti=1"
                className="text-sm text-pilot-accent-warm-text hover:underline"
              >
                Vissza a bolti termékekhez
              </Link>
            </div>
          ) : null}
        </div>
        {sheet && sheet.items.length > 0 ? (
          <div className="qr-sheet" data-testid="qr-sheet">
            {chunk(sheet.items, QR_PER_PAGE).map((page, index) => (
              <section className="qr-page" key={index} data-testid="qr-page">
                {page.map((item) => (
                  <QrCell key={item.productId} item={item} />
                ))}
              </section>
            ))}
          </div>
        ) : null}
      </div>
    </PilotThemeRoot>
  );
}
