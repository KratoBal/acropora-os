import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";

import { UpdateProductDto } from "./dto/update-product.dto.js";
import { UpdateProductNamesDto } from "./dto/update-product-names.dto.js";

/*
  MI PIROSIT (kartya 20b0dd47, S2): a nev szokozokkal megy tovabb (a repository mar nem tudja, mi volt az eredeti); egy
  200 karakternel hosszabb nev atmegy; a null (torles) elutasitva; egy nem szoveg (szam, tomb) atmegy; a ket nyelv
  felcserelve (egy nev egy masik mezobe kerul).
*/
const dto = (body: Record<string, unknown>) =>
  plainToInstance(UpdateProductDto, body);
const invalid = (body: Record<string, unknown>) =>
  validateSync(dto(body)).length > 0;

describe("az UpdateProductDto nev-mezoi", () => {
  it("a szoveget a szokozok nelkul adja tovabb, mezonkent a sajat helyen", () => {
    const value = dto({
      magyarNev: "  Szarvkorall ",
      angolNev: " Staghorn coral",
      nemetNev: "Hirschgeweihkoralle  ",
    });
    assert.equal(value.magyarNev, "Szarvkorall");
    assert.equal(value.angolNev, "Staghorn coral");
    assert.equal(value.nemetNev, "Hirschgeweihkoralle");
    assert.equal(
      invalid({ magyarNev: "x", angolNev: "y", nemetNev: "z" }),
      false,
    );
  });

  it("a null (torles) es a hianyzo mezo rendben van", () => {
    assert.equal(invalid({ nemetNev: null }), false);
    assert.equal(invalid({}), false);
  });

  it("a 200 karakternel hosszabb nevet elutasitja, a pontosan 200-at nem", () => {
    assert.equal(invalid({ angolNev: "a".repeat(200) }), false);
    assert.equal(invalid({ angolNev: "a".repeat(201) }), true);
    // a szokozok a hossz mérese elott leesnek
    assert.equal(invalid({ angolNev: ` ${"a".repeat(200)} ` }), false);
  });

  it("a nem szoveget elutasitja", () => {
    for (const bad of [5, true, ["x"], { a: 1 }])
      assert.equal(invalid({ magyarNev: bad }), true);
  });
});

/*
  A KULON NEV-DTO (kartya 20b0dd47, `PATCH /products/:id/names`): ugyanazok a szabalyok, mint az UpdateProductDto nev-mezoin.
  MI PIROSIT: a szoveg szokozokkal megy tovabb; a hosszkorlat elmarad; a null (torles) elutasitva; egy nem szoveg atmegy;
  a termek mas mezoje (name) a nev-DTO-n at nem tiltott a DTO szintjen: az ismeretlen mezot a globalis ValidationPipe (whitelist + forbidNonWhitelisted, app.configuration.ts) utasitja el, nem ez a spec.
*/
describe("az UpdateProductNamesDto", () => {
  const names = (body: Record<string, unknown>) =>
    plainToInstance(UpdateProductNamesDto, body);
  const bad = (body: Record<string, unknown>) =>
    validateSync(names(body)).length > 0;

  it("a szoveget a szokozok nelkul adja tovabb, a null es a hianyzo rendben van", () => {
    const value = names({ magyarNev: "  Szarvkorall ", nemetNev: null });
    assert.equal(value.magyarNev, "Szarvkorall");
    assert.equal(bad({ magyarNev: "x", angolNev: "y", nemetNev: null }), false);
    assert.equal(bad({}), false);
  });

  it("a 200 karakternel hosszabb nevet es a nem szoveget elutasitja", () => {
    assert.equal(bad({ angolNev: "a".repeat(200) }), false);
    assert.equal(bad({ angolNev: "a".repeat(201) }), true);
    for (const wrong of [5, true, ["x"], { a: 1 }])
      assert.equal(bad({ nemetNev: wrong }), true);
  });
});

/*
  THE LENGTH OF THE TWO DESCRIPTIONS (card 33dcdc59). What turns this red: the
  old limit of 5000 back on either field (nine live texts are longer, the
  longest is 7114), no limit at all, or clearing a text (null) refused.
*/
describe("the two descriptions of UpdateProductDto", () => {
  for (const field of ["description", "descriptionLong"])
    it(`${field}: takes a real long text and null, not one without a limit`, () => {
      assert.equal(invalid({ [field]: "x".repeat(7114) }), false);
      assert.equal(invalid({ [field]: null }), false);
      assert.equal(invalid({ [field]: "x".repeat(20_001) }), true);
      assert.equal(invalid({ [field]: 7 }), true);
    });
});
