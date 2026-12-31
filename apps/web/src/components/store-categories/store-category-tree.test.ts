import type { StoreCategoryAdminNode } from "@acropora/types";
import { describe, expect, it } from "vitest";
import {
  movedSiblingOrder,
  parentOptions,
  storeCategoryTree,
} from "./store-category-tree";

const node = (
  id: string,
  parentId: string | null,
  sortOrder: number,
  name = id,
): StoreCategoryAdminNode => ({
  id,
  parentId,
  name,
  slug: id,
  sortOrder,
  isActive: true,
  showInMenu: true,
  showOnHomepage: false,
  imageUrl: null,
  productCount: 0,
  childCount: 0,
});

/** Out of order on purpose: the tree must come out in the manager's order (sortOrder, then name), parent before children. */
const NODES = [
  node("led", "tech", 20),
  node("tech", null, 20, "Technika"),
  node("pumpa", "tech", 10),
  node("korall", null, 10, "Korallok"),
  node("lps", "korall", 10),
  // equal sortOrder: the NAME decides, and it runs against the id order on purpose
  node("b", null, 30, "B"),
  node("a", null, 30, "Z"),
];

describe("the store tree on the page", () => {
  it("roots and children in the manager's order: sortOrder, then name", () => {
    const flat = (rows: ReturnType<typeof storeCategoryTree>): string[] =>
      rows.flatMap((row) => [
        `${"-".repeat(row.depth)}${row.node.id}`,
        ...flat(row.children),
      ]);

    expect(flat(storeCategoryTree(NODES))).toEqual([
      "korall",
      "-lps",
      "tech",
      "-pumpa",
      "-led",
      "b",
      "a",
    ]);
  });

  it("a node whose parent is missing is shown as a root, not lost", () => {
    expect(
      storeCategoryTree([node("arva", "nincs", 10)]).map((r) => r.node.id),
    ).toEqual(["arva"]);
  });

  it("moving up or down swaps with the neighbour and sends the whole sibling order; at an end it is nothing", () => {
    expect(movedSiblingOrder(NODES, "led", -1)).toEqual({
      parentId: "tech",
      orderedIds: ["led", "pumpa"],
    });
    expect(movedSiblingOrder(NODES, "b", 1)).toEqual({
      parentId: null,
      orderedIds: ["korall", "tech", "a", "b"],
    });
    expect(movedSiblingOrder(NODES, "korall", -1)).toBeNull();
    expect(movedSiblingOrder(NODES, "a", 1)).toBeNull();
  });

  it("a category can not be put under itself or its own child: those are not offered as parents", () => {
    expect(parentOptions(NODES, "tech")).toEqual([
      { id: "korall", label: "Korallok" },
      { id: "lps", label: "Korallok › lps" },
      { id: "b", label: "B" },
      { id: "a", label: "Z" },
    ]);
    // a new category may go anywhere
    expect(parentOptions(NODES, null)).toHaveLength(NODES.length);
  });
});
