"use client";

import {
  Alert,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotFormField,
  Skeleton,
} from "@acropora/ui";
import { useCallback, useEffect, useState } from "react";

import {
  knowledgeBaseApi,
  type ResearchQuestionRow,
} from "@/lib/api/knowledge-base";

/** A felderítő futás állapota szóval; ismeretlen állapotnál a nyers érték (egy újabb API ne törje el a sort). */
export const RUN_STATUS_LABELS: Record<string, string> = {
  RUNNING: "Felderítés fut",
  FINISHED: "Felderítés kész",
  LIMIT_REACHED: "Felderítés a keretnél megállt",
  INCOMPLETE: "Felderítés hiányos",
  FAILED: "Felderítés elbukott",
};

/** A kifejezések sorokból: üres sor kimarad, a sorrend marad. */
export function termsFromLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * A KUTATÁSI KÉRDÉSEK AZ ÁTTEKINTŐN (kártya 77f91576, R1). Az „Új kutatási kérdés” gomb egy űrlapot nyit (kérdés, és soronként
 * egy angol keresőkifejezés); a mentés a kérdést eltárolja, és a kifejezésekkel elindítja a felderítést. Ha a felderítés nem
 * indulhat (kikapcsolva, vagy már fut egy), a kérdés megmarad, a válasz kimondja az okot, és a kérdés sorából később indítható.
 * A gomb és az indítás a felderítés jogával (`knowledge.research.run`) látszik; a lista a `knowledge.view` joggal.
 */
export function ResearchQuestionsSection({
  token,
  canRun,
}: {
  token: string;
  canRun: boolean;
}) {
  const [rows, setRows] = useState<ResearchQuestionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [termsText, setTermsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    variant: "info" | "danger";
    title: string;
    description: string;
  } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setError(null);
      try {
        setRows(await knowledgeBaseApi.researchQuestions(token, signal));
      } catch (caught) {
        if ((caught as Error)?.name === "AbortError") return;
        setError((caught as Error)?.message ?? "Ismeretlen hiba.");
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const save = async () => {
    setSaving(true);
    setFormError(null);
    try {
      const created = await knowledgeBaseApi.createResearchQuestion(token, {
        question: question.trim(),
        searchTerms: termsFromLines(termsText),
      });
      setNotice(
        created.discovery.started
          ? {
              variant: "info",
              title: "A kérdés mentve, a felderítés elindult",
              description:
                "A talált publikációk a Források fülön jelennek meg, amint a futás véget ér.",
            }
          : {
              variant: "info",
              title: "A kérdés mentve, a felderítés most nem indult el",
              description: `${created.discovery.reason} A kérdés sorából később elindíthatod.`,
            },
      );
      setFormOpen(false);
      setQuestion("");
      setTermsText("");
      await load();
    } catch (caught) {
      setFormError((caught as Error)?.message ?? "A kérdés nem menthető.");
    } finally {
      setSaving(false);
    }
  };

  const start = async (row: ResearchQuestionRow) => {
    setStarting(row.id);
    setNotice(null);
    try {
      await knowledgeBaseApi.startQuestionDiscovery(token, row.id);
      setNotice({
        variant: "info",
        title: "A felderítés elindult",
        description: row.question,
      });
      await load();
    } catch (caught) {
      setNotice({
        variant: "danger",
        title: "A felderítés nem indult el",
        description: (caught as Error)?.message ?? "Ismeretlen hiba.",
      });
    } finally {
      setStarting(null);
    }
  };

  return (
    <section className="space-y-3" aria-labelledby="kutatasi-kerdesek">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="kutatasi-kerdesek"
          className="text-xl font-semibold text-pilot-grey-900"
        >
          Kutatási kérdések
        </h2>
        {canRun && !formOpen ? (
          <PilotButton variant="primary" onClick={() => setFormOpen(true)}>
            Új kutatási kérdés
          </PilotButton>
        ) : null}
      </div>

      {notice ? (
        <Alert
          variant={notice.variant}
          title={notice.title}
          description={notice.description}
        />
      ) : null}

      {formOpen ? (
        <PilotCard className="space-y-4 p-5">
          <PilotFormField
            label="Kérdés"
            htmlFor="kutatasi-kerdes"
            help="Egy-két mondat: mire keresünk választ a szakirodalomban."
            required
          >
            <textarea
              id="kutatasi-kerdes"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              rows={2}
              maxLength={500}
              className="w-full rounded-lg border border-pilot-grey-200 bg-white px-3 py-2 text-sm text-pilot-grey-900"
            />
          </PilotFormField>
          <PilotFormField
            label="Keresőkifejezések"
            htmlFor="kutatasi-kifejezesek"
            help="Soronként egy angol kifejezés, legfeljebb öt; vessző és | nélkül. Mindegyikkel az OpenAlexben és az Europe PMC-ben keresünk."
            required
          >
            <textarea
              id="kutatasi-kifejezesek"
              value={termsText}
              onChange={(event) => setTermsText(event.target.value)}
              rows={4}
              className="w-full rounded-lg border border-pilot-grey-200 bg-white px-3 py-2 text-sm text-pilot-grey-900"
            />
          </PilotFormField>
          {formError ? (
            <Alert
              variant="danger"
              title="A kérdés nem menthető"
              description={formError}
            />
          ) : null}
          <div className="flex flex-wrap gap-3">
            <PilotButton
              variant="primary"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? "Mentés…" : "Mentés és felderítés indítása"}
            </PilotButton>
            <PilotButton
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
            >
              Mégse
            </PilotButton>
          </div>
        </PilotCard>
      ) : null}

      {error ? (
        <Alert
          variant="danger"
          title="A kutatási kérdések nem tölthetők be"
          description={error}
          action={
            <PilotButton
              variant="secondary"
              size="action"
              onClick={() => void load()}
            >
              Újra
            </PilotButton>
          }
        />
      ) : rows === null ? (
        <div role="status" aria-label="Kérdések betöltése">
          <Skeleton className="h-20 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-pilot-grey-600">
          Még nincs kutatási kérdés.
          {canRun ? " Az „Új kutatási kérdés” gombbal indíthatsz egyet." : ""}
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Kutatási kérdések">
          {rows.map((row) => (
            <li key={row.id}>
              <PilotCard className="space-y-2 p-5">
                <h3 className="text-base font-semibold text-pilot-grey-900">
                  {row.question}
                </h3>
                <p className="text-xs text-pilot-grey-600">
                  {row.searchTerms.join(" · ")}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <PilotBadge
                    variant={
                      row.latestRun === null
                        ? "grey"
                        : row.latestRun.status === "FAILED"
                          ? "amber"
                          : row.latestRun.status === "RUNNING"
                            ? "teal"
                            : "success"
                    }
                  >
                    {row.latestRun === null
                      ? "Felderítés még nem indult"
                      : (RUN_STATUS_LABELS[row.latestRun.status] ??
                        row.latestRun.status)}
                  </PilotBadge>
                  {row.latestRun && row.latestRun.status !== "RUNNING" ? (
                    <span className="text-xs text-pilot-grey-600">
                      {row.latestRun.sourcesCreated} új forrás
                    </span>
                  ) : null}
                  {canRun && row.latestRun?.status !== "RUNNING" ? (
                    <PilotButton
                      variant="secondary"
                      size="action"
                      disabled={starting !== null}
                      onClick={() => void start(row)}
                    >
                      {starting === row.id
                        ? "Indítás…"
                        : row.latestRun === null
                          ? "Felderítés indítása"
                          : "Felderítés újra"}
                    </PilotButton>
                  ) : null}
                </div>
              </PilotCard>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
