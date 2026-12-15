import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  PILOT_FIELD_HINT_CLASS,
  PilotDateField,
  PilotField,
  PilotFormField,
  PilotInput,
  PilotSelect,
} from "@acropora/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

/*
  THE FIELDS CAN BE SEEN (Picasso on #3497, acrobot 73040, 2026-12-15): the field's ring was grey-200, 1.26:1 against
  the white field (1.21:1 on the dark surface), and the placeholder grey-300, 1.53:1. WHAT TURNS THIS RED: a Pilot field
  whose ring is below 3:1 or whose placeholder is below 4.5:1 against the field, in the light or the dark theme. The
  ratios are computed from the colours the components USE (read off their classes) and the values in figma-theme.css,
  so a lighter token or a token whose value changes both turn it red.

  THE SWEEP (kanban 8440256f, 2026-12-15) adds four things here: the invalid field's ring (ring-red-400 was about 2.7:1,
  fainter than a valid field's), the help under a field (grey-400, 2.55:1), the phone touch target (34 px), and a guard
  over the HAND-WRITTEN fields of apps/web and packages/ui: a class string that styles a text field (it has a
  `placeholder:` or a `focus:ring-`, or a `focus-within:ring-` on a wrapper that is not a cursor-pointer file label)
  turns this red when its grey ring is below 3:1 or its grey placeholder below 4.5:1, light or dark.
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
const repoRoot = join(__dirname, "..", "..", "..", "..", "..");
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
  const found = new RegExp(
    `(?:^|\\s)${prefix}pilot-(grey|red)-(\\d+)(?:\\s|$)`,
  ).exec(className);
  if (!found) throw new Error(`no ${prefix}pilot-grey|red-* in "${className}"`);
  return `--color-pilot-${found[1]}-${found[2]}`;
}

/** Every .tsx under a directory, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".tsx") &&
        !/\.test\.tsx$/.test(entry.name),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

/** A class string that styles a text field (see the header). */
function isFieldClass(text: string): boolean {
  if (text.includes("placeholder:") || /(?<![\w-])focus:ring-/.test(text))
    return true;
  return (
    /(?<![\w-])focus-within:ring-/.test(text) &&
    !text.includes("cursor-pointer")
  );
}

/** The faint field classes in one source text: "line: what is too faint". */
function faintFields(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/"[^"\n]*"|`[^`]*`/g)) {
    const text = match[0];
    if (!isFieldClass(text)) continue;
    const line = source.slice(0, match.index).split("\n").length;
    for (const [, grey] of text.matchAll(
      /(?<![:\w-])ring-pilot-grey-(\d+)(?![\w-])/g,
    ))
      for (const theme of ["light", "dark"] as const)
        if (
          contrast(
            token(`--color-pilot-grey-${grey}`, theme),
            fieldBackground[theme],
          ) < 3
        )
          found.push(`${line}: ring-pilot-grey-${grey} (${theme})`);
    for (const [, grey] of text.matchAll(
      /placeholder:text-pilot-grey-(\d+)(?![\w-])/g,
    ))
      for (const theme of ["light", "dark"] as const)
        if (
          contrast(
            token(`--color-pilot-grey-${grey}`, theme),
            fieldBackground[theme],
          ) < 4.5
        )
          found.push(`${line}: placeholder:text-pilot-grey-${grey} (${theme})`);
  }
  return [...new Set(found)];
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

  it("an invalid field's ring is at least 3:1 against the field, light and dark", () => {
    render(
      <>
        <PilotInput
          aria-label="Hibás"
          aria-invalid
          value=""
          onChange={() => {}}
        />
        <PilotDateField aria-label="Hibás nap" value="" onChange={() => {}} />
      </>,
    );
    const date = screen.getByRole("textbox", { name: "Hibás nap" });
    // a day that does not exist makes the date field invalid
    fireEvent.change(date, { target: { value: "2026. 02. 31." } });
    const input = screen.getByRole("textbox", { name: "Hibás" });
    for (const [name, element] of Object.entries({ input, date })) {
      expect(element, name).toHaveAttribute("aria-invalid", "true");
      for (const theme of ["light", "dark"] as const)
        expect(
          contrast(
            token(greyOf(element.className, "ring-"), theme),
            fieldBackground[theme],
          ),
          `${name} ${theme}`,
        ).toBeGreaterThanOrEqual(3);
    }
  });

  it("the help under a field and the optional mark are at least 4.5:1, light and dark", () => {
    render(
      <>
        <PilotFormField label="Név" help="Segítő szöveg.">
          <PilotInput aria-label="Név" />
        </PilotFormField>
        <PilotField label="Partner" requirement="optional" htmlFor="p">
          <PilotInput id="p" />
        </PilotField>
      </>,
    );
    const help = screen.getByText("Segítő szöveg.");
    // the "(nem kötelező)" next to an optional field's label was grey-400 (2.55:1) until the #3503 follow-up
    const optional = screen.getByText("(nem kötelező)");
    for (const className of [
      help.className,
      PILOT_FIELD_HINT_CLASS,
      optional.className,
    ]) {
      const text = greyOf(className, "text-");
      for (const theme of ["light", "dark"] as const)
        expect(
          contrast(token(text, theme), fieldBackground[theme]),
          `${className} ${theme}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("every field is a 44 px touch target below sm and keeps its compact height from sm up", () => {
    for (const [name, element] of Object.entries(fields())) {
      const classes = element.className.split(/\s+/);
      expect(classes, name).toContain("min-h-11");
      expect(classes, name).toContain("sm:min-h-0");
    }
  });
});

describe("the hand-written fields' border and placeholder contrast", () => {
  it("finds a faint ring and a faint placeholder (the guard itself)", () => {
    expect(
      faintFields(
        'const A = "w-full ring-1 ring-pilot-grey-200 focus:ring-2";\n<input className="ring-1 ring-pilot-grey-500 placeholder:text-pilot-grey-300" />',
      ),
    ).toEqual([
      "1: ring-pilot-grey-200 (light)",
      "1: ring-pilot-grey-200 (dark)",
      "2: placeholder:text-pilot-grey-300 (light)",
      "2: placeholder:text-pilot-grey-300 (dark)",
    ]);
    // a card ring, a file label and a button ring are not fields
    expect(
      faintFields(
        'const B = "rounded-xl ring-1 ring-pilot-grey-200";\nconst C = "cursor-pointer ring-1 ring-pilot-grey-200 focus-within:ring-2";\nconst D = "ring-1 ring-pilot-grey-200 focus-visible:ring-2";',
      ),
    ).toEqual([]);
  });

  it("no hand-written field in apps/web or packages/ui is faint, light or dark", () => {
    const faint: string[] = [];
    for (const dir of ["apps/web/src", "packages/ui/src"])
      for (const file of sources(join(repoRoot, dir)))
        for (const hit of faintFields(readFileSync(file, "utf8")))
          faint.push(`${relative(repoRoot, file)}:${hit}`);
    expect(faint).toEqual([]);
  });
});
