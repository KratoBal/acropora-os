import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Session } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LEVEL_STATE_TEXT,
  SPEECH_STATE_TEXT,
  TeleprompterPage,
} from "./teleprompter-page";

// The page's imports reach the Inter font loader, which only runs inside Next.
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
const scriptsApi = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/teleprompter-scripts", () => ({
  teleprompterScriptsApi: scriptsApi,
}));

const sessionOf = (role: Session["user"]["role"]): Session => ({
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "balazs@acropora.local",
    displayName: "Balázs",
    role,
    customerId: null,
    supplierId: null,
  },
});

const SCRIPT = `KH - TELEPROMPTER
=== 1. MI A KH? ===
A KH azt mutatja, mennyi savat tud a víz elkapni.
A medencében mindig keletkezik egy kevés sav.
[SZÜNET]
=== 2. MENNYI A JÓ? ===
A tengervízben körülbelül hat-hét fok.`;

/** A stand-in for the browser's recogniser: every instance is kept, so a test can speak into the latest one. */
class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onresult: ((event: { results: unknown }) => void) | null = null;
  onerror: ((event: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = 0;
  aborted = 0;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started++;
  }
  abort() {
    this.aborted++;
  }
  say(transcript: string) {
    const results = [{ 0: { transcript }, isFinal: false }];
    act(() =>
      this.onresult?.({ results: Object.assign(results, { length: 1 }) }),
    );
  }
}
const latest = () =>
  FakeRecognition.instances[FakeRecognition.instances.length - 1]!;
const currentLine = () =>
  document.querySelector("[data-current='true']")?.textContent;

function startPrompter() {
  render(<TeleprompterPage />);
  fireEvent.change(screen.getByLabelText("Szöveg"), {
    target: { value: SCRIPT },
  });
  fireEvent.click(screen.getByText("Súgó indítása"));
}

beforeEach(() => {
  auth.session = sessionOf("OWNER");
  localStorage.clear();
  FakeRecognition.instances = [];
  for (const fn of Object.values(scriptsApi)) fn.mockReset();
  scriptsApi.list.mockResolvedValue({ items: [] });
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  delete (navigator as unknown as Record<string, unknown>).wakeLock;
});

