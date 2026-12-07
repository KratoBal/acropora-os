import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MEDIA_LINK_SUBJECT_TYPES,
  PERMISSIONS,
  type AuthenticatedUser,
  type Permission,
} from "@acropora/types";

import { mayUseAnyLinks, mayUseLinks } from "./media-link-access.js";

/** WHO MAY DO WHAT TO A LINK, BY THE KIND OF THE RECORD (os-mediatar-szerviz-foto; acrobot 68282, 68285). */
const user = (
  permissions: Permission[],
  over: Partial<AuthenticatedUser> = {},
): AuthenticatedUser =>
  ({
    id: "u",
    email: "u@example.invalid",
    displayName: "U",
    role: "MANAGER",
    customerId: null,
    supplierId: null,
    permissions,
    ...over,
  }) as unknown as AuthenticatedUser;

const P = PERMISSIONS;
/** A colleague with every right any kind could ask for. */
const everything = user([
  P.MEDIATAR_VIEW,
  P.PRODUCTS_MANAGE,
  P.SERVICE_VIEW,
  P.SERVICE_MANAGE,
]);
/** The service technician: the service rights, NOT the library. */
const technician = user([P.SERVICE_VIEW, P.SERVICE_MANAGE]);
/** A partner account: the PARTNER_SERVICE role carries service.view and service.manage, and sees its own sites' tickets. */
const customerPartner = user(
  [P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW],
  { customerId: "c1" },
);
const supplierPartner = user(
  [P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW],
  { supplierId: "s1" },
);
const libraryViewer = user([P.MEDIATAR_VIEW]);
const productManager = user([P.MEDIATAR_VIEW, P.PRODUCTS_MANAGE]);

const matrix = (u: AuthenticatedUser) =>
  Object.fromEntries(
    MEDIA_LINK_SUBJECT_TYPES.map((kind) => [
      kind,
      (["read", "create", "remove"] as const)
        .map((r) => (mayUseLinks(u, kind, r) ? r : "-"))
        .join(" "),
    ]),
  );

describe("media-link-access: the right depends on the kind of the record", () => {
  it("a colleague with every right may read, create and remove on every kind", () => {
    assert.deepEqual(matrix(everything), {
      PRODUCT: "read create remove",
      SERVICE_JOB: "read create remove",
      WORKSHEET: "read create remove",
    });
  });

  it("the service technician (no mediatar.view) reads and removes the service kinds, cannot CREATE one (he chooses from the library) and has nothing on the product", () => {
    assert.deepEqual(matrix(technician), {
      PRODUCT: "- - -",
      SERVICE_JOB: "read - remove",
      WORKSHEET: "read - remove",
    });
  });

  it("a product manager with the library right has the product kind only: he cannot touch a service photo", () => {
    assert.deepEqual(matrix(productManager), {
      PRODUCT: "read create remove",
      SERVICE_JOB: "- - -",
      WORKSHEET: "- - -",
    });
  });

  it("a library viewer only reads the product kind", () => {
    assert.deepEqual(matrix(libraryViewer), {
      PRODUCT: "read - -",
      SERVICE_JOB: "- - -",
      WORKSHEET: "- - -",
    });
  });

  it("a PARTNER account is refused on every kind whatever rights it carries (service.view, service.manage, even mediatar.view): the product kind too, since its pictures are library pictures (os-mediatar-belsos-kapu)", () => {
    for (const partner of [customerPartner, supplierPartner])
      assert.deepEqual(matrix(partner), {
        PRODUCT: "- - -",
        SERVICE_JOB: "- - -",
        WORKSHEET: "- - -",
      });
  });

  it("an account bound to a customer AND a supplier (a data error) is refused, never a crash", () => {
    const broken = user([P.SERVICE_VIEW, P.SERVICE_MANAGE, P.MEDIATAR_VIEW], {
      customerId: "c1",
      supplierId: "s1",
    });
    assert.deepEqual(matrix(broken).SERVICE_JOB, "- - -");
  });

  it("mayUseAnyLinks says whether a request may come in at all for a right", () => {
    assert.equal(mayUseAnyLinks(technician, "read"), true);
    // creating needs the library right too: the technician cannot create anywhere
    assert.equal(mayUseAnyLinks(technician, "create"), false);
    assert.equal(mayUseAnyLinks(everything, "create"), true);
    assert.equal(mayUseAnyLinks(technician, "remove"), true);
    assert.equal(mayUseAnyLinks(libraryViewer, "create"), false);
    assert.equal(mayUseAnyLinks(user([]), "read"), false);
  });
});
