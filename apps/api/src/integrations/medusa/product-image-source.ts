import {
  guardedFetch,
  publicHttpUrl,
  readCapped,
  type PdfFetch,
} from "../../knowledge-base/extraction/pdf-full-text.js";
import { detectImageContentType } from "./image-content-type.js";

/**
 * WHERE A PRODUCT'S IMAGE MAY BE READ FROM. The address comes with the product data (the UNAS sync, the XLSX import), so the server asks only the
 * hosts our catalogue's images stand on, one answer long: no redirect is followed, with a time and a size limit.
 *
 * EVERY IMAGE OF THE LIVE CATALOGUE STANDS ON THE ONE HOST BELOW (3596 of 3596, 2026-12-30), and the OS already holds a copy of each. FROM THE
 * SWITCH-OVER ON THAT NAME IS THE NEW SHOP'S: an image the old shop gets after it cannot be read from here, it is uploaded in the OS.
 *
 * A NEW HOST GOES HERE, on purpose by hand: an image of any other host is not copied, and the projection's report names it with the reason.
 */
export const PRODUCT_IMAGE_HOSTS: readonly string[] = ["shop.acropora.hu"];
export const PRODUCT_IMAGE_TIMEOUT_MS = 15_000;
/** The size an uploaded product image may have; the catalogue's own are below 1 MB. */
export const PRODUCT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

export type ProductImageAnswer =
  { ok: true; bytes: Uint8Array } | { ok: false; reason: string };

export async function readProductImage(
  address: string,
  fetchImage: PdfFetch = guardedFetch(),
): Promise<ProductImageAnswer> {
  const url = publicHttpUrl(address);
  if (!url || !PRODUCT_IMAGE_HOSTS.includes(url.hostname))
    return {
      ok: false,
      reason: "a kép címe nem a termékképek engedélyezett helyére mutat",
    };
  try {
    const response = await fetchImage(url.toString(), {
      method: "GET",
      headers: { accept: "image/*" },
      redirect: "manual",
      signal: AbortSignal.timeout(PRODUCT_IMAGE_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    const bytes = await readCapped(response, PRODUCT_IMAGE_MAX_BYTES);
    if (!bytes)
      return {
        ok: false,
        reason: `a kép nagyobb, mint ${PRODUCT_IMAGE_MAX_BYTES / 1024 / 1024} MB`,
      };
    /*
      AZ URES VALASZ NEM SIKER. Egy nulla bajtos fajl a taroloban ugy nezne ki, mint egy athozott kep, es a hiba a BOLTBAN jelenne meg, egy ures
      kep helyen.
    */
    if (bytes.byteLength === 0)
      return { ok: false, reason: "a válasz üres volt (0 bájt)" };
    // what is kept is never read again ("already there"): a page answered in the image's place would stand here for good
    const type = detectImageContentType(bytes);
    if (!type) return { ok: false, reason: "a válasz nem kép" };
    /*
      THE OLD SHOP ANSWERS A PICTURE IT DOES NOT HAVE WITH ONE: status 200 and a "no picture" GIF, whatever the address ends in, and not always
      the same bytes (measured 2026-12-31). None of the catalogue's 3596 pictures is a GIF, so the type tells it, not a list of hashes.
    */
    if (type === "image/gif")
      return {
        ok: false,
        reason: "a régi bolt a „nincs kép” ábráját adta (GIF), nem a képet",
      };
    return { ok: true, bytes };
  } catch (error) {
    return { ok: false, reason: `a lehívás elhasalt: ${String(error)}` };
  }
}
