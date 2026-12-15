"use client";

import { uploadAccept } from "@acropora/types";
import { useEffect, useState } from "react";

/**
 * THE PHOTOS OF ONE ITEM ROW, BEFORE THE SAVE (beszerzes-kep): chosen here, held in the form, uploaded after the create to the created
 * item. A small preview of each, and a remove button; a file over the size limit or past the count is refused here, with a reason, so
 * the save does not fail on it later.
 */
export function SourcingPhotoPicker({
  label,
  files,
  max,
  maxBytes,
  disabled,
  onChange,
}: {
  /** The group's name for a screen reader ("2. tétel képei"). */
  label: string;
  files: readonly File[];
  max: number;
  maxBytes: number;
  disabled?: boolean;
  onChange: (files: File[]) => void;
}) {
  const [refused, setRefused] = useState<string | null>(null);

  const add = (chosen: File[]) => {
    const tooBig = chosen.filter((file) => file.size > maxBytes);
    const fitting = chosen.filter((file) => file.size <= maxBytes);
    const room = Math.max(0, max - files.length);
    const reasons = [
      ...tooBig.map(
        (file) =>
          `${file.name}: nagyobb, mint ${Math.round(maxBytes / 1024 / 1024)} MB.`,
      ),
      ...(fitting.length > room
        ? [`Egy tételhez legfeljebb ${max} kép csatolható.`]
        : []),
    ];
    setRefused(reasons.length ? reasons.join(" ") : null);
    onChange([...files, ...fitting.slice(0, room)]);
  };

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      {files.length ? (
        <ul className="flex flex-wrap gap-2">
          {files.map((file, index) => (
            <li
              key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
              className="relative"
            >
              <Preview file={file} />
              <button
                type="button"
                aria-label={`${file.name} eltávolítása`}
                disabled={disabled}
                onClick={() => {
                  setRefused(null);
                  onChange(files.filter((_, at) => at !== index));
                }}
                className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full bg-white text-sm font-semibold text-pilot-grey-900 shadow ring-1 ring-pilot-grey-300 hover:bg-pilot-grey-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pilot-aqua-500"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length < max ? (
        <label
          className="flex h-11 w-fit cursor-pointer items-center rounded-lg border-2 border-dashed border-pilot-grey-300 bg-white px-4 text-sm text-pilot-grey-600 transition-colors focus-within:ring-2 focus-within:ring-pilot-aqua-500 hover:border-pilot-aqua-400 hover:text-pilot-aqua-700"
          aria-disabled={disabled}
        >
          + kép
          <input
            type="file"
            multiple
            accept={uploadAccept(["jpeg", "png"])}
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              const chosen = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (chosen.length) add(chosen);
            }}
          />
        </label>
      ) : null}
      {refused ? (
        <p role="alert" className="text-sm text-pilot-red-700">
          {refused}
        </p>
      ) : null}
    </div>
  );
}

/** The chosen file's own bytes as a small tile; the object URL goes when the tile does. */
function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable remote image
    <img
      src={url}
      alt={file.name}
      className="h-20 w-20 rounded-md object-cover ring-1 ring-pilot-grey-200"
    />
  ) : (
    <span className="block h-20 w-20 rounded-md bg-pilot-grey-100" />
  );
}
