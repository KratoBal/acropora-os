"use client";

import { Alert, Skeleton } from "@acropora/ui";
import type { ContentDetail } from "@acropora/types";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { contentApi } from "@/lib/api/content";

import {
  CLAIM_TYPE_TEXT,
  claimReasonText,
  OUTPUT_MODE_TEXT,
} from "@/components/products/product-manufacturer-claims-card";
import type {
  ClaimOutputReason,
  ClaimType,
} from "@/lib/api/manufacturer-claims";

import { describeContentEvent, describeContentSent } from "./content-history";
import { ContentPairingBox } from "./content-pairing-box";
import { ContentResultsPanel } from "./content-results-panel";

/**
 * EGY TÉTEL SZÖVEGE ÉS A BESZÉLGETÉSE, A SOR ALATT.
 *
 * MIÉRT KELLETT, ÉS MI VOLT NÉLKÜLE: 2026-09-01-én mérve, a felület egyetlen
 * hívása sem kérte le a `detail` végpontot. A képesség megvolt -- a végpont
 * visszaadja a szöveget és a hozzászólásokat időrendben --, csak nem volt
 * bekötve. Ettől a sor MŰKÖDÖTT és a menet mégsem: aki jóváhagy, nem tudta
 * elolvasni, MIT hagy jóvá, aki javít, nem látta, mit kértek tőle.
 *
 * A második fele a rosszabb. A visszaküldés felvetése aznap délután került a
 * tétel alá hozzászólásként, azzal az indokkal, hogy „ott álljon, ahol a válasz
 * is lesz" -- és nem volt hely, ahol látszik.
 *
 * MIÉRT A SOR ALATT, ÉS NEM KÜLÖN OLDAL: a belépési pont a „mi vár rám" lista,
 * és onnan elnavigálni azt jelentené, hogy a döntés után vissza kell találni.
 * A sor alatt kinyíló szakasz ugyanaz az alak, mint az elvetés okáé és a
 * hozzászólásé -- nem új szerkezet, csak több belőle.
 *
 * AMI SZÁNDÉKOSAN NINCS BENNE: írás. A hozzászólás küldése a soron marad, egy
 * helyen, mert két író út ugyanahhoz az adathoz pontosan az, amitől a mai
 * duplák elromlottak.
 */
