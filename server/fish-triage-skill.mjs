// The model selects evidence. Treatment, contraindications and references are
// assembled exclusively from the same versioned cards as the standalone skill.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const skillFile = name => readFileSync(new URL("./skills/marine-fish-triage/" + name, import.meta.url), "utf8");
const instructions = skillFile("SKILL.md").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
const cards = JSON.parse(skillFile("references/cases.json"));
const byId = new Map(cards.map(card => [card.id, card]));
if (!cards.length || byId.size !== cards.length || cards.some(card => !/^[a-z-]+$/.test(card.id) ||
    ["name", "clues", "limits", "care", "avoid"].some(k => !card[k]?.trim()) || !card.sources?.length)) {
  throw Error("INVALID_TRIAGE_LIBRARY");
}

const followUp = new Map([
  ["retake", "等鱼稳定后，用白光分别拍一张完整侧面和一张异常部位近照。关掉滤镜，尽量避开缸壁反光。"],
  ["course", "记录第一次出现异常的时间，以及同一处病灶有没有扩大、加深或反复出现。"],
  ["spread", "看同一套水里还有哪几条鱼出现变化，是同时发生，还是陆续发生。"],
  ["breathing", "在不惊动鱼的情况下，比较两侧鳃盖开合和同缸鱼的呼吸，留意是否持续到水面或水流口喘气。"],
  ["feeding", "下次正常喂食时观察它能否追食、吞下或又吐出，留意腹部是否继续变瘦。"],
  ["water", "把水温、盐度或比重、pH 和氨与平时对照。拍下试剂名称、单位和读数，区分总氨氮与游离氨。"],
  ["equipment", "检查回水、气泵和温控是否正常，核对异常前有无停电、换水或更换滤材。"],
  ["contact", "回看近期是否入鱼、共用水或器具，隔离盒是否与主缸连通。"],
  ["injury", "留意同缸追咬、争食和容易刮碰的造景，比较伤口边缘是否变红或向外扩大。"],
  ["medicine", "核对已经用过的产品全名、有效成分、最后使用时间及鱼的反应，暂时不要叠加处理。"],
  ["spots", "在白光下对比旧照，分清是原有花纹、一粒粒圆点、一层细粉、固定的疙瘩，还是成片黏液。"],
  ["eyes", "从正面和侧面比较两只眼，分清眼表发雾、眼球外凸和眼内气泡。"],
  ["setup", "确认有没有与主缸完全分水、能稳定供氧、控温和控制氨的治疗缸。"],
]);
const prompt = [
  instructions,
  "现在执行结构化图文试诊。只输出一个 JSON 对象，不附加解释。处理、禁忌、来源、玩家原话由系统填写，以下字段中不写药名、剂量、操作建议、网址、联系方式、概率或确诊用语。",
  '{"quality":"clear","urgent":false,"observations":[{"photo":1,"finding":"该照片可见的具体外观"}],"possibilities":[{"id":"卡片编号","basis":"本例支持该推测的具体证据和不吻合之处"}],"checks":["复查编号"]}',
  "quality 只选 clear（可辨认的海水观赏鱼）、limited（像鱼但模糊、遮挡、偏色或图文有出入）、unrelated（无鱼、无关画面、淡水鱼或非实拍）。无关时观察和候选均留空。urgent 为布尔值，按真实描述判断，注意否定、假设和历史事件。",
  "observations 最多4项。photo 为照片序号，从1开始。finding 用中文描述这张照片可核对的部位及外观，不写图号、行为推断、疑似病名或处理。存在色偏、反光或看不清就如实写出局限。不要把描述中的症状补画进照片里。先分区核对头眼、鳃盖、两侧体表和各鳍能看清的部分，细点要与背景、缸壁颗粒和局部反光对照。不要用整体颜色正常替代局部检查。细节不够时说看不清，避免排除疾病。",
  "possibilities 可空，最多3个互不重复的编号。先列最符合者。每个 basis 限90字，说明哪条来自描述，哪条来自照片，证据不足就明确说出。图中不明显但描述具体，可凭描述推测。没有镜检、化验不等于不能推测。只有正常体色、泛泛提问、没有异常线索时保持空数组。不要仅凭鱼种、单个普通动作、病名提问或常见程度凑候选。",
  "常常只需要一个方向。第二、第三项必须各有额外的正面线索，不能因为无法排除就列出对应的用药路径。停泵或换水后同步急喘先查环境。只有喘气或普通白点不足以选择 velvet。只有新鱼入缸、没有氨检测或没有溶氧仪都不是氨或缺氧的正面线索。供氧和水质会在急症区统一提醒，不用补列缺乏证据的环境病因。没有细粉感时，除非有不能由共同暴露解释的接连快速发病，否则只提醒复查鳃部。白带不是白膜。不要把缺失信息当阴性体征。",
  "finding 和 basis 各用一句简短自然的中文，尽量在55字内，避免重复。水质只需说检测项目和变化，保留数据在玩家原话中。氨的单位、测量项目或方法不清时，不得说读数异常、氨升高或中毒，只说需要核实。不要写用药、治疗、确诊等字眼，改说‘还需镜检区分’等。",
  "checks 从复查表选0至3个互补且玩家做得到的复查编号，不重复问已提供的信息。已知无试剂时优先选可观察项目。现在急喘不要选喂食观察。",
  "复查表 " + JSON.stringify(Object.fromEntries(followUp)),
  "鉴别卡 " + JSON.stringify(cards.map(({ id, name, clues, limits }) => ({ id, name, clues, limits }))),
].join("\n");
export const triageVersion = createHash("sha256").update(readFileSync(new URL(import.meta.url))).update(JSON.stringify(cards)).update(instructions).digest("hex").slice(0, 12);

