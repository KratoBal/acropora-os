"use client";

import { PilotSelect } from "@acropora/ui";
import {
  MEDIA_TAG_EXPRESSION_MAX_TERMS,
  type MediaTagExpression,
  type MediaTagMatch,
  type MediaTagVocabulary,
} from "@acropora/types";

import {
  kindOf,
  parseTagFilter,
  tagFilterGroups,
  tagLabel,
} from "./media-tags-format";

/**
 * EGY CÍMKE-KIFEJEZÉS SZERKESZTŐJE (b4058c7e; a keresőé is lesz, nautilus 68929): 1-10 címke a szótárból (egy címke egyszer), és két címkétől az
 * ÉS/VAGY választó. Az értéke a `MediaTagExpression`, ugyanaz, amit a keresés és a gyűjtemény használ. A szerkesztő nem dönti el, mi érvényes
 * (azt a szerver és a `mediaTagExpressionProblem` teszi), csak nem enged kétszeres és tíznél több címkét, hogy ne is lehessen elküldeni.
 */
export function MediaTagExpressionEditor({
  vocabulary,
  value,
  onChange,
  disabled = false,
}: {
  vocabulary: MediaTagVocabulary;
  value: MediaTagExpression;
  onChange: (next: MediaTagExpression) => void;
  disabled?: boolean;
}) {
  const full = value.terms.length >= MEDIA_TAG_EXPRESSION_MAX_TERMS;
  const has = (kind: string, key: string) =>
    value.terms.some((term) => term.kind === kind && term.key === key);
  const nameOf = (term: MediaTagExpression["terms"][number]) =>
    tagLabel(vocabulary, term.kind, term.key);

  return (
    <div className="space-y-2">
      {value.terms.length > 0 ? (
        <ul aria-label="A kiválasztott címkék" className="flex flex-wrap gap-2">
          {value.terms.map((term) => (
            <li
              key={`${term.kind}:${term.key}`}
              className="flex items-center gap-1 rounded-full border border-pilot-grey-200 bg-pilot-grey-50 py-0.5 pl-3 pr-1 text-sm text-pilot-grey-900"
            >
              <span>{nameOf(term)}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Címke levétele: ${nameOf(term)}`}
                className="cursor-pointer rounded-full px-2 py-0.5 text-xs text-pilot-grey-600 hover:bg-pilot-grey-200"
                onClick={() =>
                  onChange({
                    ...value,
                    terms: value.terms.filter((other) => other !== term),
                  })
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? (
        <p className="text-xs text-pilot-grey-500">
          Legfeljebb {MEDIA_TAG_EXPRESSION_MAX_TERMS} címke lehet.
        </p>
      ) : (
        <PilotSelect
          chevron
          aria-label={
            value.terms.length === 0 ? "Címke hozzáadása" : "Még egy címke"
          }
          value=""
          disabled={disabled}
          onChange={(picked) => {
            const parsed = parseTagFilter(picked);
            if (!parsed) return;
            const kind = kindOf(parsed.kind);
            if (has(kind, parsed.key)) return;
            onChange({
              ...value,
              terms: [...value.terms, { kind, key: parsed.key }],
            });
          }}
          className="[&_select]:h-10"
        >
          <option value="">
            {value.terms.length === 0 ? "Címke hozzáadása…" : "Még egy címke…"}
          </option>
          {tagFilterGroups(vocabulary).map((group) => (
            <optgroup key={group.kind} label={group.label}>
              {group.options.map((option) => {
                const parsed = parseTagFilter(option.value);
                return (
                  <option
                    key={option.value}
                    value={option.value}
                    disabled={
                      parsed ? has(kindOf(parsed.kind), parsed.key) : false
                    }
                  >
                    {option.label}
                  </option>
                );
              })}
            </optgroup>
          ))}
        </PilotSelect>
      )}
      {value.terms.length >= 2 ? (
        <PilotSelect
          chevron
          aria-label="Címkék egyezése"
          value={value.match}
          disabled={disabled}
          onChange={(match) =>
            onChange({ ...value, match: match as MediaTagMatch })
          }
          className="[&_select]:h-10"
        >
          <option value="all">Mind rajta legyen (ÉS)</option>
          <option value="any">Bármelyik rajta legyen (VAGY)</option>
        </PilotSelect>
      ) : null}
    </div>
  );
}
