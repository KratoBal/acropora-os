import "reflect-metadata";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it, mock } from "node:test";

import PDFDocument from "pdfkit";

import { registerEmbeddedPdfFont } from "../../documents/pdf/branded-document.js";
import { GoogleReadonlyError } from "../../integrations/google/google-readonly.client.js";
import type { SupplierInvoiceImportService } from "../../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import type {
  CollectedDocumentInput,
  InvoiceCollectionRepository,
} from "./invoice-collection.repository.js";
import {
  INVOICE_COLLECTION_RULES_VERSION,
  unmatchedRetryDue,
} from "./invoice-collection.config.js";
import type { KnownInvoiceFacts } from "./invoice-corroboration.js";
import type { CardDebit, KnownInvoiceNumber } from "./invoice-text.js";
import type { LetterClassJevService } from "./letter-class-jev.service.js";
import type { SupplierRule } from "./supplier-rule.js";
import type { SupplierRulesRepository } from "./supplier-rules.repository.js";
import {
  INVOICE_COLLECTION_HEARTBEAT_MS,
  InvoiceCollectionService,
  sameContentVerdict,
  type GoogleClientFactory,
} from "./invoice-collection.service.js";
import { STALE_RUN_AFTER_MS } from "./invoice-collection.repository.js";

function pdf(lines: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument({ size: "A4", margin: 20 });
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    registerEmbeddedPdfFont(doc).fontSize(10);
    lines.forEach((line, i) => doc.text(line, 30, 40 + i * 16));
    doc.end();
  });
}

const KEY = { CLIENT_ID: "c", CLIENT_SECRET: "s", REFRESH_TOKEN: "r" };
const env = (prefixes: string[], extra: Record<string, string> = {}) => ({
  INVOICE_COLLECTION_ENABLED: "true",
  ...Object.fromEntries(
    prefixes.flatMap((prefix) =>
      Object.entries(KEY).map(([name, value]) => [`${prefix}_${name}`, value]),
    ),
  ),
  ...extra,
});

/**
 * The files that were tied to something (stored as ordinary collected
 * documents), and the ones stored for a person to assign (`UNASSIGNED`; acrobot
 * 35522/35529). An untied invoice-looking PDF used to be dropped; it is kept.
 */
const tied = (stored: CollectedDocumentInput[]) =>
  stored.filter((document) => !document.unassigned);
const untied = (stored: CollectedDocumentInput[]) =>
  stored.filter((document) => document.unassigned === true);

function setup(input: {
  environment: NodeJS.ProcessEnv;
  messages: Record<string, { fileName: string; buffer: Buffer }[]>;
  /** a Drive-mappa PDF-jei (alapból üres) */
  drive?: { id: string; name: string; buffer: Buffer }[];
  /** a levelek tárgya, levélazonosító szerint (alapból nincs) */
  subjects?: Record<string, string>;
  seen?: string[];
  known?: Buffer[];
  /** a már TÁROLT, de még nem párosodott (`UNASSIGNED`) példányok tartalma */
  unassigned?: Buffer[];
  /** a promote közben döntöttek róla: null a visszatérése */
  promoteDecided?: boolean;
  /** the Expected arrivals watcher's MAILBOX copies of the same bytes (status, kind): no review state */
  mailboxCopies?: { buffer: Buffer; status: string; kind: string | null }[];
  failingUser?: string;
  failingCode?: string;
  failingDetail?: string;
  nav?: Record<string, string[]>;
  /** az összes ismert bejövő szám, szállítótól függetlenül (`knownNumbers`) */
  knownInvoices?: KnownInvoiceNumber[];
  /**
   * az ismert számla jelei a kötés második jeléhez; alapból a szállító neve a
   * feladó tartományával egyezik (szamla@szallito.hu), tehát a kötés megáll
   */
  facts?: KnownInvoiceFacts;
  /** a levél feladója (alapból szamla@szallito.hu) */
  sender?: string;
  /** the mail's `Authentication-Results` headers; by default Gmail verifies the sender, `[]` is a mail without any */
  authenticationResults?: string[];
  /** the mailbox sent the mail itself */
  sentByMailbox?: boolean;
  /** what the supplier's adapter reads; without it no adapter knows the file */
  adapter?: Record<string, unknown>;
  debits?: string[];
  cardDebits?: CardDebit[];
  retryDue?: boolean;
  /** the rules version changed since the last complete run (`rulesChanged`); false by default */
  rulesChanged?: boolean;
  /** az újraolvasás-döntés addig vár, amíg ez fel nem oldódik (a futás közepe) */
  retryDueGate?: Promise<boolean>;
  /** az újraolvasás-döntés hibát dob: a forrásokon kívüli hiba */
  retryDueThrows?: boolean;
  /** a fájlok korábbi ítélete, a száraz újraértékelés ehhez méri */
  before?: string | null;
  /** a már tárolt dokumentumok számlaszám szerint */
  storedNumbers?: Record<string, { fileName: string; origin: string }[]>;
  /** az ismert szállító szabályai; hiányában a szolgáltatás nem kap szabály-tárolót */
  supplierRules?: SupplierRule[];
  /** a szabály alá eső PDF a már tárolt, még nem párosodott példány tartalma is (újraolvasás) */
  /** a nyugta főszámlája számlaszám szerint (alapból nincs) */
  receiptOwners?: Record<string, string>;
  /** a Jev levél-besorolója (4. szelet); hiányában nincs javaslat */
  classify?: (letter: {
    fileName: string;
    source: string;
    externalId: string;
  }) => Promise<unknown>;
}) {
  const classified: string[] = [];
  const accepted: Record<string, unknown>[] = [];
  const stored: CollectedDocumentInput[] = [];
  const promoted: { id: string; document: CollectedDocumentInput }[] = [];
  const held: { id: string; document: CollectedDocumentInput }[] = [];
  const refreshed: { id: string; textReading: object; payee: string }[] = [];
  const recorded: string[] = [];
  const reasons: string[] = [];
  const fetched: string[] = [];
  const started: string[] = [];
  const touched: string[] = [];
  const finished: (string | null)[] = [];
  const failedFlags: boolean[] = [];
  const seenFlags: boolean[] = [];
  const sameContentFlags: boolean[] = [];
  const gaps: (number | undefined)[] = [];
  const knownShas = new Set(
    (input.known ?? []).map((b) =>
      createHash("sha256").update(b).digest("hex"),
    ),
  );
  const unassignedShas = new Set(
    (input.unassigned ?? []).map((b) =>
      createHash("sha256").update(b).digest("hex"),
    ),
  );
  const repository = {
    seen: async (
      _source: string,
      ids: readonly string[],
      retry: boolean,
      retrySameContent = false,
    ) => {
      seenFlags.push(retry);
      sameContentFlags.push(retrySameContent);
      return new Set(ids.filter((id) => (input.seen ?? []).includes(id)));
    },
    rulesChanged: async () => input.rulesChanged ?? false,
    unmatchedRetryDue: async () => {
      if (input.retryDueThrows) throw new Error("adatbázis nem érhető el");
      return input.retryDueGate ?? input.retryDue ?? true;
    },
    touchRun: async (id: string) => void touched.push(id),
    verdictOf: async () => input.before ?? null,
    documentsByContent: async (sha: string) => [
      ...(input.mailboxCopies ?? [])
        .filter(
          (c) => createHash("sha256").update(c.buffer).digest("hex") === sha,
        )
        .map((c, i) => ({
          id: `doc-mailbox-${i}`,
          reviewState: null,
          status: c.status,
          kind: c.kind,
          origin: "MAILBOX",
        })),
      ...(knownShas.has(sha)
        ? [
            {
              id: "doc-known",
              reviewState: null,
              status: "READ",
              kind: "INVOICE",
              origin: "COLLECTED_MAIL",
            },
          ]
        : []),
      ...(unassignedShas.has(sha)
        ? [
            {
              id: "doc-unassigned",
              reviewState: "UNASSIGNED",
              status: "READ",
              kind: "INVOICE",
              origin: "COLLECTED_MAIL",
            },
          ]
        : []),
    ],
    refreshUnassignedReading: async (
      id: string,
      textReading: object,
      payee: string,
    ) => void refreshed.push({ id, textReading, payee }),
    holdForSender: async (id: string, document: CollectedDocumentInput) =>
      void held.push({ id, document }),
    promote: async (id: string, document: CollectedDocumentInput) => {
      if (input.promoteDecided) return null;
      promoted.push({ id, document });
      return id;
    },
    receiptOwner: async (n: string) => input.receiptOwners?.[n] ?? null,
    sameNumberDocuments: async (n: string) => input.storedNumbers?.[n] ?? [],
    navNumbers: async (base: string) => input.nav?.[base] ?? [],
    knownNumbers: async () => input.knownInvoices ?? [],
    knownInvoiceFacts: async () =>
      input.facts ?? { grossCents: [], supplierNames: ["Szallito Kft"] },
    ownAccounts: async () => ["1170900220624460"],
    debitNarratives: async () => input.debits ?? [],
    cardDebits: async () => input.cardDebits ?? [],
    record: async (
      _source: string,
      id: string,
      fileName: string,
      verdict: string,
      _sha256?: string | null,
      reason?: string | null,
    ) => {
      recorded.push(`${id}/${fileName}:${verdict}`);
      reasons.push(`${id}/${fileName}:${verdict}:${reason ?? ""}`);
    },
    store: async (document: CollectedDocumentInput) => {
      stored.push(document);
      return `doc-${stored.length}`;
    },
    startRun: async () => {
      started.push("run-1");
      return "run-1";
    },
    finishRun: async (
      _id: string,
      _counts: unknown,
      error: string | null,
      failed: boolean,
    ) => {
      finished.push(error);
      failedFlags.push(failed);
    },
  } as unknown as InvoiceCollectionRepository;
  const google: GoogleClientFactory = (settings) => ({
    gmailMessageIds: async (user: string) => {
      gaps.push(settings.requestGapMs);
      if (user === input.failingUser)
        throw new GoogleReadonlyError(
          input.failingCode ?? "GOOGLE_AUTH_FAILED",
          input.failingDetail ?? null,
        );
      return Object.keys(input.messages);
    },
    gmailPdfMessage: async (_user: string, id: string) => {
      fetched.push(id);
      return {
        id,
        receivedAt: null,
        subject: input.subjects?.[id] ?? null,
        sender: input.sender ?? "szamla@szallito.hu",
        authenticationResults: input.authenticationResults ?? [
          `mx.google.com; dmarc=pass header.from=${(input.sender ?? "szamla@szallito.hu").split("@")[1]!}`,
        ],
        sentByMailbox: input.sentByMailbox ?? false,
        pdfs: input.messages[id]!,
        skippedTooLarge: 0,
      };
    },
    driveFolderPdfs: async () =>
      (input.drive ?? []).map((file) => ({
        id: file.id,
        name: file.name,
        modifiedAt: null,
        sizeBytes: file.buffer.length,
      })),
    driveFile: async (id: string) =>
      input.drive?.find((file) => file.id === id)?.buffer ?? Buffer.alloc(0),
  });
  const reader = {
    read: async () => {
      if (input.adapter) return input.adapter;
      throw new Error("ismeretlen szállító");
    },
  } as unknown as SupplierInvoiceImportService;
  return {
    collection: new InvoiceCollectionService(
      repository,
      reader,
      google,
      input.environment,
      input.classify
        ? ({
            classify: async (letter: {
              fileName: string;
              source: string;
              externalId: string;
            }) => {
              classified.push(`${letter.externalId}/${letter.fileName}`);
              return input.classify!(letter);
            },
          } as unknown as LetterClassJevService)
        : null,
      input.supplierRules
        ? ({
            activeRules: async () => input.supplierRules!,
            recordAccepted: async (entry: Record<string, unknown>) => {
              accepted.push(entry);
              return true;
            },
          } as unknown as SupplierRulesRepository)
        : null,
    ),
    accepted,
    classified,
    stored,
    promoted,
    held,
    refreshed,
    recorded,
    reasons,
    started,
    touched,
    fetched,
    finished,
    failedFlags,
    seenFlags,
    sameContentFlags,
    gaps,
  };
}

