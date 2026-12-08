"use client";
import {
  Alert,
  ConfirmDialog,
  PAGE_GUTTER_X,
  PageHeader,
  PilotButton,
  PilotFileInput,
  PilotInput,
  Textarea,
} from "@acropora/ui";
import {
  followSpeech,
  hasPermission,
  parsePrompterScript,
  PERMISSIONS,
  prompterLineOf,
  prompterNextLineStart,
  prompterPreviousLineStart,
  type PrompterScript,
} from "@acropora/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotThemeRoot } from "@/components/pilot/pilot-ui";
import {
  useSpeechFollow,
  type SpeechFollowError,
  type SpeechFollowState,
} from "./use-speech-follow";
import { useVoiceLevel, type VoiceLevelState } from "./use-voice-level";
import { useScriptLibrary } from "./use-script-library";
import { useWakeLock } from "./use-wake-lock";

/**
 * SÚGÓ: THE OS'S OWN TELEPROMPTER (task os-sugo-hangkovetes; Balázs, 2026-12-07 19:24 UTC: "nekem a hangos tetszene es iphonera es
 * ipadre is"). For the recordings: an iPad or an iPhone behind the beam-splitter glass in front of the camera.
 *
 * Two views. The EDITOR takes the text (pasted, or a teleprompter.txt file: "=== FEJEZET ===", "[SZÜNET]") and the settings. The PROMPTER
 * is the whole screen, black: large text, the line to read next highlighted and held at a third of the height, optionally mirrored for
 * the glass. It follows the voice (the browser's speech recogniser in Hungarian, `followSpeech` placing the speaker in the text), or
 * scrolls by hand at a set speed. The keys are the remote's and the page-turner pedal's (both report as a keyboard): Space or Enter starts
 * and stops, the down/right arrows and Page Down step a line on, the up/left arrows and Page Up a line back, Escape returns to the editor.
 *
 * The right is the Mediatár's (`mediatar.view`): the recordings' people already have it; no new right was made. The text stays in this
 * browser (localStorage), nowhere else.
 */
const STORAGE_KEY = "acropora.sugo.v1";
const ANCHOR = 0.32; // the highlighted line's place: a third of the height, near the lens behind the glass

interface Settings {
  fontSize: number;
  mirrored: boolean;
  /** voice: the recogniser follows the words; level: the text moves while the microphone hears speech (acrobot 68660); manual. */
  mode: "voice" | "level" | "manual";
  speed: number;
  stopAtPause: boolean;
  /** The level mode's gate: the opening threshold (dBFS) and how long a silence stops the text (ms). */
  levelThresholdDb: number;
  silenceMs: number;
}
const DEFAULT_SETTINGS: Settings = {
  fontSize: 56,
  mirrored: true,
  mode: "voice",
  speed: 40,
  stopAtPause: true,
  levelThresholdDb: -42,
  silenceMs: 800,
};

/**
 * WHAT THIS BROWSER KEEPS (acrobot 68682): the display settings, per device; and, until the user decides, the text that the first
 * version kept here. That old text is OFFERED for upload once, never uploaded by itself; after the decision it is dropped from here.
 */
interface Stored {
  settings: Settings;
  legacyText: string;
  importDecided: boolean;
}
function loadStored(): Stored {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw)
      return {
        settings: DEFAULT_SETTINGS,
        legacyText: "",
        importDecided: false,
      };
    const parsed = JSON.parse(raw) as {
      text?: string;
      settings?: Partial<Settings>;
      importDecided?: boolean;
    };
    return {
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      legacyText: typeof parsed.text === "string" ? parsed.text : "",
      importDecided: parsed.importDecided === true,
    };
  } catch {
    return { settings: DEFAULT_SETTINGS, legacyText: "", importDecided: false };
  }
}

/** A title for a text saved without one: its first heading or line, cut to the limit. */
export function defaultScriptTitle(text: string): string {
  const script = parsePrompterScript(text);
  const first =
    script.lines.find((l) => l.kind === "heading" || l.kind === "text")?.text ??
    "";
  return (first.trim() || "Névtelen súgó-szöveg").slice(0, 200);
}

