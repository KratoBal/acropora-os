import { beforeEach, describe, expect, it, vi } from "vitest";

import { customersApi } from "./customers";

/*
  THE WALLET LINK REVOCATION CALL (B56, task b56-wallet-visszavonas). WHAT TURNS IT RED: the call not going to THIS customer's
  revoke-links path (an id not encoded would let a crafted id change the path), not a POST, or the session's token not passed on.
*/
const request = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock("./client", () => ({
  apiRequest: request.apiRequest,
  apiAuthHeaders: () => ({}),
}));

describe("customersApi.revokeWalletLinks", () => {
  beforeEach(() =>
    request.apiRequest
      .mockReset()
      .mockResolvedValue({ revoked: true, walletLinkVersion: 1 }),
  );

  it("POSTs to the customer's revoke-links path with the token", async () => {
    await customersApi.revokeWalletLinks("tok-1", "cus_abc");
    const [path, token, init] = request.apiRequest.mock.calls[0]!;
    expect(path).toBe("/loyalty-wallet/customers/cus_abc/revoke-links");
    expect(token).toBe("tok-1");
    expect((init as { method: string }).method).toBe("POST");
  });

  it("encodes the id, so it cannot change the path", async () => {
    await customersApi.revokeWalletLinks("t", "a/../b");
    expect(request.apiRequest.mock.calls[0]![0]).toBe(
      "/loyalty-wallet/customers/a%2F..%2Fb/revoke-links",
    );
  });
});