// Ami pirosít: ha a nem számlának látszó PDF tartalma tárolódna; ha egy már
// meglévő tartalom másodszor is bekerülne; ha egy látott levél újra letöltődne;
// ha egy forrás hibája a többit megállítaná; ha a kapcsoló nélkül futna.
describe("InvoiceCollectionService", () => {
  it("stores an invoice whose supplier's NAV number is in its text, and only counts the rest", async () => {
    const invoice = await pdf([
      "SZÁMLA",
      "Eladó: Szállító Kft., adószám: 12345678-2-42",
      "Vevő: Acropora Kft., adószám: 23916229-2-13",
      "Számla sorszáma: SZ-2026/0815",
    ]);
    const leaflet = await pdf([
      "Őszi akció",
      "Minden termék 20% kedvezménnyel",
    ]);
    // a saját kimenő számlánk: a NAV bejövő sorai közt nincs, tehát nem tárolódik
    const ours = await pdf([
      "SZÁMLA",
      "Eladó: Acropora Kft., adószám: 23916229-2-13",
      "Vevő: Vevő Bt., adószám: 87654321-2-41",
      "Számla sorszáma: ACRW-2026-00439",
      "Bankszámlaszám: 11709002-20624460-00000000",
    ]);
    // egy szállító számlája, amit se illesztő, se NAV-sor nem ismer
    const unknown = await pdf([
      "Invoice",
      "Supplier VAT: DE152405660",
      "Invoice number: RE67456",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "szamla.pdf", buffer: invoice },
          { fileName: "akcio.pdf", buffer: leaflet },
          { fileName: "E-ACRW-2026-00439.pdf", buffer: ours },
          { fileName: "RE67456.pdf", buffer: unknown },
        ],
      },
      nav: { "12345678": ["SZ-2026/0815"] },
    });
    const counts = await collection.run("MANUAL");
    assert.deepEqual(
      tied(stored).map((d) => [
        d.source,
        d.fileName,
        d.kind,
        d.payee,
        d.read,
        d.textReading,
      ]),
      [
        [
          "INFO_MAIL",
          "szamla.pdf",
          "INVOICE",
          "COMPANY",
          false,
          {
            invoiceNumber: "SZ-2026/0815",
            numberFrom: "NAV",
            supplierTaxNumber: "12345678-2-42",
            sellerName: "Szállító Kft.",
          },
        ],
      ],
    );
    // the supplier's invoice nothing ties is KEPT for a person (its verdict row
    // is written with the document, not through `record`)
    assert.deepEqual(
      untied(stored).map((d) => [
        d.fileName,
        d.kind,
        d.payee,
        d.read,
        d.textReading,
      ]),
      [
        [
          "RE67456.pdf",
          "INVOICE",
          "NOT_COMPANY",
          false,
          {
            invoiceNumber: "RE67456",
            numberFrom: "LABEL",
            supplierTaxNumber: "DE152405660",
          },
        ],
      ],
    );
    assert.deepEqual(recorded, [
      "m-1/akcio.pdf:NOT_INVOICE",
      "m-1/E-ACRW-2026-00439.pdf:OWN_INVOICE",
    ]);
    assert.deepEqual(
      [
        counts.filesSeen,
        counts.storedCount,
        counts.notInvoiceCount,
        counts.unmatchedCount,
        counts.ownInvoiceCount,
      ],
      [4, 1, 1, 1, 1],
    );
  });

  it("stores a foreign invoice whose number a debit narrative names, and only that", async () => {
    // Amblard, éles 2026-10-01: francia számla, nincs a NAV-ban; a közlemény
    // szó szerint megnevezi. A jóváírás közleménye a saját kimenő számlánk.
    const foreign = await pdf([
      "FACTURE / INVOICE",
      "Amblard SAS, TVA FR12345678901",
      "Client: Acropora Kft., VAT HU23916229",
      "Facture N° F2602896",
    ]);
    const unpaid = await pdf([
      "FACTURE / INVOICE",
      "Autre SAS, TVA FR98765432109",
      "Facture N° F2609999",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "F2602896.PDF", buffer: foreign },
          { fileName: "F2609999.PDF", buffer: unpaid },
        ],
      },
      debits: [
        "485,40 EUR F2602896 34 chemin de Berniquaut FR7630003004730002571158",
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      tied(stored).map((d) => [d.fileName, d.payee, d.textReading]),
      [
        [
          "F2602896.PDF",
          "COMPANY",
          {
            invoiceNumber: "F2602896",
            numberFrom: "LABEL",
            supplierTaxNumber: "FR12345678901",
            bankReference: "F2602896",
          },
        ],
      ],
    );
    assert.deepEqual(
      untied(stored).map((d) => [d.fileName, d.payee]),
      [["F2609999.PDF", "NOT_COMPANY"]],
    );
    assert.deepEqual(recorded, []);
  });

  // FleetCor (acrobot 26153, 2026-10-04): the debit narrative carries our
  // customer id, the same every month. MI PIROSIT: ha a banki hivatkozas aga a
  // cimkezett ugyfel-azonositot szamlaszamnak irja (BANK).
  it("a customer id the debit quotes stays a bank reference, never the invoice number", async () => {
    const fleetcor = await pdf([
      "Számla - Eredeti példány",
      "Ügyfélazonosító szám: HU00008659",
      "FleetCor Hungary Kft. Adószám: 25103272-2-42",
      "Vevő: Acropora Kft. Adószám: 23916229-2-42",
    ]);
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "1328810_HU0000865961148_2026.pdf", buffer: fleetcor },
        ],
      },
      debits: ["67.803,00 HUF FLEETCOR HUNGARY KFT HU00008659"],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => d.textReading),
      [
        {
          invoiceNumber: null,
          sellerName: "FleetCor Hungary Kft.",
          numberFrom: null,
          supplierTaxNumber: "25103272-2-42",
          bankReference: "HU00008659",
        },
      ],
    );
  });

  it("keeps our own invoice out even when a refund debit quotes its number", async () => {
    // a vevoi visszautalas terhelese a SAJAT kimeno szamlank szamat idezi: a
    // banki hivatkozas aga nem tarolhatja el szallitoi szamlakent
    const ours = await pdf([
      "SZÁMLA",
      "Eladó: Acropora Kft., adószám: 23916229-2-13",
      "Vevő: Vevő Bt., adószám: 87654321-2-41",
      "Számla sorszáma: ACRW-2026-00440",
      "Bankszámlaszám: 11709002-20624460-00000000",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: { "m-1": [{ fileName: "ACRW-2026-00440.pdf", buffer: ours }] },
      debits: ["Visszautalás ACRW-2026-00440 Vevő Bt."],
    });
    await collection.run("MANUAL");
    assert.deepEqual(stored, []);
    assert.deepEqual(recorded, ["m-1/ACRW-2026-00440.pdf:OWN_INVOICE"]);
  });

  it("stores a NAV-less subscription invoice its card payment fits, with the payment's amount and partner (Hetzner)", async () => {
    const invoice = await pdf([
      "Hetzner Online GmbH Industriestr. 25 91710 Gunzenhausen Germany",
      "Acropora Kft.",
      "VAT Reg. No.: HU23916229",
      "Invoice no.: 089001181580",
      "Total | 46.64 EUR",
    ]);
    const other = await pdf([
      "INVOICE",
      "Hetzner Online GmbH",
      "Invoice no.: 1",
      "Total 1.00 EUR",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "Hetzner_2026-09-05_089001181580.pdf", buffer: invoice },
          { fileName: "Hetzner_masik.pdf", buffer: other },
        ],
      },
      cardDebits: [
        {
          id: "bt-hetzner",
          bookingDate: "2026-09-09",
          counterpartyName: "HETZNER ONLINE GMBH",
          amount: "17113",
          currency: "HUF",
          original: { amount: "46.64", currency: "EUR" },
        },
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      tied(stored).map((d) => [
        d.fileName,
        (d.textReading as { cardPayment?: unknown } | null)?.cardPayment,
      ]),
      [
        [
          "Hetzner_2026-09-05_089001181580.pdf",
          {
            amount: "46.64",
            currency: "EUR",
            partner: "HETZNER ONLINE GMBH",
            debitIds: ["bt-hetzner"],
          },
        ],
      ],
    );
    assert.deepEqual(
      untied(stored).map((d) => d.fileName),
      ["Hetzner_masik.pdf"],
    );
    assert.deepEqual(recorded, []);
  });

  it("skips the payment reminder but stores the invoice attached next to it (De Jong, 2026-09-24)", async () => {
    const reminder = await pdf([
      "De Jong Marinelife B.V.",
      "Spijksesteeg 2 A, 4212 SPIJK",
      "2nd REMINDER",
      "Our records show that invoice 26007910 is still open.",
      "IBAN NL30RABO0322265428",
    ]);
    const invoice = await pdf([
      "INVOICE",
      "De Jong Marinelife B.V., VAT NL001234567B01",
      "Customer: Acropora Kft., VAT HU23916229",
      "Invoice number 26007910",
      "IBAN NL30RABO0322265428",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "Second reminder 11069-26007910.pdf", buffer: reminder },
          { fileName: "inv26007910.pdf", buffer: invoice },
        ],
      },
      debits: [
        "1.703,08 EUR 26007910 Spijksesteeg 2 A RABONL2U NL30RABO0322265428 De Jong Marinelife B.V. 4212 SPIJK,",
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [
        d.fileName,
        (d.textReading as { bankReference?: string } | null)?.bankReference,
      ]),
      [["inv26007910.pdf", "26007910"]],
    );
    assert.deepEqual(recorded, [
      "m-1/Second reminder 11069-26007910.pdf:NOT_INVOICE",
    ]);
  });

  it("does not store an offer that quotes an invoice number the bank paid (acrobot 25784)", async () => {
    // a fájlnév semmit nem árul el: a CÍM dönt
    const offer = await pdf([
      "De Jong Marinelife B.V.",
      "Quotation #Q-2026/0412",
      "Customer: Acropora Kft., VAT HU23916229",
      "Following invoice 26007910, total 1.703,08 EUR",
      "IBAN NL30RABO0322265428",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: { "m-1": [{ fileName: "doc0412.pdf", buffer: offer }] },
      debits: [
        "1.703,08 EUR 26007910 Spijksesteeg 2 A RABONL2U NL30RABO0322265428 De Jong Marinelife B.V. 4212 SPIJK,",
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(stored, []);
    assert.deepEqual(recorded, ["m-1/doc0412.pdf:NOT_INVOICE"]);
  });

  it("never takes the supplier's IBAN for the invoice's bank reference", async () => {
    // a szállító IBAN-ja minden fizetésének közleményében ott áll
    const statement = await pdf([
      "INVOICE",
      "De Jong Marinelife B.V.",
      "Invoice number 26009999",
      "IBAN NL30RABO0322265428",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: { "m-1": [{ fileName: "doc.pdf", buffer: statement }] },
      debits: [
        "1.703,08 EUR 26007910 Spijksesteeg 2 A RABONL2U NL30RABO0322265428 De Jong",
      ],
    });
    await collection.run("MANUAL");
    // nothing ties it (the IBAN is not a reference): kept UNASSIGNED, not tied
    assert.deepEqual(tied(stored), []);
    assert.deepEqual(
      untied(stored).map((d) => d.fileName),
      ["doc.pdf"],
    );
    assert.deepEqual(recorded, []);
  });

  it("stores an invoice whose order number the debit narrative names, keeping its own number", async () => {
    // Fauna Marin, éles 2026-10-01: a fizetés a rendelésszámot (20144304)
    // nevezi meg, a számla száma 40142365, a rendelésszám „Auftragsnr.” alatt
    // áll a számlán. Az összeg és a dátum (pont, vessző) nem hivatkozás.
    const invoice = await pdf([
      "Rechnung 40142365",
      "Fauna Marin GmbH, USt-IdNr. DE812345678",
      "Kunden-Nr. | Auftragsnr. | Datum | Betrag",
      "33620 | 20144304 | 18.09.2026 | 1.698,58",
    ]);
    const other = await pdf([
      "Rechnung 40199999",
      "Fauna Marin GmbH, USt-IdNr. DE812345678",
      "Datum 17.09.2026 | Betrag 1.698,58",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          {
            fileName: "Rechnung 40142365 - Kunden-Nr. 33620.pdf",
            buffer: invoice,
          },
          { fileName: "Rechnung 40199999.pdf", buffer: other },
        ],
      },
      debits: [
        "1.698,58 EUR 20144304 Gottlieb-Binder-Str. 9 DE55603900000376285001 Fauna Marin Gmbh",
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      tied(stored).map((d) => [
        d.fileName,
        (d.textReading as { bankReference?: string } | null)?.bankReference,
      ]),
      [["Rechnung 40142365 - Kunden-Nr. 33620.pdf", "20144304"]],
    );
    assert.deepEqual(
      untied(stored).map((d) => d.fileName),
      ["Rechnung 40199999.pdf"],
    );
    assert.deepEqual(recorded, []);
  });

  it("skips a content it already has and a mail it has already read", async () => {
    const invoice = await pdf(["Számla", "Számlaszám: A-1"]);
    const { collection, stored, recorded, fetched } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-old": [{ fileName: "a.pdf", buffer: invoice }],
        "m-new": [{ fileName: "a-masolat.pdf", buffer: invoice }],
      },
      seen: ["m-old"],
      known: [invoice],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      [fetched, stored.length, recorded],
      [["m-new"], 0, ["m-new/a-masolat.pdf:DUPLICATE"]],
    );
  });

  it("goes on with balazs@ when info@'s key fails, and names the failed source on the run", async () => {
    const invoice = await pdf([
      "Invoice",
      "Supplier VAT: 12345678-2-42",
      "Invoice number: X-7701",
    ]);
    const { collection, stored, finished, failedFlags } = setup({
      environment: env(["GMAIL_FOXPOST", "GMAIL_BALAZS"]),
      messages: { "m-1": [{ fileName: "x.pdf", buffer: invoice }] },
      failingUser: "info@acropora.hu",
      nav: { "12345678": ["X-7701"] },
    });
    await collection.run("SCHEDULED");
    assert.deepEqual(
      [stored.map((d) => d.source), finished, failedFlags],
      [["BALAZS_MAIL"], ["INFO_MAIL:GOOGLE_AUTH_FAILED"], [true]],
    );
  });

  it("stores a known invoice even when our bank account stands in it", async () => {
    // például egy csoportos beszedési megbízás: a mi számlánk áll rajta, és mégis bejövő
    const invoice = await pdf([
      "SZÁMLA",
      "Eladó: Szállító Kft., adószám: 12345678-2-42",
      "Számla sorszáma: SZ-2026/0999",
      "Terhelendő számla: 11709002-20624460-00000000",
    ]);
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: { "m-1": [{ fileName: "sz.pdf", buffer: invoice }] },
      nav: { "12345678": ["SZ-2026/0999"] },
    });
    await collection.run("MANUAL");
    assert.deepEqual([stored.length, recorded], [1, []]);
  });

  /*
    A RATE LIMIT NEM HIBA (acrobot 25605, éles 2026-10-01: a futás FAILED lett,
    holott csak a Gmail kvótája fogyott el). MI PIROSÍT: ha a rate limit a
    futást FAILED-re vinné; ha a megállt forrás a többit megállítaná; ha a kódja
    nem látszana a futáson; ha a letöltés szünet nélkül menne; ha az UNMATCHED
    újraolvasás döntése nem jutna el a látott-szűrőig.
  */
  it("a rate-limited source pauses: the run is not failed, the other source goes on", async () => {
    const invoice = await pdf([
      "Invoice",
      "Supplier VAT: 12345678-2-42",
      "Invoice number: X-7701",
    ]);
    const { collection, stored, finished, failedFlags, gaps } = setup({
      environment: env(["GMAIL_FOXPOST", "GMAIL_BALAZS"]),
      messages: { "m-1": [{ fileName: "x.pdf", buffer: invoice }] },
      failingUser: "info@acropora.hu",
      failingCode: "GOOGLE_RATE_LIMITED",
      failingDetail: "403 userRateLimitExceeded usageLimits",
      nav: { "12345678": ["X-7701"] },
    });
    await collection.run("SCHEDULED");
    assert.deepEqual(
      [stored.map((d) => d.source), finished, failedFlags],
      [
        ["BALAZS_MAIL"],
        ["INFO_MAIL:GOOGLE_RATE_LIMITED 403 userRateLimitExceeded usageLimits"],
        [false],
      ],
    );
    assert.deepEqual(gaps, [250, 250]);
  });

  it("asks the seen-filter to re-read UNMATCHED only when it is due", async () => {
    for (const retryDue of [true, false]) {
      const { collection, seenFlags } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: {},
        retryDue,
      });
      await collection.run("SCHEDULED");
      assert.deepEqual(seenFlags, [retryDue]);
    }
  });

  it("re-evaluates dry: lists what would change, and writes nothing (Hetzner, seen UNMATCHED in the morning)", async () => {
    const invoice = await pdf([
      "Hetzner Online GmbH Industriestr. 25 91710 Gunzenhausen Germany",
      "Acropora Kft.",
      "Invoice no.: 089001181580",
      "Total | 46.64 EUR",
    ]);
    const { collection, stored, recorded, started, seenFlags } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "Hetzner_2026-09-05_089001181580.pdf", buffer: invoice },
        ],
      },
      cardDebits: [
        {
          id: "bt-hetzner",
          bookingDate: "2026-09-09",
          counterpartyName: "HETZNER ONLINE GMBH",
          amount: "17113",
          currency: "HUF",
          original: { amount: "46.64", currency: "EUR" },
        },
      ],
      retryDue: false,
      before: "UNMATCHED",
    });
    const { changes } = await collection.reevaluate(false);
    assert.deepEqual(
      changes.map((c) => [c.fileName, c.before, c.after]),
      [["Hetzner_2026-09-05_089001181580.pdf", "UNMATCHED", "STORED"]],
    );
    assert.match(changes[0]!.detail ?? "", /46\.64 EUR, HETZNER/);
    // száraz: sem futás, sem ítélet, sem dokumentum; és az újraolvasás kényszerített
    assert.deepEqual([stored, recorded, started], [[], [], []]);
    assert.deepEqual(seenFlags, [true]);
  });

  /*
    A SZÁRAZ KIMENET UGYANAZT MONDJA, AMIT AZ ÉLES ÍRÁS TENNE (acrobot 26752:
    15 tárolt társ-melléklet „STORED -> DUPLICATE”-ként látszott, holott a
    `record` a STORED sort nem írja felül). MI PIROSÍT: a már tárolt fájl a
    száraz listán változásnak látszik; egy nem tárolt, ismert tartalmú fájl
    DUPLICATE-je eltűnik.
  */
  it("a stored companion of a re-read mail stays STORED in the dry list, as the live write keeps it", async () => {
    const stored = await pdf(["Invoice", "Invoice number: K-2026-10060"]);
    const dry = (before: string | null) =>
      setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "K-2026-10060.pdf", buffer: stored }] },
        known: [stored],
        before,
      }).collection.reevaluate(false);
    for (const before of ["STORED", "SUGGESTED"]) {
      const { changes } = await dry(before);
      assert.deepEqual(
        changes.map((c) => [c.before, c.after]),
        [[before, before]],
        before,
      );
    }
    const { changes } = await dry("UNMATCHED");
    assert.deepEqual(
      changes.map((c) => [c.before, c.after]),
      [["UNMATCHED", "DUPLICATE"]],
    );
  });

  it("marks a dry row whose invoice number is already stored from another file (acrobot 25800)", async () => {
    const invoice = await pdf([
      "INVOICE",
      "De Jong Marinelife B.V., VAT NL001234567B01",
      "Customer: Acropora Kft., VAT HU23916229",
      "Invoice number 26007910",
      "IBAN NL30RABO0322265428",
    ]);
    const dry = (
      storedNumbers?: Record<string, { fileName: string; origin: string }[]>,
    ) =>
      setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "inv26007910.pdf", buffer: invoice }] },
        debits: [
          "1.703,08 EUR 26007910 Spijksesteeg 2 A RABONL2U NL30RABO0322265428 De Jong Marinelife B.V. 4212 SPIJK,",
        ],
        before: "UNMATCHED",
        storedNumbers,
      }).collection.reevaluate(false);
    // a kézzel feltöltött másik fájl ugyanezzel a számmal: az éles futás mellé tárolna
    const marked = await dry({
      "26007910": [{ fileName: "DeJong_szamla_scan.pdf", origin: "UPLOAD" }],
    });
    assert.deepEqual(
      marked.changes.map((c) => [c.fileName, c.after, c.sameNumber]),
      [["inv26007910.pdf", "STORED", ["DeJong_szamla_scan.pdf (UPLOAD)"]]],
    );
    const clean = await dry();
    assert.equal(clean.changes[0]!.after, "STORED");
    assert.equal("sameNumber" in clean.changes[0]!, false);
  });

  /*
    A BERAGADT FUTÁS (acrobot 26830, 2026-10-06): egy megölt folyamat sora
    RUNNING maradt, és a zár két óráig minden futást kihagyott. Az élő futás
    ezért percenként frissíti a sorát, és a végén abbahagyja.
  */
  it("a live run beats every minute, and stops beating when it ends", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      let release: (due: boolean) => void = () => undefined;
      const { collection, touched } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: {},
        retryDueGate: new Promise<boolean>((resolve) => (release = resolve)),
      });
      const running = collection.run("SCHEDULED");
      await new Promise((resolve) => setImmediate(resolve));
      mock.timers.tick(60_000);
      mock.timers.tick(60_000);
      assert.deepEqual(touched, ["run-1", "run-1"]);
      release(false);
      await running;
      mock.timers.tick(60_000);
      assert.equal(touched.length, 2);
    } finally {
      mock.timers.reset();
    }
  });

  it("a failure outside the sources closes the run as failed instead of leaving it RUNNING", async () => {
    const { collection, finished, failedFlags } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {},
      retryDueThrows: true,
    });
    await assert.rejects(collection.run("SCHEDULED"), /nem érhető el/);
    assert.deepEqual(finished, ["INVOICE_COLLECTION_RUN_FAILED"]);
    assert.deepEqual(failedFlags, [true]);
  });

  it("a silent run goes stale only after several missed beats", () => {
    assert.ok(STALE_RUN_AFTER_MS >= 5 * INVOICE_COLLECTION_HEARTBEAT_MS);
    assert.ok(STALE_RUN_AFTER_MS <= 15 * 60_000);
  });

  /*
    A TISZA 97 ESETE (acrobot 26885): a PDF szövegében a szám áll, a szállító
    adószáma nem, csak a miénk. Eddig UNMATCHED lett (vagy a fájlnév csonka
    számával tárolódott); most az ismert szám a szállító adószámával tárolódik.
  */
  it("stores a PDF without the supplier's tax number when a known number stands in it", async () => {
    const invoice = await pdf([
      "Számla",
      "Vevő: Acropora Kft., adószám: 23916229-2-42",
      "Fizetés módja | Számla kelte | Számla sorszáma",
      "Átutalás 8 nap | 2026.10.05 | U26/03861-SZ",
      "Számlaérték összesen: 73 139,00 Ft",
    ]);
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          {
            fileName: "U26_03861-SZ_Acropora Kereskedelm.pdf",
            buffer: invoice,
          },
        ],
      },
      knownInvoices: [
        { number: "U26/03861-SZ", supplierTaxNumber: "14880568-2-43" },
        { number: "U26/01266-SZ", supplierTaxNumber: "14880568-2-43" },
      ],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => {
        const r = d.textReading as {
          invoiceNumber?: string;
          numberFrom?: string;
          supplierTaxNumber?: string;
        };
        return [r.invoiceNumber, r.numberFrom, r.supplierTaxNumber];
      }),
      [["U26/03861-SZ", "NAV", "14880568-2-43"]],
    );
  });

  /*
    A SZÁM EGYEDÜL NEM KÖT (kártya 285d8ffc, barracuda 35534). MI PIROSÍT: ha az
    ismert számot tartalmazó, de a számlasorhoz semmi mással nem illő PDF (idegen
    feladó, idegen név, más összeg) továbbra is a számlához kötődne; ha a három jel
    bármelyike hiába állna; ha a visszautasított fájl elveszne ahelyett, hogy
    emberre várna (UNASSIGNED).
  */
  describe("a known number alone does not tie a PDF (card 285d8ffc)", () => {
    const pdfLines = [
      "Számla",
      "Vevő: Acropora Kft., adószám: 23916229-2-42",
      "Fizetés módja | Számla kelte | Számla sorszáma",
      "Átutalás 8 nap | 2026.10.05 | U26/03861-SZ",
      "Számlaérték összesen: 73 139,00 Ft",
    ];
    const known = [
      { number: "U26/03861-SZ", supplierTaxNumber: "14880568-2-43" },
    ];
    const run = async (options: {
      facts: KnownInvoiceFacts;
      sender?: string;
      lines?: string[];
    }) => {
      const invoice = await pdf(options.lines ?? pdfLines);
      const { collection, stored } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: {
          "m-1": [{ fileName: "szamla.pdf", buffer: invoice }],
        },
        knownInvoices: known,
        facts: options.facts,
        sender: options.sender ?? "valaki@mas-domain.example",
      });
      await collection.run("MANUAL");
      return stored;
    };

    it("does not tie a PDF whose amount, name and sender all fail to match: it is kept for a person", async () => {
      const stored = await run({
        facts: {
          grossCents: [1234500],
          supplierNames: ["Tisza Kereskedelmi Kft"],
        },
      });
      assert.deepEqual(tied(stored), []);
      assert.equal(untied(stored).length, 1);
      // and the reason says so: the number WAS known, the second sign was missing
      assert.equal(untied(stored)[0]!.reason, "NUMBER_NOT_CORROBORATED");
      const reading = untied(stored)[0]!.textReading as {
        invoiceNumber: string | null;
        numberFrom: string | null;
      };
      // the number did not stick: nothing downstream can tie the file by it
      assert.deepEqual(
        [reading.invoiceNumber, reading.numberFrom],
        [null, null],
      );
    });

    it("ties it when the gross amount stands in the text", async () => {
      const stored = await run({
        facts: {
          grossCents: [7313900],
          supplierNames: ["Tisza Kereskedelmi Kft"],
        },
      });
      assert.equal(tied(stored).length, 1);
    });

    it("ties it when the supplier's name stands in the text, and not when only another name does", async () => {
      const lines = [...pdfLines, "Kiállító: Tisza Kereskedelmi Kft."];
      const other = await run({
        facts: { grossCents: [1], supplierNames: ["Duna Kereskedelmi Kft"] },
        lines,
      });
      assert.equal(tied(other).length, 0);
      const named = await run({
        facts: { grossCents: [1], supplierNames: ["Tisza Kereskedelmi Kft"] },
        lines,
      });
      assert.equal(tied(named).length, 1);
    });

    it("ties it when the sender's domain carries the supplier's name", async () => {
      const stored = await run({
        facts: { grossCents: [1], supplierNames: ["Tisza Kereskedelmi Kft"] },
        sender: "Számlázás <szamla@tisza97.example>",
      });
      assert.equal(tied(stored).length, 1);
    });
  });

  /*
    WHO SENT IT (card 33bbcf40, acrobot 88789). WHAT TURNS IT RED: a mail whose sender nothing vouches for ties by itself; it is thrown away
    or sorted off the list instead of waiting; its file counts as proof of the invoice; our own sent mail, or a supplier without a DMARC
    record, has to wait.
  */
  describe("a mail whose sender nothing vouches for", () => {
    const invoiceLines = [
      "SZÁMLA",
      "Eladó: Szállító Kft., adószám: 12345678-2-42",
      "Vevő: Acropora Kft., adószám: 23916229-2-13",
      "Számla sorszáma: SZ-2026/0815",
      "Számlaérték összesen: 73 139,00 Ft",
    ];
    const FAILED = ["mx.google.com; dmarc=fail header.from=szallito.hu"];
    const run = async (
      options: Partial<Parameters<typeof setup>[0]> & {
        fileName?: string;
        again?: boolean;
        dry?: boolean;
      },
    ) => {
      const buffer = await pdf(invoiceLines);
      const { fileName, again, dry, ...rest } = options;
      const made = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: {
          "m-1": [{ fileName: fileName ?? "szamla.pdf", buffer }],
        },
        nav: { "12345678": ["SZ-2026/0815"] },
        // the amount is the second sign, so the sender's domain is not needed for it
        facts: { grossCents: [7313900], supplierNames: [] },
        ...(again ? { unassigned: [buffer] } : {}),
        ...rest,
      });
      if (dry) await made.collection.reevaluate(false);
      else await made.collection.run("MANUAL");
      return made;
    };

    it("waits on the list with its reading and the reason, and is marked", async () => {
      for (const authenticationResults of [
        [],
        FAILED,
        ["mx.evil.example; dmarc=pass header.from=szallito.hu"],
        ["mx.google.com; spf=pass smtp.mailfrom=szamla@szallito.hu"],
      ]) {
        const { stored } = await run({ authenticationResults });
        assert.equal(stored.length, 1, JSON.stringify(authenticationResults));
        const [document] = stored;
        assert.deepEqual(
          [
            document!.unassigned,
            document!.sorted,
            document!.reason,
            document!.senderCheck,
            (document!.textReading as { invoiceNumber: string }).invoiceNumber,
          ],
          [
            true,
            undefined,
            "SENDER_NOT_VERIFIED",
            "NOT_VERIFIED",
            "SZ-2026/0815",
          ],
        );
      }
    });

    it("ties by itself when Gmail verifies the sender, or an aligned DKIM does without a DMARC record, or the mailbox sent it", async () => {
      for (const options of [
        {},
        {
          authenticationResults: [
            "mx.google.com; dkim=pass header.d=szallito.hu; spf=pass smtp.mailfrom=szamla@szallito.hu",
          ],
        },
        { sentByMailbox: true, authenticationResults: [] },
      ]) {
        const { stored } = await run(options);
        assert.deepEqual(
          stored.map((d) => [d.unassigned, d.reason, d.senderCheck]),
          [[undefined, undefined, "VERIFIED"]],
          JSON.stringify(options),
        );
      }
    });

    it("a file in the Drive folder has no sender to verify: it ties", async () => {
      const buffer = await pdf(invoiceLines);
      const { stored } = await run({
        environment: env(["GOOGLE_DRIVE"], {
          MISSING_INVOICES_DRIVE_FOLDER_URL:
            "https://drive.google.com/drive/folders/abcdefghij1234567890",
        }),
        messages: {},
        drive: [{ id: "f-1", name: "szamla.pdf", buffer }],
      });
      assert.deepEqual(
        stored.map((d) => [d.source, d.unassigned, d.senderCheck]),
        [["DRIVE", undefined, null]],
      );
    });

    it("keeps the adapter's reading, and a name that would sort another file away does not hide it", async () => {
      const adapter = {
        invoiceNumber: "A-1",
        supplier: { name: "Szállító Kft.", vatId: null },
        lines: [],
      };
      const { stored } = await run({
        authenticationResults: FAILED,
        adapter,
        fileName: "order-confirmation.pdf",
      });
      assert.deepEqual(
        stored.map((d) => [d.unassigned, d.read, d.importResult, d.sorted]),
        [[true, true, adapter, undefined]],
      );
    });

    it("read again and able to tie now, it still waits: the stored copy is brought up to date, not promoted", async () => {
      const { stored, promoted, held, reasons } = await run({
        authenticationResults: FAILED,
        again: true,
      });
      assert.deepEqual([stored, promoted], [[], []]);
      assert.deepEqual(
        held.map(({ id, document }) => [id, document.senderCheck]),
        [["doc-unassigned", "NOT_VERIFIED"]],
      );
      assert.deepEqual(reasons, [
        "m-1/szamla.pdf:UNMATCHED:SENDER_NOT_VERIFIED",
      ]);
      const verified = await run({ again: true });
      assert.deepEqual(
        verified.promoted.map(({ document }) => document.senderCheck),
        ["VERIFIED"],
      );
      assert.deepEqual(verified.held, []);
    });

    it("the dry re-evaluation writes nothing", async () => {
      const made = await run({
        authenticationResults: FAILED,
        again: true,
        dry: true,
      });
      assert.deepEqual([made.stored, made.promoted, made.held], [[], [], []]);
    });

    it("a file that ties to nothing keeps its own reason, and its sender's mark", async () => {
      const { stored } = await run({
        authenticationResults: FAILED,
        nav: {},
      });
      assert.deepEqual(
        stored.map((d) => [d.unassigned, d.reason, d.senderCheck]),
        [[true, "NUMBER_NOT_KNOWN", "NOT_VERIFIED"]],
      );
    });
  });

  it("re-evaluates for real with apply: an ordinary run that re-reads although it is not due", async () => {
    const { collection, started, seenFlags } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {},
      retryDue: false,
    });
    await collection.reevaluate(true);
    assert.deepEqual([started, seenFlags], [["run-1"], [true]]);
  });

  /**
   * A JEV JAVASLATA (levél-válogatás terv, 4. szelet; acrobot 25803): ami
   * számlának látszik, de semmi nem köti, azt a Jev besorolja, és a küszöb
   * feletti „bejövő számla” SUGGESTED-ként tárolódik (nem jelölt). MI PIROSÍT:
   * ha a küszöb alatti, a más osztályú, a hibázó vagy a hiányzó besorolás is
   * javaslat lenne; ha a javaslat nem a futás azonosítójával tárolódna.
   */
  it("a Jev incoming-invoice class above the threshold is stored as a suggestion, anything else is kept UNASSIGNED", async () => {
    const unmatched = await pdf([
      "INVOICE",
      "SIA Waterro",
      "Invoice no.: WR26-0220",
      "Total 1063.00 EUR",
    ]);
    const run = async (
      classify: ((letter: unknown) => Promise<unknown>) | undefined,
      environment = env(["GMAIL_FOXPOST"]),
    ) => {
      const s = setup({
        environment,
        messages: { "m-1": [{ fileName: "WR26-0220.pdf", buffer: unmatched }] },
        classify,
      });
      await s.collection.run("MANUAL");
      return s;
    };
    const suggested = await run(async () => ({
      kind: "BEJOVO_SZAMLA",
      confidence: 0.9,
      decisionRunId: "run-jev-1",
    }));
    assert.deepEqual(
      [
        suggested.stored.map((d) => [d.fileName, d.suggestion, d.read]),
        suggested.recorded,
        suggested.classified,
      ],
      [
        [
          [
            "WR26-0220.pdf",
            { confidence: 0.9, decisionRunId: "run-jev-1" },
            false,
          ],
        ],
        [],
        ["m-1/WR26-0220.pdf"],
      ],
    );
    for (const classify of [
      async () => ({
        kind: "BEJOVO_SZAMLA",
        confidence: 0.79,
        decisionRunId: "r",
      }),
      async () => ({ kind: "NYUGTA", confidence: 0.99, decisionRunId: "r" }),
      async () => null,
      async () => {
        throw new Error("hálózat");
      },
      undefined,
    ]) {
      const s = await run(classify);
      // no suggestion: the invoice-looking PDF is kept for a person instead of dropped
      assert.deepEqual(
        [
          s.stored.map((d) => [d.fileName, d.unassigned, d.suggestion]),
          s.recorded,
        ],
        [[["WR26-0220.pdf", true, undefined]], []],
      );
    }
    // a küszöb config: 0,95-ös küszöb mellett a 0,9 nem javaslat
    const strict = await run(
      async () => ({
        kind: "BEJOVO_SZAMLA",
        confidence: 0.9,
        decisionRunId: "r",
      }),
      env(["GMAIL_FOXPOST"], { JEV_INVOICE_COLLECTION_THRESHOLD: "0,95" }),
    );
    assert.deepEqual(
      strict.stored.map((d) => [d.fileName, d.unassigned, d.suggestion]),
      [["WR26-0220.pdf", true, undefined]],
    );
    assert.deepEqual(strict.recorded, []);
  });

  /**
   * A BESOROLÁS TÁROLÁSKOR (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): a Javasolt számlák lista csak olvasható számlát kap. MI PIROSÍT: a
   * rendelés-visszaigazolás, ami a listára kerülne; egy rendes, olvasható számla, ami a kupacba menne; a nyugta, aminek a számlája már tárolt, és mégis külön sor
   * marad; a nyugta, aminek nincs párja, és eltűnik.
   */
  it("sorts what it keeps for a person: the order confirmation to the pile, the receipt to its stored invoice, the readable invoice stays on the list", async () => {
    const text = (kind: string, number: string) => [
      kind,
      "SIA Waterro",
      `Invoice no.: ${number}`,
      "Total 10.00 EUR",
    ];
    const s = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          {
            fileName: "ORDERCONFIRMATION_9.pdf",
            buffer: await pdf(text("INVOICE", "WR26-0223")),
          },
        ],
        "m-2": [
          {
            fileName: "Invoice-X7.pdf",
            buffer: await pdf(text("INVOICE", "WR26-0221")),
          },
        ],
        "m-3": [
          {
            fileName: "Receipt-1.pdf",
            buffer: await pdf(text("RECEIPT Invoice", "WR26-0221")),
          },
        ],
        "m-4": [
          {
            fileName: "Receipt-2.pdf",
            buffer: await pdf(text("RECEIPT Invoice", "WR26-0222")),
          },
        ],
      },
      receiptOwners: { "WR26-0221": "doc-main" },
    });
    await s.collection.run("MANUAL");
    assert.deepEqual(
      untied(s.stored).map((d) => [d.fileName, d.sorted]),
      [
        [
          "ORDERCONFIRMATION_9.pdf",
          { reviewState: "NOT_INVOICE", reviewReason: "ORDER_CONFIRMATION" },
        ],
        ["Invoice-X7.pdf", undefined],
        [
          "Receipt-1.pdf",
          { reviewState: "RECEIPT", mainDocumentId: "doc-main" },
        ],
        ["Receipt-2.pdf", undefined],
      ],
    );
  });

  /**
   * A SZÁRAZ ÚJRAÉRTÉKELÉS NEM HÍV (nautilus kikötése): a hívás DecisionRun-t
   * ír, a száraz út pedig semmit nem írhat.
   */
  it("the dry re-evaluation does not call the classifier", async () => {
    const unmatched = await pdf([
      "INVOICE",
      "SIA Waterro",
      "Invoice no.: WR26-0220",
      "Total 1063.00 EUR",
    ]);
    const s = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: { "m-1": [{ fileName: "WR26-0220.pdf", buffer: unmatched }] },
      classify: async () => ({
        kind: "BEJOVO_SZAMLA",
        confidence: 0.99,
        decisionRunId: "r",
      }),
      before: "UNMATCHED",
    });
    const { changes } = await s.collection.reevaluate(false);
    assert.deepEqual(s.classified, []);
    assert.deepEqual(
      changes.map((c) => [c.fileName, c.after]),
      [["WR26-0220.pdf", "UNMATCHED"]],
    );
  });

  it("does not run while switched off", async () => {
    const { collection } = setup({
      environment: {
        ...env(["GMAIL_FOXPOST"]),
        INVOICE_COLLECTION_ENABLED: "false",
      },
      messages: {},
    });
    await assert.rejects(collection.run("MANUAL"), /ki van kapcsolva/);
  });
});

