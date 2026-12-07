"use client";
import {
  samplesToDb,
  VOICE_GATE_CLOSED,
  voiceGateStep,
  type VoiceGateOptions,
  type VoiceGateState,
} from "@acropora/types";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * THE MICROPHONE'S LEVEL, FOR THE PROMPTER'S FALLBACK FOLLOWING (acrobot 68660). Where the speech recogniser is refused (Balázs's iPhone,
 * 2026-12-07), the page can still tell THAT someone speaks: `getUserMedia` and an `AnalyserNode` give the level, `voiceGateStep` (a pure
 * function in @acropora/types) turns it into speaking or silent, and the page moves the text at a set speed while speaking.
 *
 * `start()` is called from the tap: Safari opens the microphone and lets an AudioContext run only on a user gesture. The microphone's own
 * refusal is its own state ("denied", NotAllowedError), not the recogniser's; a missing microphone is "no-microphone". The error's name
 * and message are kept, as the recogniser's are.
 */
export type VoiceLevelState =
  "idle" | "listening" | "unsupported" | "denied" | "no-microphone" | "error";

export interface VoiceLevelError {
  code: string;
  message: string | null;
}

/** How often the level reaches React state (the gate itself runs every frame). */
const LEVEL_UPDATE_MS = 100;

export function useVoiceLevel(options: VoiceGateOptions) {
  const [state, setState] = useState<VoiceLevelState>("idle");
  const [speaking, setSpeaking] = useState(false);
  const [levelDb, setLevelDb] = useState(-100);
  const [error, setError] = useState<VoiceLevelError | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const running = useRef<{
    stream: MediaStream;
    context: AudioContext;
    frame: number;
  } | null>(null);
  /**
   * THE START IS ASYNCHRONOUS, AND A STOP MAY COME WHILE IT WAITS (barracuda 68672): a second tap during iOS's permission prompt, leaving
   * the page, two quick taps. Every start and every stop moves the generation on; a start that finds a newer generation after an await
   * closes what it opened (the stream's tracks, the context) and gives up, so the microphone is never left on behind a stopped bar.
   */
  const generation = useRef(0);

  const stop = useCallback(() => {
    generation.current++;
    const current = running.current;
    running.current = null;
    if (current) {
      cancelAnimationFrame(current.frame);
      current.stream.getTracks().forEach((track) => track.stop());
      void current.context.close().catch(() => undefined);
    }
    setSpeaking(false);
    setState((s) => (s === "listening" ? "idle" : s));
  }, []);

  /** Call from the tap. */
  const start = useCallback(async () => {
    stop();
    const mine = ++generation.current;
    setError(null);
    const AudioContextClass =
      typeof window === "undefined"
        ? undefined
        : (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext);
    if (!navigator.mediaDevices?.getUserMedia || !AudioContextClass) {
      setState("unsupported");
      return;
    }
    // the AudioContext is made inside the gesture, before the await: Safari starts it suspended otherwise
    const context = new AudioContextClass();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // no processing: an automatic gain would lift the room's noise toward the threshold and press the voice down (barracuda 68672)
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (cause) {
      void context.close().catch(() => undefined);
      if (generation.current !== mine) return;
      const thrown = cause instanceof Error ? cause : null;
      const code = thrown?.name || "getUserMedia-failed";
      setError({ code, message: thrown?.message || null });
      setState(
        code === "NotAllowedError" || code === "SecurityError"
          ? "denied"
          : code === "NotFoundError" || code === "OverconstrainedError"
            ? "no-microphone"
            : "error",
      );
      return;
    }
    const abandon = () => {
      stream.getTracks().forEach((track) => track.stop());
      void context.close().catch(() => undefined);
    };
    if (generation.current !== mine) return abandon();
    if (context.state === "suspended")
      await context.resume().catch(() => undefined);
    if (generation.current !== mine) return abandon();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let gate: VoiceGateState = VOICE_GATE_CLOSED;
    let lastShown = 0;
    const tick = (now: number) => {
      if (!running.current) return;
      analyser.getFloatTimeDomainData(samples);
      const level = samplesToDb(samples);
      const next = voiceGateStep(gate, level, now, optionsRef.current);
      if (next.speaking !== gate.speaking) setSpeaking(next.speaking);
      gate = next;
      if (now - lastShown >= LEVEL_UPDATE_MS) {
        lastShown = now;
        setLevelDb(Math.round(level));
      }
      running.current.frame = requestAnimationFrame(tick);
    };
    running.current = { stream, context, frame: requestAnimationFrame(tick) };
    setState("listening");
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { state, speaking, levelDb, error, start, stop };
}
