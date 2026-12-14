import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  MedusaAdminClient,
  MedusaCategoryInput,
  MedusaCategoryPatch,
  MedusaCategoryRow,
} from "./medusa-admin.client.js";
import type {
  MedusaCategoryLink,
  MedusaStoreCategoryLinkRepository,
} from "./medusa-category-link.repository.js";
import { MedusaStoreCategoryImportService } from "./medusa-store-category-import.service.js";
import { runStoreCategoryCli } from "./medusa-store-category.cli.js";
import { describeVerification } from "./medusa-category.cli.js";
import {
  planStoreCategoryImport,
  storeCategoryRankFixes,
  storeCategoryTargets,
  type ExistingStoreCategory,
  type StoreCategoryNode,
} from "./medusa-store-category-tree.js";

const NOW = new Date("2026-10-12T16:00:00.000Z");

function node(
  overrides: Partial<StoreCategoryNode> & { id: string },
): StoreCategoryNode {
  return {
    parentId: null,
    name: overrides.id,
    slug: overrides.id.replace("sc_", ""),
    seoTitle: null,
    metaDescription: null,
    intro: null,
    isActive: true,
    sortOrder: 0,
    imageUrl: null,
    descriptionBottom: null,
    showInMenu: true,
    showOnHomepage: false,
    ...overrides,
  };
}

/** The metadata a node with the defaults projects: stored like this, a category reads "unchanged". */
const EMPTY_METADATA = {
  seo_title: "",
  seo_description: "",
  image_url: "",
  description_bottom: "",
  show_in_menu: true,
  homepage_side: false,
};

/** Child first on purpose: the targets must come out parent-first. */
const TREE: StoreCategoryNode[] = [
  node({
    id: "sc_szivattyu",
    parentId: "sc_technika",
    name: "Szivattyúk",
    slug: "szivattyuk",
    seoTitle: "Akvárium szivattyúk",
    metaDescription: "Áramoltató és visszanyomó szivattyúk.",
    intro: "Minden, ami a vizet mozgatja.",
  }),
  node({ id: "sc_technika", name: "Technika", slug: "technika" }),
];

/**
 * A MEDUSA THAT RANKS LIKE MEDUSA 2.20.1 (`product-category.ts`): a sibling group's ranks stay contiguous from 0; a create goes in
 * at its rank (clamped to the group's size) and shifts the ones from there; a rank update moves the category and shifts the ones in
 * between; a parent change puts it last in the new group and closes the gap in the old one. Without this the order pass would be
 * measured against a store that keeps whatever it is sent, which is not the store we write to.
 */
