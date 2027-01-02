// Synthetic media tokens exercise the actual catalogue, ranking, evidence and
// review protocol. Visual accuracy still needs independent labelled photographs.
import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { catalog, createFishAtlas, locatedBox, rankAtlas } from "../../server/fish-atlas.mjs";
import { identifyFish, validReview } from "../../server/fish-identification.mjs";
import { dialogueContext } from "../../server/fish-triage-dialogue.mjs";
import { readGalleryCatalog } from "../../server/fish-gallery.mjs";
import {
  activePhoto, galleryCatalog, galleryRanking, matchesTags, parseGalleryRequest, publicSpecies, unknownTags,
} from "../../server/fish-gallery-core.mjs";

const record = (i, name = "灰鱼") => ({
  id: "fixture-" + i, name, category: "刺尾鱼科", major: "marineFish",
  pic: "https://cdn.aquaml.com/core/creatures_wm/header/gallery-" + i + ".jpg",
  description: "不可提交的私有备注", price: 90, aliases: [],
});
const observation = {
  group: "刺尾鱼", body: "灰白", other: "", marks: ["体侧密细黑纵纹", "尾柄橙色短斑", "叉尾"],
  guesses: ["粉蓝吊"], quality: "clear", features: "体侧密布细纵纹，深叉尾。", position: "左侧",
  window: 0, frames: [1], box: [100, 200, 460, 540],
};
property("G01", "只读当前海水鱼主图，同图异种剔除，更名或删除后缓存图不能恢复旧记录",
  ({ int, pick, bool }) => [int(1, 999), pick(["白鱼", "橙鱼", "紫鱼"]), bool(), pick(["♂", "♀", ""])],
  async ([i, alias, swap, sex]) => {
    const row = { ...record(i), latin: "Acanthurus sohal" };
    const others = [{ ...row, latin: "Acanthurus lineatus", id: "another" }, row];
    let current = [
      ...(swap ? others.reverse() : others), { ...row, pic: row.pic + "?token=private" },
      { ...record(i + 1), major: "coral" }, { ...row, pic: "https://example.org/1.jpg" },
      { ...record(i + 2), aliases: [alias + sex] },
    ];
    const original = structuredClone(current);
    let reads = 0;
    const lookup = createFishAtlas({ read: () => catalog(current), load: async () => { reads++; return "/9j/SAFE"; } });
    const select = () => lookup([observation], new AbortController().signal);
    const first = await select();
    assert.deepEqual(first.images.map(r => r.name), [alias]);
    assert.doesNotMatch(JSON.stringify(first), /private|备注|price|https:|[♂♀]/);
    assert.deepEqual(current, original);
    current = [{ ...current.at(-1), aliases: ["新名字"] }];
    assert.deepEqual((await select()).images.map(r => r.name), ["新名字"]);
    current = [];
    assert.deepEqual(await select(), { images: [], choices: [[]] });
    assert.equal(reads, 1);
  }, [[1, "白鱼", false, "♂"], [2, "橙鱼", true, ""]]);

const candidate = (i, scientific, traits) => ({
  ...catalog([record(i)])[0], traits, scientific, identity: scientific, terms: [scientific.toLowerCase()],
});
property("G02", "图库简述省略细纹不能排除实际近邻，模型猜名不能覆盖典型斑纹，清楚可数的白带另行校验",
  ({ int, bool, pick }) => [int(8, 28), bool(), pick(["Acanthurus leucosternon", "其他鱼", "粉蓝吊"])],
  ([n, swap, guess]) => {
    const target = candidate(0, "Acanthurus sohal", "灰白 密细黑纵纹 橙尾柄斑 深叉尾");
    const photo = candidate(1, "Ctenochaetus cyanocheilus", "褐粉 蓝嘴 暗尾");
    const rows = [photo, target, ...Array.from({ length: n }, (_, i) =>
      candidate(i + 2, i ? "Ref " + i : "Acanthurus leucosternon", "蓝 黑脸 白胸 黄尾柄"))];
    const ranked = rankAtlas(swap ? rows.reverse() : rows, { ...observation, guesses: [guess] }, [photo.key]);
    assert.equal(ranked[0].identity, target.identity);
    assert(ranked.slice(0, 7).some(r => r.identity === photo.identity));
    const right = candidate(1, "Amphiprion biaculeatus", "红褐 三细白竖带");
    const wrong = candidate(2, "Amphiprion latifasciatus", "红 双白竖带");
    const bars = { ...observation, group: "小丑鱼", features: "三道分开的白带",
      marks: swap ? ["白色头后竖带", "白色体中竖带", "白色尾柄竖带"] : ["三条白色竖带"] };
    assert.deepEqual(rankAtlas([wrong, right], bars, [wrong.key]).map(r => r.identity), [right.identity]);
  }, [[8, false, "Acanthurus leucosternon"], [8, true, "粉蓝吊"]]);

