// A problem is a supported sign to check, not a disease. Keep these rows
// independent of the number of accepted differential/treatment cards.
// Each check is a low-risk observation already covered by the triage guide.
const signs = [
  ["breathing", "呼吸与循环", /浮头|急喘|喘气|大口喘|张嘴喘|呼吸.{0,4}(?:急|快|困难|费力)|冲水口|停泵|停电|回水泵停/,
    "先看水面扰动、回水和同缸鱼的呼吸。", ["oxygen","ammonia","exposure","velvet","flukes","brooklynella"]],
  ["balance", "游姿与平衡", /失衡|翻肚|翻滚|倒游|侧翻|打转|失去平衡|浮不起来|沉不下去|转圈/,
    "在不追赶时看能否保持平衡和方向。", ["balance","oxygen","ammonia","exposure","bubbles"]],
  ["eye", "眼部变化", /[突凸鼓蒙]眼|眼(?:睛|球|周|部|内|眶|表)?.{0,6}(?:外凸|外突|凸出|突出|隆起|外鼓|鼓起|浑浊|混浊|气泡|泡样|发雾|发白|出血|肿胀|红肿|蒙了|起雾|雾蒙蒙|白蒙蒙|蒙白)/,
    "在白光下比较双眼的轮廓和眼表。", ["eye","bubbles","flukes"]],
  ["mouth", "口鼻与颌部", /(?:嘴|吻端|口部|上颌|下颌|口唇|嘴唇|口鼻).{0,9}(?:红肿|歪|破|伤|溃|闭不上|合不上|无法闭合|不能闭合|突出|伸出|鼓出|外翻|膨出|脱出|隆起|团块|球状|肉质)/,
    "核对口部能否闭合，有无破损和取食困难。", ["injury","bacterial","feeding"]],
  ["gills", "鳃部与擦蹭", /(?:鳃盖|鳃丝).{0,9}(?:不对称|发红|异常|不动|张开|不合|闭不上|合不上|破损)|甩头|甩鳃|蹭缸|擦身|蹭石|蹭砂|擦缸|偏鳃/,
    "比较两侧鳃盖是否对称，留意是否反复擦蹭。", ["flukes","marine-ich","velvet","exposure","injury"]],
  ["fin", "鳍与尾部损伤", /(?:鳍|尾巴|鱼尾|尾缘|尾部).{0,16}(?:缺口|缺损|破损|破了|破裂|溃烂|烂|裂(?:开|口|痕|缝)|撕裂|充血|出血|受伤|被咬|残缺|缩短|开叉|腐蚀|发红|少了一块)|烂尾|烂鳍|断鳍|裂鳍/,
    "对比鳍缘缺损是否扩大，观察有无追咬。", ["injury","bacterial","mucus"]],
  ["wound", "体表损伤", /红斑|血斑|掉鳞|烂身|溃疡|擦伤|刮伤|伤口|体侧.{0,7}(?:红肿|出血|破洞|充血|破损|发红)|皮肤.{0,6}(?:出血|破损|红肿)|咬伤|破皮/,
    "对比同一位置的大小、深浅和边缘变化。", ["injury","bacterial","scuticociliates","mucus"]],
  ["spots", "白点或颗粒", /白点(?!病|药)|白色.{0,6}(?:小点|圆点|颗粒|粒状|细点|小粒)|小白(?:颗粒|粒|点)|白颗粒|盐粒|撒盐|米粒/,
    "用白光近照比较点的分布，区分颗粒、花纹和反光。", ["marine-ich","lymphocystis","mucus"]],
  ["powder", "细粉状变化", /细粉|粉末|粉尘|金粉|绒状|粉状|细密.{0,4}点/,
    "换白光侧看细粉感是否仍在，同时观察呼吸。", ["velvet","marine-ich"]],
  ["film", "体表膜与黏液", /脱皮|脱膜|白膜(?!病)|黏液(?!便)|粘液(?!便)|白色絮状|棉絮|厚膜|灰膜/,
    "留意是局部附着，还是成片扩展或脱落。", ["mucus","brooklynella","flukes","bacterial"]],
  ["attachment", "表面附着物", /附着物|异物|圆柱(?:状|形)|片状物|突出物|附着的|粘附物/,
    "换角度核对是在鱼体上、玻璃上还是水中，先别按病灶处理。", []],
  ["lumps", "结节或赘生物", /菜花状|疣状|结节|肉疙瘩|疙瘩状|赘生物/,
    "固定角度比较隆起的位置、大小和数量。", ["lymphocystis","mucus"]],
  ["erosion", "头部或侧线凹损", /(?:头部|头顶|侧线).{0,7}(?:侵蚀|凹坑|小坑|凹洞|凹损|糜烂)/,
    "同位置复拍头部及侧线，比较凹损范围是否扩大。", ["hlle","injury"]],
  ["dark", "黑点变化", /黑点(?!病)|黑色小点|黑色颗粒/,
    "与旧照片比较，区分原有花纹和新出现的黑点。", ["black-spot"]],
  ["weight", "体形与消瘦", /消瘦|变瘦|瘦背|凹背|瘦成|体重下降|缩腹|(?:腹部|肚子|背线).{0,5}(?:凹陷|干瘪|下陷)/,
    "用同角度侧照对比背线、腹部和体形变化。", ["chronic","gut","feeding"]],
  ["abdomen", "腹部膨大", /腹胀|腹水|(?:肚子|腹部).{0,6}(?:鼓起|膨大|胀大|肿大|膨隆|变大)/,
    "比较两侧隆起是否对称，留意游姿是否改变。", ["abdomen","gut"]],
  ["gut", "排便与消化", /白便|拖便|粪便异常|黏液便|反流|吐食/,
    "记录排便变化是否反复，有没有同时消瘦。", ["gut","chronic"]],
  ["intake", "摄食与吞咽", /拒食|不(?:再|肯|愿意|能|会)?(?:自己|主动|自主)?(?:吃|进食|开口)|没(?:有)?(?:再)?(?:主动|自主|自己)?(?:吃|进食)|吞不下|没吞下|胃推|灌食|辅助喂食|含了又吐|吐掉|吐出/,
    "核实上次自主吞下食物的时间，区分追食、咬住和吞下。", ["feeding","gut","chronic"]],
];

