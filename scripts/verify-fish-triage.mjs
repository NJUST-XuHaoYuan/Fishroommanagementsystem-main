// Exercise the built management app, authenticated HTTP route, media decoder
// and real dialogue pipeline with a local deterministic vision/text provider.
// Fish identification uses a deterministic report on the same private socket.
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium, webkit, devices } from "playwright-core";
import { createTriageService } from "../server/fish-triage-service.mjs";
import { analyzeTriage } from "../server/fish-triage-skill.mjs";
import { startRosterFixture } from "../server/test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD as password } from "../server/test-support/stock-pricing-fixture.mjs";

const dir = await mkdtemp(join(tmpdir(), "triage-ui-"));
const shot = process.env.TRIAGE_SCREENSHOTS;
const save = (page, name) => shot && page.screenshot({ path: join(shot, name + ".png") });
const photo = join(dir, "local.jpg");
const clip = join(dir, "local.mp4");
const longClip = join(dir, "full.mp4");
const overClip = join(dir, "over.mp4");
const endpoint = "/api/fish-analysis/trial";

async function send(url, { body }) {
  const [system, { content }] = JSON.parse(body).messages;
  let response;
  if (Array.isArray(content)) {
    assert.ok(content.every(c => c.type === "image_url"));
    assert.ok(!body.includes("它还肯吃吗"));
    const survey = system.content.includes('"areas"');
    const video = content.length > 3;
    response = { quality: "limited", observations: Array.from({ length: video && survey ? 1 : content.length }, (_, i) => ({
      photo: i + 1, eyes: 1, profile: "possible", surface: "glint", arcs: 2, zone: "upper",
      finding: "镜头中只拍到这条鱼的一侧。",
      ...(survey ? { eyeFrame: 1, areas: {
        mouth: { level: "ok", note: "口部闭合。" },
        fins: { level: "seen", note: "尾鳍边缘有两个缺口。", frames: [2, 6] },
        motion: { level: "possible", note: "鱼体先向右倾斜，随后回正。", frames: [3, 5] },
      } } : {}),
    })) };
  } else {
    const { previous } = JSON.parse(content);
    assert.ok(!content.includes("base64"));
    response = {
      reply: previous.length ? "和你补充的情况一起看，先比较两眼，再核对有没有追咬。" : "单靠描述还看不出眼球有没有向外鼓，可以补一张正面照。",
      question: previous.length ? "" : "它还能自己吞下食物吗？",
      urgent: false, possibilities: [], checks: ["course"],
    };
  }
  return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(response) } }] });
}

async function identify({ context, dialogue }) {
  const { kind, timeline, turns } = dialogue;
  const frame = (await readFile(photo)).toString("base64");
  const fish = [
    { position: "左侧前景", name: "蓝吊", scientific: "Paracanthurus hepatus", confidence: "倾向",
      evidence: "蓝色体侧有黑色带状纹。", comparison: "结合尾柄花纹与尾鳍颜色辨别。",
      references: [{ id: "sp-reef1", name: "蓝吊" }, { id: "sp-reef2", name: "粉蓝吊" }],
      at: timeline.length ? [timeline.at(-2)] : [] },
    { position: "右侧后方", name: "小丑鱼", scientific: "", confidence: "待确认",
      evidence: "只拍到一段橙色鱼身和白带。", comparison: "背鳍被挡住，无法进一步区分。", at: [] },
  ];
  const answer = kind === "text" ? "右边那条只能暂时辨认到类群。" : "画面里有两条鱼。";
  return { mode: "identify", version: "fixture", answer, fish, followUp: "可以再拍右侧那条的背鳍吗？",
    previews: ["sp-reef1","sp-reef2"].map(id => ({ id, frame })),
    nextTurns: [...turns, { kind, question: context.symptoms, answer, fish: fish.map(({ references, ...r }) => r) }] };
}

