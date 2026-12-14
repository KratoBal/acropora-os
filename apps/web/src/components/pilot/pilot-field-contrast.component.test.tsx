import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PilotDateField, PilotInput, PilotSelect } from "@acropora/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

/*
  THE FIELDS CAN BE SEEN (Picasso on #3497, acrobot 73040, 2026-12-15): the field's ring was grey-200, 1.26:1 against
  the white field (1.21:1 on the dark surface), and the placeholder grey-300, 1.53:1. WHAT TURNS THIS RED: a Pilot field
  whose ring is below 3:1 or whose placeholder is below 4.5:1 against the field, in the light or the dark theme. The
  ratios are computed from the colours the components USE (read off their classes) and the values in figma-theme.css,
  so a lighter token or a token whose value changes both turn it red.
*/

const css = readFileSync(
  join(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "packages",
    "ui",
    "src",
    "figma-theme.css",
  ),
  "utf8",
);
const darkStart = css.indexOf('[data-theme="dark"] {');

/** A token's value in the light block (before the dark one) or in the dark block. */
function token(name: string, theme: "light" | "dark"): string {
  const scope =
    theme === "light" ? css.slice(0, darkStart) : css.slice(darkStart);
  const found = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(scope);
  if (!found) throw new Error(`no ${name} in the ${theme} theme`);
  return found[1]!;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

/** The field's own background: white in the light theme, the surface in the dark one (figma-theme.css input rule). */
const fieldBackground = {
  light: "#ffffff",
  dark: token("--pilot-surface", "dark"),
};

function greyOf(className: string, prefix: string): string {
  const found = new RegExp(`(?:^|\\s)${prefix}pilot-grey-(\\d+)(?:\\s|$)`).exec(
    className,
  );
  if (!found) throw new Error(`no ${prefix}pilot-grey-* in "${className}"`);
  return `--color-pilot-grey-${found[1]}`;
}

afterEach(cleanup);

describe("the Pilot fields' border and placeholder contrast", () => {
  const fields = () => {
    render(
      <>
        <PilotInput aria-label="Szöveg" placeholder="Név" />
        <PilotDateField aria-label="Nap" value="" onChange={() => {}} />
        <PilotSelect aria-label="Választó">
          <option value="">Mind</option>
        </PilotSelect>
      </>,
    );
    return {
      input: screen.getByRole("textbox", { name: "Szöveg" }),
      date: screen.getByRole("textbox", { name: "Nap" }),
      select: screen.getByRole("combobox", { name: "Választó" }),
    };
  };

  it("every field's ring is at least 3:1 against the field, light and dark", () => {
    for (const [name, element] of Object.entries(fields())) {
      const ring = greyOf(element.className, "ring-");
      for (const theme of ["light", "dark"] as const)
        expect(
          contrast(token(ring, theme), fieldBackground[theme]),
          `${name} ${theme}`,
        ).toBeGreaterThanOrEqual(3);
    }
  });

  it("the placeholders are at least 4.5:1 against the field, light and dark", () => {
    const { input, date } = fields();
    for (const [name, element] of Object.entries({ input, date })) {
      const placeholder = greyOf(element.className, "placeholder:text-");
      for (const theme of ["light", "dark"] as const)
        expect(
          contrast(token(placeholder, theme), fieldBackground[theme]),
          `${name} ${theme}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
