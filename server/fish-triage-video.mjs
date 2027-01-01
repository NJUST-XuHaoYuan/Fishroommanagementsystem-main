// Admin-only video transport and sampling. No public file, filename supplied
// by the caller, retry queue or transcribed soundtrack.
import { execFile } from "node:child_process";
import { mkdtemp, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { analysisError as fail } from "./fish-analysis-schema.mjs";

const execute = promisify(execFile);
export const videoBytes = 300 * 1024 * 1024;
const headerBytes = 96 * 1024;
const tooLarge = () => fail(413, "视频超过 300 MB，请压缩后再试");
const invalid = () => fail(400, "视频上传不完整，请重新选择文件");

export function checkVideoHeader(bytes) {
  if (bytes.length < 32 || bytes.toString("latin1", 4, 8) !== "ftyp" ||
      !/^(isom|iso[2-9]|mp4[12]|qt  |avc1|M4V )$/.test(bytes.toString("latin1", 8, 12))) {
    fail(415, "请使用 MP4 或 MOV 视频");
  }
}

// One same-origin POST: uint32 BE, UTF-8 envelope, original MP4/MOV.
// Consume the bounded envelope first, including a session-bound continuation.
// Never allocate a buffer proportional to the length declared by the caller.
export async function readVideoUpload(req, signal, validate) {
  const value = req.headers["content-length"];
  const size = Number(value);
  if (value != null && (!Number.isSafeInteger(size) || size < 38)) invalid();
  if (size > videoBytes + headerBytes + 4) tooLarge();
  const prefix = Buffer.alloc(headerBytes + 4);
  const start = Buffer.alloc(32);
  let have = 0, end = 4, context, dir, handle, length = 0;
  const remove = async () => { if (dir) await rm(dir, { force: true, recursive: true }); };
  try {
    const body = req.iterator ? req.iterator({ destroyOnReturn: false }) : req;
    for await (let chunk of body) {
      signal.throwIfAborted();
      while (!context && chunk.length) {
        const count = Math.min(end - have, chunk.length);
        chunk.copy(prefix, have, 0, count);
        chunk = chunk.subarray(count);
        have += count;
        if (have !== end) continue;
        if (end === 4) {
          end = 4 + prefix.readUInt32BE(0);
          if (end > prefix.length || end < 6) invalid();
          if (size - end > videoBytes) tooLarge();
          continue;
        }
        let meta;
        try { meta = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(prefix.subarray(4, end))); }
        catch { invalid(); }
        context = validate(meta);
        if (!context) invalid();
      }
      if (!chunk.length) continue;
      if (length + chunk.length > videoBytes) tooLarge();
      if (length < start.length) {
        const count = Math.min(start.length - length, chunk.length);
        chunk.copy(start, length, 0, count);
        length += count;
        chunk = chunk.subarray(count);
        if (length < start.length) continue;
        checkVideoHeader(start);
        dir = await mkdtemp(join(tmpdir(), "marine-upload-"));
        handle = await open(join(dir, "clip"), "wx", 0o600);
        await handle.writeFile(start);
      }
      if (chunk.length) {
        await handle.writeFile(chunk);
        length += chunk.length;
      }
    }
    signal.throwIfAborted();
    if (!handle || (value != null && size !== end + length)) invalid();
    await handle.close();
    return { ...context, files: [{ uploadPath: join(dir, "clip"), format: "mov", codecs: ["h264", "hevc"] }], remove };
  } catch (error) {
    await handle?.close().catch(() => {});
    await remove();
    throw error;
  }
}

// A very small luma stream is used for ranking only. Measure the strongest
// local change relative to the rest of the frame. A global brightness jump
// or a moving camera is not, by itself, evidence of abnormal fish behaviour.
const width = 96, height = 54, pixels = width * height;
function score(gray, times) {
  return times.map((ms, i) => {
    const offset = i * pixels;
    const cells = new Uint32Array(48);
    let edges = 0, total = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pos = offset + y * width + x;
        if (x) edges += Math.abs(gray[pos] - gray[pos - 1]);
        if (y) edges += Math.abs(gray[pos] - gray[pos - width]);
        if (!i) continue;
        const change = Math.abs(gray[pos] - gray[pos - pixels]);
        cells[Math.floor(y / 9) * 8 + Math.floor(x / 12)] += change;
        total += change;
      }
    }
    const mean = total / pixels;
    cells.sort();
    const motion = Math.max(0, (cells[47] + cells[46]) / 216 - mean) / (1 + mean / 22);
    return { i, ms, motion, sharp: Math.min(48, edges / pixels) };
  });
}

