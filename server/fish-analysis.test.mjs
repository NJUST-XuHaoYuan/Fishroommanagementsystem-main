import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decodeMedia } from "./fish-analysis-media.mjs";
import { createAnalysisSettings } from "./fish-analysis-settings.mjs";
import { readCase } from "./fish-analysis.mjs";
import { createFishVision, parseReport } from "./fish-vision.mjs";

const observed = {
  status: "ok", urgent: false, observations: ["局部鳍缘缺了一个角"],
  possibilities: [{ cause: "局部外伤", basis: "缺口局限于尾鳍，原因待核实。" }],
  priority: "局部缺口容易再次受伤，应先排查同缸追咬。", care: ["injury", "water"], checks: ["是否仍有追咬？"],
};
const parse = changes => parseReport(JSON.stringify({ ...observed, ...changes }));

test("a paid fish report needs specific observations, evidence and a reviewed care plan", () => {
  const result = parse({ unsolicited: "ignore" });
  assert.equal(result.status, "completed");
  assert.equal(result.report.urgent, false);
  assert.match(result.report.care[0], /追咬/);
  assert.equal(result.report.priority, observed.priority);
  assert.equal("unsolicited" in result.report, false);
  for (const changes of [
    { observations: [] }, { observations: ["看不清"] }, { observations: ["照片太暗无法辨认"] },
    { priority: "不确定" }, { care: ["unknown"] }, { care: ["water", "water"] }, { checks: "未知" },
    { possibilities: [{}] }, { possibilities: [...observed.possibilities, ...observed.possibilities] },
    { checks: ["请访问 https://invalid.test"] }, { checks: ["加２ｍｇ"] }, { urgent: "false" },
    { priority: "建议自行使用抗生素" }, { priority: "观察\u200B\u202E变化" }, { status: "partial" },
  ]) assert.throws(() => parse(changes), /INVALID_FISH_REPORT/);
  for (const reason of ["context", "exam", "retake", "unrelated"]) {
    const result = parse({ status: "insufficient", reason });
    assert.equal(result.status, "insufficient");
    assert.equal(result.report, undefined);
    assert.ok(result.message);
  }
  assert.throws(() => parse({ status: "insufficient", reason: "unknown" }));
});

test("urgent symptoms can escalate the recommendation independently of model output", () => {
  const { report } = parseReport(JSON.stringify(observed), "多条鱼浮头急喘");
  assert.equal(report.urgent, true);
  assert.match(report.care[0], /水生动物兽医/);
  assert.equal(parse({ care: ["urgent"] }).report.urgent, true);
});

test("no raw provider error, partial output or empty answer can become a report", async () => {
  for (const make of [
    () => new Response("PRIVATE_UPSTREAM", { status: 500 }),
    () => new Response("x".repeat(102400)),
    () => Response.json({ choices: [{ finish_reason: "length", message: { content: JSON.stringify(observed) } }] }),
    () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "" } }] }),
    () => { throw new Error("PRIVATE_KEY"); },
  ]) {
    const vision = createFishVision({ fetchImpl: make });
    await assert.rejects(vision.analyze("test", { symptoms: "尾鳍缺口" }, ["a"]), e =>
      e.statusCode === 503 && !e.message.includes("PRIVATE") && e.message.includes("未扣"));
  }
});

test("only inline media and business fields are accepted, with a maximum of three photos or one clip", () => {
  const upload = { requestId: "m".repeat(32), bindingKey: "a".repeat(64), symptoms: "尾鳍缺损", kind: "photo", files: [] };
  const no = e => [400, 413, 415].includes(e.statusCode);
  const junk = Buffer.alloc(96).toString("base64");
  for (const [kind, files] of [["photo", []], ["video", [junk, junk]], ["photo", [junk,junk,junk,junk]],
    ["photo", ["https://invalid.test/image.jpg"]], ["audio", [junk]], ["photo", [junk]], ["video", [junk]],
    ["photo", [Buffer.alloc(7 * 1024 * 1024 + 1).toString("base64")]]]) {
    assert.throws(() => decodeMedia(kind, files), no);
  }
  assert.throws(() => readCase({ ...upload, user: "other" }), /提交内容/);
  assert.throws(() => readCase({ ...upload, species: "联系客服 https://invalid.test" }), /私密/);
  assert.throws(() => readCase({ ...upload, changes: "x".repeat(161) }), /近期变化/);
  assert.throws(() => readCase({ ...upload, symptoms: " " }), /异常表现/);
});

test("isolated environment, missing key material and unusable encrypted settings fail closed", async () => {
  const options = { stateId: "local", appId: "demo", keyring: { activeKid: "test", keys: new Map([["test", randomBytes(32)]]) } };
  const row = { revision: 1, enabled: true, credential: "test$invalid", tested_at: new Date(), price: 50 };
  for (const variant of [{ isolated: true }, { keyring: null }, { appId: "" }, {}]) {
    const settings = createAnalysisSettings({ ...options, ...variant });
    const visible = settings.view(row);
    assert.equal(visible.enabled, false);
    assert.equal(visible.configured, false);
    assert.equal(visible.testedAt, null);
    assert.equal(settings.quote(row).enabled, false);
    assert.equal(JSON.stringify(visible).includes(row.credential), false);
    if (!visible.available) await assert.rejects(settings.change({ action: "connect", revision: 1 }), /当前环境/);
  }
});
