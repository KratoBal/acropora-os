import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  packageCompositionVerdict,
  type PackageCompositionFacts,
} from "./package-composition-rules.js";
import {
  PackageRuleConflict,
  type ProductRepository,
} from "./product.repository.js";
import { ProductService } from "./product.service.js";

/*
  A CSOMAG ÖSSZETÉTELÉNEK SZABÁLYA (kártya 808dbbbe). MI PIROSÍT: ha csomag lehetne csomagban (bármelyik irányból), saját maga összetevője, inaktív vagy nem létező elem; ha saját készletű termék
  csomaggá válhatna; ha egy MÁR csomag terméket a régi (nulla kellene, de maradt) készletsora nem engedne javítani; ha a csomag-jelölés törlése tiltott lenne; ha a UNAS-gazdájú termékre írni lehetne;
  ha a kétszer szereplő elem átmenne.
*/
const component = (
  over: Partial<PackageCompositionFacts["components"][number]> = {},
) => ({
  variantId: "v1",
  productId: "other",
  sku: "SKU-1",
  isActive: true,
  productIsPackage: false,
  ...over,
});

const facts = (
  over: Partial<PackageCompositionFacts> = {},
): PackageCompositionFacts => ({
  productId: "package",
  isPackage: false,
  hasNonZeroStock: false,
  usedInPackages: 0,
  components: [component()],
  ...over,
});

const code = (
  value: PackageCompositionFacts,
  requested: string[] = ["v1"],
): string => {
  const verdict = packageCompositionVerdict(value, requested);
  return verdict.allowed ? "ok" : verdict.code;
};

describe("packageCompositionVerdict", () => {
  it("allows one level of active components of other products", () => {
    assert.equal(code(facts()), "ok");
  });

  it("refuses every way of nesting, itself, and what is gone or inactive", () => {
    assert.equal(code(facts({ usedInPackages: 1 })), "USED_AS_COMPONENT");
    assert.equal(
      code(facts({ components: [component({ productIsPackage: true })] })),
      "NESTED",
    );
    assert.equal(
      code(facts({ components: [component({ productId: "package" })] })),
      "SELF",
    );
    assert.equal(
      code(facts({ components: [component({ isActive: false })] })),
      "COMPONENT_INACTIVE",
    );
    assert.equal(code(facts(), ["v1", "gone"]), "COMPONENT_NOT_FOUND");
  });

  it("refuses to turn a product with its own stock into a package, but not to edit one that already is", () => {
    assert.equal(code(facts({ hasNonZeroStock: true })), "HAS_STOCK");
    assert.equal(code(facts({ hasNonZeroStock: true, isPackage: true })), "ok");
  });

  it("always allows the empty list", () => {
    assert.equal(
      code(facts({ usedInPackages: 1, hasNonZeroStock: true }), []),
      "ok",
    );
  });
});

describe("ProductService.setPackageComponents", () => {
  const service = (
    catalogAuthority: string | null,
    save: () => Promise<unknown> = async () => ({ id: "package" }),
  ) => {
    const calls: unknown[] = [];
    const repository = {
      findById: async () => ({ id: "package", catalogAuthority }),
      setPackageComponents: async (...args: unknown[]) => {
        calls.push(args);
        return save();
      },
    } as unknown as ProductRepository;
    return { calls, service: new ProductService(repository, {}) };
  };
  const two = [
    { variantId: "v1", quantity: 2 },
    { variantId: "v2", quantity: 1 },
  ];

  it("writes an Acropora-mastered product's list, with the actor", async () => {
    const t = service("ACROPORA");
    await t.service.setPackageComponents("package", two, "user-1");
    assert.deepEqual(t.calls, [["package", two, "user-1"]]);
  });

  it("refuses a UNAS-mastered or unresolved product and a doubled component, without writing", async () => {
    for (const [authority, list, message] of [
      ["UNAS", two, /PRODUCT_MANAGED_BY_UNAS/],
      [null, two, /PRODUCT_CATALOG_AUTHORITY_UNRESOLVED/],
      ["ACROPORA", [two[0]!, two[0]!], /kétszer/],
    ] as const) {
      const t = service(authority);
      await assert.rejects(
        t.service.setPackageComponents("package", list),
        message,
      );
      assert.equal(t.calls.length, 0);
    }
  });

  it("answers a refused rule with 409 and its sentence", async () => {
    const t = service("ACROPORA", async () => {
      throw new PackageRuleConflict("NESTED", "A(z) X maga is csomag.");
    });
    await assert.rejects(
      t.service.setPackageComponents("package", two),
      (error: { status?: number; response?: { code?: string } }) =>
        error.status === 409 &&
        error.response?.code === "PRODUCT_PACKAGE_NESTED",
    );
  });
});