// Suppress a corrected observation only for that sign. A corrected appetite
// must not remove an unrelated wound, and vice versa.
const changed = [
  ["lumps", /菜花状|疣状|结节|肉疙瘩|疙瘩状|赘生物/],
  ["spots", /白点|白色颗粒|小白粒|盐粒/],
  ["wound", /红斑|血斑|伤口|擦伤|破皮|掉鳞|溃疡/],
  ["fin", /烂鳍|烂尾|(?:鳍|尾巴|尾部).{0,5}(?:缺口|破损|缺损|撕裂|开裂|破了)|(?:背|尾|胸|臀|腹)鳍(?=(?:已经|也|都|已)?(?:好了|恢复(?:正常|了)))/],
  ["weight", /消瘦|变瘦|缩腹/],
  ["film", /白膜|黏液|粘液|脱膜|脱皮/],
  ["gut", /白便|拖便/],
];
export function resolvedSigns(text) {
  const cleared = [];
  if (/如果|假如|可能|会不会|是不是|是否|[吗么？?]/.test(text)) return cleared;
  for (const [key, re] of changed) {
    const match = text.match(re);
    if (!match) continue;
    if (/(?:没有|没了|没发现|不存在|看错了?|不是|未见|并无|不再有)(?:明显的?|真的|任何|再|看到|新的)?$/.test(text.slice(0, match.index)) ||
        /^(?:已经|也|都|现在|其实|完全|已|只是|确认|看清了|是){0,4}(?:消失|不见了|看不见了|没了|恢复正常|恢复了|好了|痊愈|看错|误判|(?:缸壁|鱼缸|玻璃|水面|灯光|镜头|灯|水中)?(?:的|上|上的)?(?:反光|气泡|脏东西|污渍)|原有花纹|正常花纹)/.test(text.slice(match.index + match[0].length)) ||
        key === "fin" && /鳍.{0,2}(?:其实|并)?(?:没有|没|无)缺口/.test(match[0])) cleared.push(key);
  }
  return cleared;
}
export function removeCleared(text, cleared) {
  if (!cleared.size) return text;
  return text.split(/[，,。；;、]|以及|同时/).map(part => {
    for (const [key, , re] of signs) if (cleared.has(key) && re.test(part)) {
      // Keep the other words in a mixed clause.
      part = part.replace(new RegExp(re.source, "g"), "");
    }
    return part;
  }).join("，");
}

