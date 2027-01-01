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

test("one patient can have concurrent independent concerns and more than three evidence-backed paths", async () => {
  const calls = [];
  const history = "同一条皇后神仙，一只眼明显外凸，体侧和胸鳍有新长出来的盐粒一样的白点，还有一处被同缸鱼咬出的尾鳍缺口。这三天没再吃东西，现在又急喘。只有主缸，没有显微镜，怎么处理？";
  const first = await chat(history, { calls, result: {
    reply: "优先留意呼吸情况。", urgent: true, possibilities: [
      { id: "oxygen", basis: "描述出现急喘，需要核实供氧与循环。" },
      { id: "injury", basis: "有追咬和尾鳍缺口。" },
      { id: "marine-ich", basis: "新出现盐粒样白点，需要区分其他附着物。" },
      { id: "velvet", basis: "未提供任何细粉证据。" },
    ] } });
  assert.equal(first.urgent, true);
  assert.deepEqual(first.issues.map(x => x.key), ["breathing","eye","fin","spots","intake"]);
  assert.equal(calls[0].evidence.problemAreas.length, 5);
  assert.deepEqual(first.possibilities.map(x => x.id), ["oxygen","eye","injury","marine-ich"]);
  assert.ok(first.issues.every(x => x.check && x.sources.includes("描述")));
  assert.deepEqual(first.issues.find(x => x.key === "fin").ids, ["injury"]);
  assert.equal(first.issues.find(x => x.key === "intake").ids.length, 0);
  const old = JSON.stringify(first.nextTurns);
  const next = await chat("更正一下，白点是缸壁的反光，呼吸也正常了，今天能自己追食吞下。尾鳍缺口和突眼还在。", {
    turns: first.nextTurns, result: { possibilities: [{ id: "marine-ich", basis: "旧记录的白点。" }] } });
  assert.deepEqual(next.issues.map(x => x.key), ["eye","fin"]);
  assert.ok(!next.possibilities.some(p => p.id === "marine-ich"));
  assert.equal(next.urgent, false);
  const noFood = await chat("呼吸正常了，它只追食但没吞下。", { turns: first.nextTurns });
  assert.ok(noFood.urgent && noFood.issues.some(i => i.key === "intake"));
  assert.equal(JSON.stringify(first.nextTurns), old);
});

test("multiple sites on the same fish stay separate; different explanations are not counted as independent diseases", async () => {
  const img = photo(1, { profile: "rim", areas: {
    skin: [{ level: "seen", note: "体侧有五处盐粒状的白点。" }, { level: "seen", note: "尾柄另有红斑和擦伤。" }],
    fins: { level: "seen", note: "背鳍边缘有缺口。" },
  } });
  const first = await chat("它会挑食吗？", { count: 1, sweep: vision(img), detail: vision(img),
    result: { reply: "无法判断它的食欲。", possibilities: [
      { id: "marine-ich", basis: "见盐粒形状白点，不能凭外观认定。" },
      { id: "injury", basis: "背鳍缺口可能来自追咬或摩擦。" },
      { id: "bacterial", basis: "擦伤处发红，需比较是否扩展。" },
    ] } });
  assert.deepEqual(first.issues.map(i => i.key), ["eye","fin","wound","spots"]);
  assert.equal(first.scans[0].findings.length, 3);
  assert.equal(first.possibilities.length, 4);
  const noGuess = await chat("照片还看出什么？", { turns: first.nextTurns });
  assert.deepEqual(noGuess.issues.map(i => i.key), ["eye","fin","wound","spots"]);
  const one = await chat("眼内有气泡，眼睛凸出。");
  assert.equal(one.issues.length, 1);
  assert.deepEqual(one.possibilities.map(p => p.id), ["eye","bubbles"]);
  for (const q of ["没有突眼，也没看到白点。", "如果有白点会拒食吗？", "这条鱼是什么品种？"]) {
    const neutral = await chat(q);
    assert.deepEqual(neutral.issues, []);
  }
});