function medusaFake(initial: MedusaCategoryRow[] = []) {
  const created: MedusaCategoryInput[] = [];
  const updated: { id: string; patch: MedusaCategoryPatch }[] = [];
  const revalidated: string[][] = [];
  const rows = initial.map((row) => ({ ...row }));
  let n = 0;
  const group = (parent: string | null) =>
    rows
      .filter((r) => r.parent_category_id === parent)
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const renumber = (list: MedusaCategoryRow[]) =>
    list.forEach((r, i) => (r.rank = i));
  // the initial rows: each group numbered in the given order where no rank was given
  for (const parent of new Set(rows.map((r) => r.parent_category_id)))
    renumber(
      rows
        .filter((r) => r.parent_category_id === parent)
        .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9)),
    );
  const client = {
    // eslint-disable-next-line @typescript-eslint/require-await
    async listProductCategories() {
      return { rows: [...rows], truncated: false };
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async createProductCategory(input: MedusaCategoryInput) {
      created.push(input);
      n += 1;
      const siblings = group(input.parent_category_id ?? null);
      const at = Math.min(input.rank ?? siblings.length, siblings.length);
      const row: MedusaCategoryRow = {
        id: `pcat_new_${n}`,
        name: input.name,
        external_id: input.external_id,
        parent_category_id: input.parent_category_id ?? null,
        is_active: input.is_active,
        handle: input.handle,
        description: input.description ?? null,
        metadata: input.metadata ?? null,
      };
      siblings.splice(at, 0, row);
      rows.push(row);
      renumber(siblings);
      return row;
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async updateProductCategory(id: string, patch: MedusaCategoryPatch) {
      updated.push({ id, patch });
      const row = rows.find((r) => r.id === id);
      if (!row) throw new Error(`no such category: ${id}`);
      const { rank, parent_category_id, ...rest } = patch as {
        rank?: number;
        parent_category_id?: string | null;
      };
      Object.assign(row, rest);
      if (
        parent_category_id !== undefined &&
        parent_category_id !== row.parent_category_id
      ) {
        const old = group(row.parent_category_id).filter((r) => r !== row);
        const target = group(parent_category_id);
        row.parent_category_id = parent_category_id;
        renumber(old);
        renumber([...target, row]);
      }
      if (rank !== undefined) {
        const siblings = group(row.parent_category_id).filter((r) => r !== row);
        siblings.splice(Math.min(rank, siblings.length), 0, row);
        renumber(siblings);
      }
      return row;
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async revalidateStorefront(tags: readonly string[]) {
      revalidated.push([...tags]);
      return "ok" as const;
    },
  } as unknown as MedusaAdminClient;
  /** The order the store would show: per parent, by rank. */
  const order = (parent: string | null) =>
    group(parent).map((r) => r.external_id ?? r.id);
  return { client, created, updated, revalidated, rows, order };
}

function linksFake(
  initial: MedusaCategoryLink[] = [],
  /** Our rows deleted while the run was going: the guarded link finds them gone. */
  deleted: ReadonlySet<string> = new Set(),
  /** Rows of ours a link row may name that still exist (the claim refuses to move their link). */
  alive: ReadonlySet<string> = new Set(),
) {
  const calls: string[] = [];
  const rows = initial.map((l) => ({ ...l }));
  const put = (categoryId: string, medusaCategoryId: string) => {
    const i = rows.findIndex((l) => l.categoryId === categoryId);
    const row = { categoryId, medusaCategoryId, lastSyncedAt: NOW };
    if (i === -1) rows.push(row);
    else rows[i] = row;
    return row;
  };
  const links = {
    // eslint-disable-next-line @typescript-eslint/require-await
    async all() {
      return [...rows];
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async link(categoryId: string, medusaCategoryId: string) {
      calls.push(`link ${categoryId} ${medusaCategoryId}`);
      return put(categoryId, medusaCategoryId);
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async relink(categoryId: string, medusaCategoryId: string) {
      calls.push(`relink ${categoryId} ${medusaCategoryId}`);
      return put(categoryId, medusaCategoryId);
    },
    // the repository's claim rule (its own spec measures it): our link row for the shop category, naming a row that is gone or this one
    // eslint-disable-next-line @typescript-eslint/require-await
    async claimOrphanUnderTreeLock(
      categoryId: string,
      medusaCategoryId: string,
    ) {
      if (deleted.has(categoryId)) {
        calls.push(`gone ${categoryId}`);
        return "gone";
      }
      const sor = rows.find((l) => l.medusaCategoryId === medusaCategoryId);
      const sajat = rows.find((l) => l.categoryId === categoryId);
      if (
        !sor ||
        (sajat && sajat.medusaCategoryId !== medusaCategoryId) ||
        (sor.categoryId !== categoryId && alive.has(sor.categoryId))
      ) {
        calls.push(`refused ${categoryId} ${medusaCategoryId}`);
        return "refused";
      }
      sor.categoryId = categoryId;
      calls.push(`claim ${categoryId} ${medusaCategoryId}`);
      return "claimed";
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    async linkUnderTreeLock(
      kind: "link" | "relink",
      categoryId: string,
      medusaCategoryId: string,
    ) {
      if (deleted.has(categoryId)) {
        calls.push(`gone ${categoryId}`);
        return false;
      }
      calls.push(`${kind} ${categoryId} ${medusaCategoryId}`);
      put(categoryId, medusaCategoryId);
      return true;
    },
  } as unknown as MedusaStoreCategoryLinkRepository;
  return { links, calls };
}

describe("the Acropora tree's targets", () => {
  it("handle is the slug, name has no suffix, intro and SEO fields go along", () => {
    const targets = storeCategoryTargets(TREE);

    assert.deepEqual(
      targets.map((t) => t.ourId),
      ["sc_technika", "sc_szivattyu"],
    );
    assert.deepEqual(targets[1], {
      ourId: "sc_szivattyu",
      parentOurId: "sc_technika",
      name: "Szivattyúk",
      handle: "szivattyuk",
      isActive: true,
      description: "Minden, ami a vizet mozgatja.",
      metadata: {
        ...EMPTY_METADATA,
        seo_title: "Akvárium szivattyúk",
        seo_description: "Áramoltató és visszanyomó szivattyúk.",
      },
      rank: 0,
    });
    // unset fields go out empty, not missing: Medusa takes no null here
    assert.equal(targets[0]?.description, "");
    assert.deepEqual(targets[0]?.metadata, EMPTY_METADATA);
  });

  it("the manager's fields go out: image, text below, the two flags as booleans, and the rank per sibling group", () => {
    const targets = storeCategoryTargets([
      node({ id: "sc_b", name: "B", sortOrder: 20 }),
      node({ id: "sc_a", name: "A", sortOrder: 20 }),
      node({ id: "sc_elso", name: "Z", sortOrder: 10 }),
      node({ id: "sc_gy2", parentId: "sc_a", sortOrder: 30 }),
      node({
        id: "sc_gy1",
        parentId: "sc_a",
        sortOrder: 5,
        imageUrl: "https://bolt.example/static/kep.webp",
        descriptionBottom: "Alul",
        showInMenu: false,
        showOnHomepage: true,
      }),
    ]);

    // sortOrder, then name: the root group Z, A, B; under A the lower sortOrder first, parent-first throughout
    assert.deepEqual(
      targets.map((t) => [t.ourId, t.rank]),
      [
        ["sc_elso", 0],
        ["sc_a", 1],
        ["sc_gy1", 0],
        ["sc_gy2", 1],
        ["sc_b", 2],
      ],
    );
    assert.deepEqual(targets.find((t) => t.ourId === "sc_gy1")?.metadata, {
      ...EMPTY_METADATA,
      image_url: "https://bolt.example/static/kep.webp",
      description_bottom: "Alul",
      show_in_menu: false,
      homepage_side: true,
    });
  });

  /**
   * THE WHOLE TREE GOES OUT (barracuda, #1675 review): a product in an inactive
   * category needs that category's twin, or its list is never complete. The
   * flag is the effective one: under an inactive parent, inactive too.
   */
  it("an inactive category goes out inactive, and so does its active child", () => {
    const targets = storeCategoryTargets([
      node({ id: "sc_regi", isActive: false }),
      node({ id: "sc_alatta", parentId: "sc_regi" }),
      node({ id: "sc_mas" }),
    ]);

    assert.deepEqual(
      targets.map((t) => [t.ourId, t.isActive]),
      [
        // the manager's order among the roots (equal sortOrder: by name), each parent before its children
        ["sc_mas", true],
        ["sc_regi", false],
        ["sc_alatta", false],
      ],
    );
  });
});

describe("the Acropora tree's plan", () => {
  const targets = storeCategoryTargets(TREE);

  /**
   * THE STAGE SHOP ALREADY HOLDS 219 IMPORTED CATEGORIES, and Medusa's handle
   * is unique. A taken handle is planned, not hit mid-run.
   */
  it("a handle held by a category that is not ours is not created", () => {
    const plan = planStoreCategoryImport(targets, [
      {
        id: "pcat_import",
        externalId: null,
        parentId: null,
        handle: "technika",
        name: "Technika (import)",
        isActive: true,
        description: null,
        metadata: null,
      },
    ]);

    assert.deepEqual(plan.handleTaken, [
      { ourId: "sc_technika", handle: "technika", heldBy: "pcat_import" },
    ]);
    assert.deepEqual(
      plan.create.map((c) => c.ourId),
      ["sc_szivattyu"],
    );
  });

  it("an unchanged category is skipped with no update", () => {
    const plan = planStoreCategoryImport(
      targets,
      [
        {
          id: "pcat_t",
          externalId: "sc_technika",
          parentId: null,
          handle: "technika",
          name: "Technika",
          isActive: true,
          description: "",
          // a foreign key does not make a difference
          metadata: { ...EMPTY_METADATA, idegen: "marad" },
        },
      ],
      [{ ourId: "sc_technika", medusaId: "pcat_t" }],
    );

    assert.deepEqual(plan.skip, ["sc_technika"]);
    assert.deepEqual(plan.update, []);
  });

  it("a changed SEO field updates the category with all four fields", () => {
    const plan = planStoreCategoryImport(
      targets,
      [
        {
          id: "pcat_t",
          externalId: "sc_technika",
          parentId: null,
          handle: "technika",
          name: "Technika",
          isActive: true,
          description: "",
          metadata: EMPTY_METADATA,
        },
        {
          id: "pcat_sz",
          externalId: "sc_szivattyu",
          parentId: "pcat_t",
          handle: "szivattyuk",
          name: "Szivattyúk",
          isActive: true,
          description: "Minden, ami a vizet mozgatja.",
          metadata: { ...EMPTY_METADATA, seo_title: "régi cím" },
        },
      ],
      [
        { ourId: "sc_technika", medusaId: "pcat_t" },
        { ourId: "sc_szivattyu", medusaId: "pcat_sz" },
      ],
    );

    assert.deepEqual(plan.update, [
      {
        ourId: "sc_szivattyu",
        medusaId: "pcat_sz",
        parentOurId: "sc_technika",
        changed: ["metadata"],
        patch: {
          name: "Szivattyúk",
          handle: "szivattyuk",
          is_active: true,
          description: "Minden, ami a vizet mozgatja.",
          metadata: {
            ...EMPTY_METADATA,
            seo_title: "Akvárium szivattyúk",
            seo_description: "Áramoltató és visszanyomó szivattyúk.",
          },
        },
      },
    ]);
  });

  /**
   * THE FLAGS ARE COMPARED AS BOOLEANS. A flag switched in the manager is a metadata change; a flag stored as the text "true"
   * (written by hand, or by an older run) is one too, and the update writes the boolean the storefront reads.
   */
  it("a switched flag, or a flag stored as text, updates the metadata", () => {
    const stored = (id: string, externalId: string, metadata: object) => ({
      id,
      externalId,
      parentId: null,
      handle: externalId.replace("sc_", ""),
      name: externalId,
      isActive: true,
      description: "",
      metadata: metadata as Record<string, unknown>,
    });
    const plan = planStoreCategoryImport(
      storeCategoryTargets([
        node({ id: "sc_menu", showInMenu: false }),
        node({ id: "sc_szoveg" }),
        node({ id: "sc_marad" }),
      ]),
      [
        stored("pcat_m", "sc_menu", EMPTY_METADATA),
        stored("pcat_sz", "sc_szoveg", {
          ...EMPTY_METADATA,
          show_in_menu: "true",
        }),
        stored("pcat_ma", "sc_marad", EMPTY_METADATA),
      ],
      [
        { ourId: "sc_menu", medusaId: "pcat_m" },
        { ourId: "sc_szoveg", medusaId: "pcat_sz" },
        { ourId: "sc_marad", medusaId: "pcat_ma" },
      ],
    );

    assert.deepEqual(
      plan.update.map((u) => [
        u.ourId,
        u.changed,
        u.patch.metadata.show_in_menu,
      ]),
      [
        ["sc_menu", ["metadata"], false],
        ["sc_szoveg", ["metadata"], true],
      ],
    );
  });

  it("a category switched on in our tree is switched on in Medusa", () => {
    const plan = planStoreCategoryImport(
      targets,
      [
        {
          id: "pcat_t",
          externalId: "sc_technika",
          parentId: null,
          handle: "technika",
          name: "Technika",
          isActive: false,
          description: "",
          metadata: EMPTY_METADATA,
        },
      ],
      [{ ourId: "sc_technika", medusaId: "pcat_t" }],
    );

    assert.deepEqual(
      plan.update.map((u) => [u.ourId, u.changed, u.patch.is_active]),
      [["sc_technika", ["is_active"], true]],
    );
  });

  /**
   * A MOVE IN OUR TREE (barracuda, #1677 review). Every other field is the
   * same, so without the parent this read "unchanged" and the shop kept the
   * old chain. The root case is the same rule the other way round.
   */
  it("a category moved in our tree is updated, and so is one made a root", () => {
    const plan = planStoreCategoryImport(
      storeCategoryTargets([
        node({ id: "sc_technika", name: "Technika", slug: "technika" }),
        node({
          id: "sc_szivattyu",
          parentId: "sc_technika",
          name: "Szivattyúk",
          slug: "szivattyuk",
        }),
        node({ id: "sc_gyoker", name: "Gyökér", slug: "gyoker" }),
      ]),
      (
        [
          ["pcat_t", "sc_technika", null, "technika", "Technika"],
          ["pcat_sz", "sc_szivattyu", "pcat_regi", "szivattyuk", "Szivattyúk"],
          ["pcat_gy", "sc_gyoker", "pcat_t", "gyoker", "Gyökér"],
        ] as [string, string, string | null, string, string][]
      ).map(([id, externalId, parentId, handle, name]) => ({
        id,
        externalId,
        parentId,
        handle,
        name,
        isActive: true,
        description: "",
        metadata: EMPTY_METADATA,
      })),
      [
        { ourId: "sc_technika", medusaId: "pcat_t" },
        { ourId: "sc_szivattyu", medusaId: "pcat_sz" },
        { ourId: "sc_gyoker", medusaId: "pcat_gy" },
      ],
    );

    assert.deepEqual(
      plan.update.map((u) => [u.ourId, u.parentOurId, u.changed]),
      [
        // the roots by name (Gyökér before Technika), parent-first
        ["sc_gyoker", null, ["parent"]],
        ["sc_szivattyu", "sc_technika", ["parent"]],
      ],
    );
  });

  it("a slug moved onto a taken handle is not updated", () => {
    const plan = planStoreCategoryImport(
      targets,
      [
        {
          id: "pcat_t",
          externalId: "sc_technika",
          parentId: null,
          handle: "technika-regi",
          name: "Technika",
          isActive: true,
          description: "",
          metadata: null,
        },
        {
          id: "pcat_import",
          externalId: null,
          parentId: null,
          handle: "technika",
          name: "Technika (import)",
          isActive: true,
          description: null,
          metadata: null,
        },
      ],
      [{ ourId: "sc_technika", medusaId: "pcat_t" }],
    );

    assert.deepEqual(plan.update, []);
    assert.deepEqual(plan.handleTaken, [
      { ourId: "sc_technika", handle: "technika", heldBy: "pcat_import" },
    ]);
  });
});

describe("the Acropora tree's load", () => {
  it("creates parent first, with handle, intro and SEO keys, and links under its own repository", async () => {
    const { client, created } = medusaFake();
    const { links, calls } = linksFake();

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      TREE,
      NOW,
    );

    assert.deepEqual(created, [
      {
        name: "Technika",
        external_id: "sc_technika",
        parent_category_id: null,
        handle: "technika",
        is_active: true,
        description: "",
        metadata: EMPTY_METADATA,
        rank: 0,
      },
      {
        name: "Szivattyúk",
        external_id: "sc_szivattyu",
        parent_category_id: "pcat_new_1",
        handle: "szivattyuk",
        is_active: true,
        description: "Minden, ami a vizet mozgatja.",
        metadata: {
          ...EMPTY_METADATA,
          seo_title: "Akvárium szivattyúk",
          seo_description: "Áramoltató és visszanyomó szivattyúk.",
        },
        rank: 0,
      },
    ]);
    assert.deepEqual(calls, [
      "link sc_technika pcat_new_1",
      "link sc_szivattyu pcat_new_2",
    ]);
    assert.deepEqual(report.verification, {
      carryingOurId: 2,
      activeAmongThem: 2,
      mappingRowsHere: 2,
      expected: 2,
      expectedActive: 2,
    });
  });

  it("a category moved under a parent created in the same run points at it", async () => {
    const { client, updated } = medusaFake([
      {
        id: "pcat_sz",
        name: "Szivattyúk",
        external_id: "sc_szivattyu",
        parent_category_id: "pcat_regi",
        is_active: true,
        handle: "szivattyuk",
        description: "Minden, ami a vizet mozgatja.",
        metadata: {
          seo_title: "Akvárium szivattyúk",
          seo_description: "Áramoltató és visszanyomó szivattyúk.",
        },
      },
    ]);
    const { links } = linksFake([
      {
        categoryId: "sc_szivattyu",
        medusaCategoryId: "pcat_sz",
        lastSyncedAt: NOW,
      },
    ]);

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      TREE,
      NOW,
    );

    assert.deepEqual(
      updated.map((u) => [
        u.id,
        (u.patch as { parent_category_id?: string | null }).parent_category_id,
      ]),
      [["pcat_sz", "pcat_new_1"]],
    );
    assert.equal(report.unchanged, 0);
  });

  it("a move under a parent whose handle is taken is blocked, not left on the old parent", async () => {
    const { client, updated } = medusaFake([
      {
        id: "pcat_import",
        name: "Technika (import)",
        external_id: null,
        parent_category_id: null,
        is_active: true,
        handle: "technika",
      },
      {
        id: "pcat_sz",
        name: "Szivattyúk",
        external_id: "sc_szivattyu",
        parent_category_id: "pcat_regi",
        is_active: true,
        handle: "szivattyuk",
      },
    ]);
    const { links } = linksFake([
      {
        categoryId: "sc_szivattyu",
        medusaCategoryId: "pcat_sz",
        lastSyncedAt: NOW,
      },
    ]);

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      TREE,
      NOW,
    );

    assert.deepEqual(updated, []);
    assert.deepEqual(report.blockedByConflict, ["sc_szivattyu"]);
  });

  it("an inactive category is created inactive, and the check expects it so", async () => {
    const { client, created } = medusaFake();
    const { links } = linksFake();

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      [node({ id: "sc_rejtett", isActive: false }), node({ id: "sc_lathato" })],
      NOW,
    );

    assert.deepEqual(
      created.map((c) => [c.external_id, c.is_active]),
      [
        // the manager's order: equal sortOrder, so by name
        ["sc_lathato", true],
        ["sc_rejtett", false],
      ],
    );
    assert.deepEqual(report.verification, {
      carryingOurId: 2,
      activeAmongThem: 1,
      mappingRowsHere: 2,
      expected: 2,
      expectedActive: 1,
    });
  });

  it("the child of a category with a taken handle is blocked, not created at the root", async () => {
    const { client, created } = medusaFake([
      {
        id: "pcat_import",
        name: "Technika (import)",
        external_id: null,
        parent_category_id: null,
        is_active: true,
        handle: "technika",
      },
    ]);
    const { links } = linksFake();

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      TREE,
      NOW,
    );

    assert.deepEqual(created, []);
    assert.deepEqual(report.handleTaken, ["sc_technika"]);
    assert.deepEqual(report.blockedByConflict, ["sc_szivattyu"]);
  });
});