const positive = (part, re) => {
  const hit = part.match(re);
  if (!hit) return false;
  const prior = part.slice(0, hit.index);
  if (/会不会|能不能|是不是|有没有|是否|假如|如果|万一|预防|问一下|不能判断|难以判断|看不清/.test(prior) ||
      /不再|并不|未见|未发现|没看到|没有|并无|不能确认|看不出|不是|从未|之前|曾经|无/.test(prior.slice(-8)) ||
      /未见|没有|并无|未发现|无明显|没看到|看不清|看不出|未发现|并未/.test(hit[0]) ||
      /^(?:吗|么|呢|[？?]|不明显|已好|好了|消失|消退|已消|恢复正常|没有了)/.test(part.slice(hit.index + hit[0].length))) return false;
  return true;
};
export const subject = part => part.match(/(?:左侧|右侧|左边|右边|前方|后方|前景|背景|上方|下方|远处|旁边|中央|中间|另[一1]条|第[一二三四1-4]条)(?:的|那条|这条|一条|另有一条)?(?:[红橙黄蓝紫白黑灰绿大小条斑纹色小丑神仙]{0,6})鱼/)?.[0] || "";

// The same sign can affect different fish, different fins or just one eye.
// A recovery of the right eye must not dismiss the left eye. An unspecified
// recovery in a group is not evidence that every fish has recovered.
const eyeSide = /(?:另(?:外)?一|一|[左右])(?:侧|只|边)?(?:的)?眼/;
const finSite = /(?:[左右](?:侧|边)?)?(?:背|尾|胸|腹|臀)鳍|尾巴/;
function site(key, text) {
  if (key === "eye" || key === "profile") return text.match(eyeSide)?.[0].replace(/外|侧|只|边|的/g, "") || "";
  if (["breathing","balance","intake","assisted"].includes(key)) return "";
  return text.match(finSite)?.[0].replace("尾巴", "尾鳍").replace(/侧|边/g, "") ||
    text.match(/头顶|头部|体侧|腹部|背部|尾柄/)?.[0] || "";
}
export const together = /(?:(?:这|那)?(?:两条|三条|几条)(?:鱼)?.{0,6}都|这些鱼|所有鱼|全部的?鱼|全缸|同缸的鱼都|它们都)/;
const sideOnly = /[左右](?:边|侧)(?:的)?(?:那条|这条)鱼?/;
const namedFish = /(?:粉蓝|黄金|黄|蓝|紫|鸡心|天狗)吊|皇后(?:神仙鱼?)?|法国神仙鱼?|公子小丑鱼?|小丑鱼/;
export const reference = text => subject(text) || text.match(namedFish)?.[0] || text.match(sideOnly)?.[0] || "";

export function corrections(parts, past, updates) {
  const names = new Set([...parts.map(p => p.who), ...past.flatMap(r => [
    reference(r.subject || ""), ...(r.signs || []).map(reference),
  ])].filter(Boolean));
  const group = names.size > 1 || [...names].some(n => /另[一1]条|第[二三四234]条/.test(n));
  const changes = new Map();
  const keys = ["eye","profile","breathing","balance","intake","assisted", ...changed.map(([k]) => k)];
  const id = (key, who, place) => key + "|" + who + "|" + place;
  const aliases = new Map();
  for (const side of ["左", "右"]) {
    const matches = [...names].filter(n => n.startsWith(side) && !sideOnly.test(n));
    if (matches.length === 1) aliases.set(side, matches[0]);
  }
  const identity = who => group ? (sideOnly.test(who) && aliases.get(who[0]) || who) : "*";
  for (const [i, { text, who, turn }] of parts.entries()) {
    const target = together.test(text) ? "*" : identity(who);
    for (const key of updates(text)) changes.set(id(key, target, site(key, text)), { i, turn });
  }
  // Indexed lookups also bound work for messages with many short clauses.
  return (text, who, after) => {
    const cleared = new Set();
    if (!changes.size) return cleared;
    for (const key of keys) {
      const place = site(key, text);
      const applies = owner => {
        const all = changes.get(id(key, owner, ""));
        const local = place && changes.get(id(key, owner, place));
        return all && after(all) || local && after(local);
      };
      if (applies("*") || applies(identity(who))) cleared.add(key);
    }
    return cleared;
  };
}

