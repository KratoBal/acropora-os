import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, prisma, Repository, type Supplier } from "@acropora/database";
import type {
  SupplierListResponse,
  SupplierSummary,
  WorksheetDepartmentListResponse,
  WorksheetDepartmentSummary,
} from "@acropora/types";

import {
  rowIsScopeOwner,
  scopeOwnWhereForAndBranch,
  type PartnerScope,
} from "../auth/partner-scope.util.js";
import { listOrderBy } from "../common/list-sort.js";
import { generateCode } from "../common/code-generator.util.js";
import {
  retryOnTakenCode,
  withUniqueCode,
} from "../common/unique-code.util.js";
import type {
  CreateWorksheetDepartmentDto,
  UpdateWorksheetDepartmentDto,
} from "../worksheets/dto/worksheet.dto.js";
import { partnerCodeChange } from "./partner-code-change.js";
import { SUPPLIER_LIST_SORT } from "./supplier-list-sort.js";
import {
  assertPartnerCodeNeverNumbered,
  assertPartnerCodeUnlocked,
} from "./partner-code-numbers.js";
import type { PartnerReferenceCounts } from "./partner-deletion.js";
import type {
  CreateSupplierDto,
  SupplierListQueryDto,
  UpdateSupplierDto,
} from "./dto/supplier.dto.js";

function toSummary(supplier: Supplier): SupplierSummary {
  return {
    id: supplier.id,
    code: supplier.code,
    name: supplier.name,
    isSupplier: supplier.isSupplier,
    isService: supplier.isService,
    worksheetPartnerCode: supplier.worksheetPartnerCode ?? undefined,
    taxNumber: supplier.taxNumber ?? undefined,
    country: supplier.country,
    email: supplier.email ?? undefined,
    phone: supplier.phone ?? undefined,
    websiteUrl: supplier.websiteUrl ?? undefined,
    paymentDueDays: supplier.paymentDueDays ?? undefined,
    iban: supplier.iban ?? undefined,
    swiftCode: supplier.swiftCode ?? undefined,
    bankAccountNumber: supplier.bankAccountNumber ?? undefined,
    contactPersonName: supplier.contactPersonName ?? undefined,
    contactPersonPhone: supplier.contactPersonPhone ?? undefined,
    contactPersonEmail: supplier.contactPersonEmail ?? undefined,
    postalCode: supplier.postalCode ?? undefined,
    city: supplier.city ?? undefined,
    addressLine1: supplier.addressLine1 ?? undefined,
    addressLine2: supplier.addressLine2 ?? undefined,
    isActive: supplier.isActive,
    createdAt: supplier.createdAt.toISOString(),
    updatedAt: supplier.updatedAt.toISOString(),
  };
}

/**
 * The code has to be free on BOTH sides, and the reason is the mirror: the
 * partner's code is copied onto its customer row, where the same column is
 * already unique. Checking only the partner table would let a save pass
 * validation and then fail at the database with a message naming a constraint
 * instead of a company.
 *
 * The error names the holder on purpose. "Ez a kód foglalt" sends the person
 * hunting through a list; naming it ends the question.
 */
export async function assertPartnerCodeFree(
  tx: Prisma.TransactionClient,
  code: string,
  supplierId: string | null,
) {
  const partner = await tx.supplier.findFirst({
    where: {
      worksheetPartnerCode: code,
      ...(supplierId ? { NOT: { id: supplierId } } : {}),
    },
    select: { name: true },
  });
  if (partner) throw new Error(`PARTNER_CODE_TAKEN:${partner.name}`);

  const customer = await tx.customer.findFirst({
    where: {
      worksheetPartnerCode: code,
      ...(supplierId ? { partner: { isNot: { id: supplierId } } } : {}),
    },
    select: { displayName: true },
  });
  if (customer) throw new Error(`PARTNER_CODE_TAKEN:${customer.displayName}`);
}

/**
 * The same question asked from the CUSTOMER side, for the endpoint that writes
 * the code straight onto a customer row (`PUT customers/:id/partner-code`).
 *
 * It is a separate function rather than a parameter on the one above, because
 * what has to be EXCLUDED is different, not just named differently. There the
 * row being saved is a supplier; here it is a customer, and the supplier that
 * may legitimately carry the same code is the one whose mirror this customer IS
 * (`Supplier.customerId`), not one identified by id.
 *
 * WHY THE COMPARISON IS IN JAVASCRIPT AND NOT IN THE `where`: the case this
 * exists for is a supplier with `customerId = null`, and a negated filter on a
 * nullable column is exactly where SQL's three-valued logic quietly drops rows
 * -- `NOT (customerId = 'x')` is NULL, not true, when the column is NULL. Both
 * columns are unique, so each lookup returns at most one row; comparing that row
 * costs nothing and does not depend on how a negation is translated.
 *
 * THE ERROR NAMES THE HOLDER **AND THE SIDE**, and the side is not decoration.
 * The failure this whole check exists to prevent is a message that points at
 * the wrong field: today a collision here surfaces later, on the supplier's
 * next save, naming a CUSTOMER for a code the supplier has held all along. An
 * error that says only "taken by X" would reproduce that confusion one step
 * earlier -- the person would go looking for X on the wrong screen.
 */