describe("the Acropora tree's command", () => {
  function collector() {
    const stdout: string[] = [];
    const stderr: string[] = [];
    return {
      out: {
        stdout: (v: string) => stdout.push(v),
        stderr: (v: string) => stderr.push(v),
      },
      stdout,
      stderr,
    };
  }

  it("without --apply it plans and writes nothing", async () => {
    const { client, created, updated } = medusaFake();
    const { links, calls } = linksFake();
    const { out, stdout } = collector();

    const code = await runStoreCategoryCli([], out, {
      client: async () => client,
      tree: async () => TREE,
      service: () => new MedusaStoreCategoryImportService(links),
      now: () => NOW,
    });

    assert.equal(code, 0);
    assert.deepEqual(created, []);
    assert.deepEqual(updated, []);
    assert.deepEqual(calls, []);
    assert.match(stdout.join(""), /Létrehozandó: 2/);
  });

  it("with --apply, a taken handle is exit 2: done, but a person has to look", async () => {
    const { client } = medusaFake([
      {
        id: "pcat_import",
        name: "Technika (import)",
        external_id: null,
        parent_category_id: null,
        is_active: true,
        handle: "technika",
      },
    ]);
    const { links } = linksFake();
    const { out, stdout } = collector();

    const code = await runStoreCategoryCli(["--apply"], out, {
      client: async () => client,
      tree: async () => TREE,
      service: () => new MedusaStoreCategoryImportService(links),
      now: () => NOW,
    });

    assert.equal(code, 2);
    assert.match(stdout.join(""), /Foglalt webcím, érintetlen: 1/);
  });
});