export function clauses(text, turn) {
  return text.split(/[。！!；;\n]|(?<=[？?])/).flatMap(sentence => {
    let who = "";
    return sentence.split(/[，,]|但是|不过|但(?:现在)?|而(?=左|右|另|第)|、(?=左|右|另|第|[背尾胸腹臀]鳍)/)
      .map(chunk => {
        const part = chunk.trim();
        const label = reference(part);
        who = label || who;
        return { turn, text: part, who, inherited: !label && !!who };
      }).filter(p => p.text);
  });
}

// Use only the original grounded evidence. Never create a finding from the
// model's choice of a treatment, its own paraphrase or an earlier suggestion.
export function collectIssues(facts, records) {
  const bySign = new Map();
  const named = new Set(facts.symptoms.split(/[，,。；;、]/).map(reference).filter(Boolean));
  const whoIn = named.size > 1 ? reference : subject;
  const note = (key, source, possible, who = "") => {
    const id = who ? key + "-" + who : key;
    if (!bySign.has(id)) bySign.set(id, { key, who, sources: [], possible: true });
    const item = bySign.get(id);
    if (!item.sources.includes(source)) item.sources.push(source);
    if (!possible) item.possible = false;
  };
  const inspect = (text, source, possible) => {
    for (const sentence of text.split(/[。；;！？!?\n]/)) {
      let who = "";
      for (const part of sentence.split(/[，,、]|但是|不过|并且/)) {
        who = whoIn(part) || who;
        if (!part || /白点病药|白点药|照明反光|原有花纹/.test(part)) continue;
        const cleared = resolvedSigns(part);
        for (const [key, , re] of signs) {
          if (positive(part, re) && !cleared.includes(key)) note(key, source, possible || /可能|疑似|可疑|不确定|好像/.test(part), who);
        }
      }
    }
  };
  for (const text of [facts.symptoms, facts.changes, facts.water]) if (text) inspect(text, "描述", false);
  for (const record of records) {
    const ref = record.ref.split("（")[0];
    if (["rim", "possible", "asymmetric"].includes(record.profile) ||
        ["cloudy", "blood", "bubble"].includes(record.surface)) {
      note("eye", ref, true, subject(record.subject || ""));
    }
    for (const row of record.signs || []) {
      const sign = row.split(" · ").at(-1);
      inspect(sign, ref, sign.startsWith("待核实"));
    }
  }
  return signs.flatMap(([key, title, , check, cards]) =>
    [...bySign.values()].filter(item => item.key === key).map(({ who, sources, possible }) =>
      ({ key, who, label: who ? who + " · " + title : title, sources, possible, check, cards })));
}

// Do not turn ocular signs in one fish and anorexia in its tankmate
// into a single combined emergency.
export function splitSubjects(issues = []) {
  const owners = key => issues.filter(i => i.key === key).map(i => i.who);
  const eyes = owners("eye"), intake = owners("intake");
  return !!(eyes.length && intake.length && eyes.every(a => intake.every(b =>
    a !== b && (a && b || /另[一1]条|第[二三四234]条/.test(a + b)))));
}

export function linkIssues(issues, possibilities, urgent) {
  return issues.map(({ cards, ...issue }) => {
    let check = issue.check;
    if (urgent && issue.key === "intake") check = "先核实此前能否自主吞咽。紧急情况未稳定前不要试喂或强灌。";
    const ids = possibilities.filter(p => {
      if (!cards.includes(p.id)) return false;
      const owner = reference(p.basis);
      if (issue.who && owner && owner !== issue.who) return false;
      // An eye and an oral wound can both be injuries. Do not attach one
      // patient's treatment to another simply because the category matches.
      return !issue.who || owner || !issues.some(other => other.who && other.who !== issue.who && other.cards.includes(p.id));
    }).map(p => p.id);
    return { ...issue, check, ids };
  });
}
