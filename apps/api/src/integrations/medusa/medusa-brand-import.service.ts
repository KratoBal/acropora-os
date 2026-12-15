import { Injectable } from "@nestjs/common";

import type {
  MedusaAdminClient,
  MedusaCollectionRow,
} from "./medusa-admin.client.js";
import { MedusaBrandLinkRepository } from "./medusa-brand-link.repository.js";
import type { HandleContentReader } from "./medusa-brand-handle-content.js";
import {
  handleContentCandidates,
  planBrandImport,
  type BrandImportPlan,
  type OurBrand,
} from "./medusa-brand-plan.js";

/**
 * A MARKAK BETOLTESE A MEDUSARA, GYUJTEMENYKENT.
 *
 * A sorrend nem esetleges: eloszor a KET oldal teljes kepe, abbol a terv, es
 * csak azutan irunk barhova. Egy soronkent kerdezo valtozat ugyanezt adna a
 * legtobb esetben, de a terv hat allapotat nem tudna eldonteni, mert azokhoz
 * mindket oldal EGYUTTES kepe kell.
 */

/** A betoltes megtagadasa: a bemenet vagy a cel oldali kep alkalmatlan. */
export class MedusaBrandImportRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`MEDUSA_BRAND_IMPORT_REFUSED: ${reason}`);
  }
}

export interface BrandImportReport {
  created: number;
  linkedOnly: number;
  relinked: number;
  skipped: number;
  skippedArchived: string[];
  conflicts: string[];
  /** A handle-t foglalo, a terv altal nem feldolgozhato markak (azonositok): nem hoztuk letre, nem kotottuk ossze oket. */
  handleTaken: string[];
  /**
   * AMELYIK MARKANAL A MUVELET ELBUKOTT, MARKANKENT (kartya ec82b629): egy marka hibaja nem allitja le a tobbit. Korabban az
   * elso hiba (egy mar letezo handle) kivetelkent kiszallt a ciklusbol, es a hatralevo markak sem kaptak gyujtemenyt, a lepes
   * eredmenye pedig egyetlen hibasor volt -- azt nem lehetett latni, MELYIK marka es MI bukott.
   */
  failures: BrandImportFailure[];
  /** Hany gyujtemenyt cimkeztunk at (K22): kulso azonosito es handle, vagy csak a handle, ha a Medusa a kulso azonositot nem engedte. */
  relabeled?: number;
  relabeledHandleOnly?: number;
  /** Az ELSO elutasitott (kulso azonositos) hivas rovid szovege: a tartalek ut oka (validator, idotullepes, 5xx) ne maradjon kitalalt (barracuda, #3527). */
  relabelFirstError?: string;
  verification: BrandImportVerification;
}

export interface BrandImportFailure {
  ourId: string;
  phase: "link" | "create" | "relink" | "relabel";
  /** A hiba rovid szovege (azonosito es titok nelkul, a hosszat korlatozza a hivo). */
  message: string;
}

/**
 * A VISSZAOLVASAS SZAMAI.
 *
 * Nem sajat konyveles: a futas VEGEN ujra lekerdezett listabol keszul. Egy
 * konyvelt szam (amit letrehoztunk, azt hozzaadjuk) ugyanazt adna, es semmit
 * nem MERNE -- azt allitana, hogy megtortent az, amit mi magunk kertunk.
 */
export interface BrandImportVerification {
  /** Hany gyujtemeny viseli a Medusan a mi kulso azonositonkat. */
  carryingOurId: number;
  /** Hany lekepezes-sor all nalunk. */
  mappingRowsHere: number;
  /** Hany aktiv markat vartunk el osszesen. */
  expected: number;
}

@Injectable()
export class MedusaBrandImportService {
  constructor(private readonly links: MedusaBrandLinkRepository) {}

  /**
   * A terv onmagaban, iras nelkul. Ugyanaz a menet, csak megall a dontesnel.
   *
   * KET LEPESBEN, ha van `readContent` (57247): az elso, tartalom nelkuli terv `content-unchecked` sorai a jeloltek, azok
   * tartalmat olvassuk be, es a vegleges terv azzal kesz. `readContent` nelkul (a kezi parancs) a jeloltek "nem ellenorzott"-kent
   * maradnak: tartalom nelkul nem kotunk ossze.
   */
  async plan(
    client: MedusaAdminClient,
    brands: readonly OurBrand[],
    readContent?: HandleContentReader,
  ): Promise<BrandImportPlan> {
    const lista = await client.listProductCollections();
    /**
     * A CSONKOLT LISTA MEGALLIT, ES EZ NEM OVATOSSAG.
     *
     * Egy csonkolt lista ugyanugy nez ki, mint egy teljes. Ha a terv rajta
     * dontene, azokat a markakat akarna LETREHOZNI, amik csak a lista levagott
     * vegen alltak -- es a Medusan ket gyujtemeny keletkezne ugyanarra.
     */
    if (lista.truncated)
      throw new MedusaBrandImportRefusedError(
        "a Medusa gyűjtemény-listája kimerítette a limitet, a terv csonkolt halmazon döntene",
      );
    const gyujtemenyek = lista.rows.map(tervAlak);
    const sorok = (await this.links.all()).map((sor) => ({
      ourId: sor.brandId,
      medusaId: sor.medusaCollectionId,
    }));
    const elso = planBrandImport(brands, gyujtemenyek, sorok);
    const jeloltek = handleContentCandidates(elso);
    if (!readContent || !jeloltek.length) return elso;
    return planBrandImport(
      brands,
      gyujtemenyek,
      sorok,
      await readContent(jeloltek),
    );
  }

