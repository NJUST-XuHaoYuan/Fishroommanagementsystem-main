// Run after pnpm run build. Uses a fresh local database, never a configured
// site or a real account. --webkit runs the small-screen checks with WebKit.
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { preview } from "vite";
import { chromium, webkit, devices } from "playwright-core";
import { startRosterFixture } from "../server/test-support/roster-fixture.mjs";
import { paymentProofFixture, PRICING_TEST_PASSWORD } from "../server/test-support/payment-proof-fixture.mjs";
import { transferTestImage } from "../server/test-support/transfer-photo-fixture.mjs";
import { businessDate } from "../server/business-calendar.mjs";

const date = businessDate();
const clock = Date.parse(date + "T00:25:00+08:00");
const useWebKit = process.argv.includes("--webkit");
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" }).first();
const proofPath = "/api/orders/payment-proof/detail";
const failures = [];
const requests = new WeakMap();
function seed(state) {
  const template = paymentProofFixture().state;
  state.systemSettings = template.systemSettings;
  state.personnel[3].permissions = {};
  state.customers = [{ id:"qa-b", name:"合成客户", customerType:"B", source:"线下", addedDate:date }];
  state.stock = Array.from({length:125}, (_, i) => ({
    ...state.stock[0], id:"fish"+i, code:"QA"+i, sold:i<3,
    ...(i === 120 ? {offTankTreatment:{ id:"qa-bucket", bucketNo:"12", siteId:"nanjing" }} : {}),
    ...(i === 124 ? {siteId:"jiangyin", batchId:"batch-j", subTankId:"tank-j"} : {}),
  }));
  state.orders = state.stock.slice(0,3).map((fish,i) => ({
    ...template.orders[0], id:"order"+i, orderNo:"QA-00"+i, date, plannedShipDate:date, customerId:"qa-b",
    status:i === 0 ? "completed" : "pending", contactPersonnelId:i===2?"p2":"p1", contactPerson:i===2?"小夏":"小林",
    items:[{stockItemId:fish.id, fishCode:fish.code, productId:fish.productId, price:100}], payments:[],
  }));
  state.shipments = [{ id:"shipped",orderId:"order0",siteId:"nanjing",status:"delivered",shipMethod:"express",
    itemStockIds:["fish0"],carrier:"顺丰",shipDate:date }];
  const outgoing = Array.from({ length:54 }, (_, i) => ({ ...state.stock[0], id:"out-"+i, code:"", sold:true }));
  state.stock.push(...outgoing);
  state.orders.push({ ...state.orders[1], id:"out-order", orderNo:"QA-RETURN", status:"shipped",
    items:outgoing.map(fish => ({ stockItemId:fish.id, productId:fish.productId, price:100 })) });
  state.shipments.push({ id:"out-batch", orderId:"out-order", siteId:"nanjing", status:"outbound",
    shipMethod:"express", itemStockIds:outgoing.map(fish => fish.id), carrier:"顺丰" });
  for (const [id, count] of [["damage",54], ["deliver",2], ["race",2], ["double",2]]) {
    const fish = outgoing.slice(0,count).map((row,i) => ({ ...row, id:id+"-"+i }));
    state.stock.push(...fish);
    state.orders.push({ ...state.orders[1], id, orderNo:"QA-"+id.toUpperCase(), status:"shipped",
      items:fish.map(item => ({ stockItemId:item.id, productId:item.productId, price:100 })) });
    state.shipments.push({ id:"batch-"+id, orderId:id, siteId:"nanjing", status:"shipped",
      shippedAt:date+"T07:00:00+08:00", shipDate:date, trackingNo:"QA-"+id,
      shipMethod:"express", itemStockIds:fish.map(item => item.id), carrier:"顺丰" });
  }
  delete state.logs;
  state.lossRecords = []; state.operationLogs = [];
  state.notifications = [{ id:"proof-notice", type:"payment_proof", status:"completed", notificationRole:"requester",
    recipientUsername:"member0", siteId:"nanjing", orderId:"order1", orderNo:"QA-001",
    title:"付款凭证测试通知", message:"核对审批结果", readAt:"", createdAt:date+"T00:15:00+08:00" }];
}

