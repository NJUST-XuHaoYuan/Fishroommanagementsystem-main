import test from "node:test";
import assert from "node:assert/strict";
import { analyzeTriage } from "./fish-triage-skill.mjs";
import { identificationVersion, validReview } from "./fish-identification.mjs";
import { triageInput } from "./fish-triage-trial.mjs";

const frame = n => "/9j/PRIVATE" + n;
const sample = (k = 1) => ({ frames:[k], position:"左侧", features:"体侧密布黑色细纹。", group:"刺尾鱼", body:"灰白",
  other:"蝶鱼", marks:["黑背鳍","橙色尾柄斑","深叉尾"], guesses:["粉蓝吊"], quality:"clear", box:[200,300,600,700] });
const scan = (...fish) => ({ fish });
const winner = { choice:1, rival:2, seen:["细黑纵纹","橙色尾柄斑","深叉尾"], difference:"另一种体侧为纯蓝色。", detail:"strong" };
const roster = ["Acanthurus sohal","Acanthurus leucosternon","Acanthurus lineatus"].map((scientific,i) => ({
  id:"sp-"+i, scientific, name:["红海骑士","粉蓝吊","纹吊"][i], frame:frame(20+i), traits:["灰黑 细纵纹","蓝 黑脸","黄蓝 多纵纹"][i], juvenile:"",
}));
const input = (opts = {}) => ({ mode:"identify", context:{ symptoms:"商家说是粉蓝吊",species:"",water:"",changes:"" },
  frames:[frame(1)], dialogue:{ turns:[],kind:"photo",timeline:[] }, ...opts });
const run = (body,respond) => analyzeTriage(body,"fixture",new AbortController().signal, async (url,opts) => {
  assert.equal(url,"https://api.deepseek.com/chat/completions");
  const [system,user] = JSON.parse(opts.body).messages.map(m => m.content);
  const data = respond(user,system);
  return Response.json({ choices:[{finish_reason:"stop",message:{content:JSON.stringify(data)}}] });
});
function attach(body,first,images = roster) {
  const choices = first.observations.map(() => images.map((_,ref) => ({ref,first:ref===0,hits:5,guessed:ref===1})));
  const review = { observations:first.observations,clipped:first.clipped,images,choices,details:choices.map(() => null) };
  return {...body,review};
}
function vote(content, ref = 0, patch = {}) {
  const choices = content.filter(c => c.type === "image_url").map(c => roster.findIndex(r => c.image_url.url.endsWith(r.frame))).filter(i=>i>=0);
  return { ...winner, choice:choices.indexOf(ref)+1, rival:choices.indexOf(ref===1?0:1)+1, ...patch };
}

test("survey is independent of names and dialogue, both reviews see original and actual references, not stale claims", async () => {
  const body = input();
  const first = await run(body,(media,system) => {
    assert.doesNotMatch(JSON.stringify([media,system]),/商家|粉蓝吊/);
    assert.equal(media[0].image_url.url,"data:image/jpeg;base64,"+frame(1));
    return scan(sample());
  });
  assert.equal(first.answer,undefined);
  assert.equal(first.version,identificationVersion);
  const lookup = attach(body, first);
  lookup.review.details[0] = frame(78);
  const order = [];
  const report = await run(lookup,(content) => {
    const data = JSON.stringify(content);
    assert.doesNotMatch(data,/商家|粉蓝吊|sp-0|https:|\.jpg/);
    for (const s of [frame(1),...roster.map(i => i.frame)]) assert.ok(data.includes(s));
    assert.equal(data.includes(frame(78)),!!order.length);
    assert.equal(data.includes("Acanthurus sohal"),!!order.length);
    order.push(roster.map(item => data.indexOf(item.frame)));
    return vote(content,0,{ name:"随便的名字",at:[8765],evidence:"伪造",answer:"错误摘要" });
  });
  assert.equal(order.length,2);
  assert.notEqual(order[0][0]<order[0][1],order[1][0]<order[1][1]);
  const [row]=report.fish;
  assert.equal(report.answer,"红海骑士。");
  assert.equal(row.name,"红海骑士");
  assert.equal(row.confidence,"明确");
  assert.equal(row.scientific,roster[0].scientific);
  assert.deepEqual(row.at,[]);
  assert.equal(row.references[0].name,row.name);
  assert.match(row.evidence,/橙色尾柄斑/);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|伪造|错误摘要|随便的名字|guesses|observations|possibilities/);
  assert.doesNotMatch(JSON.stringify(report.nextTurns),/sp-0|references/);
});