property("G03", "换序实拍图按身份对齐，原帧定时，缺图或明确矛盾只能待确认，摘要不泄露原图",
  ({ int, bool, pick }) => [int(0, 2), int(1, 8), int(5, 3500), bool(), pick(["ok", "missing", "conflict", "axis"])],
  async ([window, frame, step, swap, state]) => {
    const frames = Array.from({ length: 24 }, (_, i) => "/9j/FRAME" + i);
    const timeline = frames.map((_, i) => (i + 1) * step);
    const dialogue = { kind: "video", timeline, turns: [] };
    const images = [
      { id: "one", name: "红海骑士", scientific: "Acanthurus sohal", frame: "/9j/FISHA",
        traits: state === "axis" ? "灰白 多细竖带" : "灰白 密细黑纵纹 橙尾柄斑 深叉尾", juvenile: "" },
      { id: "two", name: "粉蓝吊", scientific: "Acanthurus leucosternon", frame: "/9j/FISHB", traits: "蓝 黑脸", juvenile: "" },
    ];
    if (state === "missing") images.pop();
    if (swap) images.reverse();
    const choices = [images.map(({ id }, ref) => ({ ref, first: id === "one", hits: 4, guessed: id === "two" }))];
    const review = { observations: [{ ...observation, window, frames: [frame] }], details: [null], images, choices, clipped: false };
    const input = { context: { symptoms: "商家说是粉蓝吊" }, dialogue, frames, review };
    assert(validReview(input));
    assert(!validReview({ ...input, review: { ...review, choices: [[{ ...choices[0][0], ref: images.length }]] } }));
    let calls = 0;
    const result = await identifyFish(input, new AbortController().signal, async (system, content) => {
      const urls = content.filter(s => s.image_url).map(s => s.image_url.url.split(",")[1]);
      assert.equal(urls.shift(), frames[8 * window + frame - 1]);
      assert.equal(urls.length, 2);
      assert.doesNotMatch(JSON.stringify(content), /商家/);
      const index = urls.indexOf("/9j/FISHA");
      assert(index >= 0);
      calls++;
      return { choice: index + 1, rival: 2 - index, detail: "strong", seen: ["细纵纹", "橙色短斑", "叉尾"],
        difference: "尾柄标记不同", conflict: state === "conflict" && calls === 2 ? "尾形矛盾" : "", at: [99999] };
    });
    assert.equal(calls, state === "missing" ? 0 : 2);
    assert.deepEqual(result.fish[0].at, [timeline[8 * window + frame - 1]]);
    assert.equal(result.fish[0].scientific, state === "ok" ? "Acanthurus sohal" : "");
    assert.equal(result.fish[0].confidence, state === "ok" ? "倾向" : "待确认");
    assert.equal(result.answer.includes("红海骑士"), state === "ok");
    assert.doesNotMatch(JSON.stringify(result.nextTurns), /\/9j\/|references|guesses/);
  }, [[0, 1, 100, false, "ok"], [2, 8, 100, true, "axis"], [1, 5, 233, false, "missing"], [0, 4, 770, true, "conflict"]]);

property("G04", "混养只用本鱼裁切图找相似图，模糊目标不借用旁鱼或整缸近邻，工作量有上限",
  ({ int, bool }) => [int(2, 12), bool()], async ([n, limited]) => {
    const observations = Array.from({ length: n }, (_, i) => ({
      ...observation, position: "目标" + i, quality: i === 0 && limited ? "limited" : "clear",
    }));
    const details = observations.map((_, i) => "crop" + i);
    const received = [];
    const select = createFishAtlas({ read: () => catalog([record(1)]),
      search: async (_rows, frame) => { received.push(frame); return []; }, load: async () => "/9j/TEST" });
    await select(observations, new AbortController().signal, ["whole"], details);
    assert.deepEqual(received, details.slice(limited ? 1 : 0).slice(0, 6));
  }, [[2, false], [3, true], [12, false]]);

