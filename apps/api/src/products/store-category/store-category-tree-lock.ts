/**
 * THE STORE CATEGORY TREE'S WRITE LOCK (barracuda, #3479 CHANGES). The transactions run in READ COMMITTED, so a check that reads other
 * rows (a cycle, an empty category, the optimistic lock) does not hold against a concurrent write: two cross moves can both see the
 * old tree and leave a cycle, and a deletion can count zero products while a product is being assigned, then cascade it away.
 *
 * Every transaction that changes the tree or a product's store categories takes this transaction-level lock as its FIRST statement:
 * the category manager (create, update, order, delete), the store-category loader's apply, and a product's store-category PUT. The
 * writers queue up, and each check sees the state the previous one committed. Cheap: the tree is written rarely.
 */
export const STORE_CATEGORY_TREE_LOCK = "store-category-tree-write";

export async function lockStoreCategoryTree(tx: {
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
}): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${STORE_CATEGORY_TREE_LOCK}))`;
}