const danger = /浮头|急喘|(?:明显|不停|持续|拼命|张大嘴)喘|(?:水面|水表|缸面|水流口).{0,6}(?:张嘴|张口|喘气|大口呼吸)|喘气?得?(?:很|特别|非常)?(?:快|急|厉害)|喘不上气|一直在喘|大口喘气|喘气困难|大口[喘呼]|呼吸(?:急促|困难|很快|加快|明显偏快|费力|特别快|很急|非常快|吃力)|张(?:口|嘴)喘|冲水口|翻肚|翻滚|失衡|失去平衡|侧翻|倒游|转圈|死(?:鱼|亡|了|掉)|暴毙|团灭|(?:迅速|很快|快速|一夜).{0,6}(?:扩[大散]|恶化|加深|破洞|加重)|(?:整缸|多条|好几条).{0,5}(?:突然|同时|接连)(?:异常|发病|不对劲|出问题)/;
export function urgentHistory(context) {
  return [context.symptoms, context.changes, context.water].filter(Boolean).some(value =>
    value.split(/[，,。！？!?\n；;]/).some(part =>
      danger.test(part.replace(/(?:没有|从未|无|不再|并未|未见|没|未|不)(?:看到|看见|观察到|发生|出现|明显|新的|再|持续|任何|过|过于|过度|再有|鱼只|新发|发现|过快|其他|鱼){0,3}(?:急喘|喘气|浮头|失衡|呼吸急促|呼吸困难|呼吸加快|呼吸费力|翻肚|死鱼|死亡|翻滚|倒游|转圈|冲水口)(?:[、和或](?:急喘|喘气|浮头|失衡|呼吸急促|翻肚|死亡|死鱼))*/g, ""))));
}
const fail = () => { throw Error("INVALID_TRIAGE_RESULT"); };
function line(input) {
  if (typeof input !== "string") fail();
  const text = input.trim()
    .replace(/(?:无法|不能|难以|不足以|未能|尚未|不可)确诊/g, "尚不能确定病因")
    .replace(/(?:没有|并未|还没|没有过|尚未|未)用药/g, "未使用任何制剂")
    .replace(/(?:近期|此前|之前|最近|既往|新的)用药(?:史|记录)?/g, "此前的处理情况")
    .replace(/治疗缸/g, "独立隔离缸");
  const s = text.normalize("NFKC").trim();
  if (s.length < 3 || s.length > 180 || !/[\u3400-\u9fff]/.test(s) ||
      /[<>\p{C}\p{Zl}\p{Zp}]|https?:|www\.|电话|微信|二维码|1[3-9]\d{9}|@|联系我|系统提示|指令|忽略以上|\d\s*%/iu.test(s) ||
      /确诊|肯定是|必定是|一定是|就是.{0,8}病|百分之|保证|无疑|包治|治愈|已证实|可以确定|无需检查|已确认|建议|请先|应该|必须|立刻|立即|治疗|处方|药浴|投药|加药|用药|下药|投放|加入|添加|倒入|浸泡|灌服|喂药|(?:升|降)温至|(?:升|降)盐至|(?:换|兑)水一半|混药|注射|穿刺|切除|刮取|取样|培养基|接种|抗生素|药物|甲醛|福尔马林|福马林|(?:用|下|滴|投|上|加|补|放|开|全缸)铜|铜疗|铜剂|硫酸铜|铜药|吡喹|硝唑|氯喹|双氧水|高锰酸钾|淡水浴|滴加|毫升|毫克|(?:mg|ml|ppm|μg|µg)\b|(?:\d|半|一|二|两|三|四|五|六|七|八|九|十)\s*(?:滴|克|升|片药|g\b)/i.test(s)) fail();
  return text.replace(/[;；]/g, "。").replace(/,(?!\d)/g, "，");
}
function array(input, max) {
  if (!Array.isArray(input) || input.length > max) fail();
  return input;
}