describe("the verification line with inactive categories", () => {
  it("counts the active ones against the tree, not against all", () => {
    assert.match(
      describeVerification({
        carryingOurId: 3,
        activeAmongThem: 2,
        mappingRowsHere: 3,
        expected: 3,
        expectedActive: 2,
      }),
      /A három szám egyezik/,
    );
    assert.match(
      describeVerification({
        carryingOurId: 3,
        activeAmongThem: 3,
        mappingRowsHere: 3,
        expected: 3,
        expectedActive: 2,
      }),
      /3 kategória aktív a Medusában, a fánk szerint 2 kellene/,
    );
  });
});

describe("the Acropora tree's order in the shop (category manager, card adf9ee85)", () => {
  const existing = (
    id: string,
    externalId: string | null,
    parentId: string | null,
    rank: number,
  ): ExistingStoreCategory => ({
    id,
    externalId,
    parentId,
    handle: id,
    name: id,
    isActive: true,
    description: "",
    metadata: EMPTY_METADATA,
    rank,
  });
  const targets = storeCategoryTargets([
    node({ id: "sc_a", sortOrder: 10 }),
    node({ id: "sc_b", sortOrder: 20 }),
    node({ id: "sc_c", sortOrder: 30 }),
  ]);

  it("a group already in our order gets no rank write", () => {
    assert.deepEqual(
      storeCategoryRankFixes(targets, [
        existing("p_a", "sc_a", null, 0),
        existing("p_b", "sc_b", null, 1),
        existing("p_c", "sc_c", null, 2),
        // a sibling that is not ours, after ours: left where it is
        existing("p_kezi", null, null, 3),
      ]),
      [],
    );
  });

  it("a group out of order gets a rank for every one of ours, first to last; a sibling that is not ours ends up after them", () => {
    assert.deepEqual(
      storeCategoryRankFixes(targets, [
        existing("p_kezi", null, null, 0),
        existing("p_c", "sc_c", null, 1),
        existing("p_a", "sc_a", null, 2),
        existing("p_b", "sc_b", null, 3),
      ]),
      [
        { medusaId: "p_a", rank: 0 },
        { medusaId: "p_b", rank: 1 },
        { medusaId: "p_c", rank: 2 },
      ],
    );
    // b stands at 1 by accident: moving a to 0 shifts it to 2, so it is written too, or the order ends a, foreign, b
    assert.deepEqual(
      storeCategoryRankFixes(targets, [
        existing("p_kezi", null, null, 0),
        existing("p_b", "sc_b", null, 1),
        existing("p_a", "sc_a", null, 2),
      ]),
      [
        { medusaId: "p_a", rank: 0 },
        { medusaId: "p_b", rank: 1 },
      ],
    );
  });

  it("the run puts a reversed group in our order, through Medusa's own shifting, and reads it back in order", async () => {
    const { client, order, revalidated } = medusaFake(
      (
        [
          ["p_c", "sc_c", 0],
          ["p_kezi", null, 1],
          ["p_b", "sc_b", 2],
          ["p_a", "sc_a", 3],
        ] as [string, string | null, number][]
      ).map(([id, external_id, rank]) => ({
        id,
        name: external_id ?? id,
        external_id,
        parent_category_id: null,
        is_active: true,
        handle: (external_id ?? id).replace("sc_", ""),
        description: "",
        metadata: EMPTY_METADATA,
        rank,
      })),
    );
    const { links } = linksFake(
      ["a", "b", "c"].map((x) => ({
        categoryId: `sc_${x}`,
        medusaCategoryId: `p_${x}`,
        lastSyncedAt: NOW,
      })),
    );
    const tree = ["a", "b", "c"].map((x, i) =>
      node({
        id: `sc_${x}`,
        name: `sc_${x}`,
        slug: x,
        sortOrder: (i + 1) * 10,
      }),
    );

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      tree,
      NOW,
    );

    assert.deepEqual(
      {
        order: order(null),
        reranked: report.reranked,
        outOfOrderAfter: report.outOfOrderAfter,
        revalidated,
      },
      {
        order: ["sc_a", "sc_b", "sc_c", "p_kezi"],
        reranked: 3,
        outOfOrderAfter: 0,
        revalidated: [["categories"]],
      },
    );

    // the second run finds it in order: no write, so no cache clear either
    const again = await new MedusaStoreCategoryImportService(links).run(
      client,
      tree,
      NOW,
    );
    assert.deepEqual(
      [
        again.reranked,
        again.updates.length,
        again.revalidate,
        revalidated.length,
      ],
      [0, 0, "not-needed", 1],
    );
  });

  it("creates land in our order without a rank pass, children under their parent in their own order", async () => {
    const { client, order, rows } = medusaFake();
    const { links } = linksFake();

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      [
        node({ id: "sc_b", sortOrder: 20 }),
        node({ id: "sc_gy2", parentId: "sc_a", sortOrder: 20 }),
        node({ id: "sc_a", sortOrder: 10 }),
        node({ id: "sc_gy1", parentId: "sc_a", sortOrder: 10 }),
      ],
      NOW,
    );

    const a = rows.find((r) => r.external_id === "sc_a")!.id;
    assert.deepEqual(
      [order(null), order(a), report.reranked],
      [["sc_a", "sc_b"], ["sc_gy1", "sc_gy2"], 0],
    );
  });

  /**
   * OUR ROW DELETED WHILE THE RUN WAS GOING (barracuda, #3479 review 71746). The manager's delete reads the link under the tree
   * lock; the run writes it under the same lock, and finds the row gone. The category it just made must not stay on sale.
   */
  it("a category whose row was deleted in between is switched off, not linked, and its child is blocked", async () => {
    const { client, updated } = medusaFake();
    const { links, calls } = linksFake([], new Set(["sc_technika"]));
    const out = { stdout: [] as string[], stderr: [] as string[] };

    const code = await runStoreCategoryCli(
      ["--apply"],
      {
        stdout: (v) => out.stdout.push(v),
        stderr: (v) => out.stderr.push(v),
      },
      {
        client: async () => client,
        tree: async () => TREE,
        service: () => new MedusaStoreCategoryImportService(links),
        now: () => NOW,
      },
    );

    assert.deepEqual(
      {
        code,
        calls,
        switchedOff: updated.map((u) => [u.id, u.patch]),
      },
      {
        code: 2,
        calls: ["gone sc_technika"],
        switchedOff: [["pcat_new_1", { is_active: false }]],
      },
    );
    const text = out.stdout.join("");
    assert.match(
      text,
      /Közben törölt, a boltban kikapcsolva: 1\n {2}sc_technika\n/,
    );
    assert.match(text, /A szülőjük miatt kimaradt: 1/);
    assert.match(text, /Kirakat-gyorsítótár \(categories\): ürítve/);
  });

  it("the command says when the storefront's cache could not be cleared", async () => {
    const { client } = medusaFake();
    (
      client as unknown as {
        revalidateStorefront: () => Promise<"not-configured">;
      }
    ).revalidateStorefront = async () => "not-configured";
    const { links } = linksFake();
    const stdout: string[] = [];

    await runStoreCategoryCli(
      ["--apply"],
      { stdout: (v) => stdout.push(v), stderr: () => undefined },
      {
        client: async () => client,
        tree: async () => TREE,
        service: () => new MedusaStoreCategoryImportService(links),
        now: () => NOW,
      },
    );

    assert.match(
      stdout.join(""),
      /Kirakat-gyorsítótár \(categories\): NEM ürült: a boltban nincs beállítva/,
    );
  });
});