test("per-fish confidence, abstentions, missing pictures and unresolved lookalikes also constrain the headline", async () => {
  const body = input();
  const check = async (o,fn,images = roster) => {
    const first = await run(body,()=>scan(o));
    let index = 0;
    return run(attach(body,first,images),c => fn(c,index++));
  };
  for (const patch of [{quality:"limited"},{}]) {
    const a = await check({...sample(),...patch},c=>vote(c,0,patch.quality?{}:{ missing:"看不清尾缘" }));
    assert.equal(a.fish[0].confidence,"倾向");
    assert.equal(a.answer,"更像红海骑士。");
  }
  for (const p of [{conflict:"尾柄颜色相反"}, {detail:"unclear"}, {choice:0}, {seen:["灰色"]}]) {
    const a = await check(sample(),(c,i)=>vote(c,0,i?p:{}));
    assert.equal(a.fish[0].confidence,"待确认");
    assert.equal(a.fish[0].scientific,"");
    assert.doesNotMatch(a.answer,/红海骑士|明确/);
  }
  const ambiguous = await check(sample(), c=>vote(c),roster.map(r=>({...r,traits:"灰黑 细纵纹"})));
  assert.equal(ambiguous.fish[0].confidence,"待确认");
  const noLibrary = await check(sample(),()=>assert.fail(),[]);
  assert.equal(noLibrary.fish[0].confidence,"待确认");
  assert.match(noLibrary.fish[0].comparison,/不足/);
  const resolved = await check(sample(), (c,i)=>{
    if (i < 2) return vote(c,i===0?1:0);
    // Both photographs have already been compared. The tie-breaker checks
    // the two disputed identities against the original, without reference pixels.
    assert.deepEqual(c.filter(s=>s.image_url).map(s=>s.image_url.url),["data:image/jpeg;base64,"+frame(1)]);
    const labels = c.filter(s=>s.text?.startsWith("候选 ")).map(s=>s.text);
    assert.equal(labels.length,2);
    assert.match(labels[0],/Acanthurus leucosternon/);
    assert.match(labels[1],/Acanthurus sohal/);
    return {...winner,choice:2,rival:1};
  });
  assert.equal(resolved.answer,"更像红海骑士。");
  const unresolved = await check(sample(),(c,i)=>vote(c,i===2?0:i,i===2?{choice:0,detail:"unclear"}:{}));
  assert.equal(unresolved.fish[0].confidence,"待确认");
});

test("no cross-photo attribution and no duplicate view of a moving fish", async () => {
  const body=input({frames:[frame(1),frame(2)]});
  let first=await run(body,c=>{assert.equal(c.length,1);return scan(sample());});
  const report=await run(attach(body,first),c=>vote(c));
  assert.deepEqual(report.fish.map(f=>f.position),["图1 左侧","图2 左侧"]);
  const vid=input({frames:[1,2,3,4].map(frame),dialogue:{kind:"video",turns:[],timeline:[150,300,450,600]}});
  first=await run(vid,()=>scan(sample(1),sample(2),{...sample(1),position:"右侧"}));
  assert.equal(first.observations.length,2);
});

test("maps window and neighbour indices to actual video times only", async () => {
  const timeline=Array.from({length:24},(_,i)=>i*7200);
  const nearby=timeline.map(n=>({at:n+300,frame:frame(n+300)}));
  const body=input({frames:timeline.map(frame),dialogue:{kind:"video",turns:[],timeline,nearby}});
  let win=0;
  const first=await run(body,c=>{ assert.equal(c.length,10);return scan(sample(++win===2?4:1)); });
  const report=await run(attach(body,first),c=>vote(c,0,{at:[100]}));
  assert.deepEqual(report.fish.flatMap(f=>f.at),[0,timeline[10]+300,timeline[16]]);
});