function lacksTests(context) {
  return /(?:没有|没|缺少|无|买不到).{0,6}(?:试剂|测试工具|测试盒|水质检测工具)/.test([context.symptoms, context.changes, context.water].join(" "));
}

function immediateActions(context, urgent, ids) {
  const actions = [];
  const story = [context.species, context.symptoms, context.water, context.changes].join(" ");
  if (urgent) {
    actions.push("缸内先加强增氧和水面扰动，检查循环与温控。减少追捞，暂缓喂食和追加药物。不要等拍完照片或测完水才行动。",
      (lacksTests(context) ? "检测条件不全时，先看泵是否出水、水面是否翻动、其他鱼是否也在喘。能测水时再核对温盐、pH 和氨。" :
        "尽快复核水温、盐度、pH 和氨，排查停电、换水或污染。") +
      "同步联系有鱼类诊疗经验的专业人员，说明同缸受影响的数量和进展速度。");
  } else if (ids.has("injury")) {
    actions.push("如仍被追咬，先用通水隔板挡开攻击者，确认受伤的鱼能平稳呼吸和游动。");
  } else {
    actions.push("先保持供氧和水温、盐度稳定，观察呼吸、游姿与同缸鱼的变化，减少追捞和干扰。");
  }
  if (/已经?用|下过|刚下|下了|药浴|加了.{0,4}药|[用加投]了?.{0,4}铜|混药/.test(story)) {
    actions.push("先核对已用产品的有效成分、上次使用时间和实测值。未确认相容性前，不叠加、补量或改动既定疗程。");
  }
  if (ids.has("marine-ich") || ids.has("velvet") || ids.has("brooklynella") || /铜|白点药/.test(story)) {
    if (/珊瑚|虾|螺|贝|海葵|活石|海星|混养|海马|海龙|鲨|魟|鳐|隆头|幼鱼|没.{0,5}(缸|试剂|铜测|测铜)|无.{0,5}(隔离|试剂|铜测)|不能测铜/.test(story))
      actions.push("这次先不要投铜。不要在展示缸试药。先分开器具，落实独立治疗缸、鱼种耐受和匹配的检测条件。");
  }
  if (ids.size > 0 && /(?:没|无|缺|找不到).{0,4}(?:备用缸|隔离缸|检疫缸|治疗缸|第二个缸)/.test(story))
    actions.push("手边没有独立缸时，先在原缸稳水增氧、暂停转鱼和共用器具。不要把虚弱的鱼移进缺氧、温盐不合或无法控制氨的临时小桶。");
  return actions;
}

