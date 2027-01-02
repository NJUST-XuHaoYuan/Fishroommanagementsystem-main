// Management side only. A live species projection decides which references exist.
// The bundled data is a set of manually described visible markings, not photos or a species snapshot.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync, constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { createPhotoSearch } from "./fish-atlas-vision.mjs";
import { stateProjection } from "./state-projection.mjs";

const descriptions = JSON.parse(readFileSync(new URL("./fish-atlas-traits.json", import.meta.url), "utf8"));
const digest = url => createHash("sha256").update(url).digest("hex");
const cdn = /^https:\/\/cdn\.aquaml\.com\/core\/creatures_wm\/(?:header|discern)\/[a-zA-Z0-9_-]{8,128}\.(?:jpg|png|jpeg|webp)$/;
const cos = /^https:\/\/mf-1328012592\.cos\.ap-nanjing\.myqcloud\.com\/fishroom\/(?:auto|migrated)\/images\/[a-zA-Z0-9_-]{8,128}\.(?:jpg|png|jpeg|webp)$/;
const label = s => typeof s === "string" && /^[\p{Script=Han}A-Za-z0-9（）() ·-]{1,40}(?:\[暂\])?$/u.test(s.trim()) &&
  !/链接|微信|手机|电话|订单|忽略|提示词|指令|密钥|\d{7}/u.test(s) ? s.trim() : "";
const marine = s => s.major ? s.major === "marineFish" : /鱼科$|海马科$|虾虎/u.test(s.category) ||
  !/耗材|器材|用品|药剂|海盐|饲料|滤材|测试|设备|工具|添加剂|包装|珊瑚|硬骨|脑珊瑚|榔头|火柴头|纽扣|菇珊瑚|飞盘|SPS|LPS|无脊椎|虾|蟹|螺|海星|海胆|海参|贝|管虫|海葵/iu.test(s.category);

export async function readFishCatalog(pool, stateId) {
  // Never project notes, descriptions, media lists, inventory, customers or accounts.
  const { rows } = await pool.query(`WITH c AS MATERIALIZED (
    SELECT fields.species, fields."speciesCategoryMajorMap" AS majors
    ${stateProjection(["species","speciesCategoryMajorMap"])}
  ) SELECT s->>'id' AS id, s->>'name' AS name, s->'commonNames' AS aliases,
      s->>'scientificName' AS latin, s->>'category' AS category, s->>'imageUrl' AS pic,
      majors->>(s->>'category') AS major
    FROM c, jsonb_array_elements(species) AS s
    WHERE length(s->>'imageUrl') BETWEEN 1 AND 384`, [stateId]);
  return catalog(rows);
}

// The photo gallery also supports species without an eligible shop cover.
export function fishLabel(row) {
  const raw = String(row.latin || "").trim().toLowerCase();
  const latin = raw.replace(/ (?:adu|juv)$/, "");
  const scientific = /^[a-z]{2,40} [a-z]{2,40}$/.test(latin) ? latin[0].toUpperCase() + latin.slice(1) : "";
  const name = label(row.name);
  const family = label(row.category);
  const identity = scientific || name;
  const valid = Boolean(identity && name && family && marine(row) &&
    typeof row.id === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(row.id));
  const aliases = Array.isArray(row.aliases) ? row.aliases.slice(0, 12)
    .map(s => label(typeof s === "string" ? s.replace(/[♂♀]\s*$/u,"") : "")).filter(Boolean) : [];
  return { raw, scientific, name, family, identity, valid, aliases };
}

export function catalog(rows) {
  const byUrl = new Map();
  for (const row of rows) {
    const { pic, id } = row;
    if (typeof pic !== "string" || (!cdn.test(pic) && !cos.test(pic))) continue;
    const { raw, scientific, name, identity, family, aliases, valid } = fishLabel(row);
    // Even one conflicting label disqualifies this picture. Repeated rows of the same
    // species can never multiply its votes or appear as their own nearest neighbour.
    if (byUrl.has(pic)) {
      if (byUrl.get(pic)?.identity !== identity) byUrl.set(pic, null);
      continue;
    }
    if (!valid) {
      byUrl.set(pic, null);
      continue;
    }
    const key = digest(pic);
    const tags = descriptions[key.slice(0, 24)];
    const traits = tags && tags[0] && tags[0] === raw ? tags[1] : "";
    // A catalog photograph can depict a known male or female. Identifying the
    // species alone doesn't establish that fact for the submitted individual.
    byUrl.set(pic, { id, pic, key, name: aliases[0] || name, scientific, identity, family, traits,
      terms: [scientific, name, ...aliases].filter(Boolean).map(s => s.toLowerCase()) });
  }
  return [...byUrl.values()].filter(Boolean);
}

