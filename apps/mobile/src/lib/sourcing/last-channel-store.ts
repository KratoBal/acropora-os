import * as SecureStore from "expo-secure-store";

import {
  SOURCING_REQUEST_CHANNELS,
  type SourcingRequestChannel,
} from "./rules";

const KEY = "acropora.sourcing.last-channel";

/**
 * THE LAST CHANNEL THE QUICK ENTRY SAVED WITH (Picasso: "A csatorna alapértéke a legutóbb használt"). A thin adapter on
 * the app's one local store, as `push-preference-store.ts`; a failed read or write only loses the default.
 */
export const sourcingLastChannelStore = {
  async get(): Promise<SourcingRequestChannel | null> {
    try {
      const raw = await SecureStore.getItemAsync(KEY);
      return (SOURCING_REQUEST_CHANNELS as readonly string[]).includes(
        raw ?? "",
      )
        ? (raw as SourcingRequestChannel)
        : null;
    } catch {
      return null;
    }
  },
  async set(value: SourcingRequestChannel): Promise<void> {
    try {
      await SecureStore.setItemAsync(KEY, value);
    } catch {
      // no store: next time the first channel stands
    }
  },
};
