import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  assertSelectHasOption,
  guardedFetch,
  isLocalNetworkUrl,
  SELECT_OPTION_MISSING,
  takeLeakedNetworkCalls,
  UNMOCKED_NETWORK,
} from "./spec-guards";

/*
  THE SPEC GUARDS (task d3d8c2c9). MI PIROSÍT: ha a mockolatlan, helyi hálózati hívás nem utasul el és nem kerül a nyilvántartásba (az `afterEach` ebből bukik); ha egy külső,
  mockolt cím is elutasul (a kontroll); ha a legördülő egy még nem létező opcióra állítása nem dob (a `listedSelect` indoka); ha egy létező opcióra állítás is dob (a kontroll); ha a
  telepített `fireEvent.change` nem a védett változat.
*/
describe("isLocalNetworkUrl", () => {
  it("a relative path and the happy-dom base address are local; an external address and a protocol-relative one are not", () => {
    for (const url of [
      "/api/aquariums",
      "http://127.0.0.1:3000/api/x",
      "http://localhost:3000/api/x",
    ])
      expect(isLocalNetworkUrl(url)).toBe(true);
    for (const url of [
      "https://example.test/api/x",
      "//cdn.example.test/x.js",
      "https://localhost.example.test/x",
    ])
      expect(isLocalNetworkUrl(url)).toBe(false);
  });
});

describe("the installed fetch guard", () => {
  it("a real call to an unmocked local API rejects at once, naming the URL, and is recorded for the afterEach", async () => {
    await expect(fetch("/api/homepage-content/featured")).rejects.toThrow(
      `${UNMOCKED_NETWORK}: /api/homepage-content/featured`,
    );
    // the deliberate call is drained here, so the afterEach does not fail THIS spec for it
    expect(takeLeakedNetworkCalls()).toEqual([
      "/api/homepage-content/featured",
    ]);
  });

  it("a call to an external address goes through to the wrapped fetch (control)", async () => {
    const original = vi.fn(async () => new Response("ok"));
    const sink: string[] = [];
    const guarded = guardedFetch(original as unknown as typeof fetch, sink);
    await guarded("https://example.test/api/x");
    expect(original).toHaveBeenCalledTimes(1);
    expect(sink).toEqual([]);
    await expect(guarded("/api/x")).rejects.toThrow(UNMOCKED_NETWORK);
    expect(sink).toEqual(["/api/x"]);
    expect(original).toHaveBeenCalledTimes(1);
  });
});

describe("a select is not set to an option it does not have yet", () => {
  it("throws for a missing option, naming listedSelect, and not for an existing one or a non-select (control)", () => {
    render(
      <>
        <select aria-label="Aláíró" defaultValue="">
          <option value="">Egyik sem</option>
        </select>
        <input aria-label="Név" />
      </>,
    );
    const select = screen.getByLabelText("Aláíró") as HTMLSelectElement;
    expect(() => assertSelectHasOption(select, "kontakt-1")).toThrow(
      new RegExp(`${SELECT_OPTION_MISSING}.*listedSelect`),
    );
    expect(() => assertSelectHasOption(select, "")).not.toThrow();
    expect(() =>
      assertSelectHasOption(screen.getByLabelText("Név"), "bármi"),
    ).not.toThrow();
  });

  it("the installed fireEvent.change is the guarded one: it throws on the missing option, and passes once the option is listed", () => {
    const { rerender } = render(
      <select aria-label="Aláíró" defaultValue="">
        <option value="">Egyik sem</option>
      </select>,
    );
    const select = screen.getByLabelText("Aláíró");
    expect(() =>
      fireEvent.change(select, { target: { value: "kontakt-1" } }),
    ).toThrow(SELECT_OPTION_MISSING);
    rerender(
      <select aria-label="Aláíró" defaultValue="">
        <option value="">Egyik sem</option>
        <option value="kontakt-1">Vevő Vilmos</option>
      </select>,
    );
    expect(() =>
      fireEvent.change(select, { target: { value: "kontakt-1" } }),
    ).not.toThrow();
    expect((select as HTMLSelectElement).value).toBe("kontakt-1");
  });
});
