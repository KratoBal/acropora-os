import {
  INVENTORY_COUNT_LINE_CHANGED,
  type InventoryCountDetail,
  type InventoryCountLineDetail as CountLine,
} from "@acropora/types";

import { ApiError } from "@/lib/api/client";

/** One number on its way to one line. */
export interface CountSave {
  lineId: string;
  value: number;
  /** what the line held when the counter decided on the number; null: uncounted */
  seen: number | null;
  /** sent again after an answer that never came */
  repeat?: boolean;
  /**
   * The counter's own earlier number, not known to be saved, that they saw in the field when they typed this one. When the server
   * turns out to hold exactly that, they are not asked a second time (and nothing is added twice).
   */
  decidedOver?: number;
  /**
   * What of `value` is this counter's, when it is a sum: a later question is about this, so nothing is added twice. It holds every
   * number of theirs that is not known to be on the server, the ones before this one too, so none of them is left out either.
   */
  typed?: number;
  /** The same when `decidedOver` turns out to be on the server: only what was typed after it. */
  overOwn?: number;
}

export interface CountSaverHooks {
  send(save: CountSave): Promise<InventoryCountDetail>;
  /** the count as it stands now, after the server said that the line changed */
  reload(): Promise<InventoryCountDetail>;
  /** is the number on the line the signed-in person's own */
  isOwn(line: CountLine): boolean;
  onSaved(save: CountSave, detail: InventoryCountDetail, order: number): void;
  onFailed(save: CountSave, cause: unknown): void;
  /** the line holds somebody's number the counter did not see: they decide */
  onConflict(
    save: CountSave,
    line: CountLine,
    detail: InventoryCountDetail,
    order: number,
  ): void;
  onBusy(lineIds: string[]): void;
}

/**
 * THE SAVES OF A COUNT, ONE AT A TIME PER LINE (barracuda, #3875). A reader and a quick hand send the next number before the answer of
 * the last one: two saves of one line in the air end in whichever arrives later. Here the next waits, only the last typed one is kept
 * waiting, and it goes out over what the one before it wrote. When that one failed, the waiting one does not go out by itself: the last
 * typed number is what is asked about, or named as not saved.
 */
export class CountSaver {
  private readonly running = new Map<string, CountSave>();
  private readonly waiting = new Map<string, CountSave>();
  private sent = 0;

  constructor(private readonly hooks: () => CountSaverHooks) {}

  /** The number a line will hold when everything on its way has arrived; undefined when nothing is. */
  pending(lineId: string): number | undefined {
    return (this.waiting.get(lineId) ?? this.running.get(lineId))?.value;
  }

  save(save: CountSave): void {
    const running = this.running.get(save.lineId);
    if (!running) return this.run(save);
    // back to what is being written: nothing is left to send after it
    if (running.value === save.value) this.waiting.delete(save.lineId);
    else
      this.waiting.set(save.lineId, {
        ...save,
        decidedOver: save.decidedOver ?? running.value,
      });
  }

  private run(save: CountSave): void {
    const { lineId } = save;
    const order = ++this.sent;
    this.running.set(lineId, save);
    this.hooks().onBusy([...this.running.keys()]);
    void this.hooks()
      .send(save)
      .then(
        (detail) => {
          const next = this.take(lineId);
          this.hooks().onSaved(save, detail, order);
          if (next)
            this.run({
              lineId,
              value: next.value,
              seen: save.value,
              typed: next.overOwn ?? next.typed,
            });
        },
        (cause: unknown) => this.refused(save, cause),
      );
  }

  private async refused(save: CountSave, cause: unknown): Promise<void> {
    const { lineId } = save;
    let detail: InventoryCountDetail | null = null;
    const order = ++this.sent;
    if (
      cause instanceof ApiError &&
      cause.code === INVENTORY_COUNT_LINE_CHANGED
    )
      // without the fresh count there is nothing to ask about: the number is named as not saved
      detail = await this.hooks()
        .reload()
        .catch(() => null);
    const next = this.take(lineId);
    const last: CountSave = next
      ? {
          ...save,
          value: next.value,
          decidedOver: next.decidedOver,
          typed: next.typed,
          overOwn: next.overOwn,
        }
      : save;
    const line = detail?.lines.find((row) => row.id === lineId);
    if (!detail || !line) return this.hooks().onFailed(last, cause);
    const stands = line.countedQty === null ? null : Number(line.countedQty);
    const overOwn = stands === last.decidedOver && this.hooks().isOwn(line);
    // nothing to decide about: no number, a 0 where none was seen, or their own number they already decided over
    if (stands === null || (save.seen === null && stands === 0) || overOwn)
      return this.run({
        lineId,
        value: last.value,
        seen: stands,
        typed: overOwn ? (last.overOwn ?? last.typed) : last.typed,
      });
    this.hooks().onConflict(last, line, detail, order);
  }

  /** The line is free: what waited for it, if anything. */
  private take(lineId: string): CountSave | undefined {
    const next = this.waiting.get(lineId);
    this.waiting.delete(lineId);
    this.running.delete(lineId);
    this.hooks().onBusy([...this.running.keys()]);
    return next;
  }
}
