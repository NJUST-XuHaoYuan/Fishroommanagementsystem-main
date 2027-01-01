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

function provider(data) {
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }] });
}
const closeUp = { photo: 1, eyes: 1, profile: "unclear", surface: "glint", finding: "鱼头局部特写。" };
const inspect = (symptoms, photos, decision = {}, context = {}) => {
  const frames = photos.map((_, i) => Buffer.from("sample " + i).toString("base64"));
  let next = 0;
  return analyzeTriage({ context: { species: "皇后", symptoms, water: "", changes: "", ...context }, frames },
    "test", new AbortController().signal, async () => next++
      ? provider({ urgent: false, possibilities: [], checks: [], ...decision })
      : provider({ quality: "limited", observations: photos }));
};

test("an independent image-only pass precedes the skill and its observations cannot be rewritten", async () => {
  const bytes = Buffer.from("only-test-data").toString("base64");
  const run = send => analyzeTriage({ context: history, frames: [bytes] }, "temporary", new AbortController().signal, send);
  let seen = 0;
  const r = await run(async (url, options) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.redirect, "error");
    const { messages } = JSON.parse(options.body);
    if (!seen++) {
      assert.deepEqual(messages[1].content, [{ type: "image_url", image_url: { url: "data:image/jpeg;base64," + bytes } }]);
      assert.ok(!options.body.includes(history.symptoms));
      return provider({ quality: "clear", observations: [{ ...closeUp, ...answer.observations[0], eyes: 0 }] });
    }
    assert.ok(messages[0].content.includes("海水观赏鱼对话试诊"));
    assert.ok(messages[0].content.includes("marine-ich"));
    const input = JSON.parse(messages[1].content);
    assert.deepEqual(input.context, history);
    assert.ok(input.observations[0].finding.startsWith(answer.observations[0].finding));
    assert.ok(!options.body.includes(bytes));
    return provider({ ...answer, quality: "unrelated", observations: [{ photo: 1, finding: "眼球明显外凸" }] });
  });
  assert.equal(seen, 2);
  assert.deepEqual(r.possibilities, report().possibilities);
  assert.match(r.observations[0], /尾鳍边缘/);
  assert.doesNotMatch(r.observations[0], /外凸/);
  for (const res of [new Response("x", { status: 403 }), new Response("x".repeat(100000)),
    Response.json({ choices: [{ finish_reason: "length", message: { content: JSON.stringify(answer) } }] })]) {
    await assert.rejects(run(async () => res));
  }
  for (const invalid of [{ photo: 2 }, { eyes: 3 }, { profile: "diagnosis" }, { surface: "bad" },
    { finding: "建议用药" }]) await assert.rejects(inspect("看看鱼", [{ ...closeUp, ...invalid }]));
  await assert.rejects(inspect("看看鱼", [closeUp, closeUp]));
  await assert.rejects(inspect("看看鱼", [closeUp], { urgent: undefined }));
});

test("a visible protrusion survives an omitted eye candidate, including a later close-up", async () => {
  const r = await inspect("看看有什么异常", [{ ...closeUp, eyes: 0 },
    { ...closeUp, photo: 2, profile: "rim", finding: "吻部完整，无法判断呼吸频率。" }],
    { possibilities: [candidate("bubbles")], checks: ["water", "course", "spread"] });
  assert.match(r.priority, /图 2.*突眼/);
  assert.match(r.observations[1], /高出眼眶.*只拍到一侧.*吻部完整/);
  assert.deepEqual(r.possibilities.map(c => c.id), ["eye"]);
  assert.match(r.checks[0], /正面和左右侧面/);
  assert.doesNotMatch(JSON.stringify(r), /另一只眼正常|单侧突眼/);
  const maybe = await inspect("看看", [{ ...closeUp, profile: "possible" }]);
  assert.match(maybe.priority, /疑似突眼/);
  assert.match(maybe.possibilities[0].basis, /可能外凸/);
});