/*
  WHAT TURNS THIS RED: the page open without mediatar.view; the recogniser started with another language or without continuous and
  interim results; a heard sentence not moving the highlighted line; the recogniser not restarted after Safari ends it; a refused
  microphone not leaving the page in manual mode with a sentence; the pedal keys not stepping lines; the screen lock not asked for.
*/
describe("Súgó", () => {
  it("is closed without mediatar.view", () => {
    auth.session = sessionOf("PARTNER_SERVICE");
    render(<TeleprompterPage />);
    expect(screen.getByText("Nincs hozzáférésed a súgóhoz")).toBeTruthy();
  });

  it("reads the text's chapters, lines and words, and starts only with text", () => {
    render(<TeleprompterPage />);
    expect(
      (screen.getByText("Súgó indítása") as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(screen.getByLabelText("Szöveg"), {
      target: { value: SCRIPT },
    });
    expect(screen.getByText("2 fejezet, 3 sor, 23 szó")).toBeTruthy();
  });

  it("steps lines with the pedal's keys, over the pause", () => {
    startPrompter();
    expect(currentLine()).toBe(
      "A KH azt mutatja, mennyi savat tud a víz elkapni.",
    );
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(currentLine()).toBe("A medencében mindig keletkezik egy kevés sav.");
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(currentLine()).toBe("A tengervízben körülbelül hat-hét fok.");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(currentLine()).toBe("A medencében mindig keletkezik egy kevés sav.");
  });

  it("starts the Hungarian recogniser on the press, and follows what it hears", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    const rec = latest();
    expect([rec.lang, rec.continuous, rec.interimResults, rec.started]).toEqual(
      ["hu-HU", true, true, 1],
    );
    rec.say("a medencében mindig keletkezik");
    expect(currentLine()).toBe("A medencében mindig keletkezik egy kevés sav.");
    rec.say("a tengervízben körülbelül hat hét");
    expect(currentLine()).toBe("A tengervízben körülbelül hat-hét fok.");
  });

  it("restarts the recogniser when the browser ends it, and not after a stop", async () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onend?.());
    await waitFor(() => expect(FakeRecognition.instances.length).toBe(2));
    expect(latest().started).toBe(1);
    expect(screen.getByText(/újraindítva 1×/)).toBeTruthy();
    fireEvent.click(screen.getByText("Megállítás"));
    expect(latest().aborted).toBe(1);
  });

  it("a refused recogniser says so, and offers the level mode and the manual one without switching (acrobot 68660)", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onerror?.({ error: "not-allowed" }));
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert.startsWith(SPEECH_STATE_TEXT.denied)).toBe(true);
    expect(alert).toContain("Hibakód: not-allowed (indításkor).");
    // where to allow it on an iPhone: Safari's microphone in Settings, and the site's permission (acrobot 68742)
    expect(alert).toContain("Beállítások, Safari, Mikrofon");
    expect(alert).toContain("Webhely beállításai, Mikrofon");
    // it does not switch by itself: still the voice mode, stopped, with the two offers
    expect(screen.queryByText("Gyorsabban")).toBeNull();
    expect(screen.getByText("Indítás")).toBeTruthy();
    fireEvent.click(screen.getByText("Hangszint-mód"));
    expect(screen.getByText("Küszöb +")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /*
    BALÁZS'S FIRST TRY (iPhone, 2026-12-07 22:03): "no permission" on screen while Safari's microphone said "Allow". The raw code and
    message are always on the bar now, and a refusal of the AUTOMATIC restart (a timer, not a tap) is not a missing permission.
  */
  it("a refusal of the automatic restart is not a missing permission: it asks for a tap and stays on voice", async () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onend?.());
    await waitFor(() => expect(FakeRecognition.instances.length).toBe(2));
    act(() => latest().onerror?.({ error: "not-allowed", message: "x" }));
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toContain(SPEECH_STATE_TEXT["restart-blocked"]);
    expect(alert).toContain(
      "Hibakód: not-allowed, üzenet: „x” (automatikus újraindításkor).",
    );
    expect(screen.queryByText("Gyorsabban")).toBeNull();
    fireEvent.click(screen.getByText("Indítás"));
    expect(FakeRecognition.instances.length).toBe(3);
    expect(latest().started).toBe(1);
  });

  it("names the Dictation setting for service-not-allowed, with the browser's code and message", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() =>
      latest().onerror?.({
        error: "service-not-allowed",
        message: "Dictation off",
      }),
    );
    const alert = screen.getByRole("alert").textContent ?? "";
    expect(alert).toContain("Beállítások, Általános, Billentyűzet");
    expect(alert).toContain(
      "Hibakód: service-not-allowed, üzenet: „Dictation off” (indításkor).",
    );
  });

  it("the speaker's pause (no-speech) does not flash on the bar: it is in the picture while recording (barracuda 68650)", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onerror?.({ error: "no-speech" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Megállítás")).toBeTruthy();
  });

  it("names Screen Time too for service-not-allowed", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onerror?.({ error: "service-not-allowed" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "a Képernyőidő nem tiltja-e a Sirit és a Diktálást",
    );
  });

  it("stops after ten failed sessions in a row, and a heard word resets the count", () => {
    vi.useFakeTimers();
    try {
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
        FakeRecognition;
      startPrompter();
      fireEvent.click(screen.getByText("Indítás"));
      const failOnce = () => {
        act(() => latest().onerror?.({ error: "network" }));
        act(() => latest().onend?.());
        act(() => vi.advanceTimersByTime(1500));
      };
      for (let i = 0; i < 9; i++) failOnce();
      // nine failures, then a heard word: the count starts again
      latest().say("a medencében mindig keletkezik");
      for (let i = 0; i < 9; i++) failOnce();
      expect(screen.getByText("Megállítás")).toBeTruthy();
      const before = FakeRecognition.instances.length;
      act(() => latest().onerror?.({ error: "network" }));
      act(() => latest().onend?.());
      act(() => vi.advanceTimersByTime(1500));
      expect(FakeRecognition.instances.length).toBe(before);
      expect(screen.getByRole("alert").textContent).toContain(
        SPEECH_STATE_TEXT.error,
      );
      expect(screen.getByText("Hangszint-mód")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows an unknown code as it is", () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onerror?.({ error: "something-new" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "Ismeretlen hiba a hangfelismerésben. Hibakód: something-new (indításkor).",
    );
  });

  it("a network error keeps listening, says so with its code, and tries again", async () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    act(() => latest().onerror?.({ error: "network" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "A felismeréshez internetkapcsolat kell. Újrapróbálom. Hibakód: network",
    );
    expect(screen.getByText("Megállítás")).toBeTruthy();
    act(() => latest().onend?.());
    await waitFor(() => expect(FakeRecognition.instances.length).toBe(2), {
      timeout: 2500,
    });
  });

  it("start() throwing on the restart is reported by its name, as a refused restart", async () => {
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    const original = FakeRecognition.prototype.start;
    FakeRecognition.prototype.start = function () {
      throw Object.assign(new Error("not allowed without a gesture"), {
        name: "NotAllowedError",
      });
    };
    try {
      act(() => latest().onend?.());
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain(
          "Hibakód: NotAllowedError, üzenet: „not allowed without a gesture” (automatikus újraindításkor).",
        ),
      );
    } finally {
      FakeRecognition.prototype.start = original;
    }
  });

  it("without a recogniser it says so, and the manual mode is one tap away", () => {
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    expect(screen.getByRole("alert").textContent).toBe(
      SPEECH_STATE_TEXT.unsupported,
    );
    fireEvent.click(screen.getByText("Kézi mód"));
    expect(screen.getByText("Lassabban")).toBeTruthy();
  });

  it("asks for the screen lock while running", async () => {
    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release }));
    (navigator as unknown as Record<string, unknown>).wakeLock = { request };
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      FakeRecognition;
    startPrompter();
    fireEvent.click(screen.getByText("Indítás"));
    await waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    fireEvent.click(screen.getByText("Megállítás"));
    await waitFor(() => expect(release).toHaveBeenCalled());
  });

  it("mirrors the text for the glass by default; this browser keeps the settings, not the text (it is on the server)", () => {
    startPrompter();
    const text = screen
      .getByTestId("sugo")
      .querySelector("[style]") as HTMLElement;
    expect(text.style.transform).toBe("scaleX(-1)");
    fireEvent.click(screen.getByText("Tükrözés ki"));
    expect(text.style.transform).toBe("");
    const stored = JSON.parse(localStorage.getItem("acropora.sugo.v1") ?? "{}");
    expect(stored.settings.mirrored).toBe(false);
    expect(stored.text).toBeUndefined();
  });
});

