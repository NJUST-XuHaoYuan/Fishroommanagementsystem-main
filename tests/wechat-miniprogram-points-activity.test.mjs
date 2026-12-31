import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL("../wechat-miniprogram/" + name, import.meta.url), "utf8");
const account = await read("pages/account/index.js");
const history = await read("pages/points-history/index.js");
const auth = await read("utils/customer-auth.js");
const tick = () => new Promise(resolve => setImmediate(resolve));
const day = "2026-12-29", bindingKey = "d".repeat(64);
const today = { day, bindingKey, days: 0, claimed: false, limited: false, reward: 1, tomorrow: 2, resetAfterMs: 13500 };
const claimed = { ...today, days: 1, claimed: true };
const member = { status: "active", points: 115, checkIn: today, memberNo: "MF10001002", entries: [{ kind: "gift", points: 5 }] };
const session = id => ({ token: "mfs_" + id.repeat(43), customer: { id }, expiresAt: Date.now() + 3600000 });
const row = { points: 1, kind: "checkin", days: 1, createdAt: "2026-12-31T16:01:00Z" };

function harness(source = account) {
  const requests = [], messages = [], visited = [], timers = new Map();
  let token = session("a"), seq = 0, stopped = 0, page;
  const api = { getApiBaseUrl: () => "local", buildUrl: path => path };
  const wx = {
    request: req => requests.push(req),
    getStorageSync: () => token, removeStorageSync() { token = null; },
    showToast: ({ title }) => messages.push(title),
    stopPullDownRefresh() { stopped++; },
    navigateTo: opts => { visited.push(opts.url); opts.complete(); },
  };
  const ctx = { wx, module: { exports: {} }, require: () => api };
  vm.runInNewContext(auth, ctx);
  const context = {
    wx,
    require(name) {
      if (name.endsWith("customer-auth")) return ctx.module.exports;
      if (name.endsWith("service-contact")) return { refreshServiceContact() {}, clearServiceContact() {} };
      if (name.endsWith("navigation")) return { returnToParent: name => visited.push(name) };
      return {};
    },
    Page(p) { page = p; },
    setTimeout(fn, ms) { timers.set(++seq, { fn, ms }); return seq; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(source, context);
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.replace(/\[(\d+)\]/g, ".$1").split(".");
      const field = parts.pop();
      const target = parts.reduce((obj, part) => obj[part], page.data);
      target[field] = value;
    }
  };
  const reply = (data, status = 200, request = requests.at(-1)) =>
    request.success({ statusCode: status, data: { ok: status === 200, ...data } });
  const start = async (membership = member) => {
    const done = page.refreshAccount();
    reply({ customer: token.customer }); await tick();
    assert.equal(requests.at(-1).url, "/api/mini/membership");
    assert.equal(requests.at(-1).header["X-Fishroom-Membership"], "summary-v1");
    reply({ membership }); await tick();
    assert.deepEqual(requests.map(r => r.url), ["/api/mini/session", "/api/mini/membership"]);
    await done;
  };
  return { page, context, timers, requests, visited, messages, start, reply,
    change() { token = session("b"); }, get stopped() { return stopped; } };
}