/*
  AZ UNMATCHED ÚJRAOLVASÁS NAPONTA EGYSZER, VAGY ÚJ TERHELÉSRE (acrobot 25605).
  MI PIROSÍT: ha óránként újraolvasna; ha egy új terhelés vagy egy új nap nem
  indítaná el; ha a legelső futás nem olvasná újra.
*/
describe("unmatchedRetryDue", () => {
  const at = (iso: string) => new Date(iso);
  it("the first complete run of a Budapest day re-reads", () => {
    // 22:30 UTC = 00:30 Budapest, already the next day
    assert.equal(
      unmatchedRetryDue(
        at("2026-10-01T21:00:00Z"),
        0,
        at("2026-10-01T22:30:00Z"),
      ),
      true,
    );
    assert.equal(unmatchedRetryDue(null, 0, at("2026-10-01T10:00:00Z")), true);
  });
  it("later the same day only after a new debit", () => {
    const last = at("2026-10-01T08:00:00Z");
    const now = at("2026-10-01T09:00:00Z");
    assert.equal(unmatchedRetryDue(last, 0, now), false);
    assert.equal(unmatchedRetryDue(last, 1, now), true);
  });
  it("a run with other rules (or none recorded) re-reads once the code's rules changed (acrobot 25750)", () => {
    const last = at("2026-10-01T08:00:00Z");
    const now = at("2026-10-01T09:00:00Z");
    assert.equal(
      unmatchedRetryDue(last, 0, now, INVOICE_COLLECTION_RULES_VERSION),
      false,
    );
    assert.equal(unmatchedRetryDue(last, 0, now, "2026-09-30.1"), true);
    // az a változat, ami a balazs@ szabály ELŐTT élt: az első futás utána újraolvassa az UNMATCHED leveleket (a Hetzner 084001270673-ot is)
    assert.equal(unmatchedRetryDue(last, 0, now, "2026-10-06.1"), true);
    assert.equal(
      unmatchedRetryDue(last, 0, now, INVOICE_COLLECTION_RULES_VERSION),
      false,
    );
    assert.equal(unmatchedRetryDue(last, 0, now, null), true);
  });
});

