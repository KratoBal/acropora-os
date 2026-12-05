import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  describeRetainedDocuments,
  DocumentRetainedException,
  hostDeletionBlock,
  retentionOverrideFor,
  type RetainedDocument,
  type RetentionGuardRow,
} from "./document-retention-guard.js";

/**
 * THE RULE A HOST DELETION AND A DOCUMENT-ROW DELETION ASK (`document-retention-guard.ts`), one case per row of its table. It is NOT the
 * cleanup's rule: the cleanup removes what has expired, a deletion removes what has no claim on the file beyond its host.
 *
 * WHAT TURNS IT RED: a class that is refused but should go (`HOST_LIFETIME`, null, an expired dated class: those must behave exactly as a
 * deletion did before the guard), or one that goes but should stay (a hold, `PERMANENT`, a dated class with a future date or with no date,
 * a class outside the vocabulary).
 */
const NOW = new Date("2026-12-05T12:00:00Z");
const row = (over: Partial<RetentionGuardRow> = {}): RetentionGuardRow => ({
  retentionClass: null,
  retentionUntil: null,
  retentionHoldAt: null,
  retentionHoldReason: null,
  ...over,
});

describe("a gazdatörlés és a sortörlés megőrzési szabálya", () => {
  it("az osztály nélküli és a HOST_LIFETIME sor megy, ugyanúgy, mint az őrző előtt (a tárolt dátum sem számít)", () => {
    assert.equal(hostDeletionBlock(row(), NOW), null);
    assert.equal(
      hostDeletionBlock(row({ retentionClass: "HOST_LIFETIME" }), NOW),
      null,
    );
    assert.equal(
      hostDeletionBlock(
        row({
          retentionClass: "HOST_LIFETIME",
          retentionUntil: new Date("2099-01-01T00:00:00Z"),
        }),
        NOW,
      ),
      null,
    );
  });

  it("a hold tilt, bármilyen osztály mellett, a null és a HOST_LIFETIME mellett is, és a lejárt dátum mellett is", () => {
    const held = {
      retentionHoldAt: new Date("2026-11-01T00:00:00Z"),
      retentionHoldReason: "NAV ellenőrzés",
    };
    for (const retentionClass of [
      null,
      "HOST_LIFETIME",
      "PERMANENT",
      "ACCOUNTING_8Y",
    ])
      assert.match(
        hostDeletionBlock(row({ ...held, retentionClass }), NOW) ?? "",
        /visszatartva 2026\. 11\. 01\. óta: NAV ellenőrzés/,
        String(retentionClass),
      );
    assert.match(
      hostDeletionBlock(
        row({
          ...held,
          retentionClass: "ACCOUNTING_8Y",
          retentionUntil: new Date("2020-01-01T00:00:00Z"),
        }),
        NOW,
      ) ?? "",
      /visszatartva/,
    );
  });

  it("az örök (PERMANENT) osztály tilt, és a mondat a magyar nevét mondja, a kódját nem (acrobot 66517)", () => {
    const reason =
      hostDeletionBlock(row({ retentionClass: "PERMANENT" }), NOW) ?? "";
    assert.equal(reason, "örök megőrzésű, nem jár le");
  });

  it("egyik okban sincs osztálykód: a felhasználónak a magyar név szól (acrobot 66517)", () => {
    const reasons = [
      "PERMANENT",
      "ACCOUNTING_8Y",
      "CLAIM_5Y",
      "TRANSIENT",
      "UJ_OSZTALY",
    ].flatMap((retentionClass) => [
      hostDeletionBlock(row({ retentionClass }), NOW) ?? "",
      hostDeletionBlock(
        row({
          retentionClass,
          retentionUntil: new Date("2034-12-05T00:00:00Z"),
        }),
        NOW,
      ) ?? "",
    ]);
    for (const reason of reasons)
      assert.doesNotMatch(
        reason,
        /PERMANENT|ACCOUNTING_8Y|CLAIM_5Y|TRANSIENT|HOST_LIFETIME|UJ_OSZTALY/,
        reason,
      );
    assert.equal(
      hostDeletionBlock(
        row({
          retentionClass: "ACCOUNTING_8Y",
          retentionUntil: new Date("2034-12-05T00:00:00Z"),
        }),
        NOW,
      ),
      "számviteli (8 éves) megőrzésű, lejár: 2034. 12. 05.",
    );
  });

  it("a lejáratos osztály tilt dátum nélkül és jövőbeli dátummal, és megy, ha a dátum elérkezett (a pontos pillanatban is)", () => {
    for (const retentionClass of ["ACCOUNTING_8Y", "CLAIM_5Y", "TRANSIENT"]) {
      assert.match(
        hostDeletionBlock(row({ retentionClass }), NOW) ?? "",
        /lejárati dátum nélkül/,
        `${retentionClass} dátum nélkül`,
      );
      assert.match(
        hostDeletionBlock(
          row({
            retentionClass,
            retentionUntil: new Date("2026-12-05T12:00:01Z"),
          }),
          NOW,
        ) ?? "",
        /lejár: 2026\. 12\. 05\./,
        `${retentionClass} egy másodperccel a lejárat előtt`,
      );
      assert.equal(
        hostDeletionBlock(row({ retentionClass, retentionUntil: NOW }), NOW),
        null,
        `${retentionClass} a lejárat pillanatában`,
      );
      assert.equal(
        hostDeletionBlock(
          row({
            retentionClass,
            retentionUntil: new Date("2020-01-01T00:00:00Z"),
          }),
          NOW,
        ),
        null,
        `${retentionClass} lejárt`,
      );
    }
  });

  it("a szótáron kívüli osztály tilt és megnevezi magát: nem találgatjuk, mit jelentett", () => {
    assert.match(
      hostDeletionBlock(row({ retentionClass: "UJ_OSZTALY" }), NOW) ?? "",
      /ismeretlen megőrzési osztályú, ezért nem találgatjuk/,
    );
  });
});