test("an eye in one fish and feeding changes in a tankmate do not create a combined emergency", async () => {
  const other = await chat("左侧黄鱼突眼，右侧蓝鱼拒食，另一条鱼尾鳍有缺口。");
  assert.equal(other.urgent, false);
  assert.deepEqual(other.issues.map(x => x.who), ["左侧黄鱼","另一条鱼","右侧蓝鱼"]);
  const same = await chat("左侧黄鱼突眼，左侧黄鱼还不吃东西。");
  assert.equal(same.urgent, true);
  const img = photo(1, { subject: "左侧黄鱼", profile: "rim", areas: {
    fins: [{ subject: "右侧蓝鱼", level: "seen", note: "尾鳍边缘有缺口。" },
      { subject: "前方红鱼", level: "seen", note: "尾鳍边缘有缺口。" }],
  } });
  const result = await chat("右侧蓝鱼拒食", { count: 1, sweep: vision(img), detail: vision(img) });
  assert.equal(result.urgent, false);
  assert.deepEqual(result.issues.map(x => x.who), ["左侧黄鱼","右侧蓝鱼","前方红鱼","右侧蓝鱼"]);
  assert.equal(result.scans[0].findings.length, 2);
});

test("per-window second look uses true neighbours and maps evidence back to the original instant, including the end", async () => {
  const frames = Array.from({ length: 24 }, (_, i) => frame(i));
  const times = frames.map((_, i) => 7500 * i);
  const nearby = times.map(at => ({ at: at + 250, frame: frame("near" + at) }));
  let wide = 0, detailed = 0, chat = 0;
  const privateMessage = "不要把这句话传到照片观察";
  const answer = await analyzeTriage({ context: context(privateMessage), frames,
    dialogue: { kind: "video", timeline: times, nearby, turns: [] },
  }, "fixture", new AbortController().signal, async (url, { body }) => {
    const [system, user] = JSON.parse(body).messages;
    let payload;
    if (Array.isArray(user.content)) {
      assert.ok(!body.includes(privateMessage));
      const window = frames.indexOf(user.content[0].image_url.url.split(",")[1]) / 8;
      if (system.content.includes('"areas"')) {
        wide++;
        assert.equal(user.content.length, 8);
        payload = vision(photo(1, { eyeFrame: 0, areas: {
          fins: { level: "seen", note: "尾鳍有缺口。", frames: [3, 7] },
          skin: { level: "possible", note: "体侧疑似新白点。", frames: [9] },
        } }));
      } else {
        detailed++;
        assert.equal(user.content.length, 10);
        assert.ok([2, 6].every(n => user.content.some(c => c.image_url.url.endsWith(frame("near" + times[8 * window + n])))));
        payload = vision(...user.content.map((_, i) => photo(i + 1, {
          profile: window === 2 && i === 8 ? "rim" : "ordinary",
        })));
      }
    } else {
      chat++;
      assert.ok(user.content.includes(privateMessage));
      assert.doesNotMatch(user.content, /DUMMY|base64/);
      payload = { reply: "最后一段眼部需要核对。", question: "", urgent: false, possibilities: [], checks: [] };
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(payload) } }] });
  });
  assert.deepEqual([wide, detailed, chat], [3, 3, 1]);
  assert.equal(answer.timeline.length, 30);
  assert.ok(answer.timeline.every((n, i) => !i || n > answer.timeline[i - 1]));
  assert.equal(answer.scans[2].findings[0].at, "135 秒、165 秒");
  assert.equal(answer.scans[2].findings.length, 1);
  assert.equal(answer.scans[2].eyeTime, "165.25 秒");
  assert.match(answer.priority, /视频第 3 段.*165.25 秒/);
  assert.doesNotMatch(JSON.stringify(answer), /DUMMY|base64/);
});

