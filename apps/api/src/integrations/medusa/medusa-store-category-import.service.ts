import { Injectable } from "@nestjs/common";

import type {
  MedusaAdminClient,
  MedusaCategoryRow,
} from "./medusa-admin.client.js";
import { MedusaCategoryImportRefusedError } from "./medusa-category-import.service.js";
import type { ImportVerification } from "./medusa-category-import.service.js";
import {
  MedusaStoreCategoryLinkRepository,
  type MedusaCategoryLink,
} from "./medusa-category-link.repository.js";
import type { CategoryMapping } from "./medusa-category-tree.js";
import {
  planStoreCategoryImport,
  storeCategoryRankFixes,
  storeCategoryTargets,
  type ExistingStoreCategory,
  type StoreCategoryImportPlan,
  type StoreCategoryNode,
  type StoreCategoryUpdate,
} from "./medusa-store-category-tree.js";

function existingShape(row: MedusaCategoryRow): ExistingStoreCategory {
  return {
    id: row.id,
    externalId: row.external_id,
    handle: row.handle,
    name: row.name,
    parentId: row.parent_category_id,
    isActive: row.is_active,
    description: row.description ?? null,
    metadata: row.metadata ?? null,
    rank: row.rank ?? null,
  };
}

function mappingShape(link: MedusaCategoryLink): CategoryMapping {
  return { ourId: link.categoryId, medusaId: link.medusaCategoryId };
}

export interface StoreCategoryImportReport {
  created: number;
  linkedOnly: number;
  /** Orphans of an earlier tree of ours, taken over by handle: our id written into the shop category, the link moved to our row. */
  adopted: number;
  relinked: number;
  skipped: number;
  /** Linked and nothing to change: skips that got no update and no taken handle. */
  unchanged: number;
  conflicts: string[];
  handleTaken: string[];
  blockedByConflict: string[];
  updates: StoreCategoryUpdate[];
  /** Rank writes of the order pass (category manager, card adf9ee85). */
  reranked: number;
  /** Sibling groups of ours still out of order after the pass, read back: 0 when the order landed. */
  outOfOrderAfter: number;
  /** Created or found in Medusa, but our row was deleted in between: switched off there, not linked (card adf9ee85). */
  switchedOffOrphans: string[];
  /** The storefront's `categories` cache: cleared after a run that wrote, `not-needed` after one that did not. */
  revalidate: "ok" | "not-configured" | "failed" | "not-needed";
  verification: ImportVerification;
}

/**
 * THE ACROPORA TREE TO MEDUSA (SEO P0 PR 10b). The same run shape as the UNAS
 * tree's service (`medusa-category-import.service.ts`): refuse on a truncated
 * list, link what already carries our id, create parent-first, a child of a
 * blocked parent is blocked too, then read back and count.
 *
 * IT NEVER DELETES. A category removed from our tree stays in Medusa as it
 * was, active or not: removing it is a manual step, because the loader does
 * not delete either, and a deleted category takes its product links with it.
 */
@Injectable()
export class MedusaStoreCategoryImportService {
  constructor(private readonly links: MedusaStoreCategoryLinkRepository) {}

  private async current(client: MedusaAdminClient) {
    const list = await client.listProductCategories();
    if (list.truncated)
      throw new MedusaCategoryImportRefusedError(
        "a Medusa kategória-listája kimerítette a limitet, a terv csonkolt halmazon döntene",
      );
    return list.rows;
  }

  async plan(
    client: MedusaAdminClient,
    nodes: readonly StoreCategoryNode[],
  ): Promise<StoreCategoryImportPlan> {
    const targets = storeCategoryTargets(nodes);
    const rows = await this.current(client);
    return planStoreCategoryImport(
      targets,
      rows.map(existingShape),
      (await this.links.all()).map(mappingShape),
    );
  }

