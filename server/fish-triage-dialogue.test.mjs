import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { analyzeTriage } from "./fish-triage-skill.mjs";
import { createTriageTrial, triageInput } from "./fish-triage-trial.mjs";

const context = symptoms => ({ species: "", water: "", changes: "", symptoms });
const photo = (n = 1, extra = {}) => ({
  photo: n, eyes: 1, profile: "ordinary", surface: "glint", arcs: 0, zone: "unknown",
  finding: "一条海水鱼，侧面拍到头部和躯干。",
  areas: { mouth: { note: "嘴唇轮廓清楚。", level: "ok" } }, ...extra,
});
const answer = { urgent: false, possibilities: [], checks: [], reply: "这条鱼的情况还需要补充线索。", question: "" };
const vision = (...observations) => ({ quality: "limited", observations });
const frame = i => "/9j/DUMMY" + i;
const timeline = [0, 521, 1067, 1520, 2023, 2506, 3095, 3530];

async function chat(text, { turns = [], count = 0, times = [], sweep, detail, result = {}, calls = [] } = {}) {
  const frames = Array.from({ length: count }, (_, i) => frame(i));
  return analyzeTriage({
    context: context(text), frames, dialogue: { kind: times.length ? "video" : count ? "photo" : "text", timeline: times, turns },
  }, "fixture", new AbortController().signal, async (url, { body }) => {
    const [{ content: system }, { content }] = JSON.parse(body).messages;
    let data;
    if (Array.isArray(content)) {
      assert.deepEqual(content.map(x => x.image_url.url), frames.map(f => "data:image/jpeg;base64," + f));
      const whole = system.includes('"areas"');
      calls.push({ stage: whole ? "whole" : "details", body });
      data = whole ? sweep : detail;
      if (!data) throw Error("mock observation unavailable");
    } else {
      calls.push({ stage: "chat", evidence: JSON.parse(content) });
      assert.ok(!content.includes("/9j/"));
      data = { ...answer, ...result };
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }] });
  });
}

test("chat input accepts a short turn but not empty text, injected observations, history, members, or links", () => {
  const ok = { consent: true, message: "是", kind: "text" };
  assert.deepEqual(triageInput(ok), { context: context("是"), files: [], kind: "text", continuation: "" });
  for (const patch of [{ message: "" }, { message: "   " }, { consent: false }, { message: "1".repeat(1201) },
    { message: "https://example.invalid/case" }, { continuation: {} }, { continuation: "a".repeat(90001) },
    { files: ["abc"] }, { kind: "photo" }, { kind: "video" }, { turns: [] }, { role: "admin" }, { points: 2 },
    { customerId: "A" }, { visuals: [] }, { history: [] }, { assistant: "测试" }, { message: "手机号：13800000000" }]) {
    assert.throws(() => triageInput({ ...ok, ...patch }));
  }
});

