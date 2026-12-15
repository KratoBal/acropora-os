"use client";
import {
  Alert,
  PAGE_GUTTER_X,
  PageHeader,
  PilotDateField,
  Skeleton,
} from "@acropora/ui";
import {
  formatMoney,
  hasPermission,
  PERMISSIONS,
  SOURCING_ITEM_STATUS_LABELS,
  SOURCING_ITEM_STATUSES,
  SOURCING_LOST_REASON_CHOICES,
  SOURCING_LOST_REASON_LABELS,
  SOURCING_NEXT_STEP_HINTS,
  SOURCING_REQUEST_CHANNEL_LABELS,
  SOURCING_REQUEST_CHANNELS,
  SOURCING_STEP_ACTION_LABELS,
  sourcingItemNextStatuses,
  sourcingItemNextStep,
  sourcingMergeGroups,
  sourcingStatusNeedsQuotedPrice,
  type SourcingItemInput,
  type SourcingItemPhoto,
  type SourcingItemStatus,
  type SourcingLostReason,
  type SourcingPerson,
  type SourcingRequestChannel,
  type SourcingRequestDetail,
  type SourcingRequestItemView,
  type SourcingStatusInput,
} from "@acropora/types";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotBackLink } from "@/components/pilot/pilot-back-link";
import { PilotMoreMenu } from "@/components/pilot/pilot-more-menu";
import {
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotFormField,
  PilotInput,
  PilotSelect,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { ApiError } from "@/lib/api/client";
import { sourcingRequestsApi } from "@/lib/api/sourcing-requests";
import { SourcingItemPhotos } from "./sourcing-item-photos";
import { SOURCING_LIST_PATH } from "./sourcing-list-page";
import {
  formatLogTime,
  formatShortDay,
  parseForint,
  sourcingCustomerName,
  sourcingDelay,
  sourcingItemSubject,
  sourcingLineAmount,
  sourcingLogText,
  sourcingMergeFactsOf,
  sourcingNextStepText,
  sourcingQuotedTotal,
  SOURCING_STATUS_BADGE,
} from "./sourcing-view";

/**
 * EGY MEGKERESÉS, THE DETAIL PAGE (beszerzes-s2; Picasso's plan, adatlap-1440.png and adatlap-390.png).
 *
 * Per item ONE main button: the next step on the way (`sourcingItemNextStep`), not a status picker. "Nem valósult meg"
 * beside it (Balázs 2026-12-14 22:24 UTC: three reasons and a free remark to the log), and any other allowed jump in a
 * secondary "Más állapotba" menu fed by `sourcingItemNextStatuses`, the same rule the API checks with. Every step
 * writes the log on the server; the page shows the answer the server gives back, never a guess.
 *
 * THE STEP BAR: eight segments are noise on a long request (Picasso's own doubt), so the bar shows up to three items;
 * beyond that the "6 / 8" line stays alone.
 */
const STEP_BAR_MAX_ITEMS = 3;
const WAY: readonly SourcingItemStatus[] = SOURCING_ITEM_STATUSES.filter(
  (status) => status !== "LOST",
);

type DialogState =
  | { kind: "step"; item: SourcingRequestItemView; to: SourcingItemStatus }
  | { kind: "lost"; item: SourcingRequestItemView }
  | { kind: "item"; item: SourcingRequestItemView | null }
  | { kind: "header" }
  | null;

/** A step that asks for something first (the price, the arrival day); the others go at once. */
export function sourcingStepNeedsDialog(
  item: Pick<SourcingRequestItemView, "quotedPrice">,
  to: SourcingItemStatus,
): boolean {
  return (
    to === "PRICE_GIVEN" ||
    to === "ORDERED" ||
    to === "LOST" ||
    (sourcingStatusNeedsQuotedPrice(to) && item.quotedPrice === null)
  );
}

/** "6 / 8 · Megérkezett. Következő: szólj a vevőnek." */
export function sourcingProgressText(item: SourcingRequestItemView): string {
  if (item.status === "LOST") return sourcingNextStepText(item);
  const at = WAY.indexOf(item.status) + 1;
  const next = sourcingItemNextStep(item.status);
  const label = SOURCING_ITEM_STATUS_LABELS[item.status];
  return next
    ? `${at} / ${WAY.length} · ${label}. Következő: ${SOURCING_NEXT_STEP_HINTS[item.status].toLowerCase()}.`
    : `${at} / ${WAY.length} · ${label}.`;
}

function StepBar({ status }: { status: SourcingItemStatus }) {
  const at = WAY.indexOf(status);
  return (
    <div className="flex gap-1" aria-hidden="true">
      {WAY.map((step, index) => (
        <span
          key={step}
          className={`h-1.5 flex-1 rounded-full ${
            index < at
              ? "bg-pilot-aqua-700"
              : index === at
                ? "bg-pilot-amber-500"
                : "bg-pilot-grey-200"
          }`}
        />
      ))}
    </div>
  );
}

const DIALOG_FOCUSABLE =
  'button:not([disabled]), input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * A modal with its name, closed by Escape. The focus goes into it on open, stays inside while it is open (Tab wraps),
 * and goes back to where it was on close; the page under it does not scroll.
 */
function SourcingDialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  // the parent hands a new `onClose` on every render: kept in a ref, so a re-render (a busy flag) does not run the
  // opening again and pull the focus back to the first field
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(
        box.current?.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE) ?? [],
      );
    focusables()[0]?.focus();
    // a modal: the page under it does not scroll (Picasso on #3497: on the phone the page went on scrolling below it)
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      // the focus stays inside: Tab from the last control goes to the first, Shift+Tab from the first to the last
      const list = focusables();
      if (!list.length) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const active = document.activeElement;
      const inside = active instanceof Node && box.current?.contains(active);
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      before?.focus();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-pilot-grey-900/30 p-4 sm:items-center"
      onClick={onClose}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[90vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-xl bg-white p-6 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId} className="text-lg font-semibold text-pilot-grey-900">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

