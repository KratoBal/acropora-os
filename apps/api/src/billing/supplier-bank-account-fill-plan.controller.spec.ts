import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MissingInvoicesService } from "../missing-invoices/missing-invoices.service.js";
import { SupplierAccountFillPlanController } from "./supplier-bank-account-fill-plan.controller.js";

/*
  ONE RUN AT A TIME (barracuda on #3447, acrobot 70915). MI PIROSÍT: ha egy második kérés, amíg az első fut, új számítást indít; ha a
  két kérés nem ugyanazt kapja; ha egy elbukott futás bent hagyja a zárat (a következő kérés sosem futna); ha a futás vége után egy új
  kérés nem indít újat. The run is stopped at its first step (the pairs) with a controlled promise, so no database is touched.
*/
describe("the supplier fill plan endpoint runs one at a time", () => {
  const controller = () => {
    const calls: {
      resolve: (value: never) => void;
      reject: (e: Error) => void;
    }[] = [];
    const missing = {
      pairedSupplierDebits: () =>
        new Promise<never>((resolve, reject) =>
          calls.push({ resolve, reject }),
        ),
    } as unknown as MissingInvoicesService;
    return {
      controller: new SupplierAccountFillPlanController(missing),
      calls,
    };
  };

  it("a second call while the first runs starts nothing and gets the same outcome", async () => {
    const { controller: c, calls } = controller();
    const first = c.plan();
    const second = c.plan();
    assert.equal(first, second);
    await Promise.resolve();
    assert.equal(calls.length, 1);
    calls[0]!.reject(new Error("pairs failed"));
    await assert.rejects(first, /pairs failed/);
    await assert.rejects(second, /pairs failed/);
  });

  it("a failed run releases the lock: the next call runs again", async () => {
    const { controller: c, calls } = controller();
    const first = c.plan();
    await Promise.resolve();
    calls[0]!.reject(new Error("first"));
    await assert.rejects(first, /first/);
    const next = c.plan();
    await Promise.resolve();
    assert.equal(calls.length, 2);
    assert.notEqual(next, first);
    calls[1]!.reject(new Error("second"));
    await assert.rejects(next, /second/);
  });
});
