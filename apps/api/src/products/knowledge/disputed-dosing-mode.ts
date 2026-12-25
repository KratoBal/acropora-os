/**
 * MAY THE ACCEPTED DOSE BE SAID, AS FAR AS THE DOSING MODE GOES (card f492ae16)?
 *
 * The AI answers with a dose when no `dosingMode` stands beside it, because for
 * most products nobody recorded one. But only VERIFIED facts are sent, so a
 * mode the sources disagree on looked the same as a missing one, and the dose
 * went out. A disputed mode now takes the dose with it.
 *
 * Two places can hold the dispute, and both are read:
 * - the ACCEPTED fact: a conflict a person accepted as a conflict has no value;
 * - the LATEST JEV RESULT that found any mode (a MISSING one says nothing, and
 *   does not end a dispute), when no person has settled the mode. This is the
 *   usual one: the accept rule leaves the mode to a person when the sources
 *   disagree or when it contradicts the dose, and accepts the dose alone.
 * A person's own FIXED settles it, whatever the result they resolved says.
 *
 * What lets the dose go is a closed list: nothing known of the mode, or FIXED.
 * Any other state (CONFLICTING_SOURCES, UNVERIFIED, POSSIBLE_WRONG_VALUE, and
 * a TEST_DEPENDENT or NO_DATA nobody has accepted) keeps it back.
 */
export interface ModeFact {
  status: string;
  value: string | null;
  /** The rule that accepted it, or `null`: a person did. */
  acceptedByRule: string | null;
}

/** Never a MISSING one: the caller passes the newest result before it. */
export interface LatestModeResult {
  status: string;
  value: string | null;
}

export function modeAllowsDose(
  fact: ModeFact | null,
  latest: LatestModeResult | null,
): boolean {
  if (fact && !isFixed(fact)) return false;
  if (fact && fact.acceptedByRule === null) return true;
  return latest === null || isFixed(latest);
}

/** The two statuses that carry a value (`factFromResult`), and the value. */
function isFixed(state: LatestModeResult): boolean {
  return (
    (state.status === "VERIFIED" || state.status === "SUGGESTED") &&
    state.value === "FIXED"
  );
}
