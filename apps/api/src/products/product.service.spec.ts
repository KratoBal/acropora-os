import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";

import { createAssetQrSvg } from "../service-assets/qr-svg.js";
import { productImageDocumentId } from "../integrations/medusa/product-image-storage-key.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";
import {
  StockRuleConflict,
  WebshopRuleConflict,
  VariantSaleConflict,
  type ProductRepository,
  type StoredProductImage,
  type UploadedProductImage,
  type VariantSale,
} from "./product.repository.js";
import { ProductService, uploadedImageUrl } from "./product.service.js";
import { WebshopSlugService } from "./slug/webshop-slug.service.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const FILE_ENV = { DOCUMENT_STORE_ROOT: "/var/docs" } as NodeJS.ProcessEnv;
const keyOf = (productId: string, url: string) => ({
  owner: "product" as const,
  ownerId: productId,
  documentId: productImageDocumentId(url),
});

/** The stored row of the uploaded JPEG on `productId`. */
function storedImage(productId: string): StoredProductImage {
  const url = uploadedImageUrl(JPEG);
  return {
    id: "img-1",
    url,
    storageKey: `products/${productId}/${productImageDocumentId(url)}`,
    fileName: "kek.jpg",
  };
}

function repositoryWith(
  product: {
    id: string;
    catalogAuthority: "UNAS" | "ACROPORA" | null;
    unasMirror?: { source: "UNAS" } | null;
  } | null,
  options: { rowStillThere?: boolean; refuseStock?: boolean } = {},
) {
  const refuseStock = options.refuseStock === true;
  const calls: string[] = [];
  const inputs: unknown[] = [];
  return {
    calls,
    inputs,
    repository: {
      create: async (input: unknown) => {
        calls.push("create");
        inputs.push(input);
        return { id: "created" };
      },
      findById: async () => product,
      list: async () => ({ items: [], pagination: {} }),
      update: async (_id: string, input: unknown) => {
        calls.push("update");
        inputs.push(input);
        return { id: "updated" };
      },
      updateDatasheetNames: async (
        _id: string,
        input: unknown,
        actorUserId: string | null,
      ) => {
        calls.push("updateDatasheetNames");
        inputs.push([input, actorUserId]);
        return product ? { id: "named" } : null;
      },
      archive: async () => {
        calls.push("archive");
        return { id: "archived" };
      },
      setVariantSellingPrice: async (
        _id: string,
        variantId: string,
        price: { toString(): string },
      ) => {
        calls.push("setVariantSellingPrice");
        inputs.push(price.toString());
        return variantId === "variant-1" ? { id: "priced" } : null;
      },
      setStockTracked: async (_id: string, next: boolean) => {
        calls.push("setStockTracked");
        inputs.push(next);
        if (next === false && refuseStock)
          throw new StockRuleConflict(
            "HAS_STOCK",
            "A terméknek van készlete vagy foglalása.",
          );
        return { id: "stock-set" };
      },
      setVariantUnit: async (_id: string, variantId: string, unit: string) => {
        calls.push("setVariantUnit");
        inputs.push(unit);
        return variantId === "variant-1" ? { id: "unit-set" } : null;
      },
      setVariantVatRate: async (
        _id: string,
        variantId: string,
        rate: { toString(): string } | null,
      ) => {
        calls.push("setVariantVatRate");
        inputs.push(rate === null ? null : rate.toString());
        return variantId === "variant-1" ? { id: "vat-set" } : null;
      },
      setImageAltText: async (
        _id: string,
        imageId: string,
        altText: string | null,
      ) => {
        calls.push("setImageAltText");
        inputs.push(altText);
        return imageId === "img-1" ? { id: "alt-set" } : null;
      },
      setImageOrder: async (_id: string, imageIds: string[]) => {
        calls.push("setImageOrder");
        return imageIds.length === 2 ? { id: "ordered" } : null;
      },
      setVariantSale: async (
        _id: string,
        variantId: string,
        sale: VariantSale | null,
      ) => {
        calls.push(sale ? "setVariantSale" : "clearVariantSale");
        inputs.push(sale);
        if (sale?.grossPrice.toString() === "99999")
          throw new VariantSaleConflict("sale-not-lower", "9990", "99999");
        return variantId === "variant-1" ? { id: "sale-set" } : null;
      },
      addUploadedImage: async (
        _id: string,
        image: UploadedProductImage,
        storeFile: () => Promise<void>,
      ) => {
        calls.push("addUploadedImage");
        inputs.push(image);
        await storeFile();
        if (image.fileName.startsWith("dupla"))
          throw new Prisma.PrismaClientKnownRequestError("duplicate", {
            code: "P2002",
            clientVersion: "test",
          });
        if (image.fileName.startsWith("elhasal")) throw new Error("db down");
        return { id: "uploaded" };
      },
      removeImage: async (id: string, imageId: string) => {
        calls.push("removeImage");
        return imageId === "img-1"
          ? { product: { id: "removed" }, removed: storedImage(id) }
          : null;
      },
      findImage: async (id: string, imageId: string) =>
        imageId === "img-1" ? storedImage(id) : null,
      /** `rowStillThere`: a takarítás idején ugyanezzel a címmel újra van sor */
      releaseImageFileIfUnused: async (
        _id: string,
        _url: string,
        releaseFile: () => Promise<void>,
      ) => {
        if (options.rowStillThere) return false;
        await releaseFile();
        return true;
      },
      takeCatalogAuthority: async () => {
        calls.push("takeCatalogAuthority");
        return {
          product: { id: product?.id, catalogAuthority: "ACROPORA" },
          changed: true,
        };
      },
    } as unknown as ProductRepository,
  };
}