/**
 * NEM PÁROSODOTT, DE TÁROLJUK (acrobot 35522/35529; Balázs 12:53 UTC: a PDF a
 * könyvelői csomagba kell). MI PIROSÍT: ha egy számlának ítélt, de semmihez
 * nem kötött PDF eldobódik; ha a balazs@ postafiók ilyen fájlja (Balázs döntése,
 * 2026-11-12: az (a) út) NEM tárolódik, vagy ha egy balazs@ szám-szó nélküli szöveges PDF
 * mégis tárolódik; ha egy beszkennelt PDF a fájlneve ellenére
 * NOT_INVOICE marad, vagy ha egy emlékeztető, szerződés a nevével bekerül; ha
 * az újraolvasás második dokumentumot hoz létre az előléptetés helyett; ha egy
 * közben meghozott emberi döntést az újraolvasás felülír; ha a száraz futás ír.
 */
describe("InvoiceCollectionService keeps what nothing ties (UNASSIGNED)", () => {
  const untiedInvoice = () =>
    pdf(["Invoice", "Supplier VAT: DE152405660", "Invoice number: RE67456"]);
  // ugyanaz, de a vevő a cég: a balazs@ ágon csak a cégre szóló számla tárolódik
  const companyInvoice = () =>
    pdf([
      "Invoice",
      "Supplier VAT: DE152405660",
      "Invoice number: RE67456",
      "Bill to: Acropora Kft. Budapest",
    ]);
  const navInvoice = () =>
    pdf([
      "SZÁMLA",
      "Eladó: Szállító Kft., adószám: 12345678-2-42",
      "Vevő: Acropora Kft., adószám: 23916229-2-13",
      "Számla sorszáma: SZ-2026/0815",
    ]);

  it("keeps an untied invoice from info@ as UNASSIGNED, with sender and subject, and counts it unmatched", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await untiedInvoice() }],
      },
      subjects: { "m-1": "Ihre Rechnung RE67456" },
    });
    const counts = await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [
        d.source,
        d.fileName,
        d.unassigned,
        d.suggestion,
        d.sender,
        d.subject,
        d.read,
        d.importResult,
      ]),
      [
        [
          "INFO_MAIL",
          "RE67456.pdf",
          true,
          undefined,
          "szamla@szallito.hu",
          "Ihre Rechnung RE67456",
          false,
          null,
        ],
      ],
    );
    assert.deepEqual(recorded, []);
    assert.deepEqual(
      [counts.storedCount, counts.unmatchedCount, counts.suggestedCount],
      [0, 1, 0],
    );
  });

  /*
    AZ ÍTÉLET OKA (task os-hianyzo-szamlak-unpaid): egy UNMATCHED levél mellett áll, melyik feltétel bukott, hogy a
    november 8 balazs@ levelének okát ki lehessen olvasni. MI PIROSÍT: az ok nem íródik (a balazs@ nem tárolt sorához sem,
    az info@ tárolt UNASSIGNED sorához sem); a megerősítés miatt elejtett szám más okot kap, mint az ismeretlen szám;
    a szám nélküli olvasat nem NO_NUMBER_READ; a nem PDF, a nem számla és az ismétlődés ok nélkül marad.
  */
  it("records WHY a balazs@ letter stayed untied (the number was read but is not a known one): on its stored UNASSIGNED document", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await companyInvoice() }],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      untied(stored).map((d) => [d.source, d.reason]),
      [["BALAZS_MAIL", "NUMBER_NOT_KNOWN"]],
    );
  });

  it("puts the same reason on the stored UNASSIGNED document of an info@ letter", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await untiedInvoice() }],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      untied(stored).map((d) => d.reason),
      ["NUMBER_NOT_KNOWN"],
    );
  });

  it("a PDF with invoice words and no readable number is NO_NUMBER_READ", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [
          {
            fileName: "szamla.pdf",
            buffer: await pdf([
              "Invoice",
              "Supplier VAT: DE152405660",
              "Total 100.00 EUR",
              "Bill to: Acropora Kft. Budapest",
            ]),
          },
        ],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      untied(stored).map((d) => d.reason),
      ["NO_NUMBER_READ"],
    );
  });

  it("gives the other verdicts their own reasons: not a PDF, no invoice words, the same file again", async () => {
    const { collection, reasons } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [
          { fileName: "kep.pdf", buffer: Buffer.from("this is not a pdf") },
        ],
        "m-2": [
          {
            fileName: "level.pdf",
            buffer: await pdf(["Hello", "see you tomorrow"]),
          },
        ],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(reasons.sort(), [
      "m-1/kep.pdf:UNREADABLE:NOT_PDF_FILE",
      "m-2/level.pdf:NOT_INVOICE:NO_INVOICE_WORDS",
    ]);
    const duplicate = await untiedInvoice();
    const again = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: { "m-3": [{ fileName: "RE67456.pdf", buffer: duplicate }] },
      known: [duplicate],
    });
    await again.collection.run("MANUAL");
    assert.deepEqual(again.reasons, ["m-3/RE67456.pdf:DUPLICATE:SAME_CONTENT"]);
  });

  /*
    A PDF TITLED PROFORMA WITH NO SEPARATE "INVOICE" (acrobot 64304, card fbaca589). What turns this red: the proforma dropped as NOT_INVOICE (the paid debit would stand on
    the missing invoices list without a trace instead of "Csak díjbekérő"); stored as an invoice; a text with "pro forma" deep inside (terms, a contract) kept; the
    letter's subject counted: a Dutch offerte or a scan stays out, whatever the subject says.
  */
  it("keeps a PDF titled PROFORMA as a proforma; a pro forma deep in a text, or only in the subject, is still no invoice", async () => {
    const { collection, stored, reasons } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [
          {
            fileName: "PF-2026-118.pdf",
            buffer: await pdf([
              "PROFORMA",
              "No. PF-2026-118",
              "Total 480.00 EUR",
              "Bill to: Acropora Kft. Budapest",
            ]),
          },
        ],
        "m-2": [
          {
            fileName: "terms.pdf",
            buffer: await pdf([
              "General terms",
              ...Array.from({ length: 9 }, (_, i) => `${i + 2}. Clause`),
              "11. Prices are quoted pro forma until the order is confirmed.",
            ]),
          },
        ],
        "m-3": [
          {
            fileName: "77.pdf",
            buffer: await pdf(["Offerte", "Nummer: 77", "Totaal 480,00 EUR"]),
          },
        ],
        "m-4": [{ fileName: "78.pdf", buffer: await pdf([" "]) }],
      },
      subjects: { "m-3": "Proforma 77", "m-4": "Proforma 78" },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.fileName, d.kind]),
      [["PF-2026-118.pdf", "PROFORMA"]],
    );
    assert.deepEqual(reasons.sort(), [
      "m-2/terms.pdf:NOT_INVOICE:NO_INVOICE_WORDS",
      "m-3/77.pdf:NOT_INVOICE:NO_INVOICE_WORDS",
      "m-4/78.pdf:NOT_INVOICE:NO_INVOICE_WORDS",
    ]);
  });

  /*
    HOLLAND SZÁLLÍTÓ (acrobot 64329). MI PIROSÍT: ha a „Factuur” PDF NOT_INVOICE (a végszámla elveszne); ha az ajánlat,
    ami a későbbi factuurt említi, számla-jelölt lesz, vagy nem a saját okát kapja; ha a holland hírlevél számla lesz.
  */
  it("keeps a Dutch Factuur; an offerte that names the factuur is an offer; a Dutch newsletter is no invoice", async () => {
    const { collection, stored, reasons } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [
          {
            fileName: "F-2026-118.pdf",
            buffer: await pdf([
              "FACTUUR",
              "Factuurnummer: F-2026-118",
              "Totaal 480.00 EUR",
              "Klant: Acropora Kft. Budapest",
            ]),
          },
        ],
        "m-2": [
          {
            fileName: "OF-00006.pdf",
            buffer: await pdf([
              "Offerte OF-00006",
              "Klant: Acropora Kft. Budapest",
              "Totaal 480.00 EUR",
              "Na akkoord volgt de factuur.",
            ]),
          },
        ],
        "m-3": [
          {
            fileName: "nieuwsbrief.pdf",
            buffer: await pdf([
              "Nieuwsbrief december",
              "Bekijk onze nieuwe koralen",
              "Uw factuuradres wijzigen? Log in.",
            ]),
          },
        ],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.fileName, d.kind]),
      [["F-2026-118.pdf", "INVOICE"]],
    );
    assert.ok(reasons.includes("m-2/OF-00006.pdf:NOT_INVOICE:OTHER_DOCUMENT"));
    assert.ok(
      reasons.includes("m-3/nieuwsbrief.pdf:NOT_INVOICE:NO_INVOICE_WORDS"),
    );
  });

  it("keeps an untied INVOICE addressed to the company from the balazs@ mailbox too (Balázs's decision, 2026-11-12)", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await companyInvoice() }],
      },
    });
    const counts = await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.source, d.fileName, d.unassigned]),
      [["BALAZS_MAIL", "RE67456.pdf", true]],
    );
    assert.deepEqual(recorded, []);
    assert.equal(counts.unmatchedCount, 1);
  });

  /*
    A balazs@ ÁGON A NEM A CÉGRE SZÓLÓ SZÁMLA IS TÁROLÓDIK (acrobot 49566, a #2450 szűkítésének visszavonása, TypeSafe AI).
    MI PIROSÍT: ha Balázs nem a cégre szóló számlája a balazs@ ágon kimarad (UNMATCHED, dokumentum nélkül); ha a
    vevője nem NOT_COMPANY-ként kerül a tárolt dokumentumra (a Javasolt számlák lapon ember dönt, és ezt látnia kell).
  */
  it("keeps a balazs@ invoice that is not addressed to the company too, as NOT_COMPANY, for a person to decide", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await untiedInvoice() }],
      },
    });
    const counts = await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.source, d.fileName, d.unassigned, d.payee]),
      [["BALAZS_MAIL", "RE67456.pdf", true, "NOT_COMPANY"]],
    );
    assert.deepEqual(recorded, []);
    assert.equal(counts.unmatchedCount, 1);
  });

  it("the limit of the balazs@ decision: a text PDF with no invoice word is NOT stored, and an unreadable file is not either", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_BALAZS"]),
      messages: {
        "m-1": [
          { fileName: "level.pdf", buffer: await pdf(["Hello", "see you"]) },
        ],
        "m-2": [
          { fileName: "kep.pdf", buffer: Buffer.from("this is not a pdf") },
        ],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(stored, []);
    assert.deepEqual(recorded.sort(), [
      "m-1/level.pdf:NOT_INVOICE",
      "m-2/kep.pdf:UNREADABLE",
    ]);
  });

  it("keeps an untied invoice from the Drive folder", async () => {
    const buffer = await untiedInvoice();
    const { collection, stored } = setup({
      environment: env(["GOOGLE_DRIVE"], {
        MISSING_INVOICES_DRIVE_FOLDER_URL:
          "https://drive.google.com/drive/folders/abcdefghij1234567890",
      }),
      messages: {},
      drive: [{ id: "f-1", name: "RE67456.pdf", buffer }],
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.source, d.fileName, d.unassigned]),
      [["DRIVE", "RE67456.pdf", true]],
    );
  });

  it("keeps a scanned PDF (no text layer) when its file name says it is an invoice", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "Számla 2026-10-22.pdf", buffer: await pdf([]) }],
      },
    });
    const counts = await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.fileName, d.unassigned, d.textReading, d.kind]),
      [["Számla 2026-10-22.pdf", true, null, "INVOICE"]],
    );
    assert.deepEqual(recorded, []);
    assert.equal(counts.unmatchedCount, 1);
  });

  it("keeps a scanned PDF when only the SUBJECT says it is an invoice", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "scan0042.pdf", buffer: await pdf([]) }],
      },
      subjects: { "m-1": "Szamla J55388 - 22.10.2026" },
    });
    await collection.run("MANUAL");
    assert.deepEqual(
      stored.map((d) => [d.fileName, d.unassigned]),
      [["scan0042.pdf", true]],
    );
  });

  it("leaves a scanned PDF NOT_INVOICE when neither the name nor the subject says invoice", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "scan0042.pdf", buffer: await pdf([]) }],
      },
      subjects: { "m-1": "Fwd: kép" },
    });
    await collection.run("MANUAL");
    assert.deepEqual(stored, []);
    assert.deepEqual(recorded, ["m-1/scan0042.pdf:NOT_INVOICE"]);
  });

  it("leaves a scanned reminder, contract or offer NOT_INVOICE even with the invoice word in the name", async () => {
    for (const fileName of [
      "Számla emlékeztető 2026-10.pdf",
      "Zahlungserinnerung Rechnung 123.pdf",
      "Szerződés számla melléklet.pdf",
      "Árajánlat számla előtt.pdf",
    ]) {
      const { collection, stored, recorded } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName, buffer: await pdf([]) }] },
      });
      await collection.run("MANUAL");
      assert.deepEqual(stored, [], fileName);
      assert.deepEqual(recorded, [`m-1/${fileName}:NOT_INVOICE`], fileName);
    }
  });

  it("a text PDF with no invoice word stays NOT_INVOICE, whatever its name says", async () => {
    const { collection, stored, recorded } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          {
            fileName: "Számla.pdf",
            buffer: await pdf([
              "Akciós ajánlatunk a hétre, rengeteg termék kedvezményes áron kapható.",
              "Látogasson el webáruházunkba, és válogasson a teljes kínálatunkból.",
            ]),
          },
        ],
      },
    });
    await collection.run("MANUAL");
    assert.deepEqual(stored, []);
    assert.deepEqual(recorded, ["m-1/Számla.pdf:NOT_INVOICE"]);
  });

  it("the dry re-evaluation keeps nothing", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [{ fileName: "RE67456.pdf", buffer: await untiedInvoice() }],
      },
    });
    const { changes } = await collection.reevaluate(false);
    assert.deepEqual(stored, []);
    // the dry list still says UNMATCHED (it writes and keeps nothing)
    assert.deepEqual(
      changes.map((c) => [c.fileName, c.after]),
      [["RE67456.pdf", "UNMATCHED"]],
    );
  });

  /*
    THE SAME BYTES AS A SILENT MAILBOX COPY (task os-hianyzo-szamla-tartalom-duplikatum; Aquarioom CM9480, December 2026). WHAT
    TURNS THIS RED: the collector drops its own copy as DUPLICATE because the Expected arrivals watcher kept the same PDF as a MAILBOX
    document it could not read (FAILED) or read without a kind (no candidate: the invoice was lost and no screen showed it); or it
    promotes the watcher's copy instead of storing its own; or a mailbox copy that counts (READ with a kind, superseded, a duplicate)
    stops keeping the file out.
  */
  describe("the same bytes as a mailbox copy", () => {
    for (const [status, kind] of [
      ["FAILED", null],
      ["READ", null],
    ] as const)
      it(`a silent MAILBOX copy (${status}, kind ${kind}) does not keep the collector's own copy out: it is stored, not promoted`, async () => {
        const buffer = await untiedInvoice();
        const { collection, stored, promoted, recorded } = setup({
          environment: env(["GMAIL_FOXPOST"]),
          messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
          mailboxCopies: [{ buffer, status, kind }],
        });
        const counts = await collection.run("MANUAL");
        // the fresh-store shape of the test above: one new document, its row written by the store, no duplicate
        assert.deepEqual(
          stored.map((d) => [d.fileName, d.unassigned]),
          [["RE67456.pdf", true]],
        );
        assert.deepEqual(promoted, []);
        assert.deepEqual(recorded, []);
        assert.deepEqual(
          [counts.duplicateCount, counts.unmatchedCount],
          [0, 1],
        );
      });

    for (const [status, kind] of [
      ["READ", "PROFORMA"],
      ["SUPERSEDED", "INVOICE"],
      ["DUPLICATE", null],
    ] as const)
      it(`a MAILBOX copy that counts (${status}, kind ${kind}) still keeps it out as SAME_CONTENT`, async () => {
        const buffer = await untiedInvoice();
        const { collection, stored, reasons } = setup({
          environment: env(["GMAIL_FOXPOST"]),
          messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
          mailboxCopies: [{ buffer, status, kind }],
        });
        await collection.run("MANUAL");
        assert.deepEqual(stored, []);
        assert.deepEqual(reasons, ["m-1/RE67456.pdf:DUPLICATE:SAME_CONTENT"]);
      });
  });

  describe("a read again copy that is stored but not tied", () => {
    it("stays as it is when it still ties to nothing: no second document, no promotion", async () => {
      const buffer = await untiedInvoice();
      const { collection, stored, promoted, recorded } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
        unassigned: [buffer],
      });
      const counts = await collection.run("MANUAL");
      assert.deepEqual([stored, promoted], [[], []]);
      assert.deepEqual(recorded, ["m-1/RE67456.pdf:UNMATCHED"]);
      assert.deepEqual([counts.storedCount, counts.duplicateCount], [0, 0]);
    });

    it("keeps the copy UNASSIGNED but gives it today's reading (card f7ece26b: a fixed reader reaches a stored copy)", async () => {
      const buffer = await untiedInvoice();
      const { collection, refreshed, promoted } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
        unassigned: [buffer],
      });
      await collection.run("MANUAL");
      assert.deepEqual(promoted, []);
      assert.deepEqual(
        refreshed.map((r) => [r.id, typeof r.textReading, r.payee !== ""]),
        [["doc-unassigned", "object", true]],
      );
    });

    it("does not refresh the stored copy in a dry run", async () => {
      const buffer = await untiedInvoice();
      const { collection, refreshed } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
        unassigned: [buffer],
      });
      // the dry re-evaluation (reevaluate(false)) writes nothing
      await collection.reevaluate(false);
      assert.deepEqual(refreshed, []);
    });

    it("is PROMOTED, not stored twice, when it ties now (a NAV number appeared)", async () => {
      const buffer = await navInvoice();
      const { collection, stored, promoted, recorded } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "szamla.pdf", buffer }] },
        unassigned: [buffer],
        nav: { "12345678": ["SZ-2026/0815"] },
      });
      const counts = await collection.run("MANUAL");
      assert.deepEqual(stored, []);
      assert.equal(promoted.length, 1);
      assert.equal(promoted[0]!.id, "doc-unassigned");
      assert.equal(promoted[0]!.document.unassigned, undefined);
      assert.deepEqual(promoted[0]!.document.textReading, {
        invoiceNumber: "SZ-2026/0815",
        sellerName: "Szállító Kft.",
        numberFrom: "NAV",
        supplierTaxNumber: "12345678-2-42",
      });
      assert.deepEqual(recorded, []);
      assert.equal(counts.storedCount, 1);
    });

    it("is not promoted over a decision a person made meanwhile: it reads as a duplicate", async () => {
      const buffer = await navInvoice();
      const { collection, stored, promoted, recorded } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "szamla.pdf", buffer }] },
        unassigned: [buffer],
        promoteDecided: true,
        nav: { "12345678": ["SZ-2026/0815"] },
      });
      const counts = await collection.run("MANUAL");
      assert.deepEqual([stored, promoted], [[], []]);
      assert.deepEqual(recorded, ["m-1/szamla.pdf:DUPLICATE"]);
      assert.deepEqual([counts.storedCount, counts.duplicateCount], [0, 1]);
    });

    it("is promoted to the Jev's suggestion when the classifier now recognises it", async () => {
      const buffer = await untiedInvoice();
      const { collection, stored, promoted } = setup({
        environment: env(["GMAIL_FOXPOST"]),
        messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
        unassigned: [buffer],
        classify: async () => ({
          kind: "BEJOVO_SZAMLA",
          confidence: 0.9,
          decisionRunId: "run-jev-2",
        }),
      });
      const counts = await collection.run("MANUAL");
      assert.deepEqual(stored, []);
      assert.deepEqual(
        promoted.map((p) => [p.id, p.document.suggestion]),
        [["doc-unassigned", { confidence: 0.9, decisionRunId: "run-jev-2" }]],
      );
      assert.equal(counts.suggestedCount, 1);
    });
  });
});

