// Local isolated PostgreSQL only. Requires a built UI, Docker and Chrome.
// --phone selects a small touch viewport. --webkit exercises the iPhone flow.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { chromium, webkit, devices } from "playwright-core";
import { preview } from "vite";
import { startRosterFixture } from "../server/test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "../server/test-support/stock-pricing-fixture.mjs";
import { transferRoster, transferTestImage } from "../server/test-support/transfer-photo-fixture.mjs";

const safari = process.argv.includes("--webkit");
const phone = safari || process.argv.includes("--phone");
const out = "output/playwright/transfer-slips/" + (safari ? "webkit" : phone ? "phone" : "desktop");
await mkdir(out,{recursive:true});
await access("dist/index.html");
assert.match(process.env.DOCKER_HOST || execFileSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],{encoding:"utf8"}),/^unix:\/\//);
const button = (p,name) => p.getByRole("button",{name,exact:typeof name === "string"});
const dialog = (p,name) => p.getByRole("dialog",{name,exact:true});
const image = n => ({name:"handover-"+n+".png",mimeType:"image/png",buffer:transferTestImage(n)});
let cleanup, frontend, browser, url, current;
const failures = [];

async function login(uid) {
  const c = await browser.newContext({
    ...(phone ? {...devices["iPhone 15"],viewport:{width:375,height:812},deviceScaleFactor:1} : {viewport:{width:1366,height:820}}),
    timezoneId:"Asia/Shanghai",locale:"zh-CN",acceptDownloads:true,
  });
  const p = await c.newPage();
  current = p;
  p.setDefaultTimeout(7000);
  p.on("pageerror",e => failures.push(e.message));
  p.on("response",r => {
    const {pathname} = new URL(r.url());
    if (pathname.startsWith("/api/") && r.status() >= 400) failures.push([r.status(),pathname]);
  });
  await p.goto(url);
  await p.getByRole("textbox",{name:"用户名"}).fill("member"+uid);
  await p.locator("input[type=password]").fill(PRICING_TEST_PASSWORD);
  await button(p,"登录后台").click();
  await p.getByText("员工登录").waitFor({state:"hidden"});
  if (phone) await button(p,"打开菜单").click();
  await button(p,"日常管理").click();
  await button(p,/移缸在途/).first().waitFor();
  return p;
}
async function expand(p,name) {
  const group = button(p,new RegExp(name+"测试缸")).first();
  if (await group.getAttribute("aria-expanded") !== "true") await group.click();
}
async function capture(p,name,scope,footer) {
  await scope.waitFor();
  await scope.evaluate(node=>Promise.all(node.getAnimations().map(x => x.finished.catch(() => {}))));
  const metrics = await scope.evaluate(node => ({ width:node.clientWidth, overflow:node.scrollWidth-node.clientWidth, left:node.getBoundingClientRect().left,
    bottom:node.getBoundingClientRect().bottom, right:node.getBoundingClientRect().right, w:innerWidth,h:innerHeight }));
  await p.screenshot({path:out+"/"+name+".png"});
  assert.ok(metrics.overflow < 3 && metrics.left >= -1 && metrics.bottom <= metrics.h+1 && metrics.right <= metrics.w+1,JSON.stringify(metrics));
  if (footer) assert.ok(await footer.evaluate(node=>{
    const b=node.getBoundingClientRect();
    return b.bottom <= innerHeight+1 && b.left >= -1 && b.top>0 && b.right<=innerWidth+1;
  }),name+" action not visible");
}
try {
  const app = await startRosterFixture({after:fn => {cleanup=fn;}},state => {
    transferRoster(state);
    state.personnel[1].name = "示例签发员";
    state.sites = state.sites.slice(0,2);
    state.stock = state.stock.filter(f => f.id!=="old");
    state.tankGroups[0].name = "南京测试缸";
    state.tankGroups[1].name = "江阴测试缸";
  },undefined,{records:true});
  assert.match(app.base,/^http:\/\/127\.0\.0\.1:\d+\/?$/);
  frontend = await preview({root:process.cwd(),logLevel:"error",preview:{host:"127.0.0.1",port:0,proxy:{"/api":app.base,"/uploads":app.base}}});
  url = frontend.resolvedUrls.local[0];
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  browser = safari ? await webkit.launch() : await chromium.launch({channel:"chrome"});
  const p=await login(1);
  await expand(p,"南京");
  await button(p,"批量操作").click();
  await button(p,"全选").first().click();
  await button(p,"签发移缸").click();
  const form=dialog(p,"签发移缸");
  assert.ok(await button(form,"确认签发").isDisabled());
  await form.getByRole("radio",{name:"南京"}).check();
  assert.ok(await button(form,"确认签发").isEnabled());
  assert.equal(await form.locator('input[type=file]').count(),0);
  await form.getByRole("radio",{name:"江阴"}).check();
  const submit = button(form,"确认签发并出单");
  assert.ok(await submit.isDisabled());
  const camera=form.locator("input[capture=environment]"), album=form.locator("input[multiple]");
  await camera.setInputFiles(image(1));
  await form.getByText("1 / 12 张",{exact:true}).waitFor();
  assert.ok(await submit.isDisabled());
  await p.route("**/api/stock/transfer-slips/photos",route => route.abort(),{ times:1 });
  await camera.setInputFiles(image(2));
  await button(form,"重试").waitFor();
  assert.ok(await submit.isDisabled());
  await button(form,"重试").click();
  await form.getByText("2 / 12 张",{exact:true}).waitFor();
  assert.ok(await submit.isEnabled());
  await album.setInputFiles(image(2));
  await form.getByText(/和已选照片重复/).waitFor();
  assert.ok(await submit.isDisabled());
  await button(form,"移除第 3 张出库照片").click();
  await album.setInputFiles(Array.from({length:11},(_,i) => image(i+12)));
  await form.getByText(/还能添加 10 张/).waitFor();
  await album.setInputFiles([image(3), image(4),image(5)]);
  await form.getByText("5 / 12 张",{exact:true}).waitFor();
  await button(form,"移除第 3 张出库照片").click();
  await form.getByText("4 / 12 张",{exact:true}).waitFor();
  await form.locator("textarea").fill("分两箱运输，到场后按编号核对。");
  await form.locator("textarea").blur();
  await form.locator("textarea").evaluate(node => {node.parentElement.parentElement.scrollTop=0;});
  await capture(p,"issue",form,submit);
  if (phone) {
    for (const [width,height] of [[320,568],[640,375]]) {
      await p.setViewportSize({width,height});
      await capture(p,"issue-"+width,form,submit);
    }
    await p.setViewportSize({width:375,height:812});
  }
  await submit.click();
  const detail = dialog(p,"移缸出库单");
  await button(detail,"查看照片 4").waitFor();
  await capture(p,"outbound",detail,button(detail,"导出 PDF"));
  const no = await detail.getByText(/^YC-/).first().innerText();
  await button(detail,"补拍照片").click();
  await detail.locator("input[multiple]").setInputFiles([image(6),image(7)]);
  await detail.getByText("6 / 12 张",{exact:true}).waitFor();
  await button(detail,"保存 2 张照片").click();
  await button(detail,"查看照片 6").click();
  const gallery=dialog(p,"出库照片 · 1 / 6");
  await gallery.locator("img").waitFor();
  await button(gallery,"下一张").click();
  await dialog(p,"出库照片 · 2 / 6").locator("img").waitFor();
  await button(dialog(p,"出库照片 · 2 / 6"),"关闭弹窗").click();
  const [file] = await Promise.all([p.waitForEvent("download"),button(detail,"导出 PDF").click()]);
  await file.saveAs(out+"/handover.pdf");
  assert.match(file.suggestedFilename(),/YC-.*pdf$/);
  await button(detail,"关闭").click();
  await button(p,/移缸在途/).first().click();
  const pool=dialog(p,"移缸在途");
  await pool.getByRole("tab",{name:"移缸出库单"}).click();
  await pool.getByLabel("搜索移缸出库单").fill(no);
  await pool.getByText(no,{exact:true}).waitFor();
  await capture(p,"slips",pool,button(pool,"关闭"));
  await p.context().close();
  const receiver=await login(4);
  await expand(receiver,"江阴");
  await button(receiver,"签收入缸").first().click();
  const receipt = dialog(receiver,"签收入缸");
  await receipt.getByLabel("搜索在途鱼").fill(no);
  await button(receipt,"出库单 "+no).first().click();
  const copy=dialog(receiver,"移缸出库单");
  await button(copy,"查看照片 6").waitFor();
  assert.equal(await button(copy,"补拍照片").count(),0);
  await button(copy,"关闭").click();
  await receipt.getByRole("checkbox").first().check();
  await capture(receiver,"receive",receipt,button(receipt,"确认签收 1 条"));
  await button(receipt,"确认签收 1 条").click();
  await receipt.getByText("符合筛选 1 / 全部 1 条").waitFor();
  assert.equal(await receipt.getByRole("checkbox").count(),1);
  await button(receipt,"关闭").click();
  const token = await app.login(4);
  const slip=(await app.request("/api/stock/transfer-slips?no="+no,token)).body.slip;
  assert.deepEqual([slip.total,slip.received,slip.photoCount],[2,1,6]);
  // The order picker exposes a second entry point for issuing one fish.
  if (phone) await button(receiver,"打开菜单").click();
  await button(receiver,"订单管理").click();
  await button(receiver,"新建订单").first().click();
  await receiver.locator("[data-source]").first().click();
  await button(receiver,"添加商品").first().click();
  const picker=dialog(receiver,"选择商品");
  await picker.getByPlaceholder(/搜索场地/).fill("FOREIGN");
  await picker.getByTitle("单击选择，双击查看/修改").first().dblclick();
  await button(receiver,"签发移缸").last().click();
  const single=dialog(receiver,"签发移缸");
  assert.ok(await button(single,"确认签发").isDisabled());
  await single.getByRole("radio",{name:"南京"}).check();
  const confirm=button(single,"确认签发并出单");
  assert.ok(await confirm.isDisabled());
  await single.locator("input[multiple]").setInputFiles([image(9),image(10)]);
  await single.getByText("2 / 12 张",{exact:true}).waitFor();
  await capture(receiver,"picker",single,confirm);
  await confirm.click();
  const newSlip=dialog(receiver,"移缸出库单");
  await button(newSlip,"查看照片 2").waitFor();
  assert.notEqual(await newSlip.getByText(/^YC-/).first().innerText(),no);
  assert.deepEqual(failures,[]);
  console.log("PASS",out,"site choice, 2 separate camera files, retry, duplicates, album limit, removal, append, gallery, PDF, lookup, partial receipt and order picker");
} catch (error) {
  if(current && !current.isClosed()) {
    await current.screenshot({path:out+"/failure.png"}).catch(()=>{});
    console.error((await current.locator("body").innerText()).slice(-720),failures);
  }
  throw error;
} finally {await browser?.close();await frontend?.close();await cleanup?.();}