async function login(browser, url, uid, phone = false) {
  const context = await browser.newContext({
    ...(phone ? {...devices["iPhone 15"], viewport:{width:375,height:812}, deviceScaleFactor:1} : {viewport:{width:1440,height:900}}),
    timezoneId:"Asia/Shanghai", locale:"zh-CN",
  });
  const p = await context.newPage();
  const paths = [];
  requests.set(p, paths);
  p.on("request", request => paths.push(new URL(request.url()).pathname));
  p.setDefaultTimeout(8000);
  p.on("pageerror", e => failures.push(e.message));
  p.on("response", r => {
    const {pathname} = new URL(r.url());
    if (pathname.startsWith("/api/") && r.status() >= 400) failures.push([r.status(),pathname]);
  });
  await p.clock.setFixedTime(new Date(clock));
  await p.goto(url);
  await p.getByRole("textbox",{name:"用户名"}).fill("member"+uid);
  await p.locator("input[type=password]").fill(PRICING_TEST_PASSWORD);
  await button(p,"登录后台").click();
  await p.getByText("员工登录").waitFor({state:"hidden"});
  return p;
}
async function visit(p, name, phone = false) {
  if (phone) await button(p,"打开菜单").click();
  await button(p,name).click();
}

async function fishSettings(p, uid, phone) {
  const title = "AI 鱼病分析", path = "/api/fish-analysis/settings";
  assert.ok(!requests.get(p).includes(path));
  if (uid !== 0) {
    if (phone) await button(p,"打开菜单").click();
    assert.equal(await button(p,title).count(),0);
    console.log("PASS fish analysis settings hidden for staff",uid);
    return;
  }
  await visit(p,title,phone);
  const price = p.locator("#analysis-price");
  const submit = button(p,"保存服务设置");
  await price.waitFor();
  assert.equal(await price.inputValue(), phone ? "55" : "50");
  assert.equal(await p.getByRole("switch",{name:"开启小程序分析"}).isDisabled(),true);
  await price.fill("0");
  assert.ok(await submit.isDisabled());
  await price.fill(phone ? "50" : "55");
  p.once("dialog", d => d.accept());
  await submit.click();
  await p.getByText("设置已保存，服务处于关闭状态。").waitFor();
  assert.ok(await submit.isDisabled());
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  console.log("PASS fish analysis price read and write with service closed",phone ? "mobile" : "desktop");
}

// Exercise the real form with synthetic images and controlled API errors only.
async function fishTrialRejections(p, _uid, phone) {
  const trial = "/api/fish-analysis/trial";
  await p.route("**/api/fish-analysis/settings", async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.settings.trialAvailable = true;
    await route.fulfill({ response, json });
  });
  await visit(p, "AI 鱼病分析", phone);
  await p.getByRole("tab", { name: "图文试诊" }).waitFor();
  const photo = { name:"trial.png", mimeType:"image/png", buffer:transferTestImage(1) };
  const description = p.locator("#triage-symptoms");
  const submit = button(p, "开始试诊");
  const text = "两天前开始蹭缸，呼吸正常";
  await p.locator("#triage-files").setInputFiles(photo);
  await description.fill(text);
  p.on("dialog", d => d.accept());
  for (const code of ["TRIAGE_ORIGIN_REJECTED", undefined]) {
    await p.route("**" + trial, route => route.fulfill({ status:403, json:{ ok:false, code } }), { times:1 });
    await submit.click();
    await p.getByText(code ? /照片和文字仍在本页/ : /登录或权限已变化/).waitFor();
    assert.deepEqual(failures.shift(), [403, trial]);
    assert.equal(await description.inputValue(), code ? text : "");
    assert.equal(await button(p, "移除图 1").count(), code ? 1 : 0);
    assert.equal(await submit.isEnabled(), Boolean(code));
  }
  assert.equal(requests.get(p).filter(path => path === trial).length, 2);
  console.log("PASS fish trial keeps photos and text on origin error, clears on lost access", phone ? "mobile" : "desktop");
}