test("account uses one record link, no inline rows, and gates navigation and rewards to active customers", async () => {
  const wxml = await read("pages/account/index.wxml");
  assert.doesNotMatch(wxml, /membership\.entries|points-entry|暂无积分记录|订单完成后/);
  assert.equal(wxml.match(/积分记录/g)?.length, 1);
  const [main, sheet] = wxml.split("<page-container ");
  assert.match(main, /onHistoryTap[\s\S]+积分记录[\s\S]+明细[\s\S]+onPointsShopTap[\s\S]+onVouchersTap[\s\S]+onProfileTap[\s\S]+onFishAnalysisTap/);
  assert.doesNotMatch(main, /reward-track|membership\.checkIn\.steps|class="daily"/);
  const card = main.split('class="member-card"')[1].split('class="member-links"')[0];
  assert.match(card, /class="checkin-claim"[^>]+bindtap="onCheckInTap"/);
  assert.match(card, /class="checkin-info"[^>]+bindtap="onOpenCheckIn"/);
  assert.match(card, /class="checkin-status"[^>]+bindtap="onOpenCheckIn"/);
  assert.match(sheet, /show="{{checkInOpen}}"[\s\S]+bind:leave="onCloseCheckIn"/);
  assert.match(sheet, /wx:if="{{checkInOpen}}"[\s\S]+membership\.checkIn\.steps/);
  assert.doesNotMatch(sheet, /reward-title/);
  assert.match(sheet, /role="heading" class="reward-streak">已连签/);
  assert.match(sheet, /wx:else role="heading" class="reward-streak">首次签到/);
  assert.match(sheet, /!membership\.checkIn\.claimed && !membership\.checkIn\.limited[\s\S]+bindtap="onCheckInTap"/);
  assert.ok(JSON.parse(await read("app.json")).pages.includes("pages/points-history/index"));
  assert.equal(JSON.parse(await read("pages/points-history/index.json")).enablePullDownRefresh, true);
  for (const state of [null, { status: "pending", checkIn: today }, { status: "rejected" }]) {
    const h = harness();
    h.page.onHistoryTap();
    h.page.onProfileTap();
    await h.start(state);
    h.page.onOpenCheckIn();
    assert.equal(h.page.data.checkInOpen, false);
    h.page.onHistoryTap();
    h.page.onProfileTap();
    await h.page.onCheckInTap();
    assert.equal(h.requests.length, 2);
    assert.equal(h.timers.size, 0);
    assert.equal(h.visited.length, 0);
    assert.equal(h.page.data.membership?.checkIn, undefined);
  }
  const h = harness();
  await h.start();
  assert.equal(h.page.data.membership.entries, undefined);
  assert.equal(h.page.data.membership.checkIn.bindingKey, undefined);
  assert.ok(h.requests.every(r => r.method === "GET"));
  h.page.onHistoryTap();
  assert.deepEqual(h.visited, ["/pages/points-history/index"]);
});

test("profile navigation shares the member link lock and can retry after a failed push", async () => {
  const h = harness(), pushes = [];
  await h.start();
  h.context.wx.navigateTo = options => pushes.push(options);
  h.page.onProfileTap();
  h.page.onProfileTap();
  h.page.onHistoryTap();
  assert.deepEqual(pushes.map(p => p.url), ["/pages/profile/index"]);
  pushes[0].fail();
  pushes[0].complete();
  assert.match(h.messages[0], /个人资料/);
  h.page.onProfileTap();
  assert.deepEqual(pushes.map(p => p.url), ["/pages/profile/index", "/pages/profile/index"]);
  assert.equal(h.requests.length, 2);
});

test("last visit's active membership cannot open the profile during revalidation or after access changes", async () => {
  const h = harness();
  await h.start();
  h.page.onHide();
  h.page.onShow();
  h.page.onProfileTap();
  h.reply({ customer: { id: "a" } });
  await tick();
  h.page.onProfileTap();
  h.reply({ membership: { status: "pending" } });
  await tick();
  assert.equal(h.page.data.membership.status, "pending");
  h.page.onProfileTap();
  assert.deepEqual(h.visited, []);
  assert.ok(!h.requests.some(r => r.url === "/api/mini/profile"));
});

test("opening the check-in sheet is read-only, and back, dismissal and hide restore the card", async () => {
  const h = harness();
  await h.start();
  const displayed = h.page.data.membership.checkIn;
  assert.equal(displayed.hint, "签到规则");
  assert.equal(displayed.tomorrow, 2);
  assert.deepEqual(Array.from(displayed.steps, step => step.amount), [1, 2, 4, 8, 16, 32]);
  assert.equal(displayed.steps.filter(step => step.current).length, 1);
  assert.equal(displayed.steps[0].current, true);
  for (const close of ["onBackTap", "onCloseCheckIn", "onHide"]) {
    h.page.onOpenCheckIn();
    assert.equal(h.page.data.checkInOpen, true);
    await h.page.onPullDownRefresh();
    h.page[close]();
    assert.equal(h.page.data.checkInOpen, false);
  }
  h.page.onOpenCheckIn();
  assert.equal(h.page.data.checkInOpen, false);
  assert.equal(h.visited.length, 0);
  assert.equal(h.requests.length, 2);
  assert.ok(h.requests.every(r => r.method === "GET"));
});

