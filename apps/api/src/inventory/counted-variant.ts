import type { Prisma } from "@acropora/database";

/**
 * A VARIANT IS COUNTED ONCE A CORRECTED STOCKTAKE HAS A COUNTED QUANTITY FOR IT. Until then a zero in the stock table
 * does not mean "none left" (T5.4 B2, memory 340). One definition, because two surfaces answer from it: the content
 * agent's product data and the AI product search.
 */
export const CORRECTED_COUNT_LINE = {
  countedQty: { not: null },
  inventoryCount: { status: "CORRECTED" },
} as const satisfies Prisma.InventoryCountLineWhereInput;
