"use client";

import { UPLOADED_FILE_TYPES, type UploadedFileKind } from "@acropora/types";
import { useState, type DragEvent } from "react";

/**
 * A FÁJL BEHÚZÁSA EGY FELTÖLTŐ MEZŐRE, EGY HELYEN (task t-20261202-karbantartas-foto-behuzas; Balázs 2026-12-02 11:40 UTC: „a
 * karbantartashoz nem lehet behuzni a fotot csak tallozni”). A lap fotó-kártyája (#3136) és a két egyfájlos mező (a külső
 * szerviz munkalap, az aláírt teljesítési igazolás) ugyanezt használja:
 *
 * - csak a FÁJLT vivő húzás jelöl ki (egy lapon belül húzott bélyegkép nem);
 * - a gyerek-elemek közötti mozgás nem kapcsolja ki a kijelölést (`relatedTarget` a zónán belül);
 * - kikapcsolva (nincs jog, épp feltölt) a zóna nem fogad, és a böngésző a ledobott fájlt a saját módján kezeli.
 *
 * A típus-ellenőrzés a hívóé (`splitByKinds`): a tallózó ablak az `accept` szerint szűr, a behúzás nem.
 */
export function useFileDrop(
  onFiles: (files: File[]) => void,
  enabled = true,
): {
  dragging: boolean;
  handlers: {
    onDragOver?: (event: DragEvent<HTMLElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLElement>) => void;
    onDrop?: (event: DragEvent<HTMLElement>) => void;
  };
} {
  const [dragging, setDragging] = useState(false);
  if (!enabled) return { dragging: false, handlers: {} };
  return {
    dragging,
    handlers: {
      onDragOver: (event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false);
      },
      onDrop: (event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        onFiles(Array.from(event.dataTransfer.files));
      },
    },
  };
}

/** A kijelölt zóna: szaggatott aqua keret és halvány aqua háttér (a #3136 fotó-kártyájáé). */
export const DROP_ZONE_ACTIVE =
  "bg-pilot-aqua-50 outline-2 -outline-offset-4 outline-dashed outline-pilot-aqua-500";

/** A megadott fajták szerint: ami feltölthető, és ami kimarad (a szerver is ugyanezt a táblát olvassa). */
export function splitByKinds(
  files: readonly File[],
  kinds: readonly UploadedFileKind[],
): { accepted: File[]; skipped: File[] } {
  const types: readonly string[] = kinds.flatMap(
    (kind) => UPLOADED_FILE_TYPES[kind].mimetypes,
  );
  return {
    accepted: files.filter((file) => types.includes(file.type)),
    skipped: files.filter((file) => !types.includes(file.type)),
  };
}

/**
 * Egyfájlos mezőre húzott fájlok: egyetlen, a fajtáknak megfelelő fájl, vagy a hiba szövege. Több fájlból nem választunk
 * találomra.
 */
export function singleDroppedFile(
  files: readonly File[],
  kinds: readonly UploadedFileKind[],
  kindsText: string,
): { file: File } | { error: string } {
  if (files.length !== 1) return { error: "Ide egyszerre egy fájlt húzz." };
  const { accepted } = splitByKinds(files, kinds);
  return accepted[0]
    ? { file: accepted[0] }
    : { error: `Csak ${kindsText} tölthető fel ide: ${files[0]!.name}.` };
}
