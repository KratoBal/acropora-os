import { ConflictException } from "@nestjs/common";

import { budapestDayKey } from "../dashboard/budapest-day.js";

/** What the question reads: the last closed stock count of the warehouse. */
export interface ArrivalCountDatabase {
  inventoryCount: {
    findFirst(args: unknown): Promise<{ correctedAt: Date | null } | null>;
  };
}

/** How long after a closed count an invoice recorded in the OS is asked about. */
export const ARRIVAL_QUESTION_DAYS = 30;

export const ARRIVAL_QUESTION_CODE = "ARRIVAL_AFTER_COUNT_REQUIRED";

const day = (at: Date) =>
  at.toLocaleDateString("hu-HU", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

/**
 * GOODS THAT WERE THERE AT THE COUNT ARE ALREADY IN THE STOCK (Balázs's count of January 2027, acrobot 87733). The count takes everything
 * in the shop, unopened boxes too, and what is in it is never booked in afterwards. Goods that come WHILE it runs are put aside, not counted,
 * and booked in after it closes: so the question is whether the goods were COUNTED, not whether they came before or after the day. None of our
 * data says it (a supplier's invoice may be dated before the count for goods that come after it, and the other way round), so a person does,
 * and nothing is moved without the answer: this is the server's gate for every road that puts an invoice's goods on the stock.
 *
 * `arrivedAfterCount: true` means the goods are not in the count: they came after it, or while it ran and were put aside.
 *
 * An invoice recorded more than `ARRIVAL_QUESTION_DAYS` after the count is not asked about. A draft and a recorded invoice are asked by the
 * day they were RECORDED, not by today: a draft kept since the count must not slip through when the days have passed.
 */
export async function assertArrivedAfterCount(
  database: ArrivalCountDatabase,
  receipt: {
    warehouseId: string;
    recordedAt: Date;
    invoiceDate: Date;
    arrivedAfterCount: boolean | undefined;
  },
): Promise<void> {
  if (receipt.arrivedAfterCount === true) return;
  const last = await database.inventoryCount.findFirst({
    where: {
      warehouseId: receipt.warehouseId,
      status: "CORRECTED",
      correctedAt: { not: null },
    },
    orderBy: { correctedAt: "desc" },
    select: { correctedAt: true },
  });
  const countedAt = last?.correctedAt;
  if (!countedAt) return;
  if (
    receipt.recordedAt.getTime() >
    countedAt.getTime() + ARRIVAL_QUESTION_DAYS * 86_400_000
  )
    return;
  throw new ConflictException({
    code: ARRIVAL_QUESTION_CODE,
    message: `Megszámoltátok ezt az árut a ${day(countedAt)} leltárban? Ha igen, és most a készletre kerülne, kétszer számítana. Ami a leltár alatt jött, és félretettétek, azt nem számoltátok meg.${
      // a day before the count's day: on the day itself the invoice is most likely that of the goods put aside
      budapestDayKey(receipt.invoiceDate) < budapestDayKey(countedAt)
        ? " A számla a leltár előtti napokban kelt."
        : ""
    }`,
  });
}