describe("ProductService", () => {
  it("returns a product", async () => {
    const { repository } = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(repository, {
      RICH_TEXT_IMAGE_HOSTS: "static.acropora.hu, nem hoszt",
    });
    assert.deepEqual(await service.getProduct("product-1"), {
      id: "product-1",
      catalogAuthority: "ACROPORA",
      // the same list the save cleans with; a malformed entry is dropped
      descriptionImageHosts: ["static.acropora.hu"],
      // no storefront in this environment: the preview opens no shop path
      descriptionShopOrigin: null,
      // the projection of the approved text is off: nobody asked the database
      shopShowsApprovedCopy: false,
      unasOrderImportEnabled: false,
    });
  });

  it("gives the preview the test storefront, and only where its preview is allowed", async () => {
    const env = {
      MEDUSA_PROJECT_HOMEPAGE_CONTENT: "true",
      HOMEPAGE_PREVIEW_ALLOWED: "true",
      HOMEPAGE_STOREFRONT_URL: "https://shop-staging.example.hu/hu",
    };
    const origin = async (override: Record<string, string>) => {
      const { repository } = repositoryWith({
        id: "product-1",
        catalogAuthority: "ACROPORA",
      });
      const service = new ProductService(repository, { ...env, ...override });
      return (await service.getProduct("product-1")).descriptionShopOrigin;
    };
    assert.equal(await origin({}), "https://shop-staging.example.hu");
    assert.equal(await origin({ HOMEPAGE_PREVIEW_ALLOWED: "false" }), null);
  });

  // the package editor warns while the import runs, so the flag must follow both switches
  it("says whether the UNAS order import runs", async () => {
    for (const [environment, expected] of [
      [{ UNAS_ORDER_SYNC_ENABLED: "true" }, true],
      [{ UNAS_ORDER_SYNC_ENABLED: "true", UNAS_IMPORT: "off" }, false],
      [{}, false],
    ] as const) {
      const { repository } = repositoryWith({
        id: "product-1",
        catalogAuthority: "ACROPORA",
      });
      const detail = await new ProductService(
        repository,
        environment,
      ).getProduct("product-1");
      assert.equal(detail.unasOrderImportEnabled, expected);
    }
  });

  it("throws for a missing product", async () => {
    const { repository } = repositoryWith(null);
    const service = new ProductService(repository);
    await assert.rejects(
      () => service.getProduct("missing"),
      NotFoundException,
    );
  });

  it("checks existence before update and archive", async () => {
    const { repository, calls } = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
      unasMirror: null,
    });
    const service = new ProductService(repository);
    await service.updateProduct("product-1", { name: "Updated" });
    await service.archiveProduct("product-1");
    assert.deepEqual(calls, ["update", "archive"]);
  });

  /**
   * The description is stored through the full-profile sanitizer: what the
   * editor produces passes unchanged, script, iframe and on* do not.
   */
  it("stores the description through the full-profile sanitizer", async () => {
    const { repository, inputs } = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(repository, {});
    const clean =
      '<table><tbody><tr><td><p>a</p></td></tr></tbody></table><div data-product-card="clx0abc123">Kaja</div>';

    await service.updateProduct("product-1", {
      description: `${clean}<script>alert(1)</script><iframe src="https://x.hu"></iframe><p onclick="x()">b</p>`,
    });
    await service.updateProduct("product-1", { description: null });
    await service.updateProduct("product-1", { name: "Only the name" });
    // the long text by the same rules, and one text alone never brings the other along
    await service.updateProduct("product-1", {
      descriptionLong: `${clean}<script>alert(1)</script><p onclick="x()">c</p>`,
    });
    await service.updateProduct("product-1", { descriptionLong: null });

    assert.deepEqual(inputs, [
      { description: `${clean}<p>b</p>` },
      { description: null },
      { name: "Only the name" },
      { descriptionLong: `${clean}<p>c</p>` },
      { descriptionLong: null },
    ]);
  });

  /**
   * The image hosts (barracuda, #1875/#1877): an image from a listed host
   * stays, a foreign one is dropped, and without the variable no image passes.
   */
  it("keeps only description images from RICH_TEXT_IMAGE_HOSTS", async () => {
    const own = '<p><img src="https://static.acropora.hu/a.webp" alt="a"></p>';
    const foreign = '<p><img src="https://cdn.unas.hu/b.jpg" alt="b"></p>';
    const { repository, inputs } = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    await new ProductService(repository, {
      RICH_TEXT_IMAGE_HOSTS: "static.acropora.hu",
    }).updateProduct("product-1", { description: own + foreign });
    await new ProductService(repository, {}).updateProduct("product-1", {
      description: own,
    });
    const [listed, none] = inputs as { description: string }[];
    assert.match(listed!.description, /static\.acropora\.hu\/a\.webp/);
    assert.doesNotMatch(listed!.description, /cdn\.unas\.hu/);
    assert.doesNotMatch(none!.description, /<img/);
  });

  /*
    A NEW PRODUCT'S DESCRIPTION goes through the same cleaning (barracuda,
    #1893 review): before, createProduct passed it on as it came. What turns
    this red: create storing raw HTML again, or touching an absent field.
  */
  it("cleans a new product's description the same way", async () => {
    const { repository, inputs } = repositoryWith(null);
    const service = new ProductService(repository, {
      RICH_TEXT_IMAGE_HOSTS: "static.acropora.hu",
    });
    await service.createProduct({
      name: "Új",
      description:
        '<p onclick="x()">a</p><script>alert(1)</script><p><img src="https://static.acropora.hu/a.webp" alt="a"><img src="https://cdn.unas.hu/b.jpg" alt="b"></p>',
    } as never);
    await service.createProduct({ name: "Leírás nélkül" } as never);
    const [cleaned, without] = inputs as {
      name: string;
      description?: string;
    }[];
    assert.equal(
      cleaned!.description,
      '<p>a</p><p><img src="https://static.acropora.hu/a.webp" alt="a"></p>',
    );
    assert.deepEqual(without, { name: "Leírás nélkül" });
  });

  /*
    A NEVEK UNAS-GAZDAJU TERMEKEN IS (kartya 20b0dd47, acrobot stage-probaja: a PATCH /products/:id 409-et adott a korallok
    tobbsegen). MI PIROSIT: a nev-ut UNAS-gazdaju termeken 409 (a nevek Acropora-tulajdonuak); a termek tobbi mezoje ott
    mar nem 409 (az `updateProduct` ugyanazon a termeken tovabbra is az); a hianyzo termek nem 404; az ures torzs nem
    400; az iro nem jut el az esemenyig; a termek-iras (update) fut a nevekre.
  */
  it("writes the names of an UNAS managed product, while its other fields stay blocked", async () => {
    const { repository, calls, inputs } = repositoryWith({
      id: "product-1",
      catalogAuthority: "UNAS",
      unasMirror: { source: "UNAS" },
    });
    const service = new ProductService(repository);

    const result = await service.updateProductNames(
      "product-1",
      { nemetNev: "Steinkoralle" },
      "user-1",
    );
    assert.equal((result as { id: string }).id, "named");
    assert.deepEqual(calls, ["updateDatasheetNames"]);
    assert.deepEqual(inputs, [[{ nemetNev: "Steinkoralle" }, "user-1"]]);
    // the same product: any other field is still the webshop's
    await assert.rejects(
      service.updateProduct("product-1", { name: "Forbidden" }),
      (error) =>
        error instanceof ConflictException &&
        error.message === "PRODUCT_MANAGED_BY_UNAS",
    );
    assert.ok(!calls.includes("update"));
  });

  it("names of a missing product are a 404, an empty body is a 400, and neither writes", async () => {
    const missing = repositoryWith(null);
    await assert.rejects(
      new ProductService(missing.repository).updateProductNames("nope", {
        magyarNev: "x",
      }),
      NotFoundException,
    );
    const present = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    await assert.rejects(
      new ProductService(present.repository).updateProductNames(
        "product-1",
        {},
      ),
      BadRequestException,
    );
    // clearing (null) is a write, not an empty body
    await new ProductService(present.repository).updateProductNames(
      "product-1",
      { angolNev: null },
    );
    assert.deepEqual(present.calls, ["updateDatasheetNames"]);
  });

  it("blocks generic writes to an UNAS managed product", async () => {
    const { repository, calls } = repositoryWith({
      id: "product-1",
      catalogAuthority: "UNAS",
      unasMirror: { source: "UNAS" },
    });
    const service = new ProductService(repository);

    await assert.rejects(
      service.updateProduct("product-1", { name: "Forbidden" }),
      (error) =>
        error instanceof ConflictException &&
        error.message === "PRODUCT_MANAGED_BY_UNAS",
    );
    await assert.rejects(
      service.archiveProduct("product-1"),
      ConflictException,
    );
    assert.deepEqual(calls, []);
  });

  /**
   * The transfer is allowed exactly where the generic write is NOT: an
   * UNAS-managed product is the only thing worth taking over. Asserting only
   * that it succeeds on an ACROPORA product would pass on a service that
   * refuses the case the feature exists for.
   */
  it("takes authority from a product the webshop manages", async () => {
    const { repository, calls } = repositoryWith({
      id: "product-1",
      catalogAuthority: "UNAS",
      unasMirror: { source: "UNAS" },
    });
    const service = new ProductService(repository);

    const result = await service.takeCatalogAuthority("product-1", "user-1");

    assert.deepEqual(calls, ["takeCatalogAuthority"]);
    assert.equal(
      (result as { catalogAuthority: string }).catalogAuthority,
      "ACROPORA",
    );
  });

  /**
   * Unresolved authority means we do not know who owns the row. Handing it
   * over on a guess is the one outcome that cannot be undone by a later
   * sync, so it fails closed here exactly as the generic write does.
   */
  it("refuses to hand over a product whose owner is unknown", async () => {
    const { repository, calls } = repositoryWith({
      id: "product-1",
      catalogAuthority: null,
    });
    const service = new ProductService(repository);

    await assert.rejects(
      service.takeCatalogAuthority("product-1", "user-1"),
      (error) =>
        error instanceof ConflictException &&
        error.message === "PRODUCT_CATALOG_AUTHORITY_UNRESOLVED",
    );
    assert.deepEqual(calls, []);
  });

  it("throws for a missing product before touching the repository", async () => {
    const { repository, calls } = repositoryWith(null);
    const service = new ProductService(repository);

    await assert.rejects(
      () => service.takeCatalogAuthority("missing", "user-1"),
      NotFoundException,
    );
    assert.deepEqual(calls, []);
  });

  it("fails closed when catalog authority has not been resolved", async () => {
    const { repository, calls } = repositoryWith({
      id: "product-1",
      catalogAuthority: null,
    });
    const service = new ProductService(repository);

    await assert.rejects(
      service.updateProduct("product-1", { name: "Forbidden" }),
      (error) =>
        error instanceof ConflictException &&
        error.message === "PRODUCT_CATALOG_AUTHORITY_UNRESOLVED",
    );
    assert.deepEqual(calls, []);
  });

  /**
   * THE OWN PRICE IS EDITED ONLY WHERE IT IS THE SHOP'S PRICE (T4.1-D3). Under
   * UNAS authority the mirror price holds and the own price never reaches the
   * shop, so a number typed in there would only mislead: 409 like every other
   * master-data write. A variant id from another product is a 404, not a write.
   */
  it("sets an own price only on a product the OS owns", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const result = await new ProductService(own.repository).setVariantPrice(
      "product-1",
      "variant-1",
      { grossPrice: "12990" },
      "user-1",
    );
    assert.deepEqual(result, { id: "priced" });
    assert.deepEqual(own.calls, ["setVariantSellingPrice"]);
    assert.deepEqual(own.inputs, ["12990"]);

    const unas = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    await assert.rejects(
      () =>
        new ProductService(unas.repository).setVariantPrice(
          "product-1",
          "variant-1",
          { grossPrice: "12990" },
        ),
      ConflictException,
    );
    assert.deepEqual(unas.calls, []);
  });

  it("answers 404 for a variant of another product", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    await assert.rejects(
      () =>
        new ProductService(own.repository).setVariantPrice(
          "product-1",
          "variant-of-another",
          { grossPrice: "100" },
        ),
      NotFoundException,
    );
  });

  /*
    A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5). MI PIROSÍT: ha egy UNAS-gazdájú termék kulcsa írható (a tükör tartja); ha a
    törlés (null) nem jut el a tárolóig; ha egy másik termék változata 404 helyett csendben átmegy.
  */
  it("sets or clears a variant's VAT rate only on a product the OS owns", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(own.repository);
    assert.deepEqual(
      await service.setVariantVatRate("product-1", "variant-1", 18, "user-1"),
      { id: "vat-set" },
    );
    await service.setVariantVatRate("product-1", "variant-1", null);
    assert.deepEqual(own.inputs, ["18", null]);
    await assert.rejects(
      () => service.setVariantVatRate("product-1", "variant-of-another", 27),
      NotFoundException,
    );

    const unas = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    await assert.rejects(
      () =>
        new ProductService(unas.repository).setVariantVatRate(
          "product-1",
          "variant-1",
          27,
        ),
      ConflictException,
    );
    assert.deepEqual(unas.calls, []);
  });

  /*
    A KÉSZLETKEZELÉS ÉS A MÉRTÉKEGYSÉG (acrobot 71040, kártya 94f8e5d0). MI PIROSÍT: ha a szabály nemje (StockRuleConflict) 500-ra futna 409 helyett, vagy az oka elveszne a válaszból; ha a
    hiányzó termék 404 helyett átmenne; ha a mértékegység szóközzel írva menne a tárolóba; ha a másik termék változata 404 helyett csendben átmenne.
  */
  it("answers a refused stock-tracking switch with 409 and the reason, and a missing product or variant with 404", async () => {
    const refusing = repositoryWith(
      { id: "product-1", catalogAuthority: "ACROPORA" },
      { refuseStock: true },
    );
    const service = new ProductService(refusing.repository);
    await assert.rejects(
      () => service.setStockTracked("product-1", false, "user-1"),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string; message: string }).code ===
          "PRODUCT_STOCK_HAS_STOCK" &&
        /készlete/.test(
          (error.getResponse() as { code: string; message: string }).message,
        ),
    );
    // a nem tiltott irány átmegy
    assert.deepEqual(await service.setStockTracked("product-1", true), {
      id: "stock-set",
    });
    await assert.rejects(
      () =>
        new ProductService(repositoryWith(null).repository).setStockTracked(
          "x",
          true,
        ),
      NotFoundException,
    );
  });

  it("trims the unit and answers a variant of another product with 404", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(own.repository);
    assert.deepEqual(
      await service.setVariantUnit("product-1", "variant-1", "  l ", "user-1"),
      { id: "unit-set" },
    );
    assert.deepEqual(own.inputs, ["l"]);
    await assert.rejects(
      () => service.setVariantUnit("product-1", "variant-of-another", "l"),
      NotFoundException,
    );
  });

  /** THE IMAGE EDITOR (T4.1-D3, slice 4): OS-owned products only; a blank alt is no alt. */
  it("edits image alt and order only on a product the OS owns", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(own.repository);
    assert.deepEqual(
      await service.setImageAlt("product-1", "img-1", { altText: "  Kék  " }),
      { id: "alt-set" },
    );
    await service.setImageAlt("product-1", "img-1", { altText: "   " });
    assert.deepEqual(own.inputs, ["Kék", null]);
    await assert.rejects(
      () => service.setImageAlt("product-1", "img-x", { altText: "x" }),
      NotFoundException,
    );
    assert.deepEqual(
      await service.setImageOrder("product-1", { imageIds: ["a", "b"] }),
      { id: "ordered" },
    );
    await assert.rejects(
      () => service.setImageOrder("product-1", { imageIds: ["a"] }),
      BadRequestException,
    );

    const unas = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    const unasService = new ProductService(unas.repository);
    await assert.rejects(
      () => unasService.setImageAlt("product-1", "img-1", { altText: "x" }),
      ConflictException,
    );
    await assert.rejects(
      () => unasService.setImageOrder("product-1", { imageIds: ["a", "b"] }),
      ConflictException,
    );
    assert.deepEqual(unas.calls, []);
  });

  /**
   * UPLOAD, DELETE AND FILE (T4.1-D3, slice 6). MI PIROSÍT: ha a fájl a sor
   * NÉLKÜL marad a tárolóban (elhasaló sor), vagy egy ismétlés törli a meglévő
   * sor fájlját; ha nem kép, UNAS-gazdájú termék vagy be nem állított tároló
   * mellett bármi íródik; ha a törlés után a fájl megmarad.
   */
  it("uploads an image: the file first, then the row; a non-image is refused", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const store = new InMemoryDocumentStore();
    const service = new ProductService(own.repository, FILE_ENV, store);
    const url = uploadedImageUrl(JPEG);

    assert.deepEqual(
      await service.uploadImage(
        "product-1",
        { originalname: "kék korall.png", buffer: JPEG },
        "user-1",
      ),
      { id: "uploaded" },
    );
    assert.deepEqual(own.inputs[0], {
      url,
      storageKey: `products/product-1/${productImageDocumentId(url)}`,
      // a kiterjesztés a tartalomé, nem a névé
      fileName: "kék korall.jpg",
    });
    assert.ok(await store.get(keyOf("product-1", url)));

    await assert.rejects(
      () =>
        service.uploadImage("product-1", {
          originalname: "level.pdf",
          buffer: Buffer.from("%PDF-1.7"),
        }),
      BadRequestException,
    );
    await assert.rejects(
      () => service.uploadImage("product-1", undefined),
      BadRequestException,
    );
    assert.deepEqual(own.calls, ["addUploadedImage"]);
  });

  it("keeps the file of an image already there, and drops it when the row fails", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const store = new InMemoryDocumentStore();
    const service = new ProductService(own.repository, FILE_ENV, store);
    const key = keyOf("product-1", uploadedImageUrl(JPEG));

    await assert.rejects(
      () =>
        service.uploadImage("product-1", {
          originalname: "dupla.jpg",
          buffer: JPEG,
        }),
      ConflictException,
    );
    assert.ok(await store.get(key), "the existing row's file stays");

    await assert.rejects(
      () =>
        service.uploadImage("product-1", {
          originalname: "elhasal.jpg",
          buffer: JPEG,
        }),
      /db down/,
    );
    assert.equal(await store.get(key), null, "no file without a row");
  });

  it("writes nothing on a UNAS product or without a configured store", async () => {
    const unas = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    const store = new InMemoryDocumentStore();
    await assert.rejects(
      () =>
        new ProductService(unas.repository, FILE_ENV, store).uploadImage(
          "product-1",
          { originalname: "kek.jpg", buffer: JPEG },
        ),
      ConflictException,
    );
    await assert.rejects(
      () =>
        new ProductService(unas.repository, FILE_ENV, store).deleteImage(
          "product-1",
          "img-1",
        ),
      ConflictException,
    );

    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    // a memóriabeli tároló újraindulásnál elviszi a bájtokat: gyökér nélkül nem írunk bele
    await assert.rejects(
      () =>
        new ProductService(own.repository, {}, store).uploadImage("product-1", {
          originalname: "kek.jpg",
          buffer: JPEG,
        }),
      ServiceUnavailableException,
    );
    assert.deepEqual([...unas.calls, ...own.calls], []);
    assert.equal(
      await store.get(keyOf("product-1", uploadedImageUrl(JPEG))),
      null,
    );
  });

  it("deletes the row, then its file; another product's image is a 404", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const store = new InMemoryDocumentStore();
    const key = keyOf("product-1", uploadedImageUrl(JPEG));
    await store.put(key, JPEG);
    const service = new ProductService(own.repository, FILE_ENV, store);

    assert.deepEqual(
      await service.deleteImage("product-1", "img-1", "user-1"),
      {
        id: "removed",
      },
    );
    assert.equal(await store.get(key), null);
    await assert.rejects(
      () => service.deleteImage("product-1", "img-x"),
      NotFoundException,
    );
  });

  it("keeps the file when the same image was uploaded again meanwhile (barracuda, #2142)", async () => {
    const own = repositoryWith(
      { id: "product-1", catalogAuthority: "ACROPORA" },
      { rowStillThere: true },
    );
    const store = new InMemoryDocumentStore();
    const key = keyOf("product-1", uploadedImageUrl(JPEG));
    await store.put(key, JPEG);

    await new ProductService(own.repository, FILE_ENV, store).deleteImage(
      "product-1",
      "img-1",
    );
    assert.ok(await store.get(key), "a re-uploaded row lost its file");
  });

  it("serves the stored file with the type of its content", async () => {
    const own = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    const store = new InMemoryDocumentStore();
    await store.put(keyOf("product-1", uploadedImageUrl(JPEG)), JPEG);
    const service = new ProductService(own.repository, FILE_ENV, store);

    const file = await service.imageFile("product-1", "img-1");
    assert.equal(file.contentType, "image/jpeg");
    assert.equal(file.fileName, "kek.jpg");
    assert.deepEqual([...file.bytes], [...JPEG]);
    await assert.rejects(
      () => service.imageFile("product-1", "img-x"),
      NotFoundException,
    );
  });

  /**
   * THE OWN SALE (T4.1-D3, sale slice 1). MI PIROSÍT: ha UNAS-gazdájú terméken,
   * üres vagy lejárt ablakkal bármi íródik; ha az ütközés nem 409; ha az idegen
   * változat nem 404.
   */
  it("sets a sale only on an OS product, with a non-empty window in the future", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    const service = new ProductService(own.repository);
    const now = new Date("2026-11-04T12:00:00Z");
    const sale = {
      grossPrice: "7990",
      startsAt: "2026-11-10T00:00:00+01:00",
      endsAt: "2026-11-17T00:00:00+01:00",
    };

    assert.deepEqual(
      await service.setVariantSale("product-1", "variant-1", sale, "u", now),
      { id: "sale-set" },
    );
    const written = own.inputs[0] as VariantSale;
    assert.equal(written.grossPrice.toString(), "7990");
    assert.equal(written.startsAt.toISOString(), "2026-11-09T23:00:00.000Z");
    assert.equal(written.endsAt.toISOString(), "2026-11-16T23:00:00.000Z");

    for (const rossz of [
      { ...sale, endsAt: sale.startsAt },
      { ...sale, startsAt: sale.endsAt, endsAt: sale.startsAt },
      {
        ...sale,
        startsAt: "2026-10-01T00:00:00Z",
        endsAt: "2026-11-04T12:00:00Z",
      },
    ])
      await assert.rejects(
        () => service.setVariantSale("product-1", "variant-1", rossz, "u", now),
        BadRequestException,
        JSON.stringify(rossz),
      );
    await assert.rejects(
      () =>
        service.setVariantSale(
          "product-1",
          "variant-1",
          { ...sale, grossPrice: "99999" },
          "u",
          now,
        ),
      ConflictException,
    );
    await assert.rejects(
      () => service.setVariantSale("product-1", "variant-x", sale, "u", now),
      NotFoundException,
    );
    assert.deepEqual(await service.clearVariantSale("product-1", "variant-1"), {
      id: "sale-set",
    });
    assert.deepEqual(own.calls, [
      "setVariantSale",
      "setVariantSale",
      "setVariantSale",
      "clearVariantSale",
    ]);

    const unas = repositoryWith({ id: "product-1", catalogAuthority: "UNAS" });
    const unasService = new ProductService(unas.repository);
    await assert.rejects(
      () =>
        unasService.setVariantSale("product-1", "variant-1", sale, "u", now),
      ConflictException,
    );
    await assert.rejects(
      () => unasService.clearVariantSale("product-1", "variant-1"),
      ConflictException,
    );
    assert.deepEqual(unas.calls, []);
  });

  it("answers 409 when a regular price would not stay above the sale", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    (
      own.repository as unknown as {
        setVariantSellingPrice: () => Promise<never>;
      }
    ).setVariantSellingPrice = async () => {
      throw new VariantSaleConflict("sale-not-lower", "7000", "7990");
    };
    await assert.rejects(
      () =>
        new ProductService(own.repository).setVariantPrice(
          "product-1",
          "variant-1",
          { grossPrice: "7000" },
        ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PRODUCT_SALE_NOT_LOWER",
    );
  });

  it("answers 409 with its own code when a running sale's start would move (barracuda #2219)", async () => {
    const own = repositoryWith({
      id: "product-1",
      catalogAuthority: "ACROPORA",
    });
    let passedNow: unknown;
    (
      own.repository as unknown as {
        setVariantSale: (...args: unknown[]) => Promise<never>;
      }
    ).setVariantSale = async (...args: unknown[]) => {
      passedNow = args[4];
      throw new VariantSaleConflict("sale-start-locked", "9990", "7990");
    };
    const now = new Date("2026-11-12T00:00:00.000Z");
    await assert.rejects(
      () =>
        new ProductService(own.repository).setVariantSale(
          "product-1",
          "variant-1",
          {
            grossPrice: "7990",
            startsAt: "2026-11-12T00:00:00Z",
            endsAt: "2026-11-17T00:00:00Z",
          },
          undefined,
          now,
        ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PRODUCT_SALE_START_LOCKED",
    );
    // the service's "now" is the repository's: the guard and the window check read the same moment
    assert.equal(passedNow, now);
  });
});