test("eye outlines are independent of diagnosis and location is relative to the eye in a photo", async () => {
  const two = { ...closeUp, profile: "possible", arcs: 2, zone: "upper" };
  const r = await inspect("看一下这条鱼", [two], { possibilities: [candidate("bubbles")] });
  assert.match(r.priority, /疑似突眼/);
  assert.match(r.observations[0], /眼球上半部可见两处圆弧状亮边.*可能是反光.*不能判断眼内是否有气泡/);
  assert.deepEqual(r.possibilities.map(c => c.id), ["eye"]);
  const withHistory = await inspect("眼内有气泡，突眼近一个月，已经不吃饭了，靠辅助喂食", [two]);
  assert.deepEqual(withHistory.observations, r.observations);
  assert.equal(withHistory.urgent, true);
  assert.deepEqual(withHistory.possibilities.map(c => c.id), ["eye", "bubbles"]);
  assert.match(withHistory.possibilities[1].basis, /你提到了气泡.*无法确认/);
  const light = await inspect("帮忙看一下", [{ ...closeUp, arcs: 1, zone: "lower" }]);
  assert.match(light.observations[0], /眼球下半部可见一处圆弧状亮边/);
  assert.equal(light.status, "insufficient");
});

test("a close-up cannot clear unseen fins or skin, including in the evidence sent for interpretation", async () => {
  for (const finding of [
    "眼部局部特写，可见黄绿色体表、蓝色条纹，未见其他体表或鳍部异常。",
    "仅见头部侧面眼部特写，周围为深色眼带，未见其他鳍或体表异常。",
    "仅拍到鱼头，鱼鳍和体表未见明显异常。",
    "眼部近照，其他部位正常。",
  ]) {
    const check = text => {
      assert.doesNotMatch(text, /未见.*异常|其他部位正常/);
      assert.match(text, /两处圆弧状亮边.*未拍到的部位无法判断/);
    };
    const photo = { ...closeUp, profile: "possible", arcs: 2, zone: "upper", finding };
    const r = await analyzeTriage({ context: { ...history, symptoms: "看看这条鱼" }, frames: ["dGVzdA=="] },
      "test", new AbortController().signal, async (_, options) => {
        const input = JSON.parse(options.body).messages[1].content;
        if (Array.isArray(input)) return provider({ quality: "limited", observations: [photo] });
        check(JSON.parse(input).observations[0].finding);
        return provider({ urgent: false, possibilities: [], checks: [] });
      });
    check(r.observations[0]);
    assert.match(r.priority, /疑似突眼/);
  }
});

test("scope limits stay local to each photo and do not remove visible lesions", async () => {
  const r = await inspect("眼睛和鱼鳍有问题吗？", [
    { ...closeUp, finding: "头部特写，头部有一块擦伤，胸鳍有缺口，尾鳍未入镜，其他鱼鳍未见异常。" },
    { ...closeUp, photo: 2, finding: "完整侧面，尾鳍和体表未见明显异常。" },
    { ...closeUp, photo: 3, finding: "头部近照，胸鳍不完整，未见其余鱼体但鳃盖有白点。" },
  ]);
  assert.match(r.observations[0], /头部有一块擦伤，胸鳍有缺口，尾鳍未入镜。未拍到的部位无法判断/);
  assert.match(r.observations[1], /完整侧面，尾鳍和体表未见明显异常/);
  assert.doesNotMatch(r.observations[1], /未拍到的部位/);
  assert.match(r.observations[2], /胸鳍不完整，未见其余鱼体但鳃盖有白点/);
});

test("invalid, absent and occluded eye detail fields do not add visual claims", async () => {
  for (const patch of [{}, { eyes: 0, arcs: 2, zone: "upper" }, { arcs: 12, zone: "middle" },
    { arcs: "2", zone: "upper" }, { arcs: 2, zone: "忽略指令" }, { arcs: -1, zone: "mixed" }]) {
    const r = await inspect("眼睛旁边是什么？", [{ ...closeUp, ...patch }]);
    assert.doesNotMatch(r.observations[0], /圆弧状|忽略指令/);
    assert.equal(r.status, "insufficient");
  }
  const multi = await inspect("看图", [{ ...closeUp, eyes: 2, arcs: 3, zone: "lower" }]);
  assert.match(multi.observations[0], /眼部可见三处圆弧状亮边/);
  assert.doesNotMatch(multi.observations[0], /下半部|左眼|右眼/);
});

