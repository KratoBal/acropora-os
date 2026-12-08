import { describe, expect, it } from "vitest";
import type { MediaProjectView } from "@acropora/types";
import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";

import {
  PROJECT_STATUS_LABELS,
  folderSteps,
  monthChoices,
  monthLabel,
  nasRootOf,
  projectErrorMessage,
  titleProblemText,
} from "./media-projects-format";

const project = (over: Partial<MediaProjectView> = {}): MediaProjectView => ({
  id: "p1",
  code: "2026-12-kalcium-alapok",
  title: "Kalcium alapok",
  status: "PLANNING",
  month: "2026-12",
  relativePath: "2026/2026-12-kalcium-alapok",
  nasUrl: "smb://nas.belso/projektek/2026/2026-12-kalcium-alapok",
  finderPath: "/Volumes/projektek/2026/2026-12-kalcium-alapok",
  folders: MEDIA_PROJECT_FOLDERS,
  cutDone: null,
  youtubeVideoId: null,
  youtubeUrl: null,
  publishedRenderAssetId: null,
  archivedAt: null,
  createdByName: "Anna",
  createdAt: "2026-12-08T10:00:00.000Z",
  updatedAt: "2026-12-08T10:00:00.000Z",
  ...over,
});

describe("the months and the labels", () => {
  it("the month choices run from two months back to ten ahead, across a year end, and the label is the Hungarian month", () => {
    const choices = monthChoices(new Date(2026, 11, 15));
    expect(choices).toHaveLength(13);
    expect(choices[0]).toEqual({ value: "2026-10", label: "2026. október" });
    expect(choices[2]).toEqual({ value: "2026-12", label: "2026. december" });
    expect(choices[3]).toEqual({ value: "2027-01", label: "2027. január" });
    expect(choices.at(-1)).toEqual({
      value: "2027-10",
      label: "2027. október",
    });
    expect(monthLabel("2026-02")).toBe("2026. február");
    expect(monthLabel("nem-honap")).toBe("nem-honap");
  });

  it("every status has a Hungarian label", () => {
    expect(Object.values(PROJECT_STATUS_LABELS)).toEqual([
      "Tervezés",
      "Forgatás",
      "Vágás",
      "Kész",
      "Közzétéve",
    ]);
  });
});

describe("the title and the errors", () => {
  it("an empty title is no problem yet; one without a letter or digit, or over 120 characters, is, in Hungarian", () => {
    expect(titleProblemText("")).toBeNull();
    expect(titleProblemText("   ")).toBeNull();
    expect(titleProblemText("Kalcium alapok")).toBeNull();
    expect(titleProblemText("!!! ???")).toMatch(/betű vagy szám/);
    expect(titleProblemText("a".repeat(121))).toMatch(/1-120 karakter/);
  });

  it("each server code has its own sentence, none shows the code, and a status without a code has one too", () => {
    const sentences = [
      "invalid_title",
      "invalid_month",
      "invalid_status",
      "invalid_youtube",
      "invalid_project",
    ].map((code) => projectErrorMessage(400, code));
    expect(new Set(sentences).size).toBe(5);
    expect(sentences.every((text) => !/[a-z]+_[a-z]+/.test(text))).toBe(true);
    expect(projectErrorMessage(403)).toMatch(/nincs jogod/);
    expect(projectErrorMessage(404)).toMatch(/már nincs meg/);
    expect(projectErrorMessage(500)).toMatch(/nem sikerült/);
  });
});

describe("the folder steps", () => {
  it("the NAS root is the address without the year and the code; without an address, or when it does not end in the path, there is no root", () => {
    expect(nasRootOf(project())).toBe("smb://nas.belso/projektek");
    expect(nasRootOf(project({ nasUrl: null, finderPath: null }))).toBeNull();
    expect(
      nasRootOf(project({ nasUrl: "smb://nas.belso/mas/utvonal" })),
    ).toBeNull();
  });

  it("the steps name the root, the year, the exact code and the number of subfolders; without a root they say the address is not set", () => {
    const steps = folderSteps(project());
    expect(steps).toHaveLength(4);
    expect(steps[0]).toContain("smb://nas.belso/projektek");
    expect(steps[1]).toContain("2026");
    expect(steps[2]).toContain("2026-12-kalcium-alapok");
    expect(steps[3]).toContain("11 almappát");
    expect(folderSteps(project({ nasUrl: null, finderPath: null }))[0]).toMatch(
      /még nincs beállítva/,
    );
  });
});
