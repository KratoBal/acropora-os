import { BadGatewayException, Injectable, Logger } from "@nestjs/common";
import type {
  UnasApiCategory,
  UnasApiCustomer,
  UnasApiCustomerAddress,
  UnasApiOrder,
  UnasApiProduct,
  UnasApiStock,
} from "@acropora/types";
import { SaxesParser } from "saxes";

import { stripLostEmoji } from "./description-lost-emoji.js";
import {
  formatUnasPoints,
  isWritableUnasPoints,
  parseUnasPoints,
} from "./unas-points-amount.js";
import { unasWriteBlock } from "./unas-write-switch.js";

const DEFAULT_API_BASE_URL = "https://api.unas.eu/shop";
const MAX_XML_BYTES = 10 * 1024 * 1024;
const MAX_HTTP_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 10_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}

export interface UnasProductPageRequest {
  timeStart?: number;
  timeEnd?: number;
  limitStart: number;
  limitNum: number;
  state?: "live" | "deleted";
  contentType?: "minimal" | "short" | "normal" | "full";
}

export interface UnasCategoryPageRequest {
  timeStart?: number;
  timeEnd?: number;
  limitStart: number;
  limitNum: number;
  contentType?: "minimal" | "normal" | "full";
}

export interface UnasStockPageRequest {
  /** Only products with a stock movement at/after this unix timestamp. */
  timeStart?: number;
  limitStart: number;
  limitNum: number;
}

export interface UnasGetOrderRequest {
  /** Only orders whose last status/content change is at or after this unix timestamp. Omit for a first, full pull. */
  timeModStart?: number;
  timeModEnd?: number;
  /** Only orders PLACED on this day or later, whatever happened to them since: a day of the shop's own calendar, `YYYY.MM.DD`. */
  dateStart?: string;
  limitStart: number;
  /** Max 500 per UNAS's own documented cap. */
  limitNum: number;
}

/// A single-order getOrder fetch by UNAS's own documented `Key` filter
/// (unas.hu/tudastar/api/megrendelesek-getOrder-keres: "A megrendelés
/// egyedi azonosítója. Csak az ebben a mezőben meghatározott azonosítójú
/// megrendelés szerepel majd a válaszban.") - a standalone filter, not a
/// time-window page, so it's a distinct request shape from
/// UnasGetOrderRequest rather than an optional field bolted onto it (mixing
/// Key with TimeModStart/LimitStart would be misleading, since UNAS's own
/// docs describe Key as replacing the rest of the filter set entirely).
export interface UnasGetOrderByKeyRequest {
  key: string;
}

export interface UnasGetCustomerRequest {
  /** Only customers last modified at or after this unix timestamp. Omit for a first, full pull. */
  modTimeStart?: number;
  modTimeEnd?: number;
  limitStart: number;
  limitNum: number;
}

export interface UnasSetStockRequest {
  sku: string;
  /** Absolute quantity to set (UNAS "modify" action, not a delta). */
  qty: string;
  /** Ordered UNAS variant values. Empty/omitted for product-level stock. */
  variantValues?: string[];
  comment?: string;
}

export interface UnasSetStockResult {
  externalId: string | null;
  sku: string;
}

export interface UnasLoginResult {
  token: string;
  expireTime: number;
  permissions?: readonly string[] | null;
}

export type UnasApiErrorCode =
  | "AUTH_REJECTED"
  | "RATE_LIMITED"
  | "HTTP_4XX"
  | "HTTP_5XX"
  | "HTTP_OTHER"
  | "NETWORK_FAILED"
  | "TIMEOUT"
  | "API_REJECTED"
  | "XML_INVALID"
  | "XML_TOO_LARGE"
  | "XML_FORBIDDEN"
  | "RESPONSE_SHAPE_INVALID"
  | "FIELD_FORMAT_INVALID"
  | "REQUEST_INVALID"
  | "WRITE_DISABLED";

export class UnasApiError extends BadGatewayException {
  constructor(readonly code: UnasApiErrorCode) {
    super(code);
    this.name = "UnasApiError";
  }
}

const child = (node: XmlNode, name: string) =>
  node.children.find((item) => item.name === name);
const children = (node: XmlNode | undefined, name: string) =>
  node?.children.filter((item) => item.name === name) ?? [];
const value = (node: XmlNode, name: string) => child(node, name)?.text.trim();
const nestedValue = (node: XmlNode, parent: string, name: string) => {
  const parentNode = child(node, parent);
  return parentNode ? value(parentNode, name) : undefined;
};

function escapeXml(valueToEscape: string | number): string {
  return String(valueToEscape)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function paramsXml(params: Record<string, string | number | undefined>) {
  const body = Object.entries(params)
    .filter(
      (entry): entry is [string, string | number] => entry[1] !== undefined,
    )
    .map(([key, item]) => `<${key}>${escapeXml(item)}</${key}>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Params>${body}</Params>`;
}

export function unasRetryDelayMs(
  attempt: number,
  retryAfter: string | null,
  random = Math.random,
): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0)
      return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
    const dateDelay = Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(dateDelay) && dateDelay > 0)
      return Math.min(dateDelay, MAX_RETRY_DELAY_MS);
  }
  const exponential = Math.min(500 * 2 ** (attempt - 1), 5_000);
  return Math.round(exponential * (0.75 + random() * 0.5));
}

