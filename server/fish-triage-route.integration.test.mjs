import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { createTriageService } from "./fish-triage-service.mjs";
import { analyzeTriage, assembleTriage } from "./fish-triage-skill.mjs";

const path = "/api/fish-analysis/trial";
const settings = "/api/fish-analysis/settings";

// Keep separate service processes so each scenario exercises the live rate limit.
async function startTrial(t, identify) {
  const dir = await mkdtemp("/tmp/triage-fixture-");
  const socket = dir + "/fish.sock";
  const calls = [];
  let during;
  const service = createTriageService({
    getKey: () => "fixture",
    analyze: async input => {
      calls.push(input);
      await during?.();
      if (input.mode === "identify") return identify(input);
      if (input.dialogue) return analyzeTriage(input, "fixture", new AbortController().signal, async (url, { body }) => {
        const [system, user] = JSON.parse(body).messages;
        const visual = Array.isArray(user.content);
        if (visual) assert.ok(!body.includes("尾鳍被追咬后"));
        const data = visual ? { quality: "limited", observations: [{
          photo: 1, eyes: 1, surface: "glint", profile: "possible", finding: "只拍到鱼的侧面。",
          ...(system.content.includes('"areas"') ? { areas: { fins: { level: "seen", note: "尾鳍有一处缺口。" } } } : {}),
        }] } : { reply: "先看游姿和吃食变化。", question: "", urgent: false, possibilities: [], checks: [] };
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }] });
      });
      return assembleTriage({ quality: "clear", urgent: false,
        observations: [{ photo: 1, finding: "尾鳍有一处缺口。" }],
        possibilities: [{ id: "injury", basis: "玩家提到同缸追咬，局部缺口吻合。" }], checks: ["injury"],
      }, input.context, input.frames.length);
    },
  });
  t.after(async () => { await new Promise(resolve => service.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  service.listen(socket); await once(service, "listening");
  const app = await startRosterFixture(t, state => {
    state.personnel[0].username = "admin";
    state.personnel[4].accessRole = "admin";
    Object.assign(state.personnel[3], { inventoryOnlySiteIds: ["nanjing"], visibleSiteIds: [] });
  }, undefined, { triageSocket: socket });
  const auth = await app.request("/api/auth/login", "", { username: "admin", password: PRICING_TEST_PASSWORD });
  assert.equal(auth.status, 200);
  const admin = auth.body.token;
  const fetchTrial = async (token, body, extra = {}, target = path) => {
    const r = await fetch(app.base + target, { method: "POST", headers: { origin: app.base, "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}), ...extra }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) });
    return { status: r.status, cache: r.headers.get("cache-control"), data: await r.json() };
  };
  const png = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240",
    "-frames:v", "1", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"]).toString("base64");
  const snapshot = async () => (await app.pool.query("SELECT revision,md5(data::text) AS digest FROM app_state")).rows;
  const verifyUnchanged = async before => {
    assert.deepEqual(await snapshot(), before);
    for (const table of ["mini_fish_cases", "mini_fish_reports", "fish_analysis_events", "fish_analysis_settings"]) {
      const count = (await app.pool.query("SELECT count(*) FROM " + table)).rows[0].count;
      assert.equal(Number(count), 0);
    }
  };
  return { app, admin, calls, fetchTrial, png, snapshot, verifyUnchanged, setDuring: fn => { during = fn; } };
}

test("admin-only fish triage, image re-encoding, no write or debit, duplicate and session guards", { timeout: 60000 }, async t => {
  const { app, admin, calls, fetchTrial, png, snapshot, verifyUnchanged, setDuring } = await startTrial(t);
  assert.equal((await fetchTrial("", {})).status, 401);
  for (const i of [1, 2, 3, 4]) {
    const token = await app.login(i);
    assert.equal((await fetchTrial(token, {})).status, 403);
    assert.notEqual((await app.request(settings, token)).body.settings?.trialAvailable, true);
  }
  for (const headers of [{ origin: "https://other.invalid" }, { "sec-fetch-site": "cross-site" }]) {
    const rejected = await fetchTrial(admin, {}, headers);
    assert.equal(rejected.status, 403);
    assert.equal(rejected.data.code, "TRIAGE_ORIGIN_REJECTED");
    assert.match(rejected.cache, /no-store/);
  }
  assert.equal((await fetchTrial(admin, {}, {}, path + "?x=1")).status, 404);
  assert.equal((await fetchTrial(admin, {}, { "content-type": "text/plain" })).status, 415);
  const binary = { "content-type": "application/octet-stream" };
  assert.equal((await fetchTrial("", {}, binary)).status, 401);
  assert.equal((await fetchTrial(await app.login(2), {}, binary)).status, 403);
  assert.equal((await fetchTrial(admin, {}, { ...binary, origin: "https://other.invalid" })).status, 403);
  assert.equal((await fetchTrial(admin, {}, binary)).status, 400);
  const prior = await app.request(settings, admin);
  assert.equal(prior.body.settings?.trialAvailable, true, JSON.stringify(prior.body));
  assert.equal(prior.body.settings.enabled, false);
  const body = { files: [png], species: "蓝吊", symptoms: "尾鳍被追咬后有缺口", consent: true };
  for (const patch of [{ consent: false }, { files: [] }, { files: [png, png, png, png] }, { symptoms: "联系电话 13800000000" },
    { requestId: "not-a-member-case" }, { customerId: "123" }, { user: "admin" }, { settings: {} }, { role: "admin" },
    { kind: "video" }, { files: ["https://example.invalid/r.jpg"] }]) {
    assert.equal((await fetchTrial(admin, { ...body, ...patch })).status, 400);
  }
  assert.equal(calls.length, 0);
  const before = await snapshot();
  setDuring(async () => assert.equal((await fetchTrial(admin, body)).status, 429));
  const r = await fetchTrial(admin, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.cache, /no-store/);
  assert.equal(r.data.report.possibilities[0].id, "injury");
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ["context", "frames"]);
  assert.deepEqual(calls[0].context, { species: "蓝吊", symptoms: body.symptoms, changes: "", water: "" });
  assert.equal(calls[0].frames.length, 1);
  assert.match(calls[0].frames[0], /^\/9j\//);
  setDuring(undefined);
  const trial = { message: body.symptoms, kind: "text", consent: true };
  const text = await fetchTrial(admin, trial);
  assert.equal(text.status, 200);
  assert.equal(text.data.report.turn, 1);
  assert.equal(text.data.report.nextTurns, undefined);
  assert.equal((await fetchTrial(admin, { ...trial, continuation: text.data.continuation + "!" })).status, 409);
  const img = await fetchTrial(admin, { ...trial, kind: "photo", message: "", files: [png], continuation: text.data.continuation });
  assert.equal(img.status, 200);
  assert.match(img.data.report.scans[0].overview, /疑似突眼/);
  assert.match(img.data.report.scans[0].findings[0].text, /尾鳍/);
  assert.equal(calls[2].dialogue.turns[0].user, body.symptoms);
  const more = await fetchTrial(admin, { ...trial, message: "今天开始不吃饭了", continuation: img.data.continuation });
  assert.equal(more.status, 200);
  assert.match(more.cache, /no-store/);
  assert.equal(more.data.report.turn, 3);
  assert.equal(more.data.report.urgent, true);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.at(-1).frames, []);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /base64|\/9j\//);
  await verifyUnchanged(before);
  assert.deepEqual((await app.request(settings, admin)).body, prior.body);
  setDuring(() => { throw Error("PRIVATE_SERVICE_ERROR"); });
  const bad = await fetchTrial(admin, body);
  assert.equal(bad.status, 503);
  assert.doesNotMatch(JSON.stringify(bad), /PRIVATE_SERVICE_ERROR/);
  setDuring(() => app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accountEnabled}','false')"));
  const stale = await fetchTrial(admin, body);
  assert.equal(stale.status, 403);
  assert.equal(stale.data.report, undefined);
  assert.equal(stale.data.code, undefined);
  assert.doesNotMatch(app.logs(), /PRIVATE_SERVICE_ERROR|尾鳍被追咬/);
});

test("identification requires admin and media, isolates continuations and never writes member or trial data", { timeout: 60000 }, async t => {
  const fish = [{ position: "画面左侧", name: "蓝吊", scientific: "Paracanthurus hepatus", confidence: "倾向",
    evidence: "体侧有黑色带状纹，尾鳍黄色。", comparison: "还需核对尾柄花纹。", at: [] }];
  const report = { mode: "identify", version: "fixture", answer: "左边的鱼倾向蓝吊。", fish, followUp: "能补一张侧面照吗？" };
  const { app, admin, calls, png, fetchTrial, snapshot, verifyUnchanged, setDuring } = await startTrial(t, ({ context, dialogue }) => ({
    ...report, nextTurns: [...dialogue.turns, { kind: dialogue.kind, question: context.symptoms, answer: report.answer, fish }],
  }));
  const photo = { mode: "identify", kind: "photo", message: "左边的鱼叫什么？", files: [png], consent: true };
  const query = { mode: "identify", kind: "text", message: "它的尾巴是什么颜色？", consent: true };
  const triage = { kind: "text", message: "鱼不吃东西", consent: true };
  // Opening the panel reads settings and initializes the lazily created member tables.
  const prior = await app.request(settings, admin);
  assert.equal(prior.status, 200);
  assert.equal(prior.body.settings.trialAvailable, true);
  assert.equal(prior.body.settings.enabled, false);
  assert.equal((await fetchTrial("", photo)).status, 401);
  for (const i of [1, 2, 3, 4]) {
    const token = await app.login(i);
    assert.equal((await fetchTrial(token, photo)).status, 403);
  }
  for (const headers of [{ origin: "https://other.invalid" }, { "sec-fetch-site": "cross-site" }]) {
    const rejected = await fetchTrial(admin, photo, headers);
    assert.equal(rejected.status, 403);
    assert.equal(rejected.data.code, "TRIAGE_ORIGIN_REJECTED");
  }
  assert.equal((await fetchTrial(admin, query)).status, 400);
  assert.equal((await fetchTrial(admin, { mode: "identify", species: "蓝吊", symptoms: "鱼身", files: [png], consent: true })).status, 400);
  for (const patch of [{ mode: "unknown" }, { consent: false }, { role: "admin" }, { customerId: "123" }, { turns: [] },
    { report }, { files: [] }, { message: "联系电话 13800000000" }]) {
    assert.equal((await fetchTrial(admin, { ...photo, ...patch })).status, 400);
  }
  assert.equal(calls.length, 0);
  const before = await snapshot();
  const first = await fetchTrial(admin, photo);
  assert.equal(first.status, 200);
  assert.match(first.cache, /no-store/);
  assert.equal(first.data.ok, true);
  assert.deepEqual(first.data.report, report);
  assert.ok(typeof first.data.continuation === "string" && first.data.continuation);
  assert.deepEqual(Object.keys(calls[0]).sort(), ["context", "dialogue", "frames", "mode"]);
  assert.equal(calls[0].mode, "identify");
  assert.equal(calls[0].frames.length, 1);
  assert.match(calls[0].frames[0], /^\/9j\//);
  assert.deepEqual(calls[0].dialogue.turns, []);

  const follow = { ...query, continuation: first.data.continuation };
  const relogin = await app.request("/api/auth/login", "", { username: "admin", password: PRICING_TEST_PASSWORD });
  assert.equal(relogin.status, 200);
  assert.equal((await fetchTrial(relogin.body.token, follow)).status, 409);
  assert.equal((await fetchTrial(admin, follow, { origin: "http://127.0.0.1:1" })).status, 409);
  assert.equal((await fetchTrial(admin, { ...triage, continuation: follow.continuation })).status, 409);
  assert.equal(calls.length, 1);
  const diagnostic = await fetchTrial(admin, triage);
  assert.equal(diagnostic.status, 200);
  assert.equal(calls[1].mode, undefined);
  assert.deepEqual(calls[1].dialogue.turns, []);
  assert.equal((await fetchTrial(admin, { ...query, continuation: diagnostic.data.continuation })).status, 409);
  // Reject the wrong mode before decoding or staging any of the video bytes.
  const header = Buffer.from(JSON.stringify({ ...query, kind: "video", continuation: diagnostic.data.continuation }));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(header.length);
  const envelope = Buffer.concat([prefix, header, Buffer.alloc(32)]);
  const binary = { "content-type": "application/octet-stream" };
  assert.equal((await fetchTrial("", envelope, binary)).status, 401);
  assert.equal((await fetchTrial(await app.login(4), envelope, binary)).status, 403);
  assert.equal((await fetchTrial(admin, envelope, binary)).status, 409);
  assert.equal(calls.length, 2);

  const more = await fetchTrial(admin, follow);
  assert.equal(more.status, 200);
  assert.equal(more.data.report.nextTurns, undefined);
  assert.equal(more.data.report.mode, "identify");
  assert.equal(calls[2].context.symptoms, query.message);
  assert.deepEqual(calls[2].frames, []);
  assert.deepEqual(calls[2].dialogue.turns, [{ kind: "photo", question: photo.message, answer: report.answer, fish }]);
  assert.doesNotMatch(JSON.stringify(calls[2]), /base64|\/9j\/|PRIVATE_PHONE|DO_NOT_EXPOSE/);
  await verifyUnchanged(before);
  assert.deepEqual((await app.request(settings, admin)).body, prior.body);

  setDuring(() => app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accountEnabled}','false')"));
  const revoked = await fetchTrial(admin, { ...query, continuation: more.data.continuation });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.data.report, undefined);
  assert.equal(revoked.data.continuation, undefined);
  assert.doesNotMatch(app.logs(), /左边的鱼|尾巴是什么颜色|Paracanthurus/);
});

test("identification only passes a fresh server-side catalog to review, an empty one cannot identify a fish", { timeout: 60000 }, async t => {
  const observation = { window: 0, position: "右侧", body: "蓝", features: "尾鳍发黄", frames: [1], marks: ["黄尾"],
    guesses: ["蓝吊"], group: "刺尾鱼", other: "", box: [530,230,930,710], quality: "clear" };
  const { app, admin, calls, fetchTrial, png, snapshot, verifyUnchanged } = await startTrial(t, input => {
    if (!input.review) return { version: "fixture", mode: "identify", observations: [observation], clipped: false };
    return analyzeTriage(input, "fixture", new AbortController().signal, () => assert.fail("no usable references"));
  });
  const body = { mode: "identify", kind: "photo", message: "", files: [png], consent: true };
  assert.equal((await app.request(settings, admin)).status, 200);
  for (const field of ["review","observations","images","choices","details"]) {
    assert.equal((await fetchTrial(admin, { ...body, [field]: [] })).status, 400);
  }
  const before = await snapshot();
  const r = await fetchTrial(admin, body);
  assert.equal(r.status, 200);
  assert.match(r.cache, /no-store/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].frames, calls[1].frames);
  assert.equal(calls[0].review, undefined);
  assert.deepEqual(calls[1].review.observations, [observation]);
  assert.deepEqual(calls[1].review.choices, [[]]);
  assert.match(calls[1].review.details[0], /^\/9j\//);
  assert.equal(r.data.report.fish[0].confidence, "待确认");
  assert.doesNotMatch(JSON.stringify(r.data.report), /\/9j\/|蓝吊|observations|details|guesses/);
  await verifyUnchanged(before);
});