property("G05", "试诊中局部标记固定不等于鱼不游动，现场否认眼球凸出时撤回旧推断",
  ({ pick, int }) => [pick(["白点", "小点", "斑点", "附着物"]), pick(["不动", "没有移动", "位置没动。", "一直不动"]),
    pick(["没凸出", "没有突出", "看不出外凸"]), int(1, 10)], ([subject, short, denied, seq]) => {
    const prior = { seq, visuals: [], user: "有个小点", assistant: "再确认一下", question: "这个" + subject + "的位置有变化吗？" };
    const run = (message, turn) => dialogueContext({ symptoms: message, water: "", changes: "", species: "" },
      { kind: "text", timeline: [], turns: [turn] }, { records: [], scans: [] });
    const mark = run(short, prior);
    assert.match(mark.evidence.clarification, /局部标记位置不变/);
    assert.equal(mark.evidence.current, short);
    assert.doesNotMatch(mark.facts.symptoms, /鱼不动|趴缸/);
    assert.equal(run(short, { ...prior, question: "这条鱼还会游动吗？" }).evidence.clarification, undefined);
    const eye = run(denied, { ...prior, user: "请看眼睛", question: "眼球有凸出吗？", visuals: [{
      profile: "possible", surface: "unclear", finding: "眼球可能外凸", ref: "照片", signs: [], seen: [],
    }] });
    assert.match(eye.evidence.profileUpdate, /现场/);
    assert.equal(eye.records[0].profile, "unclear");
    assert.doesNotMatch(JSON.stringify(eye.evidence.earlierMedia), /可能外凸/);
  }, [["白点", "不动", "没凸出", 1], ["斑点", "一直不动", "没有突出", 3]]);

property("G06", "双锯鱼白带明确冲突时，即使两轮同选也不据此定种，缺少性别或阶段的主图仍允许比较",
  ({ bool, pick }) => [bool(), pick(["体中白带较窄", "第二道白带细窄", "中间白带窄而直"])],
  async ([swap, mark]) => {
    const first = candidate(1, "Amphiprion biaculeatus", "红褐 三窄白竖带 鳃盖棘");
    const second = candidate(2, "Amphiprion latezonatus", "黑褐 三白竖带 中白带极宽");
    const third = candidate(3, "Amphiprion percula", "橙 三白竖带 中带前突 黑厚边");
    const unrelated = candidate(4, "Acanthurus sohal", "灰白 密细黑纵纹 叉尾");
    const rows = [first, second, third, unrelated];
    const o = { ...observation, group: "小丑鱼", body: "红褐", marks: ["三条白色竖带", mark], features: "三条白带" };
    const images = rankAtlas(swap ? rows.reverse() : rows, o, [unrelated.key]).map(({ id, scientific, traits }) =>
      ({ id, name: "小丑" + id.slice(-1), scientific, traits, frame: "/9j/CLOWN" + id.slice(-1), juvenile: "" }));
    assert.equal(images.length, 3);
    assert(!images.some(r => r.id === unrelated.id));
    const review = { observations: [o], details: [null], images, clipped: false,
      choices: [images.map((_, ref) => ({ ref, hits: 4, first: ref === 0, guessed: false }))] };
    const input = { context: { symptoms: "" }, dialogue: { kind: "photo", timeline: [], turns: [] }, frames: ["/9j/SOURCE"], review };
    const result = await identifyFish(input, new AbortController().signal, async (_system, content) => {
      const urls = content.filter(s => s.image_url).map(s => s.image_url.url);
      const choice = urls.findIndex(s => s.endsWith("CLOWN2"));
      assert(choice > 0);
      return { choice, rival: choice === 1 ? 2 : 1, detail: "strong", seen: ["头后白带", mark, "尾柄白带"], difference: "白带宽窄不同" };
    });
    assert.equal(result.fish[0].confidence, "待确认");
    assert.equal(result.fish[0].scientific, "");
    assert.match(result.fish[0].comparison, /宽度/);
    assert.doesNotMatch(result.answer, /小丑2/);
    const angel = candidate(5, "Genicanthus watanabei", "蓝白 多黑纵纹 黑背鳍边 深叉尾");
    const flat = { ...observation, body: "浅蓝", marks: ["黑色吻斑", "黑色眼带", "背鳍黑边", "臀鳍黑边"], features: "体侧素净" };
    const scored = rankAtlas([angel], flat)[0];
    assert(scored.hits > 3, "应能召回主图以外的另一种色型");
  }, [[false, "体中白带较窄"], [true, "中间白带窄而直"]]);

