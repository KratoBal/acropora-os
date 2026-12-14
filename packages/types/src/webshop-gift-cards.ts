/**
 * A WEBSHOP AJÁNDÉKKÁRTYÁI (kártya 495c0007; Balázs, 2026-11-18: „Ajándékkártya kell”). A webshop saját modulja tárolja
 * (commerce #813): a kód titok, a webshop csak a lenyomatát és az utolsó négy jelét tartja; a teljes kód EGYSZER,
 * a kiadás válaszában látszik. Ez az OS felülete hozzá: kiadás, lista, napló, kikapcsolás.
 *
 * Lejárat nincs az első változatban: hogy legyen-e, Balázs nyitott kérdése (a kártya b) pontja).
 */

export type WebshopGiftCardStatus = "active" | "disabled";

export type WebshopGiftCard = {
  id: string;
  codeLast4: string;
  /** Egész forint. */
  initialAmount: number;
  balance: number;
  status: WebshopGiftCardStatus;
  expiresAt: string | null;
  recipientEmail: string | null;
  note: string | null;
  createdAt: string;
};

export type WebshopGiftCardTransactionKind =
  "issue" | "redeem" | "refund" | "void" | "adjust";

/** A kártya naplójának egy sora: előjeles összeg, és az egyenleg utána. */
export type WebshopGiftCardTransaction = {
  id: string;
  kind: WebshopGiftCardTransactionKind;
  amount: number;
  balanceAfter: number;
  /** A kosár, amit a beváltás lezárt (beváltásnál, visszatérítésnél). */
  reference: string | null;
  createdAt: string;
};

export type WebshopGiftCardDetail = WebshopGiftCard & {
  transactions: WebshopGiftCardTransaction[];
};

/** A kiadás válasza: a kártya és a teljes kód, ami csak itt látszik. */
export type WebshopGiftCardIssued = {
  giftCard: WebshopGiftCard;
  code: string;
};

export type WebshopGiftCardIssueInput = {
  amount: number;
  recipientEmail: string | null;
  note: string | null;
};

export const WEBSHOP_GIFT_CARD_LIMITS = {
  amountMin: 1,
  amountMax: 1_000_000,
  noteMax: 500,
} as const;

export const WEBSHOP_GIFT_CARD_TRANSACTION_LABELS: Record<
  WebshopGiftCardTransactionKind,
  string
> = {
  issue: "Kiadás",
  redeem: "Beváltás",
  refund: "Visszatérítés",
  void: "Visszavont beváltás",
  adjust: "Kézi módosítás",
};

export type WebshopGiftCardIssueParse =
  | { ok: true; value: WebshopGiftCardIssueInput }
  | { ok: false; errors: Record<string, string> };

/** Ugyanaz a szabály az űrlapon és az API-ban: egész forint 1 és 1 000 000 között, a címzett e-mail és a megjegyzés nem kötelező. */
export function parseWebshopGiftCardIssueInput(
  raw: unknown,
): WebshopGiftCardIssueParse {
  const input = (raw ?? {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const L = WEBSHOP_GIFT_CARD_LIMITS;
  const amount = typeof input.amount === "number" ? input.amount : Number.NaN;
  if (!Number.isInteger(amount) || amount < L.amountMin || amount > L.amountMax)
    errors.amount = "Egész forint 1 és 1 000 000 között.";
  const email =
    typeof input.recipientEmail === "string"
      ? input.recipientEmail.trim().toLowerCase()
      : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    errors.recipientEmail = "Ez nem e-mail-cím.";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > L.noteMax)
    errors.note = `Legfeljebb ${L.noteMax} karakter.`;
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: { amount, recipientEmail: email || null, note: note || null },
  };
}

/**
 * AZ AJÁNDÉKKÁRTYA DIZÁJNJAI (kártya fc2b3d19, S3): amit a vevő a kirakat ajándékkártya-oldalán választ, és amit a címzett levele
 * mutat. Az OS egészben írja a webshopba (commerce #985); a kimaradt dizájn a webshopban inaktív lesz, nem törlődik, mert a
 * megvett kártya a slugjára hivatkozik.
 */
export type WebshopGiftCardDesign = {
  slug: string;
  nameHu: string;
  nameEn: string;
  /** https vagy bolti út (`/images/...`); null: a kirakat a saját színes lapját rajzolja. */
  imageUrl: string | null;
  sort: number;
  active: boolean;
};

