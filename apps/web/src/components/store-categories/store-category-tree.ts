import type { StoreCategoryAdminNode } from "@acropora/types";

/** One row of the tree as the page draws it: the node, its depth and its children in the manager's order. */
export interface StoreCategoryTreeRow {
  node: StoreCategoryAdminNode;
  depth: number;
  children: StoreCategoryTreeRow[];
}

/**
 * The manager's sibling order: sortOrder, then name, then id, compared by code point exactly as the shop's projection does
 * (`storeCategoryTargets`), so a tie on sortOrder is shown in the order the shop gets. A reorder writes distinct values (10, 20, 30).
 */
export function bySiblingOrder(
  a: StoreCategoryAdminNode,
  b: StoreCategoryAdminNode,
): number {
  const text = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return a.sortOrder - b.sortOrder || text(a.name, b.name) || text(a.id, b.id);
}

/**
 * THE FLAT LIST AS A TREE. A node whose parent is not in the list (it should not happen: the API sends the whole tree) is shown as
 * a root rather than lost, so nothing the database holds is hidden from the page.
 */
export function storeCategoryTree(
  nodes: readonly StoreCategoryAdminNode[],
): StoreCategoryTreeRow[] {
  const ids = new Set(nodes.map((node) => node.id));
  const under = new Map<string | null, StoreCategoryAdminNode[]>();
  for (const node of nodes) {
    const parent =
      node.parentId && ids.has(node.parentId) ? node.parentId : null;
    under.set(parent, [...(under.get(parent) ?? []), node]);
  }
  const seen = new Set<string>();
  const build = (
    parent: string | null,
    depth: number,
  ): StoreCategoryTreeRow[] =>
    [...(under.get(parent) ?? [])].sort(bySiblingOrder).flatMap((node) => {
      if (seen.has(node.id)) return [];
      seen.add(node.id);
      return [{ node, depth, children: build(node.id, depth + 1) }];
    });
  return build(null, 0);
}

/** The siblings' ids with one moved up (-1) or down (+1); `null` when it is already at that end. */
export function movedSiblingOrder(
  nodes: readonly StoreCategoryAdminNode[],
  id: string,
  step: -1 | 1,
): { parentId: string | null; orderedIds: string[] } | null {
  const node = nodes.find((n) => n.id === id);
  if (!node) return null;
  const siblings = nodes
    .filter((n) => n.parentId === node.parentId)
    .sort(bySiblingOrder)
    .map((n) => n.id);
  const at = siblings.indexOf(id);
  const to = at + step;
  if (to < 0 || to >= siblings.length) return null;
  [siblings[at], siblings[to]] = [siblings[to]!, siblings[at]!];
  return { parentId: node.parentId, orderedIds: siblings };
}

/**
 * THE PARENTS A CATEGORY CAN BE MOVED UNDER: every node except itself and its descendants (a move there would make a cycle; the API
 * refuses it too, this keeps the choice off the list), in tree order, with the path as the label.
 */
export function parentOptions(
  nodes: readonly StoreCategoryAdminNode[],
  self: string | null,
): { id: string; label: string }[] {
  const options: { id: string; label: string }[] = [];
  const walk = (rows: StoreCategoryTreeRow[], path: string[]) => {
    for (const row of rows) {
      if (row.node.id === self) continue;
      const here = [...path, row.node.name];
      options.push({ id: row.node.id, label: here.join(" › ") });
      walk(row.children, here);
    }
  };
  walk(storeCategoryTree(nodes), []);
  return options;
}
