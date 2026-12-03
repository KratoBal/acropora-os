import { connect, constants, type ClientHttp2Session } from "node:http2";

import type { ApplePushTokenStore } from "./apple-registrations.repository.js";
import type { AppleWalletConfig } from "./loyalty-wallet.config.js";

/**
 * THE APPLE WALLET PUSH (card ec749b25, step 3 of the Wallet refresh chain; acrobot 65848). After a card text or picture changes, every
 * registered device is told that its pass changed; the Wallet then asks the pass list and downloads the new pass (murena's step 2 serves
 * it). The push itself carries nothing.
 *
 * SOURCE (Apple's documentation, read on 2026-12-03 through the quarantine reader, so as a summary, not word for word):
 *   - "Adding a Web Service to Update Passes" (WalletPasses) and the Wallet Developer Guide, "Updating a Pass" (2018): the push goes with
 *     the SAME certificate and private key that sign the pass, to the device's push token, with an EMPTY JSON payload; an invalid token
 *     reported by APNs means the device's registration is removed; pass update pushes work in the PRODUCTION environment only; do not send
 *     needless pushes.
 *   - "Sending notification requests to APNs" (UserNotifications): HTTP/2 over TLS, `api.push.apple.com:443`, `POST /3/device/<token>`,
 *     `apns-topic` required (here: the Pass Type ID, the certificate's topic), `authorization: bearer` only for token-based auth (not
 *     used: certificate-based), `apns-push-type` required on watchOS 6+, recommended elsewhere; the listed types (alert, background, voip,
 *     location, mdm, liveactivity, widgets, controls, fileprovider, complication, pushtotalk, accessory) name none for a pass, so it is
 *     NOT sent. Payload at most 4 KB.
 *
 * NO NEW SECRET: the certificate, the key and its passphrase are the pass signer's (`APPLE_WALLET_SIGNER_CERT_FILE`, `..._KEY_FILE`,
 * `APPLE_WALLET_KEY_PASSPHRASE`, docs/LOYALTY-WALLET.md). WHAT IS NOT VERIFIED: a real push to a real device (production APNs, a real Pass
 * Type ID certificate, an iPhone); whether APNs accepts the request without `apns-push-type` for a pass topic; the exact 400 reasons for a
 * bad token (we take `BadDeviceToken`, `DeviceTokenNotForTopic` and every 410 as "remove").
 */
export const APNS_HOST = "https://api.push.apple.com:443";

/** One push's answer: the HTTP status and APNs' `reason` code (from its JSON body), nothing else. */
export interface ApnsAnswer {
  status: number;
  reason: string | null;
}

/** The connection the push uses: one per run, closed after it. Tests give a fake; production opens HTTP/2 with the signer certificate. */
export interface ApnsConnection {
  send(pushToken: string): Promise<ApnsAnswer>;
  close(): void;
}

export type ApnsConnect = (apple: AppleWalletConfig) => ApnsConnection;

/**
 * An HTTP/2 connection to `host` with the pass signer's certificate as the TLS client certificate. `tls` is for the test's local server
 * only (its own CA); production uses `connectApns`, the APNs host with the system's trust.
 */
export function apnsConnector(
  host: string,
  tls: { ca?: string; checkServerIdentity?: () => undefined } = {},
  /** How long one push may wait for its answer; the test makes it short. */
  timeoutMs = APNS_TIMEOUT_MS,
): ApnsConnect {
  return (apple) => openApns(host, apple, tls, timeoutMs);
}

/** One push waits at most this long for APNs' answer; then it is a failure (`APNS_TIMEOUT`), and the run goes on to the next device. */
export const APNS_TIMEOUT_MS = 15_000;

/** The production connection: HTTP/2 to APNs with the pass signer's certificate. */
export const connectApns: ApnsConnect = apnsConnector(APNS_HOST);