property("G07", "目标位置和游动方向独立，向右游的左侧鱼仍取左边原帧局部，真正偏离的框拒绝",
  ({ bool, pick, int }) => [bool(), pick(["朝", "向", "头朝"]), int(0, 175)], ([left, motion, margin]) => {
    const [side, other] = left ? ["左", "右"] : ["右", "左"];
    const box = left ? [margin, 75, margin + 240, 310] : [760 - margin, 75, 1000 - margin, 310];
    const position = "画面" + side + "上方，" + motion + other + "游动";
    assert(locatedBox({ box, position }));
    assert(!locatedBox({ box, position: "画面" + other + "侧，" + motion + side + "游动" }));
    assert(!locatedBox({ box: [0, 0, 1001, 200], position }));
  }, [[true, "朝", 160], [false, "向", 50]]);

const nearPairs = [
  ["Amphiprion ocellaris", "Amphiprion percula", "小丑鱼类", "橙色体侧", "白带黑边", "背鳍硬棘"],
  ["Heniochus acuminatus", "Heniochus diphreutes", "关刀类", "背鳍长丝", "两条黑带", "臀鳍转角"],
  ["Naso unicornis", "Naso annulatus", "独角吊类", "长额角", "灰色体侧", "尾缘"],
  ["Pomacanthus paru", "Pomacanthus arcuatus", "神仙鱼类", "深色体侧", "两条黄竖带", "尾鳍黑斑"],
];
property("G08", "相似种共性不能定种，正反两次同选也必须核对能区分的部位",
  ({ int, bool, pick }) => [int(0, nearPairs.length - 1), bool(), pick(["模糊", "受遮挡", "细节看不清"])],
  async ([i, swap, reason]) => {
    const [a, b, group, mark, detail, key] = nearPairs[i];
    const images = (swap ? [b, a] : [a, b]).map((scientific, n) =>
      ({ id: "sp-" + n, name: "海水鱼" + n, frame: "/9j/REF" + n, scientific, traits: mark + " " + n, juvenile: "" }));
    const review = { observations: [{ ...observation, group, marks: [mark, detail] }], clipped: false, images, details: [null],
      choices: [images.map((_, ref) => ({ ref, hits: 5, first: ref === 0, guessed: true }))] };
    const input = { context: { symptoms: "" }, dialogue: { kind: "photo", timeline: [], turns: [] }, frames: ["/9j/RAW"], review };
    const result = await identifyFish(input, new AbortController().signal, async (_system, content) => {
      const urls = content.filter(s => s.image_url).map(s => s.image_url.url);
      const choice = urls.findIndex(x => x.endsWith("REF0"));
      return { choice, rival: 3 - choice, detail: "likely", seen: [mark, detail], difference: "底色稍浅", missing: key + reason };
    });
    assert.equal(result.fish[0].name, group);
    assert.equal(result.fish[0].confidence, "待确认");
    assert.equal(result.fish[0].scientific, "");
    assert(result.fish[0].comparison.includes(key));
    assert.doesNotMatch(result.answer, /海水鱼[01]/);
  }, [[0, true, "受遮挡"], [1, false, "模糊"], [2, false, "细节看不清"], [3, true, "模糊"]]);

