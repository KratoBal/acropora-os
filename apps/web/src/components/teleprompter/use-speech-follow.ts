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
 */
export type SpeechFollowState =
  "idle" | "listening" | "unsupported" | "denied" | "error";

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
  onerror: ((event: { error: string }) => void) | null;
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

export function useSpeechFollow(onHeard: (text: string) => void) {
  const [state, setState] = useState<SpeechFollowState>("idle");
  const [restarts, setRestarts] = useState(0);
  const [lastHeard, setLastHeard] = useState("");
  const recognition = useRef<RecognitionLike | null>(null);
  const wanted = useRef(false);
  const failedSinceStart = useRef(false);
  const heardHandler = useRef(onHeard);
  heardHandler.current = onHeard;

  const supported = useCallback(() => recognitionConstructor() !== null, []);

  const launch = useCallback(() => {
    const Recognition = recognitionConstructor();
    if (!Recognition) {
      setState("unsupported");
      wanted.current = false;
      return;
    }
    const rec = new Recognition();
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
      setLastHeard(text);
      heardHandler.current(text);
    };
    rec.onerror = (event) => {
      if (DENIED.has(event.error)) {
        wanted.current = false;
        setState("denied");
        return;
      }
      failedSinceStart.current = event.error !== "no-speech";
    };
    rec.onend = () => {
      if (recognition.current !== rec) return;
      if (!wanted.current) {
        setState((s) => (s === "listening" ? "idle" : s));
        return;
      }
      setRestarts((n) => n + 1);
      window.setTimeout(
        () => {
          if (wanted.current && recognition.current === rec) launch();
        },
        failedSinceStart.current ? 1500 : 150,
      );
    };
    recognition.current = rec;
    try {
      rec.start();
      setState("listening");
    } catch {
      wanted.current = false;
      setState("error");
    }
  }, []);

  /** Call from the click (Safari needs the gesture for the microphone). */
  const start = useCallback(() => {
    wanted.current = true;
    failedSinceStart.current = false;
    launch();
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

  return { state, restarts, lastHeard, supported, start, stop };
}
