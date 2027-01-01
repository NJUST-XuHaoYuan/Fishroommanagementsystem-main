import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { createFishVision } from "./fish-vision.mjs";

const bin = process.env.FFMPEG_PATH || "ffmpeg";
const probe = process.env.FFPROBE_PATH || "ffprobe";
const encode = args => execFileSync(bin, ["-nostdin", "-v", "error", "-filter_threads", "1",
  "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=10", "-threads", "1", ...args],
{ timeout: 15000, maxBuffer: 512 * 1024 });
const frames = files => extractFrames(files, { ffmpegPath: bin, ffprobePath: probe });
const check = data => {
  const jpeg = Buffer.from(data, "base64");
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
  assert.ok(!jpeg.includes("LOCAL_FIXTURE"));
};

test("JPEG, PNG and WebP in one request become three still JPEG images, without remote URLs", async () => {
  const encoded = ["mjpeg", "png"].map(codec =>
    encode(["-frames:v", "1", "-c:v", codec, "-f", "image2pipe", "pipe:1"]).toString("base64"));
  // 192x128 solid blue, created with libwebp. A local FFmpeg may only have the decoder.
  encoded.push("UklGRiIAAABXRUJQVlA4TBUAAAAvv8AfAAcQ0f/+BwAU6f9/ieh/6j8A");
  const stills = await frames(decodeMedia("photo", encoded));
  assert.equal(stills.length, 3);
  stills.forEach(check);
});

test("MP4 AVC and QuickTime HEVC are sampled in sequence without metadata or audio, excessive duration rejected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vision-clip-test-"));
  try {
    for (const [name, video, duration] of [
      ["example.mp4", ["-c:v", "libx264"], 3],
      ["phone.mov", ["-c:v", "libx265", "-x265-params", "pools=none:frame-threads=1:log-level=error", "-tag:v", "hvc1"], 3],
      ["long.mp4", ["-c:v", "libx264"], 16],
    ]) {
      const path = join(dir, name);
      encode(["-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-metadata", "comment=LOCAL_FIXTURE",
        "-threads:v", "1", "-t", String(duration), ...video, "-preset", "ultrafast", "-c:a", "aac", path]);
      const input = await readFile(path);
      assert.ok(input.includes("LOCAL_FIXTURE"));
      const selected = decodeMedia("video", [input.toString("base64")]);
      if (duration > 15) {
        await assert.rejects(frames(selected), error => error.statusCode === 400);
        const timeline = [], nearby = [];
        const longer = await extractFrames(selected, { trialDetail: true, ffmpegPath: bin, ffprobePath: probe, timeline, nearby });
        assert.equal(longer.length, 8);
        assert.ok(timeline.at(-1) > 15000);
        assert.ok(nearby.some(n => n && !timeline.includes(n.at)));
        longer.forEach(check);
      } else {
        const shots = await frames(selected);
        assert.equal(shots.length, 5);
        assert.equal(new Set(shots).size, 5);
        shots.forEach(check);
        const timeline = [];
        const dialogue = await extractFrames(selected, { trialDetail: true, ffmpegPath: bin, ffprobePath: probe, timeline });
        assert.equal(dialogue.length, 8);
        assert.equal(new Set(dialogue).size, 8);
        assert.equal(timeline.length, dialogue.length);
        assert.equal(timeline[0], 0);
        assert.ok(timeline.every((ms, i) => ms % 100 === 0 && (!i || ms > timeline[i - 1])));
        assert.ok(timeline.at(-1) >= 2800 && timeline.at(-1) < 3000);
        dialogue.forEach(check);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("corrupt media fails without exposing temp paths or leaving new source files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vision-validation-test-"));
  const previous = process.env.TMPDIR;
  try {
    process.env.TMPDIR = dir;
    const files = [{ bytes: Buffer.alloc(100), format: "jpeg_pipe", codecs: ["mjpeg"] }];
    await assert.rejects(frames(files), e => e.statusCode === 400 && !e.message.includes("marine-observation-"));
    assert.deepEqual(await readdir(dir), []);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test("connection check never accepts an answer that did not recognize both colors", async () => {
  let attempted = false;
  const testVision = createFishVision({ ffmpegPath: bin, fetchImpl: async (_url, request) => {
    attempted = true;
    const parts = JSON.parse(request.body).messages[1].content;
    assert.equal(parts.length, 2);
    assert.match(parts[1].image_url.url, /^data:image\/jpeg;base64,\/9j/);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"left":"red","right":"red"}' } }] });
  } });
  await assert.rejects(testVision.probe("test"), /测试图识别不正确/);
  assert.equal(attempted, true);
});
