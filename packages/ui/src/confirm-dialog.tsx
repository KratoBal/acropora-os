"use client";

import { useEffect } from "react";

import { Button } from "./button";
import { cn } from "./utils";

export interface ConfirmDialogProps {
  /** Nyitva van-e. Zárt állapotban semmit nem rajzol. */
  open: boolean;
  /** A kérdés, a MŰVELETTEL megnevezve: „Törlöd ezt a dokumentumot?" */
  title: string;
  /**
   * MI VÉSZ EL, egy mondatban. Nem „biztos vagy benne", hanem a következmény:
   * mi szűnik meg, mi nem fog működni, mi tűnik el a listákból.
   */
  consequence: string;
  /**
   * HONNAN SZEREZHETŐ VISSZA. Kötelező, és ez a lényege: ha egy művelet
   * visszafordíthatatlan, azt ide KI KELL ÍRNI, nem elhallgatni. A mező
   * megléte az, ami a kérdést feltéteti a fejlesztővel: van-e visszaút.
   */
  recovery: string;
  /** A megerősítő gomb felirata, szintén a művelettel: „Végleges törlés". */
  confirmLabel: string;
  /** Amíg fut a művelet, mindkét gomb tiltva. */
  busy?: boolean;
  /** Csak a megerősítés tiltva (például egy kipipálatlan jóváhagyás miatt); a „Mégsem" él. */
  confirmDisabled?: boolean;
  /** A gombok FÖLÖTT: amit a megerősítés előtt el kell olvasni vagy be kell pipálni. A `children` a gombok alá kerül. */
  beforeActions?: React.ReactNode;
  /**
   * A MEGERŐSÍTÉS JELLEGE (Balázs 2026-11-30, acrobot 63809): `danger` (az alapérték) a visszafordíthatatlan vagy romboló műveleté: piros
   * gomb, rózsaszín keret. `accent` az olyan megerősítésé, ami NEM romboló (egy lépés, amelyre rá lehet kérdezni, de nem veszít el semmit:
   * „Mégis kiküldöm", „Mégis csatolom"): a gomb a felület akcentus színe (`primary`), a keret semleges. A destruktív hívóhelyek nem adnak meg
   * tone-t, tehát pirosak maradnak: az alapérték a veszélyes irány, és az `accent`-et kimondva kell kérni.
   */
  tone?: "danger" | "accent";
  /**
   * Where the focus stands when the window opens. `cancel` where a stray Enter must not confirm: a barcode reader types the code and
   * an Enter into whatever is open.
   */
  initialFocus?: "confirm" | "cancel";
  onConfirm(): void;
  onCancel(): void;
  /**
   * EGY RITKÁBB, SÚLYOSABB KIÚT, a gombok ALATT.
   *
   * Nem díszítés: van, ahol két művelet közül az egyik a fő út, a másik a
   * ritkább és a visszafordíthatatlan (az eszköznél a kivezetés és a törlés).
   * Két egymás melletti gomb VÁLASZTÁSSÁ tenné, ami nem az -- a kettő nem
   * egyenrangú. Egy lépéssel beljebb téve az ember már elolvasta, mit jelent a
   * fő út, és csak akkor megy tovább, ha az nem elég neki.
   *
   * A saját megerősítését az hozza, aki ide teszi: ez a slot csak a kiutat
   * mutatja meg, nem hajtja végre.
   */
  children?: React.ReactNode;
}

/**
 * MEGERŐSÍTÉS, AMI MEGMONDJA, MI TÖRTÉNIK.
 *
 * A böngésző `window.confirm` ablaka helyett, és nem stílus miatt: az a
 * szöveget egy sorba zsúfolja, a gomb felirata pedig „OK", tehát a
 * megerősítés semmit nem mond arról, mibe egyezik bele az ember. A kérdés itt
 * három részre bomlik -- mit teszünk, mi vész el, honnan szerezhető vissza --,
 * és a harmadik azért kötelező mező, mert épp azt szokás elfelejteni.
 *
 * AMIT EZ NEM VÁLT KI: ahol a törlés a szerveren FELTÉTELES (hivatkozik-e rá
 * valami), ott nem elég egy kérdés, mert a következmény a szerver válaszától
 * függ. Ott a partner-törlés mintája marad: előbb megkérdezzük a szervert,
 * mi történne, és a választ mutatjuk meg.
 */
export function ConfirmDialog({
  open,
  title,
  consequence,
  recovery,
  confirmLabel,
  busy = false,
  confirmDisabled = false,
  beforeActions,
  tone = "danger",
  initialFocus = "confirm",
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  /**
   * ESC = mégsem. A kilépés a biztonságos irányba visz, és a billentyűzetes
   * használat nem szorul egérre.
   */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-dusk-900/40 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          // taller than a phone (the stock count's close lists ten lines): it scrolls, else its top and bottom are out of reach
          "max-h-full w-full max-w-md space-y-3 overflow-y-auto rounded-xl border bg-white p-5 shadow-lg",
          tone === "danger" ? "border-rose-200" : "border-dusk-200",
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-sm font-semibold text-dusk-900">{title}</p>
        <p className="text-sm text-dusk-700">{consequence}</p>
        <p className="text-sm text-dusk-500">{recovery}</p>
        {beforeActions}
        <div className="flex gap-2">
          <Button
            autoFocus={initialFocus === "confirm"}
            variant={tone === "danger" ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
          >
            {confirmLabel}
          </Button>
          <Button
            autoFocus={initialFocus === "cancel"}
            variant="secondary"
            onClick={onCancel}
            disabled={busy}
          >
            Mégsem
          </Button>
        </div>
        {children ? <div className="pt-1">{children}</div> : null}
      </div>
    </div>
  );
}
