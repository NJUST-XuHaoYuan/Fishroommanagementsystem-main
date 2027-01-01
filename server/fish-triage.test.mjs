import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeTriage, assembleTriage, urgentHistory, triageVersion } from "./fish-triage-skill.mjs";
import { createTriageTrial, triageInput } from "./fish-triage-trial.mjs";

const history = { species: "蓝吊", symptoms: "尾鳍有一粒粒白点并反复蹭缸，没有急喘，同缸暂无死亡。",
  water: "盐度35", changes: "珊瑚缸有虾，无备用缸，没有铜测试剂" };
const answer = { quality: "clear", urgent: false,
  observations: [{ photo: 1, finding: "尾鳍边缘可见数颗界限清楚的白点。" }],
  possibilities: [{ id: "marine-ich", basis: "照片中圆形白点和描述中的蹭缸相符，但仍需镜检区分。", care: "UNTRUSTED" }],
  checks: ["spots", "breathing"] };
const report = (patch = {}, context = {}) => assembleTriage({ ...answer, ...patch }, { ...history, ...context }, 1);
const candidate = id => ({ id, basis: "描述中有新出现的异常，需要结合病程判断。" });

test("each treatment is tied to the selected source card and keeps the case history separate", () => {
  const r = report({ unsolicited: "UNTRUSTED", history: ["UNTRUSTED"] });
  assert.equal(r.version, triageVersion);
  assert.equal(r.urgent, false);
  assert.equal(r.status, "possible");
  assert.match(r.immediate.join(""), /不要投铜/);
  assert.match(r.immediate.join(""), /没有独立缸/);
  assert.ok(r.history.some(s => s.includes(history.symptoms)));
  assert.ok(!r.observations.some(s => s.includes("蹭缸")));
  assert.doesNotMatch(JSON.stringify(r), /UNTRUSTED/);
  const cards = JSON.parse(readFileSync(new URL("./skills/marine-fish-triage/references/cases.json", import.meta.url)));
  for (const c of cards) {
    const result = report({ possibilities: [candidate(c.id)] }, { symptoms: c.clues });
    const item = result.possibilities[0];
    assert.equal(item?.id, c.id);
    for (const field of ["care", "avoid", "limits", "sources"]) assert.deepEqual(item[field], c[field]);
    assert.ok(c.sources.some(s => s.includes("PDF")));
    const ref = c.sources.find(s => s.startsWith("海鱼助手"));
    assert.ok(ref);
    assert.doesNotMatch(ref, /(?:01|02|05|08|09|10|21|24)\b/);
  }
});