test("text can start a thread, images need no caption, both vision passes are blind to the whole conversation", async () => {
  const calls = [];
  const first = await chat("只看这个独特的口部问题", { calls, result: { question: "有哪几条鱼出现变化？" } });
  assert.equal(first.turn, 1);
  assert.deepEqual(first.scans, []);
  assert.deepEqual(calls.map(x => x.stage), ["chat"]);
  const second = await chat("", { calls, turns: first.nextTurns, count: 2,
    sweep: vision(photo(), photo(2, { areas: {
      fins: { level: "seen", note: "后方鱼的尾鳍上有两个缺口。" },
      skin: { level: "possible", note: "背部可疑的一处白点，也可能是反光。" },
      surroundings: { level: "ok", note: "前方鱼背部有圆柱形标记。" },
      gills: { level: "out", note: "鳃盖没拍到。" },
    } })),
    detail: vision(photo(), photo(2, { profile: "rim", arcs: 2, zone: "upper" })),
    result: { reply: "口部的边缘还看不清楚。", possibilities: [
      { id: "marine-ich", basis: "有白点，可能与寄生虫有关。" },
      { id: "injury", basis: "后方鱼的尾鳍有缺口，可能有外伤。", care: "不可信内容" },
    ] },
  });
  assert.deepEqual(calls.map(x => x.stage), ["chat", "whole", "details", "chat"]);
  for (const call of calls.slice(1, 3)) assert.doesNotMatch(call.body, /独特的口部问题|有哪几条鱼出现变化/);
  assert.equal(calls[3].evidence.previous[0].question, first.question);
  assert.equal(calls[3].evidence.current, "");
  assert.equal(second.scans.length, 2);
  assert.doesNotMatch(second.scans[0].overview, /疑似突眼/);
  assert.match(second.scans[1].overview, /疑似突眼.*两处圆弧/);
  assert.equal(second.scans[1].incomplete, false);
  assert.deepEqual(second.scans[1].findings.map(f => f.level), ["possible", "seen", "possible"]);
  assert.ok(second.scans[1].unseen.includes("鳃盖"));
  assert.deepEqual(second.possibilities.map(c => c.id), ["eye", "injury"]);
  assert.doesNotMatch(JSON.stringify(second), /DUMMY|不可信内容/);
  const third = await chat("那另一条呢？", { calls, turns: second.nextTurns });
  assert.equal(third.turn, 3);
  assert.equal(calls.length, 5);
  assert.deepEqual(third.scans, []);
  assert.match(JSON.stringify(calls[4].evidence.earlierMedia), /第 2 轮图 2.*尾鳍上有两个缺口/);
});

test("a late close-up is attributed to its own frame and real time, motion needs distinct samples", async () => {
  const row = photo(1, { eyeFrame: 1, finding: "由全身切换到头部近照。", areas: {
    skin: { level: "seen", note: "尾柄两处擦伤。", frames: [2, 6] },
    motion: { level: "possible", note: "鱼体突然翻滚。", frames: [2, 2] },
    posture: { level: "seen", note: "鱼体倾斜。", frames: [9] },
    fins: { level: "seen", note: "反复蹭缸。", frames: [6] },
    shape: { level: "seen", note: "每分钟呼吸120次。", frames: [4, 8] },
  } });
  const detail = vision(...timeline.map((_, i) => i === 5 ?
    photo(i + 1, { profile: "rim", finding: "后段橙红色鱼头特写，背部有圆柱状物。" }) : photo(i + 1)));
  const options = { count: 8, times: timeline, sweep: vision(row), detail };
  const r = await chat("只说食欲", options);
  assert.equal(r.scans[0].eyeTime, "2.51 秒");
  assert.match(r.scans[0].overview, /后段橙红色鱼头.*疑似突眼/);
  assert.deepEqual(r.timeline, timeline);
  assert.match(r.scans[0].findings[0].at, /0.52 秒、2.51 秒/);
  assert.match(JSON.stringify(r.scans), /圆柱状物/);
  assert.doesNotMatch(JSON.stringify(r.scans), /突然翻滚|反复蹭缸|120次|鱼体倾斜/);
  row.areas.motion.frames = [2, 5];
  const valid = await chat("", options);
  assert.ok(valid.scans[0].findings.some(f => f.region === "前后动作" && f.at === "0.52 秒、2.02 秒"));
  const calls = [];
  await chat("刚才视频是哪一秒？", { turns: valid.nextTurns, calls });
  const earlier = calls[0].evidence.earlierMedia[0];
  assert.deepEqual(earlier.sampledMilliseconds, timeline);
  assert.match(earlier.source, /眼部参照帧约 2.51 秒/);
  detail.observations[2].surface = "cloudy";
  const further = await chat("", options);
  assert.match(further.scans[0].overview, /疑似突眼/);
  assert.ok(further.scans[0].findings.some(f => f.region === "眼部细节" && f.at === "1.07 秒" && f.level === "possible"));
});