/*
  A GLS SZÁMLASZÁMA NEM ADÓSZÁM, A TELJES ÚTON (acrobot 57891, 57900): az olvasó a `HU00956903` GLS-számlaszámot adószámnak, a fájlnév
  ügyfélszámát számlaszámnak vette, ezért a NAV-sor (szám + a GLS adószáma) nem találkozott a PDF-fel, és 13 PDF kötetlen maradt.
  MI PIROSÍT: ha a PDF a GLS-számmal ÉS a NAV-sor adószámával kötetlenül marad; ha a második jel (összeg) hiányában mégis köt.
*/
describe("InvoiceCollectionService ties a GLS PDF whose number looked like a tax number", () => {
  const lines = [
    "GLS General Logistics Systems Hungary Kft.",
    "SZÁMLA / INVOICE",
    "HU00956903",
    "Vevő: Acropora Kft.",
    "Customer 100031291",
    "Fizetendő: 15 240 Ft",
  ];
  const known = [
    { number: "HU00956903", supplierTaxNumber: "12369410-2-41" },
    { number: "HU00948583", supplierTaxNumber: "12369410-2-41" },
  ];

  it("ties it to the NAV row: the known number is the invoice number, the NAV row's supplier is the supplier", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          { fileName: "100031291_20261112.pdf", buffer: await pdf(lines) },
        ],
      },
      knownInvoices: known,
      facts: {
        grossCents: [1524000],
        supplierNames: ["GLS General Logistics Systems Hungary Kft."],
      },
      sender: "szamla@gls-hungary.com",
    });
    await collection.run("MANUAL");
    assert.deepEqual(untied(stored), []);
    assert.deepEqual(
      tied(stored).map((d) => d.textReading),
      [
        {
          invoiceNumber: "HU00956903",
          sellerName: "General Logistics Systems Hungary Kft.",
          numberFrom: "NAV",
          supplierTaxNumber: "12369410-2-41",
          gross: "15240",
          currency: "HUF",
        },
      ],
    );
  });

  it("keeps it for a person when nothing corroborates the number (no amount, name or sender)", async () => {
    const { collection, stored } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages: {
        "m-1": [
          {
            fileName: "100031291_20261112.pdf",
            buffer: await pdf(["Hello", "HU00956903", "Customer 100031291"]),
          },
        ],
      },
      knownInvoices: known,
      facts: {
        grossCents: [1524000],
        supplierNames: ["GLS General Logistics Systems Hungary Kft."],
      },
      sender: "valaki@mas-domain.example",
    });
    await collection.run("MANUAL");
    assert.deepEqual(tied(stored), []);
  });
});

