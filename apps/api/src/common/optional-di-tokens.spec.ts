import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import { describe, it } from "node:test";

import ts from "typescript";

/*
  AN @Optional() DEPENDENCY THAT NEVER ARRIVES (task os-javaslat-terhelespar-di, acrobot 70005/70006).

  Nest resolves a constructor parameter by its `design:paramtypes` token, unless @Inject(...) names one. A parameter typed with a type that is
  no class (Pick<>, an interface, a type alias, a type-only import, a function type, a literal, or a union: the API builds with strict, so
  `X | null` keeps the null and serializes to Object) gets the token `Object`. Nest has no provider for it, and @Optional() turns the miss into
  a SILENT undefined. Measured in live 2026-12-10: InvoiceCollectionSuggestionsService.missing (the Javasolt számlák debit pair never ran),
  and InvoiceCollectionService.classifier and .supplierRules (the letter classifier and the known-supplier rule never ran, whatever their
  switches said).

  Harmless when the parameter has a REAL default: undefined makes JavaScript use it, and it is the live implementation (clientFactory =
  medusaClientFromEnvironment, clock = () => new Date()). A default of null or undefined is no default: the dependency is dead.

  WHAT TURNS THIS RED: a new dead parameter anywhere in src (the list below grows only by a decision); a known one fixed but still listed; the
  detector stops seeing one of the shapes (the control), or starts flagging an @Inject or a real default.
*/

/** "<file> <Class>.<param>" for each @Optional() constructor parameter without @Inject whose token is Object and whose default is none or null. */
export function deadOptionalParameters(
  fileName: string,
  text: string,
  typeNames: ReadonlySet<string>,
): string[] {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const typeOnly = new Set<string>();
  for (const statement of source.statements)
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const bindings = statement.importClause.namedBindings;
      const fromTypes =
        (statement.moduleSpecifier as ts.StringLiteral).text ===
        "@acropora/types";
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (
            statement.importClause.isTypeOnly ||
            element.isTypeOnly ||
            fromTypes
          )
            typeOnly.add(element.name.text);
    }
  const decoratorName = (decorator: ts.Decorator) => {
    const e = decorator.expression;
    return ts.isCallExpression(e) && ts.isIdentifier(e.expression)
      ? e.expression.text
      : "";
  };
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isConstructorDeclaration(node))
      for (const parameter of node.parameters) {
        const names = (ts.getDecorators(parameter) ?? []).map(decoratorName);
        if (
          !names.includes("Optional") ||
          names.includes("Inject") ||
          !parameter.type
        )
          continue;
        const type = parameter.type;
        const objectToken = ts.isTypeReferenceNode(type)
          ? !!type.typeArguments?.length ||
            typeOnly.has(type.typeName.getText(source)) ||
            typeNames.has(type.typeName.getText(source))
          : ts.isTypeLiteralNode(type) ||
            ts.isUnionTypeNode(type) ||
            ts.isFunctionTypeNode(type);
        const initializer = parameter.initializer;
        const noDefault =
          !initializer ||
          initializer.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isIdentifier(initializer) && initializer.text === "undefined");
        if (objectToken && noDefault) {
          const owner =
            ts.isClassDeclaration(node.parent) && node.parent.name
              ? node.parent.name.text
              : "?";
          found.push(`${fileName} ${owner}.${parameter.name.getText(source)}`);
        }
      }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The names declared as an interface or a type alias anywhere in the files (their token is Object too). */
function declaredTypeNames(texts: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const text of texts) {
    const source = ts.createSourceFile(
      "x.ts",
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
        node.name
      )
        names.add(node.name.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names;
}

/**
 * KNOWN AND OPEN: dead today, fixed by their own PR (task os-gyujto-di-szabalyok): the fix turns live behaviour on for the first time, so it is
 * a decision of its own (acrobot 70009). Remove a line when its PR lands; a fixed line left here turns this red.
 */
const KNOWN_DEAD = [
  "src/missing-invoices/collection/invoice-collection.service.ts InvoiceCollectionService.classifier",
  "src/missing-invoices/collection/invoice-collection.service.ts InvoiceCollectionService.supplierRules",
];

describe("@Optional() parameters whose token is Object and that have no real default", () => {
  it("in src: exactly the known, open ones (a new one is red, a fixed one still listed is red)", async () => {
    const files: string[] = [];
    for await (const file of glob("src/**/*.ts"))
      if (!file.endsWith(".spec.ts") && !file.endsWith(".d.ts"))
        files.push(file);
    assert.ok(
      files.length > 500,
      `walked only ${files.length} files: is the working directory apps/api?`,
    );
    const texts = files.map((file) => readFileSync(file, "utf8"));
    const typeNames = declaredTypeNames(texts);
    const dead = files
      .flatMap((file, i) => deadOptionalParameters(file, texts[i]!, typeNames))
      .sort();
    assert.deepEqual(dead, [...KNOWN_DEAD].sort());
  });

  it("the control: every dead shape is seen; an @Inject and a real default are not", () => {
    const text = `
      import type { OnlyType } from "./x.js";
      import { Optional, Inject } from "@nestjs/common";
      interface Port { run(): void }
      class Real {}
      export class Probe {
        constructor(
          @Optional() private readonly picked?: Pick<Real, "constructor">,
          @Optional() private readonly unionNull: Real | null = null,
          @Optional() private readonly port?: Port,
          @Optional() private readonly typeOnlyImport?: OnlyType,
          @Optional() private readonly literal?: { a: number },
          @Optional() private readonly fn?: () => Date,
          @Optional() @Inject(Real) private readonly injected?: Pick<Real, "constructor">,
          @Optional() private readonly withDefault: () => Date = () => new Date(),
          @Optional() private readonly plainClass?: Real,
        ) {}
      }`;
    const found = deadOptionalParameters(
      "probe.ts",
      text,
      declaredTypeNames([text]),
    );
    assert.deepEqual(
      found.map((line) => line.split(".").pop()),
      ["picked", "unionNull", "port", "typeOnlyImport", "literal", "fn"],
    );
  });
});