test("a second independent photo review can add a different problem, but guesses and missing tests do not justify extra drugs", async () => {
  const sweep = vision(photo(1, { profile: "rim", areas: {
    mouth: [{ note: "左侧黄鱼口部闭合。", level: "ok" }, { note: "右侧蓝鱼口部被挡住。", level: "out" }],
  } }));
  const detail = vision(photo(1, { profile: "rim", extra: [
    { region: "fins", note: "尾鳍边缘有缺口。", level: "possible" },
    { region: "skin", note: "确诊白点病。", level: "seen" },
  ] }));
  const a = await chat("看得出它能吃吗？", { count: 1, sweep, detail });
  assert.deepEqual(a.issues.map(i => i.key), ["eye","fin"]);
  assert.deepEqual(a.scans[0].limits, ["右侧蓝鱼口部被挡住"]);
  assert.equal(a.scans[0].findings.length, 1);
  assert.equal(a.scans[0].findings[0].level, "possible");
  const b = await chat("一条鱼急喘，没测氨。", { result: { urgent: true,
    possibilities: ["ammonia","injury","black-spot","lymphocystis","balance","abdomen","bacterial"]
      .map(id => ({ id, basis: "只根据猜测添加。" })) } });
  assert.equal(b.urgent, true);
  assert.deepEqual(b.possibilities, []);
  assert.match(b.immediate.join(""), /增氧/);
});

test("a recovery only retires signs of the specified fish, even when the same sign occurs twice", async () => {
  const before = await chat("左侧黄鱼突眼，有白点，拒食。右侧蓝鱼突眼，有白点，拒食。");
  assert.equal(before.issues.length, 6);
  const after = await chat("右侧蓝鱼眼睛恢复正常了，白点消失了，进食正常。", { turns: before.nextTurns });
  assert.deepEqual(after.issues.map(i => [i.key, i.who]), [
    ["eye", "左侧黄鱼"], ["spots", "左侧黄鱼"], ["intake", "左侧黄鱼"],
  ]);
  assert.ok(after.urgent);
  const ambiguous = await chat("眼睛恢复了。", { turns: before.nextTurns });
  assert.equal(ambiguous.issues.filter(i => i.key === "eye").length, 2);
  const all = await chat("两条鱼都没有白点了。", { turns: before.nextTurns });
  assert.equal(all.issues.filter(i => i.key === "spots").length, 0);
  assert.equal(all.issues.length, 4);
});

test("breathing and feeding remain attached to their own fish; a hypothetical update cannot clear them", async () => {
  for (const names of [["左侧黄鱼", "右侧蓝鱼"], ["黄吊", "蓝吊"]]) {
    const [left, right] = names;
    const before = await chat(left + "突眼，拒食，急喘。" + right + "进食正常，呼吸平稳。");
    assert.ok(before.urgent);
    assert.deepEqual(before.issues.map(i => [i.key, i.who]), [
      ["breathing", left], ["eye", left], ["intake", left],
    ]);
    const uncertain = await chat("如果" + left + "呼吸恢复了怎么办？", { turns: before.nextTurns });
    assert.ok(uncertain.urgent && uncertain.issues.some(i => i.key === "breathing"));
    const breathing = await chat(left + "呼吸正常了。", { turns: before.nextTurns });
    assert.ok(breathing.urgent);
    assert.deepEqual(breathing.issues.map(i => i.key), ["eye", "intake"]);
    const eating = await chat(left + "能自己吃了。", { turns: breathing.nextTurns });
    assert.equal(eating.urgent, false);
    assert.deepEqual(eating.issues.map(i => i.key), ["eye"]);
  }
});

test("recovering on one side does not dismiss a different eye, fin or skin location", async () => {
  for (const description of ["左眼外凸，右眼睛正常了。", "一只眼明显外凸，另一只眼睛好了。", "左眼突出但右眼睛恢复了。"]) {
    const r = await chat(description);
    assert.deepEqual(r.issues.map(i => i.key), ["eye"]);
    assert.ok(r.possibilities.some(p => p.id === "eye"));
  }
  const before = await chat("左眼突出、右眼突出，背鳍有缺口、尾鳍有缺口，体侧有白点、尾鳍有白点。");
  const one = await chat("右眼恢复了，尾鳍缺口好了，尾鳍白点消失了。", { turns: before.nextTurns });
  assert.deepEqual(one.issues.map(i => i.key), ["eye", "fin", "spots"]);
  const still = await chat("左眼还没恢复。", { turns: one.nextTurns });
  assert.ok(still.issues.some(i => i.key === "eye"));
  const all = await chat("左眼恢复了，背鳍缺口好了，体侧白点消失了。", { turns: still.nextTurns });
  assert.deepEqual(all.issues, []);
});

