import { StyleSheet, Text, View } from "react-native";

import {
  SOURCING_STATUS_TONE,
  type SourcingBadgeTone,
} from "@/lib/sourcing/presentation";
import {
  SOURCING_ITEM_STATUS_LABELS,
  type SourcingItemStatus,
} from "@/lib/sourcing/rules";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { useAppTheme } from "@/lib/theme/useAppTheme";

/** The colours of a badge tone: always with the status word and a dot, never colour alone (Picasso's S2 plan). */
function toneColors(
  t: ThemeTokens,
  tone: SourcingBadgeTone,
): { color: string; backgroundColor: string } {
  switch (tone) {
    case "info":
      return { color: t.info, backgroundColor: t.infoSoft };
    case "accent":
      return { color: t.accentSoftText, backgroundColor: t.accentSoft };
    // the amber word on its soft ground is 3.1:1 in the light theme: the word goes dark, the dot carries the amber
    case "warning":
      return { color: t.textPrimary, backgroundColor: t.warningSoft };
    case "success":
      return { color: t.success, backgroundColor: t.successSoft };
    // textMuted would be 2.4:1: a closed badge is quiet by its ground, not by an unreadable word
    case "muted":
      return { color: t.textSecondary, backgroundColor: t.background };
    case "neutral":
      return { color: t.textSecondary, backgroundColor: t.surfaceRaised };
  }
}

function toneDot(t: ThemeTokens, tone: SourcingBadgeTone): string {
  if (tone === "warning") return t.warning;
  if (tone === "muted") return t.textMuted;
  return toneColors(t, tone).color;
}

export function SourcingStatusBadge({
  status,
}: {
  status: SourcingItemStatus;
}) {
  const { tokens } = useAppTheme();
  const colors = toneColors(tokens, SOURCING_STATUS_TONE[status]);
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: colors.backgroundColor, borderColor: tokens.border },
      ]}
    >
      <View
        style={[
          styles.dot,
          { backgroundColor: toneDot(tokens, SOURCING_STATUS_TONE[status]) },
        ]}
      />
      <Text style={[styles.badgeText, { color: colors.color }]}>
        {SOURCING_ITEM_STATUS_LABELS[status]}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 11, fontWeight: "800" },
});