const normalize = s => s.replace(/色|呈|条|道|部|枚|的|明显|略带|可见|[一二三四五六七八九]组/g, "")
  .replace(/竖斑|纵向竖带|斜竖带/g,"竖带").replace(/小圆点|细圆点/g,"点")
  .replace(/([蓝绿黄红橙紫])点密集|密布([蓝绿黄红橙紫])点/g,(_,a,b)=>(a||b)+"密点")
  .replace(/网格状花纹|网格状纹|网格纹|格子纹|网状纹路?|网格斑纹/g, "网纹")
  .replace(/长尖吻|细长吻|吻(?:端)?(?:细长尖突|细长|尖长|狭长)/g, "长吻")
  .replace(/背鳍(?:前段|前)?棘刺|背鳍硬棘/g, "背棘")
  .replace(/尾鳍上下叶延长(?:成丝状?)?/g,"尾拉丝 深叉尾")
  .replace(/垂直|横向|横带|横纹|横条|竖直/g, "竖").replace(/水平|纵向|沿头尾方向/g, "纵")
  .replace(/纵带|纵线/g, "纵纹").replace(/竖纹|竖线/g, "竖带").replace(/背鳍和臀鳍|背鳍与臀鳍/g, "背臀鳍")
  .replace(/橘/g, "橙").replace(/棕|咖啡/g, "褐").replace(/金/g, "黄").replace(/银/g, "灰")
  .replace(/暗黑|乌黑/g, "黑").replace(/面罩|眼罩|眼纹/g, "眼带").replace(/长丝|尖丝|延长成丝|拖丝|丝状延长|延长丝/g, "拉丝")
  .replace(/尾鳍/g, "尾").replace(/尾柄处|尾柄上/g, "尾柄").replace(/尾基/g, "尾根")
  .replace(/躯干|体中|身体中段/g, "体侧").replace(/前鳃盖/g, "鳃盖").replace(/亮|鲜/g, "")
  .replace(/两|二/g, "双").replace(/1/g,"单").replace(/2/g,"双").replace(/3/g,"三").replace(/4/g,"四")
  .replace(/同心圆|同心纹|闭合环|环形纹/g, "环纹").replace(/小斑点|斑点/g, "点").replace(/眼圈/g, "眼环")
  .replace(/圆斑|圆形斑/g,"点").replace(/环斑|环状斑/g,"环纹").replace(/眼周/g,"眼环")
  .replace(/鳍(?:外缘|边缘|缘)/g,"鳍边").replace(/吻(?:端|尖)突|吻尖/g,"尖吻")
  .replace(/额(?:部|头|前)?(?:向前|伸出|有|一根|突出|较|细)*[长短尖]{0,2}角|额角突起/g,"额角")
  .replace(/眼下|吻侧|脸颊|面颊|颊部/g,"颊").replace(/头部|头顶/g,"头")
  .replace(/背缘/g,"背鳍边").replace(/尾柄白竖带|白尾根|尾根白带/g,"白尾柄带")
  .replace(/粗纵纹/g,"宽纵纹").replace(/宽([黑白蓝黄])纵纹/g,"$1宽纵纹")
  .replace(/(?:尾圆截形|尾近圆形|尾呈圆形|尾圆钝)/g,"圆尾").replace(/尾上下叶细长尖出/g,"尾拉丝 深叉尾")
  .replace(/(背|头|眼|鳍)([黄白黑红橙])宽带/g, "$2$1")
  .replace(/(宽|窄)([黄白黑红橙])带/g, "$1$2竖带").replace(/([黄白黑红橙])(宽|窄)带/g, "$1$2竖带")
  .replace(/(白|黄)(?:头带|中带|尾柄带)/g, "$1竖带").replace(/弯曲|回折/g, "弧形")
  .replace(/尾上下叶延长成丝|尾上下叶尖长/g,"尾拉丝 深叉尾").replace(/尾叉形|尾呈叉/g,"叉尾")
  .replace(/尾短圆|尾圆形/g,"圆尾").replace(/尾深叉|叉形尾/g,"叉尾")
  .replace(/([黑白黄蓝红橙])细竖纹/g,"$1细竖带").replace(/黑白相间/g,"黑白");

