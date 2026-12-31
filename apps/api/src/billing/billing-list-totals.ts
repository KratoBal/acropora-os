import { Prisma } from "@acropora/database";
import type {
  BillingDocumentListItem,
  BillingDocumentListQuery,
  BillingListCurrencyTotal,
} from "@acropora/types";

import {
  EXTERNAL_KIND_TYPES,
  externalDocumentType,
} from "./billing-document-list.js";

/**
 * A SZŰRT LISTÁK ÖSSZESÍTÉSE PÉNZNEMENKÉNT (Luca, 2026-12-04, kártya 3f5291c5). A kimenő és a bejövő lista ugyanazt az alakot adja,
 * ezért az összeadás egy helyen áll. A forrás háromféle lehet, és mind ide fut be: egy sor-lista (a bejövő szűrt sorai, a kimenő
 * vázlatai és a fizetés-szűrt halmaza), és egy adatbázis-összesítés (a kiállított saját és a külső sorok `groupBy`-a).
 *
 * AZ ÖSSZEG ELŐJELES, AHOGY A SORON ÁLL, ÉS AMI A LISTÁN VAN, AZT ADJUK ÖSSZE: a sztornózott eredeti sor („sztornózott” jelzéssel) a saját
 * pozitív összegével szerepel, a sztornó negatívval, a kettő együtt nulla. Az OS-ben kiállított saját sztornó 2026-12-16 óta saját sorként
 * áll a listán (`OWN_STORNO_ROWS`, #3550), negatív összeggel, és a Számlázz.hu feed-ikre a saját számok közé kerülve kiesik a külső sorokból:
 * így az összesítésben is egyszer szerepel. A nem az OS-ben kiállított sztornó a feed külső sora, szintén negatívval. Egy sort sem hagyunk
 * ki és nem is veszünk ki, mert akkor a lista és az összesítés elválna. (A feed sztornó sorának negatív előjele a Számlázz.hu
 * dokumentációjából jön, élesen nem mértem.)
 *
 * A PÉNZNEM NAGYBETŰVEL KULCS, a tizedes a pénznemé (HUF egész, a többi két tizedes), mint a sorok `toFixed`-je.
 */
export interface TotalsRow {
  currency: string;
  grossAmount: string | null;
  netAmount: string | null;
}

interface Bucket {
  count: number;
  gross: Prisma.Decimal;
  net: Prisma.Decimal;
  netKnown: number;
}

const decimalsOf = (currency: string) => (currency === "HUF" ? 0 : 2);

export class TotalsAccumulator {
  private readonly buckets = new Map<string, Bucket>();

  private bucket(currency: string): Bucket {
    const key = currency.trim().toUpperCase();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        count: 0,
        gross: new Prisma.Decimal(0),
        net: new Prisma.Decimal(0),
        netKnown: 0,
      };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  /** Sorok összeadása: a hiányzó bruttó nullának számít, a hiányzó nettó a nettót hiányosnak jelöli. */
  addRows(rows: readonly TotalsRow[]): this {
    for (const row of rows) {
      const bucket = this.bucket(row.currency);
      bucket.count += 1;
      if (row.grossAmount !== null)
        bucket.gross = bucket.gross.plus(row.grossAmount);
      if (row.netAmount !== null) {
        bucket.net = bucket.net.plus(row.netAmount);
        bucket.netKnown += 1;
      }
    }
    return this;
  }

  /** Egy adatbázis-összesítés egy pénznemre: a sorok száma, a nettóval bíró sorok száma, és a két összeg (a `_sum` a nullát kihagyja). */
  addAggregate(input: {
    currency: string;
    count: number;
    netKnownCount: number;
    gross: Prisma.Decimal | null;
    net: Prisma.Decimal | null;
  }): this {
    const bucket = this.bucket(input.currency);
    bucket.count += input.count;
    bucket.netKnown += input.netKnownCount;
    if (input.gross) bucket.gross = bucket.gross.plus(input.gross);
    if (input.net) bucket.net = bucket.net.plus(input.net);
    return this;
  }

