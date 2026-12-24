"use client";

import {
  ICP_LETTER_TITLES,
  icpLetterSections,
  type IcpLetterSection,
  type IcpLetterView,
} from "@acropora/types";
import { Alert, PilotSection } from "@acropora/ui";
import { useState, type ReactNode } from "react";

import { PilotBadge, PilotButton } from "@/components/pilot/pilot-ui";
import { icpReportsApi } from "@/lib/api/icp-reports";

/**
 * THE LABORATORY'S LETTER (card d9f9761f), at the top of the organic report: the summary and the laboratory's suggestion open, the
 * rest and the English letter folded. The Hungarian text is an AI draft until a person approves it; the server gives the draft to
 * staff only. The suggestion stays the laboratory's words: no task and no product link comes of it.
 */
export function IcpLetterCard({
  token,
  reportId,
  initial,
}: {
  token: string;
  reportId: string;
  initial: IcpLetterView;
}) {
  const [letter, setLetter] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const staff = letter.staff;
  const draft = staff?.draftText ?? null;
  const shown = draft ?? letter.approvedText;
  const pending = draft !== null && draft !== letter.approvedText;
  const sections = shown ? icpLetterSections(shown) : [];
  const open = sections.filter(
    (s) => s.key === null || s.key === "summary" || s.key === "advice",
  );
  const folded = sections.filter((s) => !open.includes(s));

  const run = async (action: () => Promise<IcpLetterView>) => {
    setBusy(true);
    setError(null);
    try {
      setLetter(await action());
      setEditing(null);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A művelet nem sikerült.",
      );
    } finally {
      setBusy(false);
    }
  };
  const request = () => run(() => icpReportsApi.requestLetter(token, reportId));
  const save = () =>
    run(() =>
      icpReportsApi.saveLetter(token, reportId, {
        text: editing!,
        expectedUpdatedAt: staff!.updatedAt,
      }),
    );
  const approve = () =>
    run(() =>
      icpReportsApi.approveLetter(token, reportId, {
        expectedUpdatedAt: staff!.updatedAt,
      }),
    );

  const badge = pending ? (
    <PilotBadge variant="amber">Vázlat: AI írta, jóváhagyásra vár</PilotBadge>
  ) : letter.approvedText ? (
    <PilotBadge variant="success">
      Jóváhagyva
      {letter.approvedByName ? ` · ${letter.approvedByName}` : ""}
    </PilotBadge>
  ) : null;

  const actions = !staff?.canEdit ? null : editing !== null ? (
    <>
      <PilotButton
        onClick={() => void save()}
        disabled={busy || !editing.trim()}
      >
        Mentés
      </PilotButton>
      <PilotButton
        variant="ghost"
        onClick={() => setEditing(null)}
        disabled={busy}
      >
        Mégse
      </PilotButton>
    </>
  ) : draft === null ? (
    <PilotButton onClick={() => void request()} disabled={busy}>
      {busy ? "Kérés…" : "Magyar vázlat kérése"}
    </PilotButton>
  ) : (
    <>
      {pending ? (
        <PilotButton onClick={() => void approve()} disabled={busy}>
          Jóváhagyom
        </PilotButton>
      ) : null}
      <PilotButton
        variant="secondary"
        onClick={() => setEditing(draft)}
        disabled={busy}
      >
        Szerkesztés
      </PilotButton>
      <PilotButton
        variant="ghost"
        onClick={() => void request()}
        disabled={busy}
      >
        {busy ? "Kérés…" : "Új vázlat kérése"}
      </PilotButton>
    </>
  );

  return (
    <PilotSection
      title="A labor levele, magyarul"
      action={
        badge || actions ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {badge}
            {actions}
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {error ? (
          <Alert variant="danger" title="Hiba történt" description={error} />
        ) : null}
        {editing !== null ? (
          <textarea
            aria-label="Az összefoglaló szövege"
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
            rows={14}
            maxLength={10000}
            className="w-full rounded-lg border border-pilot-grey-500 bg-white px-3 py-2 text-sm text-pilot-grey-900"
          />
        ) : shown ? (
          <>
            {open.map((section, index) => (
              <Section key={index} section={section} />
            ))}
            {folded.length ? (
              <Fold
                title="Teljes összefoglaló"
                aside={folded
                  .map((s) => ICP_LETTER_TITLES[s.key!].toLowerCase())
                  .join(", ")}
              >
                <div className="space-y-4">
                  {folded.map((section, index) => (
                    <Section key={index} section={section} />
                  ))}
                </div>
              </Fold>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-pilot-grey-600">
            Még nincs magyar összefoglaló.
          </p>
        )}
        <Fold title="Eredeti levél (angol)" aside="a megszólítás nélkül">
          <English text={letter.original} />
        </Fold>
        {staff?.aiInput ? (
          <Fold
            title="Ezt kapta az AI"
            aside="a nevek helyén [név]; jóváhagyás előtt nézd meg"
          >
            <English text={staff.aiInput} />
          </Fold>
        ) : null}
      </div>
    </PilotSection>
  );
}

function Section({ section }: { section: IcpLetterSection }) {
  return (
    <div
      className={
        section.key === "advice"
          ? "rounded-xl bg-pilot-grey-50 px-4 py-3"
          : undefined
      }
    >
      {section.key ? (
        <h3 className="text-sm font-semibold text-pilot-grey-900">
          {ICP_LETTER_TITLES[section.key]}
        </h3>
      ) : null}
      <p className="mt-1 whitespace-pre-line break-words text-sm leading-6 text-pilot-grey-800">
        {section.text}
      </p>
    </div>
  );
}

function English({ text }: { text: string }) {
  return (
    <p
      lang="en"
      className="whitespace-pre-line break-words text-sm leading-6 text-pilot-grey-700"
    >
      {text}
    </p>
  );
}

function Fold({
  title,
  aside,
  children,
}: {
  title: string;
  aside: string;
  children: ReactNode;
}) {
  return (
    <details className="rounded-lg border border-pilot-grey-200">
      <summary className="cursor-pointer rounded-lg px-4 py-2.5 text-sm font-medium text-pilot-grey-900 outline-none focus-visible:ring-2 focus-visible:ring-pilot-aqua-700">
        {title}
        <span className="ml-2 font-normal text-pilot-grey-500">{aside}</span>
      </summary>
      <div className="px-4 pb-3 pt-1">{children}</div>
    </details>
  );
}