export function ContentDetailPanel({ id }: { id: string }) {
  const { session } = useAuth();
  const [detail, setDetail] = useState<ContentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // egy döntés (párosítás) után újratöltjük a részletet: a javaslat eltűnik, az állapot változhatott
  const [reloads, setReloads] = useState(0);

  const token = session?.token ?? "";

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    contentApi
      .detail(token, id, controller.signal)
      .then((value) => setDetail(value))
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          cause instanceof Error ? cause.message : "A tétel nem tölthető be.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, token, reloads]);

  if (loading) return <Skeleton className="h-24" />;

  // HÁROM ÁLLAPOT VAN, NEM KETTŐ: van adat, nincs adat, és NEM TUDJUK. A hibát
  // sosem mutatjuk üres tartalomként -- ugyanaz a szabály, mint a listánál, és
  // ugyanabból a hibából: egy sikerként megjelenített hiba megnyugtat.
  if (error)
    return (
      <Alert
        variant="danger"
        title="A tétel nem tölthető be"
        description={error}
      />
    );

  if (!detail) return null;

  const sent = describeContentSent(detail);

  return (
    <div className="w-full space-y-3 rounded-lg border border-dusk-200 bg-dusk-50 p-3">
      <ContentPairingBox
        contentId={detail.id}
        suggestions={detail.pairingSuggestions ?? []}
        onDone={() => setReloads((count) => count + 1)}
      />

      <section>
        <h4 className="text-xs font-semibold uppercase text-dusk-500">
          A szöveg
        </h4>
        {detail.body?.trim() ? (
          // A SORTÖRÉSEK MEGMARADNAK. Egy bekezdésekre tagolt poszt egyetlen
          // folyammá olvasztva mást mond, mint amit a szerző írt -- és épp ezt
          // a szöveget kell valakinek jóváhagynia.
          <p className="whitespace-pre-wrap text-sm">{detail.body}</p>
        ) : (
          <p className="text-sm text-dusk-500">
            Ehhez a tételhez még nincs szöveg.
          </p>
        )}
      </section>

      <section>
        <h4 className="text-xs font-semibold uppercase text-dusk-500">
          Beszélgetés ({detail.comments.length})
        </h4>
        {detail.comments.length === 0 ? (
          <p className="text-sm text-dusk-500">Még nincs hozzászólás.</p>
        ) : (
          <ul className="space-y-2">
            {detail.comments.map((comment) => (
              <li key={comment.id} className="text-sm">
                <span className="text-xs text-dusk-500">
                  {new Date(comment.createdAt).toLocaleString("hu-HU")}
                </span>
                {/*
                  A FELVETÉS ÉS A VÁLASZ EGY FOLYAMBAN, IDŐRENDBEN. Ma nincs
                  szál-szerkezet, és az egy tudatos döntés: egy lektor, egy
                  szerző és egy kör mellett az időrend megmutatja, mi mire
                  válasz. A szálasítás akkor jön, ha egy tételen három nyitott
                  felvetés áll egyszerre (kártya: c057b4db).
                */}
                <p className="whitespace-pre-wrap">{comment.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/*
        A GYÁRTÓI ÁLLÍTÁSOK, AMIKRE A TÉTEL ÉPÜL (T5.3): a jóváhagyó itt látja, melyik nem írható ki és
        miért, MIELŐTT jóváhagy; a jóváhagyás addig nem megy át. Olvasás: a kötés az ágens útján
        és az állítás-kártyán megy, nem itt.
      */}
      {detail.claims.length > 0 ? (
        <section>
          <h4 className="text-xs font-semibold uppercase text-dusk-500">
            Gyártói állítások ({detail.claims.length})
          </h4>
          <ul className="space-y-1">
            {detail.claims.map((claim) => (
              <li
                key={claim.id}
                data-testid={`content-claim-${claim.id}`}
                className="text-sm"
              >
                <span className="text-xs text-dusk-500">
                  {claim.productName} ·{" "}
                  {CLAIM_TYPE_TEXT[claim.claimType as ClaimType] ??
                    claim.claimType}{" "}
                  · {OUTPUT_MODE_TEXT[claim.output.mode]}
                </span>
                <p>
                  „{claim.claimText}”
                  {claim.output.attribution
                    ? ` (${claim.output.attribution})`
                    : ""}
                </p>
                {claim.output.reasons.length > 0 ? (
                  <p className="text-xs text-amber-700">
                    {claim.output.reasons
                      .map((reason) =>
                        claimReasonText(reason as ClaimOutputReason),
                      )
                      .join(" · ")}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sent ? (
        <section>
          <h4 className="text-xs font-semibold uppercase text-dusk-500">
            Kiküldve
          </h4>
          <p className="text-sm">{sent}</p>
        </section>
      ) : null}

      {/*
        KI, MIKOR, MIT CSINÁLT (T5.1): az állapotváltások naplója, régitől az újig. A bevezetés előtti tételnél hiányos lehet,
        és ezt a felület KIMONDJA, nem találja ki a múltat: az üres napló nem azt jelenti, hogy a tétel soha nem mozdult.
      */}
      <section>
        <h4 className="text-xs font-semibold uppercase text-dusk-500">
          Ki, mikor, mit csinált ({detail.history.length})
        </h4>
        {detail.history.length === 0 ? (
          <p className="text-sm text-dusk-500">
            Ehhez a tételhez a napló bevezetése előtti időből nincs bejegyzés. A
            következő állapotváltástól látszik.
          </p>
        ) : (
          <ul className="space-y-1">
            {detail.history.map((event) => (
              <li key={event.id} className="text-sm">
                {describeContentEvent(event)}
              </li>
            ))}
          </ul>
        )}
      </section>

      {detail.imageRequired ? (
        <section>
          <h4 className="text-xs font-semibold uppercase text-dusk-500">Kép</h4>
          <p className="text-sm">
            {detail.imageAttachedAt
              ? `Megvan (${new Date(detail.imageAttachedAt).toLocaleDateString("hu-HU")})`
              : "Még hiányzik. A feltöltés ma nem ezen a felületen történik."}
          </p>
        </section>
      ) : null}

      {detail.origin === "MIRROR" ? (
        <p className="text-sm text-dusk-500">
          Tükrözött tétel: a forrása a külső felület (Drive vagy Facebook), itt
          csak olvasható.
        </p>
      ) : (
        <ContentResultsPanel
          contentId={detail.id}
          channel={detail.channel}
          sentAt={detail.sentAt}
        />
      )}
    </div>
  );
}
