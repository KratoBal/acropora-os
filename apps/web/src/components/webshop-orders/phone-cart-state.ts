import type { WebshopPhoneCart } from "@acropora/types";

/** Where a telephone cart stands, in a few words. */
export function phoneCartStateText(
  cart: Pick<WebshopPhoneCart, "ordered" | "link">,
): string {
  if (cart.ordered) return "A vevő megrendelte";
  if (!cart.link) return "A link még nem ment el";
  return {
    live: "A link kint van a vevőnél",
    stopped: "Új linket kell küldeni",
    locked: "A link lezárult, újat kell küldeni",
    expired: "A link lejárt, újat kell küldeni",
  }[cart.link.state];
}