test("a correction scoped to one fish in earlier photos leaves the other fish and its source intact", async () => {
  const pictures = vision(photo(1, { subject: "左侧黄鱼", profile: "rim" }),
    photo(2, { subject: "右侧蓝鱼", profile: "rim" }));
  const first = await chat("看看两条鱼", { count: 2, sweep: pictures, detail: pictures });
  assert.equal(first.issues.length, 2);
  const after = await chat("右侧蓝鱼眼睛恢复正常了。", { turns: first.nextTurns });
  assert.deepEqual(after.issues.map(i => [i.who, i.key, i.sources]), [["左侧黄鱼", "eye", ["第 1 轮图 1"]]]);
  assert.ok(after.possibilities.some(p => p.id === "eye"));
});

test("changing either patient's sign leaves the other patient's evidence intact in both orders", async () => {
  for (const [symptom, recovered, key] of [
    ["急喘", "呼吸恢复了", "breathing"], ["突眼", "眼睛好了", "eye"], ["拒食", "能自己吃了", "intake"],
    ["有白点", "白点没了", "spots"], ["尾鳍有缺口", "尾鳍恢复了", "fin"], ["失衡", "游姿正常了", "balance"],
  ]) {
    for (const [a, b] of [["左侧黄鱼", "右侧蓝鱼"], ["右侧蓝鱼", "左侧黄鱼"]]) {
      const before = await chat(a + symptom + "，" + b + symptom + "。");
      for (const [target, other] of [[a, b], [b, a]]) {
        const after = await chat(target[0] + "边那条" + recovered + "。", { turns: before.nextTurns });
        assert.deepEqual(after.issues.map(i => [i.who, i.key]), [[other, key]]);
      }
    }
  }
  const mixed = await chat("这条鱼眼睛突出呼吸正常了，尾鳍有缺口。");
  assert.deepEqual(mixed.issues.map(i => i.key), ["eye", "fin"]);
});

test("ambiguous recovery gets a neutral clarification, then accepts just the affected fish or both", async () => {
  const first = await chat("左侧黄鱼突眼，右侧蓝鱼突眼。");
  const ambiguous = await chat("眼睛恢复正常了。", { turns: first.nextTurns,
    result: { reply: "黄鱼的眼睛好了。", question: "右边蓝鱼呢？" } });
  assert.ok(ambiguous.issues.every(i => i.possible));
  assert.doesNotMatch(ambiguous.answer, /黄鱼|蓝鱼/);
  assert.match(ambiguous.question, /左侧黄鱼、右侧蓝鱼.*哪一条/);
  for (const [reply, still] of [["右边那条", "左侧黄鱼"], ["是左侧黄鱼。", "右侧蓝鱼"], ["两条都", ""]]) {
    const clarified = await chat(reply, { turns: ambiguous.nextTurns });
    assert.deepEqual(clarified.issues.map(i => i.who), still ? [still] : []);
    assert.equal(clarified.nextTurns.at(-1).user, reply);
    assert.equal(clarified.nextTurns.at(-1).pending, undefined);
    const later = await chat("那现在还要观察什么？", { turns: clarified.nextTurns });
    assert.deepEqual(later.issues.map(i => i.who), still ? [still] : []);
  }
  const current = await chat("右侧蓝鱼正常吃了，左侧黄鱼还有突眼。", { turns: first.nextTurns });
  assert.equal(current.nextTurns.at(-1).pending, undefined);
});

