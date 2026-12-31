"use client";

import {
  worksheetIssuedSheetLabel,
  type WorksheetDocumentSummary,
} from "@acropora/types";
import { DOCUMENT_UPLOAD_LIMITS, uploadAccept } from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

import { worksheetsApi } from "@/lib/api/worksheets";
import { ServiceDocumentGallery } from "@/components/service/service-document-gallery";
import { splitWorksheetDocuments } from "./worksheet-issued-sheet";
import { planUploadBatches, uploadSizeLabel } from "./worksheet-upload-batches";
import { attachmentPhaseGroups } from "./worksheet-photo-phases";
import {
  PilotButton,
  PilotCard,
  PilotCardHeader,
} from "@/components/pilot/pilot-ui";

/**
 * A MUNKALAP CSATOLMANYAI A WEBES LAPON.
 *
 * === A MERT HIANY, 2026-09-17 ===
 *
 * Balazs szava: "a feltoltott fenykepek sehol nem jelnnek meg. marmint nem
 * tudom megnezni se a mobil appban se a weben."
 *
 * A munkalap webes reszletlapjan a "documents" szo EGYSZER SEM fordult elo:
 * nem szakasz-javitas volt, hanem szakasz-hiany. A vegpontok
 * (`GET :id/documents` es `GET :id/documents/:documentId`) 2026-09-03 ota
 * allnak, es a webes lap egyiket sem hivta -- a helyszinrol feltoltott fenykep
 * SEHOL nem latszott.
 *
 * === A GALERIA KOZOS KOMPONENS, NEM MASOLAT ===
 *
 * A `components/service/service-document-gallery.tsx` murena munkaja
 * (2026-09-17, a hibajegy lapjara), es kifejezetten azert all a kozos mappaban,
 * hogy a munkalap is hasznalhassa. A csempek, az objektum-URL kezelese, a
 * korlatozott parhuzamossag es a nagyitas mind ott all -- itt csak a HIVAS.
 *
 * === TORLES ITT NINCS, ES EZ MERES, NEM MULASZTAS ===
 *
 * A munkalapon NINCS torlo vegpont (a controlleren `Post`, ket `Get` es egy
 * `Patch` all, `Delete` nem). A galeria ezert `onDelete` NELKUL hivodik: a jog
 * hianya ott a FUGGVENY hianya, nem egy `false` zaszlo -- igy a galeria nem tud
 * "torol, de le van tiltva" allapotba kerulni, es nem igerunk olyan gombot,
 * ami a szerveren nem letezik.
 */
/**
 * A KIADOTT LAP FAJTÁJA A FELIRATA (picasso képernyő-leltára, 2026-11-25, f0b70dbd; Balázs 2026-11-30 19:42 UTC, acrobot döntése): egy verzióhoz
 * a szerver CSAK a végleges (aláírt) lapot listázza, ha van; az aláírás előtt a lezáráskori áll, „Aláírásra vár" felirattal. A felirat a közös
 * csomagból jön (`worksheetIssuedSheetLabel`), a partner portállal egy forrásból.
 */
export function issuedSheetLabel(
  item: WorksheetDocumentSummary,
): string | null {
  return worksheetIssuedSheetLabel(item.type);
}

