import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { DocumentImage } from "@/components/documents/DocumentImage";
import { MAX_FILES_PER_UPLOAD } from "@/lib/api/document-upload";
import { toPickedImages, type PickedFile } from "@/lib/api/picked-image";
import {
  pickPhotosFromLibrary,
  takePhotoFromCamera,
  type PhotoPickResult,
} from "@/lib/photos/pick-photos";
import type { SourcingItemPhoto } from "@/lib/sourcing/types";
import type { ThemeTokens } from "@/lib/theme/tokens";
import { useAppTheme } from "@/lib/theme/useAppTheme";

/**
 * THE PHOTOS OF A SOURCING ITEM ON THE PHONE (task beszerzes-kep, card 269fab59): what the customer asked for, as they sent
 * it, from the camera or the gallery. Two kinds, as in `lib/photos/pick-photos.ts`:
 *
 *   NEW ENTRY        the item does not exist yet: the photos are COLLECTED in the form row, and go after the save
 *   EXISTING ITEM    the item has an id: a photo goes up at once
 *
 * The picker's three answers stay three: a cancel says nothing, a denial says where to allow it, a skipped HEIC is named.
 */

/** What a pick added to a list, and what the user must be told about it (`null`: nothing). */
function picked(
  result: PhotoPickResult,
  current: readonly PickedFile[],
): { files: PickedFile[]; notice: string | null } | null {
  if (result.kind === "cancelled") return null;
  if (result.kind === "denied") return { files: [], notice: result.notice };
  const { files, skipped } = toPickedImages(result.assets);
  const known = new Set(current.map((file) => file.uri));
  const fresh = files.filter((file) => !known.has(file.uri));
  const room = Math.max(0, MAX_FILES_PER_UPLOAD - current.length);
  const notices = [
    skipped.length
      ? `Kimaradt (csak JPEG és PNG megy): ${skipped.join(", ")}.`
      : null,
    fresh.length > room
      ? `Egy tételhez egyszerre legfeljebb ${MAX_FILES_PER_UPLOAD} kép mehet.`
      : null,
  ].filter(Boolean);
  return {
    files: fresh.slice(0, room),
    notice: notices.length ? notices.join(" ") : null,
  };
}

function PhotoButtons({
  disabled,
  label,
  onPick,
  styles,
}: {
  disabled: boolean;
  /** Which item, for a screen reader ("2. tétel"). */
  label: string;
  onPick: (result: PhotoPickResult) => void;
  styles: Styles;
}) {
  return (
    <View style={styles.buttons}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: fénykép készítése`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void takePhotoFromCamera().then(onPick)}
        style={({ pressed }) => [
          styles.button,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}
      >
        <Text style={styles.buttonText}>Fénykép</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: kép a galériából`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void pickPhotosFromLibrary().then(onPick)}
        style={({ pressed }) => [
          styles.button,
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}
      >
        <Text style={styles.buttonText}>Galéria</Text>
      </Pressable>
    </View>
  );
}

