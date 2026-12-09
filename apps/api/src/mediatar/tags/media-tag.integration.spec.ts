import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import { mediaTaxonWithDescendants } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import type { MediaTagKind } from "@acropora/types";

import { MediaTagRepository } from "./media-tag.repository.js";

/*
  THE MEDIATAR'S TAGS, ON THE DATABASE (mediatar-ai-cimkezes). What turns this red: a person's tag twice becoming two rows (or the second
  call failing); a rerun bringing back an AI tag a person turned down; a rerun touching a person's tag; a second scene, person mark or
  value on one quality axis standing beside the first instead of replacing it (while a turned-down one stays); a search counting a
  turned-down AI tag, or missing a person's tag of the same key; the search's order not stable; a rerun of a run adding a row instead of
  updating it.
*/
const gate = integrationDatabaseGate(process.env);

describe("Media tags, on the database", { skip: gate.mode === "skip" }, () => {
  const tag = `${Date.now() % 100_000_000}`.padStart(8, "0");
  const repo = new MediaTagRepository();
  // one kind's keys, the way the search asks it now: a one-term ANY expression on assetIdsMatching (the old one-tag query is gone)
  const withTag = (
    kind: MediaTagKind,
    keys: string[],
    page: number,
    size: number,
    within?: readonly string[],
  ) =>
    repo.assetIdsMatching(
      { match: "any", terms: [{ kind, keys }] },
      page,
      size,
      within ? { within } : {},
    );
  const asset = (n: string) => `0000${tag}-0000-4000-8000-0000000000${n}`;
  const A = asset("0a");
  const B = asset("0b");
  const C = asset("0c");
  const ASSETS = [A, B, C];
  // the re-tagging test's pictures: kept out of ASSETS, which the searches of the other tests filter by
  const F = asset("0f");
  const G = asset("10");
  const H = asset("11");
  // the replace-rule tests' own pictures (card f29e1f81): the earlier tests above read F, G and H
  const I = asset("12");
  const J = asset("13");
  // the no-parent-beside-a-species tests' pictures (card f29e1f81)
  const K = asset("14");
  const L = asset("15");
  const M = asset("16");
  // the species-only-on-HIGH test's picture (card ce7a1796)
  const N = asset("17");
  const RETAG = [F, G, H, I, J, K, L, M, N];
  const DAYS: string[] = [];
  const BATCH_DAYS: string[] = [];

  before(() => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
  });

  after(async () => {
    await prisma.mediaAssetTag.deleteMany({
      where: { assetId: { in: [...ASSETS, ...RETAG] } },
    });
    await prisma.mediaTaggingRun.deleteMany({
      where: { assetId: { in: [...ASSETS, ...RETAG] } },
    });
    await prisma.mediaTaggingBatch.deleteMany({
      where: { day: { in: BATCH_DAYS } },
    });
    await prisma.mediaTaggingDailyUsage.deleteMany({
      where: { day: { in: DAYS } },
    });
    nincsMaradek([
      {
        nev: "MediaAssetTag (a teszt képei)",
        darab: await prisma.mediaAssetTag.count({
          where: { assetId: { in: [...ASSETS, ...RETAG] } },
        }),
      },
      {
        nev: "MediaTaggingRun (a teszt képei)",
        darab: await prisma.mediaTaggingRun.count({
          where: { assetId: { in: [...ASSETS, ...RETAG] } },
        }),
      },
    ]);
  });

  const keysOf = async (assetId: string) =>
    (await repo.listByAsset(assetId))
      .map(
        (r) =>
          `${r.source}:${r.kind}:${r.key}${r.rejectedAt ? ":rejected" : ""}`,
      )
      .sort();

  it("a person's tag twice is one row; an AI rerun keeps a turned-down tag turned down, never touches a person's tag, and does not keep what its answer no longer says", async () => {
    const first = await repo.addHuman({
      assetId: A,
      kind: "TAXON",
      key: "ACROPORA",
      level: "GENUS",
      createdById: "u1",
    });
    const second = await repo.addHuman({
      assetId: A,
      kind: "TAXON",
      key: "ACROPORA",
      level: "GENUS",
      createdById: "u2",
    });
    assert.deepEqual(
      [first.created, second.created, second.row.id],
      [true, false, first.row.id],
    );

    await repo.applyAiTags(
      A,
      [
        { kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "HIGH" },
        { kind: "TAXON", key: "FISH", level: "GROUP", confidence: "LOW" },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    const fish = (await repo.listByAsset(A)).find((r) => r.key === "FISH")!;
    await repo.setRejected(fish.id, { at: new Date(), byId: "u1" });
    await repo.applyAiTags(
      A,
      [{ kind: "TAXON", key: "FISH", level: "GROUP", confidence: "HIGH" }],
      "gpt-5.1",
      "media-tags/v2",
    );
    // the second answer said only FISH (turned down): the AI's earlier ACROPORA is gone with the answer that did not repeat it (card f29e1f81);
    // the person's ACROPORA and the turned-down FISH stay
    assert.deepEqual(await keysOf(A), [
      "AI:TAXON:FISH:rejected",
      "HUMAN:TAXON:ACROPORA",
    ]);
  });

  it("a rerun with the species list: the answer replaces the AI's earlier tags (the genus, the group and an unrelated one go); a person's tag on the genus stays, and a turned-down species stays turned down", async () => {
    // F: tagged at genus level by the first run, a person added the genus too, and an unrelated fish was seen
    await repo.addHuman({
      assetId: F,
      kind: "TAXON",
      key: "ACROPORA",
      level: "GENUS",
      createdById: "u1",
    });
    await repo.applyAiTags(
      F,
      [
        {
          kind: "TAXON",
          key: "ACROPORA",
          level: "GENUS",
          confidence: "MEDIUM",
        },
        {
          kind: "TAXON",
          key: "SURGEONFISH",
          level: "GROUP",
          confidence: "LOW",
        },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    await repo.applyAiTags(
      F,
      [
        {
          kind: "TAXON",
          key: "ACROPORA_AUSTERA",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(F), [
      "AI:TAXON:ACROPORA_AUSTERA",
      "HUMAN:TAXON:ACROPORA",
    ]);

    // G: the species was turned down by a person, the AI says it again: the species stays turned down, and the genus of the first run, which the new
    // answer does not say, is gone with it (the answer replaces the AI's earlier tags)
    await repo.applyAiTags(
      G,
      [
        {
          kind: "TAXON",
          key: "ACROPORA",
          level: "GENUS",
          confidence: "MEDIUM",
        },
        {
          kind: "TAXON",
          key: "ACROPORA_AUSTERA",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    const species = (await repo.listByAsset(G)).find(
      (r) => r.key === "ACROPORA_AUSTERA",
    )!;
    await repo.setRejected(species.id, { at: new Date(), byId: "u1" });
    await repo.applyAiTags(
      G,
      [
        {
          kind: "TAXON",
          key: "ACROPORA_AUSTERA",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(G), ["AI:TAXON:ACROPORA_AUSTERA:rejected"]);
  });

  it("a person said it is not an Acropora: a rerun that names a species of it writes no species, and the search for the genus does not find the picture again", async () => {
    await repo.applyAiTags(
      H,
      [
        {
          kind: "TAXON",
          key: "ACROPORA",
          level: "GENUS",
          confidence: "MEDIUM",
        },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    const genus = (await repo.listByAsset(H)).find(
      (r) => r.key === "ACROPORA",
    )!;
    await repo.setRejected(genus.id, { at: new Date(), byId: "u1" });
    await repo.applyAiTags(
      H,
      [
        {
          kind: "TAXON",
          key: "ACROPORA_AUSTERA",
          level: "SPECIES",
          confidence: "HIGH",
        },
        // another branch is not shut by it
        {
          kind: "TAXON",
          key: "SURGEONFISH",
          level: "GROUP",
          confidence: "LOW",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(H), [
      "AI:TAXON:ACROPORA:rejected",
      "AI:TAXON:SURGEONFISH",
    ]);
    const found = await withTag(
      "TAXON",
      mediaTaxonWithDescendants("ACROPORA"),
      1,
      200,
    );
    assert.ok(!found.ids.includes(H));
  });

  it("a single-choice kind: the new scene, person mark and quality value replace the AI's earlier ones, and an axis the new answer does not say is gone; a turned-down one stays", async () => {
    await repo.applyAiTags(
      B,
      [
        { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "HIGH" },
        { kind: "PERSON", key: "NONE", level: null, confidence: null },
        { kind: "QUALITY", key: "SHARP", level: null, confidence: null },
        { kind: "QUALITY", key: "DARK", level: null, confidence: null },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    const dark = (await repo.listByAsset(B)).find((r) => r.key === "DARK")!;
    await repo.setRejected(dark.id, { at: new Date(), byId: "u1" });
    await repo.applyAiTags(
      B,
      [
        { kind: "SCENE", key: "SHOP", level: null, confidence: "MEDIUM" },
        { kind: "PERSON", key: "PRESENT", level: null, confidence: null },
        { kind: "QUALITY", key: "BLOWN_OUT", level: null, confidence: null },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(B), [
      "AI:PERSON:PRESENT",
      "AI:QUALITY:BLOWN_OUT",
      "AI:QUALITY:DARK:rejected",
      "AI:SCENE:SHOP",
    ]);
  });

  it("the search: a person's tag counts even where the AI's of the same key was turned down; a turned-down AI tag alone does not; pages are stable", async () => {
    // A: AI ACROPORA (standing) + HUMAN ACROPORA; C: AI ACROPORA turned down, nothing else
    await repo.applyAiTags(
      C,
      [{ kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "LOW" }],
      "gpt-5.1",
      "media-tags/v1",
    );
    const cTag = (await repo.listByAsset(C))[0]!;
    await repo.setRejected(cTag.id, { at: new Date(), byId: "u1" });
    const found = await withTag(
      "TAXON",
      ["ACROPORA", "ACROPORA_TENUIS"],
      1,
      50,
    );
    const ours = found.ids.filter((id) => ASSETS.includes(id));
    assert.deepEqual(ours, [A]);
    // FISH on A is turned down: A is not a FISH picture
    assert.deepEqual(
      (await withTag("TAXON", ["FISH"], 1, 200)).ids.filter((id) =>
        ASSETS.includes(id),
      ),
      [],
    );
    // a page and the next one never repeat an id, and their union is the first two-row page
    const both = await withTag("QUALITY", ["SHARP", "BLOWN_OUT"], 1, 2);
    const p1 = await withTag("QUALITY", ["SHARP", "BLOWN_OUT"], 1, 1);
    const p2 = await withTag("QUALITY", ["SHARP", "BLOWN_OUT"], 2, 1);
    assert.deepEqual([...p1.ids, ...p2.ids], both.ids.slice(0, 2));
    assert.equal(both.total, p1.total);
    // the total is its own count, and it is the number of distinct pictures: the whole set in one page agrees with it
    const all = await withTag("QUALITY", ["SHARP", "BLOWN_OUT"], 1, 200);
    assert.equal(all.total, all.ids.length);
    assert.equal(new Set(all.ids).size, all.ids.length);
    assert.ok(all.ids.includes(B));
  });

  it("the search within a set of pictures (an album's): the page and the exact total are over that set only", async () => {
    const quality = ["SHARP", "BLOWN_OUT"];
    const all = await withTag("QUALITY", quality, 1, 200);
    assert.ok(all.ids.includes(B));
    // only B: B is found, and the count is B alone
    const onlyB = await withTag("QUALITY", quality, 1, 200, [B]);
    assert.deepEqual([onlyB.ids, onlyB.total], [[B], 1]);
    // everything but B: B is not in the page and not in the count
    const rest = all.ids.filter((id) => id !== B);
    const withoutB = await withTag("QUALITY", quality, 1, 200, rest);
    assert.deepEqual([...withoutB.ids].sort(), [...rest].sort());
    assert.equal(withoutB.total, rest.length);
    // the whole set as the set is the search without a set; an empty or a foreign set finds nothing
    const whole = await withTag("QUALITY", quality, 1, 200, all.ids);
    assert.deepEqual([whole.ids, whole.total], [all.ids, all.total]);
    assert.deepEqual(await withTag("QUALITY", quality, 1, 200, []), {
      ids: [],
      total: 0,
    });
    assert.deepEqual(
      await withTag("QUALITY", quality, 1, 200, ["no-such-asset"]),
      { ids: [], total: 0 },
    );
    // a page inside the set is one row, and the total stays the set's
    const page = await withTag("QUALITY", quality, 1, 1, all.ids);
    assert.equal(page.ids.length, 1);
    assert.equal(page.total, all.total);
  });

  it("a run row per picture, model, prompt version, size and detail: a rerun updates it, another size adds one", async () => {
    const run = {
      assetId: A,
      model: "gpt-5.1",
      promptVersion: "media-tags/v1",
      imageSize: "preview",
      detail: "low",
      status: "FAILED" as const,
      errorCode: "timeout",
      inputTokens: null,
      outputTokens: null,
      ms: 47000,
      answerKeys: [],
      applied: false,
      createdById: "u1",
    };
    await repo.saveRun(run);
    assert.equal(await repo.hasDoneRun(A, "preview", "low"), false);
    await repo.saveRun({
      ...run,
      status: "DONE",
      errorCode: null,
      inputTokens: 812,
      outputTokens: 95,
      ms: 4100,
      answerKeys: ["TAXON:ACROPORA"],
      applied: true,
    });
    await repo.saveRun({
      ...run,
      imageSize: "thumbnail",
      status: "DONE",
      errorCode: null,
      inputTokens: 300,
      outputTokens: 90,
    });
    // the dropped keys (card ce7a1796): a run saved with some reads them back (its own row: the v2 prompt version, so the rows asserted below stay
    // as they were); one saved without reads an empty list (the column's default)
    await repo.saveRun({
      ...run,
      promptVersion: "media-tags/v2",
      status: "DONE",
      errorCode: "DROPPED_2",
      inputTokens: 900,
      answerKeys: ["TAXON:ZEBRASOMA"],
      droppedKeys: [
        "taxa:NOT_ON_LIST:ZEBRASOMA_KITALALT",
        "taxa:NOT_ON_LIST:NOT_KEY_SHAPED",
      ],
      applied: false,
    });
    const all = await repo.runsOf(A);
    assert.deepEqual(
      all.find((r) => r.promptVersion === "media-tags/v2")?.droppedKeys,
      [
        "taxa:NOT_ON_LIST:ZEBRASOMA_KITALALT",
        "taxa:NOT_ON_LIST:NOT_KEY_SHAPED",
      ],
    );
    assert.deepEqual(
      all
        .filter((r) => r.promptVersion === "media-tags/v1")
        .map((r) => r.droppedKeys ?? []),
      [[], []],
    );
    const runs = all.filter((r) => r.promptVersion === "media-tags/v1");
    assert.deepEqual(
      runs
        .map((r) => [r.imageSize, r.status, r.inputTokens, r.answerKeys.length])
        .sort(),
      [
        ["preview", "DONE", 812, 1],
        ["thumbnail", "DONE", 300, 0],
      ],
    );
    assert.equal(await repo.hasDoneRun(A, "preview", "low"), true);
    assert.equal(await repo.hasDoneRun(A, "preview", "high"), false);
  });

  it("the daily ceiling: calls up to the limit are counted, the next is refused, the tokens add up", async () => {
    const day = `2099-${tag.slice(0, 2)}-${tag.slice(2, 4)}`;
    DAYS.push(day);
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await repo.reserveCall(day, 3));
    await repo.addUsage(day, 800, 90);
    await repo.addUsage(day, 300, 80);
    assert.deepEqual(answers, [true, true, true, false]);
    assert.deepEqual(await repo.usageOf(day), {
      calls: 3,
      inputTokens: 1100,
      outputTokens: 170,
    });
    assert.deepEqual(await repo.usageOf("2099-99-99"), {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("a call given back (the AI service's per-minute 429, card 9fdd6c73) frees its place under the ceiling, and never goes below zero", async () => {
    const day = `2097-${tag.slice(0, 2)}-${tag.slice(2, 4)}`;
    DAYS.push(day);
    assert.deepEqual(
      [await repo.reserveCall(day, 2), await repo.reserveCall(day, 2)],
      [true, true],
    );
    assert.equal(await repo.reserveCall(day, 2), false, "at the ceiling");
    await repo.releaseCall(day);
    assert.equal((await repo.usageOf(day)).calls, 1);
    assert.equal(await repo.reserveCall(day, 2), true, "the place is free");
    for (let i = 0; i < 3; i++) await repo.releaseCall(day);
    assert.equal((await repo.usageOf(day)).calls, 0, "never below zero");
    // a day without a row: nothing to give back, and no row is made
    await repo.releaseCall("2097-99-99");
    assert.equal((await repo.usageOf("2097-99-99")).calls, 0);
  });

  it("the first calls of a new day at the same moment: none fails, and the ceiling still holds", async () => {
    const day = `2098-${tag.slice(0, 2)}-${tag.slice(2, 4)}`;
    DAYS.push(day);
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => repo.reserveCall(day, 3)),
    );
    assert.deepEqual([answers.filter(Boolean).length, answers.length], [3, 8]);
    assert.equal((await repo.usageOf(day)).calls, 3);
  });

  it("the scheduled run's 'done': tagged or refused by the AI, or touched by a person; a failed call waits a day and stops at three; the day's sent pictures add up", async () => {
    const D = asset("0d");
    const E = asset("0e");
    ASSETS.push(D, E);
    // B has AI tags and a DONE run is not needed: any tag row counts; C has a turned-down AI tag; D only a FAILED run; E nothing
    await repo.saveRun({
      assetId: D,
      model: "unknown",
      promptVersion: "unknown",
      imageSize: "preview",
      detail: "low",
      status: "FAILED",
      errorCode: "timeout",
      inputTokens: null,
      outputTokens: null,
      ms: 47000,
      answerKeys: [],
      applied: false,
      createdById: null,
    });
    // a failure of just now waits a day; a day later it is retried; the third failure parks the picture for good
    const now = new Date();
    const dayLater = new Date(now.getTime() + 25 * 60 * 60_000);
    assert.deepEqual(
      [...(await repo.processedAmong([A, B, C, D, E], now))].sort(),
      [A, B, C, D].sort(),
    );
    assert.deepEqual(
      [...(await repo.processedAmong([A, B, C, D, E], dayLater))].sort(),
      [A, B, C].sort(),
    );
    const failed = (await repo.runsOf(D))[0]!;
    for (let i = 0; i < 2; i++)
      await repo.saveRun({
        ...failed,
        failures: undefined,
        updatedAt: undefined,
      });
    assert.equal((await repo.runsOf(D))[0]!.failures, 3);
    assert.deepEqual(
      [...(await repo.processedAmong([A, B, C, D, E], dayLater))].sort(),
      [A, B, C, D].sort(),
    );
    assert.deepEqual([...(await repo.processedAmong([]))], []);

    const day = `2097-${tag.slice(0, 2)}-${tag.slice(2, 4)}`;
    BATCH_DAYS.push(day);
    const row = {
      day,
      startedAt: new Date(),
      finishedAt: new Date(),
      considered: 5,
      alreadyDone: 3,
      sent: 2,
      done: 2,
      refused: 0,
      failed: 0,
      skipped: 0,
      inputTokens: 3392,
      outputTokens: 140,
      stopReason: "LIBRARY_END",
    };
    await repo.saveBatch(row);
    await repo.saveBatch({ ...row, sent: 3 });
    assert.equal(await repo.batchSentOn(day), 5);
    assert.equal(await repo.batchSentOn("2097-99-99"), 0);
    const latest = await repo.latestBatches(200);
    assert.ok(
      latest.some(
        (b) => b.day === day && b.sent === 3 && b.stopReason === "LIBRARY_END",
      ),
    );
  });

  // card f29e1f81 (acrobot 2026-12-08): the live album had a wrong species from an earlier run (an Amphiprion ocellaris tagged PREMNAS_BIACULEATUS at MEDIUM);
  // a re-run that names the right one must replace it, not sit beside it, and a key said again must carry the NEW confidence
  it("a re-run's answer replaces the AI's earlier taxa: the wrong species of the first run is gone, a key said again takes the new confidence, an empty answer clears the taxa", async () => {
    await repo.applyAiTags(
      I,
      [
        { kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "LOW" },
        {
          kind: "TAXON",
          key: "SURGEONFISH",
          level: "GROUP",
          confidence: "MEDIUM",
        },
        { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "HIGH" },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    await repo.applyAiTags(
      I,
      [
        { kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "HIGH" },
        { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "MEDIUM" },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    const rows = await repo.listByAsset(I);
    assert.deepEqual(await keysOf(I), [
      "AI:SCENE:CLOSE_UP",
      "AI:TAXON:ACROPORA",
    ]);
    assert.deepEqual(rows.map((r) => [r.key, r.confidence]).sort(), [
      ["ACROPORA", "HIGH"],
      ["CLOSE_UP", "MEDIUM"],
    ]);
    // an answer with no taxon (nothing living in the picture) clears the taxa and leaves the rest of its own answer
    await repo.applyAiTags(
      I,
      [{ kind: "SCENE", key: "SHOP", level: null, confidence: "LOW" }],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(I), ["AI:SCENE:SHOP"]);
  });

  it("a person's tag and a turned-down AI tag survive any number of re-runs, and a person's tag on a key the AI says again is its own row", async () => {
    await repo.addHuman({
      assetId: J,
      kind: "TAXON",
      key: "FISH",
      level: "GROUP",
      createdById: "u1",
    });
    await repo.applyAiTags(
      J,
      [
        { kind: "TAXON", key: "FISH", level: "GROUP", confidence: "MEDIUM" },
        { kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "LOW" },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    const acropora = (await repo.listByAsset(J)).find(
      (r) => r.source === "AI" && r.key === "ACROPORA",
    )!;
    await repo.setRejected(acropora.id, { at: new Date(), byId: "u1" });
    for (const version of ["media-tags/v1", "media-tags/v2", "media-tags/v2"])
      await repo.applyAiTags(
        J,
        [
          {
            kind: "TAXON",
            key: "SURGEONFISH",
            level: "GROUP",
            confidence: "HIGH",
          },
        ],
        "gpt-5.1",
        version,
      );
    assert.deepEqual(await keysOf(J), [
      "AI:TAXON:ACROPORA:rejected",
      "AI:TAXON:SURGEONFISH",
      "HUMAN:TAXON:FISH",
    ]);
  });

  // card f29e1f81 (the two cases measured on the stage test album): FISH stood beside CENTROPYGE_LORICULA and the genus ZEBRASOMA beside
  // ZEBRASOMA_XANTHURUM. The runs that left them were before the replace rule (the old code kept the earlier run's tags), so a re-run now clears them, and the
  // OS also refuses to WRITE a group or genus beside a taxon under it, whatever the tagger's answer holds.
  it("the measured cases: an answer that holds a group and its species, or a genus and its species, writes only the species; a known-good answer (a species, an unrelated taxon, a sibling species) is written whole", async () => {
    await repo.applyAiTags(
      K,
      [
        { kind: "TAXON", key: "FISH", level: "GROUP", confidence: "HIGH" },
        {
          kind: "TAXON",
          key: "CENTROPYGE_LORICULA",
          level: "SPECIES",
          confidence: "HIGH",
        },
        { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "HIGH" },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(K), [
      "AI:SCENE:CLOSE_UP",
      "AI:TAXON:CENTROPYGE_LORICULA",
    ]);
    await repo.applyAiTags(
      K,
      [
        {
          kind: "TAXON",
          key: "ZEBRASOMA",
          level: "GENUS",
          confidence: "MEDIUM",
        },
        {
          kind: "TAXON",
          key: "ZEBRASOMA_XANTHURUM",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(K), ["AI:TAXON:ZEBRASOMA_XANTHURUM"]);
    // known good
    await repo.applyAiTags(
      L,
      [
        {
          kind: "TAXON",
          key: "ZEBRASOMA_XANTHURUM",
          level: "SPECIES",
          confidence: "HIGH",
        },
        { kind: "TAXON", key: "ANTHIAS", level: "GROUP", confidence: "LOW" },
        {
          kind: "TAXON",
          key: "ZEBRASOMA_DESJARDINII",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(L), [
      "AI:TAXON:ANTHIAS",
      "AI:TAXON:ZEBRASOMA_DESJARDINII",
      "AI:TAXON:ZEBRASOMA_XANTHURUM",
    ]);
  });

  it("a re-run clears the double an old run left (FISH beside the species): the new answer replaces it, and the answer's own confidence is kept", async () => {
    // the state the stage picture had: two AI rows written by two earlier runs
    await prisma.mediaAssetTag.createMany({
      data: [
        {
          assetId: M,
          kind: "TAXON",
          key: "CENTROPYGE_LORICULA",
          level: "SPECIES",
          confidence: "MEDIUM",
          source: "AI",
          model: "gpt-5.1",
          promptVersion: "media-tags/v2",
        },
        {
          assetId: M,
          kind: "TAXON",
          key: "FISH",
          level: "GROUP",
          confidence: "HIGH",
          source: "AI",
          model: "gpt-5.1",
          promptVersion: "media-tags/v2",
        },
      ],
    });
    assert.deepEqual(await keysOf(M), [
      "AI:TAXON:CENTROPYGE_LORICULA",
      "AI:TAXON:FISH",
    ]);
    await repo.applyAiTags(
      M,
      [
        {
          kind: "TAXON",
          key: "CENTROPYGE_LORICULA",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    const rows = await repo.listByAsset(M);
    assert.deepEqual(
      rows.map((r) => [r.key, r.confidence]),
      [["CENTROPYGE_LORICULA", "HIGH"]],
    );
  });

  // card ce7a1796 (acrobot 2026-12-09, measured on 25 pictures x 3 runs) and barracuda's review of #3346: a species below HIGH is a suggestion, and the
  // picture gets its genus; the real answer has no genus beside a species (the AI service's guard takes it out), so the answers here have none
  it("a species below HIGH is not written, the picture gets its genus instead (the real answer has no genus beside the species); a HIGH species is written; a re-run that is only unsure replaces the earlier species by the genus", async () => {
    await repo.applyAiTags(
      N,
      [
        {
          kind: "TAXON",
          key: "ZEBRASOMA_DESJARDINII",
          level: "SPECIES",
          confidence: "MEDIUM",
        },
        {
          kind: "TAXON",
          key: "CENTROPYGE_LORICULA",
          level: "SPECIES",
          confidence: "HIGH",
        },
        { kind: "TAXON", key: "ANTHIAS", level: "GROUP", confidence: "LOW" },
        { kind: "SCENE", key: "CLOSE_UP", level: null, confidence: "LOW" },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    assert.deepEqual(await keysOf(N), [
      "AI:SCENE:CLOSE_UP",
      "AI:TAXON:ANTHIAS",
      "AI:TAXON:CENTROPYGE_LORICULA",
      "AI:TAXON:ZEBRASOMA",
    ]);
    const rows = await repo.listByAsset(N);
    assert.deepEqual(
      rows
        .filter((r) => r.key === "ZEBRASOMA")
        .map((r) => [r.level, r.confidence]),
      [["GENUS", "MEDIUM"]],
    );
    // the earlier sure species is gone with the re-run, and the unsure one gives its genus
    await repo.applyAiTags(
      N,
      [
        {
          kind: "TAXON",
          key: "CENTROPYGE_LORICULA",
          level: "SPECIES",
          confidence: "LOW",
        },
      ],
      "gpt-5.1",
      "media-tags/v1",
    );
    assert.deepEqual(await keysOf(N), ["AI:TAXON:CENTROPYGE"]);
  });

  it("a person's species keeps the AI's group above it out: the group is not written, the person's tag is untouched, and a person's group does not hold back the AI's species", async () => {
    await repo.addHuman({
      assetId: M,
      kind: "TAXON",
      key: "ZEBRASOMA_XANTHURUM",
      level: "SPECIES",
      createdById: "u1",
    });
    await repo.applyAiTags(
      M,
      [
        { kind: "TAXON", key: "FISH", level: "GROUP", confidence: "HIGH" },
        {
          kind: "TAXON",
          key: "SURGEONFISH",
          level: "GROUP",
          confidence: "MEDIUM",
        },
        { kind: "TAXON", key: "ANTHIAS", level: "GROUP", confidence: "LOW" },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(M), [
      "AI:TAXON:ANTHIAS",
      "HUMAN:TAXON:ZEBRASOMA_XANTHURUM",
    ]);
    // the other way: a person's GROUP, the AI names a species under it: both stay
    await repo.addHuman({
      assetId: M,
      kind: "TAXON",
      key: "ANTHIAS",
      level: "GROUP",
      createdById: "u1",
    });
    await repo.applyAiTags(
      M,
      [
        {
          kind: "TAXON",
          key: "ZEBRASOMA_DESJARDINII",
          level: "SPECIES",
          confidence: "HIGH",
        },
      ],
      "gpt-5.1",
      "media-tags/v2",
    );
    assert.deepEqual(await keysOf(M), [
      "AI:TAXON:ZEBRASOMA_DESJARDINII",
      "HUMAN:TAXON:ANTHIAS",
      "HUMAN:TAXON:ZEBRASOMA_XANTHURUM",
    ]);
  });

  it("removing: only a person's tag", async () => {
    // its own AI tag: the earlier tests' AI tags on A are replaced by their later answers
    await repo.applyAiTags(
      A,
      [{ kind: "TAXON", key: "ACROPORA", level: "GENUS", confidence: "LOW" }],
      "gpt-5.1",
      "media-tags/v1",
    );
    const ai = (await repo.listByAsset(A)).find(
      (r) => r.source === "AI" && r.key === "ACROPORA",
    )!;
    const human = (await repo.listByAsset(A)).find(
      (r) => r.source === "HUMAN",
    )!;
    assert.equal(await repo.removeHuman(ai.id), false);
    assert.equal(await repo.removeHuman(human.id), true);
    assert.equal(await repo.removeHuman(human.id), false);
  });
});