test("unsupported observations are removed without losing independent intake evidence in the next sentence", async () => {
  const r = await chat("黄吊今天不吃食。", { result: { reply: "白便也会伴随食欲变化。黄吊今天不吃食，先看它会不会追食和吞咽。" } });
  assert.match(r.answer, /吞咽/);
  assert.doesNotMatch(r.answer, /白便/);
});

test("a fixed mark is not a report of an immobile fish, and an eye correction reaches subsequent turns", async () => {
  const calls = [];
  const recorded = vision(photo(1, { profile: "possible" }));
  const first = await chat("这鱼咋了", { count: 1, sweep: recorded, detail: recorded });
  assert.ok(first.issues.some(i=>i.key==="eye"));
  const update = "正常吃，感觉没有凸出，没有白点和破鳍";
  const second = await chat(update, { calls, turns: first.nextTurns, result: {
    reply: "照片里眼球明显外凸。", question:"眼睛是否外凸？", checks:["eyes"],
    possibilities:[{id:"eye",basis:"旧照片里疑似突眼。"}],
  } });
  assert.doesNotMatch(second.answer+second.question,/明显外凸|是否外凸/);
  assert.equal(calls.at(-1).evidence.current, update);
  assert.match(calls.at(-1).evidence.clarification,/眼球没有凸出/);
  assert.ok(!second.issues.some(i=>i.key==="eye"));
  assert.ok(!second.possibilities.some(p=>p.id==="eye"));
  const third = await chat("尾鳍没有缺口", { turns: second.nextTurns });
  const fourth = await chat("你看脸上的赘生物是啥", { turns: third.nextTurns, result: {
    question: "这些浅色小点是固定在鱼身上，还是随鱼游动位置会变？",
  } });
  assert.deepEqual(fourth.issues.map(i=>i.key),["lumps"]);
  const fifth = await chat("不动", { calls, turns: fourth.nextTurns, result: {
    reply: "你说的鱼不动，需要先关注游姿。", question: "鱼不动有多久了？",
  } });
  assert.equal(calls.at(-1).evidence.current,"不动");
  assert.match(calls.at(-1).evidence.clarification,/局部标记/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).evidence.earlierMedia), /突眼|外凸/);
  assert.equal(fifth.nextTurns.at(-1).user,"不动");
  assert.doesNotMatch(fifth.answer + fifth.question,/鱼不动|趴缸|游姿/);
  assert.deepEqual(fifth.issues.map(i=>i.key),["lumps"]);
  assert.ok(!fifth.possibilities.some(p=>p.id==="eye"));
  const notMark = await chat("这条鱼", { result: { question: "这条鱼是否还会游动？" } });
  await chat("不动", { calls, turns:notMark.nextTurns });
  assert.equal(calls.at(-1).evidence.clarification, undefined);
});

test("an eye contour denial does not remove eye surface findings, the other fish, or an unrelated mouth finding", async () => {
  const recorded = vision(photo(1, { profile:"possible", surface:"cloudy" }));
  const start = await chat("想看看眼睛",{count:1,sweep:recorded,detail:recorded});
  const calls=[];
  const reply = await chat("眼睛看上去没有凸出",{calls,turns:start.nextTurns});
  assert.deepEqual(reply.issues.map(i=>i.key),["eye"]);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).evidence.earlierMedia), /突眼|外凸/);
  assert.ok(reply.possibilities.some(p=>p.id==="eye"));
  const a = await chat("左侧黄鱼眼球突出，右侧蓝鱼眼球突出。");
  const b = await chat("右侧蓝鱼眼球没有突出。",{turns:a.nextTurns});
  assert.deepEqual(b.issues.map(i=>[i.key,i.who]),[["eye","左侧黄鱼"]]);
  const x = await chat("眼球外凸", { result: {question:"嘴巴有凸出吗？"} });
  const y = await chat("感觉没有凸出",{turns:x.nextTurns,calls});
  assert.ok(y.issues.some(i=>i.key==="eye"));
  assert.equal(calls.at(-1).evidence.clarification, undefined);
});
