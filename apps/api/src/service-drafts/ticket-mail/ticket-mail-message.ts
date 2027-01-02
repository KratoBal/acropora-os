/**
 * THE PURE RULES OF AN INCOMING TICKET@ MAIL (card ec7b947b, S2a): who wrote it, whether that can be believed, whether it is a machine's mail, and
 * what the report text is. No database, no network: everything here is a function of the message, so the fixtures in the spec decide it.
 *
 * THE MAIL'S TEXT IS FOREIGN TEXT. These functions only cut and count it; nothing here follows an instruction in it.
 */

/** The headers the rules read, as the Gmail client collects them (names compared case-insensitively there). */
export interface TicketMailHeaders {
  autoSubmitted: string | null;
  precedence: string | null;
  listId: string | null;
  /** EVERY `Authentication-Results` header, in message order: the topmost is the one our own receiving server added. */
  authenticationResults: string[];
}

// NO CONTROL CHARACTER (0x00-0x1f, 0x7f) in an address: a NUL in a stored address would fail the whole record (barracuda, #2646)
const ADDRESS =
  /^[^\s@<>,;"()[\]\\\x00-\x1f\x7f]+@[^\s@<>,;"()[\]\\\x00-\x1f\x7f]+\.[^\s@<>,;"()[\]\\\x00-\x1f\x7f]+$/;

/**
 * The ONE address of a `From` header, lower case, or null. A header with several addresses (or none) is no sender: a report is one person's,
 * and an address list is how a mailing list or a forged header looks.
 */
export function parseSingleAddress(
  from: string | null | undefined,
): string | null {
  if (!from) return null;
  const angled = [...from.matchAll(/<([^<>]*)>/g)].map((m) => m[1]!.trim());
  const candidates = angled.length
    ? angled
    : from.includes(",") || from.includes(";")
      ? []
      : [from.trim()];
  if (candidates.length !== 1) return null;
  const address = candidates[0]!.toLowerCase();
  return ADDRESS.test(address) ? address : null;
}

export type AuthenticationReason =
  | "DMARC_PASS"
  | "NO_HEADER"
  | "MALFORMED"
  | "FOREIGN_AUTHSERV"
  | "DMARC_NOT_PASS"
  /** `dmarc=none`: the From domain publishes no DMARC policy, and no aligned DKIM pass vouches for the From either (card 1eefb610). Not a pass. */
  | "DMARC_NONE"
  /**
   * VERIFIED WITHOUT DMARC (card 1eefb610, acrobot 64122, barracuda's five conditions in 64119): `dmarc=none`, and a `dkim=pass` in the
   * same Gmail header signed for EXACTLY the From domain. Stored apart, so the list shows the mail came this way.
   */
  | "DKIM_ALIGNED_NO_DMARC"
  | "DMARC_AMBIGUOUS"
  | "FROM_DOMAIN_MISMATCH"
  | "NO_FROM";

/**
 * AN `Authentication-Results` HEADER AS RFC 8601 READS IT: the parenthesised comments removed (nested too), the quoted strings kept apart, and
 * the rest cut at the semicolons into the authserv-id and the result entries (method, result, and the `ptype.property=value` pairs of that
 * entry only). Null when the header is MALFORMED: an unbalanced comment, a stray closing parenthesis, an unclosed quote, or an entry that is not
 * `method=result`. A malformed header is never believed (fail closed).
 *
 * WHY NOT A REGEX OVER THE WHOLE TEXT (barracuda, #2645): Gmail writes the ENVELOPE SENDER into the header (the spf comment and
 * `smtp.mailfrom`), and its local part is the attacker's: it can be a quoted string holding "; dmarc=pass header.from=acropora.hu". A search for
 * `dmarc=` over the whole line finds that text first, ahead of the real (failing) dmarc result.
 */
export function parseAuthenticationResults(header: string): {
  authservId: string;
  results: Array<{
    method: string;
    result: string;
    props: Map<string, string>;
  }>;
} | null {
  let flat = "";
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < header.length; index++) {
    const char = header[index]!;
    if (depth > 0) {
      if (char === "\\") index++;
      else if (char === "(") depth++;
      else if (char === ")") depth--;
      continue;
    }
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') {
        quoted = false;
        flat += '"q"';
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "(") depth = 1;
    else if (char === ")") return null;
    else flat += char;
  }
  if (depth > 0 || quoted) return null;
  const segments = flat.split(";");
  const authservId = segments[0]!.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const results: Array<{
    method: string;
    result: string;
    props: Map<string, string>;
  }> = [];
  for (const segment of segments.slice(1)) {
    const text = segment.trim();
    if (!text || /^none$/i.test(text)) continue;
    const entry =
      /^([a-z][a-z0-9-]*)(?:\/\d+)?\s*=\s*([a-z][a-z0-9-]*)(.*)$/is.exec(text);
    if (!entry) return null;
    const props = new Map<string, string>();
    for (const prop of entry[3]!.matchAll(
      /([a-z][a-z0-9-]*\.[a-z0-9.-]+)\s*=\s*("q"|[^\s;]+)/gi,
    ))
      props.set(prop[1]!.toLowerCase(), prop[2]!.toLowerCase());
    results.push({
      method: entry[1]!.toLowerCase(),
      result: entry[2]!.toLowerCase(),
      props,
    });
  }
  return { authservId, results };
}