export async function assertPartnerCodeFreeForCustomer(
  tx: Prisma.TransactionClient,
  code: string,
  customerId: string,
) {
  const customer = await tx.customer.findFirst({
    where: { worksheetPartnerCode: code },
    select: { id: true, displayName: true },
  });
  if (customer && customer.id !== customerId)
    throw new Error(`PARTNER_CODE_TAKEN_BY_CUSTOMER:${customer.displayName}`);

  const partner = await tx.supplier.findFirst({
    where: { worksheetPartnerCode: code },
    select: { name: true, customerId: true },
  });
  // The `customerId` comparison only spares a MIRROR row, and the one caller
  // refuses mirror rows before it ever gets here. It stays because this
  // function answers "is the code free for this customer", and a second caller
  // writing a mirror's code (`syncWorksheetMirror` is the obvious candidate)
  // would need exactly this exclusion to be correct.
  if (partner && partner.customerId !== customerId)
    throw new Error(`PARTNER_CODE_TAKEN_BY_SUPPLIER:${partner.name}`);
}

/**
 * A PARTNER ADÓSZÁMA A VEVŐ-TÜKÖRBE (Balázs, 2026-11-04 11:43 UTC: az állatkert
 * minden számlája adószám nélkül ment ki; kártya aaf4f09d). A karbantartási és a
 * TIG-számla a tükör sorából olvassa a vevőt, a tükör pedig eddig csak a nevet, a
 * határidőt és az e-mailt kapta. Belföldi (HU) partnernél a magyar adószám mezőbe,
 * külföldinél a közösségi adószámba megy, mert a számla a kettőt külön mezőben
 * küldi (`<adoszam>` és `<adoszamEU>`).
 *
 * ÜRES PARTNER-ADÓSZÁM NEM TÖRÖL: a tükör egy korábbi, kézzel beírt értékét nem
 * nullázzuk egy üres mezővel; az adószám eltávolítása a partneren tehát nem jut át
 * (ritka, és a hiánya veszélyesebb, mint a maradása).
 *
 * ÜRES ORSZÁG (barracuda, #2157 és #2159 review): az ország nélküli partner adószámát
 * az alakja dönti el. Külföldi országkóddal kezdődő érték (`DE123456789`) közösségi
 * adószám. A `HU` előtagú érték (`HU12345678`) egyik mezőbe SEM megy: a magyar
 * `<adoszam>` mezőbe nem való, közösségiként pedig a számla EU-vevőnek küldené a magyar
 * céget, és a kapu sem állna meg; így a kapu megáll, és a kezelő a helyes alakot írja
 * be. Minden más belföldinek számít.
 */
export function mirroredTaxNumber(supplier: {
  taxNumber?: string | null;
  country?: string | null;
}): { taxNumber?: string; euTaxNumber?: string } {
  const value = supplier.taxNumber?.trim();
  if (!value) return {};
  const country = supplier.country?.trim().toUpperCase();
  if (!country) {
    if (/^HU/i.test(value)) return {};
    return /^[A-Z]{2}/i.test(value)
      ? { euTaxNumber: value }
      : { taxNumber: value };
  }
  return country === "HU" ? { taxNumber: value } : { euTaxNumber: value };
}

/**
 * A PARTNER CÍME A TÜKÖRBEN (acrobot, #2164 review: az állatkert számlája cím nélkül nem állhat meg). A partner képernyőn
 * az egyetlen cím a tükör SZÁMLÁZÁSI címe lesz, minden mentésnél, ugyanúgy, mint az adószám. A cím csak akkor megy át,
 * ha teljes (irányítószám, város és utca: a vevő-cím sora ezeket kéri); egy részleges vagy üres partner-cím NEM
 * törli a tükörét és nem is ír félkész sort. Az ország üresen HU.
 */
export function mirroredBillingAddress(supplier: {
  country?: string | null;
  postalCode?: string | null;
  city?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
}): {
  country: string;
  postalCode: string;
  city: string;
  line1: string;
  line2: string | null;
} | null {
  const postalCode = supplier.postalCode?.trim();
  const city = supplier.city?.trim();
  const line1 = supplier.addressLine1?.trim();
  if (!postalCode || !city || !line1) return null;
  return {
    country: supplier.country?.trim().toUpperCase() || "HU",
    postalCode,
    city,
    line1,
    line2: supplier.addressLine2?.trim() || null,
  };
}