property("G09", "单鱼换角度后，放大框仍对应正确帧，分歧复核只看原片，支持不足不能改报确定结果",
  ({ int, bool }) => [int(1, 8), int(5, 2400), bool(), bool()],
  async ([best, step, withCrop, firstWins]) => {
    const frames = Array.from({ length: 8 }, (_, i) => "/9j/STILL" + i);
    const timeline = frames.map((_, i) => i * step);
    const images = ["Acanthurus sohal", "Acanthurus leucosternon", "Acanthurus lineatus"].map((scientific, i) =>
      ({ id: "fish-" + i, name: "鱼" + i, scientific, frame: "/9j/PIC" + i, traits: "灰白 叉尾 标记" + i, juvenile: "" }));
    const selected = [best, best % 8 + 1];
    const angles = [...new Set([best, 4, 5, 3])].slice(0,3);
    const details = [withCrop ? "/9j/CROP" : null];
    const review = { observations: [{ ...observation, frames: selected }], details, images, clipped: false,
      choices: [images.map((_, ref) => ({ ref, first: ref === 0, hits: 3, guessed: false }))] };
    const input = { context: { symptoms: "" }, dialogue: { kind: "video", timeline, turns: [] }, frames, review };
    assert(validReview(input));
    let calls = 0;
    const result = await identifyFish(input, new AbortController().signal, async (_system, content) => {
      calls++;
      const urls = content.filter(s => s.image_url).map(s => s.image_url.url.split(",")[1]);
      const originals = urls.filter(u => frames.includes(u));
      const expected = (calls === 1 ? selected : angles).map(n => frames[n-1]);
      assert.deepEqual([...originals].sort(), expected.sort());
      const references = calls === 3 ? content.filter(s => s.text?.startsWith("候选 ")).map(s =>
        images.findIndex(i => s.text.includes(i.scientific))) : urls.map(u => images.findIndex(i => i.frame === u)).filter(i => i >= 0);
      if (calls === 3) {
        assert.deepEqual(references, [1, 0]);
        assert(!urls.some(u => u.includes("PIC")));
      }
      if (withCrop && calls > 1) {
        assert(urls.includes(details[0]));
        const n = Number(content.find(s => s.text?.includes("局部放大")).text.match(/\d+/)[0]);
        assert.equal(originals[n-1], frames[best-1]);
      } else assert(!urls.includes("/9j/CROP"));
      const vote = calls === 1 || (calls === 3 && !firstWins) ? 1 : 0;
      return { choice: references.indexOf(vote)+1, rival: references.indexOf(1-vote)+1, detail: "likely",
        seen: ["叉尾","浅色体侧"], difference: "尾柄斑形状不同" };
    });
    assert.equal(calls, 3);
    assert.equal(result.fish[0].confidence, firstWins ? "倾向" : "待确认");
    assert.equal(result.fish[0].scientific, firstWins ? images[0].scientific : "");
    assert.deepEqual(result.fish[0].at, [...new Set([...selected,...angles])].map(n=>timeline[n-1]).sort((a,b)=>a-b));
  }, [[8, 500, true, true], [4, 250, false, false]]);


property("G10", "自报看不清的尾色不能支持种名，保留能独立复核的细节，证据不足时降级",
  ({ bool, pick }) => [bool(), pick(["蓝","黄","深","红"]), bool()], async ([extra, colour, angle]) => {
    const images = ["Acanthurus sohal","Acanthurus leucosternon"].map((scientific, i) =>
      ({ id: "fish-" + i, name: "鱼" + i, frame: "/9j/REF" + i, scientific, traits: "灰白 叉尾 标记" + i, juvenile: "" }));
    const review = { observations: [{ ...observation, features: "体侧有细纵纹，尾鳍" + colour + "色。" }],
      details: [null], images, clipped: false,
      choices: [images.map((_, ref) => ({ ref, first: ref === 0, hits: 3, guessed: false }))] };
    const input = { context: { symptoms: "" }, dialogue: { kind: "photo", timeline: [], turns: [] }, frames: ["/9j/RAW"], review };
    const result = await identifyFish(input, new AbortController().signal, async (_system, content) => {
      const choice = content.filter(s => s.image_url).findIndex(s => s.image_url.url.endsWith("REF0"));
      return { choice, rival: 3-choice, detail: "strong", difference: "体色不同",
        seen: ["体侧多条浅色竖纹", "胸鳍透明", (extra ? "臀鳍较宽、" : "") + "尾鳍" + colour + "色"],
        missing: angle ? "尾鳍独立展开角度仍看不清" : "转身时尾鳍颜色仍需确认" };
    });
    const fish = result.fish[0];
    assert.equal(fish.confidence, extra ? "倾向" : "待确认");
    assert.equal(fish.scientific, extra ? images[0].scientific : "");
    assert.doesNotMatch(fish.evidence, /尾鳍|竖纹/);
    assert.match(fish.evidence, extra ? /臀鳍较宽/ : /细纵纹/);
    assert.match(fish.comparison, angle ? /尾鳍独立展开角度/ : /尾鳍颜色/);
  }, [[false, "深"], [true, "黄"], [true, "深", true]]);

