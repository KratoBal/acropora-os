import {
  WORKSHEET_PHOTO_PHASES,
  worksheetPhotoPhaseLabel,
  type WorksheetDocumentSummary,
} from "@acropora/types";

/**
 * A CSATOLMÁNYOK FÁZIS SZERINT (kártya 593d8014): Előtte, Közben, Cserélt alkatrészek, Utána, a fázis nélküliek „Egyéb" alatt a végén.
 * Ugyanaz a sorrend és ugyanazok a feliratok, mint a PDF-en (`sheetPhotoGroups` az API-ban), a közös csomagból. Ha egyik csatolmánynak
 * sincs fázisa, EGY csoport, cím nélkül: a régi lapok galériája nem változik.
 */
export function attachmentPhaseGroups(
  items: readonly WorksheetDocumentSummary[],
): { title: string | null; items: WorksheetDocumentSummary[] }[] {
  if (!items.some((item) => item.phase))
    return [{ title: null, items: [...items] }];
  const groups: { title: string | null; items: WorksheetDocumentSummary[] }[] =
    WORKSHEET_PHOTO_PHASES.map((phase) => ({
      title: worksheetPhotoPhaseLabel[phase],
      items: items.filter((item) => item.phase === phase),
    }));
  groups.push({ title: "Egyéb", items: items.filter((item) => !item.phase) });
  return groups.filter((group) => group.items.length > 0);
}
