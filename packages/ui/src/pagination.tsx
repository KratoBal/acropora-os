import type { HTMLAttributes } from "react";

import { Button } from "./button";
import { cn } from "./utils";

export interface PaginationProps extends HTMLAttributes<HTMLElement> {
  page: number;
  totalPages: number;
  onPageChange(page: number): void;
  /**
   * HOL ÁLL A LAPOZÓ. Balázs kérése, 2026-09-23 (kanban b1ed1088): a lapozó
   * gomb kerüljön a lista TETEJÉRE IS, az alja mellett -- nem helyette.
   *
   * `"bottom"` (alapértelmezett, visszafelé kompatibilis): a lista alatti,
   * teljes szélességű, elválasztó vonalas doboz -- ugyanaz, ami eddig is
   * itt állt.
   *
   * `"top"`: keret és elválasztó NÉLKÜLI, szűkebb megjelenés, hogy
   * beleférjen egy meglévő szűrő-sorba (pl. az oldalméret-választó mellé,
   * EGY sorban -- ne két külön sávban). A hívó felelőssége, hogy a "top"
   * változatot a saját sorába illessze; ez a komponens csak a saját
   * dobozát/elválasztóját hagyja el, elrendezést nem kényszerít rá.
   */
  position?: "top" | "bottom";
  /**
   * MELYIK LISTA SAJÁT TERVE, NE EGY ÁLTALÁNOS "APP-MINTA" -- acrobot
   * döntése (2026-09-25), Balázs mércéje szerint ("minden ami a tervben
   * van"): a webes lista-lapozók a tervben KÉT, EGYMÁSNAK ELLENTMONDÓ
   * mintát adnak (lásd a két konkrét forrást lent), tehát ez a komponens
   * mindkettőt PROPKÉNT hordozza, nem külön másolatként.
   *
   * `"prevNext"` (alapértelmezett, visszafelé kompatibilis): a korábbi,
   * "Előző"/"Következő" gombos + "X. / Y oldal" szöveges forma -- minden
   * más lista (amelyiknek nincs saját, ettől eltérő terve) ezt kapja
   * változatlanul.
   *
   * `"numberedGrey"`: `exchange/figma-telefon-make-12/src/EszközScreen.tsx`
   * 439-447. sor (web Eszköz lista) -- CSAK számozott gombok, nyilak
   * nélkül, aktív oldal sötét (`dusk-900`) háttérrel, fehér szöveggel.
   *
   * `"numberedTeal"`: `exchange/figma-partnerek-make-13/src/
   * PartnersScreen.tsx` 653-663. sor (web Partner lista) -- `‹ Előző`/
   * `Következő ›` szöveges gomb A számozott gombok mellett, aktív oldal
   * teal háttérrel.
   *
   * Egyik minta sem old meg nagy oldalszámnál "..." kihagyást -- a terv
   * maga sem ismeri ezt az esetet (a mintaadat kevés oldalt ad), ezért ez
   * a komponens sem talál ki ilyet.
   */
  variant?: "prevNext" | "numberedGrey" | "numberedTeal" | "directionF";
  /**
   * `false`: the source does not know how many pages there are, only whether there is a next one (the media library says so: it gives
   * no count for a search). `totalPages` is then only "at least this many" (the next page included), and the label must not say it as a
   * total: "1. oldal", not "1. / 2 oldal" when there are three (Balázs, 2026-12-11, card 4ddd7996). The next button stays on while
   * `page < totalPages`. Default `true`: every other list is unchanged. The numbered variants list the pages they are given, and are
   * not used with an unknown total.
   */
  totalKnown?: boolean;
}