/**
 * AN ORPHAN OF AN EARLIER TREE OF OURS, TAKEN OVER BY HANDLE (card adf9ee85; the test shop 2026-12-14: the OS store tree was rebuilt
 * with new ids, all 219 shop categories carried the old ones, every handle read "taken" and the projection wrote nothing). The proof
 * is OUR link row naming a row that is gone (barracuda, #3486 review). What must fail: such an orphan left as a taken handle; a
 * foreign `external_id` with no link row of ours, or an empty one, taken over; a shop category another of today's rows is linked to
 * taken over; the shop category written before the claim, or written at all when the claim is refused; the take-over not writing our
 * id, not moving the link, or not updating the category in the same run.
 */
describe("the Acropora tree's orphans of an earlier tree", () => {
  const targets = storeCategoryTargets(TREE);
  const orphan = (
    id: string,
    externalId: string | null,
    handle: string,
    parentId: string | null = null,
  ): ExistingStoreCategory => ({
    id,
    externalId,
    parentId,
    handle,
    name: handle,
    isActive: true,
    description: null,
    metadata: null,
  });

  it("plans a take-over only with our link row to a gone row; a foreign external_id or an empty one stays a taken handle", () => {
    const plan = planStoreCategoryImport(
      targets,
      [
        orphan("pcat_t", "old_technika", "technika"),
        orphan("pcat_sz", "unas_cat_9", "szivattyuk", "pcat_t"),
      ],
      [{ ourId: "old_technika", medusaId: "pcat_t" }],
    );

    assert.deepEqual(plan.adopt, [
      {
        ourId: "sc_technika",
        medusaId: "pcat_t",
        previousExternalId: "old_technika",
      },
    ]);
    assert.deepEqual(
      plan.handleTaken.map((h) => h.ourId),
      ["sc_szivattyu"],
    );
    // compared like any linked category: its fields differ, so it is updated in the same run
    assert.deepEqual(
      plan.update.map((u) => [u.ourId, u.medusaId]),
      [["sc_technika", "pcat_t"]],
    );

    const ures = planStoreCategoryImport(targets, [
      orphan("pcat_t", null, "technika"),
    ]);
    assert.deepEqual(ures.adopt, []);
  });

  it("a shop category another of today's rows is linked to is not taken over", () => {
    const plan = planStoreCategoryImport(
      targets,
      [orphan("pcat_t", "old_technika", "technika")],
      [
        { ourId: "old_technika", medusaId: "pcat_t" },
        { ourId: "sc_szivattyu", medusaId: "pcat_t" },
      ],
    );

    assert.deepEqual(plan.adopt, []);
    assert.deepEqual(
      plan.handleTaken.map((h) => h.ourId),
      ["sc_technika"],
    );
  });

  const ketArva = () =>
    medusaFake([
      {
        id: "pcat_t",
        name: "Technika",
        external_id: "old_technika",
        parent_category_id: null,
        is_active: true,
        handle: "technika",
        description: null,
        metadata: null,
      },
      {
        id: "pcat_sz",
        name: "Szivattyúk",
        external_id: "old_szivattyu",
        parent_category_id: "pcat_t",
        is_active: true,
        handle: "szivattyuk",
        description: null,
        metadata: null,
      },
    ]);
  const regiLinkek = [
    {
      categoryId: "old_technika",
      medusaCategoryId: "pcat_t",
      lastSyncedAt: NOW,
    },
    {
      categoryId: "old_szivattyu",
      medusaCategoryId: "pcat_sz",
      lastSyncedAt: NOW,
    },
  ];

  it("the run claims the link first, then writes our id into the shop category, updates the content, and the next plan is empty", async () => {
    const { client, updated, rows } = ketArva();
    const { links, calls } = linksFake(regiLinkek);
    const service = new MedusaStoreCategoryImportService(links);

    const report = await service.run(client, TREE, NOW);

    assert.equal(report.adopted, 2);
    assert.deepEqual(report.handleTaken, []);
    assert.deepEqual(calls, [
      "claim sc_technika pcat_t",
      "claim sc_szivattyu pcat_sz",
    ]);
    assert.deepEqual(
      updated.slice(0, 2).map((u) => [u.id, u.patch]),
      [
        ["pcat_t", { external_id: "sc_technika" }],
        ["pcat_sz", { external_id: "sc_szivattyu" }],
      ],
    );
    assert.deepEqual(
      rows.map((r) => [r.id, r.external_id, r.metadata]),
      [
        ["pcat_t", "sc_technika", EMPTY_METADATA],
        [
          "pcat_sz",
          "sc_szivattyu",
          {
            ...EMPTY_METADATA,
            seo_title: "Akvárium szivattyúk",
            seo_description: "Áramoltató és visszanyomó szivattyúk.",
          },
        ],
      ],
    );
    assert.equal(report.verification.carryingOurId, 2);
    assert.equal(report.revalidate, "ok");

    const again = await service.plan(client, TREE);
    assert.deepEqual(again.adopt, []);
    assert.deepEqual(again.update, []);
    assert.deepEqual(again.handleTaken, []);
  });

  it("a refused claim (the row the link names still exists) leaves the shop category untouched, and blocks its child", async () => {
    const { client, updated, rows } = ketArva();
    const { links, calls } = linksFake(
      regiLinkek,
      new Set(),
      new Set(["old_technika"]),
    );

    const report = await new MedusaStoreCategoryImportService(links).run(
      client,
      TREE,
      NOW,
    );

    assert.equal(calls[0], "refused sc_technika pcat_t");
    assert.deepEqual(report.handleTaken, ["sc_technika"]);
    assert.ok(report.blockedByConflict.includes("sc_szivattyu"));
    assert.deepEqual(
      updated.filter((u) => u.id === "pcat_t"),
      [],
    );
    assert.equal(
      rows.find((r) => r.id === "pcat_t")?.external_id,
      "old_technika",
    );
    assert.equal(rows.find((r) => r.id === "pcat_t")?.is_active, true);
  });
});
