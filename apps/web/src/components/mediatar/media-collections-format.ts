import type {
  MediaAssetCollectionState,
  MediaCollectionMemberMode,
  MediaTagExpression,
  MediaTagVocabulary,
} from "@acropora/types";

import { tagLabel } from "./media-tags-format";

/** A gyűjtemények tiszta függvényei (b4058c7e): a szabály mondatban, a kép állapota és a rajta kínált műveletek, a hibák magyarul. */

/** A szabály olvasható alakban: „doktorhal vagy rájafélék”, „akvárium és közeli” (az `all` és az `any` más kötőszó). */
export function ruleText(
  expression: MediaTagExpression,
  vocabulary: MediaTagVocabulary | null,
): string {
  const names = expression.terms.map((term) =>
    vocabulary ? tagLabel(vocabulary, term.kind, term.key) : term.key,
  );
  return names.join(expression.match === "all" ? " és " : " vagy ");
}

/** A kép állapota egy gyűjteményben, a felületen kimondva. */
export const COLLECTION_STATE_LABELS: Record<
  MediaAssetCollectionState,
  string
> = {
  IN_BY_RULE: "benne van (a szabály szerint)",
  IN_BY_HAND: "benne van (kézzel betéve)",
  OUT_BY_HAND: "nincs benne (kézzel kivéve)",
  NOT_IN: "nincs benne",
};

/** A kép a gyűjtemény tagja-e (a lista ezeket mutatja). */
export const isCollectionMember = (state: MediaAssetCollectionState): boolean =>
  state === "IN_BY_RULE" || state === "IN_BY_HAND";

export type CollectionMemberAction =
  | { label: string; kind: "set"; mode: MediaCollectionMemberMode }
  | { label: string; kind: "clear" };

/**
 * Milyen műveleteket kínál egy képen egy gyűjteményhez: a kézi felülírás mindkét irányban erősebb a címkénél, a „vissza a szabályhoz” csak ott
 * van, ahol különbséget csinál (ahol a szabály és a kéz ugyanazt mondja, nincs mit visszaadni).
 *  - a szabály szerint benne: kivehető (kézzel);
 *  - kézzel betéve, de a szabály is hozza: kivehető kézzel, vagy visszaadható a szabálynak (marad);
 *  - kézzel betéve, a szabály nem hozza: a „kivétel” a kézi sor törlése (kiesik);
 *  - kézzel kivéve, a szabály hozná: visszaadható a szabálynak (visszakerül);
 *  - kézzel kivéve, a szabály sem hozza: betehető kézzel, vagy a kézi sor törölhető;
 *  - nincs benne: betehető.
 */
export function memberActions(
  state: MediaAssetCollectionState,
  matchesRule: boolean,
): CollectionMemberAction[] {
  switch (state) {
    case "IN_BY_RULE":
      return [{ label: "Kiveszem", kind: "set", mode: "EXCLUDE" }];
    case "IN_BY_HAND":
      return matchesRule
        ? [
            { label: "Kiveszem", kind: "set", mode: "EXCLUDE" },
            { label: "Vissza a szabályhoz", kind: "clear" },
          ]
        : [{ label: "Kiveszem", kind: "clear" }];
    case "OUT_BY_HAND":
      return matchesRule
        ? [{ label: "Visszateszem", kind: "clear" }]
        : [
            { label: "Betenném", kind: "set", mode: "INCLUDE" },
            { label: "Vissza a szabályhoz", kind: "clear" },
          ];
    case "NOT_IN":
      return [{ label: "Betenném", kind: "set", mode: "INCLUDE" }];
  }
}

/**
 * A FIGYELMEZTETÉS A KIVETT KÉPRŐL (barracuda, #3330): egy gyűjtemény linkje pillanatkép, tehát a kézzel kivett kép (gyakran épp azért veszik ki,
 * hogy ne látsszon) a lejáratig látszik rajta. A szöveg csak ott kell, ahol a kép már NINCS a gyűjteményben, és még van élő link, ami mutatja.
 */
export function liveLinksWarning(
  state: MediaAssetCollectionState,
  liveLinks: number,
): string | null {
  if (liveLinks <= 0 || isCollectionMember(state)) return null;
  return `Ez a kép még ${liveLinks} élő linken látszik, amit ebből a gyűjteményből készítettek. Ha nem kell látszania, vond vissza a linket: a gyűjtemény fejlécében, a Megosztás linkkel ablakban.`;
}

/** A név, ahogy a szerver is nézi: a végek levágva, a szóközök egyre fogva; 1-80 karakter. */
export const COLLECTION_NAME_MAX = 80;
export const COLLECTION_DESCRIPTION_MAX = 300;
export const collectionNameOf = (raw: string): string =>
  raw.trim().replace(/\s+/g, " ");

/** Egy gyűjtemény-művelet hibája mondatban (a szerver szövege angol, és nem neki való). */
export function collectionErrorMessage(
  status: number | null | undefined,
  code?: string,
): string {
  if (code === "name_taken") return "Ilyen nevű gyűjtemény már van.";
  if (code === "invalid_expression")
    return "A szabály nem érvényes: 1-10 címke kell, mindegyik a listáról, egyik sem kétszer.";
  if (code === "invalid_collection")
    return `A név 1-${COLLECTION_NAME_MAX}, a leírás legfeljebb ${COLLECTION_DESCRIPTION_MAX} karakter lehet.`;
  if (code === "collection_corrupt")
    return "Ennek a gyűjteménynek a mentett szabálya sérült: szerkeszd újra.";
  if (status === 403) return "Ehhez a művelethez nincs jogod.";
  if (status === 404) return "Ez a gyűjtemény vagy kép már nincs meg.";
  return "A gyűjtemény módosítása nem sikerült. Próbáld újra.";
}
