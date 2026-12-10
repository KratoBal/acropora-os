/**
 * Audited at main@1f94b836. Conditional writes still require denial.
 * Re-audited 2026-12-10 (task os-asszisztens-javaslat-get): four GETs reach the same compute chain and were missing; the suggestions
 * list does since #3396 (its debit pair was dead before). Since task os-asszisztens-get-or a source-reading spec
 * (assistant-side-effect-gets.spec.ts) finds every GET that reaches compute; it found billing/incoming-documents/:id/pdf.
 */
export const ASSISTANT_SIDE_EFFECT_GETS = [
  {
    endpoint: "missing-invoices/months",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/months/:month",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/months/:month/missing.xlsx",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/months/:month/accountant-package.pdf",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/months/:month/package-check",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/items/:id",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/items/:id/candidate-diagnosis",
    reason: "compute → checkPayees → setPayee",
  },
  {
    endpoint: "missing-invoices/suggestions",
    reason: "openDebitsForSuggestions → compute → setPayee",
  },
  {
    endpoint: "missing-invoices/items/:id/jev-suggestion",
    reason: "compute + JEV DecisionRun writes",
  },
  {
    endpoint: "billing/incoming-documents",
    reason: "documentPairings → compute → setPayee",
  },
  {
    endpoint: "billing/incoming-documents/:id",
    reason: "documentPairings → compute → setPayee",
  },
  {
    endpoint: "billing/incoming-documents/:id/pdf",
    reason: "mailboxPdf → documentPairings → compute → setPayee",
  },
  {
    endpoint: "billing/incoming-documents/:id/review",
    reason: "review → documentPairings → compute → setPayee",
  },
  {
    endpoint: "billing/due-invoices",
    reason: "loadDueInvoices → dueInvoicesBankData → compute → setPayee",
  },
  {
    endpoint: "integrations/nav/invoices/:id",
    reason: "lazy queryInvoiceData → saveParsedData / markError",
  },
  {
    endpoint: "dashboard/widgets",
    reason:
      "missing-invoices loader → months → compute → setPayee (also on cache miss)",
  },
] as const;

/**
 * All authentication/session/password/issuance routes, including public login.
 * The asset export too: up to 5000 rows in one answer, while the assistant can
 * still read the paged list (card 323e9b38).
 */
export const ASSISTANT_FORBIDDEN_PREFIXES = [
  "auth",
  "sessions",
  "password",
  "service/assets/export",
  "service/assets/export.xlsx",
] as const;

export function assistantEndpointDenied(endpoint: string): boolean {
  const normalized = endpoint.replace(/^\/+|\/+$/g, "");
  return (
    ASSISTANT_FORBIDDEN_PREFIXES.some(
      (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
    ) ||
    ASSISTANT_SIDE_EFFECT_GETS.some((route) => route.endpoint === normalized)
  );
}