const motifs = [
  "纵纹","竖带","斜纹","斜带","环纹","弧形","弧纹","网纹","鳞纹","眼带","眼斑","眼环","鳃带","胸斑","腹斑",
  "尾柄","尾根","尾边","尾尖","叉尾","圆尾","月牙尾","尖尾","背鳍","臀鳍","胸鳍","腹鳍","拉丝","鳍边",
  "长吻","尖吻","短吻","大口","背棘","背旗","额角","高背","细长","底栖","体高","鳃盖棘","鳞片","斑块","密点",
];
const colors = /[黑白灰褐红橙黄绿青蓝紫粉]/g;
const groupNames = [
  ["刺尾", /刺尾|粗皮鲷|倒吊|吊类|吊鱼|刺尾鲷|鼻鱼/], ["刺盖", /盖刺|刺盖|神仙|天使鱼|棘蝶/],
  ["蝴蝶", /蝴蝶|蝶鱼|关刀/], ["雀鲷", /雀鲷|小丑|双锯|海葵鱼|魔鱼/], ["蓝子", /蓝子|篮子|兔鱼|狐狸/],
  ["隆头", /隆头|龙鱼|濑鱼|鹦嘴|鹦鹉鱼/], ["虾虎", /鰕虎|虾虎|塘鳢|雷达鱼/], ["拟雀鲷", /拟雀鲷|草莓鱼/],
  ["花鮨", /花鮨|花鲈|宝石鱼/], ["鮨科", /石斑|鮨科/], ["鳚", /鳚|刨鱼/], ["鲀", /鲀|河豚|狗头鱼/],
  ["鳞鲀", /鳞鲀|炮弹|扳机/], ["天竺", /天竺|口孵/], ["鼠目", /鼠目|麒麟鱼|青蛙鱼/],
];
const familyGroups = s => groupNames.filter(([, re]) => re.test(s)).map(([key]) => key);
const unique = s => [...new Set(s)];
const grams = s => [...s.matchAll(/(?=([\p{Script=Han}]{2}))/gu)].map(m => m[1]);
const location = /尾柄|尾根|尾尖|背鳍|胸鳍|臀鳍|腹鳍|尾|面|脸|头|胸|腹|背|眼环|额|吻|唇/;
function traitsOf(s) {
  const compact = normalize(s);
  const features = new Set();
  for (const part of compact.split(/[ ，。、与和至及；,]/)) {
    if (!part || /无|不清|未见|无法|看不清|遮挡|看不到|缺乏|没有/.test(part)) continue;
    // Face lines must not vote for full-length body stripes. Keep the
    // position in the match even when the colour follows the noun.
    const loc = part.match(location)?.[0];
    const faceLines = /^(?:眼|吻|头|鳃|鼻|嘴|额|脸|面)/.test(part) && /纹|线/.test(part);
    if (faceLines || (/颊/.test(part) && /纹|线/.test(part))) {
      features.add("脸纹");
      for (const c of part.match(colors) || []) features.add(c + "脸纹");
      continue;
    }
    if (loc) {
      const region = /脸|面|头/.test(loc) ? "脸" : loc;
      for (const color of part.match(colors) || []) features.add("@" + color + region);
    }
    // A statement about a specific fin edge also supports an unspecific
    // catalogue description. Keep the location-specific terms too.
    if (part.includes("鳍边")) {
      for (const c of part.match(colors) || []) features.add(c + "鳍边");
    }
    if (/头|鳃盖/.test(part) && /点|点阵/.test(part)) features.add("头点");
    if (/尾柄/.test(part) && /短斑|短刺|柄刺/.test(part)) features.add("尾柄刺斑");
    for (const g of grams(part)) features.add(g);
    for (const m of motifs) if (part.includes(m)) {
      features.add(m);
      const i = part.indexOf(m);
      const side = part.slice(Math.max(0, i-4), i) || part.slice(i + m.length, i + m.length + 3);
      for (const color of side.match(colors) || []) features.add(color + m);
      if (m === "竖带") for (const count of part.match(/[单双三四五多窄宽粗细]/g) || []) features.add(count + m);
    }
    if (/弧|环纹|回折/.test(part)) features.add("曲纹");
    if (/密|多|细/.test(part) && /纵纹/.test(part)) features.add("密纵纹");
    if (/鳞片|鳞纹/.test(part)) features.add("鳞格");
    if (/尾根|尾柄/.test(part)) {
      for (const c of part.match(colors) || []) features.add(c + "尾柄");
    } else if (/尾(?!尖|边|拉丝)/.test(part)) {
      for (const c of part.match(colors) || []) features.add(c + "尾");
    }
    for (const m of ["眼带","面","脸","吻","鳍边"]) {
      if (part.includes(m)) for (const c of part.match(colors) || []) features.add(c + m);
    }
  }
  return features;
}