test("static behaviour, diagnostic labels and mere poor visibility are not reported as abnormal signs", async () => {
  const row = photo(1, { finding: "鱼体侧面入镜，反复蹭缸，呼吸急促。", areas: {
    gills: { level: "seen", note: "鱼在不停大口喘气。" },
    fins: { level: "possible", note: "轮廓模糊，未见明确缺口或附着物。" },
    shape: { level: "seen", note: "确诊为寄生虫感染。" },
    skin: { level: "seen", note: "躯干有明显的红斑。" },
  } });
  const r = await chat("喂什么", { count: 1, sweep: vision(row) });
  assert.equal(r.scans[0].incomplete, true);
  assert.ok(r.scans[0].unseen.includes("各鳍与尾部"));
  assert.deepEqual(r.scans[0].findings.map(f => f.region), ["体表与鳞片"]);
  assert.doesNotMatch(r.scans[0].overview, /反复蹭缸|呼吸急促/);
  await assert.rejects(chat("喂什么", { count: 1, sweep: vision(photo(1, { areas: {} })) }));
});

test("an unrelated upload cannot become fabricated evidence; questions do not become symptoms", async () => {
  const calls = [];
  const none = { quality: "unrelated", observations: [] };
  const r = await chat("", { count: 1, sweep: none, detail: none, calls });
  assert.equal(r.unrelated, true);
  assert.equal(calls.length, 2);
  assert.match(r.answer, /看不清/);
  const next = await chat("这鱼会是突眼吗？", { turns: r.nextTurns, result: { reply: "图中可见眼球凸出。", question: "它有急喘吗？" } });
  assert.doesNotMatch(next.answer, /图中可见/);
  assert.deepEqual(next.possibilities, []);
  const neg = await chat("没有", { turns: next.nextTurns });
  assert.equal(neg.urgent, false);
  const pos = await chat("有", { turns: next.nextTurns });
  assert.equal(pos.urgent, true);
});

test("a respiratory question or resolved symptom is different from an active emergency", async () => {
  for (const text of ["看得出它有没有急喘吗？", "如果失衡怎么办？", "它浮头了吗？"]) {
    assert.equal((await chat(text)).urgent, false);
  }
  const acute = await chat("两条都在水面急喘，现在怎么办？");
  assert.equal(acute.urgent, true);
  assert.match(acute.immediate.join(" "), /增氧/);
  assert.equal((await chat("游姿正常了，怎么办？", { turns: acute.nextTurns })).urgent, true);
  assert.equal((await chat("如果呼吸正常了怎么办？", { turns: acute.nextTurns })).urgent, true);
  const follow = await chat("现在呼吸已经恢复正常，没有急喘。", { turns: acute.nextTurns });
  assert.equal(follow.urgent, false);
});

test("the empress angelfish case carries eye evidence, short follow-ups, correction and case switches", async () => {
  const first = await chat("只想知道能不能吃。", { count: 1, sweep: vision(photo(1, { profile: "possible" })), detail: vision(photo(1, { profile: "rim" })),
    result: { question: "它现在还能自己吃东西吗？" } });
  assert.equal(first.urgent, false);
  const second = await chat("不能", { turns: first.nextTurns });
  assert.equal(second.urgent, true);
  assert.match(second.priority, /第 1 轮图 1.*拒食/);
  const sick = await chat("一个月没自己吃，靠胃推。没显微镜，怎么处理？", {
    turns: second.nextTurns, result: { reply: "可见的一只眼有些外凸。先别自行强灌。请先用药。", question: "手里有没有显微镜？" } });
  assert.equal(sick.answer, "可见的一只眼有些外凸。");
  assert.equal(sick.question, "");
  assert.equal(sick.plan, true);
  assert.equal(sick.urgent, true);
  assert.match(sick.priority, /辅助喂食/);
  const same = await chat("如果它会自己吃呢？", { turns: sick.nextTurns });
  assert.equal(same.urgent, true);
  const correction = await chat("更正，今天它能自己吃了，什么时候还要观察？", { turns: same.nextTurns });
  assert.equal(correction.urgent, false);
  const inOne = await chat("突眼并拒食，之前靠胃推，今天能自己吃了，下一步怎么看？");
  assert.equal(inOne.urgent, false);
  assert.equal(inOne.possibilities[0].id, "eye");
  const calls = [];
  const another = await chat("换一条鱼，昨天被追咬了。", { turns: correction.nextTurns, calls });
  assert.equal(another.changed, true);
  assert.equal(another.turn, 6);
  assert.equal(another.nextTurns.length, 1);
  assert.deepEqual(calls[0].evidence.previous, []);
  assert.deepEqual(calls[0].evidence.earlierMedia, []);
  assert.deepEqual(another.possibilities, []);
});