/*
  THE SLUG AT CREATION (card 94f8e5d0; murena 70960). MI PIROSÍT: ha a létrehozás nem kéri a slugot; ha a slug hibája elbuktatja a
  létrehozást (a termék már megvan); ha a válasz nem az új slugos adatlap, amikor slug keletkezett; ha slug nélkül fölöslegesen újraolvas;
  ha a Nest a slug-szolgáltatást nem injektálja (a paraméter típusa nem pontosan az osztály, és @Optional() mellett némán undefined lenne).
*/
describe("ProductService.createProduct and the webshop slug", () => {
  const setup = (slug: () => Promise<string | null>) => {
    const calls: string[] = [];
    const repository = {
      create: async () => {
        calls.push("create");
        return { id: "p1", channelListings: [] };
      },
      findById: async () => {
        calls.push("findById");
        return {
          id: "p1",
          channelListings: [{ channel: "WEBSHOP", slug: "tengeri-so" }],
        };
      },
    } as unknown as ProductRepository;
    const slugs = {
      slugForNewProduct: async (id: string) => {
        calls.push(`slug:${id}`);
        return slug();
      },
    } as unknown as WebshopSlugService;
    return {
      service: new ProductService(repository, {}, undefined, slugs),
      calls,
    };
  };
  const input = { name: "Tengeri só", productType: "PHYSICAL" } as never;

  it("asks for the slug after the create, and answers with the page that carries it", async () => {
    const { service, calls } = setup(async () => "tengeri-so");
    const product = await service.createProduct(input, "u1");
    assert.deepEqual(calls, ["create", "slug:p1", "findById"]);
    assert.deepEqual(product.channelListings, [
      { channel: "WEBSHOP", slug: "tengeri-so" },
    ]);
  });

  it("no slug (a shop-only product): the create's own answer, no extra read", async () => {
    const { service, calls } = setup(async () => null);
    const product = await service.createProduct(input, "u1");
    assert.deepEqual(calls, ["create", "slug:p1"]);
    assert.deepEqual(product.channelListings, []);
  });

  it("a failing slug does not fail the create: the product stays, the first projection round makes the slug", async () => {
    const { service, calls } = setup(async () => {
      throw new Error("ütközés");
    });
    const product = await service.createProduct(input, "u1");
    assert.equal(product.id, "p1");
    assert.deepEqual(calls, ["create", "slug:p1"]);
  });

  it("Nest injects the slug service: the compiled parameter type is the class itself", () => {
    const types = Reflect.getMetadata(
      "design:paramtypes",
      ProductService,
    ) as unknown[];
    assert.equal(types[3], WebshopSlugService);
  });
});

