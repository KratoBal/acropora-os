import {
  X509Certificate,
  createHash,
  createPrivateKey,
  sign as cryptoSign,
} from "node:crypto";

/**
 * EGY LEVÁLASZTOTT (DETACHED) PKCS#7 / CMS ALÁÍRÁS, a node beépített kriptójával (új függőség nélkül). Az Apple Wallet pass-nak ez az
 * `signature` fájlja: a `manifest.json` leválasztott aláírása a Pass Type ID tanúsítvány privát kulcsával, a WWDR köztes tanúsítvánnyal
 * együtt, és az aláírás idejével (S/MIME `signing-time`), ahogy az Apple Wallet Developer Guide (Pass Design and Creation, 2018-01-16)
 * előírja. A szerkezet az RFC 5652 SignedData-ja: egy aláíró, aláírt attribútumokkal (content-type, signing-time, message-digest).
 *
 * MIÉRT NEM KÖNYVTÁR: a repóban nincs CMS-aláíró, és egy új, nagy függőség (a node-forge a közelmúltban hat kiadást kapott) súlyosabb
 * döntés, mint ez a kb. száz sor. A bizonyíték az `openssl smime -verify`: a teszt nem a saját olvasónkkal, hanem az OpenSSL-lel ellenőriz.
 */

const OID = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  rsaEncryption: "1.2.840.113549.1.1.1",
  sha1: "1.3.14.3.2.26",
  sha256: "2.16.840.1.101.3.4.2.1",
} as const;

export type CmsDigest = "sha1" | "sha256";

function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest = Math.floor(rest / 256))
    bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};

const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
/** DER SET OF: az elemek kódolt bájtjai szerint rendezve (kanonikus sorrend). */
const setOf = (...items: Buffer[]) =>
  tlv(0x31, ...[...items].sort((a, b) => Buffer.compare(a, b)));
const octetString = (value: Buffer) => tlv(0x04, value);
const integerOne = Buffer.from([0x02, 0x01, 0x01]);
const nullValue = Buffer.from([0x05, 0x00]);

function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk = [part % 128];
    for (
      let rest = Math.floor(part / 128);
      rest > 0;
      rest = Math.floor(rest / 128)
    )
      chunk.unshift((rest % 128) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

const pad = (value: number) => String(value).padStart(2, "0");
function utcTime(at: Date): Buffer {
  const text = `${pad(at.getUTCFullYear() % 100)}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, "ascii"));
}

const algorithm = (dotted: string) => sequence(oid(dotted), nullValue);
const attribute = (dotted: string, value: Buffer) =>
  sequence(oid(dotted), setOf(value));

/** Egy DER elem fejléce és vége az `offset`-nél. */
function read(buffer: Buffer, offset: number) {
  const tag = buffer[offset]!;
  let size = buffer[offset + 1]!;
  let header = 2;
  if (size & 0x80) {
    const count = size & 0x7f;
    size = 0;
    for (let i = 0; i < count; i += 1)
      size = size * 256 + buffer[offset + 2 + i]!;
    header = 2 + count;
  }
  return {
    tag,
    start: offset,
    bodyStart: offset + header,
    end: offset + header + size,
  };
}

/**
 * A tanúsítvány kiállítója (Name) és sorszáma (INTEGER), DER-ben, ahogy az aláíró azonosításához (issuerAndSerialNumber) kell.
 * Certificate ::= SEQUENCE { tbsCertificate SEQUENCE { [0] version?, serialNumber, signature, issuer, ... }, ... }
 */
function issuerAndSerial(certificate: Buffer): Buffer {
  const outer = read(certificate, 0);
  const tbs = read(certificate, outer.bodyStart);
  let cursor = tbs.bodyStart;
  let element = read(certificate, cursor);
  if (element.tag === 0xa0) {
    cursor = element.end;
    element = read(certificate, cursor);
  }
  const serial = certificate.subarray(element.start, element.end);
  const signatureAlgorithm = read(certificate, element.end);
  const issuer = read(certificate, signatureAlgorithm.end);
  return sequence(certificate.subarray(issuer.start, issuer.end), serial);
}

export interface CmsSignInput {
  /** amit leválasztva aláírunk (a manifest.json bájtjai) */
  content: Buffer;
  signerCertPem: string;
  signerKeyPem: string;
  keyPassphrase?: string;
  /** a köztes tanúsítványok (WWDR), az aláíróé után kerülnek a csomagba */
  extraCertsPem: string[];
  digest: CmsDigest;
  signedAt?: Date;
}

/** A DER-kódolt leválasztott CMS SignedData. */
export function signDetached(input: CmsSignInput): Buffer {
  const signer = new X509Certificate(input.signerCertPem);
  const extras = input.extraCertsPem.map((pem) => new X509Certificate(pem).raw);
  const key = createPrivateKey({
    key: input.signerKeyPem,
    ...(input.keyPassphrase ? { passphrase: input.keyPassphrase } : {}),
  });
  const digestOid = input.digest === "sha1" ? OID.sha1 : OID.sha256;

  const attributes = [
    attribute(OID.contentType, oid(OID.data)),
    attribute(OID.signingTime, utcTime(input.signedAt ?? new Date())),
    attribute(
      OID.messageDigest,
      octetString(createHash(input.digest).update(input.content).digest()),
    ),
  ];
  // az aláírás az attribútumok SET-jén (0x31) megy, a SignerInfo-ban ugyanez [0] IMPLICIT címkével (0xA0)
  const signedAttributes = setOf(...attributes);
  const signature = cryptoSign(input.digest, signedAttributes, key);
  const implicit = Buffer.concat([
    Buffer.from([0xa0]),
    signedAttributes.subarray(1),
  ]);

  const signerInfo = sequence(
    integerOne,
    issuerAndSerial(signer.raw),
    algorithm(digestOid),
    implicit,
    algorithm(OID.rsaEncryption),
    octetString(signature),
  );
  const signedData = sequence(
    integerOne,
    setOf(algorithm(digestOid)),
    sequence(oid(OID.data)),
    tlv(0xa0, signer.raw, ...extras),
    setOf(signerInfo),
  );
  return sequence(oid(OID.signedData), tlv(0xa0, signedData));
}