/**
 * THE VERDICT OF ONE `Authentication-Results` HEADER whose authserv-id is Gmail's: EXACTLY ONE `dmarc` result entry, with the result `pass`, and
 * the `header.from` property standing in THAT entry and equal to the domain of the `From` address that is about to be trusted. Text another
 * entry or a comment carries (the envelope sender, a dkim selector) is never read as a dmarc result.
 */
function gmailHeaderVerdict(
  parsed: {
    results: Array<{
      method: string;
      result: string;
      props: Map<string, string>;
    }>;
  },
  domain: string,
): { verified: boolean; reason: AuthenticationReason } {
  const dmarc = parsed.results.filter((entry) => entry.method === "dmarc");
  if (dmarc.length > 1) return { verified: false, reason: "DMARC_AMBIGUOUS" };
  // a domain without a DMARC policy: only an exactly aligned DKIM pass in this same header can vouch for the From (never fail or a missing entry)
  if (dmarc.length === 1 && dmarc[0]!.result === "none")
    return dkimAlignedVerdict(parsed.results, domain);
  if (dmarc.length === 0 || dmarc[0]!.result !== "pass")
    return { verified: false, reason: "DMARC_NOT_PASS" };
  if (dmarc[0]!.props.get("header.from") !== domain)
    return { verified: false, reason: "FROM_DOMAIN_MISMATCH" };
  return { verified: true, reason: "DMARC_PASS" };
}

/**
 * THE SIGNING DOMAIN A DKIM RESULT ENTRY NAMES, or null. `header.d` when Gmail writes it; else `header.i` ONLY in its bare `@domain` form
 * (Gmail's usual form, measured on the ticket@ mailbox's own headers). An identity with a local part (`anna@x.hu`) is not taken: the
 * signer chooses it, and it could name a subdomain of a parent `d=`. A quoted value was replaced by the parser and never matches.
 */
function dkimSigningDomain(props: Map<string, string>): string | null {
  const d = props.get("header.d");
  if (d !== undefined) return d;
  const i = props.get("header.i");
  return i !== undefined && /^@[^@]+$/.test(i) ? i.slice(1) : null;
}

/**
 * THE `dmarc=none` BRANCH (card 1eefb610; barracuda 64119 a-d): verified ONLY if this header carries a `dkim=pass` whose signing domain is
 * EXACTLY the From domain (no subdomain, no parent, no relaxed alignment), and no other DKIM result for that domain says anything but pass.
 * SPF is never a witness here: at a shared sending provider an aligned SPF pass vouches for the provider, not for the sender.
 */
export function dkimAlignedVerdict(
  results: ReadonlyArray<{
    method: string;
    result: string;
    props: Map<string, string>;
  }>,
  domain: string,
): { verified: boolean; reason: AuthenticationReason } {
  const forDomain = results.filter(
    (entry) =>
      entry.method === "dkim" && dkimSigningDomain(entry.props) === domain,
  );
  if (
    forDomain.length === 0 ||
    forDomain.some((entry) => entry.result !== "pass")
  )
    return { verified: false, reason: "DMARC_NONE" };
  return { verified: true, reason: "DKIM_ALIGNED_NO_DMARC" };
}