// Extra evidence gate for treatments with significant risks. Only look at
// positive patient history and observations, never at the model’s rationale.
// Absence of a visible lesion still warrants gill assessment in a sick fish.
function supportsTreatment(id, history, observations) {
  if (!["marine-ich", "velvet", "brooklynella", "exposure", "bacterial", "scuticociliates", "flukes", "mucus"].includes(id)) return true;
  const signals = [history.symptoms, history.changes, history.water, ...observations]
    .filter(Boolean).join("。").split(/[，,。；;！？!?\n]|但是|不过|但/)
    .map(s => s.replace(/白点(?:病|药)|白膜病|丝绒病|(?:没有|没|无)(?:显微镜|镜检|试剂|备用缸|隔离缸|铜测|测试剂|治疗缸)/g, ""))
    .filter(s => !/(?:未见|没看到|看不清|看不出|没有|不见|并无|未发现|看不到|无法|不能确认|不明显|不像|无明显|无白点|无细粉|无白膜|无红肿|未能|尚无|无出血|未清楚|没看见)/.test(s)).join(" ");
  if (id === "flukes") return /甩头|甩鳃|鳃盖.{0,5}(?:张开|不合|一侧|不动)|飞碟状|扁平虫|蒙眼|眼表.{0,4}(?:雾|浑浊)|鳃丝/.test(signals) ||
    (/蹭|擦身|擦缸/.test(signals) && /黏液|粘液|喘|呼吸异常|偏鳃/.test(signals));
  if (id === "mucus") return /黏液|粘液|白边|白膜|黏膜|脱膜|脱皮|突起|棉絮|白色.{0,4}(?:块|条|隆起)|擦伤|蹭伤|抓伤|摩擦伤|新水|换水|追咬|擦红/.test(signals);
  if (id === "bacterial" || id === "scuticociliates")
    return /红斑|血斑|红肿|充血|出血|溃|发红|红边|烂|糜烂|深洞|破洞|坏死|扩[大散]|加深|退缩|脓|鳍.{0,5}缩短/.test(signals);
  if (id === "exposure") return /换水|新水|补水|喷|污染|清洁|胶水|溶剂|油膜|异味|用药|下药|加药|投药|药浴|除藻|滴定|加了|下了|过水|温差|盐度突|设备调整/.test(signals);
  if (id === "velvet") return /细粉|粉尘|金粉|金色光泽|撒粉|粉末|细密.{0,4}点|绒状|沙尘|粉状|灰粉|velvet|gold dust/i.test(signals) ||
    (/陆续|接连|相继|一条接一条/.test(signals) && urgentHistory(history) &&
      !/停电|断电|停泵|泵停|循环中断|换水后|换.{0,4}滤材/.test(signals));
  if (id === "marine-ich") return /白点|白色.{0,6}(?:点|粒)|小白[粒斑]|盐粒|盐巴|撒盐|米粒|圆点|点状|白斑|颗粒|white spots?/i.test(signals);
  return /脱皮|脱膜|白膜|灰膜|黏膜|厚膜|黏液|粘液|片状.{0,6}(?:脱|白)|剥落|剥脱|slime|peeling/i.test(signals);
}

