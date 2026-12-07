"use client";
import { useEffect, useState } from "react";

interface WakeLockSentinelLike {
  release(): Promise<void>;
}
interface WakeLockLike {
  request(type: "screen"): Promise<WakeLockSentinelLike>;
}

/**
 * KEEPS THE SCREEN ON WHILE `active` (the Screen Wake Lock API: Safari 16.4+, Chrome). The browser drops the lock when the page is hidden,
 * so it is asked for again when the page comes back. Where the API is missing or refuses, `held` stays false and the page says so: on an
 * older iPad the auto-lock must be switched off in the settings.
 */
export function useWakeLock(active: boolean) {
  const [held, setHeld] = useState(false);
  const [available] = useState(
    () => typeof navigator !== "undefined" && "wakeLock" in navigator,
  );

  useEffect(() => {
    if (!active || !available) return;
    const api = (navigator as unknown as { wakeLock: WakeLockLike }).wakeLock;
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const acquire = () => {
      api
        .request("screen")
        .then((lock) => {
          if (cancelled) void lock.release();
          else {
            sentinel = lock;
            setHeld(true);
          }
        })
        .catch(() => setHeld(false));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") acquire();
    };
    acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (sentinel) void sentinel.release();
      setHeld(false);
    };
  }, [active, available]);

  return { available, held };
}
