import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { createTriageService } from "./fish-triage-service.mjs";
import { analyzeTriage, assembleTriage } from "./fish-triage-skill.mjs";

test("admin-only fish triage, image re-encoding, no write or debit, duplicate and session guards", { timeout: 60000 }, async t => {
  const dir = await mkdtemp("/tmp/triage-fixture-");
  const socket = dir + "/fish.sock";
  const calls = [];
  let during;
  const service = createTriageService({
    getKey: () => "fixture",
    analyze: async input => {
      calls.push(input);
      await during?.();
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
  const path = "/api/fish-analysis/trial";
  const auth = await app.request("/api/auth/login", "", { username: "admin", password: PRICING_TEST_PASSWORD });
  assert.equal(auth.status, 200);
  const admin = auth.body.token;
  const settings = "/api/fish-analysis/settings";
  const fetchTrial = async (token, body, extra = {}, target = path) => {
    const r = await fetch(app.base + target, { method: "POST", headers: { origin: app.base, "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}), ...extra }, body: JSON.stringify(body) });
    return { status: r.status, cache: r.headers.get("cache-control"), data: await r.json() };
  };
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
  const png = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240",
    "-frames:v", "1", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"]).toString("base64");
  const body = { files: [png], species: "蓝吊", symptoms: "尾鳍被追咬后有缺口", consent: true };
  for (const patch of [{ consent: false }, { files: [] }, { files: [png, png, png, png] }, { symptoms: "联系电话 13800000000" },
    { requestId: "not-a-member-case" }, { customerId: "123" }, { user: "admin" }, { settings: {} }, { role: "admin" },
    { kind: "video" }, { files: ["https://example.invalid/r.jpg"] }]) {
    assert.equal((await fetchTrial(admin, { ...body, ...patch })).status, 400);
  }
  assert.equal(calls.length, 0);
  const snapshot = async () => (await app.pool.query("SELECT revision,md5(data::text) AS digest FROM app_state")).rows;
  const before = await snapshot();
  during = async () => assert.equal((await fetchTrial(admin, body)).status, 429);
  const r = await fetchTrial(admin, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.cache, /no-store/);
  assert.equal(r.data.report.possibilities[0].id, "injury");
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ["context", "frames"]);
  assert.deepEqual(calls[0].context, { species: "蓝吊", symptoms: body.symptoms, changes: "", water: "" });
  assert.equal(calls[0].frames.length, 1);
  assert.match(calls[0].frames[0], /^\/9j\//);
  during = undefined;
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
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual((await app.request(settings, admin)).body, prior.body);
  for (const table of ["mini_fish_cases", "mini_fish_reports", "fish_analysis_events", "fish_analysis_settings"]) {
    const count = (await app.pool.query("SELECT count(*) FROM " + table)).rows[0].count;
    assert.equal(Number(count), 0);
  }
  during = () => { throw Error("PRIVATE_SERVICE_ERROR"); };
  const bad = await fetchTrial(admin, body);
  assert.equal(bad.status, 503);
  assert.doesNotMatch(JSON.stringify(bad), /PRIVATE_SERVICE_ERROR/);
  during = () => app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accountEnabled}','false')");
  const stale = await fetchTrial(admin, body);
  assert.equal(stale.status, 403);
  assert.equal(stale.data.report, undefined);
  assert.equal(stale.data.code, undefined);
  assert.doesNotMatch(app.logs(), /PRIVATE_SERVICE_ERROR|尾鳍被追咬/);
});