/** A NEW ENTRY's row: the chosen photos, held by the form, each removable before the save. */
export function SourcingPhotoPicker({
  label,
  files,
  disabled,
  onChange,
}: {
  label: string;
  files: readonly PickedFile[];
  disabled: boolean;
  onChange: (files: PickedFile[]) => void;
}) {
  const { tokens } = useAppTheme();
  const styles = createStyles(tokens);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <View style={styles.block}>
      {files.length ? (
        <View style={styles.tiles}>
          {files.map((file) => (
            <View key={file.uri} style={styles.tile}>
              <Image
                source={{ uri: file.uri }}
                style={styles.tileImage}
                accessibilityLabel={file.name}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${file.name} eltávolítása`}
                disabled={disabled}
                onPress={() =>
                  onChange(files.filter((other) => other.uri !== file.uri))
                }
                hitSlop={8}
                style={styles.remove}
              >
                <Text style={styles.removeText}>×</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {files.length < MAX_FILES_PER_UPLOAD ? (
        <PhotoButtons
          disabled={disabled}
          label={label}
          styles={styles}
          onPick={(result) => {
            const added = picked(result, files);
            if (!added) return;
            setNotice(added.notice);
            if (added.files.length) onChange([...files, ...added.files]);
          }}
        />
      ) : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    </View>
  );
}

/** An EXISTING item's photos: shown from the server, added at once, removed after a question. */
export function SourcingItemPhotos({
  requestId,
  itemId,
  label,
  photos,
  canManage,
  onUpload,
  onRemove,
}: {
  requestId: string;
  itemId: string;
  label: string;
  photos: readonly SourcingItemPhoto[];
  canManage: boolean;
  onUpload: (files: PickedFile[]) => Promise<void>;
  onRemove: (photo: SourcingItemPhoto) => Promise<void>;
}) {
  const { tokens } = useAppTheme();
  const styles = createStyles(tokens);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [large, setLarge] = useState<SourcingItemPhoto | null>(null);
  const ownerPath = `/sourcing-requests/${encodeURIComponent(requestId)}/items/${encodeURIComponent(itemId)}`;

  if (!canManage && photos.length === 0) return null;

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.block}>
      {photos.length ? (
        <View style={styles.tiles}>
          {photos.map((photo) => (
            <Pressable
              key={photo.id}
              accessibilityRole="imagebutton"
              accessibilityLabel={`${photo.fileName} nagyban`}
              onPress={() => setLarge(large?.id === photo.id ? null : photo)}
              style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
            >
              <DocumentImage
                ownerPath={ownerPath}
                collection="photos"
                documentId={photo.id}
                variant="thumbnail"
                style={styles.tileImage}
                hibaStyle={styles.tileImage}
                resizeMode="cover"
                accessibilityLabel={photo.fileName}
              />
            </Pressable>
          ))}
        </View>
      ) : null}
      {large ? (
        <View style={styles.large}>
          <DocumentImage
            ownerPath={ownerPath}
            collection="photos"
            documentId={large.id}
            variant="original"
            style={styles.largeImage}
            hibaStyle={styles.largeImage}
            resizeMode="contain"
            accessibilityLabel={large.fileName}
          />
          <View style={styles.buttons}>
            {canManage ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() =>
                  Alert.alert(
                    "Törlöd ezt a képet?",
                    `${large.fileName} lekerül a tételről.`,
                    [
                      { text: "Mégsem", style: "cancel" },
                      {
                        text: "Törlés",
                        style: "destructive",
                        onPress: () =>
                          void run(async () => {
                            await onRemove(large);
                            setLarge(null);
                          }, "A törlés nem sikerült."),
                      },
                    ],
                  )
                }
                style={({ pressed }) => [
                  styles.button,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.dangerText}>Kép törlése</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => setLarge(null)}
              style={({ pressed }) => [
                styles.button,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.buttonText}>Bezár</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {canManage ? (
        <PhotoButtons
          disabled={busy}
          label={label}
          styles={styles}
          onPick={(result) => {
            const added = picked(result, []);
            if (!added) return;
            setNotice(added.notice);
            if (added.files.length)
              void run(
                () => onUpload(added.files),
                "A feltöltés nem sikerült.",
              );
          }}
        />
      ) : null}
      {busy ? <ActivityIndicator color={tokens.accent} /> : null}
      {notice ? (
        <Text style={styles.notice} accessibilityRole="alert">
          {notice}
        </Text>
      ) : null}
    </View>
  );
}

type Styles = ReturnType<typeof createStyles>;

function createStyles(t: ThemeTokens) {
  return StyleSheet.create({
    block: { gap: 8 },
    tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    tile: {
      width: 80,
      height: 80,
      borderRadius: 8,
      overflow: "visible",
    },
    tileImage: {
      width: 80,
      height: 80,
      borderRadius: 8,
      backgroundColor: t.surface,
    },
    remove: {
      position: "absolute",
      top: -8,
      right: -8,
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: t.surface,
      borderColor: t.border,
      borderWidth: 1,
    },
    removeText: { color: t.textPrimary, fontSize: 16, fontWeight: "800" },
    large: { gap: 8 },
    largeImage: {
      width: "100%",
      height: 320,
      borderRadius: 10,
      backgroundColor: t.surface,
    },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    button: {
      minHeight: 44,
      flexGrow: 1,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      borderWidth: 1,
      borderColor: t.border,
      backgroundColor: t.surface,
      paddingHorizontal: 14,
    },
    buttonText: { color: t.textPrimary, fontWeight: "800" },
    dangerText: { color: t.danger, fontWeight: "800" },
    notice: { color: t.danger, fontSize: 13, fontWeight: "600" },
    pressed: { opacity: 0.75 },
    disabled: { opacity: 0.5 },
  });
}