/**
 * WHETHER THE `From` CAN BE BELIEVED. A `From` header is written by the sender, so on its own it says nothing about who sent the mail; a forged
 * mail "from" a switched-on colleague would otherwise be filed as theirs.
 *
 * THE RULE DOES NOT DEPEND ON THE ORDER OF THE HEADERS (barracuda, #2649). A sender can write an `Authentication-Results` header of its own into
 * the mail, with Gmail's authserv-id, and which one the mail API lists first is not something to rest the rule on. So EVERY header whose
 * authserv-id is `mx.google.com` is read, and ALL of them must say the same: `dmarc=pass` for the `From` domain (`gmailHeaderVerdict`). One header
 * that fails, is ambiguous or names another domain makes the mail "not verified", wherever it stands. The most a sender can do with a forged
 * header is therefore to spoil its own mail (an unknown sender), never to get one through. What stays outside this rule: if Gmail's own header
 * were ever missing, a forged one alone would pass; Gmail always adds its own, and the test mail at the end of S2 measures that.
 *
 * - A header with another authserv-id is another system's and is ignored (it is not our verdict); at least one Gmail header is required.
 * - A header that is malformed (an unbalanced comment, a stray parenthesis, an unclosed quote) and starts as Gmail's is never believed; a
 *   malformed header that does not start as Gmail's cannot give a pass, and is ignored.
 *
 * Anything else is "not verified", and the caller treats the mail as from an unknown sender (no name, no place, no AI).
 */
export function authenticationVerdict(
  results: readonly string[],
  fromAddress: string | null,
): { verified: boolean; reason: AuthenticationReason } {
  if (!fromAddress) return { verified: false, reason: "NO_FROM" };
  if (results.length === 0) return { verified: false, reason: "NO_HEADER" };
  const domain = fromAddress.slice(fromAddress.lastIndexOf("@") + 1);
  let gmailHeaders = 0;
  // the weakest verified way any Gmail header took: one header verified only by its aligned DKIM marks the whole mail so (the list shows it)
  let withoutDmarc = false;
  for (const header of results) {
    const parsed = parseAuthenticationResults(header);
    if (!parsed) {
      if (/^\s*mx\.google\.com\s*[;\s]/i.test(header))
        return { verified: false, reason: "MALFORMED" };
      continue;
    }
    if (parsed.authservId !== "mx.google.com") continue;
    gmailHeaders++;
    const verdict = gmailHeaderVerdict(parsed, domain);
    if (!verdict.verified) return verdict;
    if (verdict.reason === "DKIM_ALIGNED_NO_DMARC") withoutDmarc = true;
  }
  if (gmailHeaders === 0)
    return { verified: false, reason: "FOREIGN_AUTHSERV" };
  return {
    verified: true,
    reason: withoutDmarc ? "DKIM_ALIGNED_NO_DMARC" : "DMARC_PASS",
  };
}

export type SkipReason =
  | "NO_FROM"
  | "OWN_ADDRESS"
  | "NO_REPLY"
  | "AUTO_SUBMITTED"
  | "PRECEDENCE"
  | "LIST";

const NO_REPLY_LOCAL =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster)/i;
const AUTOMATIC_PRECEDENCE = /^(bulk|list|junk|auto_reply)$/i;

/**
 * WHY A MAIL IS A MACHINE'S AND NEVER A REPORT (the loop and spam guard of the plan): our own address (the mailbox mails itself), a no-reply or bounce
 * sender, `Auto-Submitted` other than `no`, `Precedence: bulk|list|junk|auto_reply`, or a `List-Id`. A skipped mail is still recorded as seen by the
 * caller, so it is not read again; it just never becomes a draft.
 */
export function skipReason(input: {
  fromAddress: string | null;
  ownAddress: string;
  headers: Pick<TicketMailHeaders, "autoSubmitted" | "precedence" | "listId">;
}): SkipReason | null {
  const { fromAddress, ownAddress, headers } = input;
  if (!fromAddress) return "NO_FROM";
  if (fromAddress === ownAddress.trim().toLowerCase()) return "OWN_ADDRESS";
  if (NO_REPLY_LOCAL.test(fromAddress.slice(0, fromAddress.indexOf("@"))))
    return "NO_REPLY";
  const auto = headers.autoSubmitted?.trim().toLowerCase();
  if (auto && auto !== "no") return "AUTO_SUBMITTED";
  if (
    headers.precedence &&
    AUTOMATIC_PRECEDENCE.test(headers.precedence.trim())
  )
    return "PRECEDENCE";
  if (headers.listId?.trim()) return "LIST";
  return null;
}