function parseXml(xml: string): XmlNode {
  if (Buffer.byteLength(xml, "utf8") > MAX_XML_BYTES)
    throw new UnasApiError("XML_TOO_LARGE");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new UnasApiError("XML_FORBIDDEN");

  const roots: XmlNode[] = [];
  const stack: XmlNode[] = [];
  const parser = new SaxesParser({ xmlns: false });
  parser.on("opentag", (tag) => {
    const node: XmlNode = { name: tag.name, text: "", children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  });
  parser.on("text", (text) => {
    const current = stack.at(-1);
    if (current) current.text += text;
  });
  parser.on("cdata", (text) => {
    const current = stack.at(-1);
    if (current) current.text += text;
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  try {
    parser.write(xml).close();
  } catch {
    throw new UnasApiError("XML_INVALID");
  }
  if (roots.length !== 1) throw new UnasApiError("XML_INVALID");
  return roots[0]!;
}

function parsePermissions(root: XmlNode): readonly string[] | null {
  const permissions = child(root, "Permissions");
  if (!permissions) return null;
  if (permissions.text.trim().length > 0) return null;
  if (permissions.children.some((item) => item.name !== "Permission"))
    return null;
  const values = permissions.children.map((item) => item.text.trim());
  return values.some((item) => item.length === 0) ? null : values;
}

function hasUnasErrorRoot(xml: string): boolean {
  try {
    return parseXml(xml).name === "Error";
  } catch {
    return false;
  }
}

function classifyHttpFailure(status: number, responseBody: string) {
  if (status === 401 || status === 403)
    return new UnasApiError("AUTH_REJECTED");
  if (status === 429) return new UnasApiError("RATE_LIMITED");
  if (hasUnasErrorRoot(responseBody)) return new UnasApiError("API_REJECTED");
  if (status >= 400 && status < 500) return new UnasApiError("HTTP_4XX");
  if (status >= 500 && status < 600) return new UnasApiError("HTTP_5XX");
  return new UnasApiError("HTTP_OTHER");
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function nodePayload(node: XmlNode): unknown {
  if (!node.children.length) return node.text.trim();
  const result: Record<string, unknown> = {};
  for (const item of node.children) {
    const mapped = nodePayload(item);
    const existing = result[item.name];
    result[item.name] =
      existing === undefined
        ? mapped
        : Array.isArray(existing)
          ? [...existing, mapped]
          : [existing, mapped];
  }
  return result;
}

function unixTimestamp(valueToParse: string | undefined): string | null {
  if (!valueToParse) return null;
  const seconds = Number(valueToParse);
  if (!Number.isSafeInteger(seconds) || seconds < 0)
    throw new UnasApiError("FIELD_FORMAT_INVALID");
  return new Date(seconds * 1000).toISOString();
}

function decimal(valueToParse: string | undefined): string | null {
  if (!valueToParse) return null;
  const normalized = valueToParse.trim().replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized))
    throw new UnasApiError("FIELD_FORMAT_INVALID");
  return normalized;
}

/**
 * TIZEDES SZAMOK OSSZEADASA VESZTESEG NELKUL.
 *
 * `BigInt`, nem `Number`: penzosszeget lebegopontosan osszeadni azert rossz,
 * mert a hiba NEM all meg -- `0.1 + 0.2` nem `0.3`, es a kulonbseg a tarolt
 * `Decimal(19, 4)` mezoben mar rogzul. A hiba nema: egyetlen fillér, amirol
 * senki nem szol.
 *
 * A bemenet a `decimal()` normalizalt alakja (opcionalis elojel, pont
 * tizedeselvalaszto), tehat itt mar nem kell alakot ellenorizni.
 */
function sumDecimals(values: string[]): string {
  const scale = values.reduce(
    (max, item) => Math.max(max, (item.split(".")[1] ?? "").length),
    0,
  );
  const total = values.reduce((sum, item) => {
    const [whole = "0", fraction = ""] = item.split(".");
    const negative = whole.startsWith("-");
    const digits = BigInt(
      `${whole.replace("-", "")}${fraction.padEnd(scale, "0")}`,
    );
    return sum + (negative ? -digits : digits);
  }, 0n);
  if (scale === 0) return total.toString();
  const negative = total < 0n;
  const digits = (negative ? -total : total)
    .toString()
    .padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

function vatRate(valueToParse: string | undefined): string | null {
  if (!valueToParse) return null;
  const trimmed = valueToParse.trim();
  return decimal(trimmed.endsWith("%") ? trimmed.slice(0, -1).trim() : trimmed);
}

function flag(valueToParse: string | undefined): boolean | null {
  if (valueToParse === undefined || valueToParse === "") return null;
  if (["1", "yes", "true", "on"].includes(valueToParse.toLowerCase()))
    return true;
  if (["0", "no", "false", "off"].includes(valueToParse.toLowerCase()))
    return false;
  throw new UnasApiError("FIELD_FORMAT_INVALID");
}

function unasDate(valueToParse: string | undefined): string | null {
  if (!valueToParse) return null;
  const match = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(valueToParse);
  if (!match) throw new UnasApiError("FIELD_FORMAT_INVALID");
  return `${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`;
}

const DEFAULT_UNAS_SHOP_TIME_ZONE = "Europe/Budapest";

function zonedLocalDateTimeToIso(
  parts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  },
  timeZone: string,
): string | null {
  const localAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const roundTrip = new Date(localAsUtc);
  if (
    roundTrip.getUTCFullYear() !== parts.year ||
    roundTrip.getUTCMonth() + 1 !== parts.month ||
    roundTrip.getUTCDate() !== parts.day ||
    roundTrip.getUTCHours() !== parts.hour ||
    roundTrip.getUTCMinutes() !== parts.minute ||
    roundTrip.getUTCSeconds() !== parts.second
  ) {
    return null;
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return null;
  }

  const zonedParts = (instant: number) => {
    const values = Object.fromEntries(
      formatter
        .formatToParts(new Date(instant))
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, Number(part.value)]),
    );
    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour,
      minute: values.minute,
      second: values.second,
    };
  };

  let instant = localAsUtc;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const shown = zonedParts(instant);
    const shownAsUtc = Date.UTC(
      shown.year!,
      shown.month! - 1,
      shown.day!,
      shown.hour!,
      shown.minute!,
      shown.second!,
    );
    const next = localAsUtc - (shownAsUtc - instant);
    if (next === instant) break;
    instant = next;
  }

  const shown = zonedParts(instant);
  return Object.entries(parts).every(
    ([name, expected]) => shown[name as keyof typeof shown] === expected,
  )
    ? new Date(instant).toISOString()
    : null;
}

