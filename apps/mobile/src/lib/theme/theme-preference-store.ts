import * as SecureStore from "expo-secure-store";

import type { ThemePreference } from "./theme-preference";

const KEY = "acropora.theme-preference";

/**
 * A VÁLASZTÁS A KÉSZÜLÉKEN. VÉKONY ADAPTER, a `push-preference-store.ts`
 * mintájára -- a döntés a `theme-preference.ts`-ben áll, mert az
 * `node --test` alatt is fut, ez a fájl viszont natív futásidőt kíván.
 */
function parse(raw: string | null): ThemePreference | null {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : null;
}

export const themePreferenceStore = {
  async get(): Promise<ThemePreference | null> {
    return parse(await SecureStore.getItemAsync(KEY));
  },
  /**
   * SZINKRON ELSŐ OLVASÁS (a 21:56-os telefonos próba: ~1 mp-ig az óra nem látszott). A `getItem` az első rajzolás előtt
   * megadja a mentett választást, így az állapotsáv és a natív stílus nem a rendszerét kapja egy pillanatra. Ha az olvasás
   * nem megy (a tár nem érhető el), `null`: az aszinkron `get` utána úgyis betölti.
   */
  getSync(): ThemePreference | null {
    try {
      return parse(SecureStore.getItem(KEY));
    } catch {
      return null;
    }
  },
  async set(value: ThemePreference): Promise<void> {
    await SecureStore.setItemAsync(KEY, value);
  },
};