export function SourcingDetailPage({ id }: { id: string }) {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SOURCING_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.SOURCING_MANAGE),
  );
  const [detail, setDetail] = useState<SourcingRequestDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [note, setNote] = useState("");
  const [now] = useState(() => new Date());
  const [photos, setPhotos] = useState<SourcingItemPhoto[]>([]);
  const [photosError, setPhotosError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoadError(null);
      try {
        setDetail(await sourcingRequestsApi.detail(token, id, signal));
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setLoadError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [canView, id, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // the items' photos (beszerzes-kep): one read for the whole request; a failure here does not hide the request itself
  const loadPhotos = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      try {
        setPhotos((await sourcingRequestsApi.photos(token, id, signal)).items);
        setPhotosError(null);
      } catch (cause) {
        if (signal?.aborted) return;
        setPhotosError(
          cause instanceof Error ? cause.message : "A képek nem töltődtek be.",
        );
      }
    },
    [canView, id, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadPhotos(controller.signal);
    return () => controller.abort();
  }, [loadPhotos]);

  /** One write: the answer replaces the page; a 409 (someone moved the item) reloads it and says so. */
  const write = async (
    action: () => Promise<SourcingRequestDetail>,
  ): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      setDetail(await action());
      return true;
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "A mentés nem sikerült.",
      );
      if (cause instanceof ApiError && cause.status === 409) void load();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const step = (
    item: SourcingRequestItemView,
    input: Omit<SourcingStatusInput, "fromStatus">,
  ) =>
    write(() =>
      sourcingRequestsApi.changeStatus(token, id, item.id, {
        ...input,
        fromStatus: item.status,
      }),
    );

  /** Pieces of the same thing entered one by one become one item (Luca, 2026-12-15); the photos move with them. */
  const merge = async (group: readonly SourcingRequestItemView[]) => {
    const [target, ...rest] = group;
    if (!target || !rest.length) return;
    const merged = await write(() =>
      sourcingRequestsApi.mergeItems(token, id, target.id, {
        itemIds: rest.map((item) => item.id),
      }),
    );
    if (merged) await loadPhotos();
  };

  const startStep = (item: SourcingRequestItemView, to: SourcingItemStatus) => {
    if (to === "LOST") setDialog({ kind: "lost", item });
    else if (sourcingStepNeedsDialog(item, to))
      setDialog({ kind: "step", item, to });
    else void step(item, { status: to });
  };

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a vevői megkeresésekhez"
        description="sourcing.view jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot
      bleed
      className={`flex min-h-screen flex-col gap-6 bg-pilot-grey-50 ${PAGE_GUTTER_X} py-8`}
    >
      <div>
        <PilotBackLink href={SOURCING_LIST_PATH}>
          Vevői megkeresések
        </PilotBackLink>
        <PageHeader
          title={detail ? sourcingCustomerName(detail) : "Megkeresés"}
          description={
            detail
              ? [
                  SOURCING_REQUEST_CHANNEL_LABELS[detail.channel],
                  `beérkezett ${formatShortDay(detail.receivedAt)}`,
                  detail.owner ? `felelős: ${detail.owner.name}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          actions={
            detail && canManage ? (
              <PilotButton
                variant="secondary"
                size="regular"
                onClick={() => setDialog({ kind: "header" })}
              >
                Szerkesztés
              </PilotButton>
            ) : undefined
          }
        />
      </div>

      {loadError ? (
        <Alert
          variant="danger"
          title="A megkeresés nem töltődött be."
          description={loadError}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újra
            </PilotButton>
          }
        />
      ) : null}

      {actionError ? (
        <Alert
          variant="danger"
          title="A változás nem mentődött."
          description={actionError}
        />
      ) : null}

      {photosError ? (
        <Alert
          variant="danger"
          title="A tételek képei nem töltődtek be."
          description={photosError}
          action={
            <PilotButton variant="secondary" onClick={() => void loadPhotos()}>
              Újra
            </PilotButton>
          }
        />
      ) : null}

      {!detail && !loadError ? <Skeleton className="h-64" /> : null}

      {detail ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-6">
            <PilotCard className="flex flex-col gap-2 p-6">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-pilot-grey-900">
                  Tételek
                </h2>
                {canManage ? (
                  <PilotButton
                    variant="ghost"
                    onClick={() => setDialog({ kind: "item", item: null })}
                  >
                    + Tétel
                  </PilotButton>
                ) : null}
              </div>
              {canManage
                ? sourcingMergeGroups(detail.items, sourcingMergeFactsOf).map(
                    (group) => (
                      <div
                        key={group[0]!.id}
                        role="status"
                        className="flex min-h-11 flex-wrap items-center justify-between gap-3 rounded-md bg-pilot-aqua-50 px-3 py-2 text-sm text-pilot-grey-900 ring-1 ring-pilot-aqua-200"
                      >
                        <span>
                          {group.length} külön tétel ugyanarra:{" "}
                          {sourcingItemSubject({ ...group[0]!, quantity: 1 })}.
                          Egy tétel lesz belőle,{" "}
                          {group.reduce((sum, item) => sum + item.quantity, 0)}{" "}
                          db, és egyszer kell léptetni.
                        </span>
                        <PilotButton
                          variant="secondary"
                          disabled={busy}
                          onClick={() => void merge(group)}
                        >
                          Összevonás
                        </PilotButton>
                      </div>
                    ),
                  )
                : null}
              {detail.items.map((item) => (
                <ItemBlock
                  key={item.id}
                  item={item}
                  now={now}
                  showBar={detail.items.length <= STEP_BAR_MAX_ITEMS}
                  canManage={canManage}
                  busy={busy}
                  onStep={(to) => startStep(item, to)}
                  onEdit={() => setDialog({ kind: "item", item })}
                  photos={
                    <SourcingItemPhotos
                      photos={photos.filter(
                        (photo) => photo.itemId === item.id,
                      )}
                      canManage={canManage}
                      onUpload={async (files) => {
                        try {
                          await sourcingRequestsApi.uploadItemPhotos(
                            token,
                            id,
                            item.id,
                            files,
                          );
                        } finally {
                          // a batch can fail half way (the server stores one by one): show what did get in
                          await loadPhotos();
                        }
                      }}
                      onRemove={async (photo) => {
                        await sourcingRequestsApi.deleteItemPhoto(
                          token,
                          id,
                          item.id,
                          photo.id,
                        );
                        await loadPhotos();
                      }}
                      loadThumbnail={(documentId) =>
                        sourcingRequestsApi.itemPhotoThumbnail(
                          token,
                          id,
                          item.id,
                          documentId,
                        )
                      }
                      loadPhoto={(documentId) =>
                        sourcingRequestsApi.itemPhoto(
                          token,
                          id,
                          item.id,
                          documentId,
                        )
                      }
                    />
                  }
                />
              ))}
            </PilotCard>

            <PilotCard className="flex flex-col gap-3 p-6">
              <h2 className="text-lg font-semibold text-pilot-grey-900">
                Napló
              </h2>
              <ol className="flex flex-col">
                {[...detail.log].reverse().map((entry) => (
                  <li
                    key={entry.id}
                    className="grid grid-cols-1 gap-1 border-b border-pilot-grey-100 py-3 last:border-0 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-4"
                  >
                    <span className="text-xs text-pilot-grey-500">
                      {formatLogTime(entry.createdAt)}
                    </span>
                    <span className="text-sm text-pilot-grey-800">
                      <strong className="font-semibold">
                        {entry.actor?.name ?? "Rendszer"}:
                      </strong>{" "}
                      {sourcingLogText(entry, detail.items)}
                    </span>
                  </li>
                ))}
              </ol>
              {canManage ? (
                <form
                  className="flex flex-wrap gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const text = note.trim();
                    if (!text) return;
                    void write(() =>
                      sourcingRequestsApi.addNote(token, id, { text }),
                    ).then((ok) => ok && setNote(""));
                  }}
                >
                  <span className="min-w-0 flex-[1_1_16rem]">
                    <PilotInput
                      aria-label="Jegyzet a naplóba"
                      placeholder="Jegyzet a naplóba"
                      value={note}
                      onChange={setNote}
                      maxLength={2000}
                    />
                  </span>
                  <PilotButton
                    type="submit"
                    variant="secondary"
                    size="regular"
                    disabled={busy || !note.trim()}
                  >
                    Hozzáad
                  </PilotButton>
                </form>
              ) : null}
            </PilotCard>
          </div>

          <PilotCard className="flex h-fit flex-col gap-4 p-6">
            <h2 className="text-lg font-semibold text-pilot-grey-900">Vevő</h2>
            <Fact label="Név" value={sourcingCustomerName(detail)} />
            <Fact label="Telefon" value={detail.contactPhone} />
            <Fact label="E-mail" value={detail.contactEmail} />
            <Fact
              label="Csatorna"
              value={SOURCING_REQUEST_CHANNEL_LABELS[detail.channel]}
            />
            <Fact
              label="Első megkeresés"
              value={formatShortDay(detail.receivedAt)}
            />
            <Fact
              label="Összesen (vevőnek mondott)"
              value={formatMoney(sourcingQuotedTotal(detail.items), "HUF")}
            />
            {detail.note ? (
              <Fact label="Megjegyzés" value={detail.note} />
            ) : null}
          </PilotCard>
        </div>
      ) : null}

      {detail && dialog?.kind === "step" ? (
        <StepDialog
          item={dialog.item}
          to={dialog.to}
          busy={busy}
          onClose={() => setDialog(null)}
          onSend={(input, expectedArrivalOn) =>
            void (async () => {
              // the expected day is an item field, not a step field: it is saved first, then the step goes
              if (
                expectedArrivalOn &&
                !(await write(() =>
                  sourcingRequestsApi.updateItem(token, id, dialog.item.id, {
                    expectedArrivalOn,
                  }),
                ))
              )
                return;
              if (await step(dialog.item, input)) setDialog(null);
            })()
          }
        />
      ) : null}
      {detail && dialog?.kind === "lost" ? (
        <LostDialog
          busy={busy}
          onClose={() => setDialog(null)}
          onSend={(lostReason, text) =>
            void step(dialog.item, {
              status: "LOST",
              lostReason,
              ...(text ? { text } : {}),
            }).then((ok) => ok && setDialog(null))
          }
        />
      ) : null}
      {detail && dialog?.kind === "item" ? (
        <ItemDialog
          item={dialog.item}
          busy={busy}
          onClose={() => setDialog(null)}
          onSend={(input) =>
            void write(() =>
              dialog.item
                ? sourcingRequestsApi.updateItem(
                    token,
                    id,
                    dialog.item.id,
                    input,
                  )
                : sourcingRequestsApi.addItem(token, id, input),
            ).then((ok) => ok && setDialog(null))
          }
        />
      ) : null}
      {detail && dialog?.kind === "header" ? (
        <HeaderDialog
          detail={detail}
          token={token}
          busy={busy}
          onClose={() => setDialog(null)}
          onSend={(input) =>
            void write(() =>
              sourcingRequestsApi.updateHeader(token, id, input),
            ).then((ok) => ok && setDialog(null))
          }
        />
      ) : null}
    </PilotThemeRoot>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <p className="text-xs text-pilot-grey-500">{label}</p>
      <p className="mt-0.5 break-words text-sm font-semibold text-pilot-grey-900">
        {value || "Nincs megadva"}
      </p>
    </div>
  );
}

function ItemBlock({
  item,
  now,
  showBar,
  canManage,
  busy,
  onStep,
  onEdit,
  photos,
}: {
  item: SourcingRequestItemView;
  now: Date;
  showBar: boolean;
  canManage: boolean;
  busy: boolean;
  onStep: (to: SourcingItemStatus) => void;
  onEdit: () => void;
  /** The item's photos block (beszerzes-kep): the page owns the calls. */
  photos?: ReactNode;
}) {
  const next = sourcingItemNextStep(item.status);
  const delay = sourcingDelay(item, now);
  // the jumps the shared rule allows, without the main button's step and the closing (those have their own buttons)
  const jumps = sourcingItemNextStatuses(item.status).filter(
    (status) => status !== next && status !== "LOST",
  );
  const supplier = item.supplier?.name ?? item.supplierName;
  return (
    <section
      aria-label={sourcingItemSubject(item)}
      className="flex flex-col gap-3 border-b border-pilot-grey-100 py-4 last:border-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-base font-semibold text-pilot-grey-900">
            {sourcingItemSubject(item)}
          </h3>
          <p className="mt-0.5 text-xs text-pilot-grey-500">
            {item.quantity} db · szállító: {supplier ?? "még nincs"}
          </p>
        </div>
        <PilotBadge variant={SOURCING_STATUS_BADGE[item.status]}>
          {SOURCING_ITEM_STATUS_LABELS[item.status]}
        </PilotBadge>
      </div>

      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Price
          label="Beszerzési egységár"
          value={item.purchasePrice}
          quantity={item.quantity}
        />
        <Price
          label="Vevőnek mondott egységár"
          value={item.quotedPrice}
          quantity={item.quantity}
        />
        {item.expectedArrivalOn ? (
          <div>
            <dt className="text-xs text-pilot-grey-500">Várható érkezés</dt>
            <dd className="text-sm font-semibold text-pilot-grey-900">
              {formatShortDay(item.expectedArrivalOn)}
            </dd>
          </div>
        ) : null}
      </dl>

      {photos}

      {showBar && item.status !== "LOST" ? (
        <StepBar status={item.status} />
      ) : null}
      <p className="text-xs text-pilot-grey-600">
        {sourcingProgressText(item)}
      </p>
      {delay ? (
        <p className="text-sm font-semibold text-pilot-red-700">
          {delay.text}: {delay.action.toLowerCase()}
        </p>
      ) : null}

      {canManage ? (
        // one height for the row (Picasso on #3497: 52 against 42 px): the three buttons are the regular size, lifted to the
        // 44 px touch target here; `>div>button` is the "Más állapotba" toggle, not the buttons inside its panel
        <div className="flex flex-wrap items-center gap-3 [&>button]:h-11 [&>div>button]:h-11">
          {next ? (
            <PilotButton
              variant="primary"
              size="regular"
              disabled={busy}
              onClick={() => onStep(next)}
            >
              {SOURCING_STEP_ACTION_LABELS[next]}
            </PilotButton>
          ) : null}
          {item.status !== "LOST" && item.status !== "HANDED_OVER" ? (
            <PilotButton
              variant="secondary"
              size="regular"
              disabled={busy}
              onClick={() => onStep("LOST")}
            >
              {SOURCING_ITEM_STATUS_LABELS.LOST}
            </PilotButton>
          ) : null}
          <PilotMoreMenu
            label="Más állapotba"
            groupLabel="Más állapotba lépés"
            items={[
              ...jumps.map((status) => ({
                key: status,
                label: SOURCING_ITEM_STATUS_LABELS[status],
                disabled: busy,
                onSelect: () => onStep(status),
              })),
              { key: "edit", label: "Tétel szerkesztése", onSelect: onEdit },
            ]}
          />
        </div>
      ) : null}
    </section>
  );
}

/** A price per piece, and with more than one the line's amount too (Luca, 2026-12-15). */
function Price({
  label,
  value,
  quantity,
}: {
  label: string;
  value: number | null;
  quantity: number;
}) {
  return (
    <div>
      <dt className="text-xs text-pilot-grey-500">{label}</dt>
      <dd className="text-sm font-semibold text-pilot-grey-900">
        {formatMoney(value, "HUF")}
        {value !== null && quantity > 1
          ? `/db · ${quantity} db: ${formatMoney(sourcingLineAmount({ quantity }, value), "HUF")}`
          : null}
      </dd>
    </div>
  );
}

function DialogButtons({
  busy,
  ready,
  confirm,
  onClose,
}: {
  busy: boolean;
  ready: boolean;
  confirm: string;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-3">
      <PilotButton
        variant="secondary"
        size="lg"
        onClick={onClose}
        disabled={busy}
      >
        Mégsem
      </PilotButton>
      <PilotButton
        type="submit"
        variant="primary"
        size="lg"
        disabled={busy || !ready}
      >
        {confirm}
      </PilotButton>
    </div>
  );
}

/** A step that needs the told price (it is required from PRICE_GIVEN on) or offers the expected day (ORDERED). */
function StepDialog({
  item,
  to,
  busy,
  onClose,
  onSend,
}: {
  item: SourcingRequestItemView;
  to: SourcingItemStatus;
  busy: boolean;
  onClose: () => void;
  onSend: (
    input: Omit<SourcingStatusInput, "fromStatus">,
    expectedArrivalOn: string | null,
  ) => void;
}) {
  const asksPrice = sourcingStatusNeedsQuotedPrice(to);
  const [price, setPrice] = useState(
    item.quotedPrice === null ? "" : String(item.quotedPrice),
  );
  const [day, setDay] = useState(item.expectedArrivalOn ?? "");
  const [text, setText] = useState("");
  const parsed = parseForint(price);
  const ready = !asksPrice || (parsed !== undefined && parsed !== null);
  return (
    <SourcingDialog
      open
      title={`${SOURCING_STEP_ACTION_LABELS[to].replace("…", "")}: ${sourcingItemSubject(item)}`}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onSend(
            {
              status: to,
              ...(asksPrice && parsed !== item.quotedPrice
                ? { quotedPrice: parsed! }
                : {}),
              ...(text.trim() ? { text: text.trim() } : {}),
            },
            to === "ORDERED" && day && day !== item.expectedArrivalOn
              ? day
              : null,
          );
        }}
      >
        {asksPrice ? (
          <PilotFormField label="Vevőnek mondott egységár" htmlFor="lepes-ar">
            <PilotInput
              id="lepes-ar"
              value={price}
              onChange={setPrice}
              placeholder="Ft"
              inputMode="numeric"
              aria-invalid={parsed === undefined}
            />
          </PilotFormField>
        ) : null}
        {to === "ORDERED" ? (
          <PilotFormField
            label="Várható érkezés (nem kötelező)"
            htmlFor="lepes-nap"
          >
            <PilotDateField id="lepes-nap" value={day} onChange={setDay} />
          </PilotFormField>
        ) : null}
        <PilotFormField
          label="Megjegyzés a naplóba (nem kötelező)"
          htmlFor="lepes-megjegyzes"
        >
          <PilotInput
            id="lepes-megjegyzes"
            value={text}
            onChange={setText}
            maxLength={2000}
          />
        </PilotFormField>
        <DialogButtons
          busy={busy}
          ready={ready}
          confirm="Mentés"
          onClose={onClose}
        />
      </form>
    </SourcingDialog>
  );
}

/** Closing as "Nem valósult meg": one of the three reasons (required by the data), and a remark to the log. */
function LostDialog({
  busy,
  onClose,
  onSend,
}: {
  busy: boolean;
  onClose: () => void;
  onSend: (reason: SourcingLostReason, text: string) => void;
}) {
  const [reason, setReason] = useState<SourcingLostReason | null>(null);
  const [text, setText] = useState("");
  return (
    <SourcingDialog open title="Nem valósult meg" onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (reason) onSend(reason, text.trim());
        }}
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium text-pilot-grey-700">
            Miért?
          </legend>
          {SOURCING_LOST_REASON_CHOICES.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={reason === key}
              onClick={() => setReason(key)}
              className={`min-h-11 rounded-lg px-4 text-left text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-pilot-aqua-500 ${
                reason === key
                  ? "bg-pilot-grey-900 text-white"
                  : "bg-white text-pilot-grey-900 ring-1 ring-pilot-grey-300 hover:bg-pilot-grey-50"
              }`}
            >
              {SOURCING_LOST_REASON_LABELS[key]}
            </button>
          ))}
        </fieldset>
        <PilotFormField
          label="Jegyzet a naplóhoz (nem kötelező)"
          htmlFor="lezaras-jegyzet"
        >
          <PilotInput
            id="lezaras-jegyzet"
            value={text}
            onChange={setText}
            maxLength={2000}
          />
        </PilotFormField>
        <DialogButtons
          busy={busy}
          ready={reason !== null}
          confirm="Lezárom"
          onClose={onClose}
        />
      </form>
    </SourcingDialog>
  );
}

/** The item's fields as text in the form, back as the API's input: an emptied field clears (`null`). */
function ItemDialog({
  item,
  busy,
  onClose,
  onSend,
}: {
  item: SourcingRequestItemView | null;
  busy: boolean;
  onClose: () => void;
  onSend: (input: SourcingItemInput) => void;
}) {
  const [description, setDescription] = useState(
    item?.description ?? item?.product?.name ?? "",
  );
  const [species, setSpecies] = useState(item?.species ?? "");
  const [size, setSize] = useState(item?.size ?? "");
  const [quantity, setQuantity] = useState(String(item?.quantity ?? 1));
  const [supplier, setSupplier] = useState(
    item?.supplierName ?? item?.supplier?.name ?? "",
  );
  const [purchase, setPurchase] = useState(
    item?.purchasePrice === null || item === null
      ? ""
      : String(item.purchasePrice),
  );
  const [quoted, setQuoted] = useState(
    item?.quotedPrice === null || item === null ? "" : String(item.quotedPrice),
  );
  const [day, setDay] = useState(item?.expectedArrivalOn ?? "");
  const purchasePrice = parseForint(purchase);
  const quotedPrice = parseForint(quoted);
  const count = Number(quantity);
  const quotedRequired =
    item !== null && sourcingStatusNeedsQuotedPrice(item.status);
  const ready =
    (description.trim() !== "" || species.trim() !== "" || !!item?.product) &&
    Number.isInteger(count) &&
    count >= 1 &&
    purchasePrice !== undefined &&
    quotedPrice !== undefined &&
    !(quotedRequired && quotedPrice === null);
  const orNull = (value: string) => value.trim() || null;
  return (
    <SourcingDialog
      open
      title={item ? "Tétel szerkesztése" : "Új tétel"}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onSend({
            // a linked product keeps its name; the text only goes when typed for a free item
            ...(item?.product ? {} : { description: orNull(description) }),
            species: orNull(species),
            size: orNull(size),
            quantity: count,
            // the typed supplier is free text; a linked supplier is replaced by it only when it was changed
            ...(supplier.trim() !== (item?.supplier?.name ?? "")
              ? { supplierName: orNull(supplier), supplierId: null }
              : {}),
            purchasePrice: purchasePrice ?? null,
            quotedPrice: quotedPrice ?? null,
            expectedArrivalOn: day || null,
          });
        }}
      >
        {item?.product ? (
          <p className="text-sm text-pilot-grey-700">
            Termék: <strong>{item.product.name}</strong>
          </p>
        ) : (
          <PilotFormField label="Mit keres?" htmlFor="tetel-leiras">
            <PilotInput
              id="tetel-leiras"
              value={description}
              onChange={setDescription}
              maxLength={500}
            />
          </PilotFormField>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <PilotFormField label="Faj (nem kötelező)" htmlFor="tetel-faj">
            <PilotInput
              id="tetel-faj"
              value={species}
              onChange={setSpecies}
              maxLength={200}
            />
          </PilotFormField>
          <PilotFormField label="Méret (nem kötelező)" htmlFor="tetel-meret">
            <PilotInput
              id="tetel-meret"
              value={size}
              onChange={setSize}
              maxLength={100}
            />
          </PilotFormField>
          <PilotFormField label="Mennyiség" htmlFor="tetel-db">
            <PilotInput
              id="tetel-db"
              value={quantity}
              onChange={setQuantity}
              inputMode="numeric"
            />
          </PilotFormField>
          <PilotFormField
            label="Szállító (nem kötelező)"
            htmlFor="tetel-szallito"
          >
            <PilotInput
              id="tetel-szallito"
              value={supplier}
              onChange={setSupplier}
              maxLength={200}
            />
          </PilotFormField>
          <PilotFormField
            label="Beszerzési egységár (nem kötelező)"
            htmlFor="tetel-beszerzesi"
          >
            <PilotInput
              id="tetel-beszerzesi"
              value={purchase}
              onChange={setPurchase}
              placeholder="Ft"
              inputMode="numeric"
              aria-invalid={purchasePrice === undefined}
            />
          </PilotFormField>
          <PilotFormField
            label={
              quotedRequired
                ? "Vevőnek mondott egységár"
                : "Vevőnek mondott egységár (nem kötelező)"
            }
            htmlFor="tetel-ar"
          >
            <PilotInput
              id="tetel-ar"
              value={quoted}
              onChange={setQuoted}
              placeholder="Ft"
              inputMode="numeric"
              aria-invalid={quotedPrice === undefined}
            />
          </PilotFormField>
          <PilotFormField
            label="Várható érkezés (nem kötelező)"
            htmlFor="tetel-nap"
          >
            <PilotDateField id="tetel-nap" value={day} onChange={setDay} />
          </PilotFormField>
        </div>
        <DialogButtons
          busy={busy}
          ready={ready}
          confirm="Mentés"
          onClose={onClose}
        />
      </form>
    </SourcingDialog>
  );
}

/** The customer, the channel, the owner and the note of the request. */
function HeaderDialog({
  detail,
  token,
  busy,
  onClose,
  onSend,
}: {
  detail: SourcingRequestDetail;
  token: string;
  busy: boolean;
  onClose: () => void;
  onSend: (input: {
    contactName?: string;
    contactPhone: string | null;
    contactEmail: string | null;
    channel: SourcingRequestChannel;
    ownerId: string | null;
    note: string | null;
  }) => void;
}) {
  const [name, setName] = useState(detail.contactName);
  const [phone, setPhone] = useState(detail.contactPhone ?? "");
  const [email, setEmail] = useState(detail.contactEmail ?? "");
  const [channel, setChannel] = useState(detail.channel);
  const [ownerId, setOwnerId] = useState(detail.owner?.id ?? "");
  const [note, setNote] = useState(detail.note ?? "");
  const [owners, setOwners] = useState<SourcingPerson[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    sourcingRequestsApi
      .ownerOptions(token, controller.signal)
      .then(setOwners)
      // without the list the owner stays as it is (the field shows only the current one)
      .catch(() => setOwners(null));
    return () => controller.abort();
  }, [token]);
  const linked = detail.customer !== null;
  const ready = linked || name.trim() !== "";
  const orNull = (value: string) => value.trim() || null;
  const ownerChoices = [
    ...(owners ?? []),
    ...(detail.owner && !owners?.some((owner) => owner.id === detail.owner!.id)
      ? [detail.owner]
      : []),
  ];
  return (
    <SourcingDialog open title="Megkeresés szerkesztése" onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onSend({
            ...(linked ? {} : { contactName: name.trim() }),
            contactPhone: orNull(phone),
            contactEmail: orNull(email),
            channel,
            ownerId: ownerId || null,
            note: orNull(note),
          });
        }}
      >
        {linked ? (
          <p className="text-sm text-pilot-grey-700">
            Vevő: <strong>{detail.customer!.name}</strong>
          </p>
        ) : (
          <PilotFormField label="Vevő neve" htmlFor="fej-nev">
            <PilotInput
              id="fej-nev"
              value={name}
              onChange={setName}
              maxLength={200}
            />
          </PilotFormField>
        )}
        <PilotFormField label="Telefon (nem kötelező)" htmlFor="fej-telefon">
          <PilotInput
            id="fej-telefon"
            value={phone}
            onChange={setPhone}
            inputMode="tel"
            maxLength={50}
          />
        </PilotFormField>
        <PilotFormField label="E-mail (nem kötelező)" htmlFor="fej-email">
          <PilotInput
            id="fej-email"
            value={email}
            onChange={setEmail}
            type="email"
            maxLength={200}
          />
        </PilotFormField>
        <PilotFormField label="Csatorna" htmlFor="fej-csatorna">
          <PilotSelect
            id="fej-csatorna"
            value={channel}
            onChange={(value) => setChannel(value as SourcingRequestChannel)}
          >
            {SOURCING_REQUEST_CHANNELS.map((key) => (
              <option key={key} value={key}>
                {SOURCING_REQUEST_CHANNEL_LABELS[key]}
              </option>
            ))}
          </PilotSelect>
        </PilotFormField>
        <PilotFormField label="Felelős" htmlFor="fej-felelos">
          <PilotSelect id="fej-felelos" value={ownerId} onChange={setOwnerId}>
            <option value="">Nincs felelős</option>
            {ownerChoices.map((owner) => (
              <option key={owner.id} value={owner.id}>
                {owner.name}
              </option>
            ))}
          </PilotSelect>
        </PilotFormField>
        <PilotFormField
          label="Megjegyzés (nem kötelező)"
          htmlFor="fej-megjegyzes"
        >
          <PilotInput
            id="fej-megjegyzes"
            value={note}
            onChange={setNote}
            maxLength={2000}
          />
        </PilotFormField>
        <DialogButtons
          busy={busy}
          ready={ready}
          confirm="Mentés"
          onClose={onClose}
        />
      </form>
    </SourcingDialog>
  );
}