function openApns(
  host: string,
  apple: AppleWalletConfig,
  tls: { ca?: string; checkServerIdentity?: () => undefined },
  timeoutMs: number,
): ApnsConnection {
  const session: ClientHttp2Session = connect(host, {
    cert: apple.signerCertPem,
    key: apple.signerKeyPem,
    passphrase: apple.keyPassphrase,
    ...tls,
  });
  // a broken session surfaces on each request as a failure; the session error itself must not crash the process
  session.on("error", () => undefined);
  return {
    send: (pushToken) =>
      new Promise<ApnsAnswer>((resolve, reject) => {
        const request = session.request({
          [constants.HTTP2_HEADER_METHOD]: "POST",
          [constants.HTTP2_HEADER_PATH]: `/3/device/${encodeURIComponent(pushToken)}`,
          "apns-topic": apple.passTypeId,
          "content-type": "application/json",
        });
        let status = 0;
        let body = "";
        /*
          SETTLED EXACTLY ONCE, ON EVERY PATH (barracuda, #3192): a stream closed with NGHTTP2_CANCEL (our timeout) or NO_ERROR emits
          neither 'error' nor 'end', so a promise that waited only for those two would wait forever, stop the run on this device and
          leave the session open. The timeout rejects BEFORE it closes the stream, and 'close' settles whatever is still open.
        */
        let settled = false;
        const settle = (outcome: () => void) => {
          if (settled) return;
          settled = true;
          outcome();
        };
        request.setEncoding("utf8");
        request.setTimeout(timeoutMs, () => {
          settle(() => reject(new Error("APNS_TIMEOUT")));
          request.close(constants.NGHTTP2_CANCEL);
        });
        request.on("response", (headers) => {
          status = Number(headers[constants.HTTP2_HEADER_STATUS] ?? 0);
        });
        request.on("data", (chunk: string) => {
          if (body.length < 4096) body += chunk;
        });
        request.on("end", () =>
          settle(() => resolve({ status, reason: apnsReason(body) })),
        );
        request.on("error", (error) => settle(() => reject(error)));
        request.on("close", () =>
          settle(() => reject(new Error("APNS_STREAM_CLOSED"))),
        );
        request.end("{}");
      }),
    close: () => session.close(),
  };
}

/** APNs' `reason` from its error body (`{"reason":"BadDeviceToken"}`), or null; only a short code, never the body itself. */
export function apnsReason(body: string): string | null {
  try {
    const reason = (JSON.parse(body) as { reason?: unknown }).reason;
    return typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason)
      ? reason
      : null;
  } catch {
    return null;
  }
}

/**
 * The token is gone: 410 (Unregistered), or a 400 that names the token itself as bad, or as another app's (`DeviceTokenNotForTopic`: a
 * well-formed token of another topic never reaches a Wallet of ours, and kept it would be pushed after every change; barracuda,
 * 2026-12-03, point 7).
 */
export const isDeadToken = (answer: ApnsAnswer): boolean =>
  answer.status === 410 ||
  (answer.status === 400 &&
    (answer.reason === "BadDeviceToken" ||
      answer.reason === "DeviceTokenNotForTopic"));

export interface ApplePushCounts {
  /** registered devices (distinct push tokens) */
  devices: number;
  /** APNs accepted (200) */
  sent: number;
  /** dead tokens whose registrations were removed */
  removed: number;
  /** other answers or connection failures: the status or reason codes, at most a few, for the log */
  failed: number;
  failures: string[];
}

/**
 * ONE RUN: every registered device once. No device, no connection. A 200 is sent; a dead token's registrations are removed (the device
 * registers again when it adds the pass anew); anything else is counted with its code, and the run goes on. Never throws.
 */
export async function pushPassUpdates(
  apple: AppleWalletConfig,
  store: ApplePushTokenStore,
  open: ApnsConnect,
): Promise<ApplePushCounts> {
  const counts: ApplePushCounts = {
    devices: 0,
    sent: 0,
    removed: 0,
    failed: 0,
    failures: [],
  };
  let tokens: string[];
  try {
    tokens = await store.allPushTokens();
  } catch {
    counts.failed = 1;
    counts.failures.push("REGISTRATIONS_UNREADABLE");
    return counts;
  }
  counts.devices = tokens.length;
  if (tokens.length === 0) return counts;
  let connection: ApnsConnection;
  try {
    connection = open(apple);
  } catch {
    counts.failed = tokens.length;
    counts.failures.push("APNS_CONNECT_FAILED");
    return counts;
  }
  const fail = (code: string) => {
    counts.failed += 1;
    if (counts.failures.length < 5) counts.failures.push(code);
  };
  try {
    for (const token of tokens) {
      let answer: ApnsAnswer;
      try {
        answer = await connection.send(token);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        fail(
          code === "APNS_TIMEOUT" || code === "APNS_STREAM_CLOSED"
            ? code
            : "APNS_REQUEST_FAILED",
        );
        continue;
      }
      if (answer.status === 200) counts.sent += 1;
      else if (isDeadToken(answer)) {
        try {
          counts.removed += await store.removeByPushToken(token);
        } catch {
          fail("REMOVE_FAILED");
        }
      } else
        fail(
          `HTTP ${answer.status}${answer.reason ? ` ${answer.reason}` : ""}`,
        );
    }
  } finally {
    connection.close();
  }
  return counts;
}