// UNAS's order data-structure docs don't specify a concrete format for the
// response's Date/DateMod fields (unlike the getOrder request filters, whose
// formats are documented explicitly). Rather than throwing and failing an
// entire sync batch over one unrecognized order timestamp, this parses
// best-effort and returns null on anything it can't confidently read - the
// order-sync's own windowEnd (not this field) is what advances the cursor,
// so a null orderedAt only affects display, never correctness.
function looseOrderDateTime(
  valueToParse: string | undefined,
  timeZone = process.env.UNAS_SHOP_TIME_ZONE ?? DEFAULT_UNAS_SHOP_TIME_ZONE,
): string | null {
  if (!valueToParse) return null;
  const trimmed = valueToParse.trim();
  const dotted =
    /^(\d{4})\.(\d{2})\.(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?$/.exec(trimmed);
  if (dotted) {
    return zonedLocalDateTimeToIso(
      {
        year: Number(dotted[1]),
        month: Number(dotted[2]),
        day: Number(dotted[3]),
        hour: Number(dotted[4] ?? "0"),
        minute: Number(dotted[5] ?? "0"),
        second: Number(dotted[6] ?? "0"),
      },
      timeZone,
    );
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function baseStatus(product: XmlNode): string | null {
  const statuses = child(product, "Statuses");
  if (!statuses) return null;
  const status = statuses.children.find(
    (item) => item.name === "Status" && value(item, "Type") === "base",
  );
  return status ? (value(status, "Value") ?? null) : null;
}

function price(product: XmlNode, type: "normal" | "sale") {
  const prices = child(product, "Prices");
  return children(prices, "Price").find((item) => value(item, "Type") === type);
}

function parameterRows(product: XmlNode) {
  return children(child(product, "Params"), "Param").map((parameter) => ({
    id: value(parameter, "Id") ?? "",
    type: value(parameter, "Type") ?? null,
    name: value(parameter, "Name") ?? "",
    value: value(parameter, "Value") ?? "",
  }));
}

function parameterValue(
  parameters: ReturnType<typeof parameterRows>,
  expectedName: string,
) {
  return (
    parameters.find(
      (parameter) =>
        parameter.name.localeCompare(expectedName, "hu", {
          sensitivity: "base",
        }) === 0,
    )?.value ?? null
  );
}

export function parseUnasProductResponse(
  xml: string,
  /** Called per product that had a lost-emoji run (`description-lost-emoji.ts`), with the counts. */
  onLostEmoji?: (sku: string, removed: number, remaining: number) => void,
): UnasApiProduct[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Products")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");

  return root.children
    .filter((item) => item.name === "Product")
    .map((product) => {
      const externalId = value(product, "Id") ?? "";
      const sku = value(product, "Sku") ?? "";
      const name = value(product, "Name") ?? "";
      if (!/^\d+$/.test(externalId) || !sku)
        throw new UnasApiError("FIELD_FORMAT_INVALID");
      const normalPrice = price(product, "normal");
      const salePrice = price(product, "sale");
      const categories = children(child(product, "Categories"), "Category");
      const parameters = parameterRows(product);
      const images = children(child(product, "Images"), "Image").map(
        (image) => ({
          type:
            value(image, "Type") === "alt"
              ? ("alt" as const)
              : ("base" as const),
          id: value(image, "Id") ?? null,
          sefUrl: value(image, "SefUrl") ?? null,
          filename: value(image, "Filename") ?? null,
          alt: value(image, "Alt") ?? null,
        }),
      );
      const stocks = child(product, "Stocks");
      const stockStatus = stocks ? child(stocks, "Status") : undefined;
      const stockRows = children(stocks, "Stock");
      /**
       * A TENGELYEK, NEVVEL ES ERTEKENKENTI FELARRAL.
       *
       * A `Variants` blokk KET dolgot hordoz, es eddig csak az elsot olvastuk
       * ki: a tengely NEVET (`Variant.Name`) es az ertekeket a felarukkal
       * (`Variant.Values.Value[].Name` es `.ExtraPrice`). A keszlet-sorok csak
       * az ertek SZOVEGET kuldik, tehat a felar egyedul innen szerezheto meg.
       */
      const variantAxes = children(child(product, "Variants"), "Variant").map(
        (variant, index) => ({
          name: value(variant, "Name") ?? `Változat ${index + 1}`,
          extraPrices: new Map(
            children(child(variant, "Values"), "Value").map((option) => [
              value(option, "Name") ?? "",
              decimal(value(option, "ExtraPrice")),
            ]),
          ),
        }),
      );
      const variantNames = variantAxes.map((axis) => axis.name);
      const mainStockRows = stockRows.filter(
        (stock) => !value(stock, "WarehouseId"),
      );
      const baseStock =
        mainStockRows.find(
          (stock) => children(child(stock, "Variants"), "Variant").length === 0,
        ) ??
        (mainStockRows.length === 1 && variantNames.length === 0
          ? mainStockRows[0]
          : undefined);
      const variantStocks = mainStockRows.flatMap((stock) => {
        const variantValues = children(child(stock, "Variants"), "Variant").map(
          (variant) => variant.text.trim(),
        );
        if (variantValues.length === 0) return [];
        const reportedStock = decimal(value(stock, "Qty"));
        if (
          reportedStock === null ||
          (variantNames.length > 0 &&
            variantNames.length !== variantValues.length)
        )
          throw new UnasApiError("FIELD_FORMAT_INVALID");
        /**
         * A FELAR OSSZEADASA, ES A NEM ISMERT ERTEK NEVESITETT MEGALLAS.
         *
         * Ha egy keszlet-kombinacio olyan erteket nevez meg, ami a tengely
         * definiciojaban nem szerepel, akkor NEM nulla felarral megyunk
         * tovabb. Az a valtozat csendben OLCSOBBAN kerulne ki -- se hiba, se
         * megallas, csak kevesebb penz --, es ez pontosan az a nema kar, ami
         * ellen a felar atvitele letezik. A hangos megallas dragabb egy
         * importnal, de latszik.
         *
         * MERVE (2026-09-04, a 2026-09-03-i exporton): mind a 18 kombinacio
         * mind a 9 tengely-blokkos terméknel megtalalhato a definicioban,
         * tehat ez a megallas ma egyszer sem sulne el.
         *
         * ES AZ ORZO CSAK OTT ALL, AHOL A KAR LEHETSEGES: ha a tengelynek
         * NINCS ertek-listaja, akkor a forras nem is nyilatkozik felarrol --
         * ott a `null` a helyes valasz, nem a megallas. Ez nem kiskapu: a
         * felar KIZAROLAG az ertek-listaban letezik, tehat egy lista nelkuli
         * tengelynel nincs mit elveszteni. Enelkul a megszoritas olyan
         * alakot utne el, amit a mai kod elfogad.
         */
        const extraPrices = variantValues.map((variantValue, index) => {
          const axis = variantAxes[index];
          if (!axis || axis.extraPrices.size === 0) return null;
          if (!axis.extraPrices.has(variantValue))
            throw new UnasApiError("FIELD_FORMAT_INVALID");
          return axis.extraPrices.get(variantValue) ?? null;
        });
        const present = extraPrices.filter(
          (item): item is string => item !== null,
        );
        return [
          {
            values: variantValues.map((variantValue, index) => ({
              name: variantNames[index] ?? `Változat ${index + 1}`,
              value: variantValue,
            })),
            reportedStock,
            extraGrossPrice: present.length ? sumDecimals(present) : null,
          },
        ];
      });
      const meta = child(product, "Meta");
      const description = child(product, "Description");
      // the UNAS gives an emoji as "????" already (see `description-lost-emoji.ts`): the run is taken out, and a warning counts it
      const short = stripLostEmoji(
        description ? (value(description, "Short") ?? null) : null,
      );
      const long = stripLostEmoji(
        description ? (value(description, "Long") ?? null) : null,
      );
      const lostRemoved = short.removed + long.removed;
      const lostRemaining = short.remaining + long.remaining;
      if (onLostEmoji && lostRemoved + lostRemaining > 0)
        onLostEmoji(sku, lostRemoved, lostRemaining);
      const prices = child(product, "Prices");
      const packageComponents = children(
        child(product, "PackageComponents"),
        "Component",
      ).map((component) => {
        const componentSku = value(component, "Sku") ?? "";
        const componentQty = decimal(value(component, "Qty"));
        if (!componentSku || componentQty === null)
          throw new UnasApiError("FIELD_FORMAT_INVALID");
        return { sku: componentSku, qty: componentQty };
      });
      /**
       * A HASONLO TERMEKEK, ES A KIHAGYOTTAK SZAMA KULON.
       *
       * A MINTA A SZOMSZEDE (`PackageComponents`), a KEZELESE viszont MAS, es
       * ez dontes: a csomag-osszetevo hianya `throw`-ot ad, mert egy hibas
       * mennyiseg a KESZLETET vinne felre. Egy hasonlo-termek hivatkozas nem
       * ilyen: ha egyetlen cimke rossz, attol az EGESZ import-oldal nem bukhat
       * meg.
       *
       * A KERDES NEM AZ, MELYIK A VALOSZINUBB, HANEM MELYIK TEVEDES MARAD
       * REJTVE. Egy nemán eldobott hivatkozas ugy nez ki, mint egy termek,
       * aminek nincs is kapcsolata, es senki nem keresne. Ezert a kihagyas
       * SZAMOLODIK -- a szam hangos, az eldobas nema lenne.
       *
       * A CIKKSZAM NEM KOTELEZO A KIHAGYASHOZ: az azonosito az `Id`. Egy
       * `Sku` nelkuli, de `Id`-t viselo hivatkozas FELOLDHATO, csak emberi
       * olvasasra lesz szegenyebb.
       */
      const similarNodes = children(
        child(product, "SimilarProducts"),
        "SimilarProduct",
      );
      const similarProducts = similarNodes.flatMap((similar) => {
        const similarExternalId = value(similar, "Id") ?? "";
        if (!similarExternalId) return [];
        return [
          {
            externalId: similarExternalId,
            sku: value(similar, "Sku") ?? "",
            name: value(similar, "Name") ?? null,
          },
        ];
      });
      /**
       * A KIEGESZITO TERMEKEK -- ES A FORRAS NEVE NEM "Accessory".
       *
       * Az export `AdditionalProducts` / `AdditionalProduct` neven adja,
       * BETUHIVEN ugyanabban az alakban, mint a hasonlo termekeket. Aki az
       * "accessory" szora keres a forrasban, nullat kap.
       *
       * A KEZELES IS BETUHIVEN AZONOS a hasonlo termekekevel: `Id` nelkuli
       * hivatkozas kimarad es SZAMOLODIK, mert egy nemán eldobott kapcsolat
       * ugy nez ki, mint egy termek, aminek nincs is kapcsolata. A kihagyas
       * itt sem `throw`: egy rossz cimke miatt nem bukhat meg az egesz
       * import-oldal.
       */
      const accessoryNodes = children(
        child(product, "AdditionalProducts"),
        "AdditionalProduct",
      );
      const accessoryProducts = accessoryNodes.flatMap((accessory) => {
        const accessoryExternalId = value(accessory, "Id") ?? "";
        if (!accessoryExternalId) return [];
        return [
          {
            externalId: accessoryExternalId,
            sku: value(accessory, "Sku") ?? "",
            name: value(accessory, "Name") ?? null,
          },
        ];
      });
      const packageProductFlag = flag(value(product, "PackageProduct"));
      return {
        externalId,
        sku,
        name,
        state: value(product, "State") === "deleted" ? "deleted" : "live",
        externalStatus: baseStatus(product),
        inquireOnly: flag(value(product, "Inquire")),
        sourceCreatedAt: unixTimestamp(value(product, "CreateTime")),
        sourceUpdatedAt: unixTimestamp(value(product, "LastModTime")),
        descriptionShort: short.text,
        descriptionLong: long.text,
        descriptionShortIsHtml: description
          ? flag(value(description, "ShortIsHtml"))
          : null,
        descriptionLongIsHtml: description
          ? flag(value(description, "LongIsHtml"))
          : null,
        unit: value(product, "Unit") ?? null,
        secondaryUnit: nestedValue(product, "AlterUnit", "Unit") ?? null,
        secondaryUnitFactor: decimal(nestedValue(product, "AlterUnit", "Qty")),
        manufacturerPartNumber: parameterValue(parameters, "Gyártói cikkszám"),
        brandName: parameterValue(parameters, "brand"),
        vatRate: prices ? vatRate(value(prices, "Vat")) : null,
        netPrice: normalPrice ? decimal(value(normalPrice, "Net")) : null,
        grossPrice: normalPrice ? decimal(value(normalPrice, "Gross")) : null,
        saleNetPrice: salePrice ? decimal(value(salePrice, "Net")) : null,
        saleGrossPrice: salePrice ? decimal(value(salePrice, "Gross")) : null,
        saleStartsAt: salePrice ? unasDate(value(salePrice, "Start")) : null,
        saleEndsAt: salePrice ? unasDate(value(salePrice, "End")) : null,
        priceDisplay: prices ? (value(prices, "Appearance") ?? null) : null,
        minimumOrderQuantity: decimal(value(product, "MinimumQty")),
        maximumOrderQuantity: decimal(value(product, "MaximumQty")),
        lowStockThreshold: decimal(value(product, "AlertQty")),
        orderQuantityStep: decimal(value(product, "UnitStep")),
        // THE RENAME HAPPENS HERE, and it is the only place it is visible:
        // `StockStatus.Empty` is what the source calls it, `backorderAllowed`
        // is what we call it. A state becomes a rule in one assignment, and
        // every reader downstream sees only the second name.
        backorderAllowed: stockStatus
          ? flag(value(stockStatus, "Empty"))
          : null,
        variantStockEnabled: stockStatus
          ? flag(value(stockStatus, "Variant"))
          : null,
        reportedStock: baseStock ? decimal(value(baseStock, "Qty")) : null,
        variantStocks,
        isPackageProduct: packageProductFlag ?? packageComponents.length > 0,
        packageComponents,
        similarProducts,
        similarProductsSkipped: similarNodes.length - similarProducts.length,
        accessoryProducts,
        accessoryProductsSkipped:
          accessoryNodes.length - accessoryProducts.length,
        productUrl: value(product, "Url") ?? null,
        sefUrl: value(product, "SefUrl") ?? null,
        manufacturerUrl: value(product, "ManufacturerUrl") ?? null,
        primaryCategoryExternalId: (() => {
          const baseCategory = categories.find(
            (category) => value(category, "Type") === "base",
          );
          return baseCategory ? (value(baseCategory, "Id") ?? null) : null;
        })(),
        alternativeCategoryExternalIds: categories
          .filter((category) => value(category, "Type") === "alt")
          .map((category) => value(category, "Id"))
          .filter((item): item is string => Boolean(item)),
        images,
        parameters,
        seo: {
          title: meta ? (value(meta, "Title") ?? null) : null,
          description: meta ? (value(meta, "Description") ?? null) : null,
          keywords: meta ? (value(meta, "Keywords") ?? null) : null,
          robots: meta ? (value(meta, "Robots") ?? null) : null,
        },
        rawPayload: nodePayload(product) as Record<string, unknown>,
      };
    });
}

export function buildUnasProductPageXml(request: UnasProductPageRequest) {
  if (!Number.isSafeInteger(request.limitStart) || request.limitStart < 0)
    throw new UnasApiError("REQUEST_INVALID");
  if (!Number.isSafeInteger(request.limitNum) || request.limitNum < 1)
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    TimeStart: request.timeStart,
    TimeEnd: request.timeEnd,
    LimitStart: request.limitStart === 0 ? undefined : request.limitStart,
    LimitNum: request.limitNum,
    State: request.state,
    ContentType: request.contentType ?? "full",
  });
}

