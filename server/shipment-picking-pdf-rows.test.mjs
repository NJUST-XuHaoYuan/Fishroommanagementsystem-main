import test from "node:test";
import assert from "node:assert/strict";
import { buildPickingSlip, buildPickingPdfEntry } from "./shipment-picking.mjs";

function fixture(count = 3) {
  const state = {
    sites: [{ id: "nanjing", name: "南京" }, { id: "jiangyin", name: "江阴" }],
    products: [{ id: "product", name: "火焰仙", size: "6-8", origin: "夏威夷", imageUrl: "https://private.invalid/product.jpg" }],
    stock: Array.from({ length: count }, (_, index) => ({ id: `fish-${index}`, siteId: "nanjing", productId: "product", batchId: "batch", subTankId: "tank", status: "healthy", feeding: true, notes: "" })),
    tankGroups: [{ id: "group", siteId: "nanjing", name: "鱼A", subTanks: [{ id: "tank", name: "A-1" }, { id: "tank2", name: "A-2" }] },
      { id: "hidden-group", siteId: "jiangyin", name: "私密缸", subTanks: [{ id: "hidden-tank", name: "私密子缸" }] }],
    bioRecords: [], logs: [], customers: [{ id: "customer", name: "客户甲", phone: "13000000000", address: "地址" }],
    personnel: [{ id: "owner", name: "负责人甲" }],
  };
  const order = { id: "order", orderNo: "SO-TEST", siteId: "nanjing", customerId: "customer", contactPersonnelId: "owner", source: "私域线上",
    items: state.stock.map(stock => ({ stockItemId: stock.id, productId: stock.productId })) };
  const shipment = { id: "shipment", orderId: "order", siteId: "nanjing", status: "outbound", shipMethod: "express", carrier: "顺丰",
    createdAt: "2026-12-12T09:00:00+08:00", itemStockIds: state.stock.map(stock => stock.id), packingProof: ["https://private.invalid/packing.jpg"] };
  shipment.pickingSlip = buildPickingSlip(state, order, shipment);
  return { state, order, shipment };
}
const view = ({ state, order, shipment }, sites = ["nanjing"]) => buildPickingPdfEntry(state, order, shipment, sites);
const record = (stockItemId, overrides = {}) => ({ id: `record-${stockItemId}`, stockItemId, siteId: "nanjing", date: "2026-12-11 10:00:00",
  text: "观察：状态正常", sourceType: "manual", photos: [], videos: [], operator: "维护员", ...overrides });

test("same product and actual location merge despite unique database IDs", () => {
  const result = view(fixture());
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].productName, "火焰仙");
  assert.equal(result.rows[0].quantity, 3);
  assert.equal(result.rows[0].fishCode, "");
  assert.deepEqual(result.rows[0].stockItemIds, ["fish-0", "fish-1", "fish-2"]);
  assert.equal(result.totalQuantity, 3);
  assert.equal(result.pickingSlip.orderInfo.ownerName, "负责人甲");
});

test("a print-only note singles out precisely its fish and never enters the saved snapshot or another print", () => {
  const input = fixture();
  const { state, order, shipment } = input;
  const before = structuredClone(input);
  const print = notes => buildPickingPdfEntry(state, order, shipment, ["nanjing"], new Map(notes));
  const result = print([["fish-1", "标记 2 号 https://example.com/secret"]]);
  assert.equal(result.totalQuantity, 3);
  assert.deepEqual(result.rows.map(row => row.quantity), [2, 1]);
  assert.deepEqual(result.rows[0].stockItemIds, ["fish-0", "fish-2"]);
  assert.deepEqual(result.rows[1].stockItemIds, ["fish-1"]);
  assert.equal(result.rows[1].pickingNote, "标记 2 号");
  assert.equal(result.rows[1].special, true);
  assert.doesNotMatch(JSON.stringify(result), /example\.com|secret/);
  assert.deepEqual(print([["fish-0", "分袋"], ["fish-2", "分袋"]]).rows.map(row => row.quantity), [1, 1, 1]);
  assert.deepEqual(input, before);
  assert.equal(view(input).rows.length, 1);
  assert.doesNotMatch(JSON.stringify(view(input)), /标记 2 号|分袋|pickingNote/);
});

