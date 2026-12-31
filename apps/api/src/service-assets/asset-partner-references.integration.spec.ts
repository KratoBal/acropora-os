/**
 * WHAT A PARTNER ACCOUNT MAY REFERENCE WHEN IT FILES OR CHANGES AN ASSET
 * (2026-12-30, acrobot): its own company as owner, a unit it holds, a parent it
 * can see. Owner, address and aquarium are not changed by a partner at all. On
 * real rows, because the rule is about what the database ends up holding.
 *
 * The first cases are the shapes the mobile editor sends (`departmentId`,
 * `parentAssetId` and plain fields): they must keep working.
 */
import "reflect-metadata";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import {
  BadRequestException,
  ForbiddenException,
  type HttpException,
} from "@nestjs/common";
import { prisma } from "@acropora/database";
import { assetEventText, type AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { InMemoryDocumentStore } from "./document-store/in-memory-document-store.js";
import { ServiceAssetsRepository } from "./service-assets.repository.js";
import {
  REFERENCE_REFUSAL_MESSAGE,
  ServiceAssetsService,
} from "./service-assets.service.js";

const gate = integrationDatabaseGate(process.env);
const PREFIX = "PARTREF";
/** a label code has to be issued before an asset can take it */
const LABELS = Array.from({ length: 60 }, (_, i) => `Q${7001 + i}`);

async function removeLeftovers() {
  // the labels first: a deleted asset would leave one half-assigned
  await prisma.assetLabel.deleteMany({ where: { code: { in: LABELS } } });
  await prisma.asset.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.aquarium.deleteMany({
    where: { aquariumNumber: { startsWith: PREFIX } },
  });
  await prisma.userWorksheetDepartment.deleteMany({
    where: { user: { email: { startsWith: PREFIX.toLowerCase() } } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: PREFIX.toLowerCase() } },
  });
  // children first: a unit with a child under it cannot be deleted
  await prisma.worksheetDepartment.deleteMany({
    where: {
      customer: { customerNumber: { startsWith: PREFIX } },
      parentId: { not: null },
    },
  });
  await prisma.worksheetDepartment.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.supplier.deleteMany({ where: { code: { startsWith: PREFIX } } });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

/** A company with its supplier record, as service partners are stored. */
async function company(mark: string) {
  const customer = await prisma.customer.create({
    data: {
      customerNumber: `${PREFIX}-${mark}`,
      type: "COMPANY",
      displayName: `${PREFIX} ${mark}`,
    },
    select: { id: true },
  });
  const supplier = await prisma.supplier.create({
    data: {
      code: `${PREFIX}${mark}`,
      name: `${PREFIX} ${mark}`,
      customerId: customer.id,
    },
    select: { id: true },
  });
  return { customerId: customer.id, supplierId: supplier.id };
}

const unit = async (customerId: string, code: string) =>
  (
    await prisma.worksheetDepartment.create({
      data: { customerId, code, name: `${PREFIX} ${code}` },
      select: { id: true },
    })
  ).id;

describe(
  "asset writes by a partner account",
  { skip: gate.mode === "skip" },
  () => {
    const assets = new ServiceAssetsService(
      new ServiceAssetsRepository(),
      new InMemoryDocumentStore(),
    );
    let own = { customerId: "", supplierId: "" };
    let other = { customerId: "", supplierId: "" };
    let heldA = "";
    let heldB = "";
    let notHeld = "";
    let foreignUnit = "";
    let internal: AuthenticatedUser;
    let customerAccount: AuthenticatedUser;
    let supplierAccount: AuthenticatedUser;
    let plainAccount: AuthenticatedUser;
    let heldTank = "";
    let notHeldTank = "";
    let foreignTank = "";
    let counter = 0;

    async function tank(suffix: string, customerId: string, unitId: string) {
      const { id } = await prisma.aquarium.create({
        data: {
          aquariumNumber: `${PREFIX}-${suffix}`,
          name: `${PREFIX} ${suffix}`,
          ownershipType: "CUSTOMER",
          customerId,
          departmentId: unitId,
        },
        select: { id: true },
      });
      return id;
    }

    const assign = async (
      id: string,
      aquariumId: string | null,
      by: AuthenticatedUser,
    ) =>
      assets.assignAquarium(
        id,
        {
          aquariumId,
          expectedUpdatedAt: (await row(id)).updatedAt.toISOString(),
        },
        by.id,
        by,
      );

    async function account(
      mark: string,
      role: "OWNER" | "PARTNER_SERVICE",
      link: { customerId?: string; supplierId?: string },
      units: string[] = [],
    ): Promise<AuthenticatedUser> {
      const email = `${PREFIX.toLowerCase()}-${mark}@example.invalid`;
      const { id } = await prisma.user.create({
        data: {
          email,
          displayName: `${PREFIX} ${mark}`,
          role,
          ...link,
          unitAssignments: {
            create: units.map((departmentId) => ({ departmentId })),
          },
        },
        select: { id: true },
      });
      return {
        id,
        email,
        displayName: `${PREFIX} ${mark}`,
        role,
        customerId: link.customerId ?? null,
        supplierId: link.supplierId ?? null,
      } as AuthenticatedUser;
    }

    const input = (extra: Record<string, unknown> = {}) =>
      ({
        ownerType: "SUPPLIER",
        ownerId: own.supplierId,
        departmentId: heldA,
        kind: "EQUIPMENT",
        name: `${PREFIX} eszköz ${(counter += 1)}`,
        labelCode: LABELS[counter - 1],
        ...extra,
      }) as never;

    const file = async (extra: Record<string, unknown> = {}) =>
      assets.create(input(extra), internal.id, internal);

    const row = (id: string) =>
      prisma.asset.findUniqueOrThrow({
        where: { id },
        select: {
          supplierId: true,
          departmentId: true,
          parentAssetId: true,
          aquariumId: true,
          name: true,
          updatedAt: true,
        },
      });

    const change = async (
      id: string,
      patch: Record<string, unknown>,
      by: AuthenticatedUser,
    ) =>
      assets.update(
        id,
        {
          ...patch,
          expectedUpdatedAt: (await row(id)).updatedAt.toISOString(),
        } as never,
        by.id,
        by,
      );

    const refusal = async (attempt: () => Promise<unknown>) => {
      try {
        await attempt();
      } catch (error) {
        const http = error as HttpException;
        return { status: http.getStatus(), message: http.message, error };
      }
      throw new Error("expected a refusal");
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      await prisma.assetLabel.createMany({
        data: LABELS.map((code) => ({ code })),
      });
      own = await company("A");
      other = await company("B");
      heldA = await unit(own.customerId, "PRA");
      heldB = await unit(own.customerId, "PRB");
      notHeld = await unit(own.customerId, "PRC");
      foreignUnit = await unit(other.customerId, "PRD");
      internal = await account("belso", "OWNER", {});
      customerAccount = await account(
        "vevo",
        "PARTNER_SERVICE",
        { customerId: own.customerId },
        [heldA, heldB],
      );
      supplierAccount = await account("szallito", "PARTNER_SERVICE", {
        supplierId: own.supplierId,
      });
      heldTank = await tank("T1", own.customerId, heldA);
      notHeldTank = await tank("T2", own.customerId, notHeld);
      foreignTank = await tank("T3", other.customerId, foreignUnit);
      plainAccount = await account(
        "jeloletlen",
        "PARTNER_SERVICE",
        { customerId: own.customerId },
        [heldA],
      );
      await prisma.userServiceCapability.createMany({
        data: [customerAccount, supplierAccount, internal].map((user) => ({
          userId: user.id,
          capability: "AQUARIUM_ASSET_ASSIGN" as const,
        })),
      });
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
    });

    it("moves its asset between the units it holds, with a parent it can see", async () => {
      const parent = await file({ departmentId: heldB });
      const asset = await file();
      await change(
        asset.id,
        { departmentId: heldB, parentAssetId: parent.id },
        customerAccount,
      );
      let stored = await row(asset.id);
      assert.equal(stored.departmentId, heldB);
      assert.equal(stored.parentAssetId, parent.id);
      await change(
        asset.id,
        { parentAssetId: null, name: `${PREFIX} átnevezve` },
        customerAccount,
      );
      stored = await row(asset.id);
      assert.equal(stored.parentAssetId, null);
      assert.equal(stored.name, `${PREFIX} átnevezve`);
    });

    it("files an asset on a held unit, on both kinds of partner account", async () => {
      const byCustomer = await assets.create(
        input(),
        customerAccount.id,
        customerAccount,
      );
      assert.equal((await row(byCustomer.id)).supplierId, own.supplierId);
      const bySupplier = await assets.create(
        input({ departmentId: heldB }),
        supplierAccount.id,
        supplierAccount,
      );
      assert.equal((await row(bySupplier.id)).departmentId, heldB);
    });

    it("answers one message for every unit or parent it may not name, and writes nothing", async () => {
      const elsewhere = await file({ departmentId: notHeld });
      const theirs = await file({
        ownerId: other.supplierId,
        departmentId: foreignUnit,
      });
      const asset = await file();
      const before = await row(asset.id);
      for (const patch of [
        { departmentId: notHeld },
        { departmentId: foreignUnit },
        { departmentId: "no-such-unit" },
        { parentAssetId: elsewhere.id },
        { parentAssetId: theirs.id },
        { parentAssetId: "no-such-asset" },
      ]) {
        const answer = await refusal(() =>
          change(asset.id, patch, customerAccount),
        );
        assert.equal(answer.status, 400, JSON.stringify(patch));
        assert.equal(
          answer.message,
          REFERENCE_REFUSAL_MESSAGE,
          JSON.stringify(patch),
        );
      }
      assert.deepEqual(await row(asset.id), before);
    });

    it("does not take owner, address or aquarium from a partner", async () => {
      const asset = await file();
      const before = await row(asset.id);
      for (const by of [customerAccount, supplierAccount])
        for (const patch of [
          { ownerType: "SUPPLIER", ownerId: other.supplierId },
          { ownerType: "CUSTOMER", ownerId: own.customerId },
          { aquariumId: "no-such-aquarium" },
          { customerAddressId: "no-such-address" },
        ])
          await assert.rejects(
            () => change(asset.id, patch, by),
            ForbiddenException,
            JSON.stringify(patch),
          );
      assert.deepEqual(await row(asset.id), before);
    });

    it("files nothing under another owner or on a unit it does not hold", async () => {
      const count = () =>
        prisma.asset.count({ where: { name: { startsWith: PREFIX } } });
      const start = await count();
      for (const by of [customerAccount, supplierAccount])
        for (const extra of [
          { ownerId: other.supplierId, departmentId: foreignUnit },
          { ownerId: other.supplierId },
          { ownerId: "no-such-owner" },
          { departmentId: foreignUnit },
          { departmentId: "no-such-unit" },
        ]) {
          const answer = await refusal(() =>
            assets.create(input(extra), by.id, by),
          );
          assert.equal(answer.message, REFERENCE_REFUSAL_MESSAGE);
          assert.ok(answer.error instanceof BadRequestException);
        }
      await assert.rejects(
        () =>
          assets.create(
            input({ departmentId: notHeld }),
            customerAccount.id,
            customerAccount,
          ),
        BadRequestException,
      );
      assert.equal(await count(), start);
    });

    it("words a refused label code for the caller on update too", async () => {
      const holder = await file();
      const asset = await file();
      const { label } = await prisma.asset.findUniqueOrThrow({
        where: { id: holder.id },
        select: { label: { select: { code: true } } },
      });
      const labelCode = label!.code;
      const forPartner = await refusal(() =>
        change(asset.id, { labelCode }, customerAccount),
      );
      assert.match(forPartner.message, /nem köthető|nincs kiadva/);
      assert.doesNotMatch(forPartner.message, new RegExp(holder.assetNumber));
      const forUs = await refusal(() =>
        change(asset.id, { labelCode }, internal),
      );
      assert.match(forUs.message, new RegExp(holder.assetNumber));
    });

    it("takes a form sent back whole, when the references are unchanged", async () => {
      const parent = await file({ departmentId: notHeld });
      const child = await file({ parentAssetId: parent.id });
      for (const by of [customerAccount, supplierAccount]) {
        await change(
          child.id,
          {
            ownerType: "SUPPLIER",
            ownerId: own.supplierId,
            customerAddressId: null,
            departmentId: heldA,
            parentAssetId: parent.id,
            name: `${PREFIX} eszköz átnevezve ${by.id}`,
          },
          by,
        );
        const after = await row(child.id);
        assert.equal(after.name, `${PREFIX} eszköz átnevezve ${by.id}`);
        assert.equal(after.parentAssetId, parent.id);
      }
    });

    const moves = (assetId: string) =>
      prisma.assetEvent.count({
        where: { assetId, type: "PLACEMENT_CHANGED" },
      });

    it("keeps the aquarium when the whole form comes back with the same owner", async () => {
      // the account without the assignment right, and our own web editor, which
      // sends the owner on every save and never the aquarium
      for (const by of [plainAccount, internal]) {
        const asset = await file();
        await assign(asset.id, heldTank, customerAccount);
        const before = await moves(asset.id);
        const name = `${PREFIX} eszköz mentve ${by.id} ${asset.id}`;
        await change(
          asset.id,
          {
            ownerType: "SUPPLIER",
            ownerId: own.supplierId,
            customerAddressId: null,
            departmentId: heldA,
            parentAssetId: null,
            name,
          },
          by,
        );
        const after = await row(asset.id);
        assert.equal(after.name, name);
        assert.equal(after.aquariumId, heldTank);
        assert.equal(await moves(asset.id), before);
      }
    });

    it("takes the aquarium off an asset moved away from it, and says so", async () => {
      for (const by of [internal, customerAccount]) {
        const asset = await file();
        await assign(asset.id, heldTank, customerAccount);
        const before = await moves(asset.id);
        // the web editor's shape: the owner and the new unit, no aquarium
        await change(
          asset.id,
          {
            ownerType: "SUPPLIER",
            ownerId: own.supplierId,
            departmentId: heldB,
          },
          by,
        );
        const after = await row(asset.id);
        assert.equal(after.departmentId, heldB);
        assert.equal(after.aquariumId, null);
        assert.equal(await moves(asset.id), before + 1);
        // the removal itself is what that event records
        const last = await prisma.assetEvent.findFirstOrThrow({
          where: { assetId: asset.id, type: "PLACEMENT_CHANGED" },
          orderBy: { occurredAt: "desc" },
          select: { type: true, payload: true },
        });
        assert.equal(
          assetEventText(last as Parameters<typeof assetEventText>[0]),
          "Elhelyezés módosítva: lekerült az akváriumról",
        );
      }
    });

    it("keeps an aquarium whose place is unknown, or is where the asset goes", async () => {
      const loose = await tank("T4", own.customerId, heldA);
      await prisma.aquarium.update({
        where: { id: loose },
        data: { departmentId: null },
      });
      const first = await file();
      await assign(first.id, loose, internal);
      await change(first.id, { departmentId: heldB }, internal);
      assert.equal((await row(first.id)).aquariumId, loose);

      const second = await file({ departmentId: heldB });
      await assign(second.id, heldTank, internal);
      await change(second.id, { departmentId: heldA }, internal);
      assert.equal((await row(second.id)).aquariumId, heldTank);
    });

    it("counts the tank's unit with everything under it, and not what is above it", async () => {
      const under = async (code: string) =>
        (
          await prisma.worksheetDepartment.create({
            data: {
              customerId: own.customerId,
              parentId: heldA,
              code,
              name: `${PREFIX} ${code}`,
            },
            select: { id: true },
          })
        ).id;
      const [left, right] = [await under("BAL"), await under("JOBB")];
      const move = async (
        tankId: string,
        from: string,
        to: string,
      ): Promise<{ tank: string | null; events: number }> => {
        const asset = await file({ departmentId: from });
        await assign(asset.id, tankId, internal);
        const before = await moves(asset.id);
        await change(asset.id, { departmentId: to }, internal);
        return {
          tank: (await row(asset.id)).aquariumId,
          events: (await moves(asset.id)) - before,
        };
      };
      // down from the tank's own unit, and between two units under it
      assert.deepEqual(await move(heldTank, heldA, left), {
        tank: heldTank,
        events: 0,
      });
      assert.deepEqual(await move(heldTank, left, right), {
        tank: heldTank,
        events: 0,
      });
      // the stored tank sent back with the new unit does not keep it on
      const resent = await file();
      await assign(resent.id, heldTank, internal);
      await change(
        resent.id,
        { departmentId: heldB, aquariumId: heldTank },
        internal,
      );
      assert.equal((await row(resent.id)).aquariumId, null);
      // the other way round: the tank stands lower than where the asset goes
      const lower = await tank("T5", own.customerId, left);
      assert.deepEqual(await move(lower, left, heldA), {
        tank: null,
        events: 1,
      });
    });

    it("refuses a new address or aquarium on a supplier's asset from the general save", async () => {
      const asset = await file();
      await assign(asset.id, heldTank, customerAccount);
      for (const patch of [
        { aquariumId: foreignTank },
        { customerAddressId: "address-of-nobody" },
        // the same with the owner sent back, the editor's shape
        {
          ownerType: "SUPPLIER" as const,
          ownerId: own.supplierId,
          aquariumId: foreignTank,
        },
      ])
        await assert.rejects(
          change(asset.id, patch, internal),
          (error: { status?: number }) => error.status === 400,
        );
      assert.equal((await row(asset.id)).aquariumId, heldTank);
      // the stored values sent back, and taking the aquarium off, still save
      await change(asset.id, { aquariumId: heldTank }, internal);
      await change(asset.id, { aquariumId: null }, internal);
      assert.equal((await row(asset.id)).aquariumId, null);
    });

    it("drops the aquarium when the asset really changes owner", async () => {
      const asset = await file();
      await assign(asset.id, heldTank, customerAccount);
      await change(
        asset.id,
        {
          ownerType: "SUPPLIER",
          ownerId: other.supplierId,
          departmentId: foreignUnit,
          parentAssetId: null,
        },
        internal,
      );
      const after = await row(asset.id);
      assert.equal(after.supplierId, other.supplierId);
      assert.equal(after.aquariumId, null);
    });

    it("assigns and removes an aquarium of a held unit, as the portal sends it", async () => {
      const asset = await file();
      await assign(asset.id, heldTank, customerAccount);
      assert.equal((await row(asset.id)).aquariumId, heldTank);
      await assign(asset.id, null, customerAccount);
      assert.equal((await row(asset.id)).aquariumId, null);
    });

    it("takes only an aquarium the caller can see, with one message for the rest", async () => {
      const asset = await file();
      const before = await row(asset.id);
      for (const [by, aquariumId] of [
        [customerAccount, notHeldTank],
        [customerAccount, foreignTank],
        [customerAccount, "no-such-aquarium"],
        // a supplier account sees no aquarium at all
        [supplierAccount, heldTank],
        [supplierAccount, foreignTank],
      ] as const) {
        const got = await refusal(() => assign(asset.id, aquariumId, by));
        assert.equal(got.status, 400, aquariumId);
        assert.equal(got.message, REFERENCE_REFUSAL_MESSAGE, aquariumId);
      }
      assert.deepEqual(await row(asset.id), before);
    });

    it("keeps the assignment behind its capability", async () => {
      const asset = await file();
      await assert.rejects(
        () => assign(asset.id, heldTank, plainAccount),
        ForbiddenException,
      );
      assert.equal((await row(asset.id)).aquariumId, null);
    });

    it("lets our own people assign as before", async () => {
      const asset = await file();
      await assign(asset.id, foreignTank, internal);
      assert.equal((await row(asset.id)).aquariumId, foreignTank);
    });

    it("leaves our own people as before", async () => {
      const asset = await file();
      await change(
        asset.id,
        {
          ownerType: "SUPPLIER",
          ownerId: other.supplierId,
          departmentId: foreignUnit,
        },
        internal,
      );
      const stored = await row(asset.id);
      assert.equal(stored.supplierId, other.supplierId);
      assert.equal(stored.departmentId, foreignUnit);
    });
  },
);