/*
  AZ ISMERT SZÁLLÍTÓ SZABÁLYA A BEGYŰJTÉSBEN (acrobot 57881, 57884). MI PIROSÍT: ha a szabály kapcsoló nélkül is elfogad; ha a kiugró
  összeg, az összeg nélküli PDF (alapból), a másik feladó, a díjbekérő vagy a már tárolt azonos számú dokumentum mégis átmegy; ha az
  elfogadás nem naplózódik a szabály azonosítójával és az összeggel; ha a Jev még hívódik egy szabály alá eső PDF-re; ha a száraz
  újraértékelés ír.
*/
describe("InvoiceCollectionService accepts by a known supplier's rule", () => {
  const rule = {
    id: "rule-1",
    kind: "TAX" as const,
    taxKey: "DE152405660",
    nameKey: null,
    senderDomain: "szallito.hu",
    grossCeilings: { USD: 5000 },
  };
  const lines = (total = "Amount due: $20.50 USD", extra: string[] = []) => [
    "Invoice",
    "Supplier VAT: DE152405660",
    "Invoice number: RE67456",
    // the buyer is the company: a PDF addressed to anyone else is never accepted by a rule
    "Bill to: Acropora Kft. Budapest",
    total,
    ...extra,
  ];
  const PASS = (domain: string) =>
    `mx.google.com; dmarc=pass header.from=${domain}`;
  const run = async (options: {
    lines?: string[];
    live?: boolean;
    extraEnv?: Record<string, string>;
    sender?: string;
    /** the mail's Authentication-Results (default: Gmail's dmarc=pass for the sender's own domain) */
    authentication?: string[] | null;
    storedNumbers?: Record<string, { fileName: string; origin: string }[]>;
    dry?: boolean;
    /** the Jev is sure enough to suggest it (default: under the threshold) */
    jevSure?: boolean;
  }) => {
    const buffer = await pdf(options.lines ?? lines());
    const made = setup({
      environment: env(["GMAIL_FOXPOST"], {
        ...(options.live === false ? {} : { INVOICE_SUPPLIER_RULES: "live" }),
        ...options.extraEnv,
      }),
      messages: { "m-1": [{ fileName: "RE67456.pdf", buffer }] },
      supplierRules: [rule],
      sender: options.sender,
      authenticationResults:
        options.authentication === null
          ? []
          : (options.authentication ?? [
              PASS((options.sender ?? "szamla@szallito.hu").split("@")[1]!),
            ]),
      storedNumbers: options.storedNumbers,
      // a classifier under the threshold: it is asked when no rule decided, and never makes a suggestion
      classify: async () => ({
        kind: "BEJOVO_SZAMLA",
        confidence: options.jevSure ? 0.95 : 0.1,
        decisionRunId: "run-jev-1",
      }),
    });
    const changes = options.dry
      ? (await made.collection.reevaluate(false)).changes
      : (await made.collection.run("MANUAL"), []);
    return { ...made, changes };
  };

  it("stores the PDF as an ordinary collected document and logs the rule, the amount and the currency; the Jev is not asked", async () => {
    const { stored, accepted, classified, recorded } = await run({});
    assert.deepEqual(untied(stored), []);
    assert.equal(tied(stored).length, 1);
    assert.deepEqual(
      accepted.map((a) => [a.ruleId, a.grossCents, a.currency, a.userId]),
      [["rule-1", 2050, "USD", null]],
    );
    assert.deepEqual(classified, []);
    assert.deepEqual(recorded, []);
  });

  it("does nothing without the live switch: the PDF waits for a person", async () => {
    const { stored, accepted } = await run({ live: false });
    assert.equal(untied(stored).length, 1);
    assert.deepEqual(accepted, []);
  });

  it("an outlier amount waits for a person", async () => {
    const { stored, accepted } = await run({
      lines: lines("Amount due: $200.00 USD"),
    });
    assert.equal(untied(stored).length, 1);
    assert.deepEqual(accepted, []);
  });

  it("a PDF without a readable amount waits for a person, unless the amountless switch is set", async () => {
    const noAmount = lines("Thank you for your business");
    const waiting = await run({ lines: noAmount });
    assert.equal(untied(waiting.stored).length, 1);
    assert.deepEqual(waiting.accepted, []);
    const allowed = await run({
      lines: noAmount,
      extraEnv: { INVOICE_SUPPLIER_RULES_AMOUNTLESS: "accept" },
    });
    assert.equal(tied(allowed.stored).length, 1);
    assert.deepEqual(
      allowed.accepted.map((a) => [a.grossCents, a.currency]),
      [[null, null]],
    );
  });

  // barracuda #2769: the From header is written by the sender; only Gmail's dmarc=pass for the From domain is believed
  it("a PDF whose sender is not authenticated waits for a person: no header, dmarc fail, another header.from, a foreign authserv", async () => {
    for (const authentication of [
      null,
      ["mx.google.com; dmarc=fail header.from=szallito.hu"],
      ["mx.google.com; dmarc=pass header.from=other.example"],
      ["mx.evil.example; dmarc=pass header.from=szallito.hu"],
      // two headers that disagree: one failing one is enough
      [
        PASS("szallito.hu"),
        "mx.google.com; dmarc=fail header.from=szallito.hu",
      ],
    ]) {
      const { stored, accepted } = await run({ authentication });
      assert.equal(untied(stored).length, 1, JSON.stringify(authentication));
      assert.deepEqual(accepted, [], JSON.stringify(authentication));
    }
  });

  it("another sender's PDF with the same VAT number waits for a person", async () => {
    const { stored, accepted } = await run({ sender: "x@evil.example" });
    assert.equal(untied(stored).length, 1);
    assert.deepEqual(accepted, []);
  });

  it("a proforma is never accepted by a rule", async () => {
    const { stored, accepted } = await run({
      // the first line says the kind (`looksLikeProforma`)
      lines: ["Proforma invoice", ...lines().slice(1)],
    });
    assert.deepEqual(accepted, []);
    assert.equal(tied(stored).length, 0);
  });

  it("a PDF whose number is already on another stored document waits for a person", async () => {
    const { stored, accepted } = await run({
      storedNumbers: {
        RE67456: [{ fileName: "other.pdf", origin: "UPLOAD" }],
      },
    });
    assert.equal(untied(stored).length, 1);
    assert.deepEqual(accepted, []);
  });

  it("the dry re-evaluation only lists it", async () => {
    const { stored, accepted, changes } = await run({ dry: true });
    assert.deepEqual([stored, accepted], [[], []]);
    assert.deepEqual(
      changes.map((c) => [c.fileName, c.after, c.detail]),
      [["RE67456.pdf", "STORED", "szállítói szabály (TAX): DE152405660"]],
    );
  });

  /*
    MIÉRT MARADT EMBERRE (kártya e09190c8, acrobot 58517). MI PIROSÍT: ha egy illeszkedő szabály mellett emberre maradt PDF
    dokumentumára nem kerül rá az ok és a szabály; ha rossz ok kerül rá (a nem hitelesített feladó a döntés előtt áll); ha egy
    PDF, amire egy szabály kulcsa sem illeszkedett, vagy a kikapcsolt szabályok mellett jött, okot kap.
  */
  it("puts on the document why a matching rule left it to a person, and which rule", async () => {
    const cases: [string, Parameters<typeof run>[0], unknown][] = [
      ["outlier", { lines: lines("Amount due: $200.00 USD") }, "OUTLIER"],
      [
        "new currency",
        { lines: lines("Amount due: 20.50 EUR") },
        "NEW_CURRENCY",
      ],
      [
        "no amount",
        { lines: lines("Thank you for your business") },
        "NO_AMOUNT",
      ],
      [
        "another authenticated sender",
        { sender: "x@evil.example" },
        "SENDER_MISMATCH",
      ],
      [
        "not authenticated, even with an outlier amount",
        {
          lines: lines("Amount due: $200.00 USD"),
          authentication: ["mx.google.com; dmarc=fail header.from=szallito.hu"],
        },
        "NOT_AUTHENTICATED",
      ],
      [
        "same number stored",
        {
          storedNumbers: {
            RE67456: [{ fileName: "other.pdf", origin: "UPLOAD" }],
          },
        },
        "SAME_NUMBER",
      ],
    ];
    for (const [label, options, reason] of cases) {
      const { stored } = await run(options);
      assert.deepEqual(
        untied(stored).map((document) => document.ruleRefusal),
        [{ reason, ruleId: "rule-1" }],
        label,
      );
    }
  });

  it("a Jev suggestion carries the reason too", async () => {
    const { stored } = await run({
      lines: lines("Amount due: $200.00 USD"),
      jevSure: true,
    });
    assert.deepEqual(
      stored.map((document) => [
        Boolean(document.suggestion),
        document.ruleRefusal,
      ]),
      [[true, { reason: "OUTLIER", ruleId: "rule-1" }]],
    );
  });

  it("no reason where no rule's key matched, or the rules are off", async () => {
    for (const [label, options] of [
      [
        "another VAT number",
        {
          lines: [
            "Invoice",
            "Supplier VAT: FR12345678901",
            ...lines().slice(2),
          ],
        },
      ],
      ["rules off", { live: false, lines: lines("Amount due: $200.00 USD") }],
    ] as [string, Parameters<typeof run>[0]][]) {
      const { stored } = await run(options);
      assert.deepEqual(
        stored.map((document) => document.ruleRefusal ?? null),
        [null],
        label,
      );
    }
  });
});

