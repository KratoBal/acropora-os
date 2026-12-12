import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import { describe, it } from "node:test";

import ts from "typescript";

import { ASSISTANT_SIDE_EFFECT_GETS } from "./assistant-readonly.policy.js";

/*
  EVERY GET THAT REACHES THE PAYEE WRITE IS ON THE ASSISTANT'S DENY LIST (task os-asszisztens-get-or; barracuda 70082).

  `ASSISTANT_SIDE_EFFECT_GETS` is kept by hand. The Hiányzó számlák `compute` writes the payee verdict cache (checkPayees → setPayee),
  so a GET that reaches it is a write the assistant's read-only session must not run. #3396 made the suggestions list reach it, and
  the hand-kept list did not know (fixed in #3400). This spec reads the source: from every class method and top-level function, which
  calls reach `MissingInvoicesService.compute`, through
    - `this.method(...)` in the same class,
    - `this.field.method(...)` where the field's declared type names a known class,
    - a call on a receiver named like `missing` (`this.missing`, `deps.missing`, `missingInvoices`) to a MissingInvoicesService method,
    - a call of a top-level function;
  and every `@Get` handler that reaches it must be on the list, or on ALLOWED below with its reason.

  WHAT IT DOES NOT SEE, said out loud: a closure kept in a field (the dashboard's cache loader is built in the constructor), a call
  through a variable of another name, a dynamic call. A listed GET the analysis does not find must therefore be on REACHED_UNSEEN with
  how it reaches the write, so the list stays checkable both ways.

  WHAT TURNS THIS RED: a new GET reaching compute and on neither list; a listed GET the analysis neither finds nor explains; an ALLOWED
  or REACHED_UNSEEN entry that no longer applies; the analysis losing one of its paths (the control case).
*/

const SINK = "MissingInvoicesService.compute";

/** A GET that reaches compute and may stay open to the assistant: none today. */
const ALLOWED: Record<string, string> = {};

/** Listed GETs the analysis cannot see, with how they reach the write. */
const REACHED_UNSEEN: Record<string, string> = {
  "dashboard/widgets":
    "a MissingInvoicesSummaryCache loader built in the DashboardWidgetsService constructor (a closure in a field)",
  "integrations/nav/invoices/:id":
    "not compute: the lazy NAV queryInvoiceData writes saveParsedData / markError",
};

