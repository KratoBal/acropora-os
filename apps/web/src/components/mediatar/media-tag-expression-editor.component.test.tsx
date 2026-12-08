import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { MediaTagExpression, MediaTagVocabulary } from "@acropora/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaTagExpressionEditor } from "./media-tag-expression-editor";

/** A közös címke-kifejezés szerkesztő (b4058c7e; a keresőé is lesz): a gyűjtemény szerkesztője és a keresősáv ezt használja. */
const entries = (keys: string[]) =>
  keys.map((key) => ({ key, labelHu: key.toLowerCase(), level: "GENUS" }));
const VOCABULARY = {
  version: "media-vocabulary/v1",
  taxon: {
    selection: "multi",
    entries: entries([
      "A1",
      "A2",
      "A3",
      "A4",
      "A5",
      "A6",
      "A7",
      "A8",
      "A9",
      "A10",
      "A11",
    ]),
  },
  equipment: { selection: "multi", entries: [] },
  scene: {
    selection: "single",
    entries: [{ key: "CLOSE_UP", labelHu: "közeli" }],
  },
  quality: { selection: "single", entries: [] },
  person: { selection: "single", entries: [] },
} as unknown as MediaTagVocabulary;

const terms = (keys: string[]): MediaTagExpression["terms"] =>
  keys.map((key) => ({ kind: "TAXON" as const, key }));

afterEach(cleanup);

describe("MediaTagExpressionEditor", () => {
  it("adds a picked tag to the value, keeps the match, and asks for the first or for one more by the select's name", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "all", terms: [] }}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("Címke hozzáadása"), {
      target: { value: "SCENE:CLOSE_UP" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      match: "all",
      terms: [{ kind: "SCENE", key: "CLOSE_UP" }],
    });
    rerender(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "all", terms: terms(["A1"]) }}
        onChange={onChange}
      />,
    );
    expect(screen.queryByLabelText("Címke hozzáadása")).toBeNull();
    fireEvent.change(screen.getByLabelText("Még egy címke"), {
      target: { value: "TAXON:A2" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      match: "all",
      terms: terms(["A1", "A2"]),
    });
  });

  it("a tag already in is greyed in the list and a forced pick of it changes nothing", () => {
    const onChange = vi.fn();
    render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "any", terms: terms(["A1"]) }}
        onChange={onChange}
      />,
    );
    const taken = screen.getByRole("option", {
      name: "a1",
    }) as HTMLOptionElement;
    expect(taken.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Még egy címke"), {
      target: { value: "TAXON:A1" },
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("each chip has its own 'Címke levétele' and takes only that tag off", () => {
    const onChange = vi.fn();
    render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "any", terms: terms(["A1", "A2", "A3"]) }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText("Címke levétele: a2"));
    expect(onChange).toHaveBeenCalledWith({
      match: "any",
      terms: terms(["A1", "A3"]),
    });
  });

  it("the and/or choice appears from two tags, says what each means, and writes the match", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "any", terms: terms(["A1"]) }}
        onChange={onChange}
      />,
    );
    expect(screen.queryByLabelText("Címkék egyezése")).toBeNull();
    rerender(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "any", terms: terms(["A1", "A2"]) }}
        onChange={onChange}
      />,
    );
    const match = screen.getByLabelText("Címkék egyezése") as HTMLSelectElement;
    expect([...match.options].map((o) => [o.value, o.textContent])).toEqual([
      ["all", "Mind rajta legyen (ÉS)"],
      ["any", "Bármelyik rajta legyen (VAGY)"],
    ]);
    fireEvent.change(match, { target: { value: "all" } });
    expect(onChange).toHaveBeenCalledWith({
      match: "all",
      terms: terms(["A1", "A2"]),
    });
  });

  it("at ten tags there is no select to add an eleventh, and the limit is said", () => {
    render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{
          match: "any",
          terms: terms([
            "A1",
            "A2",
            "A3",
            "A4",
            "A5",
            "A6",
            "A7",
            "A8",
            "A9",
            "A10",
          ]),
        }}
        onChange={() => {}}
      />,
    );
    expect(screen.queryByLabelText("Még egy címke")).toBeNull();
    expect(screen.getByText("Legfeljebb 10 címke lehet.")).toBeTruthy();
  });

  it("a disabled editor cannot take a tag off or change the match", () => {
    render(
      <MediaTagExpressionEditor
        vocabulary={VOCABULARY}
        value={{ match: "any", terms: terms(["A1", "A2"]) }}
        onChange={() => {}}
        disabled
      />,
    );
    expect(
      (screen.getByLabelText("Címke levétele: a1") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByLabelText("Címkék egyezése") as HTMLSelectElement).disabled,
    ).toBe(true);
  });
});
