import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { LoginThrottle } from "../auth/login-throttle.js";
import { AccountSettingsService } from "./account-settings.service.js";
import { hashPassword } from "./password.util.js";
import type { UsersRepository } from "./users.repository.js";

describe("a saját fiók beállításai", () => {
  it("a beállítási végpont figyelmen kívül hagyja a becsempészett idegen userId-t", () => {
    const apiRoot = existsSync(join(process.cwd(), "src/users"))
      ? process.cwd()
      : join(process.cwd(), "apps/api");
    const controller = readFileSync(
      join(apiRoot, "src/users/account-settings.controller.ts"),
      "utf8",
    );
    const dto = readFileSync(
      join(apiRoot, "src/users/dto/account-settings.dto.ts"),
      "utf8",
    );

    assert.equal(
      /\buserId\b/.test(dto),
      false,
      "a saját-fiók DTO nem vehet át userId-t",
    );
    assert.match(
      controller,
      /@CurrentUser\(\) user: AuthenticatedUser[\s\S]*?this\.service\.changePassword\(\s*input,\s*user\.id,/,
    );
    assert.match(
      controller,
      /@CurrentUser\(\) user: AuthenticatedUser[\s\S]*?this\.service\.changeSigningCode\(\s*input,\s*user\.id,/,
    );
  });

  it("a beállítási végpont nem módosít más fiókot becsempészett azonosítóval", async () => {
    const writes: string[] = [];
    const repository = {
      passwordHash: async () => hashPassword("Jelenlegi-jelszo"),
      changeOwnPassword: async (id: string) => writes.push(id),
    } as unknown as UsersRepository;
    const service = new AccountSettingsService(repository, new LoginThrottle());
    const maliciousInput = {
      currentPassword: "Jelenlegi-jelszo",
      newPassword: "Uj-jelszo-123",
      userId: "other-user",
    };

    await service.changePassword(maliciousInput, "calling-user", {
      email: "calling-user@example.invalid",
      address: "1.1.1.1",
    });

    assert.deepEqual(writes, ["calling-user"]);
  });
});