  /**
   * A TELJES BETOLTES, EGY MENETBEN.
   *
   * AZ UTKOZO MARKA KIMARAD, es semmi mas nem epul ra -- ellentetben a
   * kategoria-fával, ahol egy utkozo szulo a gyerekeit is blokkolja. A markak
   * kozott nincs ilyen fuggoseg, tehat egy utkozes pontosan egy markat visz el.
   */
  async run(
    client: MedusaAdminClient,
    brands: readonly OurBrand[],
    now: Date,
    readContent?: HandleContentReader,
  ): Promise<BrandImportReport> {
    const terv = await this.plan(client, brands, readContent);

    const report: BrandImportReport = {
      created: 0,
      linkedOnly: 0,
      relinked: 0,
      skipped: terv.skip.length,
      skippedArchived: terv.skipArchived,
      conflicts: terv.conflict.map((c) => c.ourId),
      handleTaken: terv.handleTaken.map((h) => h.ourId),
      failures: [],
      verification: {
        carryingOurId: 0,
        mappingRowsHere: 0,
        expected: brands.length - terv.skipArchived.length,
      },
    };

    /**
     * A LEKEPEZETT, DE A MARKAOLDAL SZAMARA ELERHETETLEN GYUJTEMENYEK ATCIMKEZESE (K22). ELOSZOR a kulso azonosito ES a handle egyutt; ha
     * a Medusa ezt elutasitja (a frissito validator kulso azonosito mezoje nem mert), a handle EGYEDUL is eleg: a markaoldal masodik
     * keresese a handle. Ha az is elbukik, a marka hibasora marad, a tobbi folytatodik.
     */
    for (const teendo of terv.relabel) {
      try {
        await client.updateProductCollection(teendo.medusaId, {
          external_id: teendo.ourId,
          handle: teendo.handle,
        });
        report.relabeled = (report.relabeled ?? 0) + 1;
        continue;
      } catch (error) {
        // a kulso azonosito nelkul probaljuk: a handle onmagaban eleg; az ok az elso hibabol latszik
        report.relabelFirstError ??= hiba(
          teendo.ourId,
          "relabel",
          error,
        ).message;
      }
      try {
        await client.updateProductCollection(teendo.medusaId, {
          handle: teendo.handle,
        });
        report.relabeled = (report.relabeled ?? 0) + 1;
        report.relabeledHandleOnly = (report.relabeledHandleOnly ?? 0) + 1;
      } catch (error) {
        report.failures.push(hiba(teendo.ourId, "relabel", error));
      }
    }

    for (const par of terv.mapOnly) {
      try {
        await this.links.link(par.ourId, par.medusaId, now);
        report.linkedOnly += 1;
      } catch (error) {
        report.failures.push(hiba(par.ourId, "link", error));
      }
    }

    const elavult = new Set(terv.staleMapping);
    for (const teendo of terv.create) {
      /**
       * A LETREHOZAS ES A LEKEPEZES KET KULON LEPES, ES MARKANKENT KULON IS BUKHAT. Ha a letrehozas bukik, a marka nem kap sort
       * (nincs mit lekepezni). Ha a letrehozas sikerult, a lekepezes viszont nem, a gyujtemeny mar all a Medusan a mi kulso
       * azonositonkkal: a KOVETKEZO kor ezt `mapOnly`-kent latja, es osszekoti -- nem hoz letre masodikat.
       */
      let created: MedusaCollectionRow;
      try {
        created = await client.createProductCollection({
          title: teendo.title,
          handle: teendo.handle,
          external_id: teendo.ourId,
        });
      } catch (error) {
        report.failures.push(hiba(teendo.ourId, "create", error));
        continue;
      }
      /**
       * ELAVULT SORNAL `relink`, EGYEBKENT `link`. A kulonbseg nem kenyelmi: a
       * `link` szandekosan megtagadja a felulirast, es itt a terv MERTE, hogy a
       * regi azonosito nincs a Medusa gyujtemenyei kozott.
       */
      try {
        if (elavult.has(teendo.ourId)) {
          await this.links.relink(teendo.ourId, created.id, now);
          report.relinked += 1;
        } else {
          await this.links.link(teendo.ourId, created.id, now);
          report.created += 1;
        }
      } catch (error) {
        report.failures.push(
          hiba(
            teendo.ourId,
            elavult.has(teendo.ourId) ? "relink" : "link",
            error,
          ),
        );
      }
    }

    /**
     * A VISSZAOLVASAS UJABB LEKERDEZES, ES EZ SZANDEKOS: a futas ELEJEN lekert
     * lista a vegere elavult -- epp azokat nem tartalmazza, amiket mi hoztunk
     * letre.
     */
    const utana = await client.listProductCollections();
    const sajatAzonositok = new Set(
      brands
        .filter((brand) => !terv.skipArchived.includes(brand.id))
        .map((brand) => brand.id),
    );
    report.verification.carryingOurId = utana.rows.filter(
      (sor) => sor.external_id && sajatAzonositok.has(sor.external_id),
    ).length;
    report.verification.mappingRowsHere = (await this.links.all()).filter(
      (sor) => sajatAzonositok.has(sor.brandId),
    ).length;

    return report;
  }
}

const FAILURE_MESSAGE_MAX = 160;

function hiba(
  ourId: string,
  phase: BrandImportFailure["phase"],
  error: unknown,
): BrandImportFailure {
  const text = error instanceof Error ? error.message : String(error);
  return {
    ourId,
    phase,
    message: text.replace(/\s+/g, " ").trim().slice(0, FAILURE_MESSAGE_MAX),
  };
}

function tervAlak(sor: MedusaCollectionRow) {
  return { id: sor.id, handle: sor.handle, externalId: sor.external_id };
}