/*
  sameContentVerdict, ALONE (task os-hianyzo-szamla-tartalom-duplikatum). WHAT TURNS THIS RED: a silent MAILBOX copy (FAILED, or READ
  without a kind) keeps the file out again; a copy that counts stops keeping it out (a candidate, any human review state but
  UNASSIGNED, a superseded or duplicate mailbox copy); an UNASSIGNED copy is no longer offered for promotion; or only the oldest copy
  is weighed (a silent copy first and a candidate after it).
*/
describe("sameContentVerdict", () => {
  const copy = (
    over: Partial<Parameters<typeof sameContentVerdict>[0][number]>,
  ) => ({
    id: "c",
    reviewState: null,
    status: "READ",
    kind: "INVOICE",
    origin: "MAILBOX",
    ...over,
  });
  it("no copy: not a duplicate, nothing to promote", () => {
    assert.deepEqual(sameContentVerdict([]), {
      duplicate: false,
      unassigned: null,
    });
  });
  it("a silent MAILBOX copy (FAILED, or READ without a kind) is no duplicate", () => {
    for (const silent of [
      copy({ status: "FAILED", kind: null }),
      copy({ status: "FAILED" }),
      copy({ kind: null }),
      copy({ status: "LATE_CORRECTION", kind: null }),
    ])
      assert.deepEqual(
        sameContentVerdict([silent]),
        { duplicate: false, unassigned: null },
        JSON.stringify(silent),
      );
  });
  it("a copy that counts is a duplicate: a candidate by its read branch or its origin, a human review state, a superseded or duplicate mailbox copy", () => {
    for (const counts of [
      copy({}),
      copy({ kind: "PROFORMA" }),
      copy({ origin: "COLLECTED_MAIL", status: "FAILED", kind: null }),
      copy({ reviewState: "SUGGESTED", status: "FAILED", kind: null }),
      copy({ status: "SUPERSEDED", kind: null }),
      copy({ status: "DUPLICATE", kind: null }),
    ])
      assert.equal(
        sameContentVerdict([counts]).duplicate,
        true,
        JSON.stringify(counts),
      );
  });
  it("every copy is weighed, not only the oldest: a silent one first and a candidate after it is a duplicate", () => {
    assert.equal(
      sameContentVerdict([
        copy({ id: "old", status: "FAILED", kind: null }),
        copy({ id: "new", origin: "COLLECTED_MAIL" }),
      ]).duplicate,
      true,
    );
  });
  it("an UNASSIGNED copy is offered for promotion, also next to a silent mailbox copy", () => {
    const unassigned = copy({
      id: "u",
      reviewState: "UNASSIGNED",
      origin: "COLLECTED_MAIL",
    });
    assert.deepEqual(sameContentVerdict([unassigned]), {
      duplicate: false,
      unassigned,
    });
    assert.deepEqual(
      sameContentVerdict([copy({ status: "FAILED", kind: null }), unassigned]),
      { duplicate: false, unassigned },
    );
  });
});