/*
  THE WEBSHOP SWITCHES (card 94f8e5d0, S1, acrobot 71091). MI PIROSÍT: ha a szabály nemje (WebshopRuleConflict) 500-ra futna 409 helyett, vagy az oka elveszne; ha a felvétel után nem kérné a slugot,
  vagy a kizárás kérné (a csak bolti termék nem kaphat WEBSHOP csatorna-sort); ha a slug hibája elbuktatná a felvételt; ha a hiányzó termék 404 helyett átmenne; ha a PATCH vásárolhatóvá tétele a
  szabály nemjét 500-ként adná.
*/
describe("ProductService webshop switches", () => {
  const setup = (
    options: {
      slug?: () => Promise<string | null>;
      refuse?: "NOT_READY" | "SELLABLE";
      missing?: boolean;
    } = {},
  ) => {
    const calls: string[] = [];
    const repository = {
      findById: async (id: string) => {
        calls.push(`findById:${id}`);
        return options.missing
          ? null
          : {
              id,
              catalogAuthority: "ACROPORA",
              channelListings: [{ channel: "WEBSHOP", slug: "uj-slug" }],
            };
      },
      setWebshopExcluded: async (_id: string, next: boolean) => {
        calls.push(`set:${next}`);
        if (options.refuse === "SELLABLE")
          throw new WebshopRuleConflict(
            "SELLABLE",
            "A termék vásárolható jelölésű: előbb vedd le.",
          );
        return { id: "p1", channelListings: [] };
      },
      update: async () => {
        calls.push("update");
        if (options.refuse === "NOT_READY")
          throw new WebshopRuleConflict(
            "NOT_READY",
            "A termék még nem tehető vásárolhatóvá: nincs egyetlen képe sem.",
          );
        return { id: "p1" };
      },
    } as unknown as ProductRepository;
    const slugs = {
      slugForNewProduct: async (id: string) => {
        calls.push(`slug:${id}`);
        return (options.slug ?? (async () => "uj-slug"))();
      },
    } as unknown as WebshopSlugService;
    return {
      service: new ProductService(repository, {}, undefined, slugs),
      calls,
    };
  };

  it("takes a product onto the webshop, asks for the slug after the write, and answers with the page that carries it", async () => {
    const { service, calls } = setup();
    const product = await service.setWebshopExcluded("p1", false, "u1");
    assert.deepEqual(calls, [
      "findById:p1",
      "set:false",
      "slug:p1",
      "findById:p1",
    ]);
    assert.deepEqual(product.channelListings, [
      { channel: "WEBSHOP", slug: "uj-slug" },
    ]);
  });

  it("an exclusion asks for no slug and answers with the write's own page", async () => {
    const { service, calls } = setup();
    const product = await service.setWebshopExcluded("p1", true, "u1");
    assert.deepEqual(calls, ["findById:p1", "set:true"]);
    assert.deepEqual(product.channelListings, []);
  });

  it("a failing slug does not fail the take-on: the first projection round makes it", async () => {
    const { service, calls } = setup({
      slug: async () => {
        throw new Error("ütközés");
      },
    });
    const product = await service.setWebshopExcluded("p1", false, "u1");
    assert.equal(product.id, "p1");
    assert.deepEqual(calls, ["findById:p1", "set:false", "slug:p1"]);
  });

  it("answers a refused exclusion with 409 and the reason, and a missing product with 404", async () => {
    await assert.rejects(
      () =>
        setup({ refuse: "SELLABLE" }).service.setWebshopExcluded(
          "p1",
          true,
          "u1",
        ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PRODUCT_WEBSHOP_SELLABLE" &&
        /vásárolható/.test(
          (error.getResponse() as { message: string }).message,
        ),
    );
    await assert.rejects(
      () => setup({ missing: true }).service.setWebshopExcluded("x", true),
      NotFoundException,
    );
  });

  // A MÁRKA (S2): MI PIROSÍT: ha az ismeretlen márka az idegenkulcs-hiba 500-ával menne; ha a `null` (törlés) vagy az ismert márka nem menne át; ha az ellenőrzés a márka nélküli mentést is megállítaná.
  it("answers an unknown brand with 400, and lets a known brand, a cleared brand and no brand through", async () => {
    const written: unknown[] = [];
    const repository = {
      findById: async (id: string) => ({ id, catalogAuthority: "ACROPORA" }),
      listBrandOptions: async () => [{ id: "brand-1", label: "Red Sea" }],
      update: async (_id: string, input: unknown) => {
        written.push(input);
        return { id: "p1" };
      },
    } as unknown as ProductRepository;
    const service = new ProductService(repository);
    await assert.rejects(
      () => service.updateProduct("p1", { brandId: "nincs-ilyen" }),
      (error: unknown) =>
        error instanceof BadRequestException &&
        (error.getResponse() as { code: string }).code ===
          "PRODUCT_BRAND_NOT_FOUND",
    );
    assert.deepEqual(written, []);
    await service.updateProduct("p1", { brandId: "brand-1" });
    await service.updateProduct("p1", { brandId: null });
    await service.updateProduct("p1", { name: "Csak név" });
    assert.equal(written.length, 3);
  });

  it("answers a purchasable switch the rule refuses with 409 and the reason, not 500", async () => {
    await assert.rejects(
      () =>
        setup({ refuse: "NOT_READY" }).service.updateProduct("p1", {
          webshopSellable: true,
        }),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code: string }).code ===
          "PRODUCT_WEBSHOP_NOT_READY" &&
        /képe/.test((error.getResponse() as { message: string }).message),
    );
  });
});