  /** Pénznem szerint ábécében (a HUF, az EUR és a többi mindig ugyanabban a sorrendben). */
  result(): BillingListCurrencyTotal[] {
    return [...this.buckets.entries()]
      .filter(([, bucket]) => bucket.count > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, bucket]) => {
        const decimals = decimalsOf(currency);
        return {
          currency,
          count: bucket.count,
          grossAmount: bucket.gross.toFixed(decimals),
          netAmount: bucket.netKnown > 0 ? bucket.net.toFixed(decimals) : null,
          netIncomplete: bucket.netKnown < bucket.count,
        };
      });
  }
}

/** A sorok összesítése egy lépésben (a bejövő lista és a fizetés-szűrt kimenő halmaz). */
export function totalsOfRows(
  rows: readonly TotalsRow[],
): BillingListCurrencyTotal[] {
  return new TotalsAccumulator().addRows(rows).result();
}

/**
 * MI KERÜL AZ ÖSSZESÍTÉSBE, ÉS MI NEM (acrobot mérése élesen, 2026-12-04: a „D” díjbekérő és az „ES” előlegszámla ugyanazzal az összeggel áll
 * a feedben, tehát a kettő összeadva duplán számolna). A lista díjbekérőt, szállítólevelet és vázlatot is mutat, de azok NEM kiállított
 * számlák: a Luca által kért „számlák összege” a KIÁLLÍTOTT SZÁMLÁKRA szól. Ezért az összesítésből kimarad a díjbekérő, a szállítólevél, és ami
 * nem kiállított (vázlat, kiállítás alatt, elutasított), KIVÉVE ha a szűrő kifejezetten azt kéri: egy „Díjbekérő” típus-szűrő vagy egy
 * „Vázlat” állapot-szűrő mellett az a halmaz a kérdés, és annak az összege jár. A sorok maguk a listán továbbra is megjelennek.
 *
 * AMI BENNE MARAD, ELŐJELESEN: a sztornózott eredeti számla, a negatív sztornó számla és a helyesbítő pár (mérve élesen: a sztornó mind
 * negatív, az eredeti mind pozitív, a helyesbítő egyik sora negatív, a másik pozitív).
 */
export const NON_INVOICE_TYPES = ["PROFORMA", "DELIVERY_NOTE"] as const;

/** A Számlázz.hu-bizonylat fajta-kódjai, amik a mi típusainkban díjbekérő vagy szállítólevél (`D`, `SL`). */
export const NON_INVOICE_KIND_CODES = Object.entries(EXTERNAL_KIND_TYPES)
  .filter(([, type]) => (NON_INVOICE_TYPES as readonly string[]).includes(type))
  .map(([code]) => code);

export function totalsScope(
  query: Pick<BillingDocumentListQuery, "documentType" | "status">,
) {
  const typeNamed = query.documentType !== undefined;
  const statusNamed = query.status !== undefined;
  return {
    /** A saját sorok kiegészítő szűrője (a lista saját `where`-jéhez ÉS-elve). */
    own: {
      AND: [
        statusNamed ? {} : { status: "ISSUED" as const },
        typeNamed ? {} : { documentType: { notIn: [...NON_INVOICE_TYPES] } },
      ],
    },
    /** A külső sorok kiegészítő szűrője. */
    external: typeNamed
      ? {}
      : {
          NOT: {
            OR: NON_INVOICE_KIND_CODES.map((code) => ({
              kindCode: { equals: code, mode: "insensitive" as const },
            })),
          },
        },
    /** Ugyanez a szabály egy kész soron (a fizetés-szűrt halmaz összegéhez): a két ágnak egy a jelentése. */
    includesItem: (
      item: Pick<BillingDocumentListItem, "status" | "documentType">,
    ) =>
      (statusNamed || item.status === "ISSUED") &&
      (typeNamed ||
        !(NON_INVOICE_TYPES as readonly string[]).includes(item.documentType)),
    /** A bejövő sorra: a díjbekérő és a szállítólevél fajta-kódja kimarad, ha a fajta-szűrő nem kéri. */
    includesIncomingKind: (kindCode: string, kindFilter?: string) =>
      kindFilter !== undefined ||
      !(NON_INVOICE_TYPES as readonly string[]).includes(
        externalDocumentType(kindCode),
      ),
  };
}