/*
  THE LEVEL MODE (acrobot 68660): the fallback that needs no speech recognition. A fake microphone: its level is `mic.amplitude`
  (0.1 is -20 dBFS, over the -42 default threshold; 0 is silence).
*/
const mic = { amplitude: 0, stops: 0 };
class FakeAudioContext {
  state = "running";
  createAnalyser() {
    return {
      fftSize: 2048,
      getFloatTimeDomainData(samples: Float32Array) {
        samples.fill(mic.amplitude);
      },
    };
  }
  createMediaStreamSource() {
    return { connect() {} };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}
function installMicrophone(getUserMedia: () => Promise<unknown>) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  (window as unknown as Record<string, unknown>).AudioContext =
    FakeAudioContext;
}
function startLevelMode() {
  render(<TeleprompterPage />);
  fireEvent.change(screen.getByLabelText("Szöveg"), {
    target: { value: SCRIPT },
  });
  fireEvent.click(screen.getByLabelText(/^Hangszint/));
  fireEvent.click(screen.getByText("Súgó indítása"));
}
const statusLine = () =>
  document.querySelector("[aria-live]")?.textContent ?? "";

describe("Súgó: the level mode", () => {
  // the counters start at 0 in every test: a previous test's unmount (it stops its microphone) runs after its afterEach
  beforeEach(() => {
    mic.amplitude = 0;
    mic.stops = 0;
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
    delete (window as unknown as Record<string, unknown>).AudioContext;
    mic.amplitude = 0;
    mic.stops = 0;
  });

  it("moves while it hears speech and stops in a silence; the microphone is released on stop", async () => {
    const stream = { getTracks: () => [{ stop: () => mic.stops++ }] };
    const getUserMedia = vi.fn(() => Promise.resolve(stream));
    installMicrophone(getUserMedia);
    startLevelMode();
    // a shorter silence for the test: 800 -> 400 ms
    fireEvent.click(screen.getByText("Csend −"));
    fireEvent.click(screen.getByText("Csend −"));
    fireEvent.click(screen.getByText("Indítás"));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(statusLine()).toContain("Csend: áll."));
    mic.amplitude = 0.1;
    await waitFor(() => expect(statusLine()).toContain("Beszéd: halad."), {
      timeout: 2000,
    });
    expect(statusLine()).toContain("küszöb: -42 dB, csend: 400 ms");
    mic.amplitude = 0;
    await waitFor(() => expect(statusLine()).toContain("Csend: áll."), {
      timeout: 2000,
    });
    fireEvent.click(screen.getByText("Megállítás"));
    expect(mic.stops).toBe(1);
  });

  it("a refused microphone is the microphone's refusal, with its code: not the recogniser's, not Dictation", async () => {
    installMicrophone(() =>
      Promise.reject(
        Object.assign(new Error("denied by the user"), {
          name: "NotAllowedError",
        }),
      ),
    );
    startLevelMode();
    fireEvent.click(screen.getByText("Indítás"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        `${LEVEL_STATE_TEXT.denied} Hibakód: NotAllowedError, üzenet: „denied by the user”.`,
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Beállítások, Safari, Mikrofon",
    );
    fireEvent.click(screen.getByText("Kézi mód"));
    expect(screen.getByText("Lassabban")).toBeTruthy();
  });

  it("a stop or a leave while the permission prompt waits closes the microphone it then gets (barracuda 68672)", async () => {
    let grant: (stream: unknown) => void = () => {};
    const stream = { getTracks: () => [{ stop: () => mic.stops++ }] };
    installMicrophone(() => new Promise((resolve) => (grant = resolve)));
    startLevelMode();
    fireEvent.click(screen.getByText("Indítás"));
    // a second tap while iOS asks: the bar says stopped
    fireEvent.click(screen.getByText("Megállítás"));
    await act(async () => grant(stream));
    expect(mic.stops).toBe(1);
    expect(statusLine()).toContain("Áll.");
    // and leaving the page while it waits
    fireEvent.click(screen.getByText("Indítás"));
    fireEvent.click(screen.getByText("Vissza"));
    await act(async () => grant(stream));
    expect(mic.stops).toBe(2);
  });

  it("two quick taps open one microphone, and a stop closes it", async () => {
    const grants: ((stream: unknown) => void)[] = [];
    const stream = { getTracks: () => [{ stop: () => mic.stops++ }] };
    installMicrophone(() => new Promise((resolve) => grants.push(resolve)));
    startLevelMode();
    fireEvent.click(screen.getByText("Indítás"));
    fireEvent.click(screen.getByText("Megállítás"));
    fireEvent.click(screen.getByText("Indítás"));
    await act(async () => grants.forEach((g) => g(stream)));
    // the first start was overtaken: its stream is closed at once; the second runs
    expect(mic.stops).toBe(1);
    fireEvent.click(screen.getByText("Megállítás"));
    expect(mic.stops).toBe(2);
  });

  it("a browser without getUserMedia says so", async () => {
    startLevelMode();
    fireEvent.click(screen.getByText("Indítás"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        LEVEL_STATE_TEXT.unsupported,
      ),
    );
  });
});