/*
  A BOLTI TERMÉKEK QR-LAPJA (Balázs 2026-12-12 19:21 UTC). MI PIROSÍT: ha a készletkezelt vagy a UNAS-termékre is készülne kód (a pénztáron nem találna); ha a kihagyott termék ok nélkül tűnne el; ha a sorrend
  nem a kérésé; ha a kód nem a cikkszám; ha az ár nem egész forint szöveg; ha a kérés üres vagy 40 fölötti lenne elfogadva.
*/
describe("ProductService.posQrSheet", () => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `Termék ${id}`,
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    stockTracked: false,
    variants: [
      {
        sku: `ACR-L-00${id.slice(-1)}123`,
        sellingGrossPrice: new Prisma.Decimal("2500.0000"),
      },
    ],
    ...extra,
  });
  const serviceWith = (rows: unknown[]) =>
    new ProductService({
      posQrSheetRows: async () => rows,
    } as unknown as ProductRepository);

  it("makes a code for a shop-only product, in the order asked, with the sku as the code and a whole-forint price", async () => {
    const result = await serviceWith([row("p2"), row("p1")]).posQrSheet([
      "p1",
      "p2",
    ]);
    assert.deepEqual(
      result.items.map((item) => [item.productId, item.sku, item.grossPrice]),
      [
        ["p1", "ACR-L-001123", "2500"],
        ["p2", "ACR-L-002123", "2500"],
      ],
    );
    // a kód MAGA a cikkszám: ugyanaz az SVG, amit a cikkszámból a generátor ad (nem a termék azonosítója, nem más szöveg)
    assert.ok(
      result.items.every((item) => item.qrSvg === createAssetQrSvg(item.sku)),
    );
    assert.notEqual(result.items[0]!.qrSvg, result.items[1]!.qrSvg);
    assert.deepEqual(result.skipped, []);
  });

  it("names why a product got no code: missing, stock-tracked or UNAS-owned or taken over, no active variant", async () => {
    const result = await serviceWith([
      row("p1", { stockTracked: true }),
      row("p2", { catalogAuthority: "UNAS", origin: "UNAS" }),
      row("p3", { origin: "UNAS" }),
      row("p4", { variants: [] }),
    ]).posQrSheet(["p1", "p2", "p3", "p4", "p5"]);
    assert.deepEqual(result.items, []);
    assert.deepEqual(
      result.skipped.map((entry) => [entry.productId, entry.reason]),
      [
        ["p1", "NOT_SHOP_ONLY"],
        ["p2", "NOT_SHOP_ONLY"],
        ["p3", "NOT_SHOP_ONLY"],
        ["p4", "NO_VARIANT"],
        ["p5", "NOT_FOUND"],
      ],
    );
  });

  it("refuses an empty request and one above the forty-product limit, and counts a repeated id once", async () => {
    const service = serviceWith([row("p1")]);
    await assert.rejects(() => service.posQrSheet([]), BadRequestException);
    await assert.rejects(
      () => service.posQrSheet(["", "  "]),
      BadRequestException,
    );
    await assert.rejects(
      () => service.posQrSheet(Array.from({ length: 41 }, (_, i) => `p${i}`)),
      BadRequestException,
    );
    const twice = await service.posQrSheet(["p1", "p1"]);
    assert.equal(twice.items.length, 1);
  });
});

