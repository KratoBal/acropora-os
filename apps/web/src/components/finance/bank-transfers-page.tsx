"use client";

import {
  Alert,
  ConfirmDialog,
  EmptyState,
  PilotPageHeader,
  Skeleton,
} from "@acropora/ui";
import {
  BANK_TRANSFER_NOT_A_PAYMENT_LABEL,
  BANK_TRANSFER_SETTLED_BADGE,
  formatMoney,
  hasPermission,
  PERMISSIONS,
  type BankTransferCreditView,
  type BankTransferDecisionView,
} from "@acropora/types";
import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { PilotMoreMenu } from "@/components/pilot/pilot-more-menu";
import {
  PilotBadge,
  PilotButton,
  PilotThemeRoot,
} from "@/components/pilot/pilot-ui";
import { bankTransfersApi } from "@/lib/api/bank-transfers";

import { SettlementTabs } from "./settlement-tabs";

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Ismeretlen hiba";

/** A lista lekérésének felső határa: utána a lap hibát mond, nem áll tovább a betöltőn (kártya 6f8e6f23). */
export const BANK_TRANSFERS_LIST_TIMEOUT_MS = 60_000;

/** Where a credit stands, in one badge and an optional line. */
/**
 * NOTHING TO DO ON THIS ROW (Balázs 2026-12-01 07:39 UTC, OS thread msg 1577227588173045821): already booked by Számlázz.hu, refunded, a
 * díjbekérő, a CASHMAN invoice, or not an invoice's payment at all. The row says so with a calm badge, so a "Párosítás" button next to it
 * contradicted it. A manual override may still be needed, so it moves into the row's "…" menu instead of disappearing. A possible double
 * payment is not "nothing to do": a person looks at it, the button stays.
 */
export function creditNeedsNobody(credit: BankTransferCreditView): boolean {
  if (credit.written.length > 0 || credit.decision.markable) return false;
  if (
    credit.decision.refusal === "PAID_EARLIER" ||
    credit.decision.possibleDouble === true
  )
    return false;
  return (
    BANK_TRANSFER_SETTLED_BADGE[credit.decision.refusal] !== undefined ||
    BANK_TRANSFER_NOT_A_PAYMENT_LABEL[credit.decision.refusal] !== undefined
  );
}

function CreditState({ credit }: { credit: BankTransferCreditView }) {
  if (credit.written.length > 0)
    return (
      <PilotBadge variant="success">{`Beírva: ${credit.written.join(", ")}`}</PilotBadge>
    );
  if (credit.decision.markable)
    return <PilotBadge variant="teal">Egyezik: a napi futás beírja</PilotBadge>;
  // not an invoice's payment (our own accounts, the card and SimplePay settlements, an eBIZ invoice): said, grey, nothing to decide
  const notAPayment =
    BANK_TRANSFER_NOT_A_PAYMENT_LABEL[credit.decision.refusal];
  // done or waiting on Számlázz.hu's own work (already booked, refunded, a díjbekérő): said calmly, nothing to decide; but an
  // "already booked" credit another credit names too, or an invoice paid on another day, may be a double payment
  const possibleDouble =
    credit.decision.refusal === "PAID_EARLIER" ||
    credit.decision.possibleDouble === true;
  const settled = possibleDouble
    ? undefined
    : BANK_TRANSFER_SETTLED_BADGE[credit.decision.refusal];
  return (
    <span className="flex flex-wrap items-center gap-2">
      {possibleDouble ? (
        <PilotBadge variant="amber">Lehet, hogy kétszer fizették</PilotBadge>
      ) : settled ? (
        <PilotBadge variant={settled.variant}>{settled.label}</PilotBadge>
      ) : notAPayment ? (
        <PilotBadge variant="grey">{notAPayment}</PilotBadge>
      ) : (
        <PilotBadge variant="amber">Kézi párosítás kell</PilotBadge>
      )}
      <span className="text-xs text-pilot-grey-600">
        {credit.decision.reason}
        {credit.decision.detail ? ` (${credit.decision.detail})` : ""}
      </span>
    </span>
  );
}

