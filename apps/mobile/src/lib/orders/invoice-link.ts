export const INSECURE_INVOICE_MESSAGE =
  "A számla címe nem biztonságos, ezért nem nyitjuk meg.";

/**
 * Opens an invoice's address, only when it is an `https://` one. The address
 * comes with the order's data, and `openURL` would hand any scheme to whatever
 * app claims it.
 */
export function openInvoiceLink(
  url: string,
  deps: { open: (url: string) => void; refuse: (message: string) => void },
): void {
  const address = url.trim();
  if (/^https:\/\/[^/\s]/i.test(address)) deps.open(address);
  else deps.refuse(INSECURE_INVOICE_MESSAGE);
}