async function notifications(p) {
  const paths = requests.get(p);
  const badge = p.getByLabel("1 条未读站内信").first();
  await badge.waitFor();
  assert.ok(!paths.some(path => /\/(PaymentMethodsView|CategorySettingsView|ShippingCarriersView|WaterQualitySettingsView)-/.test(path)));
  assert.equal(paths.filter(path => path === "/api/notifications").length, 1);
  await visit(p,/^站内信中心/);
  await button(p,"查看付款凭证").waitFor();
  assert.ok(!paths.some(path => path === proofPath || /\/(OrderPaymentProofPanel|NewCustomerApprovalPanel|OrderOwnerAssignment)-/.test(path)));
  let resume;
  const downloading = new Promise(resolve => { resume = resolve; });
  await p.route("**/assets/OrderPaymentProofPanel-*.js", async route => { await downloading; await route.continue(); });
  const read = p.waitForResponse(r => new URL(r.url()).pathname === "/api/notifications/read");
  await button(p,"查看付款凭证").click();
  assert.equal((await read).status(),200);
  const dialog = p.getByRole("dialog");
  try {
    await dialog.getByText("正在加载详情…").waitFor();
    assert.ok(!paths.includes(proofPath));
  } finally { resume(); }
  await dialog.getByText(/尚未上传付款凭证/).waitFor();
  assert.equal(paths.filter(path => path === proofPath).length, 1);
  assert.equal(await button(dialog,"登记收款").count(),0);
  await p.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await badge.waitFor({state:"hidden"});
  console.log("PASS unread badge, inbox, on-demand proof detail and read receipt");
}

async function staleInbox(p) {
  await visit(p,/^站内信中心/,true);
  await p.route("**/assets/OrderPaymentProofPanel-*.js", route => route.abort());
  await button(p,"查看付款凭证").click();
  const dialog = p.getByRole("dialog");
  await dialog.getByText(/页面资源加载失败/).waitFor();
  await button(dialog,"关闭弹窗").click();
  await dialog.waitFor({state:"hidden"});
  await button(p,"查看付款凭证").waitFor();
  assert.ok(!requests.get(p).includes(proofPath));
  await p.unroute("**/assets/OrderPaymentProofPanel-*.js");
  await button(p,"查看付款凭证").click();
  const refreshed = p.waitForEvent("domcontentloaded");
  await button(dialog,"刷新页面").click();
  await refreshed;
  await button(p,"打开菜单").waitFor();
  await visit(p,/^站内信中心/,true);
  await button(p,"查看付款凭证").click();
  await dialog.getByText(/尚未上传付款凭证/).waitFor();
  assert.equal(requests.get(p).filter(path => path === proofPath).length, 1);
  console.log("PASS mobile missing detail asset, inbox preserved, manual refresh restored the panel");
}

async function inventory(p) {
  await visit(p,"日常管理");
  await p.getByText("缸位视图",{exact:true}).first().waitFor();
  await visit(p,"客户管理");
  await button(p,"新增客户").click();
  const field = p.locator("[role=dialog] input[type=date]").first();
  assert.equal(await field.inputValue(), date);
  assert.equal(await field.getAttribute("max"), date);
  await button(p.getByRole("dialog"),"取消").click();
  await field.waitFor({state:"hidden"});
  await visit(p,"库存明细");
  const notes = p.locator("#inventory-adjustment-notes");
  const sites = p.locator('select[aria-label^="切换当前场地"]');
  const open = async site => {
    if (await sites.inputValue() !== site) await sites.selectOption(site);
    await button(p,"盘库调整").click();
    await notes.waitFor();
    assert.equal(await sites.inputValue(), site);
  };
  const close = async () => { await button(p,"关闭").click(); await notes.waitFor({state:"hidden"}); };
  await open("nanjing");
  const route = "**/api/stock/adjustment-draft";
  await p.route(route, r => r.abort());
  await notes.fill("南京续盘");
  await button(p,"关闭").click();
  await p.getByText(/网络异常，未确认/).first().waitFor();
  assert.equal(await notes.inputValue(), "南京续盘");
  await p.unroute(route);
  await close();
  await open("jiangyin");
  assert.equal(await notes.inputValue(), "");
  await notes.fill("江阴续盘"); await close();
  await open("nanjing");
  assert.equal(await notes.inputValue(), "南京续盘");
  await button(p,"增加库存").click();
  assert.equal(await p.locator("[role=dialog] input[type=date]").first().getAttribute("max"), date);
  await button(p,"加入盘库单").click();
  await button(p,"统一提交").click();
  const saved = p.waitForResponse(r => new URL(r.url()).pathname === "/api/stock/save");
  await button(p,"确认提交").click();
  assert.equal((await saved).status(),200);
  await notes.waitFor({state:"hidden"});
  await open("jiangyin");
  assert.equal(await notes.inputValue(), "江阴续盘");
  p.once("dialog", dialog => dialog.accept());
  await button(p,"清除草稿").click();
  await p.getByText("已保存我的江阴盘库草稿").waitFor({state:"hidden"});
  assert.equal(await notes.inputValue(),"");
  await close();
  await visit(p,"鱼单管理");
  await p.getByRole("tab",{name:/按单鱼/}).click();
  assert.equal(await p.getByLabel("筛选鱼只场地").inputValue(),"jiangyin");
  console.log("PASS empty logs, Beijing dates, offline close, site drafts, immediate submission and catalogue");
}

