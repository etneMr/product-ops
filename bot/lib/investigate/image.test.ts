import assert from "node:assert/strict";
import test from "node:test";
import type { Incident, IncomingMessage } from "../contracts";
import { runBranch } from "./branch";
import { imageBranch, imageRefs, type ImageDeps } from "./branches/image";
import { planBranches } from "./plan";

const NOW = () => new Date("2026-12-15T03:00:00.000Z");
const msg = (id: string, resources: IncomingMessage["resources"], extra: Partial<IncomingMessage> = {}): IncomingMessage => ({
  schemaVersion: 1, chatId: "oc_x", messageId: id, sender: { id: "ou_a", name: "A", type: "user" }, createdAt: "2026-12-15T01:00:00.000Z",
  messageType: "text", content: "User ID bị che", resources, deleted: false, edited: false, ingestedAt: "2026-12-15T02:00:00.000Z", ...extra,
});
const incident = { schemaVersion: 1, incidentId: "inc1", investigationVersion: 1, project: { status: "resolved", project: "web" }, evidenceIds: [], history: [], state: "investigating" } as unknown as Incident;

test("image refs: live images only, deduped, capped at four", () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ kind: "image", key: `img_${i}` }));
  const refs = imageRefs([msg("om_1", many), msg("om_2", [{ kind: "image", key: "img_0" }, { kind: "file", key: "file_1" }]), msg("om_3", [{ kind: "image", key: "img_gone" }], { deleted: true })]);
  assert.deepEqual(refs.map((r) => r.key), ["img_0", "img_1", "img_2", "img_3"]);
});

test("plan adds the image branch only when a live message has an image", () => {
  const base = { incident, prdMapped: false, sourceReady: false };
  assert.ok(planBranches({ ...base, messages: [msg("om_1", [{ kind: "image", key: "img_a" }])] }).some((p) => p.branch === "image"));
  assert.ok(!planBranches({ ...base, messages: [msg("om_1", [])] }).some((p) => p.branch === "image"));
  assert.ok(!planBranches({ ...base, messages: [msg("om_1", [{ kind: "image", key: "img_a" }], { deleted: true })] }).some((p) => p.branch === "image"));
});

test("image branch: one evidence item per image that downloaded; failures are missing, not facts", async () => {
  const seen: { files: readonly string[]; context: string }[] = [];
  const deps: ImageDeps = {
    download: async ({ key }) => { if (key === "img_bad") throw new Error("403"); return `/tmp/${key}.png`; },
    describe: async (files, context) => { seen.push({ files, context }); return files.map((f) => `màn hình: ${f}`); },
  };
  const messages = [msg("om_1", [{ kind: "image", key: "img_ok" }, { kind: "image", key: "img_bad" }])];
  const items = await runBranch({ branch: imageBranch(deps), incident, messages, project: "web", now: NOW });
  assert.equal(items.length, 1);
  assert.equal(items[0]!.type, "image");
  assert.equal(items[0]!.status, "success");
  assert.match(items[0]!.excerpt, /img_ok/);
  assert.deepEqual(seen[0]!.files, ["/tmp/img_ok.png"]);

  const none = await runBranch({ branch: imageBranch({ ...deps, download: async () => { throw new Error("no auth"); } }), incident, messages, now: NOW });
  assert.equal(none[0]!.status, "missing");
});

test("image text that looks like a credential is redacted before it is stored", async () => {
  const deps: ImageDeps = { download: async () => "/tmp/a.png", describe: async () => ["Đăng nhập\npassword: hunter2\nUser ID: ****123"] };
  const [item] = await runBranch({ branch: imageBranch(deps), incident, messages: [msg("om_1", [{ kind: "image", key: "img_a" }])], now: NOW });
  assert.ok(!item!.excerpt.includes("hunter2"));
  assert.ok(item!.excerpt.includes("User ID"));
});

import { videoRefs } from "./branches/image";