// Reserve the edges, a before/after pair for the most local movement and
// well-spaced, legible frames across each minute (even in a still scene).
export function chooseAnchors(rows, count = 8) {
  if (rows.length <= count) return rows;
  const selected = new Set([rows[0], rows.at(-1)]);
  const peak = rows.reduce((best, row) => row.motion > best.motion ? row : best);
  const p = rows.indexOf(peak);
  if (p > 0 && peak.motion >= 5) {
    selected.add(rows[p - 1]);
    selected.add(peak);
  }
  while (selected.size < count) {
    let best, weight = -1;
    for (const row of rows) {
      if (selected.has(row)) continue;
      let distance = Infinity;
      for (const other of selected) distance = Math.min(distance, Math.abs(other.ms - row.ms));
      const score = distance * (1 + row.sharp / 90 + Math.min(1, row.motion / 40) * 0.45);
      if (score > weight) { weight = score; best = row; }
    }
    selected.add(best);
  }
  return [...selected].sort((a, b) => a.ms - b.ms);
}

// A single decode produces bounded candidates at up to four instants per
// second. JPEG names use real presentation timestamps, also for VFR phones.
// Only anchors and at most one neighbouring image per anchor enter the
// private analysis process. It chooses which neighbours warrant review.
export async function sampleVideo({ ffmpegPath, dir, input, duration, timeline, nearby, signal }) {
  const previews = join(dir, "preview.gray");
  const filter = "[0:v:0]setpts=PTS-STARTPTS,select='gte(t,selected_n*0.25)',settb=1/1000," +
    "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2," +
    "format=yuvj420p,split[shots][small];[small]scale=96:54,format=gray[preview]";
  const output = label => ["-map", label, "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
    "-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-frames:v", "722", "-threads", "1"];
  try {
    await execute(ffmpegPath, ["-nostdin", "-xerror", "-threads", "1", "-filter_complex_threads", "1", ...input,
      "-filter_complex", filter, ...output("[shots]"), "-frame_pts", "1", "-q:v", "5", "-y", join(dir, "candidate-%06d.jpg"),
      ...output("[preview]"), "-pix_fmt", "gray", "-f", "rawvideo", previews],
    { timeout: 175000, signal, killSignal: "SIGKILL", maxBuffer: 128 * 1024 });
  } catch (e) {
    if (e.killed && !signal?.aborted) fail(400, "视频解码用时过长，请降低分辨率后重试");
    throw e;
  }
  const names = (await readdir(dir)).filter(n => /^candidate-\d{6}\.jpg$/.test(n)).sort();
  const times = names.map(n => Number(n.slice(10, -4)));
  const gray = await readFile(previews);
  if (times.length < 3 || times.length > 721 || gray.length !== times.length * pixels ||
      times.at(-1) > 180100 || times.at(-1) < duration * 1000 - 1750 ||
      times.at(-1) > duration * 1000 + 250) fail(400, "视频时间信息不完整，请重新导出");
  const rows = score(gray, times);
  const groups = Math.min(3, Math.ceil((duration - 0.1) / 60));
  const anchors = [];
  for (let i = 0; i < groups; i++) {
    const group = rows.filter(row => Math.min(groups - 1, Math.floor(row.ms * groups / (duration * 1000))) === i);
    if (group.length < (groups > 1 ? 8 : 3)) fail(400, "视频时间点不足，请检查是否有长时间卡帧");
    anchors.push(...chooseAnchors(group));
  }
  const used = new Set(anchors.map(row => row.i));
  let bytes = 0;
  const jpeg = async index => {
    signal?.throwIfAborted();
    const path = join(dir, names[index]);
    const { size } = await stat(path);
    if (!size || size > 1024 * 1024) fail(400, "视频画面过大，请压缩后重试");
    bytes += size;
    return (await readFile(path)).toString("base64");
  };
  const frames = [];
  for (const row of anchors) {
    timeline?.push(row.ms);
    frames.push(await jpeg(row.i));
  }
  if (bytes > 8 * 1024 * 1024) fail(400, "视频细节过多，请降低分辨率后重试");
  if (nearby && duration > 15.1) {
    for (const { i, ms } of anchors) {
      const j = [i + 1, i - 1, i + 2, i - 2].find(k =>
        rows[k] && !used.has(k) && Math.abs(rows[k].ms - ms) <= 650);
      if (j == null || bytes > 7 * 1024 * 1024) { nearby.push(null); continue; }
      used.add(j);
      nearby.push({ at: times[j], frame: await jpeg(j) });
    }
  }
  return frames;
}
