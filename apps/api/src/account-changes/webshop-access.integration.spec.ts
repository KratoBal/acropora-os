import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { HttpMedusaAdminClient } from "../integrations/medusa/medusa-admin.client.js";
import type { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import { NotificationLogRepository } from "../notifications/notification-log.repository.js";
import type { AdminNoticeService } from "./admin-notice.service.js";
import {
  WEBSHOP_ACCESS_BLIND_MS,
  WebshopAccessScheduler,
} from "./webshop-access.scheduler.js";

/**
 * THE WATCH OF THE WEBSHOP'S ADMINS AND KEYS, over the real client and the real log; the shop's answers and the notice are fakes.
 *
 * RED when: the first look is silent, or does not name what it found; a new account or key is not told, or told twice; one nobody was reached
 * about is taken for told; a revoked key counts; a shop that cannot be read is silent for ever, or says it every quarter of an hour.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = `wsa${Date.now() % 1_000_000}`;
const id = (name: string) => `${PREFIX}_${name}`;

describe("Webshop access watch", { skip: gate.mode === "skip" }, () => {
  const log = new NotificationLogRepository();
  const clear = () =>
    prisma.domainEvent.deleteMany({
      where: { aggregateId: { startsWith: PREFIX } },
    });
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
  });
  after(async () => {
    await clear();
    await prisma.$disconnect();
  });

  const setup = async () => {
    await clear();
    const shop = {
      status: 200,
      users: [{ id: id("u1"), email: "a@web.example" }],
      keys: [
        { id: id("k1"), title: "OS", redacted: "sk_a***1", revoked_at: null },
        {
          id: id("k0"),
          title: "Régi",
          redacted: "sk_0***0",
          revoked_at: "2026-01-01",
        },
      ] as Record<string, unknown>[],
      count: null as number | null,
    };
    const asked: string[] = [];
    const told: { title: string; body: string }[] = [];
    const reach = { value: 1 };
    const scheduler = new WebshopAccessScheduler(
      {
        resolve: async () => ({ apiKey: "sk_x" }),
      } as unknown as MedusaCredentialProvider,
      {
        tell: async (
          notice: Parameters<AdminNoticeService["tell"]>[0],
        ): Promise<{ reached: number }> => {
          told.push(notice);
          await log.recordAccessNotice({
            subjects: notice.subjects,
            channel: "mail",
            attempts: [{ userId: "u", delivered: reach.value > 0 }],
          });
          return { reached: reach.value };
        },
      } as unknown as AdminNoticeService,
      log,
      (apiKey) =>
        new HttpMedusaAdminClient(
          { baseUrl: "http://shop.example", apiKey } as never,
          (async (url: string) => {
            asked.push(url);
            const users = url.includes("/admin/users");
            const rows = users ? shop.users : shop.keys;
            return new Response(
              JSON.stringify({
                [users ? "users" : "api_keys"]: rows,
                count: shop.count ?? rows.length,
              }),
              { status: shop.status },
            );
          }) as typeof fetch,
        ),
    );
    let at = Date.parse("2026-12-31T10:00:00Z");
    scheduler.now = () => new Date(at);
    const later = (ms: number) => {
      at += ms;
    };
    return { shop, asked, told, reach, scheduler, later };
  };

  it("the first look lists everything, a second one is quiet", async () => {
    const { scheduler, told, asked } = await setup();
    assert.deepEqual(await scheduler.runOnce(), {
      outcome: "BASELINE",
      fresh: 2,
      reached: 1,
    });
    assert.match(told[0]!.body, /1 admin fiók és 1 titkos kulcs/);
    assert.match(told[0]!.body, /Admin fiók: a@web\.example, azonosító \.\./);
    assert.match(told[0]!.body, /Titkos kulcs: OS \(sk_a\*\*\*1\)/);
    assert.doesNotMatch(told[0]!.body, /Régi/);
    assert.equal((await scheduler.runOnce()).outcome, "IDLE");
    assert.equal(told.length, 1);
    // the token column is never asked for
    assert.ok(asked.every((url) => !url.includes("token")));
    assert.ok(asked.some((url) => url.includes("type=secret")));
  });

  it("a new account and a new key are told once, and again if nobody was reached", async () => {
    const { shop, scheduler, told, reach } = await setup();
    await scheduler.runOnce();
    shop.users.push({ id: id("u2"), email: "idegen@web.example" });
    reach.value = 0;
    assert.equal((await scheduler.runOnce()).outcome, "NEW");
    reach.value = 1;
    assert.equal((await scheduler.runOnce()).outcome, "NEW");
    assert.equal(told[2]!.title, "Új hozzáférés a webshophoz");
    assert.match(told[2]!.body, /^Admin fiók: idegen@web\.example, azonosító/);
    assert.equal(told[2]!.body.split("\n").length, 1);
    // our own key replacement: every old one revoked, one new
    shop.keys = [
      { id: id("k2"), title: "Új", redacted: "sk_b***2", revoked_at: null },
    ];
    assert.equal((await scheduler.runOnce()).outcome, "NEW");
    assert.match(told[3]!.body, /^Titkos kulcs: Új/);
    assert.equal((await scheduler.runOnce()).outcome, "IDLE");
  });

  it("an unreadable shop is no alarm, after an hour it is said once, and its end too", async () => {
    const { shop, scheduler, told, later } = await setup();
    await scheduler.runOnce();
    shop.status = 401;
    assert.equal((await scheduler.runOnce()).outcome, "UNREADABLE");
    later(WEBSHOP_ACCESS_BLIND_MS - 1);
    await scheduler.runOnce();
    assert.equal(told.length, 1);
    later(1);
    await scheduler.runOnce();
    later(WEBSHOP_ACCESS_BLIND_MS);
    await scheduler.runOnce();
    assert.deepEqual(
      told.slice(1).map(({ title }) => title),
      ["A webshop hozzáférései nem ellenőrizhetők"],
    );
    shop.status = 200;
    assert.equal((await scheduler.runOnce()).outcome, "IDLE");
    assert.equal(told[2]!.title, "A webshop hozzáférései újra ellenőrizhetők");
    // the hour starts again
    shop.status = 500;
    await scheduler.runOnce();
    assert.equal(told.length, 3);
  });

  it("at night a new one is told at once, the first list and an unreadable shop wait for eight", async () => {
    const { shop, scheduler, told, later } = await setup();
    const HOUR = 60 * 60_000;
    // 22:00 in Budapest
    later(11 * HOUR);
    assert.deepEqual(await scheduler.runOnce(), {
      outcome: "WAITING",
      fresh: 2,
      reached: 0,
    });
    later(10 * HOUR);
    assert.equal((await scheduler.runOnce()).outcome, "BASELINE");
    later(18 * HOUR);
    shop.users.push({ id: id("u3"), email: "ejjel@web.example" });
    assert.equal((await scheduler.runOnce()).outcome, "NEW");
    assert.equal(told.length, 2);
    // 02:00: unreadable for hours, said at eight; readable again at ten at night, said the next morning
    shop.status = 502;
    await scheduler.runOnce();
    later(5 * HOUR);
    await scheduler.runOnce();
    assert.equal(told.length, 2);
    later(HOUR);
    await scheduler.runOnce();
    assert.match(told[2]!.title, /nem ellenőrizhetők/);
    shop.status = 200;
    later(14 * HOUR);
    await scheduler.runOnce();
    assert.equal(told.length, 3);
    later(10 * HOUR);
    await scheduler.runOnce();
    assert.match(told[3]!.title, /újra ellenőrizhetők/);
  });

  it("our key refused for an hour is said at night too, another failure in between starts the hour again", async () => {
    const { shop, scheduler, told, later } = await setup();
    await scheduler.runOnce();
    // 23:00 in Budapest
    later(12 * 60 * 60_000);
    const fail = async (status: number, ms: number) => {
      shop.status = status;
      later(ms);
      await scheduler.runOnce();
      return told.length;
    };
    assert.equal(await fail(401, 0), 1);
    assert.equal(await fail(502, WEBSHOP_ACCESS_BLIND_MS - 1), 1);
    assert.equal(await fail(401, 1), 1);
    assert.equal(await fail(401, WEBSHOP_ACCESS_BLIND_MS - 1), 1);
    assert.equal(await fail(401, 1), 2);
    assert.match(told[1]!.body, /^A webshop legalább egy órája elutasítja/);
    assert.equal(await fail(401, WEBSHOP_ACCESS_BLIND_MS), 2);
  });

  it("told already that the shop cannot be read: an hour of refusing is said all the same, at night, once each time", async () => {
    const { shop, scheduler, told, later } = await setup();
    await scheduler.runOnce();
    const hour = async (status: number) => {
      shop.status = status;
      await scheduler.runOnce();
      later(WEBSHOP_ACCESS_BLIND_MS);
      await scheduler.runOnce();
      return told.length;
    };
    // noon: a failure of the network, said by day; at eleven at night the shop starts refusing our key
    assert.equal(await hour(502), 2);
    later(9 * 60 * 60_000);
    assert.equal(await hour(401), 3);
    assert.match(told[2]!.body, /^A webshop legalább egy órája elutasítja/);
    assert.equal(await hour(401), 3);
    // read again, and refused again: another alarm
    assert.equal(await hour(200), 3);
    assert.equal(await hour(401), 4);
  });

  it("a shop that could be read in between has not refused our key for an hour", async () => {
    const { shop, scheduler, told, later } = await setup();
    await scheduler.runOnce();
    later(12 * 60 * 60_000);
    for (const status of [401, 200, 401, 401]) {
      shop.status = status;
      await scheduler.runOnce();
      later(WEBSHOP_ACCESS_BLIND_MS / 3);
    }
    assert.equal(told.length, 1);
  });

  it("reads a key's date as the shop does", async () => {
    const { shop, scheduler, told } = await setup();
    const key = (name: string, revoked_at: string) => ({
      id: id(name),
      title: name,
      redacted: "sk_c***3",
      revoked_at,
    });
    shop.keys = [
      key("elmult", new Date(Date.now() - 60_000).toISOString()),
      key("eljovendo", new Date(Date.now() + 60_000).toISOString()),
      key("ertelmetlen", "nem dátum"),
    ];
    await scheduler.runOnce();
    assert.match(told[0]!.body, /2 titkos kulcs/);
    assert.match(told[0]!.body, /eljovendo/);
    assert.match(told[0]!.body, /ertelmetlen/);
    assert.doesNotMatch(told[0]!.body, /elmult/);
  });

  it("a list that is cut short counts as unreadable", async () => {
    const { shop, scheduler, told } = await setup();
    shop.count = 500;
    assert.equal((await scheduler.runOnce()).outcome, "UNREADABLE");
    assert.equal(told.length, 0);
  });
});
