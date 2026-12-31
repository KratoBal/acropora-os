import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PERMISSIONS } from "@acropora/types";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import {
  CreateStoreCategoryDto,
  ReorderStoreCategoriesDto,
  UpdateStoreCategoryDto,
} from "./dto/store-category-admin.dto.js";
import { StoreCategoryAdminController } from "./store-category-admin.controller.js";

/*
  THE CATEGORY MANAGER'S ROUTES (card adf9ee85). WHAT TURNS RED: a route without its permission, or a write that only needs products.view;
  the literal "tree" and "order" routes declared after ":id" (Nest matches in registration order, so GET /store-categories/tree would
  resolve to detail("tree")); the validation letting through an http image, an over-long name, a non-integer sort value, or an update
  without the expected timestamp.
*/
describe("StoreCategoryAdminController", () => {
  it("every route carries its permission: reads products.view, writes products.manage", () => {
    const of = (method: keyof StoreCategoryAdminController) =>
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        StoreCategoryAdminController.prototype[method],
      );
    assert.deepEqual(
      {
        tree: of("tree"),
        detail: of("detail"),
        create: of("create"),
        update: of("update"),
        reorder: of("reorder"),
        remove: of("remove"),
      },
      {
        tree: [PERMISSIONS.PRODUCTS_VIEW],
        detail: [PERMISSIONS.PRODUCTS_VIEW],
        create: [PERMISSIONS.PRODUCTS_MANAGE],
        update: [PERMISSIONS.PRODUCTS_MANAGE],
        reorder: [PERMISSIONS.PRODUCTS_MANAGE],
        remove: [PERMISSIONS.PRODUCTS_MANAGE],
      },
    );
  });

  it("the literal routes are declared before the :id routes", () => {
    const names = Object.getOwnPropertyNames(
      StoreCategoryAdminController.prototype,
    );
    assert.ok(names.indexOf("tree") < names.indexOf("detail"), names.join(","));
    assert.ok(
      names.indexOf("reorder") < names.indexOf("detail"),
      names.join(","),
    );
  });
});

describe("the category manager's validation", () => {
  const errors = async (cls: new () => object, body: unknown) =>
    (
      await validate(plainToInstance(cls, body) as object, {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map((e) => e.property);

  it("accepts a full create, nulls on update, and refuses the near misses", async () => {
    const full = {
      name: "LED lámpák",
      slug: "led-lampak",
      parentId: null,
      seoTitle: "LED lámpák",
      metaDescription: "Leírás",
      intro: "Felül",
      descriptionBottom: "Alul",
      imageUrl: "https://commerce.example/static/a.jpg",
      sortOrder: 20,
      isActive: true,
      showInMenu: true,
      showOnHomepage: false,
    };
    assert.deepEqual(
      {
        create: await errors(CreateStoreCategoryDto, full),
        updateNulls: await errors(UpdateStoreCategoryDto, {
          parentId: null,
          intro: null,
          imageUrl: null,
          expectedUpdatedAt: "2026-12-13T20:00:00.000Z",
        }),
        httpImage: await errors(CreateStoreCategoryDto, {
          name: "A",
          imageUrl: "http://x.example/a.jpg",
        }),
        longName: await errors(CreateStoreCategoryDto, {
          name: "x".repeat(201),
        }),
        noName: await errors(CreateStoreCategoryDto, {}),
        floatSort: await errors(CreateStoreCategoryDto, {
          name: "A",
          sortOrder: 1.5,
        }),
        noTimestamp: await errors(UpdateStoreCategoryDto, { name: "A" }),
        unknownKey: await errors(UpdateStoreCategoryDto, {
          expectedUpdatedAt: "x",
          unasId: "1",
        }),
        reorderOk: await errors(ReorderStoreCategoriesDto, {
          parentId: null,
          orderedIds: ["a", "b"],
        }),
        reorderNotList: await errors(ReorderStoreCategoriesDto, {
          parentId: "p",
          orderedIds: "a",
        }),
      },
      {
        create: [],
        updateNulls: [],
        httpImage: ["imageUrl"],
        longName: ["name"],
        noName: ["name"],
        floatSort: ["sortOrder"],
        noTimestamp: ["expectedUpdatedAt"],
        unknownKey: ["unasId"],
        reorderOk: [],
        reorderNotList: ["orderedIds"],
      },
    );
  });
});