// Alternate age/sex patterns are search terms, not evidence about this individual.
const stages = new Map([
  ["Pomacanthus paru", "黑 黄细竖带 黄眼带 黑圆尾 黄边鳞片"],
  ["Pomacanthus arcuatus", "黑 黄细竖带 黄嘴 尾白边"],
  ["Pomacanthus imperator", "深蓝黑 蓝白同心环纹 转色时密弧形细纵纹 黑眼带 浅吻 蓝臀鳍 黄尾"],
  ["Pomacanthus semicirculatus", "褐绿 成鱼中段黄绿色 密蓝点 后身黄点 蓝鳍边 浅黄唇 黄吻"],
  ["Pomacanthus asfur", "蓝黑 白细竖带 蓝竖带 黄尾"],
  ["Pseudanthias squamipinnis", "紫红粉 雄鱼红胸鳍斑 橙眼下纹 背鳍拉丝 深叉尾 尾拉丝 蓝臀鳍"],
  ["Pseudanthias cooperi", "粉红 雄鱼体侧红竖斑 黄臀鳍 腹鳍拉丝 红叉尾 尾拉丝 眼下银纹"],
  ["Pseudanthias pleurotaenia", "深粉橙 雄鱼体侧紫方斑 红眼纹 紫尾尖 雌鱼黄底双紫纵纹"],
  ["Pygoplites diacanthus", "橙黄 幼鱼黑边白竖带 背鳍后眼斑 黄尾"],
  ["Coris gaimard", "深褐黑 成鱼蓝密点 粉头绿纹 黄尾 雌鱼偏红"],
  ["Cirrhilabrus isosceles", "橙红 终期雄鱼背鳍基部深色长斑 宽矛形尖尾"],
  ["Halichoeres garnoti", "黄褐 初期褐背 黄脸 黄体侧 白腹 终期黄头 黑竖带 黑背 白腹 暗尾 幼鱼蓝纵带"],
  ["Nemateleotris helfrichi", "淡紫 粉脸 粉吻 黑上颌 背鳍拉丝 浅尾"],
  ["Nemateleotris lavandula", "淡紫 黄脸 黄吻 黄上颌 背鳍拉丝 浅黄绿尾 截尾"],
  ["Synchiropus picturatus", "褐绿 黑心多层橙蓝环纹 橙圆尾 蓝绿边 宽胸鳍"],
  ["Zebrasoma scopas", "黄褐 高背 长吻 前浅后深 头点 浅蓝点线 网纹 白尾柄刺 暗尾"],
  ["Ctenochaetus cyanocheilus", "橙褐 头部密黄点 细蓝灰纵纹 黄眼环 蓝唇 蓝灰胸"],
  ["Serranus tabacarius", "白 黄橙宽纵带 暗眼带 深色背斑 深色尾柄斑 尾鳍深褐弧纹"],
  ["Rhinecanthus aculeatus", "白 黄吻 黑眼带 体后黑斜带 尾柄黑点成行"],
  ["Genicanthus watanabei", "浅蓝 雌鱼黑眼带 黑额斑 黑吻斑 黑背鳍边 黑臀鳍边 叉尾 黑尾边"],
  ["Naso unicornis", "灰绿 短额角 蓝尾柄刺 黄背鳍 蓝鳍边"],
  ["Acanthurus bariene", "灰褐 眼后黑点 橙眼后竖带 白尾根 黄背鳍 蓝鳍边 灰蓝细纵纹"],
  ["Elacatinus oceanops", "深蓝黑 单亮蓝纵纹 黑宽纵带 圆尾 细长"],
  ["Meiacanthus smithi", "灰白 黑眼带 眼后黑斜纹 背侧黑纵带 黑背鳍带 浅蓝尾 细长"],
  ["Valenciennea strigata", "灰白 黄头 蓝颊纹 浅尾 底栖"],
  ["Amphiprion frenatus", "红橙 单白头带 黑边 黑体斑 红鳍 红尾"],
  ["Amphiprion ephippium", "红橙 幼鱼单白头带无黑体斑 成鱼大片黑体斑无头带"],
  ["Genicanthus bellus", "蓝灰 幼鱼及雌鱼黑宽纵纹 蓝腹斑 黑背鳍 深叉尾 尾拉丝"],
  ["Ptereleotris heteroptera", "蓝灰 细长 蓝鳃线 黄尾 尾鳍大暗斑 胸鳍基部眼斑"],
  ["Ctenochaetus binotatus", "褐 浅细纵纹 淡头点 蓝眼环 背臀鳍后端双黑点 月牙尾"],
  ["Acanthurus chirurgus", "灰褐 多细暗竖带 浅尾柄 尾柄刺 体高"],
  ["Apolemichthys arcuatus", "灰白 黑宽纵纹 白腹 黑尾 白尾边 白鳍边 圆尾"],
  ["Cirrhilabrus exquisitus", "绿红 雄鱼青蓝纵纹 蓝脸纹 尾柄暗斑 雌鱼红身白吻"],
  ["Clepticus parrae", "紫 成鱼黑吻 淡紫尾 幼鱼背部黑白斑 背鳍前黑斑"],
]);

function similarity(tags, observed, body) {
  const [base,...rest] = tags.split(" ");
  const marks = traitsOf(rest.join(" "));
  const baseColours = unique(normalize(base).match(colors) || []);
  const match = baseColours.filter(c => body.includes(c)).length;
  const hits = [...observed].filter(g => marks.has(g));
  const strong = ["密纵纹","竖带","曲纹","环纹","网纹","叉尾","圆尾","月牙尾","拉丝","眼斑","眼带","额角","长吻","鳞格"];
  const overlap = hits.reduce((v, g) => v + (strong.includes(g) ? 4.2 : g[0] === "@" ? 2.8 :
    g.length > 2 ? 2.1 : motifs.includes(g) ? 1 : 0.75), 0);
  const score = overlap / Math.max(1, Math.sqrt(marks.size / 24)) +
    (match ? 1 + 4 * match / Math.max(1, Math.min(baseColours.length,body.length)) : 0);
  return { score, hits: hits.length };
}

