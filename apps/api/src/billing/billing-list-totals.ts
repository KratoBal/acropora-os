import { Prisma } from "@acropora/database";
import type { BillingListCurrencyTotal } from "@acropora/types";

/**
 * A SZŰRT LISTÁK ÖSSZESÍTÉSE PÉNZNEMENKÉNT (Luca, 2026-12-04, kártya 3f5291c5). A kimenő és a bejövő lista ugyanazt az alakot adja,
 * ezért az összeadás egy helyen áll. A forrás háromféle lehet, és mind ide fut be: egy sor-lista (a bejövő szűrt sorai, a kimenő
 * vázlatai és a fizetés-szűrt halmaza), és egy adatbázis-összesítés (a kiállított saját és a külső sorok `groupBy`-a).
 *
 * AZ ÖSSZEG ELŐJELES, AHOGY A SORON ÁLL, ÉS AMI A LISTÁN VAN, AZT ADJUK ÖSSZE: a sztornózott eredeti sor („sztornózott” jelzéssel) a saját
 * pozitív összegével szerepel, a Számlázz.hu-ból érkező sztornó számla külső sora negatívval, a kettő együtt nulla. A saját sztornó sor NEM
 * kerül a listára (nincs forrás-típusa, nem `OWN_ROWS`), ezért az összesítésbe sem: egy sort sem hagyunk ki és nem is veszünk ki, mert akkor
 * a lista és az összesítés elválna. (A feed sztornó sorának negatív előjele a Számlázz.hu dokumentációjából jön, élesen nem mértem.)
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