async function maintenance(p) {
  await visit(p,"维护计划",true);
  const writes = [];
  p.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/maintenance-workbench") writes.push(req.postDataJSON());
  });
  await button(p,"新建计划").click();
  const dialog = p.getByRole("dialog");
  const click = name => button(dialog,name).click();
  await click(/南京测试缸/); await click("下一步"); await click("喂食");
  const title = dialog.getByPlaceholder("例如：上午喂食");
  assert.equal(await title.inputValue(),"喂食");
  await click("上一步"); await click("测水质");
  assert.equal(await title.inputValue(),"测水质");
  await title.fill("自定义任务"); await click("上一步"); await click("上一步"); await click("单条鱼");
  assert.equal(await dialog.locator(".mp-target-list button[aria-pressed]").count(),100);
  await dialog.getByLabel("搜索维护对象").fill("qa120");
  await click(/QA120/); await click("单条鱼");
  await dialog.getByText("已选 1 条鱼").waitFor();
  await click("下一步"); await click("治疗");
  assert.equal(await title.inputValue(),"自定义任务");
  await dialog.locator("input[type=time]").fill("17:15");
  await dialog.locator("select").filter({has:p.locator('option[value="daily"]')}).selectOption("daily");
  await click("创建计划");
  await dialog.waitFor({state:"hidden"});
  assert.equal(writes.length, 1);
  assert.equal(writes[0].confirmDuplicate, undefined);
  await button(p,"新建计划").click();
  await click("单条鱼");
  await dialog.getByLabel("搜索维护对象").fill("qa12");
  await click(/QA120/); await click(/QA121/);
  await click("下一步"); await click("治疗");
  await title.fill("确认增加的巡查");
  await dialog.locator("input[type=time]").fill("17:15");
  await dialog.locator("select").filter({has:p.locator('option[value="daily"]')}).selectOption("daily");
  await click("创建 2 个计划");
  const warning = p.getByRole("dialog", {name:"已有相同计划"});
  await warning.waitFor();
  assert.equal(await warning.getByRole("listitem").count(), 1);
  const matched = await warning.getByRole("listitem").innerText();
  assert.match(matched, /QA120/);
  assert.match(matched, /自定义任务/);
  assert.match(matched, /每天 17:15/);
  assert.ok(await warning.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button(warning,"返回检查").click();
  await warning.waitFor({state:"hidden"});
  assert.equal(await title.inputValue(),"确认增加的巡查");
  assert.equal(writes.length, 1);
  await click("创建 2 个计划");
  await button(warning,"仍然创建 2 个计划").click();
  await dialog.first().waitFor({state:"hidden"});
  assert.equal(writes.length, 2);
  assert.equal(writes[1].confirmDuplicate, true);
  assert.equal(writes[1].targets.length, 2);
  await p.getByRole("tab",{name:"待执行"}).click();
  await p.getByText("自定义任务",{exact:true}).first().waitFor();
  assert.equal(await p.getByText("确认增加的巡查",{exact:true}).count(), 2);
  console.log("PASS mobile search beyond first 100, title changes, live bucket, duplicate preview, cancel and batch confirmation");
}