  async run(
    client: MedusaAdminClient,
    nodes: readonly StoreCategoryNode[],
    now: Date,
  ): Promise<StoreCategoryImportReport> {
    const targets = storeCategoryTargets(nodes);
    const rows = await this.current(client);
    const plan = planStoreCategoryImport(
      targets,
      rows.map(existingShape),
      (await this.links.all()).map(mappingShape),
    );

    const medusaId = new Map<string, string>();
    for (const cat of rows)
      if (cat.external_id) medusaId.set(cat.external_id, cat.id);

    const report: StoreCategoryImportReport = {
      created: 0,
      linkedOnly: 0,
      adopted: 0,
      relinked: 0,
      skipped: plan.skip.length,
      unchanged: plan.skip.filter(
        (id) =>
          !plan.update.some((u) => u.ourId === id) &&
          !plan.handleTaken.some((h) => h.ourId === id),
      ).length,
      conflicts: plan.conflict.map((c) => c.ourId),
      handleTaken: plan.handleTaken.map((h) => h.ourId),
      blockedByConflict: [],
      updates: [],
      reranked: 0,
      outOfOrderAfter: 0,
      switchedOffOrphans: [],
      revalidate: "not-needed",
      verification: {
        carryingOurId: 0,
        activeAmongThem: 0,
        mappingRowsHere: 0,
        expected: targets.length,
        expectedActive: targets.filter((t) => t.isActive).length,
      },
    };

    // our row deleted between the read and the link: the Medusa category goes off, and its children are blocked like a
    // conflict's, since they have no parent of ours to hang on
    const orphaned = async (ourId: string, id: string) => {
      await client.updateProductCategory(id, { is_active: false });
      report.switchedOffOrphans.push(ourId);
    };

    for (const pair of plan.mapOnly) {
      if (
        !(await this.links.linkUnderTreeLock(
          "link",
          pair.ourId,
          pair.medusaId,
          now,
        ))
      ) {
        await orphaned(pair.ourId, pair.medusaId);
        continue;
      }
      medusaId.set(pair.ourId, pair.medusaId);
      report.linkedOnly += 1;
    }

    // A category whose handle is taken on creation is not created, so its
    // children find no parent below and are blocked by that. One whose handle
    // is taken only on an update still stands, and its children hang on it.
    // A take-over that is not claimed blocks its children the same way.
    const blocked = new Set(plan.conflict.map((c) => c.ourId));
    // a take-over that was not claimed: its own update (planned on the shop category it would have taken) is not written either
    const unclaimed = new Set<string>();
    // the link row under the tree lock FIRST, the shop category (our id as its external_id) only after a claim: a refused or a gone
    // take-over leaves the shop category untouched (no external_id, no switch-off), and its children are blocked like a conflict's
    for (const take of plan.adopt) {
      const claim = await this.links.claimOrphanUnderTreeLock(
        take.ourId,
        take.medusaId,
        now,
      );
      if (claim !== "claimed") {
        blocked.add(take.ourId);
        unclaimed.add(take.ourId);
        if (claim === "refused") report.handleTaken.push(take.ourId);
        else report.blockedByConflict.push(take.ourId);
        continue;
      }
      await client.updateProductCategory(take.medusaId, {
        external_id: take.ourId,
      });
      medusaId.set(take.ourId, take.medusaId);
      report.adopted += 1;
    }

    const stale = new Set(plan.staleMapping);
    for (const target of plan.create) {
      const parent = target.parentOurId
        ? (medusaId.get(target.parentOurId) ?? null)
        : null;
      if (target.parentOurId && (blocked.has(target.parentOurId) || !parent)) {
        blocked.add(target.ourId);
        report.blockedByConflict.push(target.ourId);
        continue;
      }
      const created = await client.createProductCategory({
        name: target.name,
        external_id: target.ourId,
        parent_category_id: parent,
        handle: target.handle,
        is_active: target.isActive,
        description: target.description,
        metadata: target.metadata,
        rank: target.rank,
      });
      const kind = stale.has(target.ourId) ? "relink" : "link";
      if (
        !(await this.links.linkUnderTreeLock(
          kind,
          target.ourId,
          created.id,
          now,
        ))
      ) {
        await orphaned(target.ourId, created.id);
        continue;
      }
      medusaId.set(target.ourId, created.id);
      if (kind === "relink") report.relinked += 1;
      else report.created += 1;
    }

    // the parent's Medusa id, now that this run's creates are done; a
    // parent that is still missing (taken handle, blocked) or in conflict
    // blocks the update, rather than leave the category on its old parent
    for (const update of plan.update) {
      if (unclaimed.has(update.ourId)) continue;
      const parent = update.parentOurId
        ? (medusaId.get(update.parentOurId) ?? null)
        : null;
      if (update.parentOurId && (blocked.has(update.parentOurId) || !parent)) {
        blocked.add(update.ourId);
        report.blockedByConflict.push(update.ourId);
        continue;
      }
      await client.updateProductCategory(update.medusaId, {
        ...update.patch,
        parent_category_id: parent,
      });
      report.updates.push(update);
    }

    // the order pass, on what Medusa holds now; then read back once more for the counts and the order check
    const settled = (await this.current(client)).map(existingShape);
    for (const fix of storeCategoryRankFixes(targets, settled)) {
      await client.updateProductCategory(fix.medusaId, { rank: fix.rank });
      report.reranked += 1;
    }

    const ourIds = new Set(targets.map((t) => t.ourId));
    const after = (await client.listProductCategories()).rows.filter(
      (cat) => cat.external_id && ourIds.has(cat.external_id),
    );
    report.outOfOrderAfter = new Set(
      storeCategoryRankFixes(targets, after.map(existingShape)).map(
        (fix) =>
          after.find((cat) => cat.id === fix.medusaId)?.parent_category_id ??
          null,
      ),
    ).size;
    report.verification = {
      carryingOurId: after.length,
      activeAmongThem: after.filter((cat) => cat.is_active).length,
      mappingRowsHere: (await this.links.all()).length,
      expected: targets.length,
      expectedActive: targets.filter((t) => t.isActive).length,
    };

    const wrote =
      report.created +
      report.linkedOnly +
      report.adopted +
      report.relinked +
      report.updates.length +
      report.reranked +
      report.switchedOffOrphans.length;
    if (wrote > 0)
      report.revalidate = await client.revalidateStorefront(["categories"]);
    return report;
  }
}
