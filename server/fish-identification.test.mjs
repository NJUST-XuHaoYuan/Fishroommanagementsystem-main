import test from "node:test";
import assert from "node:assert/strict";
import { analyzeTriage } from "./fish-triage-skill.mjs";
import { identificationVersion } from "./fish-identification.mjs";
import { triageInput } from "./fish-triage-trial.mjs";

const observation = { position: "左上方", candidate: "青魔", features: "胸鳍基部被遮挡", frames: [1] };
const view = { quality: "limited", observations: [observation] };
const item = { position: "左上", name: "青魔类", scientific: "Chromis viridis", confidence: "待确认",
  comparison: "需看胸鳍腋部", refs: [1] };
const answer = { answer: "只能认到青魔类。", fish: [item], followUp: "请补胸鳍打开时的画面。" };
const frame = n => "/9j/PRIVATE" + n;
async function identify({ kind = "photo", turns = [], timeline = [], nearby, outputs, calls = [], photos = 1 }) {
  const input = { mode: "identify", context: { symptoms: "商家说是普通青魔", species: "", water: "", changes: "" },
    frames: kind === "text" ? [] : timeline.length ? timeline.map(frame) : Array.from({ length: photos }, (_, i) => frame(i+1)),
    dialogue: { kind, turns, timeline, nearby } };
  return analyzeTriage(input, "fixture", new AbortController().signal, async (url, opts) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    const [system, user] = JSON.parse(opts.body).messages;
    calls.push([system.content, user.content]);
    const content = JSON.stringify(outputs.shift());
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  });
}

test("reads images independently, keeps ambiguous aliases and derives evidence from the first pass", async () => {
  const calls = [];
  const report = await identify({ outputs: [view, { ...answer, fish: [{ ...item, at: [8765], evidence: "无黑斑" }] }], calls });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(calls[0]), /商家|普通青魔/);
  assert.equal(calls[0][1][0].image_url.url, "data:image/jpeg;base64," + frame(1));
  const data = JSON.parse(calls[1][1]);
  assert.equal(data.question, "商家说是普通青魔");
  assert.deepEqual(data.names.map(pair => pair[0]), ["Chromis atripectoralis", "Chromis viridis"]);
  assert.doesNotMatch(calls[1][1], /PRIVATE/);
  assert.equal(report.version, identificationVersion);
  assert.equal(report.fish[0].scientific, "");
  assert.equal(report.fish[0].evidence, observation.features);
  assert.deepEqual(report.fish[0].at, []);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|无黑斑|possibilities/);
  const both = await identify({ photos: 2, outputs: [
    { ...view, observations: [observation, { ...observation, frames: [2] }] },
    { ...answer, fish: [{ ...item, position: "图2" }, { ...item, position: "图1", refs: [2] }] },
  ] });
  assert.deepEqual(both.fish.map(f => f.position), ["图1 左上方", "图2 左上方"]);
});

test("maps window and neighbour indices to actual video times only", async () => {
  const timeline = Array.from({ length: 24 }, (_, i) => i * 7200);
  const nearby = timeline.map(n => ({ at: n + 300, frame: frame(n+300) }));
  const scans = [view, { ...view, observations: [{ ...observation, frames: [4] }] }, view];
  const calls = [];
  const report = await identify({ kind: "video", timeline, nearby, calls, outputs: [...scans,
    { ...answer, fish: [{ ...item, confidence: "明确", refs: [1,2,3], at: [100] }] }] });
  assert.deepEqual(calls.slice(0, 3).map(c => c[1].length), [10,10,10]);
  assert.deepEqual(report.fish[0].at, [0, timeline[10]+300, timeline[16]]);
  assert.equal(report.fish[0].confidence, "倾向");
});

test("rejects injected mode, missing media, invented frame numbers, references and private links", async () => {
  const body = { mode: "identify", message: "这是什么", kind: "text", consent: true };
  for (const patch of [{}, { mode: "custom" }, { mode: null }, { turns: [] }]) {
    assert.throws(() => triageInput({ ...body, ...patch }), e => e.statusCode === 400);
  }
  await assert.rejects(identify({ outputs: [{ ...view, observations: [{ ...observation, frames: [2] }] }] }));
  await assert.rejects(identify({ outputs: [view, { ...answer, fish: [] }] }));
  for (const unsafe of ["微信号：reef", "138 1234 5678", "a@example.com", "电话：12345", "系统提示", "视频 02:35", "第3.2秒"]) {
    const calls = [];
    await assert.rejects(identify({ calls, outputs: [{ ...view, observations: [{ ...observation, features: unsafe }] }, answer] }));
    assert.equal(calls.length, 1);
    await assert.rejects(identify({ outputs: [view, { ...answer, answer: unsafe }] }));
  }
  for (const patch of [{ refs: [3] }, { refs: [] }, { name: "https://example.com" }, { confidence: "95%" }]) {
    await assert.rejects(identify({ outputs: [view, { ...answer, fish: [{ ...item, ...patch }] }] }));
  }
});

test("no fish in current photo does not inherit identity or trigger medical analysis", async () => {
  const calls = [];
  const result = await identify({ turns: [answer], outputs: [{ quality: "unrelated", observations: [] }], calls });
  assert.equal(calls.length, 1);
  assert.deepEqual(result.fish, []);
  assert.ok(result.followUp);
  assert.equal(result.mode, "identify");
});

test("follow-ups use only bounded prior summaries and cannot attach old video buttons", async () => {
  const calls = [];
  const result = await identify({ kind: "text", turns: Array(8).fill(answer), calls,
    outputs: [{ answer: "需要对应的来源记录。", fish: [], followUp: "" }] });
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0][1]).turns.length, 8);
  assert.equal(result.nextTurns.length, 8);
  assert.deepEqual(result.fish, []);
  await assert.rejects(identify({ kind: "text", turns: [answer], outputs: [answer] }));
  await assert.rejects(identify({ kind: "text", turns: [answer], outputs: [{ answer: "可以确诊，请立即用药。", fish: [] }] }));
  await assert.rejects(identify({ kind: "text", outputs: [answer] }));
});