export function buildUnasCategoryPageXml(request: UnasCategoryPageRequest) {
  if (!Number.isSafeInteger(request.limitStart) || request.limitStart < 0)
    throw new UnasApiError("REQUEST_INVALID");
  if (!Number.isSafeInteger(request.limitNum) || request.limitNum < 1)
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    TimeStart: request.timeStart,
    TimeEnd: request.timeEnd,
    LimitStart: request.limitStart === 0 ? undefined : request.limitStart,
    LimitNum: request.limitNum,
    ContentType: request.contentType ?? "normal",
  });
}

export function buildUnasStockPageXml(request: UnasStockPageRequest) {
  if (!Number.isSafeInteger(request.limitStart) || request.limitStart < 0)
    throw new UnasApiError("REQUEST_INVALID");
  if (!Number.isSafeInteger(request.limitNum) || request.limitNum < 1)
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    TimeStart: request.timeStart,
    LimitStart: request.limitStart === 0 ? undefined : request.limitStart,
    LimitNum: request.limitNum,
  });
}

export function parseUnasStockResponse(xml: string): UnasApiStock[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Products")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");

  return children(root, "Product").flatMap((product) => {
    const externalId = value(product, "Id") ?? "";
    const sku = value(product, "Sku") ?? "";
    if (!/^\d+$/.test(externalId) || !sku)
      throw new UnasApiError("FIELD_FORMAT_INVALID");
    const stockRows = children(child(product, "Stocks"), "Stock").filter(
      (stock) => !value(stock, "WarehouseId"),
    );
    return stockRows.map((stock) => {
      const reportedStock = decimal(value(stock, "Qty"));
      if (reportedStock === null)
        throw new UnasApiError("FIELD_FORMAT_INVALID");
      return {
        externalId,
        sku,
        reportedStock,
        variantValues: children(child(stock, "Variants"), "Variant").map(
          (variant) => ({ name: "", value: variant.text.trim() }),
        ),
      };
    });
  });
}

