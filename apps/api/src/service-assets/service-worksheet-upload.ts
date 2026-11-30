/**
 * A SZERVIZBEN KELETKEZETT KÜLSŐ MUNKALAP FELTÖLTÉSÉNEK SZABÁLYA (kártya e8d15fd8), adatbázis nélkül, hogy tesztelhető legyen. A munkalap az eszköz belső irata (a partner nem látja), csak belső
 * író tölti fel, a karbantartási laphoz kötve, és az eszköz a laphoz tartozzon. A `serviceJobId` más fajtával értelmetlen, ezért elutasítjuk, nem hallgatjuk el.
 */
export type ServiceWorksheetUploadRefusal =
  | "NOT_INTERNAL"
  | "MISSING_JOB"
  | "ASSET_NOT_ON_JOB"
  | "JOB_WITHOUT_SERVICE_WORKSHEET";

export function serviceWorksheetUploadRefusal(input: {
  type: string;
  serviceJobId: string | null | undefined;
  internal: boolean;
  /** Csak akkor számít, ha a lap meg van adva: az eszköz a karbantartási laphoz tartozik-e. */
  assetOnJob: boolean;
}): ServiceWorksheetUploadRefusal | null {
  if (input.type === "SERVICE_WORKSHEET") {
    if (!input.internal) return "NOT_INTERNAL";
    if (!input.serviceJobId) return "MISSING_JOB";
    if (!input.assetOnJob) return "ASSET_NOT_ON_JOB";
    return null;
  }
  return input.serviceJobId ? "JOB_WITHOUT_SERVICE_WORKSHEET" : null;
}

export const SERVICE_WORKSHEET_REFUSAL_MESSAGES: Record<
  ServiceWorksheetUploadRefusal,
  string
> = {
  NOT_INTERNAL: "Szerviz munkalapot csak a szerviz tölthet fel.",
  MISSING_JOB: "A szerviz munkalaphoz meg kell adni a karbantartási lapot.",
  ASSET_NOT_ON_JOB: "Az eszköz nem tartozik ehhez a karbantartási laphoz.",
  JOB_WITHOUT_SERVICE_WORKSHEET:
    "A karbantartási lap csak szerviz munkalap feltöltésénél adható meg.",
};