/*
  THE TEXTS ON THE SERVER (acrobot 68682): what is typed on the computer is there on the iPad and the iPhone. What turns these red: the
  list not shown, a text not opened into the editor, a save that does not create the first time and update after, a delete without the
  shared confirm dialog, the old browser text uploaded without being asked, or kept after the decision.
*/
const DETAIL = {
  id: "s1",
  title: "Kalcium v4",
  body: SCRIPT,
  createdAt: "2026-12-07T21:00:00.000Z",
  updatedAt: "2026-12-07T21:30:00.000Z",
};

describe("Súgó: the texts on the server", () => {
  it("lists the saved texts and opens one into the editor", async () => {
    scriptsApi.list.mockResolvedValue({
      items: [{ id: "s1", title: "Kalcium v4", updatedAt: DETAIL.updatedAt }],
    });
    scriptsApi.get.mockResolvedValue(DETAIL);
    render(<TeleprompterPage />);
    await screen.findByText("Kalcium v4");
    fireEvent.click(screen.getByText("Megnyitás"));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Szöveg") as HTMLTextAreaElement).value,
      ).toBe(SCRIPT),
    );
    expect((screen.getByLabelText("Cím") as HTMLInputElement).value).toBe(
      "Kalcium v4",
    );
    expect(screen.getByText("Mentve")).toBeTruthy();
  });

  it("the first save creates (a missing title from the first heading), the next updates", async () => {
    scriptsApi.create.mockResolvedValue({ ...DETAIL, title: "1. MI A KH?" });
    scriptsApi.update.mockResolvedValue({
      ...DETAIL,
      title: "1. MI A KH?",
      body: `${SCRIPT}\nÚj sor.`,
    });
    render(<TeleprompterPage />);
    fireEvent.change(screen.getByLabelText("Szöveg"), {
      target: { value: SCRIPT },
    });
    expect(screen.getByText("Még nincs mentve")).toBeTruthy();
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(scriptsApi.create).toHaveBeenCalledWith("token-1", {
        title: "1. MI A KH?",
        body: SCRIPT,
      }),
    );
    await screen.findByText("Mentve");
    fireEvent.change(screen.getByLabelText("Szöveg"), {
      target: { value: `${SCRIPT}\nÚj sor.` },
    });
    expect(screen.getByText("Nem mentett változás")).toBeTruthy();
    fireEvent.click(screen.getByText("Mentés"));
    await waitFor(() =>
      expect(scriptsApi.update).toHaveBeenCalledWith("token-1", "s1", {
        title: "1. MI A KH?",
        body: `${SCRIPT}\nÚj sor.`,
      }),
    );
  });

  it("deletes only after the shared confirm dialog", async () => {
    scriptsApi.list.mockResolvedValue({
      items: [{ id: "s1", title: "Kalcium v4", updatedAt: DETAIL.updatedAt }],
    });
    scriptsApi.remove.mockResolvedValue(undefined);
    render(<TeleprompterPage />);
    await screen.findByText("Kalcium v4");
    fireEvent.click(screen.getByText("Törlés"));
    expect(scriptsApi.remove).not.toHaveBeenCalled();
    expect(
      screen.getByText("Törlöd ezt a súgó-szöveget: Kalcium v4?"),
    ).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByText("Törlés"));
    await waitFor(() =>
      expect(scriptsApi.remove).toHaveBeenCalledWith("token-1", "s1"),
    );
  });

  it("the old browser text is offered, never uploaded by itself; Nem kell drops it", async () => {
    localStorage.setItem("acropora.sugo.v1", JSON.stringify({ text: SCRIPT }));
    render(<TeleprompterPage />);
    await screen.findByText(
      /Ebben a böngészőben van egy korábban beírt szöveg/,
    );
    expect(scriptsApi.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Nem kell"));
    await waitFor(() =>
      expect(
        screen.queryByText(/Ebben a böngészőben van egy korábban beírt szöveg/),
      ).toBeNull(),
    );
    const stored = JSON.parse(localStorage.getItem("acropora.sugo.v1") ?? "{}");
    expect([stored.importDecided, stored.text]).toEqual([true, undefined]);
    expect(scriptsApi.create).not.toHaveBeenCalled();
  });

  it("Feltöltés uploads the old text once, under a title that says where it came from", async () => {
    localStorage.setItem("acropora.sugo.v1", JSON.stringify({ text: SCRIPT }));
    scriptsApi.create.mockResolvedValue({
      ...DETAIL,
      title: "Korábbi szöveg (ebből a böngészőből)",
    });
    render(<TeleprompterPage />);
    fireEvent.click(await screen.findByText("Feltöltés"));
    await waitFor(() =>
      expect(scriptsApi.create).toHaveBeenCalledWith("token-1", {
        title: "Korábbi szöveg (ebből a böngészőből)",
        body: SCRIPT,
      }),
    );
    await waitFor(() => expect(screen.queryByText("Feltöltés")).toBeNull());
    expect(scriptsApi.create).toHaveBeenCalledTimes(1);
  });
});
