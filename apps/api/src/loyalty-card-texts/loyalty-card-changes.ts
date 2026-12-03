import { Injectable } from "@nestjs/common";

/** Mi változott a kártyán: a szövegei, vagy a Wallet-képei. */
export type LoyaltyCardChange = "texts" | "images";

type Listener = (change: LoyaltyCardChange) => void | Promise<void>;

/**
 * A KÁRTYA VÁLTOZÁSAINAK JELZÉSE (kártya ec749b25): egy szöveg vagy kép mentése után a Wallet-modul frissítheti a már kiadott kártyákat. A
 * szöveg- és a képszolgáltatás nem ismeri a Wallet-et (a Wallet importálja őket, nem fordítva), ezért egy jelzőn át szólnak: ez a jelző a
 * kártya-modul tulajdona, a figyelő a Wallet. A jelzés HÁTTÉRBEN fut: egy figyelő hibája vagy lassúsága a mentést soha nem akasztja meg és
 * nem buktatja el (a mentés ekkor már megtörtént), a hiba a figyelő dolga, hogy naplózza.
 */
@Injectable()
export class LoyaltyCardChanges {
  private readonly listeners = new Set<Listener>();

  /** Figyelő felvétele; a visszaadott függvény leveszi. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(change: LoyaltyCardChange): void {
    for (const listener of this.listeners) {
      try {
        void Promise.resolve(listener(change)).catch(() => undefined);
      } catch {
        // egy figyelő szinkron hibája sem érheti el a mentést
      }
    }
  }
}
