/** The new-ticket form's two decisions: when the fields are closed, and what stands under an empty site list (card 3adfd9e2). */

/** While the request runs an edit would not be sent; under the kept key, or once the ticket exists, a resend would drop it. */
export function fieldsLocked(state: {
  submitting: boolean;
  unresolved: boolean;
  createdId: string | null;
}): boolean {
  return state.submitting || state.unresolved || state.createdId !== null;
}

/** A list that failed to load is not "no site is assigned to you": the first is mended by a reload, the second by us. */
export function departmentNote(state: {
  loading: boolean;
  failed: boolean;
  count: number;
}): string | null {
  if (state.loading) return null;
  if (state.failed)
    return "A helyszíneket nem sikerült betölteni. Töltse újra a lapot.";
  return state.count === 0
    ? "Önhöz még nincs helyszín rendelve, ezért hibajegyet még nem tud nyitni. A hozzárendelést az Acropora ügyfélszolgálatán kérheti."
    : null;
}