function threeWhiteBars(o) {
  const bands = o.marks.filter(m => /白/.test(m) && /带|竖纹/.test(m) && !/未见|遮挡|似乎|不清|没有/.test(m));
  return bands.length >= 3 && [/头|鳃/,/中|体侧/,/尾柄|尾根/].every(area => bands.some(m => area.test(m)));
}

// Width of the head bar, the caudal peduncle bar and the black
// border are separate observations. Never infer one from another.
function middleBar(o) {
  const widths = new Set();
  for (const clause of [...o.marks, o.features].join("，").split(/[。，、；,]/)) {
    if (/不清|模糊|可能|疑似|看不|未见|遮挡|不宽|不窄/.test(clause)) continue;
    const band = clause.match(/(?:体(?:侧中部|侧正中|侧|中部?|中段)|中间|中央|第二[条道])(?:的|有|处|一条|一道|明显|较)*([细窄宽粗])?白色?(?:竖|垂直)?(?:条带|带|纹)(?:明显|较为|比较|较|非常|偏|很|极)?([细窄宽粗])?/);
    const w = band && (band[1] || band[2]);
    if (w) widths.add(/[细窄]/.test(w) ? "narrow" : "wide");
  }
  return widths.size === 1 ? [...widths][0] : "";
}

function conflicts(o, row, marks, threeBars) {
  if (!row.traits) return 0;
  // Count only complete, explicit white bars. A missing/hidden bar is never a negative.
  const count = marks.match(/(单|双|三|四)[窄宽粗细]*白[窄宽粗细]*竖带/)?.[1] ||
    (threeBars ? "三" : "");
  const expected = row.traits.match(/(单|双|三|四)[窄宽粗细]*白[窄宽粗细]*(?:竖带|头带)/)?.[1];
  if (count && expected && count !== expected && /^Amphiprion /.test(row.scientific)) return Infinity;
  // A short label may omit fine lines. Deprioritize this text match but
  // let a real photographic neighbour through for the independent review.
  if (/(多|密|细)[灰白浅深蓝黑黄紫]*纵纹/.test(marks) &&
      /体侧[^，。、]{0,14}(?:纵纹|密布[^，。、]{0,8}纹)/.test(o.features) && !/纵纹|弧|环纹|迷宫|波状/.test(row.traits) &&
      !stages.has(row.scientific) && !row.traits.includes("转色")) return 14;
  return 0;
}

