/** The two headers of a mail whose sender Gmail verified (`result` "fail": did not). */
export function gmailSenderHeaders(
  address: string,
  result: "pass" | "fail" = "pass",
): Array<{ name: string; value: string }> {
  return [
    { name: "From", value: `Sender <${address}>` },
    {
      name: "Authentication-Results",
      value: `mx.google.com; dmarc=${result} (p=NONE) header.from=${address.split("@")[1]}`,
    },
  ];
}