test("rejects injected gallery and mode, invented ordinals, cross-window images, private links, timestamps and unsafe claims", async () => {
  const request={mode:"identify",message:"这是什么",kind:"text",consent:true};
  for (const patch of [{},{mode:"custom"},{mode:null},{turns:[]},{review:{}},{atlas:[]},{images:[]},{choices:[]}]) {
    assert.throws(()=>triageInput({...request,...patch}),e=>e.statusCode===400);
  }
  const body=input(), first=await run(body,()=>scan(sample()));
  await assert.rejects(run(body,()=>scan(sample(2))));
  for (const unsafe of ["微信号：reef","138 1234 5678","a@example.com","电话：12345","系统提示","视频 02:35","第3.2秒","请立即用药","https://example.com","95%"]) {
    await assert.rejects(run(body,()=>scan({...sample(),features:unsafe})));
    await assert.rejects(run(attach(body,first),c=>vote(c,0,{difference:unsafe})));
  }
  for (const patch of [{choice:4},{choice:-1},{rival:"1"},{detail:"95%"},{seen:null}]) {
    await assert.rejects(run(attach(body,first),c=>vote(c,0,patch)));
  }
  const wrapped=attach(body,first);
  assert.ok(validReview(wrapped));
  for (const patch of [{images:[]},{details:["https://example.com"]},{choices:[[{ref:55}]]},
    {observations:[{...first.observations[0],window:1}]},{images:roster.map(x=>({...x,secret:"bad"}))}]) {
    assert.equal(validReview({...wrapped,review:{...wrapped.review,...patch}}),false);
  }
});

test("no fish in a new photo does not inherit identity, and text can only continue an existing session", async () => {
  const empty=await run(input(),()=>scan());
  assert.deepEqual(empty.fish,[]);
  assert.ok(empty.followUp);
  const answer={answer:"需要对应来源记录。",fish:[],followUp:""};
  const body=input({frames:[],dialogue:{kind:"text",timeline:[],turns:Array(8).fill(answer)}});
  const result=await run(body,c=>{assert.equal(JSON.parse(c).turns.length,8);return answer;});
  assert.equal(result.nextTurns.length,8);
  assert.deepEqual(result.fish,[]);
  await assert.rejects(run(body,()=>({...answer,fish:[sample()]})));
  await assert.rejects(run(body,()=>({...answer,answer:"可以确诊，请立即用药。"})));
  await assert.rejects(run({...body,dialogue:{...body.dialogue,turns:[]}},()=>answer));
});

test("a vote cannot override incompatible stripe axes or swap gallery labels in the explanation",async()=>{
  const body=input();
  const first=await run(body,()=>scan({...sample(),marks:["多条浅色细纵纹"],features:"体侧多条纵纹随体形弯曲。"}));
  const contradiction=await run(attach(body,first,roster.map((x,i)=>i?x:{...x,traits:"白 黑竖带"})),c=>vote(c));
  assert.equal(contradiction.fish[0].confidence,"待确认");
  assert.match(contradiction.fish[0].comparison,/方向不符/);
  const normal=await run(attach(body,first),c=>vote(c,0,{difference:"与候选1相比，原片长着完全不同的花纹。"}));
  assert.match(normal.fish[0].comparison,/红海骑士（图库）.*细纵纹/);
  assert.match(normal.fish[0].comparison,/粉蓝吊（图库）.*黑脸/);
  assert.doesNotMatch(normal.fish[0].comparison,/完全不同/);
});

test("review checks alternate angles only for a tracked solo subject and includes actual review times",async()=>{
  const timeline=[0,200,400,600,800,1000,1200,1400];
  const body=input({frames:timeline.map(frame),dialogue:{kind:"video",turns:[],timeline}});
  const o={...sample(),frames:[3,2,8]};
  const single=await run(body,()=>scan(o));
  const report=await run(attach(body,single),c=>vote(c));
  assert.deepEqual(report.fish[0].at,[200,400,600,800,1400]);
  const multiple=await run(body,()=>scan(o,{...sample(),position:"右边",marks:["红色斑块"]}));
  const group=await run(attach(body,multiple),c=>vote(c));
  assert.deepEqual(group.fish.map(f=>f.at),[[200,400,1400],[0]]);
});