// Morphology and the original image are the evidence. A model name only adds a
// candidate for review. Never match "蓝吊" inside "粉蓝吊", or use a user's suggested name as evidence.
export function rankAtlas(rows, o, neighbours = [], photo = false) {
  const observed = traitsOf(o.marks.join(" "));
  if (/弯曲|回折|弧形|环纹/.test(o.features)) observed.add("曲纹");
  for (const g of traitsOf(o.features)) {
    if (["叉尾","深叉尾","圆尾","拉丝","额角","长吻","眼带","眼斑","密纵纹","鳍边","体高","网纹","背棘","细长"].includes(g)) observed.add(g);
  }
  if (/深叉|叉形/.test(o.features + o.marks.join(""))) observed.add("叉尾");
  const horn = /额.{0,10}角|额角/.test(o.features) && observed.has("额角");
  const threeBars = threeWhiteBars(o);
  if (threeBars) {
    observed.add("三竖带");
    observed.add("白竖带");
  }
  const marks = normalize(o.marks.filter(m => !/^(?:眼|吻|头|鳃|尾|鳍|鼻|嘴|额|脸|面)/.test(m) &&
    !/未见|不清|遮挡|疑似|没有|看不到|似乎/.test(m)).join(" "));
  const body = unique(normalize(o.body.split(/[，。、,]/)[0]).match(colors) || []);
  const groups = familyGroups(o.group), others = familyGroups(o.other || "");
  const guesses = (o.guesses || []).map(x => x.trim().toLowerCase());
  const clown = /小丑|双锯|海葵鱼/.test(o.group + o.other);
  const barredClown = clown && (threeBars || /三[窄宽粗细]*白[窄宽粗细]*竖带/.test(marks));
  const middle = barredClown && o.quality === "clear" ? middleBar(o) : "";
  const scores = rows.map(r => {
    const families = familyGroups(r.family);
    const familyScore = families.some(f => groups.includes(f)) ? 3.6 : families.some(f => others.includes(f)) ? 2.3 : 0;
    let best = similarity(r.traits, observed, body);
    if (stages.has(r.scientific)) {
      const juvenile = similarity(stages.get(r.scientific), observed, body);
      // Nearby colours on an alternate form must not erase a real marking
      // on the catalogue photo. Do not sum evidence across distinct stages.
      best = { score: Math.max(juvenile.score, best.score), hits: Math.max(juvenile.hits, best.hits) };
    }
    const guessed = r.terms.some(term => guesses.includes(term));
    const feature = horn && r.traits.includes("额角") ? 12 : 0;
    // Some juveniles have a narrow band even when the adult bar is very
    // wide. Change the order of inspection, never exclude by width alone.
    const width = middle === "narrow" ? (/三窄白竖带/.test(r.traits) ? 4 : /中白带极宽/.test(r.traits) ? -4 : 0) :
      middle === "wide" && /中白带极宽/.test(r.traits) ? 5 : 0;
    const score = best.score + familyScore + feature + width + (clown && /^Amphiprion /.test(r.scientific) ? 6 : 0) -
      conflicts(o,r,marks,threeBars);
    return { ...r, score, hits: best.hits + (width > 0 ? 1 : 0), guessed };
  }).filter(r => Number.isFinite(r.score)).sort((a,b) => b.score - a.score || a.key.localeCompare(b.key));
  const best = new Map();
  for (const row of scores) if (!best.has(row.identity)) best.set(row.identity, row);
  const ranked = [...best.values()];
  const guessed = ranked.filter(r => r.guessed);
  // Use the complete confirmed pattern only when at least three competing
  // taxa have the same number of distinct white bars. The user never
  // supplies this classification; unclear or occluded marks keep the broad list.
  if (barredClown) {
    const barred = ranked.filter(r => /^Amphiprion /.test(r.scientific) && /三[窄宽粗细]*白[窄宽粗细]*竖带/.test(r.traits));
    if (barred.length >= 3) return barred;
  }
  const primary = ranked.slice(0,4);
  const peers = confusionSets.find(set => set.includes(ranked[0]?.scientific)) || confusionSets.find(set => set.includes(guessed[0]?.scientific)) || [];
  const near = ranked.filter(r => peers.includes(r.scientific) && !primary.includes(r)).slice(0,2);
  const extra = guessed.filter(r => !primary.includes(r) && !near.includes(r)).slice(0,2);
  // Reserve slots for different ways to retrieve a picture. A neighbour never
  // bypasses the pattern exclusions or receives a confidence bonus.
  const similar = unique(neighbours.map(k => best.get(scores.find(r => r.key === k)?.identity)).filter(Boolean));
  if (similar.length) {
    const close = similar.slice(0,2);
    const sibling = close.flatMap(photo => {
      const set = confusionSets.find(s => s.includes(photo.scientific));
      return set ? ranked.filter(r => set.includes(r.scientific) && !close.includes(r)) : [];
    }).find(r => !ranked.slice(0,photo ? 2 : 3).includes(r));
    // With a single framed subject, reserve two places for each search,
    // then prefer candidates retrieved by both. Do not let a long list of
    // guesses or the siblings of the first reference fill all seven slots.
    if (photo) {
      const overlap = similar.filter(r => ranked.slice(0,15).includes(r));
      const siblingOfGuess = guessed[0] && confusionSets.find(set => set.includes(guessed[0].scientific));
      const comparison = siblingOfGuess && ranked.find(r => siblingOfGuess.includes(r.scientific) &&
        !r.guessed && !close.includes(r) && !ranked.slice(0,2).includes(r));
      return unique([...ranked.slice(0,2), ...close, guessed[0], ...overlap, sibling || comparison, ...similar.slice(2,5),
        ...ranked.slice(2,4), ...near, ...similar, ...ranked].filter(Boolean));
    }
    return unique([...ranked.slice(0,3), ...close, sibling, guessed[0], near[0],
      similar[2], guessed[1],...near,...ranked].filter(Boolean));
  }
  return unique([...primary,...near,ranked[4],...extra,...ranked].filter(Boolean));
}

// Symmetric lookalike groups. These only add competing pictures, never award a match.
const confusionSets = [
  ["Amphiprion ocellaris", "Amphiprion percula", "Amphiprion biaculeatus", "Amphiprion latezonatus"],
  ["Amphiprion frenatus", "Amphiprion melanopus", "Amphiprion rubrocinctus"],
  ["Pomacanthus imperator", "Pomacanthus semicirculatus", "Pomacanthus annularis", "Chaetodontoplus septentrionalis"],
  ["Pomacanthus asfur", "Pomacanthus maculosus"],
  ["Pomacanthus arcuatus", "Pomacanthus paru"],
  ["Pseudanthias cooperi", "Pseudanthias pleurotaenia", "Pseudanthias rubrizonatus"],
  ["Chrysiptera hemicyanea", "Pomacentrus auriventris", "Chrysiptera parasema", "Chrysiptera taupou"],
  ["Chromis viridis", "Chromis atripectoralis"],
  ["Heniochus acuminatus", "Heniochus diphreutes"],
  ["Zebrasoma scopas", "Zebrasoma flavescens"],
  ["Zebrasoma desjardinii", "Zebrasoma velifer"],
  ["Naso brevirostris", "Naso annulatus", "Naso unicornis"],
  ["Elacatinus oceanops", "Plagiotremus rhinorhynchos", "Labroides dimidiatus", "Aspidontus taeniatus", "Meiacanthus smithi"],
  ["Acanthurus sohal", "Acanthurus lineatus"],
  ["Acanthurus japonicus", "Acanthurus nigricans", "Acanthurus leucosternon"],
  ["Salarias ramosus", "Salarias fasciatus"],
  ["Siganus vulpinus", "Siganus unimaculatus"],
  ["Nemateleotris helfrichi", "Nemateleotris lavandula"],
  ["Synchiropus picturatus", "Synchiropus splendidus"],
  ["Ctenochaetus cyanocheilus", "Ctenochaetus striatus", "Ctenochaetus strigosus"],
];