test("different specifications, origins and saved tank locations stay separate", () => {
  for (const [field, value] of [["size", "8-10"], ["origin", "印尼"], ["subTankId", "tank2"]]) {
    const input = fixture(); input.shipment.pickingSlip.items[0][field] = value;
    assert.deepEqual(view(input).rows.map(row => row.quantity), [1, 2]);
  }
});

test("handwritten codes, individual notes and videos each keep their fish separate without media URLs", () => {
  const input = fixture(5);
  input.state.stock[0].code = "F-001";
  input.state.stock[1].notes = "优先打包 https://private.invalid/note.jpg";
  input.state.bioRecords = [record("fish-2", { text: "开口测试", videos: ["https://private.invalid/feeding.mp4"] }),
    record("fish-3", { text: "拍照 / 视频", videos: ["https://private.invalid/other.mp4"] })];
  const result = view(input);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 1, 1, 1, 1]);
  assert.equal(result.rows[0].fishCode, "F-001");
  assert.equal(result.rows[2].feedingVideoAvailable, true);
  assert.equal(result.rows[3].feedingVideoAvailable, false);
  assert.match(result.rows[3].notes.join(" "), /类型未注明/);
  assert.doesNotMatch(JSON.stringify(result), /https?:|imageUrl|packingProof|feeding\.mp4|other\.mp4/);
});

test("shared tank maintenance with different per-fish record IDs can merge within one batch", () => {
  const input = fixture();
  input.state.bioRecords = input.state.stock.map(stock => record(stock.id, { sourceType: "dailyLog", sourceLogId: "shared", text: "缸组养护：换水20%" }));
  input.state.logs = [{ id: "shared", siteId: "nanjing", date: "2026-12-11 10:00:00", tankGroupId: "group", action: "换水", notes: "20%",
    syncedStockItemIds: input.shipment.itemStockIds, photos: ["https://private.invalid/group.jpg"] }];
  const result = view(input);
  assert.equal(result.rows.length, 1); assert.equal(result.rows[0].quantity, 3);
  assert.equal(result.rows[0].maintenanceSummary.length, 1);
  assert.match(result.rows[0].maintenanceSummary[0], /换水20%/);
});

test("different old maintenance stays separate and its distinguishing date/text is printed ahead of shared latest records", () => {
  const input = fixture(2);
  input.state.bioRecords = input.state.stock.flatMap(stock => [1, 2, 3].map(day => record(stock.id, { id: `${stock.id}-${day}`, date: `2026-12-${day + 8} 10:00:00`, text: "共同观察" })));
  input.state.bioRecords.push(record("fish-0", { id: "older-a", date: "2026-12-01 10:00:00", text: "治疗：单独药浴" }),
    record("fish-1", { id: "older-b", date: "2026-12-02 10:00:00", text: "观察：摄食较慢" }));
  const result = view(input);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 1]);
  assert.match(result.rows[0].maintenanceSummary[0], /2026-12-01.*单独药浴/);
  assert.match(result.rows[1].maintenanceSummary[0], /2026-12-02.*摄食较慢/);
});

test("identical history in different batches cannot be assumed to describe the same maintenance", () => {
  const input = fixture(2); input.state.stock[1].batchId = "other-batch";
  input.state.bioRecords = input.state.stock.map(stock => record(stock.id));
  assert.deepEqual(view(input).rows.map(row => row.quantity), [1, 1]);
});

test("full content is compared before short summaries, avoiding accidental merges after truncation", () => {
  const input = fixture(2);
  input.state.bioRecords = [record("fish-0", { text: `${"共同内容".repeat(50)}药品甲` }), record("fish-1", { text: `${"共同内容".repeat(50)}药品乙` })];
  const result = view(input);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 1]);
  assert.match(result.rows[0].maintenanceSummary[0], /药品甲/);
  assert.match(result.rows[1].maintenanceSummary[0], /药品乙/);
});

