// Optional, local-only retrieval for a photograph or a single-fish crop. The CPU worker has
// no credentials. It sees one normalized RGB frame, never a URL or a DB row.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = "/run/fishroom-atlas";
const modulePath = fileURLToPath(import.meta.url);
const pixels = 224 * 224;
const size = 384;
export const assets = {
  "ort.wasm.bundle.min.mjs": "9f716d6e3c4280dcced6f0fcb9814c1d7630de83d8177880a2ef445fe48ca913",
  "ort-wasm-simd-threaded.wasm": "be0e129949062ad50290ef94683fac8be5bb6156f709e030b7a5f1661a2f6c17",
  "model_quantized.onnx": "3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917",
};

async function verified(dir, name) {
  const data = await readFile(join(dir, name));
  if (createHash("sha256").update(data).digest("hex") !== assets[name]) throw Error("ATLAS_ASSET_MISMATCH");
  return data;
}

function unit(vector) {
  const n = Math.hypot(...vector);
  if (!Number.isFinite(n) || !n) throw Error("ATLAS_VECTOR_INVALID");
  return Float32Array.from(vector, x => x / n);
}

function run(program, args, bytes, signal) {
  return new Promise((resolve, reject) => {
    const proc = execFile(program, args, {
      env: { PATH: process.env.PATH }, encoding: "buffer", maxBuffer: 180000, signal,
      timeout: 12000, killSignal: "SIGKILL",
    }, (e, stdout) => e ? reject(e) : resolve(stdout));
    proc.stdin.on("error", () => {});
    proc.stdin.end(bytes);
  });
}

export async function decodeRgb(photo, ffmpeg = "ffmpeg", signal) {
  const rgb = await run(ffmpeg, ["-v","error","-max_alloc","100000000","-protocol_whitelist","pipe",
    "-f","jpeg_pipe","-i","pipe:0","-frames:v","1","-an","-vf","scale=224:224:flags=area,format=rgb24",
    "-threads","1","-f","rawvideo","pipe:1"], photo, signal);
  if (rgb.length !== pixels * 3) throw Error("ATLAS_RGB_INVALID");
  return rgb;
}

// Also used by the offline index builder. Pin the interpreter, its WASM and the
// weights before loading any of them. The versioned data volume is read-only.
export async function createEncoder(dir) {
  const bundle = await verified(dir, "ort.wasm.bundle.min.mjs");
  const wasm = await verified(dir, "ort-wasm-simd-threaded.wasm");
  const weights = await verified(dir, "model_quantized.onnx");
  const ort = await import("data:text/javascript;base64," + bundle.toString("base64"));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm;
  const model = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  const mean = [0.485,0.456,0.406], sd = [0.229,0.224,0.225];
  async function embed(rgb, flip) {
    const x = new Float32Array(3 * pixels);
    for (let i = 0; i < pixels; i++) {
      const j = flip ? i + 223 - 2 * (i % 224) : i;
      for (let c = 0; c < 3; c++) x[c*pixels + i] = (rgb[3*j + c] / 255 - mean[c]) / sd[c];
    }
    const tensor = new ort.Tensor("float32",x,[1,3,224,224]);
    const { last_hidden_state: output } = await model.run({ pixel_values: tensor });
    // The class token carries global shape. Averaging patch tokens overweights
    // background similarity (sand, coral, and tank walls).
    const cls = unit(output.data.slice(0,size));
    tensor.dispose();
    output.dispose();
    return cls;
  }
  return {
    async encode(rgb) {
      if (rgb.length !== 3*pixels) throw Error("ATLAS_RGB_INVALID");
      const a = await embed(rgb,false), b = await embed(rgb,true);
      return unit(a.map((v,i) => v + b[i]));
    },
    close: () => model.release(),
  };
}

export function parseVectors(buffer) {
  const width = 32 + size*4;
  if (buffer.length % width || buffer.length > width*5000) throw Error("ATLAS_INDEX_INVALID");
  const index = new Map();
  for (let offset = 0; offset < buffer.length; offset += width) {
    const key = buffer.subarray(offset, offset + 32).toString("hex");
    const vector = new Float32Array(size);
    for (let i = 0; i < size; i++) vector[i] = buffer.readFloatLE(offset+32+4*i);
    index.set(key, unit(vector));
  }
  return index;
}

export function nearest(rows, index, vector) {
  const results = [];
  for (const { key } of rows) {
    const ref = index.get(key);
    if (!ref) continue;
    let score = 0;
    for (let i = 0; i < size; i++) score += ref[i]*vector[i];
    if (score > 0.45) results.push({ key, score });
  }
  return results.sort((a,b) => b.score - a.score).slice(0,6).map(r => r.key);
}

// A short-lived, single-threaded child keeps the runtime and its working set
// out of the management process. Only server code can supply an asset location.
export function localVision(ffmpegPath, dir = directory) {
  let index;
  return {
    async index() {
      return index ??= parseVectors(await readFile(join(dir, "vectors-v1.bin")));
    },
    async encode(frame, signal) {
      const rgb = await decodeRgb(Buffer.from(frame,"base64"), ffmpegPath, signal);
      const result = await run(process.execPath, ["--max-old-space-size=96",modulePath,dir], rgb, signal);
      if (result.length !== size * 4) throw Error("ATLAS_VECTOR_INVALID");
      return new Float32Array(result.buffer.slice(result.byteOffset, result.byteOffset + result.length));
    },
  };
}

export function createPhotoSearch(ffmpegPath) {
  const vision = localVision(ffmpegPath);
  return async (rows, frame, signal) => nearest(rows, await vision.index(), await vision.encode(frame, signal));
}

if (process.argv[1] === modulePath) {
  try {
    const chunks = [];
    let n = 0;
    for await (const data of process.stdin) {
      if ((n+=data.length) > 3*pixels) throw Error();
      chunks.push(data);
    }
    const encoder = await createEncoder(process.argv[2] || directory);
    const vector = await encoder.encode(Buffer.concat(chunks));
    await encoder.close();
    process.stdout.write(Buffer.from(vector.buffer));
  } catch { process.exitCode = 1; }
}