async function openLogistics(p, phone, orderNo) {
  await visit(p,"订单管理",phone);
  await p.getByPlaceholder(/单号.*鱼/).first().fill(orderNo);
  await p.getByText("QA-000",{exact:true}).first().waitFor({state:"hidden"});
  await p.getByText(orderNo,{exact:true}).first().waitFor();
  await p.getByText("详情",{exact:true}).first().click();
  await p.getByRole("tab",{name:/物流/}).first().click();
}

async function cancelOutbound(p, uid, phone) {
  const path = "/api/shipments/cancel";
  const posts = [];
  p.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === path) posts.push(req.postDataJSON());
  });
  await openLogistics(p, phone, "QA-RETURN");
  const original = p.viewportSize();
  await button(p,/待发货出库单/).click();
  const slip = p.locator(".shipment-picking-dialog");
  await button(slip,"下载 PDF 出库单").waitFor();
  for (const width of [639,640,641]) {
    await p.setViewportSize({ width, height:390 });
    await slip.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {})));
    });
    const box = await slip.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, JSON.stringify({ width,box }));
  }
  await p.setViewportSize(original);
  await p.keyboard.press("Escape");
  await slip.waitFor({state:"hidden"});
  await p.getByText("更多操作",{exact:true}).first().click();
  await button(p,"取消出库").click();
  const dialog = p.getByRole("dialog",{name:/取消出库.*回缸核对/});
  const submit = button(dialog,"确认取消出库");
  const fill = button(dialog,"未选项填回原缸");
  const check = dialog.getByRole("checkbox");
  const last = dialog.locator("fieldset").last();
  await fill.waitFor();
  assert.equal(await dialog.locator("fieldset").count(),54);
  await button(last,"合并补录").click();
  await fill.click();
  assert.ok(await submit.isDisabled());
  await button(dialog,"定位第 54 条").click();
  assert.ok(await last.locator("select").evaluate(el => document.activeElement === el));
  await button(last,"回原缸").click();
  assert.ok(await submit.isDisabled());
  assert.equal(await check.isChecked(),false);
  await check.check();
  assert.ok(await submit.isEnabled());
  await button(last,"合并补录").click();
  await button(last,"回原缸").click();
  await dialog.getByText(/去向已修改/).waitFor();
  assert.equal(await check.isChecked(),false);
  await button(dialog,"撤销填入").click();
  await dialog.getByText("已填 1 / 54 条").waitFor();
  await fill.click();
  await dialog.getByText("已填 54 / 54 条").waitFor();
  assert.equal(await dialog.locator("option").count(),0);
  assert.ok(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await check.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  assert.equal(posts.length,0);
  if (phone) {
    await button(dialog,"返回").click();
  } else {
    await check.check();
    const saved = p.waitForResponse(r => new URL(r.url()).pathname === path);
    await submit.click();
    const response = await saved;
    assert.equal(response.status(),200);
    const reply = await response.json();
    assert.deepEqual(reply.orderDelta.shipments.removed, ["out-batch"]);
    assert.equal(reply.returnHistory.stockItemIds.length,54);
    assert.equal(reply.bioRecords,undefined);
    assert.equal(posts.length,1);
    assert.equal(posts[0].confirmedPhysicalReturn,true);
    assert.equal(posts[0].returnItems.length,54);
    assert.ok(posts[0].returnItems.every(row => row.subTankId === "tank-n" && !row.duplicateStockItemId));
  }
  await dialog.waitFor({state:"hidden"});
  console.log("PASS outbound owner, 54 returns, locate, edit, undo and confirmation",uid,phone?"mobile":"desktop");
}