export function WorksheetDocuments({
  worksheetId,
  token,
  canView,
  canRegenerate = false,
  canUpload = false,
}: {
  worksheetId: string;
  token: string;
  canView: boolean;
  /** A kiadott PDF újragenerálása kezelői jog (a lap kezelője); a partner oldalán nincs ilyen. */
  canRegenerate?: boolean;
  /**
   * Fotó vagy fájl csatolása a webről (Luca, 2026-12-11): a lap kezelője (SERVICE_MANAGE). Aláírt lapon is: a szerver (`POST :id/documents`) nem tiltja, és a csatolmány állomány a lapon, nem a lap tartalma. A partner
   * portálnak nincs ilyen, az alapérték hamis.
   */
  canUpload?: boolean;
}) {
  const [items, setItems] = useState<WorksheetDocumentSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  /**
   * AZ UJRATOLTES NEM TOROLHETI A FELTOLTES EREDMENYET (merve a stage-en, 2026-12-11): a feltoltes vegi `load()` siker eseten `setError(null)`-t hiv,
   * es a kozos `error` mezovel a "nem kerult feltoltesre" es a szerver hibaszovege is eltunt, mielott barki elolvashatta volna. A feltoltes
   * sajat uzenete ezert KULON allapot, amit a lista betoltese nem er el.
   */
  const [uploadMessages, setUploadMessages] = useState<
    { tone: "ok" | "problem"; text: string }[]
  >([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      try {
        const response = await worksheetsApi.documents(
          token,
          worksheetId,
          signal,
        );
        setItems(response.items);
        setError(null);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        /**
         * A HIBA NEM UGYANAZ, MINT AZ URES LISTA. Egy kozos "nincs csatolmany"
         * mondat azt ALLITANA, hogy nincs -- holott ilyenkor csak nem tudjuk,
         * es a kezelo hiaba varna.
         */
        setError(
          cause instanceof Error
            ? cause.message
            : "A csatolmányok nem tölthetők be.",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, token, worksheetId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!canView) return null;

  const { issued, attachments } = splitWorksheetDocuments(items);

  /**
   * A KET SZAKASZ UGYANAZT A GALERIAT ES UGYANAZT A LETOLTESI UTAT HASZNALJA.
   *
   * A szetvalasztas a MEGJELENITESROL szol, nem az elerésről: a kiadott lap ma
   * is letoltheto a meglevo vegponton at, es ez a valtozas azt NEM irja at.
   */
  const galeria = (
    sorok: WorksheetDocumentSummary[],
    ures: string,
    itemLabel?: (item: WorksheetDocumentSummary) => string | null,
  ) => (
    <ServiceDocumentGallery
      items={sorok}
      itemLabel={itemLabel}
      loadBlob={(documentId) =>
        worksheetsApi.downloadDocumentThumbnail(token, worksheetId, documentId)
      }
      onDownload={(item) => void mentes(item)}
      emptyText={ures}
    />
  );

  return (
    <>
      {/*
        A KIADOTT LAP SAJAT SZAKASZT KAP (acrobot dontese, 2026-09-18).

        KET INDOK: a csatolmany az, amit VALAKI FELTOLTOTT, a lap az, amit a
        RENDSZER ADOTT KI -- egy listaban a felhasznalo nem tudja megmondani,
        melyik a hiteles peldany, es epp erre a fajlra fog a partner hivatkozni.
        A masodik merve van: a munkalap-oldal nem ad torles-gombot, tehat ez
        volt az EGYETLEN fajl a panelben, amit nem lehet eltavolitani.

        A SZAKASZ AKKOR IS ALL, HA MEG URES: piszkozat lapnal meg nincs kiadott
        peldany, es a mondat megmondja, mikor lesz. Elrejtve a felhasznalo nem
        tudna, hova fog kerulni.
      */}
      {/*
        A HIBA EGYSZER ALL, A KET SZAKASZ FOLOTT -- ES EZT EGY MEGLEVO ALLITAS
        KENYSZERITETTE KI.

        Eloszor mind a ket panelbe betettem, es a "betoltesi hibat
        megkulonbozteti az ures listatol" teszt kipirosodott: ket azonos szoveg
        allt a kepernyon. Egy lekeres bukott el, tehat EGY mondat jar rola --
        ket panel meg nem ket hiba.
      */}
      {error ? (
        <p className="mb-3 text-sm font-medium text-rose-600">{error}</p>
      ) : null}
      <PilotCard>
        <PilotCardHeader
          title="A kiadott munkalap"
          action={
            canRegenerate && issued.length > 0 ? (
              <PilotButton
                variant="secondary"
                size="regular"
                disabled={regenerating}
                onClick={() => void ujragenerals()}
              >
                PDF újragenerálása
              </PilotButton>
            ) : undefined
          }
        />
        <div className="p-5">
          {notice ? (
            <p className="mb-3 text-sm text-pilot-grey-700">{notice}</p>
          ) : null}
          {error ? null : loading ? (
            <p className="text-sm text-dusk-500">A kiadott lap töltődik…</p>
          ) : (
            galeria(
              issued,
              "Ez a munkalap még nincs lezárva, ezért kiadott példány sem készült róla.",
              issuedSheetLabel,
            )
          )}
        </div>
      </PilotCard>
      <PilotCard>
        <PilotCardHeader
          title="Csatolmányok"
          action={
            canUpload ? (
              <>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  className="hidden"
                  data-testid="worksheet-upload-input"
                  accept={uploadAccept(["jpeg", "png", "pdf"])}
                  onChange={(event) => {
                    const chosen = Array.from(event.target.files ?? []);
                    // the same file can be chosen again after a failure
                    event.target.value = "";
                    if (chosen.length > 0) void feltoltes(chosen);
                  }}
                />
                <PilotButton
                  variant="secondary"
                  size="regular"
                  disabled={uploading}
                  onClick={() => fileInput.current?.click()}
                >
                  {uploading ? "Feltöltés…" : "Fotó vagy fájl csatolása"}
                </PilotButton>
              </>
            ) : undefined
          }
        />
        <div className="p-5">
          {uploadMessages.map((message) => (
            <p
              key={message.text}
              role={message.tone === "problem" ? "alert" : "status"}
              className={`mb-3 text-sm ${message.tone === "problem" ? "font-medium text-rose-600" : "text-pilot-grey-700"}`}
            >
              {message.text}
            </p>
          ))}
          {error ? null : loading ? (
            <p className="text-sm text-dusk-500">A csatolmányok töltődnek…</p>
          ) : (
            // a karbantartási fotók fázis szerint (593d8014); fázis nélküli lapon egy csoport, cím nélkül, mint eddig
            attachmentPhaseGroups(attachments).map((group) => (
              <div key={group.title ?? "osszes"} className="mb-4 last:mb-0">
                {group.title ? (
                  <h3 className="mb-2 text-sm font-semibold text-pilot-grey-700">
                    {group.title}
                  </h3>
                ) : null}
                {galeria(
                  group.items,
                  "Ehhez a munkalaphoz még nincs fénykép vagy fájl csatolva.",
                )}
              </div>
            ))
          )}
        </div>
      </PilotCard>
    </>
  );

  /**
   * FOTO VAGY FAJL CSATOLASA (Luca, 2026-12-11). A fenykepek (`PHOTO`) es a PDF (`OTHER`) KULON keresben mennek, mert egy keresnek egy fajtaja van.
   * A kijelolest KOTEGEKRE bontjuk (`planUploadBatches`): egy keres legfeljebb tiz fajl, es a proxy hatara ala marad, kulonben a proxy 413-mal
   * eldobja az EGESZ keresett, es egy fajl sem megy fel (barracuda, #3415). A tiz megabajtnal nagyobb fajl el sem indul: a nevevel es
   * meretevel kimondjuk, a tobbi felmegy. Az elso hiba megallitja a sort; a hiba a SZERVER SZOVEGE, mellette a mar felment fajlok szama.
   */
  async function feltoltes(files: File[]) {
    if (uploading) return;
    setUploading(true);
    setNotice(null);
    setUploadMessages([]);
    const photos = planUploadBatches(
      files.filter((file) => file.type.startsWith("image/")),
    );
    const others = planUploadBatches(
      files.filter((file) => !file.type.startsWith("image/")),
    );
    const skipped = [...photos.tooLarge, ...others.tooLarge];
    const skippedText =
      skipped.length > 0
        ? `Nem került feltöltésre (a fájlonkénti határ ${uploadSizeLabel(DOCUMENT_UPLOAD_LIMITS.fileSizeBytes)}): ${skipped
            .map((file) => `${file.name} (${uploadSizeLabel(file.size)})`)
            .join(", ")}.`
        : null;
    let uploaded = 0;
    try {
      for (const [type, batches] of [
        ["PHOTO", photos.batches],
        ["OTHER", others.batches],
      ] as const) {
        for (const batch of batches) {
          uploaded += (
            await worksheetsApi.uploadDocuments(token, worksheetId, type, batch)
          ).length;
        }
      }
      setUploadMessages([
        ...(uploaded > 0
          ? [
              {
                tone: "ok" as const,
                text:
                  uploaded === 1
                    ? "1 fájl csatolva."
                    : `${uploaded} fájl csatolva.`,
              },
            ]
          : []),
        ...(skippedText
          ? [{ tone: "problem" as const, text: skippedText }]
          : []),
      ]);
    } catch (cause) {
      const message =
        cause instanceof Error && cause.message
          ? cause.message
          : "A feltöltés nem sikerült.";
      setUploadMessages([
        {
          tone: "problem",
          text:
            uploaded > 0
              ? `${message} (${uploaded} fájl már felkerült, azokat ne töltsd fel újra.)`
              : message,
        },
        ...(skippedText
          ? [{ tone: "problem" as const, text: skippedText }]
          : []),
      ]);
    } finally {
      setUploading(false);
      // the list shows what is there now, after a success and after a failure alike
      if (uploaded > 0 || !skippedText) await load();
    }
  }

  /**
   * A KIADOTT PDF UJRAGENERALASA (kartya 47e07a53). A gomb a hivas alatt tiltott (dupla kattintas), siker utan a lista ujratoltodik: a regi peldany a Csatolmanyok kozott jelenik meg.
   * A "nem valtozott" es a "megtortent" KULON mondat: az elso azt mondja, hogy a lap mar a mostani elrendezes szerinti.
   */
  async function ujragenerals() {
    if (regenerating) return;
    setRegenerating(true);
    setNotice(null);
    try {
      const result = await worksheetsApi.regenerateIssuedSheet(
        token,
        worksheetId,
      );
      setNotice(
        result.changed
          ? "A PDF újragenerálva a mostani elrendezéssel. A korábbi példány a Csatolmányok között marad."
          : "A PDF már a mostani elrendezésű, nem változott semmi.",
      );
      setError(null);
      if (result.changed) await load();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A PDF újragenerálása nem sikerült.",
      );
    } finally {
      setRegenerating(false);
    }
  }

  /**
   * A LETOLTES UGYANAZT A BLOBOT HASZNALJA, amit a galeria a csempehez: egy
   * masodik keres ugyanazert a fajlert ket letoltest jelentene ugyanarra a
   * gombnyomasra.
   */
  async function mentes(item: WorksheetDocumentSummary) {
    try {
      const blob = await worksheetsApi.downloadDocument(
        token,
        worksheetId,
        item.id,
      );
      const url = URL.createObjectURL(blob);
      const horgony = document.createElement("a");
      horgony.href = url;
      horgony.download = item.fileName;
      horgony.click();
      /**
       * AZ OBJEKTUM-URL-T VISSZA KELL VONNI, kulonben a bongeszo a LAP
       * ELETERE megtartja a blobot a memoriaban. A hiba nema: a letoltes
       * mukodik, a bongeszo lassul.
       */
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A csatolmány nem tölthető le.",
      );
    }
  }
}
