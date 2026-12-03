import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

const MAX_CHARS = 60_000;

const MAX_IMAGE_BYTES = 1_500_000;

type ReadLinkResult = {
  url: string;
  status: number;
  contentType: string;
  truncated: boolean;
  text: string;
  imageCount?: number;
  error?: string;
};

type LinkContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type ReadLinkOutput =
  | ReadLinkResult
  | { content: LinkContent[]; structuredContent: ReadLinkResult };

export default defineTool({
  description:
    "Đọc nội dung văn bản của một URL http hoặc https. URL ảnh png, jpeg, gif, hoặc webp trả kèm ảnh để đoạn bug nhìn được. Dùng trước khi kết luận về bug, log, PRD, hoặc ad hoc.",
  inputSchema: z.object({
    url: z.string().url(),
  }),
  effect: "read",
  async execute({ url }): Promise<ReadLinkOutput> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return {
        url,
        status: 0,
        contentType: "",
        truncated: false,
        text: "",
        error: "URL không hợp lệ.",
      };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        url,
        status: 0,
        contentType: "",
        truncated: false,
        text: "",
        error: "Chỉ đọc URL http hoặc https.",
      };
    }

    try {
      const response = await fetch(parsed, {
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: "text/html, text/plain, application/json, application/xml, image/png, image/jpeg, image/gif, image/webp",
        },
      });
      const contentType = response.headers.get("content-type") ?? "";
      const imageType = imageMime(contentType);
      if (imageType !== undefined) {
        if (!response.ok) {
          return {
            url: response.url || url,
            status: response.status,
            contentType,
            truncated: false,
            text: "",
            imageCount: 0,
            error: "Ảnh không tải được.",
          };
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          return {
            url: response.url || url,
            status: response.status,
            contentType: imageType,
            truncated: false,
            text: "",
            imageCount: 0,
            error: "Ảnh lớn hơn 1.5 MB.",
          };
        }
        const result: ReadLinkResult = {
          url: response.url || url,
          status: response.status,
          contentType: imageType,
          truncated: false,
          text: "",
          imageCount: 1,
        };
        return {
          content: [
            { type: "text", text: JSON.stringify(result) },
            { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: imageType },
          ],
          structuredContent: result,
        };
      }
      const readable =
        contentType === "" ||
        /text\/|application\/(json|xml|xhtml|yaml)/i.test(contentType);
      if (!readable) {
        return {
          url: response.url || url,
          status: response.status,
          contentType,
          truncated: false,
          text: "",
          error: "Phản hồi không phải văn bản. Cần một URL trả text, HTML, JSON, hoặc XML.",
        };
      }
      const body = await response.text();
      const truncated = body.length > MAX_CHARS;
      return {
        url: response.url || url,
        status: response.status,
        contentType,
        truncated,
        text: truncated ? body.slice(0, MAX_CHARS) : body,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không đọc được URL.";
      return {
        url,
        status: 0,
        contentType: "",
        truncated: false,
        text: "",
        error: message,
      };
    }
  },
});

function imageMime(contentType: string): string | undefined {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "image/jpg" || mime === "image/jpeg") return "image/jpeg";
  if (mime === "image/png" || mime === "image/gif" || mime === "image/webp") return mime;
  return undefined;
}