async function exerciseIdentification({ p, button, tab, calls, label, phone, fits }) {
  const panel = p.locator("#fish-identify-panel");
  const article = n => panel.getByRole("article", { name: "第 " + n + " 轮识别", exact: true });
  const input = panel.locator("#identify-symptoms");
  const trial = p.locator("#triage-symptoms");
  const send = button("发送");
  await trial.fill("留在试诊里的问题");
  await tab("海水鱼识别").click();
  assert.equal(await button("本地查图").getAttribute("aria-pressed"), "true");
  await panel.locator('input[aria-label="本地查图照片"]').setInputFiles(photo);
  await button("比对当前画面").waitFor();
  assert.equal(calls.length, 0);
  await button("清空重选").click();
  await button("DeepSeek 联网识别").click();
  await input.waitFor();
  assert.equal(await input.inputValue(), "");
  await input.fill("这两条是什么鱼？");
  assert.equal(await send.isEnabled(), false);
  await panel.locator("#identify-files").setInputFiles(photo);
  p.once("dialog", d => d.dismiss());
  await send.click();
  assert.equal(calls.length, 0);
  p.on("dialog", d => d.accept());
  await p.route("**" + endpoint, route => route.fulfill({
    status: 403, json: { ok: false, code: "TRIAGE_ORIGIN_REJECTED" },
  }), { times: 1 });
  await send.click();
  await panel.getByRole("alert").filter({ hasText: /来源/ }).waitFor();
  assert.equal(await input.inputValue(), "这两条是什么鱼？");
  assert.equal(await button("移除图 1").count(), 1);
  await send.click();
  await article(1).waitFor();
  assert.equal(calls[0].mode, "identify");
  assert.equal(calls[0].dialogue.kind, "photo");
  assert.deepEqual(calls[0].dialogue.turns, []);
  assert.equal(calls[0].frames.length, 1);
  const result = await article(1).innerText();
  for (const part of ["画面里有两条鱼", "左侧前景", "蓝吊", "Paracanthurus hepatus", "倾向", "黑色带状纹",
    "尾柄花纹", "右侧后方", "小丑鱼", "待确认", "可以再拍右侧那条的背鳍吗"]) {
    assert.ok(result.includes(part), "Missing identification detail: " + part);
  }
  assert.doesNotMatch(result, /需要同时关注|突眼|处置建议/);
  await save(p, label + "-photo");
  await fits("#fish-identify-panel");
  const gallery = article(1).getByText("查看海森品种库对照图（2 张）");
  await gallery.click();
  const similar = article(1).getByRole("button", { name: "粉蓝吊", exact: true });
  await similar.scrollIntoViewIfNeeded();
  await similar.locator("img").evaluate(img => img.decode());
  assert.ok(await similar.locator("img").evaluate(img => img.naturalWidth > 100));
  await fits("#fish-identify-panel");
  await save(p, label + "-gallery");
  await article(1).getByRole("button", { name: "倾向 · 蓝吊", exact: true }).click();
  const picture = p.getByRole("dialog", { name: "品种库参考图 · 蓝吊" });
  await picture.getByRole("img", { name: "蓝吊" }).evaluate(img => img.decode());
  await picture.getByRole("button", { name: "关闭弹窗" }).click();
  await picture.waitFor({ state: "hidden" });
  await gallery.click();

  await input.fill("右边那条能确认吗？");
  await tab("对话试诊").click();
  assert.equal(await trial.inputValue(), "留在试诊里的问题");
  assert.equal(await p.locator("#fish-trial-panel article").count(), 0);
  await send.click();
  await p.getByRole("article", { name: "第 1 轮回复" }).waitFor();
  assert.equal(calls[1].mode, undefined);
  assert.deepEqual(calls[1].dialogue.turns, []);
  await tab("海水鱼识别").click();
  assert.equal(await input.inputValue(), "右边那条能确认吗？");
  await send.click();
  await article(2).waitFor();
  assert.match(await article(2).innerText(), /只能暂时辨认到类群/);
  assert.deepEqual(calls[2].frames, []);
  assert.equal(calls[2].dialogue.kind, "text");
  assert.deepEqual(calls[2].dialogue.turns.map(t => t.question), ["这两条是什么鱼？"]);

  await panel.locator("#identify-video").setInputFiles(clip);
  const requested = p.waitForRequest("**" + endpoint);
  await send.click();
  assert.match((await requested).headers()["content-type"], /^application\/octet-stream/);
  await article(3).waitFor();
  assert.equal(calls[3].mode, "identify");
  assert.equal(calls[3].dialogue.kind, "video");
  assert.equal(calls[3].frames.length, 8);
  assert.deepEqual(calls[3].dialogue.turns.map(t => t.question), ["这两条是什么鱼？", "右边那条能确认吗？"]);
  const at = calls[3].dialogue.timeline.at(-2);
  await save(p, label + "-video");
  await fits("#fish-identify-panel");
  await article(3).getByRole("button", { name: "回看视频 " + at + " 毫秒", exact: true }).click();
  await p.getByRole("dialog").waitFor();
  if (!phone) await p.waitForFunction(ms =>
    Math.abs(document.querySelector('[role="dialog"] video')?.currentTime * 1000 - ms) < 100, at);
  await button("关闭弹窗").click();
  await p.getByRole("dialog").waitFor({ state: "hidden" });
  const retained = await p.evaluate(() => [localStorage, sessionStorage].map(store => JSON.stringify(store)));
  assert.doesNotMatch(retained.join(" "), /右边那条能确认吗|留在试诊里的问题|Paracanthurus hepatus|黑色带状纹/);

  await input.fill("识别草稿");
  await button("新对话").click();
  assert.equal(await input.inputValue(), "");
  assert.equal(await panel.locator("article,video,img").count(), 0);
  await input.fill("换一条鱼");
  assert.equal(await send.isEnabled(), false);
  await panel.locator("#identify-files").setInputFiles(photo);
  await send.click();
  await article(1).waitFor();
  assert.deepEqual(calls[4].dialogue.turns, []);
  await tab("对话试诊").click();
  await p.getByRole("article", { name: "第 1 轮回复" }).waitFor();
  await trial.fill("这条鱼还要看什么？");
  await send.click();
  await p.getByRole("article", { name: "第 2 轮回复" }).waitFor();
  assert.deepEqual(calls[5].dialogue.turns.map(t => t.user), ["留在试诊里的问题"]);
  assert.equal(calls.length, 6);
  await tab("海水鱼识别").click();
  if (phone) {
    await p.setViewportSize({ width: 320, height: 568 });
    await save(p, label + "-small");
    await fits("#fish-identify-panel");
  } else {
    // Unlike a rejected source, revoked access must drop both modes immediately.
    await input.fill("再看一次左边那条");
    await p.route("**" + endpoint, r => r.fulfill({ status: 403, json: { ok: false } }), { times: 1 });
    await send.click();
    await p.getByRole("alert").filter({ hasText: /权限已变化/ }).waitFor();
    assert.equal(await p.locator("#fish-trial-panel,#fish-identify-panel").count(), 0);
  }
  await p.reload();
  await tab("海水鱼识别").click();
  assert.equal(await button("本地查图").getAttribute("aria-pressed"), "true");
  await button("DeepSeek 联网识别").click();
  assert.equal(await input.inputValue(), "");
  assert.equal(await panel.locator("article,video,img").count(), 0);
}

