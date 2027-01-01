// Isolated per-site process. This has no management credentials, shared
// database, upload tree, shell tools, user-selectable URL or public listener.
import { createServer, request } from "node:http";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { analyzeTriage, triageVersion } from "./fish-triage-skill.mjs";
import { validReview } from "./fish-identification.mjs";

const socketPath = "/run/fishroom-triage/triage.sock";
const keyPath = "/run/triage-credential";
// Private socket only. The transcode stage caps bytes for anchors *and*
// candidate neighbours together. The original video never crosses here.
const maxBody = 12 * 1024 * 1024;
// The second pass can add 36 stripped JPEGs of at most 48 KiB, plus indices.
const reviewBody = maxBody + 36 * 65536 + 12 * 131072 + 128 * 1024;
const jpeg = frame => typeof frame === "string" && frame.length <= 1398104 &&
  frame.startsWith("/9j/") && /^[a-zA-Z0-9+/]+=*$/.test(frame);
function validInput({ context, frames, dialogue }) {
  if (!context || typeof context !== "object" || Array.isArray(context) ||
      !Array.isArray(frames) || frames.length > 24 || !frames.every(jpeg)) return false;
  const limits = { species: 36, symptoms: dialogue ? 1200 : 800, water: 240, changes: 240 };
  if (Object.keys(context).length !== 4 || !Object.entries(limits).every(([name, size]) =>
    typeof context[name] === "string" && context[name].length <= size)) return false;
  if (!dialogue) return frames.length > 0 && frames.length <= 3 && context.symptoms.trim().length >= 2;
  const { kind, turns, timeline, nearby } = dialogue;
  if (Object.keys(dialogue).length !== (kind === "video" && Array.isArray(nearby) ? 4 : 3) || !Array.isArray(turns) || turns.length > 12 ||
      Buffer.byteLength(JSON.stringify(turns)) > 64000 || !Array.isArray(timeline)) return false;
  if (kind === "video") {
    if (frames.length < 3 || frames.length > 8 && frames.length % 8 !== 0 ||
        timeline.length !== frames.length || !timeline.every((ms, i) =>
          Number.isInteger(ms) && ms >= 0 && ms <= 180100 && (!i || ms > timeline[i - 1]))) return false;
    if (nearby === undefined) return true;
    const used = new Set(timeline);
    return Array.isArray(nearby) && nearby.length === frames.length && nearby.every((point, i) => {
      if (point === null) return true;
      if (!point || !Number.isInteger(point.at) || point.at < 0 || point.at > 180100 ||
          Math.abs(point.at - timeline[i]) > 650 || used.has(point.at) ||
          Object.keys(point).length !== 2 || !jpeg(point.frame)) return false;
      used.add(point.at);
      return true;
    });
  }
  if (timeline.length) return false;
  return kind === "text" ? !frames.length && Boolean(context.symptoms.trim()) :
    kind === "photo" && frames.length > 0 && frames.length <= 3;
}

export function createTriageService({ getKey, analyze = analyzeTriage }) {
  let running = false;
  return createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (req, res) => {
    const reply = (status, data = {}) => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    if (req.method === "GET" && req.url === "/ready") {
      try { return getKey() ? reply(200, { version: triageVersion }) : reply(503); }
      catch { return reply(503); }
    }
    if (req.method !== "POST" || req.url !== "/triage" || req.headers["content-type"] !== "application/json") return reply(404);
    if (running) return reply(429);
    if (!(Number(req.headers["content-length"]) <= reviewBody)) return reply(413);
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    running = true;
    try {
      const parts = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > reviewBody) return reply(413);
        parts.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(parts).toString("utf8"));
      const identify = input?.mode === "identify";
      const reviewing = identify && Object.hasOwn(input,"review");
      if (!reviewing && size > maxBody) return reply(413);
      if (!input || Object.keys(input).length !== (reviewing ? 5 : identify ? 4 : input.dialogue ? 3 : 2) ||
          !validInput(input) || (identify && (!input.dialogue ||
            (input.dialogue.kind === "text" && !input.dialogue.turns.length)))) return reply(400);
      if (reviewing && (input.dialogue.kind === "text" || !validReview(input))) return reply(400);
      const report = await analyze(input, getKey(), controller.signal);
      reply(200, { report });
    } catch {
      reply(503);
    } finally {
      running = false;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "health") {
    const req = request({ socketPath, path: "/ready", signal: AbortSignal.timeout(3000) }, res => {
      res.resume();
      process.exitCode = res.statusCode === 200 ? 0 : 1;
    });
    req.on("error", () => { process.exitCode = 1; });
    req.end();
  } else {
    process.umask(0o077);
    const getKey = () => {
      const key = readFileSync(keyPath, "utf8").trim();
      if (!/^[A-Za-z0-9._-]{16,256}$/.test(key)) throw Error("TRIAGE_CREDENTIAL_UNAVAILABLE");
      return key;
    };
    getKey();
    const stale = lstatSync(socketPath, { throwIfNoEntry: false });
    if (stale) {
      if (!stale.isSocket() || stale.uid !== process.getuid()) throw Error("UNEXPECTED_TRIAGE_PATH");
      unlinkSync(socketPath);
    }
    const server = createTriageService({ getKey });
    server.listen(socketPath, () => console.log("Triage ready", triageVersion));
    for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => server.close());
  }
}
