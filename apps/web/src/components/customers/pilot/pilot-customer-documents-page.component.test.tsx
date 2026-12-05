import { render, screen, waitFor } from "@testing-library/react";
import type { CustomerDetail, Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotCustomerDocumentsPage } from "./pilot-customer-documents-page";

/**
 * THE PARTNER'S DOCUMENTS PAGE (t-20261204-dokumodell-tar, step 2, the partner slice): the pilot page at `/vevok/[customerId]/dokumentumok`.
 * WHAT TURNS IT RED: a page that asks another address than the customer's own list, offers roles other than the partner's, lets a supplier's mirror row
 * take an upload, or shows the card to someone without the customer permission.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  documents: vi.fn(),
  uploadDocuments: vi.fn(),
  downloadDocument: vi.fn(),
  downloadDocumentThumbnail: vi.fn(),
  setDocumentCaption: vi.fn(),
  deleteDocument: vi.fn(),
}));
vi.mock("@/lib/api/customers", () => ({ customersApi: api }));

const auth = vi.hoisted(() => ({ role: "OWNER" as string }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "Luca",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    } as Session,
  }),
}));

const customer = (over: Partial<CustomerDetail> = {}): CustomerDetail =>
  ({
    id: "customer-1",
    customerNumber: "VEVO-1",
    type: "COMPANY",
    displayName: "Kovács Anna",
    companyName: "Fővárosi Állat- és Növénykert",
    isActive: true,
    addresses: [],
    ...over,
  }) as unknown as CustomerDetail;

beforeEach(() => {
  vi.clearAllMocks();
  auth.role = "OWNER";
  api.detail.mockResolvedValue(customer());
  api.documents.mockResolvedValue({ items: [] });
});

describe("PilotCustomerDocumentsPage", () => {
  it("shows the partner's name, the card with the partner's roles, and asks the customer's own list", async () => {
    render(<PilotCustomerDocumentsPage customerId="customer-1" />);

    expect(
      await screen.findByText("Fővárosi Állat- és Növénykert"),
    ).toBeTruthy();
    expect(
      await screen.findByRole("heading", { name: "Dokumentumok" }),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        "Ehhez a partnerhez még nincs szerződés vagy más dokumentum.",
      ),
    ).toBeTruthy();
    expect(api.documents).toHaveBeenCalledWith(
      "token-1",
      "customer-1",
      expect.anything(),
    );
    const options = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toEqual(["Szerződés", "Egyéb"]);
    expect(
      screen
        .getByRole("link", { name: "Vissza a partner adatlapjára" })
        .getAttribute("href"),
    ).toBe("/vevok/customer-1");
  });

  it("shows a supplier's mirror row read-only: a note, the list, and no upload", async () => {
    api.detail.mockResolvedValue(customer({ partnerMirror: true }));
    render(<PilotCustomerDocumentsPage customerId="customer-1" />);

    expect(await screen.findByText("Szállítói profil tükör-sora")).toBeTruthy();
    await waitFor(() => expect(api.documents).toHaveBeenCalled());
    expect(screen.queryByRole("option", { name: "Szerződés" })).toBeNull();
  });

  it("shows nobody without the customer permission anything, and asks the server for nothing", () => {
    auth.role = "PARTNER_SERVICE";
    render(<PilotCustomerDocumentsPage customerId="customer-1" />);

    expect(
      screen.getByText("Nincs jogosultságod a partner dokumentumaihoz"),
    ).toBeTruthy();
    expect(api.detail).not.toHaveBeenCalled();
    expect(api.documents).not.toHaveBeenCalled();
  });
});