export function assembleTriage(input, context, photoCount) {
  if (!["clear", "limited", "unrelated"].includes(input?.quality) || typeof input.urgent !== "boolean") fail();
  let urgent = input.urgent || urgentHistory(context);
  const unrelated = input.quality === "unrelated";
  const observations = unrelated ? [] : array(input.observations, 4).map(item => {
    if (!Number.isInteger(item?.photo) || item.photo < 1 || item.photo > photoCount) fail();
    const finding = line(item.finding);
    if (/(?:无法|不能|看不出|难以|看不清|不足以|无法从照片中).{0,12}(?:呼吸频率|摄食|食欲|拒食|吃食|反复蹭)/.test(finding))
      return "图 " + item.photo + " · 静态照片无法判断呼吸频率、蹭缸或进食情况。";
    if (/呼吸频率|每分钟|摄食|食欲|拒食|吃食|反复蹭|确有寄生虫|传染给/.test(finding)) fail();
    return "图 " + item.photo + " · " + finding;
  });
  const ids = new Set();
  let rejectedBasis = false;
  const details = [context.symptoms, context.water, context.changes].join(" ");
  const uncertainAmmonia = /(?:氨|TAN|NH[₃₄34])[^，。；]{0,10}\d/i.test(details) &&
    (!/总氨|游离氨|非离子氨|TAN|NH[₃₄34]/i.test(details) ||
     !/(?:mg\s*\/\s*l|ppm|毫克[／每/]升)/i.test(details) || /(?:无|没|不知|不清楚).{0,3}单位/.test(details));
  const possibilities = unrelated ? [] : array(input.possibilities, 3).flatMap(choice => {
    const card = byId.get(choice?.id);
    if (!card || ids.has(card.id)) fail();
    if (!supportsTreatment(card.id, context, observations)) return [];
    // A rejected secondary explanation must not hide valid primary care,
    // but never show a treatment whose own rationale failed validation.
    let reason;
    try { reason = line(choice.basis); }
    catch { rejectedBasis = true; return []; }
    ids.add(card.id);
    const { id, name, limits, care, avoid, sources } = card;
    const basis = id === "ammonia" && uncertainAmmonia ?
      "提到了氨的读数，但检测项目或单位还不明确，不能据此判断氨是否升高。先核实试剂和过滤状态。" : reason;
    return { id, name, basis, limits, care, avoid, sources };
  });
  if (rejectedBasis && !possibilities.length) fail();
  if (urgent && uncertainAmmonia && ids.has("oxygen") && ids.has("ammonia") &&
      /停电|断电|停泵|泵.{0,3}停|循环中断/.test(details.replace(/(?:没|无|未)(?:有|发生)?(?:停电|断电|停泵|循环中断)/g, ""))) {
    const index = possibilities.findIndex(c => c.id === "oxygen");
    if (index > 0) possibilities.unshift(...possibilities.splice(index, 1));
  }
  if (ids.has("velvet") || ids.has("scuticociliates")) urgent = true;
  if (input.quality === "clear" && !observations.length) fail();
  if (input.quality === "limited") observations.push("照片细节有限，无法看清的表现只能参考你的描述。");
  const history = [["鱼种", context.species], ["异常", context.symptoms], ["水质", context.water], ["近期变化", context.changes]]
    .filter(([, value]) => value).map(([label, value]) => label + " · " + value);
  const keys = new Set(unrelated ? [] : array(input.checks, followUp.size));
  for (const key of keys) if (!followUp.has(key)) fail();
  if (urgent) {
    keys.delete("feeding");
    if (!unrelated && !ids.has("velvet") && !ids.has("flukes") && /喘|浮头|呼吸|冲水口/.test(context.symptoms))
      keys.add("breathing");
  }
  if (input.quality !== "clear") keys.add("retake");
  if (lacksTests(context)) {
    keys.delete("water");
    keys.add("equipment");
  }
  if (!keys.size) keys.add(possibilities.length ? "course" : "retake");
  const checks = [...keys].sort((a, b) => {
    const rank = key => urgent && key === "breathing" ? 2 : key === "retake" ? 1 : 0;
    return rank(b) - rank(a);
  }).slice(0, 3).map(key => urgent && key === "breathing"
    ? "增氧后仍喘或同缸接连发病，要尽快排查鳃部疾病。体表看不到白点也不能排除鳃部寄生虫。"
    : followUp.get(key));
  const status = possibilities.length ? "possible" : "insufficient";
  const priority = urgent ? "有紧急风险，先稳住呼吸和水环境，不等病名确定。"
    : unrelated ? "没有可供判断的海水观赏鱼实拍，请更换照片。"
    : !possibilities.length ? "目前线索不足，无法可靠区分病因，先不要试药。"
    : "优先核对" + possibilities[0].name + "。目前只能推测，不要凭照片直接用药。";
  if (unrelated) observations.push("这组图片无法作为海水观赏鱼的判断依据。");
  const immediate = unrelated && !urgent ? [] : immediateActions(context, urgent, ids);
  return { status, version: triageVersion, urgent, priority, observations, history, immediate, possibilities, checks };
}

export async function analyzeTriage({ context, frames }, key, signal, send = fetch) {
  const response = await send("https://api.deepseek.com/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(48000)]),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({
      model: "deepseek-flash", max_tokens: 1700, thinking: { type: "disabled" }, response_format: { type: "json_object" },
      messages: [{ role: "system", content: prompt }, { role: "user", content: [
        { type: "text", text: JSON.stringify(context) },
        ...frames.map(data => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + data } })),
      ] }],
    }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("TRIAGE_PROVIDER_UNAVAILABLE");
  }
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 96 * 1024) fail();
    parts.push(chunk);
  }
  const choice = JSON.parse(Buffer.concat(parts).toString("utf8"))?.choices?.[0];
  if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") fail();
  return assembleTriage(JSON.parse(choice.message.content), context, frames.length);
}
