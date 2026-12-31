// Preloaded only in the isolated HTTP test. The child cannot send traffic to
// DeepSeek, even if a regression changes the endpoint or adds an extra request.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(new URL(process.env.DATABASE_URL).hostname, "127.0.0.1");
const json = object => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(object) } }] });
globalThis.fetch = async (url, config) => {
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.equal(config.redirect, "error");
  assert.doesNotMatch(config.body, /PRIVATE_|mfs_|tokenHash|bindingKey|customerId|apiKey|pricing-admin/);
  if (config.headers.Authorization.endsWith("rejected")) return new Response("PRIVATE_API_ERROR", { status: 401 });
  const body = JSON.parse(config.body);
  assert.equal(body.model, "deepseek-flash");
  const [description, ...parts] = body.messages[1].content;
  const frames = parts.map(part => {
    assert.match(part.image_url.url, /^data:image\/jpeg;base64,\/9j/);
    return part.image_url.url.split(",")[1];
  });
  if (body.max_tokens === 100) {
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-pix_fmt", "rgb24",
      "-f", "rawvideo", "-frames:v", "1", "pipe:1"], { input: Buffer.from(frames[0], "base64") });
    const color = (r, g, b) => r > 165 && g > 165 ? "yellow" : r > 160 ? "red" : b > 165 ? "blue" : "green";
    const sample = x => color(...rgb.subarray(3 * x, 3 * x + 3));
    return json({ left: sample(80), right: sample(240) });
  }
  const { symptoms, kind } = JSON.parse(description.text);
  if (kind === "video") assert.equal(new Set(frames).size, 5);
  if (symptoms.includes("等待")) await wait(900);
  if (symptoms.includes("模糊")) return json({ status: "insufficient", reason: "retake" });
  if (symptoms.includes("故障")) return new Response("PRIVATE_UPSTREAM", { status: 503 });
  if (symptoms.includes("空白")) return json({});
  return json({ status: "ok", urgent: false, observations: ["尾鳍边缘有缺口"],
    possibilities: [{ cause: "可能存在外伤", basis: "边缘局部缺损，原因待核实" }],
    priority: "缺损仅在鳍缘，先排查是否持续受伤。", care: ["injury", "water"], checks: ["同缸有追咬吗？"] });
};