export function buildUnasGetOrderXml(request: UnasGetOrderRequest) {
  if (!Number.isSafeInteger(request.limitStart) || request.limitStart < 0)
    throw new UnasApiError("REQUEST_INVALID");
  if (
    !Number.isSafeInteger(request.limitNum) ||
    request.limitNum < 1 ||
    request.limitNum > 500
  )
    throw new UnasApiError("REQUEST_INVALID");
  if (
    request.dateStart !== undefined &&
    !/^\d{4}\.\d{2}\.\d{2}$/.test(request.dateStart)
  )
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    DateStart: request.dateStart,
    TimeModStart: request.timeModStart,
    TimeModEnd: request.timeModEnd,
    LimitStart: request.limitStart === 0 ? undefined : request.limitStart,
    LimitNum: request.limitNum,
  });
}

export function buildUnasGetOrderByKeyXml(request: UnasGetOrderByKeyRequest) {
  if (!request.key || !request.key.trim())
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({ Key: request.key.trim() });
}

// NOTE: the exact response root/item element names ("Orders"/"Order") follow
// every other UNAS list endpoint's plural-root/singular-item convention
// (Products/Product, Categories/Category) - the megrendelesek-getOrder-valasz
// page wasn't fetchable at implementation time to confirm this directly, so
// this should be double-checked against a real getOrder response the first
// time this runs against live UNAS data. The field-level structure below
// (including the Invoice sub-object) IS confirmed against the official
// "Adatszerkezet" docs (unas.hu/tudastar/api/megrendelesek-adatszerkezet).
function unasInvoiceStatus(
  raw: string | undefined,
): "NOT_BILLABLE" | "BILLABLE" | "BILLED" | null {
  if (raw === "0") return "NOT_BILLABLE";
  if (raw === "1") return "BILLABLE";
  if (raw === "2") return "BILLED";
  return null;
}

// Customer.Addresses.Invoice.CustomerType per the "Adatszerkezet" docs -
// stored as the raw UNAS enum value (not remapped) so it stays meaningful
// even before any consumer of it exists beyond display/blocking checks.
function unasCustomerType(
  raw: string | undefined,
): "private" | "company" | "other_customer_without_tax_number" | null {
  if (raw === "private" || raw === "company") return raw;
  if (raw === "other_customer_without_tax_number") return raw;
  return null;
}

export function parseUnasOrderResponse(
  xml: string,
  shopTimeZone = process.env.UNAS_SHOP_TIME_ZONE ?? DEFAULT_UNAS_SHOP_TIME_ZONE,
): UnasApiOrder[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Orders") throw new UnasApiError("RESPONSE_SHAPE_INVALID");

  return children(root, "Order").map((order) => {
    const key = value(order, "Key");
    if (!key) throw new UnasApiError("FIELD_FORMAT_INVALID");
    // The official "Adatszerkezet" docs (unas.hu/tudastar/api/
    // megrendelesek-adatszerkezet) describe Key and Id as deliberately
    // distinct: "Key: ... Korábban törölt rendelés azonosítóját újra
    // kioszthatjuk!" (Key CAN be reissued after a deletion) versus "Id: A
    // megrendelés egyedi azonosítója. A setOrder funkciónál azonosításra
    // NEM használható" (Id is the order's genuinely unique identifier, but
    // can't be used for setOrder identification - Key remains the correct
    // field for that). `id` is GET-only and best-effort - a response
    // missing it (shouldn't normally happen per the docs) degrades to null
    // rather than failing the whole parse, since every existing caller
    // already treats `key` as the sole required identifier.
    const id = value(order, "Id") ?? null;
    const customer = child(order, "Customer");
    const contact = customer ? child(customer, "Contact") : undefined;
    const addresses = customer ? child(customer, "Addresses") : undefined;
    const invoiceAddress = addresses ? child(addresses, "Invoice") : undefined;
    const payment = child(order, "Payment");
    const shipping = child(order, "Shipping");
    const invoice = child(order, "Invoice");
    const itemsNode = child(order, "Items");
    const items = children(itemsNode, "Item").map((item) => {
      const sku = value(item, "Sku");
      const variants = children(child(item, "Variants"), "Variant")
        .map((variant) => ({
          id: value(variant, "Id") ?? null,
          name: value(variant, "Name") ?? "",
          value: value(variant, "Value") ?? "",
        }))
        .filter((variant) => variant.value.trim())
        .sort((left, right) => {
          const leftId = Number(left.id);
          const rightId = Number(right.id);
          return Number.isFinite(leftId) && Number.isFinite(rightId)
            ? leftId - rightId
            : 0;
        });
      return {
        id: value(item, "Id") ?? "",
        sku: sku && sku.trim() ? sku.trim() : null,
        name: value(item, "Name") ?? "",
        unit: value(item, "Unit") ?? null,
        quantity: decimal(value(item, "Quantity")) ?? "0",
        priceNet: decimal(value(item, "PriceNet")),
        priceGross: decimal(value(item, "PriceGross")),
        vatRate: vatRate(value(item, "Vat")),
        variants,
      };
    });
    return {
      key,
      id,
      internalKey: value(order, "InternalKey") ?? null,
      status: value(order, "Status") ?? null,
      statusType: value(order, "StatusType") ?? null,
      statusId: value(order, "StatusID") ?? null,
      orderedAt: looseOrderDateTime(value(order, "Date"), shopTimeZone),
      customerExternalId: customer ? (value(customer, "Id") ?? null) : null,
      customerName: contact ? (value(contact, "Name") ?? null) : null,
      customerEmail: customer ? (value(customer, "Email") ?? null) : null,
      // The billing name MUST come from the invoice address, not the
      // contact person (Customer.Contact.Name can be a completely
      // different person, e.g. an assistant placing the order on behalf
      // of a company) - see Customer.Addresses.Invoice.Name in the
      // official "Adatszerkezet" docs. Deliberately no fallback to
      // customerName here: a missing invoice-address name should surface
      // as a genuinely missing billing name in the local mirror, not be
      // masked by silently substituting the contact's name.
      buyerInvoiceName: invoiceAddress
        ? (value(invoiceAddress, "Name") ?? null)
        : null,
      buyerTaxNumber: invoiceAddress
        ? (value(invoiceAddress, "TaxNumber") ?? null)
        : null,
      buyerEuTaxNumber: invoiceAddress
        ? (value(invoiceAddress, "EUTaxNumber") ?? null)
        : null,
      buyerCustomerType: invoiceAddress
        ? (unasCustomerType(value(invoiceAddress, "CustomerType")) ?? null)
        : null,
      buyerCountryCode: invoiceAddress
        ? (value(invoiceAddress, "CountryCode") ?? null)
        : null,
      buyerZip: invoiceAddress ? (value(invoiceAddress, "ZIP") ?? null) : null,
      buyerCity: invoiceAddress
        ? (value(invoiceAddress, "City") ?? null)
        : null,
      buyerAddress: invoiceAddress
        ? (value(invoiceAddress, "Street") ?? null)
        : null,
      currency: value(order, "Currency") ?? null,
      sumPriceGross: decimal(value(order, "SumPriceGross")),
      paymentName: payment ? (value(payment, "Name") ?? null) : null,
      paymentType: payment ? (value(payment, "Type") ?? null) : null,
      paymentStatus: payment ? (value(payment, "Status") ?? null) : null,
      shippingName: shipping ? (value(shipping, "Name") ?? null) : null,
      couponCode: value(order, "Coupon") ?? null,
      invoiceStatus: invoice
        ? unasInvoiceStatus(value(invoice, "Status"))
        : null,
      // `|| null` (not `?? null`): value() already .trim()s, so a present
      // but empty/whitespace-only <Number>/<Url> tag parses to "" - `??`
      // would let that empty string through as-is (only null/undefined
      // trigger it), which would let Invoice.externalUrl end up "" instead
      // of null for a genuinely-missing URL. `||` also treats "" as
      // falsy, collapsing both "tag absent" and "tag present but empty"
      // to null uniformly. A real, non-empty number/URL is unaffected.
      invoiceNumber: invoice ? value(invoice, "Number") || null : null,
      invoiceUrl: invoice ? value(invoice, "Url") || null : null,
      items,
    };
  });
}