// Each flow uses its own temporary API and PostgreSQL instance. Both keep the
// real six-request limit and never wait for the other flow's quota to reset.
async function exercise(phone, identification = false) {
  const label = (phone ? "phone" : "desktop") + (identification ? "-identify" : "");
  const socket = join(dir, label + ".sock");
  const calls = [];
  let cleanup, frontend, browser;
  const service = createTriageService({ getKey: () => "fixture", analyze: async (input, key, signal) => {
    calls.push(input);
    if (input.mode === "identify") return identify(input);
    return analyzeTriage(input, key, signal, send);
  } });
  try {
    service.listen(socket);
    await once(service, "listening");
    const state = await startRosterFixture({ after(f) { cleanup = f; } }, s => {
      s.personnel[0].username = "admin";
      s.personnel[4].accessRole = "admin";
    }, undefined, { triageSocket: socket });
    frontend = await preview({ logLevel: "error", preview: { host: "127.0.0.1", port: 0, proxy: { "/api": state.base } } });
    browser = phone ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
    for (const user of identification ? ["admin"] : ["member4", "admin"]) {
      const p = await browser.newPage(phone ? devices["iPhone 15"] : { viewport: { width: 1440, height: 940 } });
      p.setDefaultTimeout(9000);
      const errors = [], requests = [];
      p.on("pageerror", e => errors.push(e.message));
      p.on("request", r => requests.push(new URL(r.url()).pathname));
      const button = name => p.getByRole("button", { name, exact: true });
      const tab = name => p.getByRole("tab", { name, exact: true });
      const fits = async (selector = "#fish-trial-panel") => {
        const overflow = await p.locator(selector).evaluate(panel => {
          const boxes = Array.from(panel.querySelectorAll("button,textarea,article"));
          const form = panel.querySelector("form");
          return {
            page: document.documentElement.scrollWidth > innerWidth + 1,
            outside: boxes.filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => e.innerText),
            editorBelowScreen: form.getBoundingClientRect().bottom > innerHeight + 1,
          };
        });
        assert.deepEqual(overflow, { page: false, outside: [], editorBelowScreen: false });
      };
      try {
        await p.goto(frontend.resolvedUrls.local[0] + "#ai/fish-analysis");
        await p.getByRole("textbox", { name: "用户名" }).fill(user);
        await p.locator("input[type=password]").fill(password);
        await button("登录后台").click();
        await p.getByText("员工登录").waitFor({ state: "hidden" });
        if (user !== "admin") {
          await p.locator("#analysis-price").waitFor();
          assert.equal(await tab("对话试诊").count(), 0);
          assert.equal(await p.locator("#triage-files").count(), 0);
          assert.equal(await tab("海水鱼识别").count(), 0);
          assert.equal(await p.locator("#identify-files,#identify-video").count(), 0);
          continue;
        }
        await tab("对话试诊").waitFor();
        if (identification) {
          await exerciseIdentification({ p, button, tab, calls, label, phone, fits });
          assert.ok(!requests.some(s => s.startsWith("/api/mini/")));
          assert.deepEqual(errors, []);
          console.log("PASS", label, "media, multiple fish, follow-up, playback, independent drafts and histories, reset, refresh, viewport");
          continue;
        }
        const send = button("发送");
        const article = n => p.getByRole("article", { name: "第 " + n + " 轮回复" });
        const input = p.locator("#triage-symptoms");
        const file = p.locator("#triage-files");
        await save(p, label + "-empty");
        await fits();
        assert.equal(await send.isEnabled(), false);
        await input.fill("它还肯吃吗？");
        p.once("dialog", d => d.dismiss());
        await send.click();
        assert.equal(calls.length, 0);
        p.on("dialog", d => d.accept());
        if (phone) await send.click();
        else await input.press("Enter");
        await article(1).waitFor();
        assert.match(await article(1).innerText(), /自己吞下/);
        assert.equal(calls[0].frames.length, 0);
        await file.setInputFiles([photo, photo, photo, photo]);
        await p.getByText(/每条消息最多/).waitFor();
        await file.setInputFiles([photo, photo]);
        await button("移除图 2").click();
        await button("查看图 1").click();
        await p.getByRole("dialog").waitFor();
        await button("关闭弹窗").click();
        await p.getByRole("dialog").waitFor({ state: "hidden" });
        await input.fill("能，图上还有哪里值得留意？");
        await tab("服务设置").click();
        await p.locator("#analysis-price").waitFor();
        await tab("对话试诊").click();
        assert.match(await input.inputValue(), /哪里值得留意/);
        await fits();
        await save(p, label + "-compose");
        await send.click();
        await article(2).waitFor();
        assert.equal(calls[1].dialogue.turns[0].user, "它还肯吃吗？");
        assert.match(await article(2).innerText(), /尾鳍边缘有两个缺口/);
        assert.match(await article(2).innerText(), /疑似突眼|外凸|鼓起/);
        assert.match(await article(2).innerText(), /需要同时关注/);
        assert.match(await article(2).innerText(), /鳍与尾部损伤/);
        await save(p, label + "-photo");
        await fits();
        await p.locator("#triage-video").setInputFiles(clip);
        await send.click();
        await article(3).waitFor();
        assert.equal(calls[2].frames.length, 8);
        assert.equal(calls[2].context.symptoms, "");
        assert.match(await article(3).innerText(), /先向右倾斜/);
        await save(p, label + "-video");
        await fits();
        await article(3).getByRole("button", { name: /回看视频/ }).nth(5).click();
        await p.getByRole("dialog").waitFor();
        if (!phone) await p.waitForFunction(() => document.querySelector('[role="dialog"] video')?.currentTime > 1);
        await button("关闭弹窗").click();
        await p.getByRole("dialog").waitFor({ state: "hidden" });
        await input.fill("这次可以怎么处理？");
        await send.click();
        await article(4).waitFor();
        assert.equal(calls[3].dialogue.turns.length, 3);
        assert.equal(calls[3].frames.length, 0);
        await fits();
        const retained = await p.evaluate(() => [localStorage, sessionStorage].map(store => JSON.stringify(store)));
        assert.doesNotMatch(retained.join(" "), /它还肯吃吗|可以怎么处理|哪里值得留意|尾鳍边缘有两个缺口/);
        await input.fill("保留在草稿里");
        let resume;
        const delayed = new Promise(done => { resume = done; });
        await p.route("**" + endpoint, async route => {
          await delayed;
          await route.abort().catch(() => {});
        }, { times: 1 });
        const requested = p.waitForRequest("**" + endpoint);
        await send.click();
        await requested;
        await button("停止").click();
        resume();
        await p.getByText(/已停止/).waitFor();
        assert.equal(await input.inputValue(), "保留在草稿里");
        await p.route("**" + endpoint, r => r.fulfill({ status: 409, json: { ok: false } }), { times: 1 });
        await send.click();
        await button("保留草稿重开").click();
        assert.equal(await input.inputValue(), "保留在草稿里");
        assert.equal(await p.locator("#fish-trial-panel article").count(), 0);
        await button("新对话").click();
        assert.equal(await input.inputValue(), "");
        await file.setInputFiles(photo);
        await send.click();
        await article(1).waitFor();
        assert.deepEqual(calls[4].dialogue.turns, []);
        assert.equal(calls.length, 5);
        await button("新对话").click();
        if (!phone) {
          await p.locator("#triage-video").setInputFiles(overClip);
          await p.getByText(/请换成 1 秒至 3 分钟的视频/).waitFor();
          assert.equal(await send.isEnabled(), false);
          assert.equal(calls.length, 5);
          await button("移除视频").click();
        }
        await p.locator("#triage-video").setInputFiles(longClip);
        await input.fill("这段视频里能留意到什么？");
        await send.click();
        await article(1).waitFor({ timeout: 45000 });
        assert.equal(calls.length, 6);
        assert.equal(calls[5].frames.length, 24);
        assert.ok(calls[5].dialogue.nearby.some(n => n));
        assert.equal(calls[5].context.symptoms, "这段视频里能留意到什么？");
        assert.ok(calls[5].dialogue.timeline.at(-1) > 179000);
        const long = article(1);
        await long.getByText("查看全部时间点", { exact: true }).click();
        const jumps = long.getByRole("button", { name: /回看视频/ });
        assert.ok(await jumps.count() > 24);
        await jumps.last().scrollIntoViewIfNeeded();
        await save(p, label + "-long");
        await fits();
        await jumps.last().click();
        await p.getByRole("dialog").waitFor();
        if (!phone) await p.waitForFunction(() => document.querySelector('[role="dialog"] video')?.currentTime > 179);
        await button("关闭弹窗").click();
        await p.getByRole("dialog").waitFor({ state: "hidden" });
        if (phone) {
          await p.setViewportSize({ width: 320, height: 568 });
          await input.fill("字".repeat(1100));
          await save(p, label + "-small");
          await fits();
        }
        await p.reload();
        await tab("对话试诊").waitFor();
        assert.equal(await p.locator("#fish-trial-panel article").count(), 0);
        assert.equal(await input.inputValue(), "");
        assert.ok(!requests.some(s => s.startsWith("/api/mini/")));
        assert.deepEqual(errors, []);
        console.log("PASS", label, "role, text, multiple issues, media, long video, timeline, continuation, stop, draft, reset, refresh, viewport");
      } catch (e) {
        await save(p, label + "-error");
        console.error(label, errors, await p.locator("#fish-trial-panel [role=alert],#fish-identify-panel [role=alert]").allTextContents());
        throw e;
      } finally { await p.close(); }
    }
  } finally {
    if (browser) await browser.close();
    if (frontend) await frontend.close();
    if (cleanup) await cleanup();
    await new Promise(done => service.close(done));
  }
}

try {
  if (shot) await mkdir(shot, { recursive: true });
  for (const args of [["-frames:v", "1", photo], ["-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip]]) {
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i",
      "testsrc2=size=320x240:rate=12", "-threads", "1", ...args]);
  }
  for (const [duration, name] of [["180", longClip], ["181", overClip]]) {
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i",
      "testsrc2=size=160x128:rate=8", "-t", duration, "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", name]);
  }
  for (const phone of [false, true]) {
    await exercise(phone);
    await exercise(phone, true);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
