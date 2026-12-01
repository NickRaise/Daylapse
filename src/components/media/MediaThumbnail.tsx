import { memo, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import FontAwesomeFreeSolid from "@react-native-vector-icons/fontawesome-free-solid";
import { makeStyles, radius, useColors } from "@/theme";
import { getCachedThumbnail, getThumbnail } from "@/service/thumbnails";

export type MediaKind = "image" | "video";

export function getVideoPoster(uri: string): Promise<string | null> {
  return getThumbnail(uri, true);
}

type Props = {
  uri: string;
  type: MediaKind;
};

// Shows a small cached preview; until one exists, a photo shows its original and a video a placeholder.
export const MediaThumbnail = memo(function MediaThumbnail({ uri, type }: Props) {
  const s = useStyles();
  const colors = useColors();
  const fallback = type === "image" ? uri : null;
  const [shownUri, setShownUri] = useState<string | null>(() => getCachedThumbnail(uri) ?? fallback);

  useEffect(() => {
    const cached = getCachedThumbnail(uri);
    if (cached) {
      setShownUri(cached);
      return;
    }
    let cancelled = false;
    setShownUri(fallback);
    getThumbnail(uri, type === "video").then((thumb) => {
      if (!cancelled && thumb) setShownUri(thumb);
    });
    return () => {
      cancelled = true;
    };
  }, [uri, type]);

  if (!shownUri) {
    return (
      <View style={[StyleSheet.absoluteFill, s.placeholder]}>
        <FontAwesomeFreeSolid name="photo-film" size={16} color={colors.textMuted} />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: shownUri }}
      style={s.image}
      contentFit="cover"
      transition={120}
      onError={() => setShownUri(null)}
    />
  );
});

const useStyles = makeStyles((colors) => ({
  // Rounded here rather than relying on the parent's overflow clip, which Android ignores on elevated cards.
  image: { width: "100%", height: "100%", borderRadius: radius.md },
  placeholder: {
    borderRadius: radius.md,
    backgroundColor: colors.bgSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
}));