export function buildUnasGetCustomerXml(request: UnasGetCustomerRequest) {
  if (!Number.isSafeInteger(request.limitStart) || request.limitStart < 0)
    throw new UnasApiError("REQUEST_INVALID");
  if (!Number.isSafeInteger(request.limitNum) || request.limitNum < 1)
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    ModTimeStart: request.modTimeStart,
    ModTimeEnd: request.modTimeEnd,
    LimitStart: request.limitStart === 0 ? undefined : request.limitStart,
    LimitNum: request.limitNum,
  });
}

function customerAddress(
  node: XmlNode | undefined,
): UnasApiCustomerAddress | null {
  if (!node) return null;
  const customerType = value(node, "CustomerType");
  return {
    name: value(node, "Name") ?? null,
    zip: value(node, "ZIP") ?? null,
    city: value(node, "City") ?? null,
    street: value(node, "Street") ?? null,
    country: value(node, "Country") ?? null,
    countryCode: value(node, "CountryCode") ?? null,
    taxNumber: value(node, "TaxNumber") ?? null,
    euTaxNumber: value(node, "EUTaxNumber") ?? null,
    customerType:
      customerType === "private" ||
      customerType === "company" ||
      customerType === "other_customer_without_tax_number"
        ? customerType
        : null,
  };
}

// NOTE: like parseUnasOrderResponse, the exact response root/item element
// names ("Customers"/"Customer") follow every other UNAS list endpoint's
// plural-root/singular-item convention (Products/Product, Orders/Order) -
// the vasarlok-getCustomer-valasz page only links to the shared Adatszerkezet
// section without spelling out the envelope, so this should be double-checked
// against a real getCustomer response the first time it runs against live
// UNAS data.
export function parseUnasCustomerResponse(xml: string): UnasApiCustomer[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Customers")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");

  return children(root, "Customer").map((customer) => {
    const externalId = value(customer, "Id");
    if (!externalId || !/^\d+$/.test(externalId))
      throw new UnasApiError("FIELD_FORMAT_INVALID");
    const contact = child(customer, "Contact");
    const addresses = child(customer, "Addresses");
    const dates = child(customer, "Dates");
    return {
      externalId,
      email: value(customer, "Email") ?? null,
      contactName: contact ? (value(contact, "Name") ?? null) : null,
      contactPhone: contact ? (value(contact, "Phone") ?? null) : null,
      contactMobile: contact ? (value(contact, "Mobile") ?? null) : null,
      invoiceAddress: customerAddress(
        addresses ? child(addresses, "Invoice") : undefined,
      ),
      shippingAddress: customerAddress(
        addresses ? child(addresses, "Shipping") : undefined,
      ),
      sourceCreatedAt: dates
        ? looseOrderDateTime(value(dates, "Registration"))
        : null,
      sourceUpdatedAt: dates
        ? looseOrderDateTime(value(dates, "Modification"))
        : null,
      // the balance (card 5cb844bf); an unreadable one is "not known", it does not stop the sync of the other fields
      pointsBalance: pointsBalanceOf(customer) ?? null,
    };
  });
}

/**
 * A VEVŐ PONTEGYENLEGE (c6607f50, Balázs 2026-12-02: a bolti pont a UNAS-egyenlegre). A UNAS vevő-adatszerkezete szerint a
 * `PointsAccount` alatt egyetlen `Balance` mező áll (acrobot mérése); a `setCustomer` ABSZOLÚT értéket ír (a doksi példája: "a
 * pontegyenleg 3520 pont lesz"), jóváírás-művelet nincs. Ezért a hívó olvas, számol, ír, és újraolvas.
 */
export interface UnasPointsCustomer {
  externalId: string;
  email: string | null;
  /** `PointsAccount/Balance`, legfeljebb 2 tizedes; `null`, ha a válasz nem adja. */
  pointsBalance: number | null;
}

/** Egy vevő e-mail-cím szerint; a `LimitNum` 2, hogy két azonos című fiók (nem dönthető el, melyik) látsszon. */
/**
 * A VEVŐ JELSZAVÁNAK ELLENŐRZÉSE (V1 K6, a lusta jelszó-átvitel; 3195). Mérve 2026-12-15 (acrobot, egy nem létező címmel): a
 * `checkCustomer` a `User` és `Password` paramétert fogadja (az `Email` alakra 400), és ismeretlen vevőre `<Result>false</Result>`
 * a válasza. A `User` a vevő UNAS-felhasználóneve (a 439-ből 438-nál az e-mail-cím, egynél nem).
 */