/*
  AZ OS ELREJTÉSE A SZOLGÁLTATÁSON (task os-webshop-kategoria-felulir). MI PIROSÍTJA: a UNAS-gazdájú terméken is megy (nincs `assertLocallyManaged`); a hiányzó termék 404.
*/
/*
  AZ OS SAJAT RENDELESI KORLATA A SZOLGALTATASON (acrobot 77810). MI PIROSITJA: a UNAS-gazdaju terméken nem megy (nem kell `assertLocallyManaged`);
  a hianyzo termek nem 404.
*/
describe("ProductService.setOrderLimits", () => {
  const setup = (
    options: { found?: boolean; maximum?: string | null } = {},
  ) => {
    const calls: unknown[] = [];
    const repository = {
      findById: async () =>
        options.found === false
          ? null
          : {
              id: "p1",
              catalogAuthority: "UNAS",
              unasMirror: { maximumOrderQuantity: options.maximum ?? null },
            },
      setOrderLimits: async (_id: string, limits: unknown) => {
        calls.push(limits);
        return { id: "p1", ownOrderLimits: limits };
      },
    } as unknown as ProductRepository;
    return { service: new ProductService(repository, {}), calls };
  };

  it("writes the limits on a UNAS-owned product", async () => {
    const { service, calls } = setup();
    await service.setOrderLimits(
      "p1",
      { minimumOrderQuantity: 1, orderQuantityStep: 1 },
      "u1",
    );
    assert.deepEqual(calls, [
      { minimumOrderQuantity: 1, orderQuantityStep: 1 },
    ]);
  });

  it("refuses a minimum above the maximum the shop applies (the mirror's), naming it, and writes nothing", async () => {
    const { service, calls } = setup({ maximum: "400.000000" });
    await assert.rejects(
      service.setOrderLimits(
        "p1",
        { minimumOrderQuantity: 500, orderQuantityStep: 1 },
        "u1",
      ),
      (error: { response?: { code?: string; maximum?: number } }) =>
        error.response?.code === "ORDER_LIMIT_ABOVE_MAXIMUM" &&
        error.response.maximum === 400,
    );
    assert.deepEqual(calls, []);
    await service.setOrderLimits(
      "p1",
      { minimumOrderQuantity: 400, orderQuantityStep: 1 },
      "u1",
    );
    await service.setOrderLimits(
      "p1",
      { minimumOrderQuantity: null, orderQuantityStep: 5 },
      "u1",
    );
    assert.equal(calls.length, 2);
  });

  it("is 404 for a missing product", async () => {
    await assert.rejects(
      setup({ found: false }).service.setOrderLimits(
        "p1",
        { minimumOrderQuantity: 1, orderQuantityStep: 1 },
        "u1",
      ),
      /nem található/,
    );
  });
});

describe("ProductService.setWebshopHidden", () => {
  const setup = (options: { found?: boolean } = {}) => {
    const calls: string[] = [];
    const repository = {
      findById: async () =>
        options.found === false ? null : { id: "p1", catalogAuthority: "UNAS" },
      setWebshopHidden: async (_id: string, next: boolean) => {
        calls.push(`hide:${next}`);
        return { id: "p1", webshopHiddenByOs: next };
      },
    } as unknown as ProductRepository;
    return { service: new ProductService(repository, {}), calls };
  };

  it("writes the override on a UNAS-owned product", async () => {
    const { service, calls } = setup();
    const product = await service.setWebshopHidden("p1", true, "u1");
    assert.deepEqual(calls, ["hide:true"]);
    assert.equal(
      (product as { webshopHiddenByOs: boolean }).webshopHiddenByOs,
      true,
    );
  });

  it("is 404 for a missing product", async () => {
    await assert.rejects(
      setup({ found: false }).service.setWebshopHidden("p1", true, "u1"),
      /nem található/,
    );
  });
});