/** The subject as a ticket title: reply and forward prefixes off (repeated ones too), spaces collapsed, at most 300 characters. */
export function cleanSubject(
  subject: string | null | undefined,
): string | null {
  if (!subject) return null;
  let text = subject.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ");
  for (;;) {
    const next = text.replace(
      /^\s*(?:re|fwd?|vs|válasz|továbbítás|tov|átv)\s*(?:\[\d+\])?\s*:\s*/i,
      "",
    );
    if (next === text) break;
    text = next;
  }
  text = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return text || null;
}

/**
 * THE HUNGARIAN "... wrote:" LINE, ONLY WHEN IT IS A REPLY HEADER (acrobot 2026-11-26, the ec7b947b test mail): a line that merely ends in "ezt
 * írta:" is the writer's own sentence ("A telefonban a szerelő ezt írta:" followed by their own text), and cutting there threw the writer's own
 * lines away. A real header is the mail client's line above the quote: it carries the "időpontban" of Gmail's Hungarian header, or the quote
 * (`>` lines) follows it. Neither is true of the writer's own sentence.
 */
const HU_WROTE_LINE = /^.{3,200}\s(?:írta|ezt írta):\s*$/i;

function isHungarianReplyHeader(lines: string[], index: number): boolean {
  const trimmed = lines[index]!.trim();
  // THE HEADER WRAPPED BY THE CLIENT (barracuda, #2993): the first line carries Gmail's "időpontban", the second the address and "ezt írta:". The
  // cut belongs to the FIRST line, or its half stays in the report text.
  if (
    /\sidőpontban(?:\s|$)/i.test(trimmed) &&
    !/(?:írta|ezt írta):\s*$/i.test(trimmed) &&
    /^\S.{0,200}(?:írta|ezt írta):\s*$/i.test((lines[index + 1] ?? "").trim())
  )
    return true;
  if (!HU_WROTE_LINE.test(trimmed)) return false;
  if (/\sidőpontban\s/i.test(trimmed)) return true;
  const next = lines
    .slice(index + 1)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return next?.startsWith(">") ?? false;
}

const REPLY_MARKERS: RegExp[] = [
  /^On .{5,200} wrote:\s*$/i,
  /^-{2,}\s*(?:Original Message|Eredeti üzenet|Forwarded message|Továbbított üzenet)\s*-{2,}\s*$/i,
  /^_{5,}\s*$/,
  /^--\s?$/,
  /^Sent from my /i,
  /^Get Outlook for /i,
  /^Elküldve (?:az|a) .{0,60}(?:iPhone|Android|eszközről)/i,
];
const HEADER_BLOCK_FOLLOWER = /^(?:Sent|Date|Küldve|Elküldve|Dátum):/i;

/**
 * THE REPORT TEXT OF A MAIL: the quoted reply, the signature and a phone's footer cut off, the quote lines (`>`) dropped, blank runs collapsed, at
 * most `maxChars`. It is NOT a redaction: names, addresses and numbers stay, because this text is the manager's reading copy. What reaches a
 * model is redacted separately and before the call (Balázs, 2026-11-16: the AI gets only filtered text).
 */
export function cleanMailBody(
  raw: string,
  maxChars = 4000,
): { text: string; truncated: boolean } {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (trimmed.startsWith(">")) continue;
    // a wrapped "On ... wrote:" (the clause breaks after the address)
    const joined = `${trimmed} ${lines[index + 1]?.trim() ?? ""}`;
    if (
      REPLY_MARKERS.some((marker) => marker.test(trimmed)) ||
      /^On .{5,200} wrote:\s*$/i.test(joined) ||
      isHungarianReplyHeader(lines, index)
    )
      break;
    if (
      /^(?:From|Feladó):\s/i.test(trimmed) &&
      lines
        .slice(index + 1, index + 5)
        .some((next) => HEADER_BLOCK_FOLLOWER.test(next.trim()))
    )
      break;
    kept.push(line.replace(/\s+$/, ""));
  }
  const text = kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > maxChars
    ? { text: text.slice(0, maxChars).trimEnd(), truncated: true }
    : { text, truncated: false };
}
