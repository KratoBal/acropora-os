import { randomUUID } from "node:crypto";

import type {
  SzamlazzAgentClient,
  SzamlazzAgentPaymentClient,
  SzamlazzAgentStornoClient,
} from "./szamlazz-agent.client.js";
import type { SzamlazzAgentResponse } from "./szamlazz-agent-xml.js";

/**
 * A SZÁMLÁZZ.HU ÁLSZÁMLÁZÓJA A TESZT-SZERVERHEZ (Webshop / Rendelések, 4. PR;
 * acrobot 26310: a staging-en valódi kiállítás nem lehet, az álszámlázó
 * kapcsolóval menjen).
 *
 * `SZAMLAZZ_AGENT_MODE=stub` mellett a kiállítás NEM hívja a Számlázz.hu-t, és
 * a tárolt Agent-kulcsot sem olvassa: a válasz egy `TESZT-` kezdetű sorszám és
 * egy egyoldalas PDF, rajta, hogy nem valódi számla. Így a staging-en a
 * számlázás lépése végigpróbálható, és a sorszám első ránézésre nem
 * keverhető össze egy valódival.
 *
 * Alapból KI van kapcsolva. A `BILLING_ISSUE_ENABLED=true`-val együtt nem
 * kapcsolható be: a kettő ellentmond egymásnak, és a kiállítás megáll
 * (`billingIssueMode`).
 */
export function szamlazzAgentStubMode(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return environment.SZAMLAZZ_AGENT_MODE?.trim().toLowerCase() === "stub";
}

/** A PDF sora: ékezet nélkül (a Helvetica beépített kódolása nem ismeri az ő-t, ű-t), csak ASCII, zárójel és visszaper nélkül. */
function pdfLine(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/[()\\]/g, "");
}

const COMMENT_LINE_CHARS = 90;
const COMMENT_MAX_LINES = 20;

/**
 * A SZÁMLA MEGJEGYZÉSE A TESZT PDF-EN (acrobot 75894, barracuda kapujának 10. lépése): az előlegszámla "Pénzügyi teljesítést nem
 * igényel" megjegyzése (`ADVANCE_NO_PAYMENT_NOTE`) a teszten mérhető legyen, ezért a kért XML `fejlec` megjegyzése a lapra kerül,
 * ékezet nélkül, sorokra tördelve. CSAK a fejléc mezője: a vevő és a tételek megjegyzése nem, és a beállításokhoz (az Agent-kulcs) nem
 * nyúl. Megjegyzés nélkül a lap az, ami volt.
 */
export function stubHeaderCommentLines(xml: string | undefined): string[] {
  const header = /<fejlec>([\s\S]*?)<\/fejlec>/.exec(xml ?? "")?.[1];
  const raw =
    header && /<megjegyzes>([\s\S]*?)<\/megjegyzes>/.exec(header)?.[1];
  if (!raw) return [];
  const text = raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let rest = pdfLine(paragraph).trim();
    if (!rest) continue;
    while (rest.length > COMMENT_LINE_CHARS) {
      const cut = rest.lastIndexOf(" ", COMMENT_LINE_CHARS);
      const at = cut > 0 ? cut : COMMENT_LINE_CHARS;
      lines.push(rest.slice(0, at));
      rest = rest.slice(at).trim();
    }
    lines.push(rest);
  }
  return lines.length
    ? ["Megjegyzes:", ...lines].slice(0, COMMENT_MAX_LINES + 1)
    : [];
}

/** Egy minimális, érvényes PDF néhány sor szöveggel (Helvetica, csak ASCII); az első sor a régi címsor. */
function stubPdf(text: string, extra: readonly string[] = []): Buffer {
  const rows = [pdfLine(text), ...extra.map(pdfLine)];
  const stream = `BT /F1 14 Tf 72 760 Td (${rows[0]}) Tj${rows
    .slice(1)
    .map((row) => ` 0 -20 Td (${row}) Tj`)
    .join("")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

export class StubSzamlazzAgentClient
  implements
    SzamlazzAgentClient,
    SzamlazzAgentStornoClient,
    SzamlazzAgentPaymentClient
{
  constructor(private readonly now: () => Date = () => new Date()) {}

  async generateInvoice(xml?: string): Promise<SzamlazzAgentResponse> {
    // az előnézet-kérés (`elonezetpdf`) számot nem kap, és a lapja MINTA
    if (xml?.includes("<elonezetpdf>true</elonezetpdf>"))
      return {
        successful: true,
        pdf: stubPdf(
          "MINTA, NEM VALODI SZAMLA (elonezet, teszt-szerver)",
          stubHeaderCommentLines(xml),
        ),
      };
    const number = `TESZT-${this.now().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
    return {
      successful: true,
      invoiceNumber: number,
      pdf: stubPdf(
        `TESZT SZAMLA, NEM VALODI: ${number}`,
        stubHeaderCommentLines(xml),
      ),
    };
  }

  /** A kézi kifizetés-rögzítés is végigkattintható a teszt-szerveren: nem ír sehova. */
  async registerPayment(): Promise<SzamlazzAgentResponse> {
    return { successful: true };
  }

  /** A sztornó is végigkattintható a teszt-szerveren (számlázási brief, 1. pont). */
  async stornoInvoice(): Promise<SzamlazzAgentResponse> {
    const number = `TESZT-SZTORNO-${this.now().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
    return {
      successful: true,
      invoiceNumber: number,
      pdf: stubPdf(`TESZT SZTORNO, NEM VALODI: ${number}`),
    };
  }
}