test("signing from the sheet switches to a read-only receipt and keeps day six highlighted after the cap", async () => {
  for (const [days, reward, tomorrow] of [[3, 8, 16], [5, 32, 32], [6, 32, 32], [364, 32, 32]]) {
    const h = harness();
    await h.start({ ...member, checkIn: { ...today, days, reward, tomorrow }, storedValue: { balanceFen: 12345 } });
    const { page } = h;
    assert.equal(page.data.membership.checkIn.hint, "已连签 " + days + " 天");
    page.onOpenCheckIn();
    const sent = page.onCheckInTap();
    assert.equal(page.data.checkInOpen, false);
    page.onOpenCheckIn();
    assert.equal(page.data.checkInOpen, false);
    h.reply({ checkIn: { ...claimed, days: days + 1, reward, tomorrow }, credited: reward, points: 12750 + reward });
    await sent;
    assert.equal(page.data.membership.pointsText, reward === 8 ? "12,758" : "12,782");
    assert.equal(page.data.membership.storedBalanceText, "¥123.45");
    const daily = page.data.membership.checkIn;
    assert.equal(daily.hint, reward === 8 ? "明天可领 16 分" : "明天仍可领 32 分");
    assert.equal(daily.steps.filter(step => step.done).length, Math.min(days + 1, 6));
    assert.deepEqual(Array.from(daily.steps.filter(step => step.current), step => step.amount), [reward]);
    page.onOpenCheckIn();
    assert.equal(page.data.checkInOpen, true);
    await page.onCheckInTap();
    assert.equal(h.requests.filter(r => r.method === "POST").length, 1);
    page.clearAccount();
    assert.equal(page.data.checkInOpen, false);
  }
});

test("double tap emits one deliberate POST and blocks profile navigation until authoritative points arrive", async () => {
  const h = harness();
  await h.start();
  const click = h.page.onCheckInTap();
  h.page.onCheckInTap();
  h.page.onHistoryTap();
  h.page.onProfileTap();
  await h.page.onPullDownRefresh();
  assert.equal(h.requests.length, 3);
  assert.equal(h.stopped, 1);
  assert.equal(h.visited.length, 0);
  const last = h.requests.at(-1);
  assert.equal(last.url, "/api/mini/check-in");
  assert.equal(last.header.Authorization, "Bearer " + session("a").token);
  assert.deepEqual({ ...last.data }, { bindingKey, day });
  assert.equal(h.page.data.checkingIn, true);
  assert.equal(h.messages.length, 0);
  h.reply({ checkIn: claimed, points: 89, credited: 1 });
  await click;
  assert.equal(h.page.data.membership.points, 89);
  assert.equal(h.page.data.checkingIn, false);
  assert.equal(h.page.data.membership.checkIn.claimed, true);
  assert.match(h.messages[0], /成功.*1 积分/);
  assert.match(h.page.data.membership.checkIn.hint, /明天可领 2 分/);
  h.page.onCheckInTap();
  h.page.onProfileTap();
  assert.deepEqual(h.visited, ["/pages/profile/index"]);
  assert.equal(h.requests.length, 3);
  assert.equal(h.timers.size, 1);
  h.page.onHide();
  assert.equal(h.timers.size, 0);
});