property("G11", "三道白带按位置分别检查，中带窄和极宽时改变对照顺序，保留幼鱼可能",
  ({ bool, pick }) => [bool(), pick(["棕褐色","红褐色","橙褐色"]), pick(["头后白带宽","头后白带窄","头后白带有黑边"])],
  ([swap, body, head]) => {
    const slim = candidate(11, "Amphiprion biaculeatus", "红褐 三窄白竖带 体高 深红尾 鳃盖棘");
    const wide = candidate(12, "Amphiprion latezonatus", "黑褐 三白竖带 中白带极宽 黑尾");
    const other = candidate(13, "Amphiprion ocellaris", "橙 三白竖带 中带前突 黑细边 橙尾");
    const rank = (middle, extra = []) => rankAtlas(swap ? [wide, slim, other] : [slim, other, wide],
      { ...observation, group: "小丑鱼", body, features: "三条白带，胸鳍橙色", guesses: [other.scientific],
        marks: [head, middle, "尾柄白带窄", "背鳍深色", ...extra] }, [wide.key], true);
    const narrow = rank("体中白带较窄");
    const broad = rank("体侧中部白带极宽");
    assert.equal(narrow[0].scientific, slim.scientific);
    assert(narrow[0].hits >= 2);
    assert.equal(broad[0].scientific, wide.scientific);
    assert(narrow.some(f => f.scientific === wide.scientific));
    assert(broad.some(f => f.scientific === slim.scientific));
    const points = results => results.find(f => f.scientific === slim.scientific).score;
    assert(points(narrow) > points(rank("体中白带，宽度不清")));
    assert(points(narrow) > points(rank("体中白带窄", ["体中白带宽"])));
  }, [[false,"棕褐色","头后白带宽"], [true,"红褐色","头后白带窄"]]);

property("G12", "单鱼照片优先检索局部，失败再取原图，保留形态和图像两路候选，换序不串图",
  ({ bool, int }) => [bool(), int(8,20), bool()], async ([failed, n, swap]) => {
    const a = candidate(11, "Acanthurus sohal", "灰白 密细黑纵纹 橙尾柄斑 深叉尾");
    const v = candidate(12, "Siganus vulpinus", "黄 黑脸");
    const r = candidate(13, "Siganus unimaculatus", "黄 黑斑");
    const rows = [a, v, r, ...Array.from({ length: n }, (_,i) =>
      candidate(14+i, "Ref " + i, "灰白 叉尾 黑背鳍"))];
    const queried = [];
    const select = createFishAtlas({ read: () => swap ? [...rows].reverse() : rows,
      search: async (_rows, value) => {
        queried.push(value);
        if (failed && value === "CROP") throw Error("optional crop not available");
        return [r.key,v.key];
      }, load: async row => "/9j/FRAME"+row.id.split("-").pop() });
    const response = await select([observation],new AbortController().signal,["FULL"],["CROP"]);
    assert.deepEqual(queried,failed ? ["CROP","FULL"] : ["CROP"]);
    const ids = response.choices[0].map(c=>response.images[c.ref].id);
    assert.equal(ids[0],a.id);
    assert(ids.includes(v.id) && ids.includes(r.id));
    assert.equal(new Set(ids).size,7);
  }, [[false,8,true],[true,10,false]]);

property("G13", "首次看不清时保留的序号不算有效票，反查与再核共同支持才可给倾向",
  ({ bool }) => [bool(),bool()], async ([tentative, settles]) => {
    const images = ["Acanthurus sohal","Acanthurus leucosternon"].map((scientific,i) =>
      ({ id: "fish-"+i, name:"鱼"+i, frame:"/9j/REF"+i, scientific,
        traits:i ? "蓝 黑脸 白胸" : "灰 细纵纹 叉尾",juvenile:"" }));
    const review = { observations:[observation], details:[null], images, clipped:false,
      choices:[images.map((_,ref)=>({ ref, first:ref===0, hits:4, guessed:false }))] };
    const input = { context:{ symptoms:"" }, dialogue:{ kind:"photo", timeline:[], turns:[] }, frames:["/9j/RAW"], review };
    let calls=0;
    const result=await identifyFish(input,new AbortController().signal,async (_system,content)=>{
      calls++;
      const refs=content.filter(s=>s.image_url).map(s=>s.image_url.url);
      if(calls===3)assert.equal(refs.length,1);
      const index=refs.findIndex(url=>url.endsWith("REF0"));
      const choice=calls===3 ? (settles?1:0) : calls===1 && !tentative ? 0 : index;
      return { choice, rival:choice?3-choice:0, detail:calls===1||!choice?"unclear":"likely",
        seen:["细黑纵纹","橙色尾柄刺"], difference:"完整的体侧花纹不同" };
    });
    assert.equal(calls,3);
    assert.equal(result.fish[0].confidence,settles?"倾向":"待确认");
    assert.equal(result.fish[0].scientific,settles?images[0].scientific:"");
  }, [[true,true],[true,false],[false,true]]);

