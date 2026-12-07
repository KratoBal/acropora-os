import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  hasPermission,
  PERMISSIONS,
  USER_ROLES,
  type Session,
  type UnasRelationRebuildRun,
  type UnasRelationRebuildRunsResponse,
  type UnasRelationRebuildSchedulerStatus,
  type UserRole,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  durationSeconds,
  UnasRelationRebuildPage,
} from "./unas-relation-rebuild-page";

/*
  THE READ-ONLY RUN LIST OF THE RELATION REBUILD (task os-kapcsolat-ujraepites-futasok). WHAT TURNS RED: a stopped run shown as a plan; an error not
  winning; the empty page saying the same thing for "too early", "not set up" and "invalid configuration" (the to-do of each is different: wait,
  decide, fix the value); the drift counting a writing run; a button that WRITES on this page; the page open to a role without products.view.
*/
const api = vi.hoisted(() => ({ listRuns: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/unas-relation-rebuild", () => ({
  unasRelationRebuildApi: api,
}));

const session = (role: UserRole): Session => ({
  id: `session-${role}`,
  token: `token-${role}`,
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: role,
    email: `${role.toLowerCase()}@acropora.local`,
    displayName: role,
    role,
    customerId: null,
    supplierId: null,
  },
});

const run = (
  over: Partial<UnasRelationRebuildRun> = {},
): UnasRelationRebuildRun => ({
  id: "r1",
  startedAt: "2026-12-07T01:10:00.000Z",
  completedAt: "2026-12-07T01:10:09.000Z",
  applied: false,
  stopped: false,
  errorCode: null,
  rowsBefore: 100,
  rowsPlanned: 102,
  similarRelationsPlanned: 60,
  similarRelationsWritten: 0,
  similarRelationsRemoved: 0,
  similarReferencesUnresolved: 1,
  accessoryRelationsPlanned: 42,
  accessoryRelationsWritten: 0,
  accessoryRelationsRemoved: 0,
  accessoryReferencesUnresolved: 0,
  unreadableSnapshots: 2,
  withoutExternalId: 3,
  ...over,
});

const ON: UnasRelationRebuildSchedulerStatus = {
  enabled: true,
  configInvalid: false,
  windowStartHour: 2,
  windowEndHour: 5,
};
const OFF: UnasRelationRebuildSchedulerStatus = {
  enabled: false,
  configInvalid: false,
  windowStartHour: null,
  windowEndHour: null,
};
const answer = (
  runs: UnasRelationRebuildRun[],
  scheduler = ON,
): UnasRelationRebuildRunsResponse => ({ scheduler, runs });

