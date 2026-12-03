import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
const { mediaFilesFromTransfer, readClipboardMedia } = await import("./mediaClipboard.ts");
const file = (name, type = "", content = "original bytes") => new File([content], name, { type });
const item = file => ({ kind: "file", type: file?.type, getAsFile: () => file });

test("transfer preserves original image/video Files and does not duplicate file and item representations", () => {
  const photo = file("photo.heic", "image/heic"), video = file("recording.mov");
  assert.deepEqual(mediaFilesFromTransfer({ files: [photo, video], items: [item(photo), item(video)] }), [photo, video]);
  assert.strictEqual(mediaFilesFromTransfer({ files: [video], items: [] })[0], video);
});
test("item-only transfer supports missing video MIME and never reads text or HTML", () => {
  const video = file("camera.MP4"), photo = file("image.png");
  const result = mediaFilesFromTransfer({ files: [], items: [
    { kind: "string", type: "text/html", getAsFile: () => { throw Error("must not read HTML"); } },
    item(video), item(file("unknown.txt", "text/plain")), item(null), item(photo),
  ] });
  assert.deepEqual(result, [video, photo]);
});
test("plain text and remote URLs have no media payload", () => {
  assert.deepEqual(mediaFilesFromTransfer({ files: [], items: [{ kind: "string", type: "text/uri-list", getAsFile: () => { throw Error("must not read URL"); } }] }), []);
});
test("clipboard button selects one video binary over its thumbnail and other video encodings", async () => {
  const calls = [], bytes = new Uint8Array([0, 1, 2, 254, 255]);
  const files = await readClipboardMedia({ read: async () => [{ types: ["text/html", "image/png", "video/quicktime", "video/mp4"], getType: async type => { calls.push(type); return new Blob([bytes], { type }); } }] });
  assert.deepEqual(calls, ["video/mp4"]); assert.equal(files.length, 1);
  assert.equal(files[0].type, "video/mp4"); assert.match(files[0].name, /\.mp4$/); assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), bytes);
});
test("separate clipboard items remain separate, image variants produce one preferred representation", async () => {
  const calls = [];
  const files = await readClipboardMedia({ read: async () => [
    { types: ["image/webp", "image/png", "image/jpeg"], getType: async type => { calls.push(type); return new Blob(["image"], { type }); } },
    { types: ["video/quicktime"], getType: async type => { calls.push(type); return new Blob(["video"], { type }); } },
  ] });
  assert.deepEqual(calls, ["image/png", "video/quicktime"]); assert.equal(files.length, 2); assert.match(files[1].name, /\.mov$/);
});
test("unavailable video bytes never silently fall back to its thumbnail", async () => {
  const calls = [];
  await assert.rejects(() => readClipboardMedia({ read: async () => [{ types: ["video/mp4", "image/png"], getType: async type => { calls.push(type); throw Error("not exposed"); } }] }), /视频原文件.*Ctrl\+V/);
  assert.deepEqual(calls, ["video/mp4"]);
});
test("empty, text-only, unsupported or denied clipboard provides an actionable fallback", async () => {
  await assert.rejects(() => readClipboardMedia({}), /Ctrl\+V.*拖/);
  await assert.rejects(() => readClipboardMedia({ read: async () => { throw new DOMException("denied", "NotAllowedError"); } }), /允许.*Ctrl\+V/);
  await assert.rejects(() => readClipboardMedia({ read: async () => [] }), /部分浏览器.*视频.*Ctrl\+V/);
  await assert.rejects(() => readClipboardMedia({ read: async () => [{ types: ["text/plain", "text/html", "text/uri-list"], getType: () => { throw Error("must not read non-media"); } }] }), /没有可读取/);
});
test("empty binary and a thumbnail mislabeled as video are rejected", async () => {
  await assert.rejects(() => readClipboardMedia({ read: async () => [{ types: ["image/png"], getType: async () => new Blob([]) }] }), /文件为空/);
  await assert.rejects(() => readClipboardMedia({ read: async () => [{ types: ["video/mp4"], getType: async () => new Blob(["thumbnail"], { type: "image/png" }) }] }), /对应的媒体原文件/);
});
