import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  keepsContractJobOperationId,
  newContractJobOperationId,
} from "./contract-job-operation";

describe("contract job operation id", () => {
  it("két hívás két különböző, a szerver hosszhatárán belüli kulcsot ad", () => {
    const first = newContractJobOperationId();
    const second = newContractJobOperationId();
    expect(first).not.toBe(second);
    // CreateContractJobDto: @MinLength(8) @MaxLength(100)
    expect(first.length).toBeGreaterThanOrEqual(8);
    expect(first.length).toBeLessThanOrEqual(100);
  });

  it("elveszett válasz után a kulcs marad, a szerver elutasítása után új kell", () => {
    // what a broken connection is through the real client
    expect(keepsContractJobOperationId(new ApiError("Nincs hálózat", 0))).toBe(
      true,
    );
    expect(keepsContractJobOperationId(new ApiError("Belső hiba", 500))).toBe(
      true,
    );
    expect(
      keepsContractJobOperationId(new ApiError("Elfogyott az alkalom", 409)),
    ).toBe(false);
  });
});