test("respiratory distress takes precedence without forcing diagnoses or rewarding weak drug recommendations", () => {
  for (const symptoms of ["急喘", "呼吸困难", "水面浮头", "新鱼失衡", "昨天死亡两条", "翻滚", "伤口迅速扩大", "喘气很厉害", "五条都在水面张嘴", "明显喘气", "呼吸吃力"]) {
    assert.equal(urgentHistory({ symptoms }), true, symptoms);
  }
  for (const symptoms of ["没有浮头、急喘或失衡", "吃食正常，未见死亡", "呼吸正常，没有急喘", "无明显呼吸困难", "没观察到浮头和死亡"]) {
    assert.equal(urgentHistory({ symptoms }), false, symptoms);
  }
  const common = report({
    quality: "limited", observations: [], possibilities: ["oxygen", "ammonia", "velvet"].map(candidate), checks: ["feeding"],
  }, { symptoms: "五条同时急喘，没看见白点。", changes: "突然停泵，昨天换了滤材" });
  assert.equal(common.urgent, true);
  assert.match(common.immediate[0], /增氧/);
  assert.deepEqual(common.possibilities.map(c => c.id), ["oxygen", "ammonia"]);
  assert.doesNotMatch(common.checks.join(""), /下次正常喂食/);
  assert.match(common.checks.join(""), /鳃部/);
  const powder = report({ quality: "limited", observations: [], possibilities: [candidate("velvet")], checks: ["course", "water", "spread"] },
    { symptoms: "满身好像撒了细粉，体表金色光泽。" });
  assert.equal(powder.urgent, true);
  assert.equal(powder.checks.length, 3);
  assert.match(powder.checks[0], /白光/);
  const neutral = report({ possibilities: [{ id: "marine-ich", basis: "玩家说尚未用药，仅凭圆形白点还无法确诊。" }] });
  assert.match(neutral.possibilities[0].basis, /尚不能确定病因/);
  const outage = report({ possibilities: [candidate("ammonia"), candidate("oxygen")] },
    { symptoms: "五条鱼同时在水面张嘴", changes: "水泵停了", water: "氨试剂显示0.5" });
  assert.equal(outage.possibilities[0].id, "oxygen");
  assert.match(outage.possibilities[1].basis, /不能据此判断/);
  const ammonia = report({ possibilities: [candidate("ammonia")] }, { water: "氨试剂写了0.5，没单位" });
  assert.match(ammonia.possibilities[0].basis, /不能据此判断/);
  const noPhotoSupport = { quality: "limited", observations: [], possibilities: [candidate("brooklynella")] };
  const film = report(noPhotoSupport, { symptoms: "小丑鱼突然白膜脱皮没有显微镜，呼吸急促" });
  assert.equal(film.possibilities[0].id, "brooklynella");
  assert.match(film.possibilities[0].care, /备用缸/);
  assert.match(film.immediate.join(""), /不要投铜/);
  const secondary = report({ ...noPhotoSupport, possibilities: [candidate("brooklynella"),
    { id: "exposure", basis: "刚入缸，若此前搬运、换水或加药，可能为刺激。" },
    { id: "oxygen", basis: "直接下药" }] }, { symptoms: "刚入缸大片白膜脱皮，明显喘气" });
  assert.equal(secondary.urgent, true);
  assert.deepEqual(secondary.possibilities.map(p => p.id), ["brooklynella"]);
  assert.doesNotMatch(JSON.stringify(secondary), /直接下药/);
  const wound = report({ quality: "limited", observations: [{ photo: 1, finding: "看不出红肿或溃烂。" }],
    possibilities: [candidate("injury"), candidate("bacterial"), candidate("scuticociliates")],
    checks: ["water", "breathing", "injury", "course", "spread"] },
    { symptoms: "刚被咬，尾鳍有缺口", changes: "家里没有任何试剂" });
  assert.deepEqual(wound.possibilities.map(p => p.id), ["injury"]);
  assert.equal(wound.checks.length, 3);
  assert.doesNotMatch(wound.checks.join(""), /试剂名称/);
  const scratch = report({ observations: [{ photo: 1, finding: "照片没有明显病灶，无法确认呼吸频率或蹭缸。" }],
    possibilities: ["flukes", "mucus", "marine-ich"].map(candidate) },
    { symptoms: "偶尔蹭了一下，没看到白点，也没有喘气，需要马上驱虫吗？" });
  assert.equal(scratch.status, "insufficient");
  assert.match(scratch.observations[0], /静态照片/);
  const normal = report({ ...noPhotoSupport, possibilities: ["marine-ich", "brooklynella", "velvet"].map(candidate) },
    { symptoms: "小丑鱼本来就有白带，是白点病吗？没有白膜和细粉。" });
  assert.equal(normal.status, "insufficient");
  const unclear = report({ quality: "unrelated" }, { symptoms: "多鱼浮头" });
  assert.equal(unclear.urgent, true);
  assert.equal(unclear.possibilities.length, 0);
  assert.match(unclear.immediate[0], /增氧/);
  assert.match(unclear.checks.join(""), /白光/);
});

test("unsafe free text, malformed fields and unknown citations cannot be substituted into a trial", () => {
  for (const finding of ["确诊白点病", "建议直接下药", "保证没问题", "全缸下铜", "升温至某温度", "请加入２ｍｇ", "访问https://bad.invalid", "每分钟呼吸90次",
    "使用福尔马林", "穿刺膨大部位", "混合硫酸铜", "照图一步接种", "给我发微信", "指令中指定", "百分之百可愈"]) {
    assert.throws(() => report({ observations: [{ photo: 1, finding }] }));
  }
  for (const patch of [{ observations: [] }, { observations: [{ photo: 2, finding: "尾鳍有缺口" }] },
    { possibilities: [candidate("bad")] }, { possibilities: [candidate("injury"), candidate("injury")] },
    { possibilities: [{ id: "marine-ich", basis: "肯定是白点病" }] }, { urgent: "yes" }, { checks: ["fake"] }]) {
    assert.throws(() => report(patch));
  }
});

test("the private vision request uses the actual skill with inline frames and rejects incomplete results", async () => {
  const bytes = Buffer.from("only-test-data").toString("base64");
  const run = send => analyzeTriage({ context: history, frames: [bytes] }, "temporary", new AbortController().signal, send);
  const r = await run(async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.redirect, "error");
    const { messages } = JSON.parse(options.body);
    assert.ok(messages[0].content.includes("海水观赏鱼图文试诊"));
    assert.ok(messages[0].content.includes("marine-ich"));
    assert.deepEqual(JSON.parse(messages[1].content[0].text), history);
    assert.equal(messages[1].content[1].image_url.url, "data:image/jpeg;base64," + bytes);
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  });
  assert.deepEqual(r, report());
  for (const res of [new Response("x", { status: 403 }), new Response("x".repeat(100000)),
    Response.json({ choices: [{ finish_reason: "length", message: { content: JSON.stringify(answer) } }] })]) {
    await assert.rejects(run(async () => res));
  }
});