property("G14", "视频分别追踪同帧内清晰和受挡的鱼，首选帧和尾鳍证据留在各自窗口，照片不接收视频提示",
  ({ int, bool }) => [int(1,8), int(1,3), bool()],
  async ([best, windows, swap]) => {
    const video = windows > 0;
    const frames = Array.from({length: video ? 8 * windows : 1}, (_,i) => "/9j/RAW" + i);
    const body = { context:{symptoms:"这是不是某个商品名"}, frames,
      dialogue: {kind:video ? "video" : "photo", timeline:video ? frames.map((_,i)=>i*350):[], turns:[]} };
    let count = 0;
    const main = {...observation,position:"前景左侧",body:"浅灰",quality:"clear",
      frames:video ? [best,best % 8+1] : [1], marks:["密细纵纹","浅色吻","眼带","尾鳍黄色"]};
    const edge = {...observation,position:"右侧边缘",quality:"limited",frames:[1],marks:["背部浅色"],
      body:"褐色",features:"遮住了大部分尾柄，尾色不清",box:[790,200,990,620]};
    const items = swap ? [edge,main] : [main,edge];
    const out = await identifyFish(body, new AbortController().signal, async (system,content)=>{
      assert(!system.includes(body.context.symptoms));
      assert.equal(system.includes("以最清楚的一帧为准"), video);
      if (video) {
        assert.match(system,/眼和尾柄/);
        assert.match(system,/独立尾鳍/);
        assert.match(system,/局部、细节模糊或无法分清个体填 limited/);
      }
      assert.deepEqual(content.map(x=>x.image_url.url.split(",")[1]),frames.slice(count*8,count*8+8));
      count++;
      return {fish:items};
    });
    assert.equal(count,windows || 1);
    assert.equal(out.observations.length,2*count);
    for (const [i,obs] of out.observations.entries()) {
      assert.equal(obs.window,Math.floor(i/2));
      for(const field of ["position","frames","quality","box","marks","features"]) {
        assert.deepEqual(obs[field],items[i%2][field]);
      }
    }
  }, [[1,1,false],[8,3,true],[1,0,true]]);

property("G15", "同阶段同性别允许多图，阶段和性别独立筛选，拒绝写入额外字段或修改主图来源",
  ({int,pick}) => [int(1,15),pick(["unknown","juvenile","subadult","adult"]),pick(["unknown","female","male"])],
  ([count,stage,sex]) => {
    const tags = {...unknownTags,stage,sex};
    const data = { action:"add",speciesId:"reef",requestId:"fca34fab-7819-42f1-9ddc-7f7652fa2632",
      binding:"1".repeat(64),tags,file:"fixture" };
    const selected = Array.from({length:count},()=>parseGalleryRequest(data).tags);
    assert.equal(selected.filter(r=>matchesTags(r,{stage,sex})).length,count);
    assert.equal(selected.filter(r=>matchesTags(r,{stage})).length,count);
    assert.equal(selected.filter(r=>matchesTags(r,{sex})).length,count);
    assert.equal(selected.filter(r=>matchesTags(r,{sex:sex==="male"?"female":"male"})).length,0);
    for (const patch of [{price:1},{imageUrl:"file:///example"},{actor:"admin"},{tags:{...tags,sex:"adult"}},
      {tags:{...tags,stage:"female"}},{tags:{...tags,privateNote:"不公开"}},{requestId:"invalid"}]) {
      assert.throws(()=>parseGalleryRequest({...data,...patch}),{statusCode:400});
    }
    assert.throws(()=>parseGalleryRequest({action:"remove",photoId:"cover:"+"0".repeat(64),revision:1,
      requestId:data.requestId,binding:data.binding,speciesId:data.speciesId}),{statusCode:400});
    for (const patch of [{limit:0},{limit:13},{includeImages:"true"},{filter:{sex:"adult"}},{origin:"test"}]) {
      assert.throws(()=>parseGalleryRequest({action:"match",files:[],...patch}),{statusCode:400});
    }
  },[[2,"subadult","female"],[3,"juvenile","unknown"],[1,"adult","male"]]);

