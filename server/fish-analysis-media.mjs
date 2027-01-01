import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { imageBufferMatchesMime } from "./media-upload-rules.mjs";
import { checkVideoHeader, sampleVideo } from "./fish-triage-video.mjs";
import { analysisError } from "./fish-analysis-schema.mjs";

const execute = promisify(execFile);
const maxBytes = 7 * 1024 * 1024;
export const ANALYSIS_BODY_LIMIT = 4 * Math.ceil(maxBytes / 3) + 16 * 1024;
const trialClipBytes = 24 * 1024 * 1024;
// A trial can include a sealed conversation and ONE local video. The public
// member endpoint keeps its previous byte and frame limits.
export const TRIAL_BODY_LIMIT = 4 * Math.ceil(trialClipBytes / 3) + 128 * 1024;
const formats = [
  ["image/jpeg", "jpeg_pipe", "mjpeg"], ["image/png", "png_pipe", "png"], ["image/webp", "webp_pipe", "webp"],
];

// The client sends the bytes in the same authenticated request as its quote.
// No media URL, temporary public file, remote fetch, or client-supplied path.
export function decodeMedia(kind, files, { trialDetail = false } = {}) {
  if (!["photo", "video"].includes(kind) || !Array.isArray(files) || !files.length ||
      files.length > (kind === "video" ? 1 : 3)) analysisError(400, "请选择 1 至 3 张照片或 1 段短视频");
  let size = 0;
  const largeClip = trialDetail && kind === "video";
  const limit = largeClip ? trialClipBytes : maxBytes;
  return files.map(value => {
    if (typeof value !== "string" || !value) analysisError(400, "影像格式不正确");
    const tooLarge = () => analysisError(413, largeClip ? "视频不能超过 24 MB" : "影像合计不能超过 7 MB");
    if (value.length > 4 * Math.ceil(limit / 3)) tooLarge();
    const bytes = Buffer.from(value, "base64");
    if ((size += bytes.length) > limit) tooLarge();
    if (bytes.length < 32 || bytes.toString("base64") !== value) analysisError(400, "影像数据不完整");
    if (kind === "video") {
      checkVideoHeader(bytes);
      return { bytes, format: "mov", codecs: ["h264", "hevc"] };
    }
    const match = formats.find(([mime]) => imageBufferMatchesMime(bytes, mime));
    if (!match) analysisError(415, "请使用 JPG、PNG 或 WebP 照片");
    return { bytes, format: match[1], codecs: [match[2]] };
  });
}

// Force the demuxer before decoding. A playlist disguised as an image must not
// open other files or a network connection. Never forward EXIF or an audio track.
export async function extractFrames(files, { ffmpegPath = "ffmpeg", ffprobePath = "ffprobe",
  trialDetail = false, atlasThumbnail = false, timeline, nearby, signal } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "marine-observation-"));
  const options = { timeout: 12000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, signal };
  const frames = [];
  try {
    for (const [i, { bytes, uploadPath, format, codecs }] of files.entries()) {
      const path = trialDetail && uploadPath || join(dir, "source-" + i);
      if (!trialDetail || !uploadPath) await writeFile(path, bytes, { mode: 0o600 });
      const clip = format === "mov";
      const input = ["-v", "error", "-max_alloc", "100000000", "-protocol_whitelist", "file",
        "-f", format, ...(clip ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", path];
      const { stdout } = await execute(ffprobePath, [...input, "-show_entries",
        "stream=codec_type,codec_name,width,height,duration,nb_frames:format=duration", "-of", "json"], options);
      const info = JSON.parse(stdout);
      const video = info.streams.filter(row => row.codec_type === "video");
      const stream = video[0];
      if (video.length !== 1 || !codecs.includes(stream.codec_name) ||
          (!clip && info.streams.length !== 1) || info.streams.length > 8) analysisError(415, "影像编码不支持，请重新拍摄");
      const { width, height } = stream;
      if (![width, height].every(n => Number.isInteger(n) && n >= 96 && n <= 9000) ||
          width * height > (clip ? 9000000 : 26000000)) analysisError(400, "画面尺寸不合适，请重新选择或压缩");
      const duration = Number(stream.duration || info.format.duration);
      const maxDuration = trialDetail ? 180.1 : 15.1;
      if (clip && (!(duration >= 1 && duration <= maxDuration) || Number(info.format.duration) > maxDuration ||
          Number(stream.nb_frames) > (trialDetail ? 12000 : 1200))) {
        analysisError(400, trialDetail ? "请使用 1 秒至 3 分钟的视频，最长 12000 帧" : "请使用 1 至 15 秒的短视频");
      }
      if (clip && trialDetail && duration > 5) {
        return await sampleVideo({ ffmpegPath, dir, input, duration, timeline, nearby, signal });
      }
      // Select real frames from the beginning to near the end. Preserve the
      // presentation time in milliseconds instead of pretending a fixed FPS
      // or duplicating scarce frames in variable-frame-rate phone videos.
      const timed = clip && trialDetail;
      const render = (edge, quality = 3) => {
        const filter = (timed ? `setpts=PTS-STARTPTS,select='gte(t,selected_n*${(duration * 0.95 / 7).toFixed(6)})',settb=1/1000,` :
          clip ? `setpts=PTS-STARTPTS,fps=5/${duration.toFixed(5)},` : "") +
          `scale='min(${edge},iw)':'min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuvj420p`;
        return execute(ffmpegPath, ["-nostdin", "-xerror", "-threads", "1", "-filter_threads", "1", ...input,
          "-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
          "-vf", filter, ...(timed ? ["-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-frame_pts", "1"] : []),
          "-frames:v", timed ? "8" : clip ? "5" : "1", "-threads", "1", "-q:v", String(quality), "-y", join(dir, `frame-${i}-%06d.jpg`)],
        timed ? { ...options, timeout: 25000 } : options);
      };
      const detailed = !clip && trialDetail && Math.max(width, height) > 1024;
      if (atlasThumbnail && !clip) await render(400, 5);
      else await render(detailed ? 1536 : 1024);
      const names = (await readdir(dir)).filter(name => name.startsWith(`frame-${i}-`)).sort();
      if (names.length < (clip ? 3 : 1)) analysisError(400, "没有提取到足够的清晰画面，请换一段影像");
      if (timed) {
        // Both readers receive the same frames. For unusually noisy clips
        // reduce JPEG weight instead of dropping a time point.
        const sizes = await Promise.all(names.map(name => stat(join(dir, name))));
        if (sizes.reduce((sum, f) => sum + f.size, 0) > 2 * 1024 * 1024) await render(832, 5);
      }
      for (const name of names) {
        let jpeg = await readFile(join(dir, name));
        if (detailed && jpeg.length > 1024 * 1024) {
          await render(1024);
          jpeg = await readFile(join(dir, name));
        }
        if (!jpeg.length || jpeg.length > 1024 * 1024) analysisError(400, "画面过大，请缩小后重试");
        if (timed) {
          const ms = Number(name.slice(`frame-${i}-`.length, -4));
          if (!Number.isInteger(ms) || ms < 0 || ms > 15100 || (timeline?.length && ms <= timeline.at(-1))) {
            analysisError(400, "视频时间信息有误，请重新导出视频");
          }
          timeline?.push(ms);
        }
        frames.push(jpeg.toString("base64"));
      }
    }
    return frames;
  } catch (error) {
    if (error.statusCode) throw error;
    if (error.code === "ENOENT") analysisError(503, "影像处理暂不可用");
    analysisError(400, "影像无法解码，请换一张照片或一段短视频");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