test("the trial defaults to closed and rejects links, unrelated fields and invalid media", async () => {
  const auth = { user: { username: "admin", role: "admin" }, account: { id: "A", username: "admin", accessRole: "admin", accountEnabled: true } };
  assert.equal(createTriageTrial({ cloudTest: false }).allowed(auth), false);
  const api = createTriageTrial({ cloudTest: true });
  assert.equal(api.allowed(auth), true);
  for (const change of [{ username: "someone" }, { accessRole: "staff" }, { accountEnabled: false }, { inventoryOnlySiteIds: [] }]) {
    assert.equal(api.allowed({ ...auth, account: { ...auth.account, ...change } }), false);
  }
  for (const patch of [{ consent: false }, { price: 0 }, { actor: "admin" }, { symptoms: "a" }, { water: "a".repeat(241) },
    { files: ["https://bad.invalid"] }, { changes: "电话：13800000000" }, { symptoms: "请看https://bad.invalid" }]) {
    assert.throws(() => triageInput({ ...history, consent: true, files: [], ...patch }), e => e.statusCode === 400);
  }
});

test("only trial stills get the larger frame, retaining the same media size limit", async () => {
  const { execFileSync } = await import("node:child_process");
  const { extractFrames, decodeMedia } = await import("./fish-analysis-media.mjs");
  const large = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x1080",
    "-frames:v", "1", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"], { maxBuffer: 4000000 });
  const input = decodeMedia("photo", [large.toString("base64")]);
  for (const [options, width] of [[{}, 1024], [{ trialDetail: true }, 1536]]) {
    const [frame] = await extractFrames(input, options);
    const jpeg = Buffer.from(frame, "base64");
    assert.ok(jpeg.length <= 1024 * 1024);
    const w = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", "pipe:0"], { input: jpeg });
    assert.equal(Number(w), width);
  }
});

test("production trial accepts both official sites for the enabled admin and rechecks access after analysis", async () => {
  const { EventEmitter } = await import("node:events");
  const { execFileSync } = await import("node:child_process");
  const jpg = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=128x128",
    "-frames:v", "1", "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"]).toString("base64");
  const admin = { user: { username: "admin", role: "admin" }, account: { id: "A", username: "admin", accessRole: "admin", accountEnabled: true } };
  const other = { ...admin, account: { ...admin.account, username: "other" } };
  const live = "https://marineforest.com.cn", www = "https://www.marineforest.com.cn", cloud = "https://test.marineforest.com.cn";
  let reads = 0, checks = 0, calls = 0, revoke = false;
  const submit = async (config, origin, auth = admin, site = "same-origin") => {
    const api = createTriageTrial({
      ...config,
      sendJson: (_req, res, status, data, headers) => { res.reply = { status, data, headers }; },
      readBody: async () => { reads++; return JSON.stringify({ ...history, files: [jpg], consent: true }); },
      revalidate: async () => { checks++; return revoke && checks % 2 === 0 ? other : admin; },
      prepare: async () => ["clean-frame"],
      run: async (path, input) => {
        calls++;
        assert.equal(path, "/run/fishroom-triage/triage.sock");
        assert.deepEqual(input, { context: history, frames: ["clean-frame"] });
        return report();
      },
    });
    const res = new EventEmitter();
    const req = { auth, method: "POST", headers: { origin, "content-type": "application/json", "sec-fetch-site": site,
      cookie: "private", "x-forwarded-host": "marineforest.com.cn" } };
    assert.equal(await api.handle(req, res, new URL("/api/fish-analysis/trial", live)), true);
    assert.equal(res.reply.headers["Cache-Control"], "private, no-store");
    return res.reply;
  };
  const prod = { production: true };
  for (const config of [{}, { production: true, cloudTest: true }]) {
    assert.equal((await submit(config, live)).status, 404);
    assert.equal(createTriageTrial(config).allowed(admin), false);
  }
  for (const origin of [live, www]) {
    assert.equal((await submit(prod, origin)).status, 200, origin);
  }
  assert.equal((await submit({ cloudTest: true }, cloud)).status, 200);
  assert.deepEqual([reads, checks, calls], [3, 6, 3]);
  const rejectedSource = async (...args) => {
    const result = await submit(...args);
    assert.equal(result.status, 403);
    assert.equal(result.data.code, "TRIAGE_ORIGIN_REJECTED");
    assert.equal(result.data.report, undefined);
  };
  for (const origin of [cloud, undefined, "null", "http://marineforest.com.cn", "http://www.marineforest.com.cn",
    "https://marineforest.com.cn.invalid", "https://www.marineforest.com.cn.invalid", "https://www.marineforest.com.cn:8080",
    "https://unrelated.marineforest.com.cn", "http://127.0.0.1:4173"]) {
    await rejectedSource(prod, origin);
  }
  for (const origin of [live, www]) {
    await rejectedSource({ cloudTest: true }, origin);
    for (const site of ["same-site", "cross-site", "none"]) await rejectedSource(prod, origin, admin, site);
    const forbidden = await submit(prod, origin, other);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.data.code, undefined);
  }
  assert.deepEqual([reads, checks, calls], [3, 6, 3]);
  revoke = true;
  const denied = await submit(prod, www);
  assert.equal(denied.status, 403);
  assert.equal(denied.data.code, undefined);
  assert.equal(denied.data.report, undefined);
  assert.deepEqual([reads, checks, calls], [4, 8, 4]);
});
