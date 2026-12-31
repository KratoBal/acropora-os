import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type Permission,
} from "@acropora/types";

import { PermissionGuard } from "../../auth/guards/permission.guard.js";
import { NavTaxpayerController } from "./nav-taxpayer.controller.js";

/*
  A NAV ADOSZAM-LEKERDEZES JOGA (Balazs, 2026-12-16): a vevo urlap (customers.manage) ES a partner urlap (partners.manage) is hivja, a
  raktaros partner-felvitele ne bukjon 403-on. A SZERZODES A VALODI GUARDON ES A VALODI METAADATON MERI (nem egy kezzel irt mellett), tehat egy
  kesobbi `@RequirePermissions` csere is elbukik. MI PIROSIT: ha a partner jog kimarad; ha a ket jog kozul csak az egyik kell, es a
  masik nem enged; ha jog nelkuli (csak ajanlat-kezelo) felhasznalo atmegy.
*/
const guard = new PermissionGuard(new Reflector());
const userWith = (permissions: readonly Permission[]) =>
  ({
    id: "u",
    email: "u@acropora.local",
    displayName: "Teszt",
    role: "VIEWER",
    customerId: null,
    supplierId: null,
    permissions,
  }) as AuthenticatedUser;
const context = (user: AuthenticatedUser): ExecutionContext =>
  ({
    getHandler: () => NavTaxpayerController.prototype.lookup,
    getClass: () => NavTaxpayerController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  }) as unknown as ExecutionContext;

describe("a NAV adoszam-lekerdezes jogosultsaga", () => {
  it("a partner-kezelo (raktaros) atmegy", () => {
    assert.equal(
      guard.canActivate(context(userWith([PERMISSIONS.PARTNERS_MANAGE]))),
      true,
    );
  });

  it("a vevo-kezelo atmegy", () => {
    assert.equal(
      guard.canActivate(context(userWith([PERMISSIONS.CUSTOMERS_MANAGE]))),
      true,
    );
  });

  it("jog nelkul (csak ajanlat-kezeles) 403", () => {
    assert.throws(
      () => guard.canActivate(context(userWith([PERMISSIONS.QUOTES_MANAGE]))),
      ForbiddenException,
    );
  });
});
