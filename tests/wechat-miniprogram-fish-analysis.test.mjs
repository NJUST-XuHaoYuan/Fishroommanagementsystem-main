import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = file => readFile(new URL("../wechat-miniprogram/" + file, import.meta.url), "utf8");
const [source, auth, media, tickets, cart, navigation] = await Promise.all(["pages/fish-analysis/index.js", "utils/customer-auth.js",
  "utils/fish-media.js", "utils/exchange-tickets.js", "utils/points-cart.js", "utils/navigation.js"].map(read));
const event = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } });
const offer = { enabled: true, price: 50, revision: 2, provider: "DeepSeek", consentVersion: "fish-vision-20261231-v1" };
const base = { offer, history: [], points: 200, bindingKey: "a".repeat(64) };
const report = { urgent: false, observations: ["尾鳍局部缺损"], possibilities: [{ cause: "擦伤", basis: "边缘有缺损" }],
  priority: "鳍缘出现新缺口，优先排查追咬。", care: ["检查有无追咬。"], checks: ["是否有新鱼？"] };
const detail = id => ({ ...base, points: 150, result: { id, status: "completed", charged: 50, report,
  createdAt: "2026-12-31T01:10:00Z", species: "黄吊" } });
const token = id => ({ token: "mfs_" + id.repeat(43), customer: { id }, expiresAt: Date.now() + 3600000 });
const file = { tempFilePath: "wxfile://file-a.jpg", size: 80215 };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(initial = base) {
  const calls = [], reads = [], modals = [], messages = [], timers = new Set();
  let page;
  const f = { login: token("a"), agree: true, media: [file], initial, calls, reads, modals, messages, timers };
  const ok = (req, data, statusCode = 200) => req.success({ statusCode, data: { ok: statusCode === 200, ...data } });
  const wx = {
    getStorageSync: () => f.login, removeStorageSync: () => { f.login = null; },
    setStorageSync() { throw new Error("never cache private history or media"); },
    hideShareMenu() { f.private = true; },
    getWindowInfo: () => ({ statusBarHeight: f.statusHeight ?? 47, windowWidth: 390 }),
    getMenuButtonBoundingClientRect: () => ({ top: (f.statusHeight ?? 47) + 6, height: 32, left: 302 }),
    navigateBack({ delta }) { f.back = delta; },
    redirectTo({ url }) { f.redirect = url; },
    request(req) {
      calls.push(req);
      if (req.url.endsWith("/offer")) ok(req, { offer: f.initial.offer });
      else if (req.method === "GET" && !req.data?.id && !req.data?.offset) ok(req, f.initial, f.readStatus || 200);
      else f.respond(req, (data, status) => ok(req, data, status));
    },
    showModal(opts) { modals.push(opts); opts.success({ confirm: f.agree }); },
    showToast(opts) { messages.push(opts.title); },
    chooseMedia(opts) { f.options = opts; opts.success({ tempFiles: f.media }); },
    getFileSystemManager: () => ({ readFile(opts) {
      reads.push(opts);
      if (!f.pause) opts.success({ data: "cGhvdG8=" });
    } }),
    compressVideo(opts) { opts.success({ tempFilePath: "wxfile://compressed.mp4", size: 54321 }); },
    pageScrollTo() {}, stopPullDownRefresh() {},
  };
  const modules = { api: { getApiBaseUrl: () => "local", buildUrl: path => path } };
  const require = name => modules[name.split("/").at(-1)];
  for (const [name, script] of [["customer-auth", auth], ["fish-media", media], ["exchange-tickets", tickets],
    ["points-cart", cart], ["navigation", navigation]]) {
    const ctx = { wx, require, getCurrentPages: () => f.stack, module: { exports: {} } };
    vm.runInNewContext(script, ctx);
    modules[name] = ctx.module.exports;
  }
  vm.runInNewContext(source, { wx, require, Page(value) { page = value; },
    setTimeout(cb) { timers.add(cb); return cb; }, clearTimeout(cb) { timers.delete(cb); } });
  page.setData = patch => Object.assign(page.data, patch);
  page.onLoad();
  f.page = page;
  f.posts = () => calls.filter(r => r.method === "POST");
  f.choose = (kind = "photo") => page.onChoose(event({ kind }));
  f.fill = async () => {
    await page.onShow();
    await f.choose();
    page.onField(event({ field: "symptoms" }, "呼吸急促，尾鳍有缺损"));
  };
  return f;
}