export function buildUnasCheckCustomerXml(request: {
  username: string;
  password: string;
}) {
  if (!request.username.trim() || !request.password)
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({
    User: request.username.trim(),
    Password: request.password,
  });
}

/**
 * A `checkCustomer` válasza: `true` CSAK a `<Result>true</Result>` alakra, `false` a mért `<Result>false</Result>`-re. A sikeres
 * válasz alakja nem mért (ahhoz valódi jelszó kell): minden más alak `RESPONSE_SHAPE_INVALID`, nem találgatás, így egy váratlan
 * válasz soha nem enged be senkit.
 */
export function parseUnasCheckCustomerResponse(xml: string): boolean {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Result") throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  const text = (root.text ?? "").trim().toLowerCase();
  if (text === "true") return true;
  if (text === "false") return false;
  throw new UnasApiError("RESPONSE_SHAPE_INVALID");
}

export function buildUnasGetCustomerByEmailXml(email: string) {
  const trimmed = email.trim();
  if (!trimmed || !trimmed.includes("@"))
    throw new UnasApiError("REQUEST_INVALID");
  return paramsXml({ Email: trimmed, LimitNum: 2 });
}

/**
 * A `PointsAccount/Balance` egy vevő-elemből: a pont legfeljebb 2 tizedessel (a UNAS törtpontot is tárol, acrobot 65561), `null`, ha
 * nincs (üres vagy hiányzik), `undefined`, ha nem ilyen alakú. A kassza útja (`parseUnasPointsCustomers`) erre elutasít, a
 * vevő-szinkron ismeretlennek veszi.
 */
function pointsBalanceOf(customer: XmlNode): number | null | undefined {
  const account = child(customer, "PointsAccount");
  const raw = account ? value(account, "Balance") : undefined;
  return raw === undefined ? null : parseUnasPoints(raw);
}

export function parseUnasPointsCustomers(xml: string): UnasPointsCustomer[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Customers")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  return children(root, "Customer").map((customer) => {
    const externalId = value(customer, "Id");
    if (!externalId || !/^\d+$/.test(externalId))
      throw new UnasApiError("FIELD_FORMAT_INVALID");
    const pointsBalance = pointsBalanceOf(customer);
    if (pointsBalance === undefined)
      throw new UnasApiError("FIELD_FORMAT_INVALID");
    return {
      externalId,
      email: value(customer, "Email") ?? null,
      pointsBalance,
    };
  });
}

/**
 * A PONTEGYENLEG ÍRÁSA: `setCustomer` modify, a vevő `Id`-je szerint, és KIZÁRÓLAG a `PointsAccount/Balance` node. A UNAS a
 * kérésben nem szereplő node-ot nem módosítja, tehát a vevő többi adata érintetlen marad. Negatív érték nem megy ki, a tört legfeljebb 2 tizedessel pontosan.
 */
export function buildUnasSetCustomerPointsXml(request: {
  externalId: string;
  balance: number;
}) {
  if (!/^\d+$/.test(request.externalId))
    throw new UnasApiError("REQUEST_INVALID");
  // a tört is pontosan megy ki (acrobot 65561): a századra kerekített érték önmaga, tizedesponttal, exponens nélkül
  if (!isWritableUnasPoints(request.balance))
    throw new UnasApiError("REQUEST_INVALID");
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Customers><Customer>` +
    `<Action>modify</Action>` +
    `<Id>${escapeXml(request.externalId)}</Id>` +
    `<PointsAccount><Balance>${formatUnasPoints(request.balance)}</Balance></PointsAccount>` +
    `</Customer></Customers>`
  );
}

export function parseUnasSetCustomerResponse(xml: string): {
  externalId: string | null;
} {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Customers")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  const customer = child(root, "Customer");
  if (!customer) throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  if (value(customer, "Status") !== "ok")
    throw new UnasApiError("API_REJECTED");
  return { externalId: value(customer, "Id") ?? null };
}

export function buildUnasSetStockXml(request: UnasSetStockRequest) {
  if (!request.sku.trim()) throw new UnasApiError("REQUEST_INVALID");
  if (request.variantValues?.some((item) => !item.trim()))
    throw new UnasApiError("REQUEST_INVALID");
  const variants = request.variantValues?.length
    ? `<Variants>${request.variantValues
        .map((item) => `<Variant>${escapeXml(item)}</Variant>`)
        .join("")}</Variants>`
    : "";
  const stockFields = [
    variants,
    `<Qty>${escapeXml(request.qty)}</Qty>`,
    request.comment !== undefined
      ? `<Comment><![CDATA[${request.comment}]]></Comment>`
      : "",
  ].join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Products><Product>` +
    `<Action>modify</Action>` +
    `<Sku>${escapeXml(request.sku)}</Sku>` +
    `<Stocks><Stock>${stockFields}</Stock></Stocks>` +
    `</Product></Products>`
  );
}

export function parseUnasSetStockResponse(xml: string): UnasSetStockResult {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Products")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  const product = child(root, "Product");
  if (!product) throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  if (value(product, "Status") !== "ok") throw new UnasApiError("API_REJECTED");
  return {
    externalId: value(product, "Id") ?? null,
    sku: value(product, "Sku") ?? "",
  };
}

export function parseUnasCategoryResponse(xml: string): UnasApiCategory[] {
  const root = parseXml(xml);
  if (root.name === "Error") throw new UnasApiError("API_REJECTED");
  if (root.name !== "Categories")
    throw new UnasApiError("RESPONSE_SHAPE_INVALID");
  return children(root, "Category").map((category) => {
    const externalId = value(category, "Id") ?? "";
    if (!/^\d+$/.test(externalId))
      throw new UnasApiError("FIELD_FORMAT_INVALID");
    const parent = child(category, "Parent");
    const order = value(category, "Order");
    // UNAS represents a top-level category by sending <Parent><Id>0</Id>
    // </Parent> rather than omitting the <Parent> node entirely. "0" is not
    // a real category id (no category is ever assigned externalId "0"), so
    // it must be treated the same as a missing parent, or every top-level
    // category's children would fail to resolve their parent and the whole
    // sync would throw UNAS_CATEGORY_PARENT_NOT_FOUND.
    const parentId = parent ? (value(parent, "Id") ?? null) : null;
    return {
      externalId,
      name: value(category, "Name") ?? "",
      state: value(category, "State") === "deleted" ? "deleted" : "live",
      parentExternalId: parentId && parentId !== "0" ? parentId : null,
      sortOrder: order && /^-?\d+$/.test(order) ? Number(order) : null,
      sourceCreatedAt: unixTimestamp(value(category, "CreateTime")),
      sourceUpdatedAt: unixTimestamp(value(category, "LastModTime")),
      rawPayload: nodePayload(category) as Record<string, unknown>,
    };
  });
}

@Injectable()
export class UnasApiClient {
  private readonly logger = new Logger(UnasApiClient.name);