/** Each `@Get` endpoint whose handler reaches the sink, from the given sources. */
export function getsReaching(
  sources: readonly { name: string; text: string }[],
  sink: string = SINK,
): string[] {
  const parsed = sources.map((s) =>
    ts.createSourceFile(s.name, s.text, ts.ScriptTarget.Latest, true),
  );
  type ClassInfo = {
    source: ts.SourceFile;
    declaration: ts.ClassDeclaration;
    fields: Map<string, string>;
    methods: Map<string, ts.Node>;
  };
  const classes = new Map<string, ClassInfo>();
  const functions = new Map<string, { node: ts.Node; source: ts.SourceFile }>();
  // the class a declared type names: for a utility wrapper (Pick<X, ...>, Readonly<X>, ...) its first type argument, else the first
  // capitalised identifier (X, X | null); barracuda 70098: the first identifier of Pick<X, ...> is "Pick"
  const WRAPPERS = new Set([
    "Pick",
    "Omit",
    "Readonly",
    "Partial",
    "Required",
    "NonNullable",
  ]);
  const typeClass = (
    type: ts.TypeNode | undefined,
    source: ts.SourceFile,
  ): string | null => {
    if (!type) return null;
    if (
      ts.isTypeReferenceNode(type) &&
      WRAPPERS.has(type.typeName.getText(source))
    )
      return typeClass(type.typeArguments?.[0], source);
    return type.getText(source).match(/\b([A-Z]\w*)\b/)?.[1] ?? null;
  };
  for (const source of parsed)
    for (const statement of source.statements) {
      if (ts.isClassDeclaration(statement) && statement.name) {
        const info: ClassInfo = {
          source,
          declaration: statement,
          fields: new Map(),
          methods: new Map(),
        };
        for (const member of statement.members) {
          if (ts.isConstructorDeclaration(member))
            for (const parameter of member.parameters) {
              const type = typeClass(parameter.type, source);
              if (type && ts.isIdentifier(parameter.name))
                info.fields.set(parameter.name.text, type);
            }
          if (
            ts.isPropertyDeclaration(member) &&
            ts.isIdentifier(member.name)
          ) {
            const type = typeClass(member.type, source);
            if (type) info.fields.set(member.name.text, type);
            if (
              member.initializer &&
              (ts.isArrowFunction(member.initializer) ||
                ts.isFunctionExpression(member.initializer))
            )
              info.methods.set(member.name.text, member.initializer);
          }
          if (
            (ts.isMethodDeclaration(member) || ts.isGetAccessor(member)) &&
            member.body &&
            ts.isIdentifier(member.name)
          )
            info.methods.set(member.name.text, member);
        }
        classes.set(statement.name.text, info);
      }
      if (
        ts.isFunctionDeclaration(statement) &&
        statement.name &&
        statement.body
      )
        functions.set(statement.name.text, { node: statement, source });
    }
  const [sinkClass] = sink.split(".");
  const callsOf = (
    node: ts.Node,
    source: ts.SourceFile,
    owner: string | null,
  ) => {
    const found: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        if (ts.isPropertyAccessExpression(callee)) {
          const name = callee.name.text;
          const receiver = callee.expression;
          if (receiver.kind === ts.SyntaxKind.ThisKeyword && owner)
            found.push(`${owner}.${name}`);
          else {
            const last = receiver.getText(source).split(".").pop() ?? "";
            if (
              owner &&
              ts.isPropertyAccessExpression(receiver) &&
              receiver.expression.kind === ts.SyntaxKind.ThisKeyword
            ) {
              const type = classes.get(owner)?.fields.get(receiver.name.text);
              if (type) found.push(`${type}.${name}`);
            }
            if (/missing/i.test(last)) found.push(`${sinkClass}.${name}`);
          }
        } else if (ts.isIdentifier(callee) && functions.has(callee.text))
          found.push(`fn:${callee.text}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
  };
  const edges = new Map<string, string[]>();
  for (const [name, info] of classes)
    for (const [method, node] of info.methods)
      edges.set(`${name}.${method}`, callsOf(node, info.source, name));
  for (const [name, fn] of functions)
    edges.set(`fn:${name}`, callsOf(fn.node, fn.source, null));
  const reaches = new Set([sink]);
  for (let changed = true; changed;) {
    changed = false;
    for (const [node, calls] of edges)
      if (!reaches.has(node) && calls.some((call) => reaches.has(call))) {
        reaches.add(node);
        changed = true;
      }
  }
  const decorator = (node: ts.Node, name: string) =>
    (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []).find(
      (d) =>
        ts.isCallExpression(d.expression) &&
        ts.isIdentifier(d.expression.expression) &&
        d.expression.expression.text === name,
    );
  const path = (d: ts.Decorator | undefined) => {
    const first =
      d && ts.isCallExpression(d.expression)
        ? d.expression.arguments[0]
        : undefined;
    return first && ts.isStringLiteral(first) ? first.text : "";
  };
  const endpoints: string[] = [];
  for (const [name, info] of classes) {
    const controller = decorator(info.declaration, "Controller");
    if (!controller) continue;
    for (const member of info.declaration.members) {
      if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name))
        continue;
      const get = decorator(member, "Get");
      if (get && reaches.has(`${name}.${member.name.text}`))
        endpoints.push([path(controller), path(get)].filter(Boolean).join("/"));
    }
  }
  return endpoints.sort();
}

async function sources() {
  const found: { name: string; text: string }[] = [];
  for await (const file of glob("src/**/*.ts"))
    if (!file.endsWith(".spec.ts") && !file.endsWith(".d.ts"))
      found.push({ name: file, text: readFileSync(file, "utf8") });
  assert.ok(
    found.length > 500,
    `read only ${found.length} files: is the working directory apps/api?`,
  );
  return found;
}

describe("the assistant's denied GETs against the source", () => {
  it("every GET that reaches the payee write is denied, or allowed with a reason; every listed one is found or explained", async () => {
    const reaching = getsReaching(await sources());
    const listed = ASSISTANT_SIDE_EFFECT_GETS.map(
      (route) => route.endpoint as string,
    );
    assert.deepEqual(
      reaching.filter((e) => !listed.includes(e) && !(e in ALLOWED)),
      [],
      "a GET reaches compute but is not on ASSISTANT_SIDE_EFFECT_GETS",
    );
    assert.deepEqual(
      listed
        .filter((e) => !reaching.includes(e) && !(e in REACHED_UNSEEN))
        .sort(),
      [],
      "a listed GET the analysis does not find and REACHED_UNSEEN does not explain",
    );
    assert.deepEqual(
      [
        ...Object.keys(ALLOWED).filter((e) => !reaching.includes(e)),
        ...Object.keys(REACHED_UNSEEN).filter(
          (e) => reaching.includes(e) || !listed.includes(e),
        ),
      ],
      [],
      "a stale ALLOWED or REACHED_UNSEEN entry",
    );
    // the analysis sees the cases #3400 fixed: if it stops seeing them, the guard is blind
    for (const known of [
      "missing-invoices/suggestions",
      "billing/due-invoices",
      "billing/incoming-documents/:id/review",
      "billing/incoming-documents/:id/pdf",
    ])
      assert.ok(reaching.includes(known), known);
    // the supplier fill plan reads the pairs WITHOUT the payee write (computeReadOnly), so it is not on the denied list and the assistant may call it
    assert.equal(
      reaching.includes("billing/supplier-account-fill-plan"),
      false,
    );
  });

  it("the control: every path is followed, and an unrelated call is not", () => {
    const text = `
      export class MissingInvoicesService {
        private compute() { return 1; }
        documentPairings() { return this.compute(); }
        harmless() { return 2; }
      }
      export function loadThing(deps: { missing: MissingInvoicesService }) { return deps.missing.documentPairings(); }
      export class ReviewService {
        constructor(private readonly missing: MissingInvoicesService) {}
        review() { return this.inner(); }
        private inner() { return this.missing.documentPairings(); }
        quiet() { return this.missing.harmless(); }
      }
      export class OtherService { documentPairings() { return 3; } }
      export class PickedService {
        constructor(private readonly ledger: Pick<MissingInvoicesService, "documentPairings">) {}
        load() { return this.ledger.documentPairings(); }
      }
      @Controller("x")
      export class XController {
        constructor(private readonly reviews: ReviewService, private readonly other: OtherService, private readonly missing: MissingInvoicesService, private readonly picked: Readonly<PickedService>) {}
        @Get("via-pick-typed-field") g() { return this.picked.load(); }
        @Get("via-field") a() { return this.reviews.review(); }
        @Get("via-function") b() { return loadThing({ missing: this.missing }); }
        @Get("direct") c() { return this.missing.documentPairings(); }
        @Get() d() { return this.reviews.quiet(); }
        @Get("same-name-other-class") e() { return this.other.documentPairings(); }
        @Post("not-a-get") f() { return this.missing.documentPairings(); }
      }`;
    assert.deepEqual(getsReaching([{ name: "x.ts", text }]), [
      "x/direct",
      "x/via-field",
      "x/via-function",
      "x/via-pick-typed-field",
    ]);
  });
});
