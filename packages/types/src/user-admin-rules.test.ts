import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASSIGNABLE_ROLES, type UserRole } from "./auth.js";
import {
  accountAccessProblem,
  OWN_ROLE_PROBLEM,
  roleChangeProblem,
  rolesGivenBy,
} from "./user-admin-rules.js";

describe("who may change whose account", () => {
  it("an owner's by an owner, an admin's by an admin or an owner, the rest by anyone who manages accounts", () => {
    const allowed = (actor: UserRole) =>
      (["OWNER", "ADMIN", "MANAGER", "PARTNER_SERVICE"] as const).filter(
        (target) => accountAccessProblem(actor, target) === null,
      );
    assert.deepEqual(allowed("OWNER"), [
      "OWNER",
      "ADMIN",
      "MANAGER",
      "PARTNER_SERVICE",
    ]);
    assert.deepEqual(allowed("ADMIN"), ["ADMIN", "MANAGER", "PARTNER_SERVICE"]);
    assert.deepEqual(allowed("MANAGER"), ["MANAGER", "PARTNER_SERVICE"]);
    assert.match(
      accountAccessProblem("ADMIN", "OWNER") ?? "",
      /^Tulajdonos .*csak tulajdonos módosíthatja/,
    );
    assert.match(
      accountAccessProblem("MANAGER", "ADMIN") ?? "",
      /^Adminisztrátor .*tulajdonos vagy adminisztrátor/,
    );
  });

  it("offers the roles up to the person's own level", () => {
    assert.deepEqual(rolesGivenBy("OWNER"), ASSIGNABLE_ROLES);
    assert.deepEqual(
      rolesGivenBy("ADMIN"),
      ASSIGNABLE_ROLES.filter((role) => role !== "OWNER"),
    );
    assert.deepEqual(
      rolesGivenBy("MANAGER"),
      ASSIGNABLE_ROLES.filter((role) => role !== "OWNER" && role !== "ADMIN"),
    );
  });

  it("the offered roles are exactly the ones a new account may get", () => {
    for (const actorRole of ["OWNER", "ADMIN", "MANAGER"] as const)
      assert.deepEqual(
        ASSIGNABLE_ROLES.filter(
          (to) =>
            roleChangeProblem({ actorRole, self: false, from: null, to }) ===
            null,
        ),
        rolesGivenBy(actorRole),
      );
  });

  it("looks at the role before and the role after", () => {
    const change = (actorRole: UserRole, from: UserRole, to: UserRole) =>
      roleChangeProblem({ actorRole, self: false, from, to });
    assert.match(change("ADMIN", "OWNER", "VIEWER") ?? "", /^Tulajdonos/);
    assert.match(
      change("ADMIN", "VIEWER", "OWNER") ?? "",
      /csak tulajdonos adhat/,
    );
    assert.match(
      change("MANAGER", "VIEWER", "ADMIN") ?? "",
      /adminisztrátor adhat/,
    );
    assert.equal(change("OWNER", "OWNER", "ADMIN"), null);
    assert.equal(change("ADMIN", "ADMIN", "SALES"), null);
    // an unchanged role is not a change, whoever saves the page
    assert.equal(change("ADMIN", "OWNER", "OWNER"), null);
  });

  it("only an owner changes their own role", () => {
    const own = (actorRole: UserRole, to: UserRole) =>
      roleChangeProblem({ actorRole, self: true, from: actorRole, to });
    assert.equal(own("ADMIN", "OWNER"), OWN_ROLE_PROBLEM);
    assert.equal(own("SALES", "MANAGER"), OWN_ROLE_PROBLEM);
    assert.equal(own("ADMIN", "ADMIN"), null);
    assert.equal(own("OWNER", "ADMIN"), null);
  });
});