test("claim with unknown outcome is checked by GET, including when the follow-up read also times out", async () => {
  const h = harness();
  await h.start();
  const sent = h.page.onCheckInTap();
  h.requests.at(-1).fail(); await tick();
  assert.equal(h.requests.at(-1).method, "GET");
  h.requests.at(-1).fail(); await sent;
  assert.match(h.page.data.checkInError, /无法确认/);
  assert.equal(h.page.data.membership.points, 115);
  assert.equal(h.messages.length, 0);
  h.page.onOpenCheckIn();
  assert.equal(h.page.data.checkInOpen, false);
  const query = h.page.onCheckInTap();
  assert.equal(h.requests.at(-1).url, "/api/mini/membership");
  h.reply({ membership: { ...member, checkIn: claimed, points: 116 } }); await query;
  assert.equal(h.page.data.membership.points, 116);
  assert.equal(h.page.data.membership.checkIn.claimed, true);
  assert.equal(h.page.data.checkInError, "");
  assert.equal(h.requests.filter(r => r.method === "POST").length, 1);
});

test("server midnight refresh and stale-day responses never trigger automatic next-day awards", async () => {
  const h = harness();
  await h.start({ ...member, checkIn: claimed });
  const timer = [...h.timers.values()][0];
  assert.equal(timer.ms, today.resetAfterMs + 250);
  h.page.onOpenCheckIn();
  assert.equal(h.page.data.checkInOpen, true);
  const next = timer.fn();
  assert.equal(h.page.data.checkInOpen, false);
  const reset = { ...today, day: "2026-12-30", days: 1, reward: 2, tomorrow: 4 };
  h.reply({ membership: { ...member, checkIn: reset } });
  await next;
  assert.equal(h.page.data.membership.checkIn.reward, 2);
  assert.equal(h.requests.filter(r => r.method === "POST").length, 0);
  const sent = h.page.onCheckInTap();
  assert.equal(h.requests.at(-1).data.day, reset.day);
  h.reply({ error: "日期已变化" }, 409); await tick();
  assert.equal(h.requests.at(-1).method, "GET");
  h.reply({ membership: { ...member, checkIn: { ...today, day: "2026-12-31" } } });
  await sent;
  assert.equal(h.page.data.membership.checkIn.reward, 1);
  assert.match(h.messages.at(-1), /重新签到/);
  assert.equal(h.requests.filter(r => r.method === "POST").length, 1);
  h.page.onUnload();
  assert.equal(h.timers.size, 0);
});

test("capped and limited states, invalid payloads, stale logins and hidden pages cannot fabricate credit", async () => {
  for (const checkIn of [{ ...today, limited: true, reward: 0, tomorrow: 1 }, { ...claimed, days: 50, reward: 32, tomorrow: 32 },
    undefined, { ...today, day: "" }, { ...today, reward: 33 }, { ...today, claimed: true }]) {
    const h = harness();
    await h.start({ ...member, checkIn });
    h.page.onOpenCheckIn();
    assert.equal(h.page.data.checkInOpen, checkIn?.days === 50);
    h.page.onCheckInTap();
    assert.equal(h.requests.length, 2);
    if (checkIn?.days === 50) assert.ok(h.page.data.membership.checkIn.steps.every(s => s.done));
    else if (!checkIn?.limited) assert.equal(h.page.data.membership.checkIn, null);
  }
  for (const mode of ["hide", "login"]) {
    const h = harness();
    await h.start();
    const sent = h.page.onCheckInTap();
    if (mode === "hide") h.page.onHide();
    else h.change();
    h.reply({ credited: 1, points: 152, checkIn: claimed });
    await sent;
    assert.equal(h.messages.length, 0);
    assert.equal(h.page.data.membership?.points, mode === "hide" ? 115 : undefined);
    assert.equal(h.timers.size, 0);
  }
});

