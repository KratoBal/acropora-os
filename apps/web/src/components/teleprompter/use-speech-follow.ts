"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * THE SPEECH RECOGNISER OF THE BROWSER, FOR THE PROMPTER (task os-sugo-hangkovetes). `SpeechRecognition` (Chrome: `webkitSpeechRecognition`,
 * Safari on iOS and iPadOS: `webkitSpeechRecognition` too, through the system's dictation), Hungarian, continuous, with interim results.
 *
 * START IS CALLED FROM THE CLICK, NOT FROM AN EFFECT: Safari asks for the microphone on a user gesture, so `start()` must run inside the
 * button's handler. Safari also ends a long session by itself: `onend` restarts it while the speaker has not stopped (a short pause after
 * an error, so a recogniser that keeps failing does not spin). A refused microphone ("not-allowed", "service-not-allowed") stops for good
 * and says so; the page then stays in manual mode.
 *
 * THE ERROR IS KEPT AS THE BROWSER GAVE IT (Balázs's first try on an iPhone, 2026-12-07 22:03: "no permission" on screen while Safari's
 * microphone setting said "Allow"). `lastError` carries the code, the browser's message and whether it came from an AUTOMATIC restart:
 * a restart runs from a timer, not from a tap, and Safari may refuse a recogniser started without a gesture. A refusal there is not a
 * missing permission: the state is "restart-blocked", and a tap on Indítás starts it again.
 */
export type SpeechFollowState =
  "idle" | "listening" | "unsupported" | "denied" | "restart-blocked" | "error";

export interface SpeechFollowError {
  /** `event.error` as the browser sent it, or the name of what `start()` threw. */
  code: string;
  message: string | null;
  /** The recogniser was started by the automatic restart, not by a tap or a key. */
  onRestart: boolean;
}

interface RecognitionResultList {
  length: number;
  [index: number]: { 0: { transcript: string }; isFinal: boolean };
}
interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: RecognitionResultList }) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type RecognitionConstructor = new () => RecognitionLike;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const DENIED = new Set(["not-allowed", "service-not-allowed"]);
/** Codes that do not get better by trying again: stop, and say so. */
const FINAL = new Set([
  "audio-capture",
  "language-not-supported",
  "bad-grammar",
]);
/**
 * After this many failed sessions in a row (a network error or an unknown code, each tried again 1.5 s later) it stops: an iPad offline
 * for good would otherwise try 40 times a minute with the error on the bar the whole time (barracuda 68650). A heard word resets it.
 */
export const MAX_FAILED_RESTARTS = 10;

export function useSpeechFollow(onHeard: (text: string) => void) {
  const [state, setState] = useState<SpeechFollowState>("idle");
  const [restarts, setRestarts] = useState(0);
  const [lastHeard, setLastHeard] = useState("");
  const [lastError, setLastError] = useState<SpeechFollowError | null>(null);
  const recognition = useRef<RecognitionLike | null>(null);
  const wanted = useRef(false);
  const failedSinceStart = useRef(false);
  const failedInARow = useRef(0);
  const heardHandler = useRef(onHeard);
  heardHandler.current = onHeard;

  const supported = useCallback(() => recognitionConstructor() !== null, []);

  const launch = useCallback((fromGesture: boolean) => {
    const Recognition = recognitionConstructor();
    if (!Recognition) {
      setState("unsupported");
      wanted.current = false;
      return;
    }
    const rec = new Recognition();
    // a session is judged by its own errors: a quiet one after a failed one is not a failure
    failedSinceStart.current = false;
    rec.lang = "hu-HU";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      // the latest result and the one before it: enough context for the matcher, without the whole session's text
      const results = event.results;
      const parts: string[] = [];
      for (let i = Math.max(0, results.length - 2); i < results.length; i++)
        parts.push(results[i]?.[0]?.transcript ?? "");
      const text = parts.join(" ").trim();
      if (!text) return;
      failedSinceStart.current = false;
      failedInARow.current = 0;
      setLastError(null);
      setLastHeard(text);
      heardHandler.current(text);
    };
    rec.onerror = (event) => {
      // "aborted" is our own stop; "no-speech" is the speaker's pause: neither goes on the bar, which is in the picture while recording
      // (barracuda 68650), and neither counts as a failure
      if (event.error === "aborted" || event.error === "no-speech") return;
      setLastError({
        code: event.error,
        message: event.message ? event.message : null,
        onRestart: !fromGesture,
      });
      if (DENIED.has(event.error)) {
        wanted.current = false;
        setState(fromGesture ? "denied" : "restart-blocked");
        return;
      }
      if (FINAL.has(event.error)) {
        wanted.current = false;
        setState("error");
        return;
      }
      // anything else ("network", an unknown code) is tried again after a pause, up to MAX_FAILED_RESTARTS in a row
      failedSinceStart.current = true;
    };
    rec.onend = () => {
      if (recognition.current !== rec) return;
      if (!wanted.current) {
        setState((s) => (s === "listening" ? "idle" : s));
        return;
      }
      if (
        failedSinceStart.current &&
        ++failedInARow.current >= MAX_FAILED_RESTARTS
      ) {
        wanted.current = false;
        setState("error");
        return;
      }
      setRestarts((n) => n + 1);
      window.setTimeout(
        () => {
          if (wanted.current && recognition.current === rec) launch(false);
        },
        failedSinceStart.current ? 1500 : 150,
      );
    };
    recognition.current = rec;
    try {
      rec.start();
      setState("listening");
    } catch (error) {
      wanted.current = false;
      const thrown = error instanceof Error ? error : null;
      setLastError({
        code: thrown?.name || "start-failed",
        message: thrown?.message || null,
        onRestart: !fromGesture,
      });
      setState(fromGesture ? "error" : "restart-blocked");
    }
  }, []);

  /** Call from the click (Safari needs the gesture for the microphone). */
  const start = useCallback(() => {
    wanted.current = true;
    failedSinceStart.current = false;
    failedInARow.current = 0;
    setLastError(null);
    launch(true);
  }, [launch]);

  const stop = useCallback(() => {
    wanted.current = false;
    const rec = recognition.current;
    recognition.current = null;
    if (rec) {
      rec.onend = null;
      rec.onresult = null;
      try {
        rec.abort();
      } catch {
        // already stopped
      }
    }
    setState((s) => (s === "listening" ? "idle" : s));
  }, []);

  useEffect(() => stop, [stop]);

  return { state, restarts, lastHeard, lastError, supported, start, stop };
}