export function Pagination({
  className,
  onPageChange,
  page,
  totalPages,
  position = "bottom",
  variant = "prevNext",
  totalKnown = true,
  ...props
}: PaginationProps) {
  const safeTotal = Math.max(1, totalPages);
  const pageNumbers = Array.from({ length: safeTotal }, (_, i) => i + 1);

  return (
    <nav
      aria-label={position === "top" ? "Lapozás, felül" : "Lapozás, alul"}
      className={cn(
        "flex items-center gap-1",
        // A SZÁMOZOTT változatok MINDEN oldalszámot kiírnak (16 oldal = 16 gomb): keskeny
        // képernyőn sorba törnek, különben a lap szélesebb lesz a telefonnál (613 px a 390 helyett).
        (variant === "numberedGrey" || variant === "numberedTeal") &&
          "flex-wrap",
        position === "bottom"
          ? variant === "directionF"
            ? "justify-end gap-2"
            : "justify-center border-t border-dusk-200 px-5 py-4 sm:justify-end"
          : variant === "directionF"
            ? "justify-end gap-2"
            : "justify-end",
        className,
      )}
      {...props}
    >
      {variant === "prevNext" ? (
        <>
          <Button
            variant="secondary"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            Előző
          </Button>
          <span className="min-w-24 text-center text-sm text-dusk-700">
            {totalKnown ? `${page}. / ${safeTotal} oldal` : `${page}. oldal`}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={page >= safeTotal}
            onClick={() => onPageChange(page + 1)}
          >
            Következő
          </Button>
        </>
      ) : null}

      {/*
        DIRECTION F (Termékek, 2026-09-30, Figma 273:33): ugyanaz a két gomb
        és ugyanaz a felirat, mint a "prevNext"-nél, a pilot színekkel; a
        "Következő" a lista alján primer gomb. Felül a számláló rövid
        ("1. / 98"), alul teljes ("1. / 98 oldal"), ahogy a terv rajzolja.
      */}
      {variant === "directionF" ? (
        <>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            className="inline-flex h-11 items-center md:h-9 rounded-md bg-white px-4 text-sm font-semibold text-pilot-grey-900 ring-1 ring-pilot-grey-200 transition-colors hover:bg-pilot-grey-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Előző
          </button>
          <span className="min-w-16 px-2 text-center text-sm text-pilot-grey-500">
            {totalKnown ? `${page}. / ${safeTotal}` : `${page}.`}
            {position === "bottom" ? " oldal" : ""}
          </span>
          <button
            type="button"
            disabled={page >= safeTotal}
            onClick={() => onPageChange(page + 1)}
            className={cn(
              "inline-flex h-11 items-center md:h-9 rounded-md px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              position === "bottom"
                ? "bg-pilot-aqua-600 text-white hover:bg-pilot-aqua-700"
                : "bg-white text-pilot-grey-900 ring-1 ring-pilot-grey-200 hover:bg-pilot-grey-50",
            )}
          >
            Következő
          </button>
        </>
      ) : null}

      {variant === "numberedGrey"
        ? pageNumbers.map((pageNumber) => (
            <button
              key={pageNumber}
              type="button"
              onClick={() => onPageChange(pageNumber)}
              className={cn(
                "h-7 w-7 cursor-pointer rounded text-xs font-medium transition-colors",
                pageNumber === page
                  ? "bg-dusk-900 text-white"
                  : "text-dusk-500 hover:bg-dusk-100",
              )}
            >
              {pageNumber}
            </button>
          ))
        : null}

      {variant === "numberedTeal" ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
          >
            ‹ Előző
          </Button>
          {pageNumbers.map((pageNumber) => (
            <button
              key={pageNumber}
              type="button"
              onClick={() => onPageChange(pageNumber)}
              className={cn(
                "h-7 w-7 cursor-pointer rounded text-xs font-medium transition-colors",
                pageNumber === page
                  ? "bg-pilot-aqua-600 text-white"
                  : "text-pilot-grey-600 hover:bg-pilot-grey-100",
              )}
            >
              {pageNumber}
            </button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            disabled={page >= safeTotal}
            onClick={() => onPageChange(page + 1)}
          >
            Következő ›
          </Button>
        </>
      ) : null}
    </nav>
  );
}