  async login(apiKey: string): Promise<UnasLoginResult> {
    const xml = await this.post("login", paramsXml({ ApiKey: apiKey }));
    const root = parseXml(xml);
    if (root.name === "Error") throw new UnasApiError("API_REJECTED");
    if (root.name !== "Login") throw new UnasApiError("RESPONSE_SHAPE_INVALID");
    const token = value(root, "Token");
    // The documented `ExpireTime` field is the UNIX timestamp intended for
    // programmatic use. The documented `Expire` field is a separate,
    // human-readable "Y.m.d H:i:s" string in the shop's timezone, not a
    // timestamp; real UNAS login responses always include both fields
    // together, so `Expire` is intentionally ignored here rather than
    // treated as an alternate or mutually-exclusive source for `expireTime`.
    const expireTimeRaw = value(root, "ExpireTime");
    const expireTime = Number(expireTimeRaw);
    if (
      !token ||
      expireTimeRaw === undefined ||
      !Number.isSafeInteger(expireTime)
    )
      throw new UnasApiError("RESPONSE_SHAPE_INVALID");
    return { token, expireTime, permissions: parsePermissions(root) };
  }

  async getProductPage(
    token: string,
    request: UnasProductPageRequest,
  ): Promise<UnasApiProduct[]> {
    const response = await this.post(
      "getProduct",
      buildUnasProductPageXml(request),
      token,
    );
    return parseUnasProductResponse(response, (sku, removed, remaining) =>
      this.logger.warn(
        `UNAS description of ${sku}: ${removed} lost-emoji run(s) ("????") removed, ${remaining} left in the text`,
      ),
    );
  }

  async getCategoryPage(
    token: string,
    request: UnasCategoryPageRequest,
  ): Promise<UnasApiCategory[]> {
    const response = await this.post(
      "getCategory",
      buildUnasCategoryPageXml(request),
      token,
    );
    return parseUnasCategoryResponse(response);
  }

  async getStockPage(
    token: string,
    request: UnasStockPageRequest,
  ): Promise<UnasApiStock[]> {
    const response = await this.post(
      "getStock",
      buildUnasStockPageXml(request),
      token,
    );
    return parseUnasStockResponse(response);
  }

  async getOrderPage(
    token: string,
    request: UnasGetOrderRequest,
  ): Promise<UnasApiOrder[]> {
    const response = await this.post(
      "getOrder",
      buildUnasGetOrderXml(request),
      token,
    );
    return parseUnasOrderResponse(response);
  }

  /// Targeted single-order refresh (see unas-order-sync.repository.ts
  /// refreshOrder()) - fetches by UNAS's own `Key` filter only, never a
  /// TimeModStart/LimitStart window. Returns null if UNAS's response
  /// contains no matching order (e.g. the order was deleted/never existed
  /// under this Key), rather than throwing, since "not found" is an
  /// expected, recoverable outcome for the caller to turn into a 404 - not
  /// a malformed-response error.
  async getOrderByKey(
    token: string,
    key: string,
  ): Promise<UnasApiOrder | null> {
    const response = await this.post(
      "getOrder",
      buildUnasGetOrderByKeyXml({ key }),
      token,
    );
    const orders = parseUnasOrderResponse(response);
    return orders[0] ?? null;
  }

  async getCustomerPage(
    token: string,
    request: UnasGetCustomerRequest,
  ): Promise<UnasApiCustomer[]> {
    const response = await this.post(
      "getCustomer",
      buildUnasGetCustomerXml(request),
      token,
    );
    return parseUnasCustomerResponse(response);
  }

  /** Igaz-e a vevő UNAS-jelszava (a lusta jelszó-átvitel, V1 K6). Sem a jelszó, sem a felhasználónév nem kerül naplóba. */
  async checkCustomer(
    token: string,
    request: { username: string; password: string },
  ): Promise<boolean> {
    const response = await this.post(
      "checkCustomer",
      buildUnasCheckCustomerXml(request),
      token,
    );
    return parseUnasCheckCustomerResponse(response);
  }

  /** A vevő(k) e-mail-cím szerint, a pontegyenleggel (c6607f50). */
  async getCustomersByEmail(
    token: string,
    email: string,
  ): Promise<UnasPointsCustomer[]> {
    const response = await this.post(
      "getCustomer",
      buildUnasGetCustomerByEmailXml(email),
      token,
    );
    return parseUnasPointsCustomers(response);
  }

  /**
   * A pontegyenleg ÍRÁSA (abszolút érték). A hívó az `approval` mezőben megnevezi, mire hivatkozva ír (a kapcsoló és a döntés),
   * és ez a naplóba kerül, mint a `unas.sh` post_write útján. Az újraküldés (a HTTP-réteg saját próbája) ugyanazt az értéket
   * írja, tehát nem dupláz.
   */
  async setCustomerPoints(
    token: string,
    request: { externalId: string; balance: number; approval: string },
  ): Promise<{ externalId: string | null }> {
    if (!request.approval.trim()) throw new UnasApiError("REQUEST_INVALID");
    this.assertWritable();
    this.logger.log(
      `UNAS setCustomer PointsAccount: vevő ${request.externalId} -> ${formatUnasPoints(request.balance)} (${request.approval.slice(0, 200)})`,
    );
    const response = await this.post(
      "setCustomer",
      buildUnasSetCustomerPointsXml(request),
      token,
    );
    return parseUnasSetCustomerResponse(response);
  }

  async setStock(
    token: string,
    request: UnasSetStockRequest,
  ): Promise<UnasSetStockResult> {
    this.assertWritable();
    const response = await this.post(
      "setStock",
      buildUnasSetStockXml(request),
      token,
    );
    return parseUnasSetStockResponse(response);
  }

  /** The last gate before a UNAS write leaves this process (`unas-write-switch.ts`). */
  private assertWritable(): void {
    if (unasWriteBlock()) throw new UnasApiError("WRITE_DISABLED");
  }

  private async post(endpoint: string, body: string, token?: string) {
    const baseUrl = (process.env.UNAS_API_URL ?? DEFAULT_API_BASE_URL).replace(
      /\/$/,
      "",
    );
    for (let attempt = 1; attempt <= MAX_HTTP_ATTEMPTS; attempt += 1) {
      try {
        const response = await this.request(`${baseUrl}/${endpoint}`, {
          method: "POST",
          headers: {
            "content-type": "application/xml; charset=utf-8",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body,
          signal: AbortSignal.timeout(30_000),
        });
        const responseBody = await response.text();
        if (response.ok) return responseBody;
        if (
          attempt === MAX_HTTP_ATTEMPTS ||
          !RETRYABLE_HTTP_STATUSES.has(response.status)
        )
          throw classifyHttpFailure(response.status, responseBody);
        await this.wait(
          unasRetryDelayMs(attempt, response.headers.get("retry-after")),
        );
      } catch (error) {
        if (error instanceof UnasApiError) throw error;
        if (attempt === MAX_HTTP_ATTEMPTS)
          throw new UnasApiError(
            isTimeoutError(error) ? "TIMEOUT" : "NETWORK_FAILED",
          );
        await this.wait(unasRetryDelayMs(attempt, null));
      }
    }
    throw new UnasApiError("NETWORK_FAILED");
  }

  protected wait(milliseconds: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  }

  protected request(input: string, init: RequestInit) {
    return fetch(input, init);
  }
}
