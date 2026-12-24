import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  contractJobPartlyDone,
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

  it("a részben kész válasz a kódjáról ismerhető fel, és a kulcs megmarad", () => {
    const partly = new ApiError(
      "Létrejött: …",
      503,
      "CONTRACT_JOB_PARTLY_DONE",
    );
    expect(contractJobPartlyDone(partly)).toBe(true);
    expect(keepsContractJobOperationId(partly)).toBe(true);
    expect(contractJobPartlyDone(new ApiError("Foglalt.", 503))).toBe(false);
    expect(contractJobPartlyDone(new Error("hiba"))).toBe(false);
  });
});