async function receipt(p, uid, phone) {
  const mode = phone ? "damage" : "deliver";
  const path = "/api/shipments/"+mode;
  const posts = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await p.route("**"+path, async route => {
    posts.push(route.request().postDataJSON());
    await gate;
    await route.continue();
  });
  await openLogistics(p, phone, "QA-"+mode.toUpperCase());
  await button(p,"登记收货结果").click();
  let dialog = p.getByRole("dialog",{name:"登记收货结果"});
  let submit = button(dialog,/客户已正常收货/);
  if (mode === "damage") {
    await button(dialog,/收到的鱼有损耗/).click();
    dialog = p.getByRole("dialog",{name:"物流报损处理"});
    await dialog.getByRole("checkbox").first().check();
    await dialog.getByRole("checkbox").last().check();
    await dialog.getByRole("tab",{name:"退款处理"}).click();
    submit = button(dialog,"确认报损退款");
    const amount = dialog.getByRole("spinbutton",{name:"第 54 条退款金额"});
    await amount.fill("119");
    await button(dialog,/去改第 54/).click();
    assert.ok(await submit.isDisabled());
    assert.ok(await amount.evaluate(el => document.activeElement === el));
    await amount.fill("");
    await amount.pressSequentially("0.03");
    assert.equal(await amount.inputValue(),"0.03");
    await amount.blur();
    assert.equal(await amount.inputValue(),"0.03");
    await amount.fill("0.004");
    assert.ok(await submit.isDisabled());
    await amount.fill("");
    const first = dialog.getByRole("spinbutton",{name:"第 1 条退款金额"});
    await first.fill("");
    assert.ok(await submit.isDisabled());
    await button(dialog,/退款合计须大于 0/).click();
    await first.pressSequentially("0.03");
    await amount.fill("98.25");
    await dialog.getByRole("tab",{name:"补发处理"}).click();
    await button(dialog,/去选第 1 条补发鱼/).click();
    await dialog.getByRole("tab",{name:"退款处理"}).click();
    assert.equal(await amount.inputValue(),"98.25");
  }
  assert.equal(posts.length,0);
  p.once("dialog",d => d.accept());
  const saved = p.waitForResponse(r => new URL(r.url()).pathname === path);
  try {
    await submit.click();
    const busy = button(dialog,/正在确认签收|正在提交/);
    await busy.waitFor();
    assert.ok(await busy.isDisabled());
    await busy.evaluate(el => el.click());
    await p.keyboard.press("Escape");
    assert.ok(await busy.isVisible());
  } finally { release(); }
  const response = await saved;
  assert.equal(response.status(),200);
  await dialog.waitFor({state:"hidden"});
  assert.equal(posts.length,1);
  assert.equal(posts[0].shipmentId,"batch-"+mode);
  const { shipment } = await response.json();
  assert.equal(shipment.status,phone ? "damaged" : "delivered");
  if (phone) {
    assert.equal(shipment.damageEvents.length,1);
    assert.equal(shipment.damageRefundAmount,98.28);
    assert.deepEqual(shipment.damageItemStockIds,["damage-0","damage-53"]);
  }
  console.log("PASS slow receipt submission, prevents duplicate requests",uid,mode);
}