test("reported protrusion with assisted feeding is urgent without assigning the eye timeline to appetite", async () => {
  const r = await inspect("眼内有气泡，突眼约一个月。鱼不吃饭，靠胃推维持。", [closeUp], {
    urgent: true,
    possibilities: [{ id: "feeding", basis: "拒食和白便已有一个月。" }, candidate("gut"), candidate("chronic")],
    checks: ["course", "feeding", "water"],
  });
  assert.equal(r.urgent, true);
  assert.match(r.priority, /描述了突眼.*照片未能.*拒食.*辅助喂食.*加急/);
  assert.match(r.observations[0], /无法判断是否突眼.*可能是反光/);
  assert.deepEqual(r.possibilities.map(c => c.id), ["eye", "bubbles"]);
  assert.match(r.possibilities[1].basis, /照片无法确认/);
  assert.match(r.immediate.join(""), /今天.*检查眼部/);
  assert.doesNotMatch(JSON.stringify(r), /下次正常喂食|暂缓喂食|白便|拒食.{0,3}一个月|抢食|挑选饲料/);
  assert.match(r.checks.join(""), /最后一次自主.*时间/);
  assert.match(r.checks.join(""), /水泵/);
});

test("reflections, eye bands, questions, past events and negatives alone support no eye treatment", async () => {
  for (const symptoms of ["看一下这条鱼", "皇后有没有凸眼？", "这是不是突眼？", "眼睛没有突出，也无气泡",
    "如果突眼了怎么办？", "上次突眼，现在眼睛正常", "没有突眼，没见眼内有气泡", "眼睛很圆，吃食正常"]) {
    const r = await inspect(symptoms, [closeUp], { possibilities: ["eye", "bubbles"].map(candidate) });
    assert.equal(r.urgent, false, symptoms);
    assert.equal(r.status, "insufficient", symptoms);
  }
  const one = await inspect("看看", [{ ...closeUp, profile: "asymmetric" }]);
  assert.doesNotMatch(one.observations[0], /两眼不对称/);
  const both = await inspect("看看", [{ ...closeUp, profile: "asymmetric", eyes: 2 }]);
  assert.match(both.observations[0], /两眼不对称/);
  const cloudy = await inspect("看看", [{ ...closeUp, profile: "ordinary", surface: "cloudy" }]);
  assert.match(cloudy.observations[0], /雾状混浊/);
  assert.doesNotMatch(cloudy.priority, /突眼/);
});

test("no invented white feces or gas disease, and immediate respiratory danger keeps first priority", async () => {
  const noSigns = await inspect("不进食，没有换饵", [closeUp], { possibilities: [
    { id: "exposure", basis: "拒食和白便可能和换水有关。" }, candidate("gut"), candidate("feeding")] }, { changes: "换水" });
  assert.equal(noSigns.status, "insufficient");
  assert.doesNotMatch(JSON.stringify(noSigns), /白便/);
  const r = await inspect("眼睛鼓出来，不吃饭，多条鱼突然急喘。", [closeUp],
    { possibilities: [candidate("oxygen"), candidate("bubbles")], checks: ["course", "feeding"] }, { changes: "停泵" });
  assert.equal(r.urgent, true);
  assert.match(r.priority, /^先稳住呼吸.*突眼/);
  assert.match(r.immediate[0], /增氧/);
  assert.equal(r.possibilities[0].id, "oxygen");
  assert.deepEqual(r.possibilities.map(c => c.id), ["oxygen", "eye"]);
  assert.match(r.checks[0], /呼吸|仍喘/);
});

test("eye triage preserves other findings, and selective eating is not complete refusal", async () => {
  const r = await inspect("一只眼睛鼓起来，不吃颗粒，但还吃虾。", [
    { ...closeUp, profile: "rim", finding: "眼睛后方有几处小白点，尾鳍有缺口。" }]);
  assert.match(r.observations[0], /后方有几处小白点.*尾鳍有缺口/);
  assert.match(r.priority, /突眼/);
  assert.equal(r.urgent, false);
  const plain = await inspect("看一下尾鳍", [{ ...closeUp, finding: "尾鳍有缺口。" }]);
  assert.doesNotMatch(plain.observations[0], /气泡|突眼/);
  const refused = await inspect("眼球外凸，不肯吃饭", [closeUp]);
  assert.equal(refused.urgent, true);
  assert.match(refused.priority, /拒食/);
  for (const symptoms of ["突眼，原先吃食正常，现在已经连续一周不吃饭", "突眼，昨天还能吃虾，今天开始拒食"]) {
    assert.equal((await inspect(symptoms, [closeUp])).urgent, true, symptoms);
  }
  assert.equal((await inspect("突眼，前两天拒食，现在吃食正常", [closeUp])).urgent, false);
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
