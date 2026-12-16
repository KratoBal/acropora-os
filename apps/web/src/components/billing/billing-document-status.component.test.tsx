import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BillingDocumentStatus } from "./billing-document-status";

/*
  A KIKÜLDÉS IDEJE A LISTÁBAN (kártya ac1ac9b8): az "Elküldve" mellett, hogy mikor (budapesti idő). MI PIROSÍT: az idő hiányzik egy
  elküldött sorról; egy sikertelen vagy idő nélküli sor mégis időt mutat.
*/
describe("BillingDocumentStatus", () => {
  it("names the sending time next to 'Elküldve', in Budapest time", () => {
    render(
      <BillingDocumentStatus
        status="ISSUED"
        emailStatus="SENT"
        emailSentAt="2026-12-16T12:05:00.000Z"
      />,
    );
    expect(screen.getByText(/Elküldve/)).toHaveTextContent(
      /Elküldve 12\. 16\. 13:05/,
    );
  });

  it("no time for a failed sending, nor without one", () => {
    const { unmount } = render(
      <BillingDocumentStatus
        status="ISSUED"
        emailStatus="FAILED"
        emailSentAt="2026-12-16T12:05:00.000Z"
      />,
    );
    expect(screen.getByText(/sikertelen/i)).not.toHaveTextContent(/13:05/);
    unmount();
    render(<BillingDocumentStatus status="ISSUED" emailStatus="SENT" />);
    expect(screen.getByText("Elküldve")).toBeInTheDocument();
  });
});