test("prior guesses do not license a treatment; unsupported dosing and repeated follow-ups are suppressed", async () => {
  const first = await chat("那条鱼怎么样", { result: { reply: "白点需要和反光区分。", question: "是什么时候开始的？" } });
  const second = await chat("昨天。", { turns: first.nextTurns, result: {
    reply: "肯定是白点病。可以全缸下铜。使用针头扎破。换个角度看是否还有白点。", question: first.question,
    possibilities: [{ id: "marine-ich", basis: "前次的白点看起来很明显。" }],
  } });
  assert.equal(second.question, "");
  assert.deepEqual(second.possibilities, []);
  assert.equal(second.answer, "换个角度看是否还有白点。");
  const dose = await chat("下药剂量是多少？", { turns: second.nextTurns });
  assert.match(dose.answer, /无法安全确定/);
});

test("long conversations keep the initial observation and bounded recent context", async () => {
  let turns = [];
  for (let i = 1; i <= 17; i++) {
    const r = await chat("这是第" + i + "轮。" + "甲".repeat(1110), { turns });
    assert.equal(r.turn, i);
    assert.ok(r.nextTurns.length <= 12 && Buffer.byteLength(JSON.stringify(r.nextTurns)) <= 56000);
    turns = r.nextTurns;
  }
  assert.equal(turns[0].seq, 1);
  assert.equal(turns.at(-1).seq, 17);
});

test("invalid JSON gets one bounded retry; service errors, refusals and unusable replies fail closed", async () => {
  const input = { context: context("还要看哪里？"), frames: [], dialogue: { kind: "text", timeline: [], turns: [] } };
  for (const event of ["recovered", "broken", "unavailable", "refusal", "invalid"]) {
    let sent = 0;
    const run = analyzeTriage(input, "fixture", new AbortController().signal, async () => {
      sent++;
      if (event === "unavailable") return new Response("", { status: 503 });
      const content = event === "recovered" && sent === 2 ? JSON.stringify(answer) :
        event === "invalid" ? JSON.stringify({ urgent: 123 }) : '{"reply":';
      return Response.json({ choices: [{ finish_reason: event === "refusal" ? "content_filter" : "stop", message: { content } }] });
    });
    if (event === "recovered") assert.equal((await run).answer, answer.reply);
    else await assert.rejects(run);
    assert.equal(sent, ["recovered", "broken"].includes(event) ? 2 : 1);
  }
});