async function competingReceipts(app) {
  const [admin, owner] = await Promise.all([app.login(0),app.login(1)]);
  const refund = (token,id,refundAmount) => app.request("/api/shipments/damage",token,{
    shipmentId:"batch-"+id, resolution:"refund", expectedShipmentStatus:"shipped",
    damagedItemStockIds:[id+"-0"], refundAmount,
  });
  const results = await Promise.all([
    app.request("/api/shipments/deliver",admin,{shipmentId:"batch-race"}), refund(owner,"race",34),
    refund(admin,"double",41), refund(owner,"double",58),
  ]);
  for (const i of [0,2]) assert.deepEqual(results.slice(i,i+2).map(r=>r.status).sort(),[200,409]);
  const { shipments, orders } = (await app.pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  const race = shipments.find(s => s.id === "batch-race");
  assert.equal(race.status,results[0].status === 200 ? "delivered" : "damaged");
  assert.equal(race.damageEvents?.length ?? 0,results[0].status === 200 ? 0 : 1);
  const double = shipments.find(s => s.id === "batch-double");
  assert.equal(double.damageEvents.length,1);
  assert.equal(double.damageRefundAmount,results[2].status === 200 ? 41 : 58);
  for (const id of ["race","double","damage","deliver"]) {
    assert.equal(orders.find(o => o.id === id).payments.length,0);
  }
  console.log("PASS concurrent owner and admin PostgreSQL receipts, one committed result per batch");
}

async function cashier(p, uid, phone) {
  const proofs = [];
  p.on("request", request => {
    const {pathname,searchParams} = new URL(request.url());
    if (pathname === proofPath) proofs.push(searchParams.get("orderId"));
  });
  await visit(p,"订单管理",phone);
  await p.getByText("QA-000",{exact:true}).first().waitFor();
  await button(p, phone ? "今天发货" : "今天").click();
  await p.getByText("QA-000",{exact:true}).first().waitFor();
  const search = p.getByPlaceholder(/单号.*鱼/).first();
  for (const id of uid===1 ? [2,1] : [1]) {
    const before = proofs.length;
    const allowed = uid !== 3 && !(uid===1 && id===2);
    await search.fill("QA-00"+id);
    await p.getByText("QA-000",{exact:true}).first().waitFor({state:"hidden"});
    await p.getByText("QA-00"+id,{exact:true}).first().waitFor();
    await p.getByText("详情",{exact:true}).first().click();
    const dialog = p.getByRole("dialog").first();
    const tab = name => dialog.getByRole("tab",{name}).first();
    await tab("收银台").waitFor();
    assert.equal(proofs.length,before);
    const loaded = allowed && p.waitForResponse(r => new URL(r.url()).pathname === proofPath);
    await tab("收银台").click();
    await p.getByText("收付登记",{exact:true}).first().waitFor();
    if (loaded) assert.equal((await loaded).status(),200);
    if (uid===3 || !allowed || uid===2) assert.equal(await button(dialog,"登记收款").count(),0);
    await tab(/^订单/).click(); await tab("收银台").click();
    assert.deepEqual(proofs.slice(before),allowed ? ["order"+id] : []);
    await p.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.equal(await search.inputValue(),"QA-00"+id);
  }
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  console.log("PASS shipment date, cashier permission and filter retention",uid,phone?"mobile":"desktop");
}

await access("dist/index.html");
assert.match(process.env.DOCKER_HOST || execFileSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],{encoding:"utf8"}), /^unix:\/\//);
let cleanup, frontend, desktop, mobile;
try {
  const app = await startRosterFixture({after:fn => { cleanup = fn; }},seed,clock);
  assert.match(app.base,/^http:\/\/127\.0\.0\.1:\d+\/?$/);
  frontend = await preview({ root:process.cwd(), logLevel:"warn", preview:{ host:"127.0.0.1",port:0,
    proxy:{"/api":app.base,"/uploads":app.base} } });
  const url = frontend.resolvedUrls.local[0];
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  desktop = await chromium.launch({channel:"chrome"});
  mobile = useWebKit ? await webkit.launch() : desktop;
  const run = async (uid, phone, fn) => {
    const p = await login(phone ? mobile : desktop,url,uid,phone);
    try { await fn(p,uid,phone); assert.deepEqual(failures,[]); }
    finally { await p.context().close(); }
  };
  await run(0,false,fishSettings);
  await run(0,true,fishSettings);
  await run(1,true,fishSettings);
  await run(2,false,fishSettings);
  await run(0,false,fishTrialRejections);
  await run(0,true,fishTrialRejections);
  await run(0,false,notifications);
  await run(0,true,staleInbox);
  await run(0,false,inventory);
  await run(0,true,maintenance);
  for (const uid of [0,1,2,3]) await run(uid,uid===1 || uid===3,cashier);
  await run(1,true,cancelOutbound);
  await run(1,false,cancelOutbound);
  await run(1,true,receipt);
  await run(1,false,receipt);
  await competingReceipts(app);
} finally {
  await Promise.allSettled([desktop?.close(),useWebKit && mobile?.close()]);
  try { await frontend?.close(); } finally { await cleanup?.(); }
}
