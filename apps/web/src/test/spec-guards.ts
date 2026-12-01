import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

/**
 * TWO GUARDS THAT TURN A SILENT TEST FLAKE INTO A NAMED FAILURE (task d3d8c2c9, acrobot 64223; the cause of the flaky
 * `pilot-worksheet-detail-page.carried` test on the main CI of f6836ab0, 2026-12-01). Browser specs only (the server route
 * specs run in `node` and keep the real `fetch`).
 *
 * 1. NO REAL NETWORK FROM A SPEC. A component that calls an API nobody mocked goes through `apiRequest` to the happy-dom base
 *    address (127.0.0.1:3000): ECONNREFUSED, printed in every run (green ones too), and the widget reacts at an unpredictable
 *    later moment. Measured on 2026-12-01: three specs, 45 calls in one full run. A relative URL or the base address now
 *    REJECTS at once and the test FAILS in its `afterEach`, naming the URL, so the API module gets a mock.
 *    A spec that mocks `fetch` itself replaces this guard for its own duration, as before.
 * 2. A SELECT IS NOT SET TO AN OPTION IT DOES NOT HAVE YET. A field often appears before its list (the options come with a
 *    separate call's answer); `findByLabelText` waits for the FIELD, so the change went to a missing value, the select fell
 *    back to its first option, and the test failed only when the answer was late. `fireEvent.change` on a `<select>` with a
 *    value that is not among its options now throws, naming `listedSelect` (src/test/listed-option.ts), which waits for the row.
 */
export const UNMOCKED_NETWORK = "UNMOCKED_NETWORK";
export const SELECT_OPTION_MISSING = "SELECT_OPTION_MISSING";

/** A call that stays inside the page's own origin or reaches the happy-dom base address: a real network call from a spec. */
export function isLocalNetworkUrl(url: string): boolean {
  return (
    (url.startsWith("/") && !url.startsWith("//")) ||
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)
  );
}

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

/** `fetch` that rejects a local URL (and records it in `sink`) and hands every other call to `original`. */
export function guardedFetch(
  original: typeof fetch,
  sink: string[],
): typeof fetch {
  const guard = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (isLocalNetworkUrl(url)) {
      sink.push(url);
      return Promise.reject(new TypeError(`${UNMOCKED_NETWORK}: ${url}`));
    }
    return original(input, init);
  }) as typeof fetch & { original: typeof fetch };
  guard.original = original;
  return guard;
}

/** Throws when `element` is a select and `value` is not one of its options right now. */
export function assertSelectHasOption(element: Element, value: unknown): void {
  if (!(element instanceof HTMLSelectElement)) return;
  const wanted = String(value);
  const options = [...element.options].map((option) => option.value);
  if (!options.includes(wanted))
    throw new Error(
      `${SELECT_OPTION_MISSING}: the select "${element.getAttribute("aria-label") ?? element.id ?? ""}" has no option "${wanted}" yet (options: ${JSON.stringify(options.slice(0, 8))}). Wait for it with listedSelect(label, value) from "@/test/listed-option".`,
    );
}

const leaked: string[] = [];

/** The URLs that left a spec since the last call (the guard's own spec drains them so its deliberate call is not a failure). */
export function takeLeakedNetworkCalls(): string[] {
  return leaked.splice(0, leaked.length);
}

export function installSpecGuards(): void {
  if (typeof document === "undefined") return;

  const change = fireEvent.change.bind(fireEvent);
  (fireEvent as unknown as { change: unknown }).change = (
    element: Element,
    init?: { target?: { value?: unknown } },
  ) => {
    if (init?.target && "value" in init.target)
      assertSelectHasOption(element, init.target.value);
    return change(element, init as never);
  };

  let guard: typeof fetch | null = null;
  beforeEach(() => {
    guard = guardedFetch(globalThis.fetch, leaked);
    globalThis.fetch = guard;
    if (typeof window !== "undefined") window.fetch = guard;
  });
  afterEach(() => {
    // a spec that put its own fetch in place keeps it; only this guard is taken out
    if (guard && globalThis.fetch === guard) {
      // restore what was wrapped, so the next beforeEach wraps the original again and not this guard
      globalThis.fetch = (
        guard as unknown as { original: typeof fetch }
      ).original;
      if (typeof window !== "undefined") window.fetch = globalThis.fetch;
    }
    guard = null;
    const urls = [...new Set(takeLeakedNetworkCalls())];
    if (urls.length > 0)
      throw new Error(
        `${UNMOCKED_NETWORK}: this spec made ${urls.length} real network call(s) that nobody mocked: ${urls.slice(0, 5).join(", ")}. Mock the API module that makes them (an empty, instant answer is enough).`,
      );
  });
}
