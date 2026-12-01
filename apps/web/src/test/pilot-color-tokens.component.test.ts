import { readFileSync } from "node:fs";
import { glob } from "node:fs/promises";

import { describe, expect, it } from "vitest";

/**
 * A PILOT SZÍN CSAK A TÉMA SAJÁT FOKOZATA LEHET.
 *
 * A `pilot-*` színek a `packages/ui/src/figma-theme.css` tokenjei, és nem teljes skálák: a `pilot-amber`-nek például
 * csak 50, 100, 500 és 700 fokozata van. Egy nem létező fokozat (`ring-pilot-amber-200`) nem hibázik a buildben,
 * hanem csendben az alapszínre esik vissza: a Hiányzó számlák „Jóváhagyásra vár” doboza a teszten borostyán helyett
 * fekete keretet kapott (a kiadás előtti képeken látszott, acrobot 64341), és ugyanez állt még öt helyen. Ez a teszt a
 * forrásban keresi az osztályt, mert a komponens-tesztek a stílust nem rajzolják.
 */

const PILOT_COLOR_CLASS =
  /(?<![\w-])(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|outline|divide|from|via|to|fill|stroke|decoration|placeholder|accent|caret)-(pilot-[a-z]+(?:-[a-z]+)*-\d+)(?:\/\d+)?(?![\w-])/g;

const THEME_FILES = [
  "../../packages/ui/src/figma-theme.css",
  "src/app/globals.css",
  "../partner/src/app/globals.css",
];

function themeTokens(): Set<string> {
  const tokens = new Set<string>();
  for (const file of THEME_FILES)
    for (const match of readFileSync(file, "utf8").matchAll(
      /--color-(pilot-[a-z0-9-]+)\s*:/g,
    ))
      tokens.add(match[1]!);
  return tokens;
}

function missing(source: string, tokens: Set<string>): string[] {
  return [...source.matchAll(PILOT_COLOR_CLASS)]
    .map((match) => match[1]!)
    .filter((color) => !tokens.has(color));
}

describe("a pilot szín a téma fokozata", () => {
  const tokens = themeTokens();

  it("reads the theme and finds a missing shade in a sample, not a present one", () => {
    expect(tokens.has("pilot-amber-100")).toBe(true);
    expect(tokens.has("pilot-grey-900")).toBe(true);
    expect(
      missing(
        'className="ring-1 ring-pilot-amber-200 md:bg-pilot-blue-50"',
        tokens,
      ),
    ).toEqual(["pilot-amber-200"]);
    expect(
      missing("text-pilot-amber-600/80 border-x-pilot-red-200", tokens),
    ).toEqual(["pilot-amber-600", "pilot-red-200"]);
    expect(missing("bg-pilot-amber-50 ring-pilot-amber-100", tokens)).toEqual(
      [],
    );
  });

  it("every pilot colour class in the web and partner sources is a theme token", async () => {
    const found: string[] = [];
    for (const pattern of [
      "src/**/*.{ts,tsx}",
      "../partner/src/**/*.{ts,tsx}",
      "../../packages/ui/src/**/*.{ts,tsx}",
    ])
      for await (const entry of glob(pattern)) {
        const file = entry.replaceAll("\\", "/");
        if (file.endsWith("pilot-color-tokens.component.test.ts")) continue;
        for (const color of missing(readFileSync(file, "utf8"), tokens))
          found.push(`${file}: ${color}`);
      }
    expect(found).toEqual([]);
  });
});
