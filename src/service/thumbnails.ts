import { Directory, File, Paths } from "expo-file-system";
import { loadFFmpegKit } from "@/service/ffmpeg";
import { toFileUri, toFsPath } from "@/utils/fileUri";

export const thumbDir = new Directory(Paths.document, "thumbs");

// Big enough to stay recognisable in a calendar cell or card, small enough (~20 KB) that caching every one is cheap.
const MAX_SIDE = 360;
const JPEG_QUALITY = 7;
// Generated one or two at a time so a full calendar doesn't start dozens of FFmpeg jobs at once.
const MAX_PARALLEL = 2;

const pending = new Map<string, Promise<string | null>>();
const queue: (() => void)[] = [];
let running = 0;

function runQueued<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      job()
        .then(resolve, reject)
        .finally(() => {
          running--;
          queue.shift()?.();
        });
    };
    if (running < MAX_PARALLEL) start();
    else queue.push(start);
  });
}

// Named after the source's folder and file, so media and montage thumbnails never collide.
export function thumbNameFor(sourceUri: string): string {
  const parts = toFsPath(sourceUri).split("/");
  return `${parts[parts.length - 2]}-${parts[parts.length - 1]}.jpg`;
}

function thumbFileFor(sourceUri: string): File {
  return new File(thumbDir, thumbNameFor(sourceUri));
}

async function generate(sourceUri: string, isVideo: boolean, out: File): Promise<string | null> {
  const { FFmpegKit, ReturnCode } = await loadFFmpegKit();
  thumbDir.create({ intermediates: true, idempotent: true });
  const scale = `scale=${MAX_SIDE}:${MAX_SIDE}:force_original_aspect_ratio=decrease`;
  const run = async (seek: string) => {
    const session = await FFmpegKit.execute(
      `-y ${seek}-i "${toFsPath(sourceUri)}" -frames:v 1 -vf "${scale}" -q:v ${JPEG_QUALITY} "${toFsPath(out.uri)}"`,
    );
    return ReturnCode.isSuccess(await session.getReturnCode()) && out.exists;
  };
  // Videos skip the first half-second (often black); clips shorter than that fall back to their first frame.
  const ok = isVideo ? (await run("-ss 0.5 ")) || (await run("")) : await run("");
  if (!ok) console.warn("[thumbnails] couldn't make a thumbnail for", sourceUri);
  return ok ? out.uri : null;
}

// Returns a small, permanently cached preview for a saved photo or video, creating it the first time.
export function getThumbnail(sourceUri: string, isVideo: boolean): Promise<string | null> {
  const out = thumbFileFor(sourceUri);
  if (out.exists) return Promise.resolve(out.uri);
  let job = pending.get(out.uri);
  if (!job) {
    job = runQueued(() => generate(toFileUri(sourceUri), isVideo, out))
      .catch((error) => {
        console.warn("[thumbnails] generation failed:", sourceUri, error);
        return null;
      })
      .finally(() => pending.delete(out.uri));
    pending.set(out.uri, job);
  }
  return job;
}

// A thumbnail that already exists on disk, or null — lets a list paint instantly without waiting on a promise.
export function getCachedThumbnail(sourceUri: string): string | null {
  const out = thumbFileFor(sourceUri);
  return out.exists ? out.uri : null;
}

export function deleteThumbnail(sourceUri: string | null | undefined) {
  if (!sourceUri) return;
  try {
    const out = thumbFileFor(sourceUri);
    if (out.exists) out.delete();
  } catch (error) {
    console.warn("[thumbnails] couldn't delete thumbnail for", sourceUri, error);
  }
}