const maxImage = 48 * 1024;

// Position and swimming direction can be opposite. Compare only an explicit
// spatial description against the first frame's normalized box.
export function locatedBox(o) {
  const box = o.box;
  if (!Array.isArray(box) || box.length !== 4 ||
      !box.every(n => Number.isInteger(n) && n >= 0 && n <= 1000)) return false;
  const [x,y,right,bottom] = box;
  if (right - x < 45 || bottom - y < 45 || (right - x)*(bottom - y) > 420000) return false;
  const pos = o.position.split(/[，,。；]|朝|向|游往/)[0];
  const side = pos.match(/(?:画面|图中|图像|偏|靠|^)(左|右)(?:侧|边|上|下|中|方|前|后|半|$)/)?.[1];
  return !(side === "右" && x + right < 850 || side === "左" && x + right > 1150);
}

// Optional detail on the first support frame only. Accept numbers, never
// model-supplied filter syntax or file paths. Keep the uncropped view alongside.
export async function detailViews(observations, groups, { ffmpegPath = "ffmpeg" } = {}, signal) {
  const details = observations.map(() => null);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)]);
  for (const [i,o] of observations.entries()) {
    if (deadline.aborted || !locatedBox(o)) continue;
    const [x,y,right,bottom] = o.box;
    const w = right-x, h = bottom-y;
    const left = Math.max(0, Math.floor(x-w*0.24));
    const top = Math.max(0, Math.floor(y-h*0.24));
    const width = Math.min(1000,Math.ceil(right+w*0.24))-left;
    const height = Math.min(1000,Math.ceil(bottom+h*0.24))-top;
    const frame = groups[o.window]?.[o.frames[0]-1]?.frame;
    if (!frame) continue;
    const crop = `crop=iw*${width}/1000:ih*${height}/1000:iw*${left}/1000:ih*${top}/1000,`;
    const encode = (size,quality) => new Promise(resolve => {
      const filter = crop + `scale=${size}:${size}:force_original_aspect_ratio=decrease,format=yuvj420p`;
      const child = execFile(ffmpegPath, ["-v","error","-max_alloc","100000000","-protocol_whitelist","pipe",
        "-f","jpeg_pipe","-i","pipe:0","-an","-map_metadata","-1","-frames:v","1","-vf",filter,
        "-threads","1","-q:v",quality,"-c:v","mjpeg","-f","image2pipe","pipe:1"],
      { signal:deadline, timeout:3000, killSignal:"SIGKILL", encoding:"buffer", maxBuffer:96*1024 },
      (err, bytes) => resolve(err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && size > 420 && !deadline.aborted ?
        encode(420,"6") : !err && bytes?.length > 128 ? bytes.toString("base64") : null));
      child.stdin.on("error", () => {});
      child.stdin.end(Buffer.from(frame,"base64"));
    });
    details[i] = await encode(576,"4");
  }
  signal.throwIfAborted();
  return details;
}

const maxSource = 7 * 1024 * 1024;
function checkedJpeg(bytes) {
  if (bytes.length < 128 || bytes.length > maxImage || bytes.readUIntBE(0, 3) !== 0xffd8ff ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw Error("ATLAS_FORMAT");
  return bytes.toString("base64");
}

export async function atlasThumbnail(pic, { signed, send = fetch, media = {}, signal }) {
  if (!cdn.test(pic) && !cos.test(pic)) throw Error("ATLAS_ORIGIN");
  const url = cos.test(pic) ? await signed(pic) : pic;
  if (!url || url.split("?")[0] !== pic) throw Error("ATLAS_ORIGIN");
  const res = await send(url, { signal, redirect: "error", credentials: "omit" });
  const type = res.headers.get("content-type")?.split(";")[0].toLowerCase();
  if (!res.ok || !res.body || !["image/png","image/jpeg","image/webp","application/octet-stream"].includes(type) ||
      Number(res.headers.get("content-length")) > maxSource) {
    await res.body?.cancel();
    throw Error("ATLAS_UNAVAILABLE");
  }
  const parts = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > maxSource) throw Error("ATLAS_LIMIT");
    parts.push(chunk);
  }
  // Same forced demuxer, image dimension checks, EXIF removal and cleanup as private uploads.
  const files = decodeMedia("photo", [Buffer.concat(parts).toString("base64")]);
  const [data] = await extractFrames(files, { ...media, atlasThumbnail: true, signal });
  return checkedJpeg(Buffer.from(data, "base64"));
}