/**
 * A worksheet belongs to a customer in three places -- the sheet, the unit and
 * the abbreviation the close path requires -- so a service partner is given a
 * customer row of its own to carry them. The row is the partner's, not a buyer's: it is created
 * here rather than typed in, so a partner is still recorded once, by hand, in
 * one place, and the customer list leaves these rows out.
 *
 * Kept in step on every save, because the name and the code are what a
 * colleague reads on the worksheet: a partner renamed on the partner screen and
 * left alone here would put the old name on every sheet written afterwards.
 */
export async function syncWorksheetMirror(
  tx: Prisma.TransactionClient,
  supplier: {
    id: string;
    name: string;
    isService: boolean;
    customerId: string | null;
    worksheetPartnerCode?: string | null;
    paymentDueDays?: number | null;
    email?: string | null;
    taxNumber?: string | null;
    country?: string | null;
    postalCode?: string | null;
    city?: string | null;
    addressLine1?: string | null;
    addressLine2?: string | null;
  },
  /**
   * `register`: a partner EGYSZERI ÁTVEZETÉSE a törzsbe (partnertörzs): a nem szerviz-partnernek is készül vevő-sor (a
   * szerepek jelölésként rajta, a `Supplier` kötésből származtatva). Az átvezetésen kívül SOHA nem igaz.
   */
  options: { register?: boolean } = {},
) {
  if (!supplier.isService && !options.register && !supplier.customerId) {
    // No customer row yet, and this is neither a service partner nor the one-off register migration: nothing to create.
    return supplier.customerId;
  }
  // A partner that HAS a customer row keeps it in step whatever its service flag (barracuda, #2185 review): un-ticking "Szerviz"
  // does not drop the row (worksheets may point at it, `onDelete: Restrict`), and a row made by the register migration for a
  // supplier-only partner is edited on the partner screen, so the partner's save has to reach it. Only CREATING a row needs the
  // service flag or the register option.
  // The code travels with the name: the worksheet number is built from the
  // customer row's copy, so a code left behind here would number new sheets
  // after the partner's old abbreviation.
  const carried = {
    displayName: supplier.name,
    companyName: supplier.name,
    worksheetPartnerCode: supplier.worksheetPartnerCode ?? null,
    // The invoice is written to this row, so the term set on the partner
    // screen has to reach it.
    paymentDueDays: supplier.paymentDueDays ?? null,
    // Balázs, 2026-10-26: one record, two addresses. The partner screen has ONE e-mail field and it is the
    // partner's billing address, so it travels to the record the invoice is written to, on every save.
    billingEmail: supplier.email?.trim() || null,
    ...mirroredTaxNumber(supplier),
  };
  const address = mirroredBillingAddress(supplier);
  if (supplier.customerId) {
    await tx.customer.update({
      where: { id: supplier.customerId },
      data: carried,
    });
    if (address) {
      // the mirror's one billing address is rewritten in place; a mirror without one is given it
      const billing = await tx.customerAddress.findFirst({
        where: { customerId: supplier.customerId, type: "BILLING" },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      if (billing)
        await tx.customerAddress.update({
          where: { id: billing.id },
          data: address,
        });
      else
        await tx.customerAddress.create({
          data: {
            ...address,
            type: "BILLING",
            customerId: supplier.customerId,
            isDefault:
              (await tx.customerAddress.count({
                where: { customerId: supplier.customerId },
              })) === 0,
          },
        });
    }
    return supplier.customerId;
  }
  const mirror = await tx.customer.create({
    data: {
      // `PARTNER`, not `VEVO`: this row will turn up on an invoice or in an
      // export one day, in front of somebody who never heard of mirrors, and
      // the number is the one field that travels everywhere the row goes. It
      // costs a word here and saves that person the question.
      customerNumber: generateCode("PARTNER"),
      type: "COMPANY",
      ...carried,
      ...(address
        ? {
            addresses: {
              create: [{ ...address, type: "BILLING", isDefault: true }],
            },
          }
        : {}),
    },
    select: { id: true },
  });
  await tx.supplier.update({
    where: { id: supplier.id },
    data: { customerId: mirror.id },
  });
  return mirror.id;
}

@Injectable()
export class SuppliersRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async list(
    query: SupplierListQueryDto,
    scope: PartnerScope,
  ): Promise<SupplierListResponse> {
    const userWhere: Prisma.SupplierWhereInput = {
      // A törölt partner kikerül a listából, a "Mind" szűrő alól is: az a
      // szűrő az aktív és az inaktív között választ, a törölt viszont nem
      // ezen a tengelyen van. A neve továbbra is látszik a régi
      // bejegyzéseken, ahol hivatkoznak rá.
      deletedAt: null,
      ...(query.status === "ALL"
        ? {}
        : { isActive: query.status === "ACTIVE" }),
      ...(query.kind === "SUPPLIER" ? { isSupplier: true } : {}),
      ...(query.kind === "SERVICE" ? { isService: true } : {}),
      ...(query.countryScope === "DOMESTIC"
        ? { country: { equals: "HU", mode: "insensitive" } }
        : query.countryScope === "EU"
          ? {
              NOT: [
                { country: { equals: "HU", mode: "insensitive" } },
                { country: "" },
              ],
            }
          : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { code: { contains: query.search, mode: "insensitive" } },
              { taxNumber: { contains: query.search, mode: "insensitive" } },
              {
                contactPersonName: {
                  contains: query.search,
                  mode: "insensitive",
                },
              },
              { city: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    // A JOGOSULTSAGI SZURO `AND` AGKENT, SOHA NEM KULCSKENT -- a fenti objektum
    // felhasznaloi szurot spreadel es felso szintu `OR`-t is tartalmaz.
    const where: Prisma.SupplierWhereInput = {
      AND: [scopeOwnWhereForAndBranch(scope, "supplier"), userWhere],
    };
    const [suppliers, totalItems] = await Promise.all([
      prisma.supplier.findMany({
        where,
        orderBy: listOrderBy(SUPPLIER_LIST_SORT, query.sort, query.direction),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.supplier.count({ where }),
    ]);
    return {
      items: suppliers.map(toSummary),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  /**
   * A partner alegységei. Az alegység a munkalapon a szám első tagját adja,
   * és a sémában a VEVŐHÖZ tartozik -- egy szerviz partner alegységei tehát a
   * tükör-során lógnak.
   *
   * A tükör azonosítója NEM kerül ki a kliensnek: a partner belső részlete, és
   * ha a felület ismerné, akkor előbb-utóbb használná is olyasmire, amiről itt
   * senki nem tud. A partner azonosítójával kérdez, a feloldás itt történik.
   *
   * Tükör nélküli partnernek üres a listája, nem hibás. Egy tisztán beszállító
   * partnernek nincs és nem is lehet alegysége, és ez nem hibaállapot.
   */
  async units(
    supplierId: string,
    scope: PartnerScope,
  ): Promise<WorksheetDepartmentListResponse> {
    // AZ UTVONALBAN ALLO PARTNER EGYEZZEN A KEROEVEL. Itt nincs betoltott sor,
    // amin ellenorizni lehetne: maga az utvonal-parameter a tulajdonos.
    if (!rowIsScopeOwner({ id: supplierId }, scope, "supplier")) {
      return { items: [] };
    }
    const supplier = await prisma.supplier.findUnique({
      where: { id: supplierId },
      select: { customerId: true },
    });
    if (!supplier) return { items: [] };
    // A PARTNER NINCS VEVO-SORHOZ KOTVE (kartya 227a2137): a helyszinei nem erhetok el, es ez
    // irodai javitas, nem "meg nincs helyszin". Kimondhato, mert a hatokor fent mar lefedte a
    // partnert; a hatokoron kivuli partner tovabbra is csupasz ures lista.
    if (!supplier.customerId)
      return { items: [], reason: "SUPPLIER_NOT_LINKED" };
    // LAPOSAN jon vissza, a fat a hivo epiti fel a parentId mezobol. Egy
    // rekurziv lekerdezes itt tobbet vinne, mint amennyit er: egy partner
    // helyszinei elférnek egy koteg­ben, es igy egy uj szint nem valtoztat
    // vegpontot.
    const items = await prisma.worksheetDepartment.findMany({
      where: { customerId: supplier.customerId },
      select: {
        id: true,
        parentId: true,
        code: true,
        name: true,
        isActive: true,
      },
      orderBy: [{ parentId: "asc" }, { code: "asc" }],
    });
    return { items };
  }

  /**
   * Új alegység a partnerhez. A tükör hiánya itt NEM üres válasz, hanem
   * elutasítás: aki alegységet visz fel, azt várja, hogy az meg is maradjon,
   * és egy csendben elnyelt mentés rosszabb, mint egy mondat arról, mi
   * hiányzik.
   */
  async createUnit(
    supplierId: string,
    input: CreateWorksheetDepartmentDto,
  ): Promise<WorksheetDepartmentSummary | null> {
    const supplier = await prisma.supplier.findUnique({
      where: { id: supplierId },
      select: { customerId: true },
    });
    if (!supplier?.customerId) return null;

    /**
     * A SZULO UGYANAHHOZ A PARTNERHEZ TARTOZZON.
     *
     * Enelkul egy letezo, de MASIK partnerhez tartozo azonosito atmenne: az
     * idegen kulcs csak azt nezi, hogy a sor letezik-e, a tulajdonost nem. Az
     * igy keletkezo helyszin a masik partner faja alatt fugne, es a
     * munkalapszamot vinne rossz helyre -- csendben, mert a felulet a sajat
     * fajat mutatja, es abban nem is latszana.
     *
     * A "nem talaltam" es a "masé" ugyanaz a valasz: mindketto ismeretlen
     * szulo a hivo szemszogebol, es a kulonbseg kimondasa mas partner adatarol
     * arulna el valamit.
     */
    const parentId = input.parentId?.trim() || null;
    if (parentId) {
      const parent = await prisma.worksheetDepartment.findFirst({
        where: { id: parentId, customerId: supplier.customerId },
        select: { id: true },
      });
      if (!parent) throw new Error("WORKSHEET_DEPARTMENT_PARENT_NOT_FOUND");
    }

    return prisma.worksheetDepartment.create({
      data: {
        customerId: supplier.customerId,
        parentId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
      },
      select: {
        id: true,
        parentId: true,
        code: true,
        name: true,
        isActive: true,
      },
    });
  }

  /**
   * Egy MEGLEVO alegyseg neve es aktiv jelolese.
   *
   * A KOD ES A SZULO NEM SZEREPEL, es ez a tulajdonos dontese (Balazs,
   * 2026-09-02 20:29): "csak a nevet lehessen atirni menjen az archivalassal".
   *
   * A HATOKOR-ELLENORZES UGYANAZ, MINT A FELVITELNEL, es ugyanabbol az okbol:
   * az idegen kulcs csak azt nezi, hogy a sor letezik-e, a tulajdonost nem. Egy
   * MASIK partner helyszinet atnevezni innen csendben menne, es a hivo a sajat
   * fajat latva eszre sem venne. A "nincs ilyen" es a "mase" ezert UGYANAZ a
   * valasz (`null`): a kulonbseg kimondasa mas partner adatarol arulna el
   * valamit.
   */
  async updateUnit(
    supplierId: string,
    unitId: string,
    input: UpdateWorksheetDepartmentDto,
  ): Promise<WorksheetDepartmentSummary | null> {
    const supplier = await prisma.supplier.findUnique({
      where: { id: supplierId },
      select: { customerId: true },
    });
    if (!supplier?.customerId) return null;

    const unit = await prisma.worksheetDepartment.findFirst({
      where: { id: unitId, customerId: supplier.customerId },
      select: { id: true },
    });
    if (!unit) return null;

    /**
     * CSAK AZ ADOTT MEZOK MENNEK AT. Egy `data: input` alaku hivas azt is
     * atengedne, amit a DTO egyszer majd felvesz -- itt viszont a KIHAGYAS a
     * dontes tartalma, nem a mellekhatasa.
     */
    return prisma.worksheetDepartment.update({
      where: { id: unit.id },
      data: {
        ...(input.name === undefined ? {} : { name: input.name.trim() }),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
      },
      select: {
        id: true,
        parentId: true,
        code: true,
        name: true,
        isActive: true,
      },
    });
  }

  /**
   * Leszámolja, mi hivatkozik a partnerre, és mi tartozik hozzá.
   *
   * A tükör vevő-soron át futó hivatkozások ugyanennek a partnernek szólnak:
   * a munkalapjai, az alegységei és a vevőként kiállított számlái mind ott
   * ülnek. Ezért a számolás két helyről gyűjt, de EGY partnerről beszél.
   *
   * Minden fajta külön számol, mert a felhasználónak meg kell tudni mondani,
   * MI tartja vissza a törlést - egy "van rá hivatkozás" válasszal nem tud
   * mit kezdeni.
   */
  async referenceCounts(id: string): Promise<PartnerReferenceCounts> {
    const supplier = await this.database.supplier.findUnique({
      where: { id },
      select: { customerId: true },
    });
    if (!supplier) return {};

    const forSupplier = { supplierId: id };
    const mirrorId = supplier.customerId;
    const forMirror = mirrorId ? { customerId: mirrorId } : null;
    const zero = async () => 0;

    const [
      supplierProducts,
      priceLists,
      priceMatches,
      preferredByExtensions,
      purchaseOrders,
      purchaseInvoices,
      supplierInvoices,
      supplierAssets,
      mirrorAddresses,
      salesOrders,
      projects,
      serviceJobs,
      aquariums,
      customerInvoices,
      customerAssets,
      worksheetDepartments,
      worksheets,
      documents,
    ] = await Promise.all([
      this.database.supplierProduct.count({ where: forSupplier }),
      this.database.supplierPriceList.count({ where: forSupplier }),
      this.database.supplierPriceMatch.count({ where: forSupplier }),
      this.database.productExtension.count({
        where: { preferredSupplierId: id },
      }),
      this.database.purchaseOrder.count({ where: forSupplier }),
      this.database.purchaseInvoice.count({ where: forSupplier }),
      this.database.invoice.count({ where: forSupplier }),
      this.database.asset.count({ where: forSupplier }),
      forMirror
        ? this.database.customerAddress.count({ where: forMirror })
        : zero(),
      forMirror ? this.database.salesOrder.count({ where: forMirror }) : zero(),
      forMirror ? this.database.project.count({ where: forMirror }) : zero(),
      forMirror ? this.database.serviceJob.count({ where: forMirror }) : zero(),
      forMirror ? this.database.aquarium.count({ where: forMirror }) : zero(),
      forMirror ? this.database.invoice.count({ where: forMirror }) : zero(),
      forMirror ? this.database.asset.count({ where: forMirror }) : zero(),
      forMirror
        ? this.database.worksheetDepartment.count({ where: forMirror })
        : zero(),
      forMirror ? this.database.worksheet.count({ where: forMirror }) : zero(),
      // the shared store's documents: a link has no foreign key to its owner, so only this count knows about them (the supplier profile's, and the mirror row's)
      this.database.documentLink.count({
        where: {
          OR: [
            { ownerType: "SUPPLIER", ownerId: id },
            ...(mirrorId
              ? [{ ownerType: "PARTNER" as const, ownerId: mirrorId }]
              : []),
          ],
        },
      }),
    ]);

    return {
      supplierProducts,
      priceLists,
      priceMatches,
      preferredByExtensions,
      purchaseOrders,
      purchaseInvoices,
      supplierInvoices,
      supplierAssets,
      mirrorAddresses,
      salesOrders,
      projects,
      serviceJobs,
      aquariums,
      customerInvoices,
      customerAssets,
      worksheetDepartments,
      worksheets,
      documents,
    };
  }

  /**
   * Fizikai törlés, a tükör vevő-sorral együtt.
   *
   * A sorrend kötött, és nem stílus: a partner sora mutat a tükörre
   * (`onDelete: Restrict`), tehát amíg a partner megvan, a vevő-sor nem
   * törölhető. Egy tranzakcióban megy, mert egy félig lefutott törlés árva
   * tükör-sort hagyna a Vevők képernyőn, amit senki nem tudna hova tenni.
   */
  async remove(id: string): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({
        where: { id },
        select: { customerId: true },
      });
      if (!supplier) return;

      await tx.supplier.delete({ where: { id } });
      if (supplier.customerId)
        await tx.customer.delete({ where: { id: supplier.customerId } });
    });
  }

  /**
   * A sor marad, törölt jelöléssel.
   *
   * A tükör vevő-sorhoz NEM nyúlunk: a régi munkalapok azon keresztül tartják
   * a partner nevét, és ha azt elvennénk, a lapokon üresen maradna a hely -
   * pontosan az, amit a törölt jelölés elkerülni hivatott.
   */
  async markDeleted(id: string): Promise<void> {
    await this.database.supplier.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  }

  /**
   * A KOTELEZO `scope` NEM KENYELMETLENSEG, HANEM A MECHANIZMUS MAGA. Ha
   * elhagyhato lenne, egy elfelejtett hivasi hely CSENDBEN szuretlen maradna --
   * es egy elem-lekeresnel az idegen adat EGYETLEN hivasra megy ki, amit senki
   * nem vesz eszre, amig valaki ki nem probalja. A kotelezo parameterrel a
   * FORDITO sorolja fel az osszes hivasi helyet.
   *
   * Az ellenorzes a BETOLTOTT soron all, nem a `where`-ben, es ez szandekos: igy
   * egy helyen latszik, mit engedunk at. A nem egyezo sor `null`, tehat a hivo
   * 404-et ad -- NEM 403-at, mert a 403 elarulna, hogy a sor letezik.
   */
  async detail(
    id: string,
    scope: PartnerScope,
  ): Promise<SupplierSummary | null> {
    const supplier = await prisma.supplier.findUnique({ where: { id } });
    if (!supplier) return null;
    if (!rowIsScopeOwner(supplier, scope, "supplier")) return null;
    return toSummary(supplier);
  }

  /**
   * LETEZES-ELLENORZES IRASI UT ELOTT, HATOKOR NELKUL -- es a kulonbseg
   * szandekos. Az irasi vegpontok PARTNERS_MANAGE jog alatt allnak, amit
   * partner-oldali felhasznalo nem kap meg; a szukites ott nem ad tobb vedelmet,
   * viszont OSSZEMOSNA ket kerdest: "latja-e ezt a sort" es "letezik-e ez a sor".
   */
  async exists(id: string): Promise<boolean> {
    const row = await prisma.supplier.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * A SZALLITO LETREHOZASA KET KODOT AD KI EGY TRANZAKCIOBAN, es a tranzakcio
   * BARMELYIKEN elbukhat: a szallito sajat kodjan, es a tukor vevo-sor szaman,
   * amit a `syncWorksheetMirror` allit elo idelent.
   *
   * Ezert szerepel mind a ketto a listan. Ujraprobalaskor MINDKETTO ujra
   * keletkezik -- a szallitoe a burkolattol, a tukore a segedfuggvenyen belul --,
   * tehat ket fuggetlen ujrahuzas tortenik, nem ugyanaz a kiserlet megismetelve.
   */
  create(input: CreateSupplierDto, actorId: string): Promise<SupplierSummary> {
    return withUniqueCode(
      { prefix: "SZALL", field: ["code", "customerNumber"] },
      (code) =>
        prisma.$transaction(
          async (tx) => {
            if (input.worksheetPartnerCode) {
              await assertPartnerCodeFree(tx, input.worksheetPartnerCode, null);
              await assertPartnerCodeNeverNumbered(
                tx,
                input.worksheetPartnerCode,
              );
            }
            const supplier = await tx.supplier.create({
              data: {
                code,
                name: input.name.trim(),
                // Omitted stays omitted, so the column default decides. Writing
                // `?? true` here would look equivalent and would not be: it would
                // move the decision out of the schema and into every caller.
                isSupplier: input.isSupplier,
                isService: input.isService,
                worksheetPartnerCode: input.worksheetPartnerCode,
                taxNumber: input.taxNumber?.trim() || undefined,
                country: (input.country ?? "HU").trim().toUpperCase(),
                email: input.email?.trim() || undefined,
                phone: input.phone?.trim() || undefined,
                websiteUrl: input.websiteUrl?.trim() || undefined,
                paymentDueDays: input.paymentDueDays,
                iban: input.iban?.trim() || undefined,
                swiftCode: input.swiftCode?.trim() || undefined,
                bankAccountNumber: input.bankAccountNumber?.trim() || undefined,
                contactPersonName: input.contactPersonName?.trim() || undefined,
                contactPersonPhone:
                  input.contactPersonPhone?.trim() || undefined,
                contactPersonEmail:
                  input.contactPersonEmail?.trim() || undefined,
                postalCode: input.postalCode?.trim() || undefined,
                city: input.city?.trim() || undefined,
                addressLine1: input.addressLine1?.trim() || undefined,
                addressLine2: input.addressLine2?.trim() || undefined,
              },
            });
            await syncWorksheetMirror(tx, {
              id: supplier.id,
              name: supplier.name,
              isService: supplier.isService,
              customerId: supplier.customerId,
              worksheetPartnerCode: supplier.worksheetPartnerCode,
              paymentDueDays: supplier.paymentDueDays,
              email: supplier.email,
              taxNumber: supplier.taxNumber,
              country: supplier.country,
              postalCode: supplier.postalCode,
              city: supplier.city,
              addressLine1: supplier.addressLine1,
              addressLine2: supplier.addressLine2,
            });
            await tx.domainEvent.create({
              data: {
                id: randomUUID(),
                eventType: "supplier.created",
                aggregateType: "Supplier",
                aggregateId: supplier.id,
                actorUserId: actorId,
                payload: { code: supplier.code, name: supplier.name },
                occurredAt: new Date(),
                schemaVersion: 1,
              },
            });
            return toSummary(supplier);
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
    );
  }

  /**
   * A MODOSITAS IS KIADHAT EGY KODOT, es ez a leheto legkevesbe latszik rajta:
   * ha a partner MOST valik szervizesse, a `syncWorksheetMirror` idelent
   * letrehozza a tukor vevo-sort, es ahhoz vevoszamot huz. Ket ilyen mentes
   * ugyanabban a masodpercben ugyanazt a veget huzhatja.
   *
   * A BURKOLAT ITT NEM AD ATT KODOT, es ez a kulonbseg a `create`-hez kepest: a
   * vevoszamot a segedfuggveny huzza idelent, tehat elég az EGESZ tranzakciot
   * ujra lefuttatni, es a huzas magatol ujra megtortenik.
   *
   * ES AMI AZ UJRAFUTTATAST BIZTONSAGOSSA TESZI: az elbukott kiserlet semmit
   * nem hagy maga utan (a Postgres visszagorgeti), tehat a `expectedUpdatedAt`
   * ellenorzes a masodik kiserletben ugyanazt a sort talalja, ugyanazzal az
   * idobelyeggel. A STALE_UPDATE tehat nem az ujraprobalastol keletkezik.
   *
   * MENNYIT ER: keveset, es ezt jobb kimondani. A tukor-sor csak egy ritka
   * esemenynel keletkezik, es azon belul is 65 536-bol egy eset az utkozes. A
   * javitas azert kerult ide, mert a testver-eszkoz a masik ket helyhez ugyis
   * elkeszult, nem azert, mert onmagaban megerte volna.
   */
  update(
    id: string,
    input: UpdateSupplierDto,
    actorId: string,
  ): Promise<SupplierSummary> {
    return retryOnTakenCode({ field: "customerNumber" }, () =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.supplier.findUniqueOrThrow({
            where: { id },
          });
          if (input.worksheetPartnerCode)
            await assertPartnerCodeFree(tx, input.worksheetPartnerCode, id);
          // The order matters: what the code IS LEAVING is checked before what
          // it is arriving at. A partner trying to swap a spent code for a
          // fresh one should be told that the old one is locked, not that the
          // new one is fine.
          const change = partnerCodeChange(
            existing.worksheetPartnerCode,
            input.worksheetPartnerCode,
          );
          if (
            (change === "changed" || change === "cleared") &&
            existing.worksheetPartnerCode
          )
            await assertPartnerCodeUnlocked(tx, existing.worksheetPartnerCode);
          if (
            (change === "changed" || change === "set") &&
            input.worksheetPartnerCode
          )
            await assertPartnerCodeNeverNumbered(
              tx,
              input.worksheetPartnerCode,
            );
          const changed = await tx.supplier.updateMany({
            where: { id, updatedAt: new Date(input.expectedUpdatedAt) },
            data: {
              name: input.name?.trim(),
              isSupplier: input.isSupplier,
              isService: input.isService,
              worksheetPartnerCode: input.worksheetPartnerCode,
              taxNumber:
                input.taxNumber === null ? null : input.taxNumber?.trim(),
              country: input.country?.trim().toUpperCase(),
              email: input.email === null ? null : input.email?.trim(),
              phone: input.phone === null ? null : input.phone?.trim(),
              websiteUrl:
                input.websiteUrl === null ? null : input.websiteUrl?.trim(),
              paymentDueDays: input.paymentDueDays,
              iban: input.iban === null ? null : input.iban?.trim(),
              swiftCode:
                input.swiftCode === null ? null : input.swiftCode?.trim(),
              bankAccountNumber:
                input.bankAccountNumber === null
                  ? null
                  : input.bankAccountNumber?.trim(),
              contactPersonName:
                input.contactPersonName === null
                  ? null
                  : input.contactPersonName?.trim(),
              contactPersonPhone:
                input.contactPersonPhone === null
                  ? null
                  : input.contactPersonPhone?.trim(),
              contactPersonEmail:
                input.contactPersonEmail === null
                  ? null
                  : input.contactPersonEmail?.trim(),
              postalCode:
                input.postalCode === null ? null : input.postalCode?.trim(),
              city: input.city === null ? null : input.city?.trim(),
              addressLine1:
                input.addressLine1 === null ? null : input.addressLine1?.trim(),
              addressLine2:
                input.addressLine2 === null ? null : input.addressLine2?.trim(),
            },
          });
          if (changed.count !== 1) throw new Error("STALE_UPDATE");
          const saved = await tx.supplier.findUniqueOrThrow({
            where: { id },
            select: {
              id: true,
              name: true,
              isService: true,
              customerId: true,
              worksheetPartnerCode: true,
              paymentDueDays: true,
              email: true,
              taxNumber: true,
              country: true,
              postalCode: true,
              city: true,
              addressLine1: true,
              addressLine2: true,
            },
          });
          await syncWorksheetMirror(tx, saved);
          await tx.domainEvent.create({
            data: {
              id: randomUUID(),
              eventType: "supplier.updated",
              aggregateType: "Supplier",
              aggregateId: id,
              actorUserId: actorId,
              payload: {
                previousName: existing.name,
                name: input.name ?? existing.name,
              },
              occurredAt: new Date(),
              schemaVersion: 1,
            },
          });
          const supplier = await tx.supplier.findUniqueOrThrow({
            where: { id },
          });
          return toSummary(supplier);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }
}