test("only the member center links to analysis, which shares the shop layout with atlas 075 in close-up", async () => {
  const entry = await read("pages/account/index.wxml");
  assert.match(entry, /bindtap="onFishAnalysisTap"[^>]*>\s*<image\b[^>]*src="\/assets\/analysis-care\.svg"/);
  assert.equal(entry.match(/bindtap="onFishAnalysisTap"/g).length, 1);
  assert.doesNotMatch(await read("pages/catalog/index.wxml"), /onFishAnalysisTap|analysis-care|鱼病分析/);
  assert.doesNotMatch(await read("pages/catalog/index.js"), /onFishAnalysisTap|fish-analysis/);
  const icon = await read("assets/analysis-care.svg");
  assert.deepEqual([...new Set(icon.match(/#[\da-f]+/gi))].sort(), ["#203e75", "#fff"]);
  const page = await read("pages/fish-analysis/index.wxml");
  assert.equal(JSON.parse(await read("pages/fish-analysis/index.json")).navigationStyle, "custom");
  for (const template of [page, await read("pages/points-shop/index.wxml")]) {
    assert.match(template, /class="page-back-row points-nav"[\s\S]*?会员中心/);
    assert.match(template, /class="points-banner"[\s\S]*?balance-fish[\s\S]*?可用积分[\s\S]*?balance-total/);
  }
  assert.match(page, /wx:if="{{member && offer}}" class="points-banner"/);
  assert.match(page, /bindtap="onSubmit"[^>]*>提交分析 · {{offer.price}} 积分<\/button>/);
  assert.match(page, /最多 3 张照片或 1 段 15 秒视频，限 7 MB/);
  assert.match(page, /成功生成报告才扣分[\s\S]+bindtap="onPrivacy"/);
  assert.match(page, /影像和描述由 DeepSeek 分析/);
  assert.match(page, /<image\b[^>]*src="\/assets\/analysis-075\.jpg"[^>]*mode="aspectFit"/);
  assert.doesNotMatch(page, /\/assets\/families\//);
  const art = await readFile(new URL("../wechat-miniprogram/assets/analysis-075.jpg", import.meta.url));
  assert.ok(art.includes("Marine Forest atlas 075 ") && art.includes(" | member portrait"));
});

test("analysis returns to membership both from the member stack and from a direct open", () => {
  const f = fixture();
  assert.equal(f.page.data.header.navigationHeight, 91);
  f.statusHeight = 24;
  f.page.onResize();
  assert.equal(f.page.data.header.navigationHeight, 68);
  f.stack = [{ route: "pages/catalog/index" }, { route: "pages/account/index" }, { route: "pages/fish-analysis/index" }];
  f.page.onBackTap();
  assert.equal(f.back, 1);
  assert.equal(f.redirect, undefined);
  f.stack = f.stack.slice(-1);
  f.page.onBackTap();
  assert.equal(f.redirect, "/pages/account/index");
});

test("analysis shows verified, grouped points even while closed and clears the balance on logout", async () => {
  const f = fixture({ ...base, offer: { ...offer, enabled: false }, points: 12758 });
  assert.equal(f.page.data.pointsText, "");
  await f.page.onShow();
  assert.equal(f.page.data.pointsText, "12,758");
  f.initial.points = 0;
  await f.page.onRetry();
  assert.equal(f.page.data.pointsText, "0");
  f.login = null;
  await f.page.onShow();
  assert.equal(f.page.data.pointsText, "");
  assert.equal(f.page.data.member, false);
});

test("guests, unlinked members, closed service and insufficient points cannot upload", async () => {
  for (const state of ["guest", "unlinked", "closed", "insufficient", "stale-policy"]) {
    const f = fixture({ ...base, points: state === "insufficient" ? 49 : 200,
      offer: { ...offer, enabled: state !== "closed", ...(state === "stale-policy" ? { consentVersion: "old" } : {}) } });
    if (state === "guest") f.login = null;
    if (state === "unlinked") f.readStatus = 403;
    await f.fill();
    await f.page.onSubmit();
    assert.ok(f.private);
    assert.equal(f.reads.length + f.modals.length + f.posts().length, 0);
    if (state === "unlinked" || state === "guest") {
      assert.ok(f.page.data.guest);
      assert.equal(f.calls.at(-1).header.Authorization, undefined);
    }
    if (state === "stale-policy") assert.match(f.page.data.problem, /更新/);
  }
});

test("consent precedes reads and disclosure, the quote is frozen and double taps post once", async () => {
  const f = fixture();
  const p = f.page;
  await f.fill();
  assert.equal(p.data.urgent, true);
  assert.equal(f.options.count, 3);
  f.agree = false;
  await p.onSubmit();
  assert.equal(f.reads.length + f.posts().length, 0);
  assert.match(f.modals[0].content, /DeepSeek.*50.*150/);
  f.agree = true;
  f.respond = (req, ok) => ok(detail(req.data.requestId));
  await Promise.all([p.onSubmit(), p.onSubmit()]);
  assert.equal(f.posts().length, 1);
  const { data, url } = f.posts()[0];
  assert.equal(url, "/api/mini/fish-analysis");
  assert.equal(data.consent, true);
  assert.equal(data.consentVersion, offer.consentVersion);
  assert.equal(data.bindingKey, base.bindingKey);
  assert.equal(data.revision, 2);
  assert.equal(data.price, 50);
  assert.equal(data.files[0], "cGhvdG8=");
  assert.doesNotMatch(JSON.stringify(data), /wxfile|mfs_|customerId/);
  assert.equal(p.data.files.length, 0);
  assert.equal(p.data.page, "report");
  assert.equal(p.data.points, 150);
  assert.equal(p.data.pointsText, "150");
  assert.equal(p.data.report.date, "2026.12.31  09:10");
  assert.equal(p.data.report.priority, report.priority);
});

test("a lost submission response reconciles via GET, including background and foreground", async () => {
  const f = fixture(), p = f.page;
  await f.fill();
  let id;
  f.respond = (req, ok) => {
    if (req.method === "POST") { id = req.data.requestId; req.fail({ errMsg: "network" }); }
    else ok({ ...base, result: { status: "pending", id } });
  };
  await p.onSubmit();
  assert.equal(p.data.pending, id);
  assert.equal(f.timers.size, 1);
  p.onHide();
  assert.equal(f.timers.size, 0);
  f.respond = (req, ok) => ok(detail(req.data.id));
  await p.onShow();
  assert.equal(p.data.report.id, id);
  p.onHide();
  assert.equal(p.data.report, null);
  await p.onShow();
  assert.equal(p.data.report.id, id);
  assert.equal(f.posts().length, 1);
  assert.equal(f.calls.filter(r => r.data?.id === id && r.method === "GET").length, 3);
});

test("unclear images cost nothing and remain editable, closed service retains report history", async () => {
  const f = fixture(), p = f.page;
  await f.fill();
  f.respond = (req, ok) => ok({ points: base.points,
    result: { id: req.data.requestId, status: "insufficient", charged: 0, message: "请对焦" } });
  await p.onSubmit();
  assert.match(p.data.message, /未扣.*对焦/);
  assert.equal(p.data.points, 200);
  assert.equal(p.data.pointsText, "200");
  assert.equal(p.data.files.length, 1);
  const id = "n".repeat(32);
  f.initial = { ...base, points: 150, offer: { ...offer, enabled: false }, history: [{ id, price: 50, species: "黄吊" }] };
  await p.onTab(event({ page: "history" }));
  assert.equal(p.data.history.length, 1);
  f.respond = (req, ok) => ok(req.method === "GET" ? detail(id) : { deleted: true });
  await p.onHistory(event({ id }));
  assert.equal(p.data.report.id, id);
  assert.equal(p.data.pointsText, "150");
  f.agree = false;
  await p.onDelete();
  assert.equal(p.data.report.id, id);
  f.agree = true;
  f.initial.history = [];
  await p.onDelete();
  assert.equal(p.data.history.length, 0);
  assert.equal(p.data.points, 150);
  assert.equal(f.posts().length, 2);
  assert.equal(f.posts()[1].url, "/api/mini/fish-analysis/delete");
  assert.equal(f.posts()[1].data.requestId, id);
});

test("file selection, encoding and response handling are scoped to the same WeChat session", async () => {
  for (const stage of ["chooser", "file", "response"]) {
    const f = fixture(), p = f.page;
    if (stage === "chooser") {
      await p.onShow();
      const choosing = f.choose();
      f.login = token("c");
      await choosing;
    } else {
      await f.fill();
      f.pause = stage === "file";
      let late;
      f.respond = (req, ok) => { late = () => ok(detail(req.data.requestId)); };
      const sending = p.onSubmit();
      await tick();
      f.login = token("c");
      if (f.pause) f.reads.at(-1).success({ data: "cGhvdG8=" });
      else late();
      await sending;
    }
    await tick();
    assert.equal(p.data.report, null);
    assert.equal(p.data.files.length, 0);
    assert.equal(p.data.symptoms, "");
    assert.equal(f.posts().length, stage === "response" ? 1 : 0);
    assert.equal(f.login.customer.id, "c");
  }
});

test("mixed media never submit together and invalid clips preserve earlier selections", async () => {
  const f = fixture(), p = f.page;
  await f.fill();
  f.media = [{ ...file, duration: 31 }];
  await f.choose("video");
  assert.equal(p.data.kind, "photo");
  assert.match(p.data.problem, /15 秒/);
  f.media = [{ ...file, tempFilePath: "wxfile://file.mov", duration: 5, size: 8000000 }];
  await f.choose("video");
  assert.equal(p.data.kind, "video");
  assert.equal(p.data.files.length, 1);
  assert.equal(p.data.files[0].path, "wxfile://compressed.mp4");
  assert.equal(f.options.maxDuration, 15);
  f.respond = (req, ok) => ok(detail(req.data.requestId));
  await p.onSubmit();
  assert.match(f.modals[0].content, /视频抽帧/);
  assert.equal(f.posts()[0].data.kind, "video");
  assert.equal(f.posts()[0].data.files.length, 1);
});

test("a price change requires renewed consent, with no automatic resubmission", async () => {
  const f = fixture(), p = f.page;
  await f.fill();
  f.respond = (_, ok) => {
    f.initial = { ...base, offer: { ...offer, price: 75, revision: 3 } };
    ok({ error: "积分已变更" }, 409);
  };
  await p.onSubmit();
  assert.equal(p.data.offer.price, 75);
  assert.equal(f.posts().length, 1);
  assert.equal(f.modals.length, 1);
  assert.equal(p.data.files.length, 1);
  f.agree = false;
  await p.onSubmit();
  assert.match(f.modals.at(-1).content, /75.*125/);
  assert.equal(f.posts().length, 1);
});

test("an old binding can never be used to display a private report", async () => {
  const f = fixture(), p = f.page;
  await f.fill();
  const id = "z".repeat(31);
  f.respond = (_, ok) => {
    f.initial = { ...base, bindingKey: "b".repeat(64) };
    ok({ ...detail(id), bindingKey: f.initial.bindingKey });
  };
  await p.onHistory(event({ id }));
  assert.equal(p.data.files.length, 0);
  assert.equal(p.data.report, null);
  assert.equal(p.data.page, "form");
  assert.equal(p.quote.bindingKey, f.initial.bindingKey);
});

test("a rate limit is visible and never retries a paid request", async () => {
  const f = fixture();
  await f.fill();
  f.respond = (_, ok) => ok({ error: "分析请求过多，请稍后再试" }, 429);
  await f.page.onSubmit();
  assert.match(f.page.data.problem, /请求过多/);
  assert.equal(f.page.data.pending, "");
  assert.equal(f.page.data.points, 200);
  assert.equal(f.posts().length, 1);
});