/*
  A KIESETT SAME_CONTENT SOROK ÚJRAOLVASÁSA (task os-begyujtes-ujrafeldolgozas, acrobot 69950/69953). MI PIROSÍT: a verzióváltás nem
  engedi újraolvasni a dokumentum nélküli SAME_CONTENT leveleket (a CM9480 és a CM9437 #3386 után is kiesve marad); vagy a napi
  UNMATCHED-újraolvasás is újraolvassa őket (minden nap újra letöltené, a Gmail-kvóta); vagy a kényszerített vagy száraz újraértékelés
  kihagyja őket.
*/
describe("InvoiceCollectionService re-reads the same-content drops only when the rules changed", () => {
  const messages = { "m-1": [] as { fileName: string; buffer: Buffer }[] };
  it("not by default, and not on the daily unmatched retry alone", async () => {
    const { collection, sameContentFlags, seenFlags } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages,
      retryDue: true,
    });
    await collection.run("MANUAL");
    assert.deepEqual([seenFlags, sameContentFlags], [[true], [false]]);
  });
  it("yes when the rules version changed since the last complete run", async () => {
    const { collection, sameContentFlags } = setup({
      environment: env(["GMAIL_FOXPOST"]),
      messages,
      rulesChanged: true,
      retryDue: false,
    });
    await collection.run("MANUAL");
    assert.deepEqual(sameContentFlags, [true]);
  });
  it("yes on a forced re-read (reevaluate --apply) and on the dry one", async () => {
    const forced = setup({ environment: env(["GMAIL_FOXPOST"]), messages });
    await forced.collection.reevaluate(true);
    assert.deepEqual(forced.sameContentFlags, [true]);
    const dry = setup({ environment: env(["GMAIL_FOXPOST"]), messages });
    await dry.collection.reevaluate(false);
    assert.deepEqual(dry.sameContentFlags, [true]);
  });
});