test("records use Shanghai month headings, signed reasons, cursor pages with no repeated heading, and empty filters", async () => {
  const h = harness(history);
  const first = h.page.onShow();
  assert.equal(h.requests[0].url, "/api/mini/points-history");
  assert.deepEqual({ ...h.requests[0].data }, { direction: "all" });
  h.reply({ points: 12002, entries: [row], nextCursor: "next" });
  await first;
  assert.equal(h.page.data.points, "12,002");
  const [item] = h.page.data.chunks[0].rows;
  assert.equal(item.month, "2027 年 1 月");
  assert.equal(item.date.trim(), "01-01  00:01");
  assert.equal(item.title, "每日签到");
  assert.equal(item.reason, "连续第 1 天");
  const more = h.page.onReachBottom();
  h.page.onReachBottom();
  assert.equal(h.requests.length, 2);
  assert.deepEqual({ ...h.requests[1].data }, { direction: "all", cursor: "next" });
  h.reply({ points: 12002, nextCursor: "", entries: [
    { ...row, kind: "gift", reason: " 会员礼 " },
    { ...row, kind: "order", createdAt: "2026-12-31T15:59:59Z", orderNo: "MF-100" },
    { ...row, kind: "legacy", createdAt: "", orderNo: "MF-001" },
  ] });
  await more;
  const rows = h.page.data.chunks[1].rows;
  assert.deepEqual(Array.from(rows, r => r.newMonth), [false, true, true]);
  assert.deepEqual(Array.from(rows, r => r.reason), ["会员礼", "订单 MF-100", "订单 MF-001"]);
  h.page.onToggleRules();
  assert.equal(h.page.data.showRules, true);
  const out = h.page.onFilterTap({ currentTarget: { dataset: { direction: "out" } } });
  assert.equal(h.page.data.chunks.length, 0);
  assert.equal(h.page.data.showRules, false);
  assert.deepEqual({ ...h.requests.at(-1).data }, { direction: "out" });
  h.reply({ points: 12002, entries: [], nextCursor: "" }); await out;
  assert.equal(h.page.data.hasMore, false);
  h.page.onBackTap();
  assert.deepEqual(h.visited, ["pages/account/index"]);
});

test("late filter replies, hide and cross-session history replies cannot merge different people's records", async () => {
  const h = harness(history);
  const valid = { points: 9, entries: [row], nextCursor: "next" };
  const first = h.page.onShow();
  const second = h.page.onFilterTap({ currentTarget: { dataset: { direction: "in" } } });
  h.reply({ ...valid, points: 88 }, 200, h.requests[0]);
  h.reply(valid); await Promise.all([first, second]);
  assert.equal(h.page.data.points, "9");
  const more = h.page.onReachBottom();
  h.requests.at(-1).fail(); await more;
  assert.equal(h.page.data.chunks.length, 1);
  assert.match(h.page.data.error, /网络/);
  const retry = h.page.onRetry();
  h.change();
  h.reply(valid); await retry;
  assert.equal(h.page.data.chunks.length, 0);
  assert.equal(h.page.data.points, "");
  const refresh = h.page.onPullDownRefresh();
  h.page.onHide(); h.reply(valid);
  await refresh;
  assert.equal(h.stopped, 1);
  assert.equal(h.page.data.chunks.length, 0);
  assert.equal(h.page.data.points, "");
  const visible = h.page.onShow();
  h.reply({ ...valid, entries: [{ ...row, points: "32" }] });
  await visible;
  assert.match(h.page.data.error, /未能核实/);
});

test("overstated or malformed claim responses are reconciled against the current balance before any success notice", async () => {
  for (const result of [
    { checkIn: today, credited: 1, points: 999 }, { checkIn: claimed, credited: 32, points: 999 },
    { checkIn: claimed, credited: 1, points: -10 }, { checkIn: claimed, points: 999 },
  ]) {
    const h = harness();
    await h.start();
    const sent = h.page.onCheckInTap();
    h.reply(result);
    await tick();
    assert.equal(h.messages.length, 0);
    assert.equal(h.requests.at(-1).url, "/api/mini/membership");
    h.reply({ membership: member });
    await sent;
    assert.equal(h.page.data.membership.points, 115);
    assert.equal(h.page.data.membership.checkIn.claimed, false);
    assert.match(h.messages.at(-1), /请重试/);
  }
});

test("failed load-more after a login switch removes the old entries even without an HTTP response", async () => {
  const h = harness(history);
  const first = h.page.onShow();
  h.reply({ points: 100, entries: [row], nextCursor: "next" });
  await first;
  const more = h.page.onReachBottom();
  h.change();
  h.requests.at(-1).fail();
  await more;
  assert.equal(h.page.data.chunks.length, 0);
  assert.equal(h.page.data.points, "");
});