test("group-log fallback uses persisted fish targets, never fish currently occupying that tank", () => {
  const input = fixture();
  input.state.logs = [{ id: "shared", siteId: "nanjing", tankGroupId: "group", date: "2026-12-11 10:00:00", action: "下药", notes: "按原记录",
    syncedStockItemIds: ["fish-0", "fish-1"] }, { id: "new", siteId: "nanjing", tankGroupId: "group", date: "2026-12-12 10:00:00", action: "不应复制到旧鱼", notes: "" }];
  const result = view(input);
  assert.deepEqual(result.rows.map(row => row.quantity), [2, 1]);
  assert.match(result.rows[0].maintenanceSummary[0], /下药/);
  assert.doesNotMatch(JSON.stringify(result), /不应复制到旧鱼/);
});

test("saved picking position remains immutable while current special facts are labelled as supplements", () => {
  const input = fixture();
  input.state.stock[0].subTankId = "tank2"; input.state.stock[0].notes = "当前备注";
  const before = structuredClone(input);
  const result = view(input);
  assert.equal(result.rows[0].location, "南京 / 鱼A / A-1");
  assert.match(result.rows[0].notes.join(" "), /当前备注/);
  assert.match(result.supplementNote, /出库时.*当前档案/);
  assert.deepEqual(input, before);
});

test("hidden snapshots and fish moved to inaccessible sites cannot disclose current maintenance", () => {
  const input = fixture(2);
  input.state.stock[0].siteId = "jiangyin"; input.state.stock[0].subTankId = "hidden-tank";
  input.state.stock[0].notes = "秘密当前备注"; input.state.stock[0].code = "秘密当前编号";
  input.shipment.pickingSlip.items[1].siteId = "jiangyin";
  input.state.bioRecords = [record("fish-0", { text: "秘密治疗", videos: ["https://secret.invalid/a.mp4"] })];
  const result = view(input);
  assert.doesNotMatch(JSON.stringify(result), /秘密|secret\.invalid|私密/);
  assert.match(result.rows[1].location, /无缸位查看权限/);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 1]);
});

test("other-site and unknown-provenance records are not exposed even for currently visible fish", () => {
  const input = fixture(2);
  input.state.bioRecords = [record("fish-0", { siteId: "jiangyin", text: "跨场地秘密" }), record("fish-1", { siteId: undefined, text: "无来源秘密" }),
    record("fish-0", { id: "transfer", fromSiteId: "jiangyin", toSiteId: "nanjing", text: "其他场地缸位秘密" })];
  const result = view(input);
  assert.doesNotMatch(JSON.stringify(result), /秘密/);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 1]);
});

test("missing or ambiguous fish archives and incomplete history are conservative and do not invent a code", () => {
  for (const change of [input => { input.state.stock = []; }, input => { input.state.stock = [...input.state.stock, ...input.state.stock]; }, input => { delete input.state.bioRecords; }]) {
    const input = fixture(); change(input); const result = view(input);
    assert.deepEqual(result.rows.map(row => row.quantity), [1, 1, 1]);
    assert.ok(result.rows.every(row => row.fishCode === ""));
  }
});

test("historical fallback is visibly marked and the projection has no financial or image payload", () => {
  const input = fixture(); delete input.shipment.pickingSlip;
  input.order.payments = [{ amount: 9999 }]; input.state.stock[0].basePrice = 8888;
  const result = view(input);
  assert.equal(result.pickingSlip.historicalFallback, true);
  assert.match(result.supplementNote, /历史.*未留存/);
  assert.doesNotMatch(JSON.stringify(result), /9999|8888|imageUrl|https?:/);
  assert.equal(input.shipment.pickingSlip, undefined);
});

test("dispatch-site and structured route permissions also protect maintenance text", () => {
  const input = fixture(3);
  input.state.bioRecords = [record("fish-0", { sourceType: "stockTransferDispatched", fromSiteId: "nanjing", dispatchSiteId: "jiangyin", text: "秘密江阴路径" }),
    record("fish-1", { sourceType: "stockMove", fromSiteId: "nanjing", toSiteId: "nanjing", toSubTankId: "hidden-tank", text: "秘密子缸路径" }),
    record("fish-2", { sourceType: "stockTransferReceived", text: "秘密未结构化路径" })];
  assert.doesNotMatch(JSON.stringify(view(input)), /秘密/);
});

