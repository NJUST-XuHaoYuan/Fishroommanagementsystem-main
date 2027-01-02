// Offline UI verification. Set FISHROOM_GALLERY_TEST_RUNTIME to a directory
// with the pinned CPU assets and vectors-v1.bin. No provider is started.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium, webkit, devices } from "playwright-core";
import { startRosterFixture } from "../server/test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD as password } from "../server/test-support/stock-pricing-fixture.mjs";

const runtime = process.env.FISHROOM_GALLERY_TEST_RUNTIME;
assert.ok(runtime,"Provide FISHROOM_GALLERY_TEST_RUNTIME with the verified local index");
const dir=await mkdtemp(join(tmpdir(),"fish-gallery-ui-"));
const shot=process.env.GALLERY_SCREENSHOTS;
const photo=join(dir,"private-name.jpg"), photo2=join(dir,"another.jpg"), clip=join(dir,"private-movie.mp4");
const save = (p,name)=>shot && p.screenshot({path:join(shot,name+".png")});
async function run(phone) {
  const label=phone?"phone":"desktop";
  let browser,frontend,cleanup;
  const state=await startRosterFixture({after(fn){cleanup=fn;}},s=>{
    s.personnel[0].username="admin";
    s.species=[{id:"reef",name:"蓝吊",category:"刺尾鱼科",scientificName:"Paracanthurus hepatus",commonNames:["蓝倒吊"],imageUrl:""}];
    s.speciesCategories=["刺尾鱼科"];
    s.speciesCategoryMajorMap={"刺尾鱼科":"marineFish"};
  },undefined,{triageSocket:join(dir,"unconnected.sock"),galleryRuntime:runtime});
  try {
    frontend=await preview({logLevel:"error",preview:{host:"127.0.0.1",port:0,proxy:{"/api":state.base}}});
    const home=frontend.resolvedUrls.local[0];
    browser=phone ? await webkit.launch() : await chromium.launch({channel:"chrome"});
    const p=await browser.newPage(phone?devices["iPhone 15"]:{viewport:{width:1366,height:900}});
    const button=name=>p.getByRole("button",{name,exact:true});
    const enter=async()=>{ if(phone) await button("打开菜单").click();await button("物种管理").click(); };
    const errors=[],matches=[];
    p.setDefaultTimeout(15000);
    p.on("pageerror",e=>errors.push(e.message));
    p.on("dialog",d=>d.accept());
    await p.route("**/*",async route=>{
      const r=route.request(), u=new URL(r.url());
      if (u.protocol==="blob:" || u.protocol==="data:") return route.continue();
      if (u.origin!==new URL(home).origin || u.pathname==="/api/fish-analysis/trial") {
        errors.push("unexpected request "+u.pathname);
        return route.abort();
      }
      if (u.pathname==="/api/fish-gallery") {
        const body=r.postDataJSON();
        assert.doesNotMatch(r.postData(),/private-name|private-movie|data:|video\/|\.mp4/);
        if (body.action==="match") matches.push(body.files.length);
      }
      return route.continue();
    });
    async function fits(selector) {
      const width=await p.locator(selector).evaluate(el=>({
        page:document.documentElement.scrollWidth>innerWidth+1,
        box:el.scrollWidth>el.clientWidth+1,
        overflow:[...el.querySelectorAll("button,select")].some(b=>b.getBoundingClientRect().right>innerWidth+1),
      }));
      assert.deepEqual(width,{page:false,box:false,overflow:false});
    }
    try {
      await p.goto(home+"#ai/fish-analysis");
      await p.getByRole("textbox",{name:"用户名"}).fill("admin");
      await p.locator("input[type=password]").fill(password);
      await button("登录后台").click();
      await p.getByRole("tab",{name:"海水鱼识别"}).waitFor();
      await enter();
      await button("识鱼图库").first().click();
      await p.locator('input[aria-label="选择图库补图"]').setInputFiles([photo,photo2]);
      await button("加入图库").waitFor();
      const select = (name,value)=>p.getByRole("combobox",{name,exact:true}).selectOption(value);
      await select("阶段","subadult");await select("性别","female");await select("角度","side");
      await save(p,label+"-batch");await fits('[role="dialog"]');
      await button("加入图库").click();
      await p.getByText(/已加入 2 张/).waitFor({timeout:40000});
      await button("改标签").first().waitFor();
      assert.equal(await button("改标签").count(),2);
      await button("改标签").first().click();await select("性别","male");await button("保存标签").click();
      await p.getByText("标签已更新").waitFor();
      await select("筛选性别","female");await p.waitForFunction(()=>document.querySelectorAll('[role="dialog"] img').length===1);
      await save(p,label+"-tagged");await button("关闭弹窗").click();
      await button("本地查图").click();
      await p.getByText("有怀疑的品种？按名称找图核对",{exact:true}).click();
      await p.getByLabel("查找参考品种").fill("蓝倒吊");
      await button("查名称").click();
      await p.getByRole("button",{name:/蓝吊 蓝倒吊/}).click();
      await p.getByText(/共 2 张/).waitFor();
      assert.equal(await button("改标签").count(),0);
      assert.deepEqual(matches,[]);
      await button("关闭弹窗").last().click();
      await p.getByText(/共 2 张/).waitFor({state:"hidden"});
      await button("关闭弹窗").click();
      await p.goto(home+"#ai/fish-analysis");await p.reload();
      await p.getByRole("tab",{name:"海水鱼识别"}).click();
      assert.equal(await button("本地查图").getAttribute("aria-pressed"),"true");
      await save(p,label+"-home");
      await p.locator('input[aria-label="本地查图照片"]').setInputFiles(photo);
      await button("比对当前画面").click();await button("查看图库 蓝吊").waitFor();
      await p.getByText("相似候选，暂不定种",{exact:true}).waitFor();
      await button("查看图库 蓝吊").click();
      await p.getByText(/共 2 张/).waitFor();assert.equal(await button("改标签").count(),0);
      await button("关闭弹窗").click();
      await p.locator('input[aria-label="本地查图视频"]').setInputFiles(clip);
      await button("进 0.1 秒").click();
      const canvas=p.getByTestId("fish-crop");
      await canvas.scrollIntoViewIfNeeded();
      const rect=await canvas.boundingBox();
      await p.mouse.move(rect.x+.12*rect.width,rect.y+.07*rect.height);
      await p.mouse.down();await p.mouse.move(rect.x+.9*rect.width,rect.y+.92*rect.height,{steps:6});await p.mouse.up();
      await button("比对选区").waitFor();await save(p,label+"-crop");
      await button("加入对比（0/3）").click();
      await button("进 0.1 秒").click();
      await p.waitForFunction(()=>{const el=document.querySelector("#fish-identify-panel video");return el && !el.seeking && el.readyState>1;});
      await button("加入对比（1/3）").click();await button("比对已选 2 张").click();
      await button("查看图库 蓝吊").waitFor();
      await p.getByText("入选 2/2 张",{exact:true}).waitFor();
      await fits("#fish-identify-panel");await save(p,label+"-answer");
      if (phone) {await p.setViewportSize({width:320,height:568});await fits("#fish-identify-panel");}
      assert.deepEqual(matches,[1,2]);
      await button("清空重选").click();
      assert.equal(await p.getByRole("img",{name:"本次查图原片"}).count(),0);
      await enter();await button("识鱼图库").first().click();
      await button("移除").first().click();await p.getByText("已从图库移除").waitFor();
      await p.getByText(/共 1 张/).waitFor();
      assert.equal((await state.pool.query("SELECT count(*) FROM fish_gallery_photos")).rows[0].count,"1");
      assert.deepEqual(errors,[]);
      console.log("PASS",label,"photos, labels, filter, crops, two frames, match, private gallery, removal, no external requests");
    } catch(e) {
      await save(p,label+"-failed");
      console.error(label,errors.slice(0,3),(await p.locator("body").innerText()).slice(-600));
      throw e;
    }
  } finally {await browser?.close();await frontend?.close();await cleanup?.();}
}
try {
  if (shot) await mkdir(shot,{recursive:true});
  for (const [filter,opts] of [["testsrc2",["-frames:v","1",photo]],["testsrc",["-frames:v","1",photo2]],
    ["testsrc2",["-t","3","-c:v","libx264","-pix_fmt","yuv420p",clip]]]) {
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",filter+"=size=480x320:rate=12","-threads","1",...opts]);
  }
  for (const phone of [false,true]) await run(phone);
} finally {await rm(dir,{recursive:true,force:true});}
