import { useState } from "react";
import { View } from "react-native";
import { Paths } from "expo-file-system";
import { captureRef } from "react-native-view-shot";
import { MediaRepository } from "@/repositories/media.repository";
import { mediaService } from "@/service/media.service";
import { exportVideo } from "@/service/videoBurn";
import { saveToDaylapseAlbum } from "@/service/gallerySave";
import useEditorStore from "@/store/editor.store";
import useEntryStore from "@/store/entry.store";
import useSettingsStore from "@/store/settings.store";
import { deleteScratch } from "@/service/storageCleanup";
import { syncReminder } from "@/service/reminder.service";
import { getThumbnail } from "@/service/thumbnails";
import { toFileUri, toFsPath } from "@/utils/fileUri";
import { isExportFrameNoop, isZoomed, planExport, type ExportFrame, type Zoom } from "@/utils/frameMapping";
import { EXPORT_VIDEO_BITRATE } from "@/constants/media";
import type { CaptionStyle } from "@/types";
import type { TrimRange } from "@/components/editor/TrimPanel";

type Options = {
  frameRef: React.RefObject<View | null>;
  burnOverlayRef: React.RefObject<View | null>;
  isVideo: boolean;
  hasOverlay: boolean;
  videoSize: { width: number; height: number } | null;
  exportFrame: ExportFrame | null;
  getZoom: () => Zoom;
  fillColor: string;
  captionStyle: CaptionStyle;
  volume: number;
  dateStampEnabled: boolean;
  trimRangeRef: React.RefObject<TrimRange>;
  videoDuration: number;
  photoDuration: number;
  onComplete: () => void;
};

type Result = {
  handleSave: () => Promise<void>;
  isSaving: boolean;
};

export function useEditorSave({
  frameRef,
  burnOverlayRef,
  isVideo,
  hasOverlay,
  videoSize,
  exportFrame,
  getZoom,
  fillColor,
  captionStyle,
  volume,
  dateStampEnabled,
  trimRangeRef,
  videoDuration,
  photoDuration,
  onComplete,
}: Options): Result {
  const pendingMedia = useEditorStore((s) => s.pendingMedia);
  const setPendingMedia = useEditorStore((s) => s.setPendingMedia);
  const currentEntryId = useEntryStore((s) => s.currentId);
  const saveToGallery = useSettingsStore((s) => s.saveToGallery);
  const videoQuality = useSettingsStore((s) => s.videoQuality);
  // Disabled — raw-media duplication is not ready to ship; always treat as off regardless of the stored setting.
  const keepOriginalMedia = false;
  const setLastEditorPrefs = useSettingsStore((s) => s.setLastEditorPrefs);

  const [isSaving, setIsSaving] = useState(false);

  // Skips the (re-encoding) trim step entirely when the user never shortened the clip.
  async function trimIfNeeded(uri: string): Promise<string> {
    const { start, end } = trimRangeRef.current;
    if (start < 0.05 && end > videoDuration - 0.05) return uri;
    try {
      // Required lazily — a static import crashes at module-load time (breaking the whole editor screen) until the native module is linked via a dev-client rebuild.
      const mod = require("react-native-video-trim");
      const trim = mod?.trim ?? mod?.default?.trim;
      if (!trim) throw new Error("react-native-video-trim native module not available");
      const result = await trim(uri, {
        startTime: Math.round(start * 1000),
        endTime: Math.round(end * 1000),
        enablePreciseTrimming: true,
      });
      return toFileUri(result.outputPath);
    } catch (error) {
      console.error("[editor] video trim failed, saving untrimmed:", error);
      return uri;
    }
  }

  // Re-frames the video to the editor frame (including zoom/pan) and burns in the caption/date stamp, so the file matches the preview.
  async function reframeAndBurn(uri: string, scratch: string[]): Promise<string> {
    if (!videoSize || !exportFrame) return uri;
    const zoom = getZoom();
    const needsReframe =
      isZoomed(zoom) || !isExportFrameNoop(exportFrame, videoSize.width, videoSize.height);
    if (!hasOverlay && !needsReframe) return uri;
    try {
      const overlayPng = hasOverlay
        ? await captureRef(burnOverlayRef, {
            format: "png",
            result: "tmpfile",
            width: exportFrame.width,
            height: exportFrame.height,
          })
        : null;
      if (overlayPng) scratch.push(overlayPng);
      const outPath = `${toFsPath(Paths.cache.uri)}/burned-${Date.now()}.mp4`;
      scratch.push(outPath);
      const plan = needsReframe ? planExport(exportFrame, videoSize.width, videoSize.height, zoom) : null;
      await exportVideo(uri, overlayPng, plan, outPath, fillColor, EXPORT_VIDEO_BITRATE[videoQuality]);
      return toFileUri(outPath);
    } catch (error) {
      console.error("[editor] video export failed, saving unframed:", error);
      return uri;
    }
  }

  async function handleSave() {
    if (!pendingMedia || isSaving) return;
    setIsSaving(true);
    // Intermediate files made along the way; the final copy lives in the media folder, so these go once it's stored.
    const scratch: string[] = [];
    try {
      let localUri: string;
      let rawUri: string | undefined;

      if (isVideo) {
        const trimmedUri = await trimIfNeeded(pendingMedia.uri);
        if (trimmedUri !== pendingMedia.uri) scratch.push(trimmedUri);
        const framedUri = await reframeAndBurn(trimmedUri, scratch);
        localUri = await mediaService.copyMedia(framedUri);
        if (keepOriginalMedia) {
          rawUri = await mediaService.copyMedia(pendingMedia.uri);
        }
      } else {
        const capturedUri = await captureRef(frameRef, {
          format: "jpg",
          quality: 0.92,
          result: "tmpfile",
        });
        scratch.push(capturedUri);
        localUri = await mediaService.copyMedia(capturedUri);
        if (keepOriginalMedia) {
          rawUri = await mediaService.copyMedia(pendingMedia.uri);
        }
      }

      if (saveToGallery) {
        await saveToDaylapseAlbum(localUri);
      }

      if (currentEntryId !== null) {
        const existingMedia =
          await MediaRepository.getMediaByEntry(currentEntryId);
        await MediaRepository.addMedia({
          entryId: currentEntryId,
          type: isVideo ? "video" : "image",
          uri: localUri,
          rawUri,
          order: existingMedia.length,
          duration: isVideo ? undefined : photoDuration,
        });
      }

      await setLastEditorPrefs({
        captionStyle,
        volume,
        dateStampEnabled,
        photoDuration,
      });

      setPendingMedia(null);
      syncReminder();
      // Made now so the calendar already has this preview the next time it's opened.
      getThumbnail(localUri, isVideo);
    } catch (err) {
      console.error("[editor] save failed:", err);
      setIsSaving(false);
      return;
    } finally {
      deleteScratch(...scratch);
    }

    onComplete();
  }

  return { handleSave, isSaving };
}