export type WebshopGiftCardDesignInput = Pick<
  WebshopGiftCardDesign,
  "slug" | "nameHu" | "nameEn" | "imageUrl"
>;

export const WEBSHOP_GIFT_CARD_DESIGN_LIMITS = {
  /** Balázs: hat dizájn. */
  count: 6,
  name: 40,
  imageUrl: 1000,
} as const;

/** A vásárlás `design_id`-jének alakja (commerce S1): kisbetű, szám és kötőjel, legfeljebb 40. */
const DESIGN_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Egy perjel, utána se `/`, se `\`, szóköz sehol (a kezdőlap szabálya, barracuda #551). */
const SHOP_PATH = /^\/(?![/\\])[^\s\\]*$/;
/**
 * A kép a címzett levelébe is bekerül (commerce gift-card-code), és a WebP-t több levelezőprogram (például az asztali Outlook)
 * nem mutatja: a cím útja (a kérdőjel és a kettőskereszt előtt) ne `.webp`-re végződjön (acrobot 72079, 2026-12-14).
 */
const WEBP_PATH = /\.webp(?:[?#]|$)/i;

export type WebshopGiftCardDesignsParse =
  | { ok: true; value: WebshopGiftCardDesignInput[] }
  | { ok: false; errors: Record<string, string> };

/**
 * UGYANAZ A SZABÁLY, MINT A WEBSHOPÉ (commerce `AdminPutGiftCardDesigns`), hogy az űrlap a mezőnél szóljon, ne a webshop 400-a:
 * legfeljebb hat, egy slug egyszer, a slug a vásárlás alakja, mindkét név 1-40 karakter, a kép https vagy bolti út vagy üres.
 * A kép ezen felül nem WebP (a levél miatt, lásd `WEBP_PATH`): ez szigorúbb a webshopénál, amit a webshop elfogad, azt a levél nem.
 * A hiba kulcsa `designs.<sor>.<mező>`, vagy `designs` a listáé.
 */
export function parseWebshopGiftCardDesignsInput(
  raw: unknown,
): WebshopGiftCardDesignsParse {
  const L = WEBSHOP_GIFT_CARD_DESIGN_LIMITS;
  const list = (raw as { designs?: unknown } | null)?.designs;
  const errors: Record<string, string> = {};
  if (!Array.isArray(list))
    return { ok: false, errors: { designs: "A dizájnok listája hiányzik." } };
  if (list.length > L.count)
    errors.designs = `Legfeljebb ${L.count} dizájn lehet.`;
  const value: WebshopGiftCardDesignInput[] = [];
  const seen = new Set<string>();
  list.forEach((item, index) => {
    const d = (item ?? {}) as Record<string, unknown>;
    const at = (field: string) => `designs.${index}.${field}`;
    const slug = typeof d.slug === "string" ? d.slug.trim() : "";
    if (!DESIGN_SLUG.test(slug))
      errors[at("slug")] =
        "Kisbetű, szám és kötőjel, legfeljebb 40 karakter, betűvel vagy számmal kezdve.";
    else if (seen.has(slug))
      errors[at("slug")] = "Ez az azonosító már szerepel.";
    seen.add(slug);
    const name = (field: "nameHu" | "nameEn") => {
      const text =
        typeof d[field] === "string" ? (d[field] as string).trim() : "";
      if (!text || text.length > L.name)
        errors[at(field)] = `1-${L.name} karakter.`;
      return text;
    };
    const nameHu = name("nameHu");
    const nameEn = name("nameEn");
    const image = typeof d.imageUrl === "string" ? d.imageUrl.trim() : "";
    if (
      image &&
      (image.length > L.imageUrl ||
        !(/^https:\/\/[^\s]+$/.test(image) || SHOP_PATH.test(image)))
    )
      errors[at("imageUrl")] =
        "https cím, vagy a webshop saját útja (például /images/karacsony.png).";
    else if (WEBP_PATH.test(image))
      errors[at("imageUrl")] =
        "A WebP képet több levelezőprogram nem mutatja, és a kép a címzett levelébe is bekerül: JPG vagy PNG kép címét add meg.";
    value.push({ slug, nameHu, nameEn, imageUrl: image || null });
  });
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value };
}
