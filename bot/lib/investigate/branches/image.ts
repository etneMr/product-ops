import type { Branch, Finding } from "../branch";
import { BranchUnavailable } from "../branch";

const MAX_IMAGES = 4;
const MAX_VIDEOS = 2;
const CAP = 2_500;

export type ImageRef = { messageId: string; key: string };
export type VideoRef = ImageRef & { name?: string };

export type ImageDeps = {
  /** Save one message image to a local file and return its absolute path. Throws when it cannot. */
  download: (ref: ImageRef) => Promise<string>;
  /** Read the saved images with a vision-capable model; returns plain text per image, in input order. */
  describe: (files: readonly string[], context: string) => Promise<readonly string[]>;
  /** Screen recordings. Absent = videos are reported as missing, never skipped silently. */
  video?: {
    download: (ref: VideoRef) => Promise<string>;
    /** Evenly spaced frames in time order, plus the length in seconds. */
    frames: (file: string) => Promise<{ files: readonly string[]; seconds: number }>;
    /** One description of the whole recording from its frames. */
    describe: (frames: readonly string[], context: string, seconds: number) => Promise<string>;
  };
};

/** Images attached to live messages, newest message last, capped. Pure. */
export function imageRefs(messages: readonly { messageId: string; deleted: boolean; resources: readonly { kind: string; key: string }[] }[]): ImageRef[] {
  const out: ImageRef[] = [];
  for (const m of messages) {
    if (m.deleted) continue;
    for (const r of m.resources) if (r.kind === "image" && !out.some((o) => o.key === r.key)) out.push({ messageId: m.messageId, key: r.key });
  }
  return out.slice(0, MAX_IMAGES);
}

/** Screen recordings attached to live messages, capped. Pure. */
export function videoRefs(messages: readonly { messageId: string; deleted: boolean; resources: readonly { kind: string; key: string; name?: string }[] }[]): VideoRef[] {
  const out: VideoRef[] = [];
  for (const m of messages) {
    if (m.deleted) continue;
    for (const r of m.resources) {
      if ((r.kind === "video" || r.kind === "media") && !out.some((o) => o.key === r.key)) out.push({ messageId: m.messageId, key: r.key, ...(r.name ? { name: r.name } : {}) });
    }
  }
  return out.slice(0, MAX_VIDEOS);
}

/**
 * Screenshots and screen recordings in the thread. Each image is downloaded, then read once by a
 * model that only transcribes and describes what is visible (UI text, error
 * messages, values, which screen). It does not guess causes. What it returns
 * is treated as data from the thread, same as message text.
 */
export function imageBranch(deps: ImageDeps): Branch {
  return {
    id: "image",
    timeoutMs: 420_000,
    retries: 0,
    async run({ messages }): Promise<Finding[]> {
      const refs = imageRefs(messages);
      const videos = videoRefs(messages);
      if (refs.length === 0 && videos.length === 0) return [];
      const context = messages.filter((m) => !m.deleted).map((m) => m.content).join("\n").slice(0, 1_200);
      const out: Finding[] = [];
      const problems: string[] = [];

      if (refs.length > 0) {
        const files: string[] = [];
        const kept: ImageRef[] = [];
        for (const ref of refs) {
          try {
            files.push(await deps.download(ref));
            kept.push(ref);
          } catch (error) {
            problems.push(`${ref.key}: ${error instanceof Error ? error.message : "không tải được"}`);
          }
        }
        if (files.length > 0) {
          const texts = await deps.describe(files, context);
          kept.forEach((ref, i) => out.push({
            source: `image:${ref.messageId}`,
            excerpt: (texts[i] ?? "").trim().slice(0, CAP) || "(model không đọc được gì từ ảnh)",
            reference: `${ref.messageId}/${ref.key}`,
            provenance: `ảnh ${ref.key} trong thread, đọc bằng model; mô tả những gì nhìn thấy, chưa xác minh với code`,
            freshness: "cached",
            status: "success",
          }));
        }
      }

      for (const ref of videos) {
        const label = ref.name ?? ref.key;
        if (!deps.video) {
          problems.push(`${label}: runtime chưa đọc được video`);
          continue;
        }
        try {
          const file = await deps.video.download(ref);
          const { files, seconds } = await deps.video.frames(file);
          const text = await deps.video.describe(files, context, seconds);
          out.push({
            source: `video:${ref.messageId}`,
            excerpt: text.trim().slice(0, CAP) || "(model không đọc được gì từ video)",
            reference: `${ref.messageId}/${ref.key}`,
            provenance: `video ${label} (${seconds.toFixed(0)}s), đọc qua ${files.length} khung hình cách đều; không có âm thanh và có thể bỏ lỡ thao tác ngắn giữa hai khung`,
            freshness: "cached",
            status: "success",
          });
        } catch (error) {
          problems.push(`${label}: ${error instanceof Error ? error.message : "không đọc được"}`);
        }
      }

      if (out.length === 0) throw new BranchUnavailable(`không đọc được ảnh hay video nào (${problems.join("; ").slice(0, 300)})`);
      // A partial failure stays visible in provenance; it is not evidence of anything itself.
      if (problems.length > 0) out[0] = { ...out[0]!, provenance: `${out[0]!.provenance}. Không đọc được: ${problems.join("; ").slice(0, 400)}` };
      return out;
    },
  };
}