test("video refs: video and media kinds, live only, capped at two", () => {
  const refs = videoRefs([
    msg("om_1", [{ kind: "video", key: "file_1", name: "a.mp4" }, { kind: "media", key: "file_2" }, { kind: "file", key: "file_3", name: "r.html" }, { kind: "video", key: "file_4" }]),
    msg("om_2", [{ kind: "video", key: "file_gone" }], { deleted: true }),
  ]);
  assert.deepEqual(refs.map((r) => r.key), ["file_1", "file_2"]);
});

test("image branch: a recording becomes one finding built from its frames; no video support is stated as missing", async () => {
  const calls: string[] = [];
  const base: ImageDeps = { download: async () => "/tmp/a.png", describe: async () => ["ảnh"] };
  const withVideo: ImageDeps = {
    ...base,
    video: {
      download: async () => "/tmp/v.mp4",
      frames: async () => ({ files: ["/tmp/f1.jpg", "/tmp/f2.jpg"], seconds: 12 }),
      describe: async (frames, _c, seconds) => (calls.push(`${frames.length}@${seconds}`), "0s: màn hình đăng nhập; 6s: hiện lỗi 500"),
    },
  };
  const messages = [msg("om_1", [{ kind: "video", key: "file_1", name: "bug.mp4" }, { kind: "image", key: "img_1" }])];
  const items = await runBranch({ branch: imageBranch(withVideo), incident, messages, now: NOW });
  assert.equal(items.length, 2);
  assert.ok(items.some((i) => i.source.startsWith("video:") && i.excerpt.includes("lỗi 500") && i.provenance.includes("12s")));
  assert.deepEqual(calls, ["2@12"]);

  const only = await runBranch({ branch: imageBranch(base), incident, messages: [msg("om_2", [{ kind: "video", key: "file_9" }])], now: NOW });
  assert.equal(only[0]!.status, "missing");
  const mixed = await runBranch({ branch: imageBranch(base), incident, messages, now: NOW });
  assert.ok(mixed[0]!.provenance.includes("runtime chưa đọc được video"));
});

import { splitDescriptions } from "./image-reader";
import { acceptChoice, resolveRequest } from "./resolve-project";

test("image descriptions: separators are tolerated, a count mismatch never shifts text onto the wrong image", () => {
  assert.deepEqual(splitDescriptions("a\n===\nb", 2), ["a", "b"]);
  assert.deepEqual(splitDescriptions("===\na\n===\nb\n===", 2), ["a", "b"]);
  const merged = splitDescriptions("Ảnh 1 và 2 giống nhau", 2);
  assert.equal(merged[0], "Ảnh 1 và 2 giống nhau");
  assert.match(merged[1]!, /gộp/);
});

test("project resolver: accepts only a listed id with enough confidence; evidence is in the request, credentials are not", () => {
  const list = [{ id: "proj_cs", name: "cs-frontend", hint: "workbench của CS", keywords: ["cs"] }, { id: "proj_w", name: "widget", keywords: [] }];
  assert.equal(acceptChoice('{"project":"proj_cs","confidence":0.8}', list), "proj_cs");
  assert.equal(acceptChoice('{"project":"proj_cs","confidence":0.4}', list), undefined);
  assert.equal(acceptChoice('{"project":"proj_zzz","confidence":0.9}', list), undefined);
  assert.equal(acceptChoice('{"project":null,"confidence":0.9}', list), undefined);
  assert.equal(acceptChoice("không phải JSON", list), undefined);
  const request = resolveRequest([msg("om_1", [], { content: "Welcome message\npassword: hunter2" })], [{ evidenceId: "e", type: "image", status: "success", excerpt: "Workbench màu hồng", source: "s", provenance: "p" } as never], list);
  assert.ok(request.includes("workbench của CS") && request.includes("Workbench màu hồng") && !request.includes("hunter2"));
});
