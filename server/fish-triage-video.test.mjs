import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { chooseAnchors, readVideoUpload, videoBytes } from "./fish-triage-video.mjs";
import { decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { triageInput } from "./fish-triage-trial.mjs";

const meta = { consent: true, message: "这条鱼怎么了？", kind: "video" };
const envelope = (value = meta) => {
  const body = Buffer.from(JSON.stringify(value));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, body]);
};
const parse = (chunks, size, signal = new AbortController().signal) => {
  const req = Readable.from(chunks);
  req.headers = size === undefined ? {} : { "content-length": String(size) };
  return readVideoUpload(req, signal, data => triageInput(data, true));
};
const status = code => e => e.analysisFailure && e.statusCode === code;
const head = Buffer.alloc(38);
head.write("ftypisom", 4);

test("video transport bounds and validates a split header, consent, size, format and continuation before decoding", async () => {
  const full = Buffer.concat([envelope(), head]);
  const chunks = Array.from(full, b => Buffer.from([b]));
  const uploaded = await parse(chunks, full.length);
  const path = uploaded.files[0].uploadPath;
  try {
    assert.equal(uploaded.context.symptoms, meta.message);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readFile(path), head);
  } finally { await uploaded.remove(); }
  await assert.rejects(stat(path), e => e.code === "ENOENT");
  await assert.rejects(parse([full], full.length + 2), status(400));
  await assert.rejects(parse([full], videoBytes + 100000), status(413));
  await assert.rejects(parse([full], videoBytes + envelope().length + 1), status(413));
  await assert.rejects(parse([Buffer.alloc(4, 255)]), status(400));
  await assert.rejects(parse([envelope(), Buffer.from("https://invalid.test/anything.m3u8")]), status(415));
  for (const change of [{ consent: false }, { files: [] }, { kind: "photo" }, { timeline: [] },
      { path: "other" }, { continuation: 1 }, { earlierMedia: [] }]) {
    await assert.rejects(parse([envelope({ ...meta, ...change }), head]), status(400));
  }
});

test("aborted or invalid stream leaves no private video file", async t => {
  const home = await mkdtemp(join(tmpdir(), "triage-clean-"));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(home, { recursive: true, force: true });
  });
  const stop = new AbortController();
  async function* broken() {
    yield Buffer.concat([envelope(), head]);
    stop.abort();
    yield Buffer.alloc(100);
  }
  await assert.rejects(parse(broken(), undefined, stop.signal), e => e.name === "AbortError");
  assert.deepEqual(await readdir(home), []);
});

test("time coverage survives a local activity spike and a static scene", () => {
  const rows = Array.from({ length: 240 }, (_, i) => ({ i, ms: i * 250, motion: i === 89 ? 61 : 0, sharp: 10 }));
  for (const live of [true, false]) {
    if (!live) rows[89].motion = 0;
    const picked = chooseAnchors(rows);
    assert.equal(picked.length, 8);
    for (const i of live ? [0, 88, 89, 239] : [0, 239]) assert.ok(picked.includes(rows[i]));
    assert.ok(picked.every((r, i) => !i || (r.i > picked[i - 1].i && r.ms - picked[i - 1].ms < 21000)));
  }
});

test("three-minute footage covers each third with real timestamps; overlong clips and member videos stay bounded", async t => {
  const dir = await mkdtemp(join(tmpdir(), "long-triage-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg", ffprobePath = process.env.FFPROBE_PATH || "ffprobe";
  for (const duration of [180, 181]) {
    const path = join(dir, duration + ".mp4");
    execFileSync(ffmpegPath, ["-nostdin", "-v", "error", "-filter_threads", "1", "-f", "lavfi",
      "-i", "testsrc2=size=160x128:rate=8", "-metadata", "comment=REMOVE_COMMENT", "-t", String(duration),
      "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", path], { timeout: 30000 });
    const movie = await readFile(path);
    assert.ok(movie.includes("REMOVE_COMMENT"));
    const files = decodeMedia("video", [movie.toString("base64")]);
    await assert.rejects(extractFrames(files, { ffmpegPath, ffprobePath }), status(400));
    const upload = await parse([envelope(), movie]);
    try {
      const timeline = [], nearby = [];
      const result = extractFrames(upload.files, { ffmpegPath, ffprobePath, trialDetail: true, timeline, nearby });
      if (duration > 180) { await assert.rejects(result, status(400)); continue; }
      const frames = await result;
      assert.equal(frames.length, 24);
      assert.equal(timeline.length, frames.length);
      assert.equal(timeline[0], 0);
      assert.equal(timeline.at(-1), 179750);
      assert.ok(timeline.every((ms, i) => ms % 125 === 0 && (!i || ms > timeline[i - 1])));
      for (const start of [0, 60000, 120000]) assert.equal(timeline.filter(t => t >= start && t < start + 60000).length, 8);
      assert.equal(nearby.length, 24);
      const used = new Set(timeline);
      for (const [i, n] of nearby.entries()) {
        if (!n) continue;
        assert.ok(!used.has(n.at) && Math.abs(n.at - timeline[i]) <= 650);
        used.add(n.at);
      }
      for (const frame of [...frames, ...nearby.filter(Boolean).map(n => n.frame)]) {
        const jpeg = Buffer.from(frame, "base64");
        assert.equal(jpeg.readUInt16BE(0), 0xffd8);
        assert.ok(!jpeg.includes("REMOVE_COMMENT"));
      }
    } finally { await upload.remove(); }
  }
});