function DecisionLines({ decision }: { decision: BankTransferDecisionView }) {
  if (!decision.markable)
    return (
      <Alert
        variant="danger"
        title="Nem írható be"
        description={`${decision.reason}${decision.detail ? ` (${decision.detail})` : ""}`}
      />
    );
  return (
    <div className="space-y-1 text-sm" data-testid="bank-transfer-marks">
      {decision.marks.map((mark) => (
        <div key={mark.invoiceNumber}>
          {mark.invoiceNumber}: {formatMoney(mark.amount, "HUF")}
        </div>
      ))}
      {decision.paidBefore.length > 0 ? (
        <div className="text-xs text-pilot-grey-600">
          Már kifizetve ebből az utalásból (a Számlázz.hu párosította), nem írom
          újra: {decision.paidBefore.join(", ")}
        </div>
      ) : null}
    </div>
  );
}

/** One credit's manual pairing: type the invoice numbers, check, close. */
function PairingPanel({
  token,
  credit,
  onPaired,
}: {
  token: string;
  credit: BankTransferCreditView;
  onPaired: (message: string) => void;
}) {
  const [text, setText] = useState(credit.narrative);
  const [checked, setChecked] = useState<{
    text: string;
    decision: BankTransferDecisionView;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setChecked({
        text,
        decision: await bankTransfersApi.check(token, credit.id, text),
      });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await bankTransfersApi.pair(token, credit.id, text);
      const written = result.lines
        .filter((line) => line.outcome === "WRITTEN")
        .map((line) => line.invoiceNumber);
      const other = result.lines.filter((line) => line.outcome !== "WRITTEN");
      // an uncertain write: the invoice's Kifizetés panel closes it (#2168), after a look at Számlázz.hu (#2192 c)
      const uncertain = other.some(
        (line) =>
          line.outcome === "UNKNOWN" || line.outcome === "UNCERTAIN_BEFORE",
      );
      onPaired(
        [
          written.length > 0 ? `Beírva: ${written.join(", ")}.` : "",
          other.length > 0
            ? `Nem írtam be: ${other.map((l) => `${l.invoiceNumber} (${l.outcome})`).join(", ")}.`
            : "",
          uncertain
            ? "Bizonytalan válasz: nézd meg a számlát a Számlázz.hu felületén, és zárd le a függő jelölést a számla Kifizetés panelén."
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  // the write is offered only for the text just checked, and only on a match
  const ready = checked?.text === text && checked.decision.markable;
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-pilot-grey-200 p-4">
      <label
        className="block text-sm font-medium"
        htmlFor={`invoices-${credit.id}`}
      >
        Számlaszámok (pl. 2026/00083,86,85,84 vagy 2026/00083-86)
      </label>
      <input
        id={`invoices-${credit.id}`}
        className="w-full rounded-lg border border-pilot-grey-300 px-3 py-2 text-sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <PilotButton
          variant="secondary"
          disabled={busy || text.trim() === ""}
          onClick={() => void check()}
        >
          Ellenőrzés
        </PilotButton>
        <PilotButton
          disabled={busy || !ready}
          onClick={() => setConfirming(true)}
        >
          Beírás a Számlázz.hu-ba
        </PilotButton>
      </div>
      {error ? (
        <Alert variant="danger" title="Hiba" description={error} />
      ) : null}
      {checked && checked.text === text ? (
        <DecisionLines decision={checked.decision} />
      ) : null}
      <ConfirmDialog
        open={confirming}
        title="Beírod a kifizetést a Számlázz.hu-ba?"
        consequence={`A jóváírás (${formatMoney(credit.amount, credit.currency)}) kifizetésként kerül a fenti számlákra.`}
        recovery="A beírt kifizetést csak a Számlázz.hu felületén lehet visszavonni."
        confirmLabel="Lezárom"
        busy={busy}
        onConfirm={() => void pair()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

/**
 * BANKI ÁTUTALÁSOK (kártya aeddb2c3; Balázs 2026-11-04 16:36 UTC: egy utalás négy számlára, „2026/00083,86,85,84”).
 * A jóváírások, amelyek saját számlát neveznek meg: ami egy vevőé és fillérre egyezik, azt a napi futás magától
 * beírja; a többit itt párosítja egy ember, a számlaszámok beírásával. Mindent a szerver dönt el újra.
 */
export function BankTransfersPage() {
  const { session } = useAuth();
  const token = session?.token ?? "";
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.FINANCE_VIEW),
  );
  const canIssue = Boolean(
    session && hasPermission(session.user, PERMISSIONS.BILLING_ISSUE),
  );
  const [all, setAll] = useState(false);
  const [credits, setCredits] = useState<BankTransferCreditView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /*
    A TOKEN NEM FELTÉTEL (kártya 6f8e6f23, Balázs 2026-11-05 15:58 UTC: a lap üres, csak a betöltő áll). Az éles
    belépés sütis, ott a munkamenetnek nincs olvasható tokenje (`production-auth.ts`: `token: undefined`), a böngésző
    a sütit küldi. Egy `!token` feltétel élesben a kérés előtt visszatért, és a betöltő örökre állt, hibaüzenet nélkül.
    A lekérés felső határa is ezért van: ha a válasz nem jön meg, a lap kimondja, és nem áll tovább a betöltőn.
  */
  const load = useCallback(async () => {
    if (!canView) return;
    setError(null);
    const signal = AbortSignal.timeout(BANK_TRANSFERS_LIST_TIMEOUT_MS);
    try {
      setCredits(await bankTransfersApi.list(token, { all }, signal));
    } catch (cause) {
      setError(
        signal.aborted
          ? `A banki jóváírások lekérése ${BANK_TRANSFERS_LIST_TIMEOUT_MS / 1000} másodperc alatt sem fejeződött be. Próbáld újra; ha ismétlődik, szólj.`
          : errorText(cause),
      );
      setCredits([]);
    }
  }, [token, canView, all]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a banki átutalásokhoz"
        description="A megtekintéshez finance.view jogosultság szükséges."
      />
    );

  return (
    <PilotThemeRoot className="space-y-6">
      <PilotPageHeader
        title="Elszámolások"
        description="Banki jóváírások, amelyek egy vagy több saját számlát fizetnek. Ami egy vevőé és fillérre egyezik, azt a napi futás magától beírja; a többit itt párosíthatod."
      />
      <SettlementTabs />
      {notice ? (
        <Alert variant="info" title="Kész" description={notice} />
      ) : null}
      {error ? (
        <Alert variant="danger" title="Hiba történt" description={error} />
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={all}
          onChange={(event) => setAll(event.target.checked)}
        />
        Minden jóváírás (azok is, amelyek közleménye nem nevez meg saját
        számlát)
      </label>
      {credits === null ? (
        <Skeleton className="h-32" />
      ) : credits.length === 0 ? (
        // a hibás lekérés után nem állítjuk, hogy nincs jóváírás: a fenti hiba mondja meg, mi történt
        error ? null : (
          <EmptyState
            title="Nincs párosítandó jóváírás"
            description="Az elmúlt 60 napban nincs saját számlát megnevező jóváírás."
          />
        )
      ) : (
        <ul className="space-y-3" data-testid="bank-transfers">
          {credits.map((credit) => (
            <li
              key={credit.id}
              className="rounded-2xl border border-pilot-grey-200 bg-white px-5 py-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-sm font-semibold">
                    {credit.day} · {formatMoney(credit.amount, credit.currency)}
                    {credit.counterpartyName
                      ? ` · ${credit.counterpartyName}`
                      : ""}
                  </div>
                  <div className="text-xs text-pilot-grey-600">
                    Közlemény: {credit.narrative || "—"}
                  </div>
                  <CreditState credit={credit} />
                </div>
                {canIssue && creditNeedsNobody(credit) ? (
                  <PilotMoreMenu
                    label="…"
                    ariaLabel="A jóváírás további műveletei"
                    groupLabel="A jóváírás további műveletei"
                    items={[
                      {
                        key: "pair",
                        label: "Kézi párosítás",
                        onSelect: () =>
                          setOpen((current) =>
                            current === credit.id ? null : credit.id,
                          ),
                      },
                    ]}
                  />
                ) : canIssue && credit.written.length === 0 ? (
                  <PilotButton
                    variant="secondary"
                    onClick={() =>
                      setOpen((current) =>
                        current === credit.id ? null : credit.id,
                      )
                    }
                  >
                    Párosítás
                  </PilotButton>
                ) : null}
              </div>
              {open === credit.id ? (
                <PairingPanel
                  token={token}
                  credit={credit}
                  onPaired={(message) => {
                    setNotice(message);
                    setOpen(null);
                    void load();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </PilotThemeRoot>
  );
}
