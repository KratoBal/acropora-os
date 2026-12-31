import { Pagination } from "@acropora/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => cleanup());

/*
  A SZÁMOZOTT LAPOZÓ KESKENY KÉPERNYŐN (stage-fotó 2026-11-03: az Eszközök lap 613 px széles volt
  a 390 px helyett). MI PIROSÍT: ha a számozott változatok (szürke, teal) nem törhetnek sorba:
  16 oldal = 16 gomb egy sorban, ami a lapot a telefonnál szélesebbre nyújtja. Az előző/következő
  változat egy-két gombja nem érintett, annak nincs szüksége sortörésre.
*/
/*
  A LAPOZÓ ÖSSZEGE, HA A FORRÁS NEM ISMERI (Mediatár, Balázs 2026-12-11, kártya 4ddd7996): a médiatár csak azt mondja meg, van-e
  következő oldal, nem az oldalak számát. MI PIROSÍT: ha az "X. / Y oldal" a még ismeretlen összeget teljes számként állítja ("1. / 2
  oldal", pedig 3 van); ha az ismeretlen összegnél a Következő gomb eltűnik; ha az ismert összegű lapozók (minden másik lista) felirata
  megváltozik.
*/
describe("a lapozó felirata ismeretlen és ismert összegnél", () => {
  const rajzol = (props: {
    totalKnown?: boolean;
    page: number;
    totalPages: number;
    variant?: "prevNext" | "directionF";
    position?: "top" | "bottom";
  }) =>
    render(
      <Pagination
        position={props.position ?? "bottom"}
        variant={props.variant}
        page={props.page}
        totalPages={props.totalPages}
        totalKnown={props.totalKnown}
        onPageChange={() => undefined}
      />,
    );

  it("ismeretlen összegnél csak az aktuális oldalt írja, és a Következő él", () => {
    rajzol({ page: 1, totalPages: 2, totalKnown: false });
    expect(screen.getByText("1. oldal")).toBeTruthy();
    expect(screen.queryByText(/\/ 2/)).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Következő" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("ismert összegnél (az alapérték) a régi felirat marad, minden más lista változatlan", () => {
    rajzol({ page: 3, totalPages: 3 });
    expect(screen.getByText("3. / 3 oldal")).toBeTruthy();
    cleanup();
    rajzol({ page: 1, totalPages: 3, totalKnown: true });
    expect(screen.getByText("1. / 3 oldal")).toBeTruthy();
  });

  it("a direction F változat is: ismeretlen összegnél alul '1. oldal', felül '1.'", () => {
    rajzol({
      page: 1,
      totalPages: 2,
      totalKnown: false,
      variant: "directionF",
    });
    expect(screen.getByText("1. oldal")).toBeTruthy();
    cleanup();
    rajzol({
      page: 1,
      totalPages: 2,
      totalKnown: false,
      variant: "directionF",
      position: "top",
    });
    expect(screen.getByText("1.")).toBeTruthy();
  });
});

describe("a számozott lapozó sortörése", () => {
  const rajzol = (variant: "numberedGrey" | "numberedTeal" | "prevNext") =>
    render(
      <Pagination
        position="bottom"
        variant={variant}
        page={3}
        totalPages={16}
        onPageChange={() => undefined}
      />,
    );

  it("a szürke számozott lapozó sorba törhet, és mind a 16 gombot kiírja", () => {
    rajzol("numberedGrey");
    const nav = screen.getByRole("navigation", { name: "Lapozás, alul" });
    expect(nav.className).toContain("flex-wrap");
    expect(screen.getAllByRole("button", { name: /^\d+$/ }).length).toBe(16);
  });

  it("a teal számozott lapozó is sorba törhet", () => {
    rajzol("numberedTeal");
    expect(
      screen.getByRole("navigation", { name: "Lapozás, alul" }).className,
    ).toContain("flex-wrap");
  });

  it("az előző/következő lapozón nincs sortörés (két gomb, nem kell)", () => {
    rajzol("prevNext");
    expect(
      screen.getByRole("navigation", { name: "Lapozás, alul" }).className,
    ).not.toContain("flex-wrap");
  });
});