describe("UnasRelationRebuildPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.session = session("OWNER");
    api.listRuns.mockResolvedValue(answer([run()]));
  });

  it("shows the run with its rows, the four counters of each kind, how long it took and the scheduler beside it", async () => {
    render(<UnasRelationRebuildPage />);
    expect(
      await screen.findByText("Tervet készített", { selector: "span" }),
    ).toBeInTheDocument();
    const table = within(screen.getByRole("table"));
    expect(table.getByText(/100 → 102/)).toBeInTheDocument();
    expect(table.getByText("(+2)")).toBeInTheDocument();
    expect(screen.getByText("9 mp")).toBeInTheDocument();
    expect(
      screen.getByText(/2 olvashatatlan, 3 azonosító nélkül/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Be van kapcsolva (02:00–05:00)"),
    ).toBeInTheDocument();
    expect(api.listRuns).toHaveBeenCalledWith(
      "token-OWNER",
      20,
      expect.anything(),
    );
  });

  it("the four states each have their own word: an error wins, a stopped run is not a plan, a write is written", async () => {
    api.listRuns.mockResolvedValue(
      answer([
        run({
          id: "e",
          errorCode: "UNAS_RELATION_REBUILD_FAILED",
          stopped: true,
          applied: true,
        }),
        run({ id: "s", stopped: true }),
        run({ id: "a", applied: true }),
        run({ id: "p" }),
      ]),
    );
    render(<UnasRelationRebuildPage />);
    await screen.findByText("UNAS_RELATION_REBUILD_FAILED");
    const badges = screen
      .getAllByText(
        /^(Hiba|Megállt a nagy változás határán|Írt|Tervet készített)$/,
        { selector: "span" },
      )
      .map((el) => el.textContent);
    expect(badges).toEqual([
      "Hiba",
      "Megállt a nagy változás határán",
      "Írt",
      "Tervet készített",
    ]);
  });

  it("three plans in a row: the movement between plans is +3 and the gap from the database +9, not a daily +6 average; an unfinished run has no duration", async () => {
    api.listRuns.mockResolvedValue(
      answer([
        run({ id: "p3", rowsBefore: 100, rowsPlanned: 109, completedAt: null }),
        run({ id: "p2", rowsBefore: 100, rowsPlanned: 106 }),
        run({ id: "p1", rowsBefore: 100, rowsPlanned: 103 }),
      ]),
    );
    render(<UnasRelationRebuildPage />);
    expect(await screen.findByText("+9 sor")).toBeInTheDocument(); // the gap: what the big-change limit stands on
    expect(
      screen.getByText(
        "100 → 109 sor; a nagy változás határa erre a számra áll",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("+3 sor")).toBeInTheDocument(); // the movement from plan to plan
    expect(
      screen.getByText(/2 terv-párból, a legnagyobb 3/),
    ).toBeInTheDocument();
    expect(durationSeconds(run({ completedAt: null }))).toBeNull();
    expect(durationSeconds(run())).toBe(9);
  });

  it("a write between two plans drops that pair, and with no pair the movement says so instead of showing a number", async () => {
    api.listRuns.mockResolvedValue(
      answer([
        run({ id: "after", rowsBefore: 110, rowsPlanned: 113 }),
        run({ id: "write", applied: true, rowsBefore: 100, rowsPlanned: 110 }),
        run({ id: "before", rowsBefore: 100, rowsPlanned: 104 }),
      ]),
    );
    render(<UnasRelationRebuildPage />);
    expect(await screen.findByText("+3 sor")).toBeInTheDocument(); // the gap of the latest plan (110 -> 113)
    expect(
      screen.getByText(
        "Nincs két egymás utáni terv, amelyek között nem történt írás",
      ),
    ).toBeInTheDocument();
  });

  it("an empty list says WHY, differently for each reason: too early, not switched on, invalid configuration", async () => {
    api.listRuns.mockResolvedValue(answer([], ON));
    const first = render(<UnasRelationRebuildPage />);
    expect(await screen.findByText("Még nincs futás")).toBeInTheDocument();
    expect(
      screen.getByText(
        /BE VAN KAPCSOLVA ebben a környezetben \(csendes ablak 02:00 és 05:00 között\)/,
      ),
    ).toBeInTheDocument();
    first.unmount();

    api.listRuns.mockResolvedValue(answer([], OFF));
    const second = render(<UnasRelationRebuildPage />);
    expect(
      await screen.findByText("Az ütemező nincs bekapcsolva"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nem késik: fel sem húztuk/)).toBeInTheDocument();
    expect(screen.queryByText("Még nincs futás")).not.toBeInTheDocument();
    second.unmount();

    api.listRuns.mockResolvedValue(
      answer([], {
        ...ON,
        configInvalid: true,
        windowStartHour: null,
        windowEndHour: null,
      }),
    );
    render(<UnasRelationRebuildPage />);
    expect(
      await screen.findByText("Az ütemező beállítása érvénytelen"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Az ütemező nincs bekapcsolva"),
    ).not.toBeInTheDocument();
  });

  it("is read only: nothing on the page starts, writes or changes anything", async () => {
    render(<UnasRelationRebuildPage />);
    await screen.findByText("Tervet készített", { selector: "span" });
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Frissítés",
    ]);
    expect(api).toEqual({ listRuns: expect.any(Function) }); // the client has no other call to make
  });

  it("a failed load shows the error with a retry that asks again", async () => {
    api.listRuns.mockRejectedValueOnce(new Error("503 nem elérhető"));
    render(<UnasRelationRebuildPage />);
    await screen.findByText("503 nem elérhető");
    fireEvent.click(screen.getByRole("button", { name: "Újrapróbálás" }));
    await waitFor(() => expect(api.listRuns).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText("Tervet készített", { selector: "span" }),
    ).toBeInTheDocument();
  });

  it("a role without products.view gets the refusal and no request is sent", () => {
    const denied = USER_ROLES.find(
      (role) => !hasPermission({ role }, PERMISSIONS.PRODUCTS_VIEW),
    );
    expect(denied).toBeDefined(); // control: there IS such a role, so this test can tell
    auth.session = session(denied!);
    render(<UnasRelationRebuildPage />);
    expect(
      screen.getByText("Nincs hozzáférésed a kapcsolat-újraépítés futásaihoz"),
    ).toBeInTheDocument();
    expect(api.listRuns).not.toHaveBeenCalled();
  });
});
