import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";
import type { NavTaxpayerLookupResult } from "@acropora/types";

import type { NavTaxpayerService } from "../nav/nav-taxpayer.service.js";
import { WebshopTaxController } from "./webshop-tax.controller.js";

const FOUND: NavTaxpayerLookupResult = {
  valid: true,
  data: {
    name: "Minta Kft.",
    taxNumber: "10773381-2-44",
    address: {
      postalCode: "1111",
      city: "Budapest",
      line1: "Minta utca 7.",
      country: "HU",
    },
  },
};

const rig = () => {
  const asked: string[] = [];
  const service = {
    lookup: async (taxNumber: string) => (asked.push(taxNumber), FOUND),
  } as unknown as NavTaxpayerService;
  return { controller: new WebshopTaxController(service), asked };
};

/**
 * WHAT TURNS THIS RED: a malformed number (shape or check digit) reaching NAV; NAV being asked with the dashes instead of the bare core; the answer being
 * changed on the way (the shop must get exactly what the OS's own forms get).
 */
describe("WebshopTaxController", () => {
  it("asks NAV with the bare core of a well-formed number and returns its answer as is", async () => {
    const { controller, asked } = rig();
    assert.deepEqual(await controller.lookup("10773381-2-44"), FOUND);
    assert.deepEqual(asked, ["10773381"]);
  });

  it("refuses a malformed number with a 400 and asks NAV nothing", async () => {
    const { controller, asked } = rig();
    for (const rossz of ["10773382", "1077338", "abc", "10773381-9-44", ""])
      await assert.rejects(
        controller.lookup(rossz),
        BadRequestException,
        rossz,
      );
    assert.deepEqual(asked, []);
  });
});