test("active treatment is separate and shows the current bucket without replacing the saved tank location", () => {
  const input = fixture();
  input.state.stock[0].offTankTreatment = { id: "treatment", siteId: "nanjing", bucketNo: "B-02" };
  const result = view(input);
  assert.deepEqual(result.rows.map(row => row.quantity), [1, 2]);
  assert.equal(result.rows[0].location, "南京 / 鱼A / A-1");
  assert.match(result.rows[0].notes.join(" "), /当前在治疗桶 B-02/);
  input.state.stock[0].offTankTreatment.siteId = "jiangyin";
  assert.doesNotMatch(JSON.stringify(view(input)), /B-02/);
});

test("full operational notes survive PDF projection, while bare and protocol URLs are removed", () => {
  const input = fixture(1);
  input.state.stock[0].notes = `${"长备注".repeat(200)}最后这句不能截断 marineforest.com.cn/path test.marineforest.com.cn www.example.com https://example.com/a //marineforest.com.cn/path`;
  const result = view(input);
  assert.match(result.rows[0].notes[0], /最后这句不能截断/);
  assert.doesNotMatch(JSON.stringify(result), /marineforest|example\.com|https?:|www\.|\/\//);
});

test("different feeding states show their reason for remaining separate", () => {
  const input = fixture(); input.state.stock[1].feeding = false; input.state.stock[2].feeding = null;
  assert.deepEqual(view(input).rows.map(row => row.maintenanceSummary[0]), ["当前已开口", "当前未开口", "当前开口状态未登记"]);
});

test("maintenance timestamps display Shanghai minutes while ordering retains seconds", () => {
  const input = fixture(1);
  input.state.bioRecords = [record("fish-0", { date: "2026-12-11T23:04:05Z" }), record("fish-0", { id: "early", date: "2026-12-12 02:04:05", text: "本地较早记录" })];
  assert.match(view(input).rows[0].maintenanceSummary[0], /2026-12-12 07:04 ·/);
});

test("URL scrubbing retains abbreviated Latin fish names and dotted fish codes", () => {
  const input = fixture(1);
  input.shipment.pickingSlip.items[0].productName = "P.aureus";
  input.state.stock[0].code = "ABC.DEF";
  input.state.stock[0].notes = "P.aureus 的处理备注不能丢失";
  const result = view(input);
  assert.equal(result.rows[0].productName, "P.aureus");
  assert.equal(result.rows[0].fishCode, "ABC.DEF");
  assert.match(result.rows[0].notes[0], /P\.aureus/);
});

test("synced records authorize source-log group, sub-tank and transfer sites independently", () => {
  for (const sourceLocation of [{ tankGroupId: "hidden-group" }, { subTankId: "hidden-tank" },
    { siteId: "nanjing", fromSiteId: "nanjing", dispatchSiteId: "jiangyin" },
    { siteId: "nanjing", toSubTankId: "hidden-tank" }]) {
    const input = fixture(1);
    input.state.logs = [{ id: "source", date: "2026-12-11 10:00:00", action: "秘密维护", notes: "秘密用药",
      syncedStockItemIds: ["fish-0"], ...sourceLocation }];
    input.state.bioRecords = [record("fish-0", { sourceType: "dailyLog", sourceLogId: "source", text: "秘密源记录正文" })];
    const result = view(input);
    assert.doesNotMatch(JSON.stringify(result), /秘密/);
    assert.match(result.rows[0].notes.join(" "), /资料未完整/);
  }
});

test("missing or duplicate source logs cannot reveal either synced text or fallback log text", () => {
  for (const mode of ["missing-id", "missing-log", "duplicate-log"]) {
    const input = fixture(1);
    input.state.bioRecords = [record("fish-0", { sourceType: "dailyLog", sourceLogId: mode === "missing-id" ? "" : "source", text: "秘密同步正文" })];
    if (mode === "duplicate-log") input.state.logs = [
      { id: "source", siteId: "nanjing", action: "秘密重复日志", notes: "", syncedStockItemIds: ["fish-0"] },
      { id: "source", siteId: "jiangyin", action: "秘密外场日志", notes: "", syncedStockItemIds: ["fish-0"] },
    ];
    const result = view(input);
    assert.doesNotMatch(JSON.stringify(result), /秘密/);
    assert.equal(result.rows[0].maintenanceSummary.length, 0);
    assert.equal(result.rows[0].special, true);
  }
});