const dateFormatter = new Intl.DateTimeFormat("hu-HU", {
  timeZone: "Europe/Budapest",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export const SPEECH_STATE_TEXT: Record<SpeechFollowState, string> = {
  idle: "A hangkövetés áll.",
  listening: "Hallgatom.",
  unsupported:
    "Ez a böngésző nem ismeri a hangfelismerést. A hangszint-mód vagy a kézi mód működik.",
  denied:
    "A böngésző nem engedte a hangfelismerést. A hangszint-mód vagy a kézi mód működik.",
  "restart-blocked":
    "A böngésző nem engedte a hangfelismerés újraindítását. Nyomd meg újra az Indítást, vagy válts hangszint-módra.",
  error: "A hangfelismerés leállt. A hangszint-mód vagy a kézi mód működik.",
};

/**
 * WHERE THE MICROPHONE IS ALLOWED ON AN IPHONE OR IPAD (acrobot 68742, after the measurement of the live page on 2026-12-08: both
 * refusal texts said "no permission" without saying where to give it). Two places: Safari's own microphone access in the Settings
 * app, and the site's permission in the address bar. iOS 18 moved Safari under Apps in Settings, so both paths are named.
 */
const IOS_MICROPHONE_HELP =
  "iPhone-on és iPaden: Beállítások, Safari, Mikrofon (iOS 18-tól: Beállítások, Appok, Safari, Mikrofon), ott a mikrofon ne legyen tiltva; és a lapnak külön: a címsor aA menüje, Webhely beállításai, Mikrofon. Utána töltsd újra a lapot.";

/**
 * WHAT TO DO, PER ERROR CODE OF THE RECOGNISER, AND THE CODE ITSELF, ALWAYS (acrobot 68631 and 68636, after Balázs's first try on an
 * iPhone: "no permission" on screen while Safari's microphone setting said "Allow"). The advice is a guess from the code; the raw code
 * and the browser's message are what tell what really happened, so they are never left out.
 */
const SPEECH_ERROR_ADVICE: Record<string, string> = {
  "not-allowed": `A böngésző nem engedte a mikrofont. ${IOS_MICROPHONE_HELP}`,
  "service-not-allowed":
    "A beszédfelismerő szolgáltatás nem engedélyezett. iPhone-on és iPaden kapcsold be a Diktálást (Beállítások, Általános, Billentyűzet), és nézd meg, hogy a Képernyőidő nem tiltja-e a Sirit és a Diktálást (Tartalmi és adatvédelmi korlátozások, Engedélyezett appok).",
  "audio-capture":
    "A mikrofon nem érhető el (például egy másik alkalmazás használja).",
  network: "A felismeréshez internetkapcsolat kell. Újrapróbálom.",
  "language-not-supported":
    "A magyar nyelvű felismerés ezen az eszközön nem érhető el.",
  "bad-grammar": "A felismerő nem fogadta el a beállítást.",
};

/** The recogniser's states that end the following; the bar then offers the level mode and the manual one. */
const SPEECH_FAILED = new Set<SpeechFollowState>([
  "unsupported",
  "denied",
  "restart-blocked",
  "error",
]);

/**
 * THE LEVEL MODE'S OWN STATES. Its refusal is the MICROPHONE's (getUserMedia), not the recogniser's and not Dictation's: the bar says
 * which, so the two are not mixed up again.
 */
export const LEVEL_STATE_TEXT: Record<VoiceLevelState, string> = {
  idle: "A hangszint-figyelés áll.",
  listening: "Figyelem a hangszintet.",
  unsupported:
    "Ez a böngésző nem adja oda a mikrofont a lapnak. A kézi görgetés működik.",
  denied: `A mikrofon nincs engedélyezve ennek a lapnak (ez a mikrofon-engedély, nem a Diktálás). ${IOS_MICROPHONE_HELP} A kézi görgetés működik.`,
  "no-microphone": "Nincs elérhető mikrofon az eszközön.",
  error: "A mikrofon nem indult el.",
};
const LEVEL_FAILED = new Set<VoiceLevelState>([
  "unsupported",
  "denied",
  "no-microphone",
  "error",
]);

export function speechErrorText(error: SpeechFollowError): string {
  const advice =
    SPEECH_ERROR_ADVICE[error.code] ?? "Ismeretlen hiba a hangfelismerésben.";
  const message = error.message ? `, üzenet: „${error.message}”` : "";
  const when = error.onRestart ? "automatikus újraindításkor" : "indításkor";
  return `${advice} Hibakód: ${error.code}${message} (${when}).`;
}

export function TeleprompterPage() {
  const { session } = useAuth();
  const canUse = Boolean(
    session && hasPermission(session.user, PERMISSIONS.MEDIATAR_VIEW),
  );
  const token = session?.token ?? "";
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  /** The open text's id on the server; null: not saved yet. */
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ title: string; body: string } | null>(
    null,
  );
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [prompting, setPrompting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [legacyText, setLegacyText] = useState("");
  const [importDecided, setImportDecided] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const library = useScriptLibrary(token, canUse);

  useEffect(() => {
    const stored = loadStored();
    setSettings(stored.settings);
    setLegacyText(stored.legacyText);
    setImportDecided(stored.importDecided);
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          settings,
          importDecided,
          ...(importDecided || !legacyText ? {} : { text: legacyText }),
        }),
      );
    } catch {
      // a private window: the settings simply are not kept
    }
  }, [loaded, settings, importDecided, legacyText]);

  const dirty = text !== (saved?.body ?? "") || title !== (saved?.title ?? "");
  const offerImport = loaded && !importDecided && legacyText.trim() !== "";

  const openScript = async (id: string) => {
    setBusy(true);
    const found = await library.open(id);
    setBusy(false);
    if (!found) return;
    setCurrentId(found.id);
    setTitle(found.title);
    setText(found.body);
    setSaved({ title: found.title, body: found.body });
  };
  const saveScript = async (body = text, name = title, id = currentId) => {
    setBusy(true);
    const result = await library.save(id, {
      title: name.trim() || defaultScriptTitle(body),
      body,
    });
    setBusy(false);
    if (!result) return;
    setCurrentId(result.id);
    setTitle(result.title);
    setText(result.body);
    setSaved({ title: result.title, body: result.body });
  };
  const newScript = () => {
    setCurrentId(null);
    setTitle("");
    setText("");
    setSaved(null);
  };
  const decideImport = async (upload: boolean) => {
    if (upload)
      await saveScript(
        legacyText,
        "Korábbi szöveg (ebből a böngészőből)",
        null,
      );
    setImportDecided(true);
    setLegacyText("");
  };

  const script = useMemo(() => parsePrompterScript(text), [text]);

  if (!canUse)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a súgóhoz"
        description="mediatar.view jogosultság szükséges."
      />
    );

  if (prompting)
    return (
      <Prompter
        script={script}
        settings={settings}
        onSettings={setSettings}
        onClose={() => setPrompting(false)}
      />
    );

  const chapters = script.lines.filter((l) => l.kind === "heading").length;
  const textLines = script.lines.filter((l) => l.kind === "text").length;
  return (
    <PilotThemeRoot
      className={`min-h-screen bg-pilot-grey-50 py-6 ${PAGE_GUTTER_X}`}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        <div>
          <PilotBackLink href="/mediatar">Mediatár</PilotBackLink>
          <PageHeader
            title="Súgó"
            description="A felvételhez: a szöveg nagy betűvel, tükrözve az üveghez, és a hangodat követve görget. A szövegeid a fiókodhoz mentve a szerveren vannak, így a gépen, az iPaden és az iPhone-on is ugyanazok; a megjelenítés beállításai eszközönként maradnak."
          />
        </div>

        {offerImport ? (
          <section className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5">
            <p className="text-sm text-pilot-grey-900">
              Ebben a böngészőben van egy korábban beírt szöveg (
              {parsePrompterScript(legacyText).words.length} szó). Feltöltöd a
              fiókodhoz, hogy a többi eszközödön is meglegyen?
            </p>
            <div className="flex flex-wrap gap-2">
              <PilotButton
                variant="primary"
                disabled={busy}
                onClick={() => void decideImport(true)}
              >
                Feltöltés
              </PilotButton>
              <PilotButton
                variant="secondary"
                disabled={busy}
                onClick={() => void decideImport(false)}
              >
                Nem kell
              </PilotButton>
            </div>
          </section>
        ) : null}

        {library.error ? (
          <Alert variant="danger" title="Hiba" description={library.error} />
        ) : null}

        <section className="flex flex-col gap-3 rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-pilot-grey-900">
              Mentett szövegeid
            </h2>
            <PilotButton variant="secondary" onClick={newScript}>
              Új szöveg
            </PilotButton>
          </div>
          {library.items.length === 0 ? (
            <p className="text-sm text-pilot-grey-500">
              {library.loading ? "Betöltés…" : "Még nincs mentett szöveged."}
            </p>
          ) : (
            <ul className="divide-y divide-pilot-grey-100">
              {library.items.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 py-2"
                >
                  <span
                    className={`min-w-0 flex-1 truncate text-sm ${item.id === currentId ? "font-semibold text-pilot-grey-900" : "text-pilot-grey-700"}`}
                  >
                    {item.title}
                  </span>
                  <span className="text-xs text-pilot-grey-500">
                    {dateFormatter.format(new Date(item.updatedAt))}
                  </span>
                  <PilotButton
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void openScript(item.id)}
                  >
                    Megnyitás
                  </PilotButton>
                  <PilotButton
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      setPendingDelete({ id: item.id, title: item.title })
                    }
                  >
                    Törlés
                  </PilotButton>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-3 rounded-2xl border border-pilot-grey-200 bg-white p-5">
          <label
            className="text-sm font-medium text-pilot-grey-900"
            htmlFor="sugo-cim"
          >
            Cím
          </label>
          <PilotInput
            id="sugo-cim"
            value={title}
            onChange={setTitle}
            placeholder="Például: Kalcium, 4. változat"
          />
          <label
            className="text-sm font-medium text-pilot-grey-900"
            htmlFor="sugo-szoveg"
          >
            Szöveg
          </label>
          <Textarea
            id="sugo-szoveg"
            rows={10}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={"=== 1. FEJEZET ===\nEgy sor egy gondolat.\n[SZÜNET]"}
          />
          <div className="flex flex-wrap items-center gap-3">
            <PilotFileInput
              aria-label="Szövegfájl betöltése"
              accept=".txt,text/plain"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void file.text().then(setText);
              }}
            />
            <span className="text-xs text-pilot-grey-500">
              {chapters} fejezet, {textLines} sor, {script.words.length} szó
            </span>
            <PilotButton
              variant="primary"
              disabled={busy || text.trim() === "" || !dirty}
              onClick={() => void saveScript()}
            >
              Mentés
            </PilotButton>
            <span className="text-xs text-pilot-grey-500">
              {dirty
                ? currentId
                  ? "Nem mentett változás"
                  : "Még nincs mentve"
                : "Mentve"}
            </span>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 rounded-2xl border border-pilot-grey-200 bg-white p-5 sm:grid-cols-2">
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-pilot-grey-900">
              Követés
            </legend>
            <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
              <input
                type="radio"
                name="sugo-mod"
                checked={settings.mode === "voice"}
                onChange={() => setSettings((s) => ({ ...s, mode: "voice" }))}
              />
              Szövegkövetés (a beszédfelismerő hallgatja, hol tartasz)
            </label>
            <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
              <input
                type="radio"
                name="sugo-mod"
                checked={settings.mode === "level"}
                onChange={() => setSettings((s) => ({ ...s, mode: "level" }))}
              />
              Hangszint (amíg beszélsz, halad; csendben megáll)
            </label>
            <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
              <input
                type="radio"
                name="sugo-mod"
                checked={settings.mode === "manual"}
                onChange={() => setSettings((s) => ({ ...s, mode: "manual" }))}
              />
              Kézi görgetés, beállított sebességgel
            </label>
          </fieldset>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
              <input
                type="checkbox"
                checked={settings.mirrored}
                onChange={(event) =>
                  setSettings((s) => ({ ...s, mirrored: event.target.checked }))
                }
              />
              Tükrözés (az üveghez)
            </label>
            <label className="flex items-center gap-2 text-sm text-pilot-grey-700">
              <input
                type="checkbox"
                checked={settings.stopAtPause}
                onChange={(event) =>
                  setSettings((s) => ({
                    ...s,
                    stopAtPause: event.target.checked,
                  }))
                }
              />
              Kézi és hangszint módban megáll a szünetnél
            </label>
          </div>
          <p className="text-xs text-pilot-grey-500 sm:col-span-2">
            Billentyűk (a távirányító és a lapozó pedál is billentyűzetként
            jelentkezik): szóköz vagy Enter indít és megállít, a lefelé és a
            jobbra nyíl egy sorral előre, a felfelé és a balra nyíl egy sorral
            vissza, az Escape visszahoz ide.
          </p>
        </section>

        <div>
          <PilotButton
            variant="primary"
            disabled={script.words.length === 0}
            onClick={() => setPrompting(true)}
          >
            Súgó indítása
          </PilotButton>
        </div>
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Törlöd ezt a súgó-szöveget: ${pendingDelete?.title ?? ""}?`}
        consequence="A szöveg a fiókodból törlődik, a többi eszközödön sem lesz meg."
        recovery="Nem állítható vissza. Ha van róla fájlod, újra betöltheted és mentheted."
        confirmLabel="Törlés"
        busy={busy}
        onConfirm={() => {
          const target = pendingDelete;
          if (!target) return;
          void (async () => {
            setBusy(true);
            const removed = await library.remove(target.id);
            setBusy(false);
            setPendingDelete(null);
            if (removed && target.id === currentId) {
              setCurrentId(null);
              setSaved(null);
            }
          })();
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </PilotThemeRoot>
  );
}

function Prompter({
  script,
  settings,
  onSettings,
  onClose,
}: {
  script: PrompterScript;
  settings: Settings;
  onSettings: (update: (s: Settings) => Settings) => void;
  onClose: () => void;
}) {
  const [position, setPosition] = useState(0);
  const [running, setRunning] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  const passedPause = useRef<number>(-1);
  const voice = settings.mode === "voice";
  const level = settings.mode === "level";

  const onHeard = useCallback(
    (heard: string) =>
      setPosition((p) => followSpeech(script, p, heard).position),
    [script],
  );
  const speech = useSpeechFollow(onHeard);
  const voiceLevel = useVoiceLevel({
    thresholdDb: settings.levelThresholdDb,
    releaseMs: settings.silenceMs,
  });
  const wake = useWakeLock(running);
  const currentLine = prompterLineOf(script, position);

  // voice mode: the highlighted line is brought to the anchor when it changes
  useEffect(() => {
    if (!voice) return;
    const el = lineRefs.current[currentLine];
    const box = scroller.current;
    if (!el || !box) return;
    box.scrollTo?.({
      top: el.offsetTop - box.clientHeight * ANCHOR,
      behavior: "smooth",
    });
  }, [voice, currentLine]);

  // manual mode, and the level mode while it hears speech: the text moves at the set speed; the line at the anchor becomes the
  // position; a pause can stop it
  useEffect(() => {
    if (voice || !running || (level && !voiceLevel.speaking)) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const box = scroller.current;
      if (!box) return;
      box.scrollTop += (settings.speed * (now - last)) / 1000;
      last = now;
      const at = box.scrollTop + box.clientHeight * ANCHOR;
      let line = -1;
      lineRefs.current.forEach((el, i) => {
        if (el && el.offsetTop <= at) line = i;
      });
      const reached = script.lines[line];
      if (reached?.kind === "text") setPosition(reached.firstWord);
      if (
        reached?.kind === "pause" &&
        settings.stopAtPause &&
        passedPause.current !== line
      ) {
        passedPause.current = line;
        setRunning(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [
    voice,
    level,
    voiceLevel.speaking,
    running,
    settings.speed,
    settings.stopAtPause,
    script,
  ]);

  // the microphone starts here, in the click or the key press: Safari asks for it only on a user gesture
  const toggle = useCallback(() => {
    if (voice) {
      if (running) speech.stop();
      else speech.start();
    }
    if (level) {
      if (running) voiceLevel.stop();
      else void voiceLevel.start();
    }
    setRunning(!running);
  }, [voice, level, running, speech, voiceLevel]);

  const leave = useCallback(() => {
    speech.stop();
    voiceLevel.stop();
    onClose();
  }, [speech, voiceLevel, onClose]);

  // a mode change from the bar's offer: whatever ran stops, the new mode starts with the next tap
  const switchMode = useCallback(
    (mode: Settings["mode"]) => {
      speech.stop();
      voiceLevel.stop();
      setRunning(false);
      onSettings((s) => ({ ...s, mode }));
    },
    [speech, voiceLevel, onSettings],
  );

  const step = useCallback(
    (direction: 1 | -1) => {
      const target =
        direction > 0
          ? prompterNextLineStart(script, currentLine)
          : prompterPreviousLineStart(script, currentLine);
      setPosition(target);
      if (!voice) {
        const el = lineRefs.current[prompterLineOf(script, target)];
        const box = scroller.current;
        if (el && box) box.scrollTop = el.offsetTop - box.clientHeight * ANCHOR;
      }
    },
    [script, currentLine, voice],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") toggle();
      else if (["ArrowDown", "ArrowRight", "PageDown"].includes(event.key))
        step(1);
      else if (["ArrowUp", "ArrowLeft", "PageUp"].includes(event.key)) step(-1);
      else if (event.key === "Escape") leave();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, step, leave]);

  // a recogniser that is missing or refused, or a refused restart, stops it; the bar OFFERS the level mode and the manual one, it does
  // not switch by itself (acrobot 68660)
  const speechFailed = voice && SPEECH_FAILED.has(speech.state);
  useEffect(() => {
    if (speechFailed) setRunning(false);
  }, [speechFailed]);
  // the microphone itself refused (or missing): the level mode stops and says so, in its own words
  const levelFailed = level && LEVEL_FAILED.has(voiceLevel.state);
  useEffect(() => {
    if (levelFailed) setRunning(false);
  }, [levelFailed]);

  const status = voice
    ? `${SPEECH_STATE_TEXT[speech.state]}${speech.restarts > 0 ? ` (újraindítva ${speech.restarts}×)` : ""}`
    : level
      ? `${running ? (voiceLevel.speaking ? "Beszéd: halad." : "Csend: áll.") : "Áll. Szóköz: indítás."} Szint: ${voiceLevel.levelDb} dB, küszöb: ${settings.levelThresholdDb} dB, csend: ${settings.silenceMs} ms.`
      : running
        ? "Kézi görgetés."
        : "Áll. Szóköz: indítás.";
  const speechBar =
    voice &&
    ((speech.state !== "idle" && speech.state !== "listening") ||
      speech.lastError)
      ? [
          speech.state !== "idle" && speech.state !== "listening"
            ? SPEECH_STATE_TEXT[speech.state]
            : "",
          speech.lastError ? speechErrorText(speech.lastError) : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
  const levelBar =
    level && voiceLevel.state !== "idle" && voiceLevel.state !== "listening"
      ? [
          LEVEL_STATE_TEXT[voiceLevel.state],
          voiceLevel.error
            ? `Hibakód: ${voiceLevel.error.code}${voiceLevel.error.message ? `, üzenet: „${voiceLevel.error.message}”` : ""}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";

  return (
    <div
      className="fixed inset-0 flex flex-col bg-black text-white"
      data-testid="sugo"
    >
      <div ref={scroller} className="flex-1 overflow-y-auto overscroll-contain">
        <div
          className="mx-auto max-w-5xl px-6 pb-[70vh] pt-[32vh] sm:px-12"
          style={{
            fontSize: settings.fontSize,
            lineHeight: 1.3,
            transform: settings.mirrored ? "scaleX(-1)" : undefined,
          }}
        >
          {script.lines.map((line, i) => (
            <p
              key={i}
              ref={(el) => {
                lineRefs.current[i] = el;
              }}
              data-current={i === currentLine ? "true" : undefined}
              className={lineClass(line.kind, i === currentLine)}
            >
              {line.kind === "pause" ? "· Szünet ·" : line.text}
            </p>
          ))}
        </div>
      </div>
      {speechBar || levelBar ? (
        <div className="flex flex-wrap items-center gap-2 bg-amber-900/90 px-4 py-2 text-sm text-amber-50">
          <span role="alert">{speechBar || levelBar}</span>
          {speechFailed ? (
            <>
              <ControlButton
                label="Hangszint-mód"
                onClick={() => switchMode("level")}
              />
              <ControlButton
                label="Kézi mód"
                onClick={() => switchMode("manual")}
              />
            </>
          ) : null}
          {levelFailed ? (
            <ControlButton
              label="Kézi mód"
              onClick={() => switchMode("manual")}
            />
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-white/10 bg-black/90 px-3 py-2 text-sm">
        <ControlButton
          label={running ? "Megállítás" : "Indítás"}
          onClick={toggle}
        />
        <ControlButton label="Sor vissza" onClick={() => step(-1)} />
        <ControlButton label="Sor előre" onClick={() => step(1)} />
        <ControlButton
          label="Betű −"
          onClick={() =>
            onSettings((s) => ({
              ...s,
              fontSize: Math.max(28, s.fontSize - 6),
            }))
          }
        />
        <ControlButton
          label="Betű +"
          onClick={() =>
            onSettings((s) => ({
              ...s,
              fontSize: Math.min(140, s.fontSize + 6),
            }))
          }
        />
        {level ? (
          <>
            <ControlButton
              label="Küszöb −"
              onClick={() =>
                onSettings((s) => ({
                  ...s,
                  levelThresholdDb: Math.max(-70, s.levelThresholdDb - 3),
                }))
              }
            />
            <ControlButton
              label="Küszöb +"
              onClick={() =>
                onSettings((s) => ({
                  ...s,
                  levelThresholdDb: Math.min(-15, s.levelThresholdDb + 3),
                }))
              }
            />
            <ControlButton
              label="Csend −"
              onClick={() =>
                onSettings((s) => ({
                  ...s,
                  silenceMs: Math.max(300, s.silenceMs - 200),
                }))
              }
            />
            <ControlButton
              label="Csend +"
              onClick={() =>
                onSettings((s) => ({
                  ...s,
                  silenceMs: Math.min(3000, s.silenceMs + 200),
                }))
              }
            />
          </>
        ) : null}
        {!voice ? (
          <>
            <ControlButton
              label="Lassabban"
              onClick={() =>
                onSettings((s) => ({ ...s, speed: Math.max(10, s.speed - 10) }))
              }
            />
            <ControlButton
              label="Gyorsabban"
              onClick={() =>
                onSettings((s) => ({
                  ...s,
                  speed: Math.min(200, s.speed + 10),
                }))
              }
            />
          </>
        ) : null}
        <ControlButton
          label={settings.mirrored ? "Tükrözés ki" : "Tükrözés be"}
          onClick={() => onSettings((s) => ({ ...s, mirrored: !s.mirrored }))}
        />
        <ControlButton label="Vissza" onClick={leave} />
        <span className="ml-auto text-xs text-white/60" aria-live="polite">
          {status}
          {running && wake.available && !wake.held
            ? " A képernyő elalhat."
            : ""}
          {running && !wake.available
            ? " A képernyő ébren tartását a böngésző nem támogatja."
            : ""}
        </span>
      </div>
    </div>
  );
}

function lineClass(kind: string, current: boolean): string {
  if (kind === "heading")
    return "mt-[1.2em] text-[0.45em] uppercase tracking-widest text-white/40";
  if (kind === "title") return "text-[0.5em] text-white/40";
  if (kind === "note") return "text-[0.4em] italic text-white/30";
  if (kind === "pause")
    return "my-[0.6em] text-center text-[0.45em] text-white/40";
  return current ? "font-medium text-yellow-200" : "text-white/55";
}

function ControlButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-md bg-white/10 px-3 py-1.5 text-white hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-white/50"
    >
      {label}
    </button>
  );
}