// Cloud test is intentionally offline. Only its current catalog may select from this
// read-only thumbnail mirror. Never contact production or use a production credential.
export async function mirrored(directory, key) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("ATLAS_FORMAT");
  const file = await open(join(directory, key + ".jpg"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxImage) throw Error("ATLAS_FORMAT");
    return checkedJpeg(await file.readFile());
  } finally { await file.close(); }
}

export function createFishAtlas({ pool, stateId, signed, media, mirror, load, read = readFishCatalog,
  search = createPhotoSearch(media?.ffmpegPath) }) {
  const cache = new Map();
  const picture = async (row, signal) => {
    const saved = cache.get(row.key);
    if (saved?.until > Date.now()) return saved.frame;
    const frame = load ? await load(row, signal) : mirror ? await mirrored(mirror, row.key) :
      await atlasThumbnail(row.pic, { signed, media, signal });
    if (!frame || frame.length > 65536) throw Error("ATLAS_FORMAT");
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(row.key, { frame, until: Date.now() + 15 * 60 * 1000 });
    return frame;
  };

  return async function select(observations, signal, photos = [], details = []) {
    const rows = await read(pool, stateId);
    const rankings = [];
    // Cap CPU work on small hosts. The worker is serial, accepts only decoded
    // RGB and never sees a list of species, credentials or the upload stream.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
    let remaining = 6;
    const lookup = async frame => {
      if (!frame || remaining <= 0 || deadline.aborted) return [];
      remaining--;
      try { return await search(rows, frame, deadline); }
      catch { signal.throwIfAborted(); return []; }
    };
    const area = o => {
      if (o.box?.length !== 4) return 0;
      const [x,y,right,bottom] = o.box;
      return (right-x)*(bottom-y);
    };
    for (const [i,o] of observations.entries()) {
      // A tiny background fish must not disable whole-image search for a
      // dominant subject. Its own choices never receive the main subject's hits.
      const group = observations.filter(other => other.window === o.window);
      const leading = area(o) >= 220000 && group.every(other => other === o || (area(other) > 0 && area(other) < area(o)*0.55));
      const singlePhoto = !!photos[o.window] && group.length === 1;
      const focused = singlePhoto && o.quality === "clear" && area(o) >= 20000 && details[i];
      const subject = focused ? await lookup(details[i]) : [];
      const whole = !subject.length && (group.length === 1 || leading) ? await lookup(photos[o.window]) : [];
      // For a video, never search a full tank for a specific individual. Use
      // only its box on its own clearest numbered frame. A crop can add other
      // options but cannot directly establish the answer.
      const crop = singlePhoto ? subject :
        o.quality === "clear" && area(o) >= 20000 && (!whole.length || area(o) < 180000) ? await lookup(details[i]) : [];
      const neighbours = unique([...whole.slice(0,1), ...crop.slice(0,2), ...whole, ...crop]);
      rankings.push(rankAtlas(rows, o, neighbours, singlePhoto));
    }
    const perFish = Math.min(7, Math.floor(36 / rankings.length));
    const work = new Map();
    for (let j = 0; j < perFish + 2; j++) {
      for (const ranked of rankings) {
        const row = ranked[j];
        if (row && work.size < 42) work.set(row.key, row);
      }
    }
    const limit = AbortSignal.any([signal, AbortSignal.timeout(24000)]);
    const queue = work.values();
    const loaded = new Map();
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (const row of queue) {
        if (limit.aborted) return;
        try {
          const frame = await picture(row, AbortSignal.any([limit, AbortSignal.timeout(6000)]));
          loaded.set(row.key, frame);
        } catch { /* Missing images cannot be counted or used as evidence. */ }
      }
    }));
    signal.throwIfAborted();
    const images = [], used = new Map();
    const choices = rankings.map(ranked => {
      const set = [];
      for (const [i,r] of ranked.entries()) {
        if (!loaded.has(r.key)) continue;
        if (!used.has(r.key)) {
          used.set(r.key, images.length);
          images.push({ id: r.id, name: r.name, scientific: r.scientific, traits: r.traits,
            juvenile: stages.get(r.scientific) || "", frame: loaded.get(r.key) });
        }
        set.push({ ref: used.get(r.key), hits: r.hits, first: i === 0, guessed: r.guessed });
        if (set.length >= perFish) break;
      }
      return set;
    });
    return { images, choices };
  };
}