const dimension = i => Float32Array.from({length:384},(_,j)=>Number(i===j));
property("G16", "本地候选按同一品种每帧最佳图合并，重复补图和补图顺序不能挤掉其他鱼或改变得分",
  ({int,bool})=>[int(1,30),int(1,3),bool()],
  ([count,n,reverse])=>{
    const entries = galleryCatalog([{...record(1),latin:"Example first"}, {...record(2),latin:"Example second"},
      {...record(3),latin:"Example first juv"}]);
    const frames = Array.from({length:n},(_,i)=>dimension(i));
    const attempts = [
      ...frames.map((v,i)=>[entries.get("fixture-1"),"view-"+i,unknownTags,v]),
      [entries.get("fixture-2"),"second",unknownTags,dimension(4)],
      ...Array.from({length:count},(_,i)=>[entries.get("fixture-3"),"repeat-"+i,unknownTags,frames[0]]),
    ];
    const result = galleryRanking(frames);
    for (const args of reverse?attempts.reverse():attempts) result.add(...args);
    const report=result.result();
    assert.equal(report.speciesCount,2);
    assert.equal(report.compared,count+n+1);
    assert.equal(report.candidates[0].item.identity,"Example first");
    assert.equal(report.candidates[0].count,count+n);
    assert.equal(report.candidates[0].score,1);
    assert.equal(report.candidates[1].score,0);
    assert.equal(report.candidates[0].support,n);
  },[[20,2,true],[1,3,false]]);

property("G17", "删除、转为非鱼、改学名或重复编号时补图失效，换主图只让旧主图标注失效",
  ({int,pick})=>[int(1,999),pick(["juvenile","subadult","adult"])],
  ([n,stage])=>{
    const fish={...record(n),latin:"Example first",aliases:["测试鱼"]};
    const initial=galleryCatalog([fish]).get(fish.id);
    const photo={species_id:fish.id,photo_id:"fixture",binding:initial.binding,stage};
    const cover={...photo,photo_id:initial.cover};
    const keep=galleryCatalog([{...fish,pic:fish.pic.replace("gallery-","photo-")}]);
    assert.equal(activePhoto(keep,photo)?.identity,initial.identity);
    assert.equal(activePhoto(keep,cover),undefined);
    assert.doesNotMatch(JSON.stringify(publicSpecies(initial)),/private|https|备注|price|coverKey|traits|pic"/i);
    for (const rows of [[],[fish,fish],[{...fish,major:"coral"}],[{...fish,latin:"Example other"}]]) {
      const updated=galleryCatalog(rows);
      assert.equal(activePhoto(updated,photo),undefined);
      assert.equal(activePhoto(updated,cover),undefined);
    }
  },[[1,"juvenile"],[88,"subadult"]]);

property("G18", "优先核对仅用于有多种对照且每帧原始与校正排序都领先的结果，单一候选或歧义不提示",
  ({int,bool})=>[int(50,89),bool()],
  ([size,competing])=>{
    const frames = [dimension(0),dimension(0)];
    const plain = galleryRanking(frames);
    const calibrated = galleryRanking(frames,v=>v);
    for (let i=0;i<size;i++) {
      const item={identity:"species-"+i};
      const v=dimension(i===1 && competing ? 0 : i);
      plain.add(item,String(i),unknownTags,v);
      calibrated.add(item,String(i),unknownTags,v);
      if (i<3) assert.equal(calibrated.result().priority,false);
    }
    assert.equal(plain.result().priority,false);
    assert.equal(calibrated.result(1).priority,!competing);
    const conflicting = galleryRanking([dimension(0),dimension(1)],v=>v);
    for (let i=0;i<size;i++) conflicting.add({identity:"v"+i},String(i),unknownTags,dimension(i));
    assert.equal(conflicting.result().priority,false);
  },[[50,true],[51,false]]);

property("G19", "图库写操作等到锁后重新读取同站最新权限及品种，拒绝排队期间被停用的账号",
  ({int,bool})=>[int(1,99),bool()],
  async ([n,revoked])=>{
    const stateId="site-"+n;
    let locked=false;
    const db={query:async(sql,args)=>{
      assert.deepEqual(args,[stateId]);
      if (sql.includes("FOR UPDATE")) {
        assert.equal(locked,false);
        assert.doesNotMatch(sql,/jsonb_to_record/);
        locked=true;
        return {rows:[{id:stateId}]};
      }
      assert.equal(locked,true);
      return {rows:[{personnel:[{enabled:!revoked}],gallery:[record(n,"新鱼")]}]};
    }};
    const latest=readGalleryCatalog(db,stateId,true,row=>{
      if (!row.personnel[0].enabled) throw new Error("revoked");
    });
    if (revoked) await assert.rejects(latest,/revoked/);
    else assert.equal((await latest).get("fixture-"+n).name,"新鱼");
  },[[1,true],[2,false]]);