describe("a tiltó mondat részlete", () => {
  const doc = (n: number): RetainedDocument => ({
    id: `d${n}`,
    fileName: `lap-${n}.pdf`,
    reason: `ok ${n}`,
    held: false,
    retentionClass: "PERMANENT",
    retentionUntil: null,
  });

  it("legfeljebb három dokumentumot nevez meg (név és ok, azonosító nélkül: acrobot 66517), a többit megszámolja", () => {
    assert.equal(
      describeRetainedDocuments([doc(1), doc(2)]),
      "„lap-1.pdf” (ok 1); „lap-2.pdf” (ok 2)",
    );
    const text = describeRetainedDocuments([1, 2, 3, 4, 5].map(doc));
    assert.ok(text.includes("„lap-3.pdf” (ok 3)"));
    assert.ok(!text.includes("d3"));
    assert.ok(!text.includes("lap-4.pdf"));
    assert.ok(text.endsWith("és még 2 dokumentum"));
  });

  it("a kivétel törzse a mondat mellett a gépi kódot is viszi: sortörlésnél feloldható vagy visszatartott, gazdatörlésnél egyik sem", () => {
    const body = (error: DocumentRetainedException) =>
      error.getResponse() as {
        statusCode: number;
        message: string;
        code: string;
      };
    const overridable = new DocumentRetainedException(
      [doc(1)],
      "A dokumentum",
      {
        rowDeletion: true,
      },
    );
    assert.deepEqual(body(overridable), {
      statusCode: 409,
      message: overridable.message,
      code: "DOCUMENT_RETAINED_OVERRIDABLE",
    });
    assert.equal(overridable.code, "DOCUMENT_RETAINED_OVERRIDABLE");
    assert.equal(
      body(
        new DocumentRetainedException(
          [doc(2), { ...doc(1), held: true }],
          "A dokumentum",
          { rowDeletion: true },
        ),
      ).code,
      "DOCUMENT_RETAINED_HELD",
    );
    assert.equal(
      body(new DocumentRetainedException([doc(1)], "Az eszköz dokumentuma"))
        .code,
      "DOCUMENT_RETAINED",
    );
  });

  it("a sortörlés kivétele 409-es, és ugyanazt a mondatot hordozza", () => {
    const error = new DocumentRetainedException([doc(1)]);
    assert.equal(error.getStatus(), 409);
    assert.equal(
      error.message,
      "A dokumentum megőrzés alatt áll, ezért nem törölhető: „lap-1.pdf” (ok 1).",
    );
  });

  it("a sortörlés kivétele megnevezi, mi oldja fel: indokkal admin törölheti; hold esetén előbb fel kell oldani; a gazdatörlés semmit nem ígér", () => {
    assert.equal(
      new DocumentRetainedException([doc(1)], "A dokumentum", {
        rowDeletion: true,
      }).message,
      "A dokumentum megőrzés alatt áll, ezért nem törölhető: „lap-1.pdf” (ok 1). Tulajdonos vagy adminisztrátor indok megadásával törölheti.",
    );
    assert.equal(
      new DocumentRetainedException(
        [{ ...doc(1), held: true }],
        "A dokumentum",
        { rowDeletion: true },
      ).message,
      "A dokumentum megőrzés alatt áll, ezért nem törölhető: „lap-1.pdf” (ok 1). A visszatartást előbb fel kell oldani.",
    );
    assert.ok(
      !new DocumentRetainedException(
        [doc(1)],
        "Az eszköz dokumentuma",
      ).message.includes("Adminisztrátor"),
      "a gazdatörlés nem írható felül, tehát nem is ígér feloldást",
    );
  });
});

describe("ki írhatja felül a megőrzést egy sortörlésnél", () => {
  const internal = { role: "ADMIN", customerId: null, supplierId: null };

  it("a belső OWNER és ADMIN indokkal igen, és az indok levágva kerül tovább", () => {
    assert.deepEqual(retentionOverrideFor(internal, "  hibás feltöltés  "), {
      reason: "hibás feltöltés",
      actorRole: "ADMIN",
    });
    assert.deepEqual(
      retentionOverrideFor({ ...internal, role: "OWNER" }, "hibás feltöltés"),
      { reason: "hibás feltöltés", actorRole: "OWNER" },
    );
  });

  it("indok nélkül, üres vagy csak szóközös indokkal senki nem", () => {
    for (const reason of [undefined, "", "   "])
      assert.equal(retentionOverrideFor(internal, reason), undefined);
  });

  it("minden más szerep nem, és a partnerhez vagy szállítóhoz kötött fiók sem, még ADMIN szereppel sem", () => {
    for (const role of [
      "MANAGER",
      "SALES",
      "SERVICE",
      "VIEWER",
      "PARTNER_SERVICE",
    ])
      assert.equal(
        retentionOverrideFor({ ...internal, role }, "hibás feltöltés"),
        undefined,
        role,
      );
    assert.equal(
      retentionOverrideFor(
        { ...internal, customerId: "c1" },
        "hibás feltöltés",
      ),
      undefined,
    );
    assert.equal(
      retentionOverrideFor(
        { ...internal, supplierId: "s1" },
        "hibás feltöltés",
      ),
      undefined,
    );
  });
});