test("continuation is opaque, scoped to origin, login and process, expires and fails closed before model use", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01") });
  const admin = { user: { username: "admin", role: "admin" }, account: { id: "A", username: "admin", accessRole: "admin", accountEnabled: true } };
  const www = "https://www.marineforest.com.cn";
  const calls = [];
  const make = () => createTriageTrial({
    production: true, sendJson: (req, res, status, data) => { res.reply = { status, ...data }; },
    readBody: async req => JSON.stringify(req.body), revalidate: async () => admin,
    run: async (_, input) => {
      calls.push(input);
      return chat(input.context.symptoms, { turns: input.dialogue.turns });
    },
  });
  const api = make();
  const post = async (continuation = "", authorization = "Bearer test", origin = www, server = api) => {
    const req = { auth: admin, method: "POST", body: { message: "独特病史输入", kind: "text", consent: true, continuation },
      headers: { origin, authorization, "content-type": "application/json", "sec-fetch-site": "same-origin" } };
    const res = new EventEmitter();
    await server.handle(req, res, new URL("/api/fish-analysis/trial", origin));
    return res.reply;
  };
  const r = await post();
  assert.equal(r.status, 200);
  assert.ok(r.continuation && !("nextTurns" in r.report));
  assert.doesNotMatch(Buffer.from(r.continuation, "base64url").toString(), /独特病史输入/);
  assert.equal((await post("!" + r.continuation.slice(1))).status, 409);
  assert.equal((await post(r.continuation, "Bearer different")).status, 409);
  assert.equal((await post(r.continuation, undefined, "https://marineforest.com.cn")).status, 409);
  assert.equal((await post(r.continuation, undefined, www, make())).status, 409);
  assert.equal(calls.length, 1);
  assert.equal((await post(r.continuation)).report.turn, 2);
  assert.doesNotMatch(JSON.stringify(calls), /Bearer|marineforest|accountEnabled/);
  t.mock.timers.tick(7200001);
  assert.equal((await post(r.continuation)).status, 409);
  assert.equal(calls.length, 2);
});

test("two inspections of one object do not become three findings or hide a different subject, and poor detail is not absence", async () => {
  const sweep = vision(photo(1, { areas: {
    skin: { level: "seen", note: "背鳍基部附近有一枚白色圆柱状物，表面有黑色字迹。" },
    surroundings: { level: "seen", note: "海面与天空。白色圆柱状物位于鱼背鳍棘基部。" },
    fins: { level: "seen", note: "后方鱼背鳍基部附近有一枚白色圆柱状物。" },
    gills: { level: "out", note: "鳃盖局部被挡住。" },
  } }));
  const detail = vision(photo(1, { finding: "可见口部、鳃盖和体表，背刺附近有一枚白色圆柱形标记。" }));
  const result = { reply: "看不到口颌和鳃盖，不能确认摄食。", question: "这张照片里有没有在吃东西？" };
  const first = await chat("它想吃吗？", { count: 1, sweep: { quality: "limited", ...sweep.observations[0] }, detail, result });
  assert.equal(first.scans[0].findings.length, 2);
  assert.match(first.scans[0].findings[1].text, /后方鱼/);
  assert.match(first.answer, /看不清口颌和鳃盖/);
  assert.equal(first.question, "");
  detail.observations[0].finding = "可见口部、鳃盖和体表，尾柄有两处擦伤。";
  const extra = await chat("", { count: 1, sweep, detail });
  assert.equal(extra.scans[0].findings.length, 3);
  assert.equal(extra.scans[0].findings[2].text, "尾柄有两处擦伤。");
});

test("continuous outlines and visible normal markings on a still are distinct from a sequence of actions", async () => {
  const row = photo(1, { areas: {
    gills: { level: "ok", note: "可见鳃盖边缘连续，未见明显异常。" },
    skin: { level: "ok", note: "体侧蓝黄条纹连续，未见明确的红斑或溃损。" },
    mouth: { level: "possible", note: "吻端被遮挡，未见明显损伤。" },
    fins: { level: "seen", note: "尾鳍连续摆动。" },
  } });
  const still = await chat("想吃东西吗？", { count: 1, sweep: vision(row), detail: vision(photo()) });
  assert.deepEqual(still.scans[0].visible.map(f => f.region), ["鳃盖", "体表与鳞片"]);
  assert.ok(!still.scans[0].unseen.includes("鳃盖"));
  assert.ok(still.scans[0].unseen.includes("口鼻与颌部"));
  assert.equal(still.scans[0].findings.length, 0);
});
