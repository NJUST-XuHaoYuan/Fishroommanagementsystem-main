import assert from "node:assert/strict";
import { property } from "./check.mjs";
import {
  emptyReturnDraft, updateReturnDraft, reviewShipmentReturns, shipmentCancellationPayload,
} from "../../src/app/utils/shipmentCancellation.ts";
import { pickingItemKey, pickingPrintRequest, isPendingPickingPreview } from "../../src/app/utils/shipmentPickingSlip.ts";
import { buildPickingSlip, buildPickingPdfEntry, assertPackingMediaCount } from "../../server/shipment-picking.mjs";
import { inventoryProjectionForStock, projectedShippedOutStockIds } from "../../server/shipment-inventory-integrity.mjs";
import { applyShipmentCancellationReturns, shipmentCancellationReview } from "../../server/shipment-cancellation.mjs";
import { shipmentPaymentGate } from "../../server/shipment-payment-rules.mjs";
import { transferIssueScope } from "../../server/stock-transfer-slips.mjs";
import { assertStockIdsNotInTransfer } from "../../server/stock-transfer-rules.mjs";
import { planStockTransferDispatch, applyStockTransferDispatch, restoreCancelledTransferDispatch } from "../../server/stock-transfer-dispatch.mjs";

const sites = [{ id: "a", name: "甲" }, { id: "b", name: "乙" }, { id: "c", name: "丙" }];
const now = "2026-12-30T10:11:00+08:00";
const seq = (n, make) => Array.from({ length: n }, (_, i) => make(i));

property("S01", "大单回缸只填空项，保留手动换缸和合并，撤销不抹掉之后的修改", ({ array, int, pick }) =>
  array(int(2, 80), () => pick(["empty", "manual", "merge", "transit", "unfinished"])), modes => {
  const preview = {
    shipmentId: "s", reviewToken: "revision", tanks: [{ id: "old" }, { id: "new" }],
    items: modes.map((mode, i) => ({ stockItemId: "f" + i, subTankId: "old", restoreTransfer: mode === "transit",
      candidates: [{ stockItemId: "extra" + i, subTankId: "new" }, { stockItemId: "common", subTankId: "new" }] })),
  };
  const manual = { mode: "restore", subTankId: "new", duplicateStockItemId: "" };
  const merge = id => ({ mode: "merge", subTankId: "new", duplicateStockItemId: id });
  const choose = (draft, i, choice) => updateReturnDraft(draft, { type: "choose", stockItemId: "f" + i, choice });
  const fill = draft => updateReturnDraft(draft, { type: "fill", preview });
  let draft = emptyReturnDraft;
  modes.forEach((mode, i) => {
    if (mode === "manual") draft = choose(draft, i, manual);
    if (mode === "merge" || mode === "unfinished") draft = choose(draft, i, merge(mode === "merge" ? "extra" + i : ""));
  });
  const overrides = structuredClone(draft.choices);
  draft = fill(draft);
  assert.deepEqual(fill(draft), draft);
  assert.deepEqual(updateReturnDraft(draft, { type: "undo" }).choices, overrides);
  for (const [id, value] of Object.entries(overrides)) assert.deepEqual(draft.choices[id], value);
  const chosen = modes.indexOf("empty");
  if (chosen >= 0) {
    const undo = updateReturnDraft(choose(draft, chosen, manual), { type: "undo" });
    assert.deepEqual(undo.choices, { ...overrides, ["f" + chosen]: manual });
  }
  const check = reviewShipmentReturns(preview, draft.choices);
  assert.deepEqual(check.issues.map(x => x.index), modes.flatMap((mode, i) => mode === "unfinished" ? [i] : []));
  assert.equal(check.transfers + check.moved + check.original + check.usedDuplicates.size + check.issues.length, modes.length);
  if (check.issues.length) assert.throws(() => shipmentCancellationPayload(preview, draft.choices, true));
  for (const { index } of check.issues) draft = choose(draft, index, merge("extra" + index));
  assert.throws(() => shipmentCancellationPayload(preview, draft.choices, false));
  const submitted = shipmentCancellationPayload(preview, draft.choices, true);
  assert.deepEqual(submitted.returnItems, modes.flatMap((mode, i) => mode === "transit" ? [] : [{
    stockItemId: "f" + i, subTankId: mode === "empty" ? "old" : "new",
    ...(["merge", "unfinished"].includes(mode) ? { duplicateStockItemId: "extra" + i } : {}),
  }]));
  const fish = modes.flatMap((mode, i) => mode !== "transit" ? [i] : []);
  if (fish.length >= 2) {
    const confirmed = updateReturnDraft(draft, { type: "confirm", checked: true });
    const changed = choose(choose(confirmed, fish[0], merge("common")), fish[1], merge("common"));
    assert.equal(changed.confirmation, "changed");
    assert.equal(reviewShipmentReturns(preview, changed.choices).issues[0].index, fish[1]);
    assert.throws(() => shipmentCancellationPayload(preview, changed.choices, true));
  }
}, [Array(54).fill("empty"), ["manual", "merge", "transit", "unfinished", ...Array(50).fill("empty")]]);

property("S02", "自提签收、跨场地发货和历史完单不能因筛选而重新在库", ({ int, array, pick, bool }) =>
  array(int(1, 30), () => [pick(["preparing", "outbound", "shipped", "delivered", "completed", "removed"]), bool()]), cases => {
  const stock = cases.map(([, visible], i) => ({ id: "f" + i, siteId: visible ? "a" : "b" }));
  const orders = [], shipments = [], expected = [];
  cases.forEach(([status, visible], i) => {
    const id = stock[i].id;
    if (status === "completed" || status === "removed") {
      orders.push({ id: "o" + i, status: "completed", siteId: "b", items: [{ stockItemId: id, inventoryRemovedAt: status === "removed" ? now : "" }] });
    } else shipments.push({ id: "s" + i, siteId: "b", status, shipMethod: status === "delivered" ? "pickup" : "express", itemStockIds: [id] });
    if (visible && !["preparing", "removed"].includes(status)) expected.push(id);
  });
  const inventoryProjection = inventoryProjectionForStock({ stock, shipments, orders }, stock.filter(row => row.siteId === "a"));
  assert.deepEqual([...projectedShippedOutStockIds({ shipments: [], inventoryProjection })].sort(), expected.sort());
}, [[["delivered", true], ["shipped", false], ["completed", true]]]);

property("S03", "签发必选目的地，跨场地限 2 至 12 张不同照片，同场地不出单", ({ bool, int }) =>
  ({ count: int(0, 15), same: bool(), duplicate: bool() }), ({ count, same, duplicate }) => {
  const photos = seq(count, i => "tphoto_" + i.toString(16).padStart(32, "0"));
  if (duplicate && count >= 2) photos[1] = photos[0];
  const issue = destination => transferIssueScope(sites, { plannedSiteId: destination, transferPhotoIds: photos }, ["a"]);
  const valid = same ? !count : count >= 2 && count <= 12 && !duplicate;
  assert.throws(() => issue(""), { code: "TRANSFER_SLIP_INVALID" });
  assert.throws(() => issue("missing"), { code: "TRANSFER_SLIP_INVALID" });
  const submit = () => issue(same ? "a" : "b");
  if (valid) assert.equal(submit().crossSite, !same);
  else assert.throws(submit, { code: "TRANSFER_SLIP_INVALID" });
}, [0, 1, 2, 3, 12, 13].flatMap(count => [false, true].map(same => ({ count, same, duplicate: false }))));

property("S04", "移缸在途直发必须核对场地和本次签发，撤销逐条还原在途", ({ int, bool }) =>
  ({ count: int(1, 15), reverse: bool() }), ({ count, reverse }) => {
  const from = reverse ? "b" : "a", siteId = reverse ? "a" : "b";
  const stock = seq(count, i => ({ id: "f" + i, siteId: from, subTankId: "t" + i, tankTransfer: {
    id: "tr" + i, status: "in_transit", issuedAt: now, issuedBy: "owner", fromSiteId: from,
    fromSubTankId: "t" + i, fromTankName: "原缸", plannedSiteId: siteId,
  } }));
  const state = { sites, stock: [...stock, { id: "unrelated" }], bioRecords: [] };
  const before = structuredClone(state);
  const items = stock.map(f => ({ stockItemId: f.id, transferId: f.tankTransfer.id }));
  const ids = stock.map(f => f.id);
  assert.throws(() => assertStockIdsNotInTransfer(state, ids));
  const plan = (request, visibleSiteIds = [siteId]) => planStockTransferDispatch(state, ids, request, { visibleSiteIds });
  assert.throws(() => plan({ siteId, items: items.slice(1) }), { code: "STOCK_TRANSFER_STALE" });
  assert.throws(() => plan({ siteId, items }, [from]), { code: "STOCK_SITE_FORBIDDEN" });
  assert.throws(() => plan({ siteId: from, items }, [from]), { code: "STOCK_TRANSFER_DESTINATION_MISMATCH" });
  let serial = 0;
  const context = { orderId: "o", shipmentId: "s", now, date: now.slice(0, 10), operator: "staff",
    createId: () => "rec" + serial++, visibleSiteIds: [siteId] };
  const out = applyStockTransferDispatch(state, plan({ siteId, items }), context);
  const shipment = { id: "s", orderId: "o", itemStockIds: ids, transferDispatch: { items } };
  assert.equal(out.stock.filter(f => f.siteId === siteId && !f.subTankId && f.tankTransfer.status === "dispatched").length, count);
  assert.throws(() => restoreCancelledTransferDispatch(out, { ...shipment, itemStockIds: [] }, context), { code: "STOCK_TRANSFER_STALE" });
  const restored = restoreCancelledTransferDispatch(out, shipment, context);
  assert.deepEqual(restored.stock, before.stock);
  assert.equal(restored.bioRecords.length, 2 * count);
  assert.deepEqual(state, before);
});

property("S05", "仅导出已出库未发货商品，同鱼合并、特殊鱼单列，备注不跨批次不落库",
  ({ int, pick, array }) => array(int(1, 15), () => pick(["plain", "code", "video", "history", "memo", "print", "plain"])), kinds => {
    const state = {
      sites, customers: [{ id: "c", name: "客户甲", notes: "客户内部备注" }], personnel: [{ id: "p", name: "负责人乙" }],
      products: [{ id: "prod", name: "火焰仙", imageUrl: "https://example.invalid/secret.jpg" }],
      tankGroups: [{ id: "g", siteId: "a", name: "组", subTanks: [{ id: "t", name: "主缸" }] }],
      stock: kinds.map((kind, i) => ({ id: "f" + i, productId: "prod", siteId: "a", subTankId: "t",
        batchId: "b", code: kind === "code" ? "编号" + i : "", notes: kind === "memo" ? "单独包装" : "" })),
      logs: [], bioRecords: kinds.flatMap((kind, i) => ["video", "history"].includes(kind) ? [{
        id: "record" + i, stockItemId: "f" + i, siteId: "a", date: now, text: "开口观察" + i,
        videos: kind === "video" ? ["https://example.invalid/private.mp4"] : [],
      }] : []),
    };
    const ids = state.stock.map(f => f.id);
    const order = { id: "o", siteId: "a", customerId: "c", contactPersonnelId: "p", source: "私域线上",
      items: [...ids, "not-outbound"].map(stockItemId => ({ stockItemId, productId: "prod" })) };
    const shipment = { id: "s", orderId: order.id, siteId: "a", shipMethod: "express", status: "outbound", itemStockIds: ids, createdAt: now };
    shipment.pickingSlip = buildPickingSlip(state, order, shipment);
    const snapshot = structuredClone({ state, order, shipment });
    const notes = new Map(ids.flatMap((id, i) => kinds[i] === "print" ? [[id, "本次备注" + i]] : []));
    const render = noteMap => buildPickingPdfEntry(state, order, shipment, ["a"], noteMap);
    const result = render(notes);
    assert.equal(result.totalQuantity, kinds.length);
    assert.deepEqual(result.rows.flatMap(row => row.stockItemIds).sort(), [...ids].sort());
    assert.equal(result.pickingSlip.orderInfo.customerName, "客户甲");
    assert.equal(result.pickingSlip.orderInfo.ownerName, "负责人乙");
    assert.doesNotMatch(JSON.stringify(result), /example\.invalid|客户内部备注/);
    const plain = kinds.filter(k => k === "plain").length;
    assert.equal(result.rows.length, kinds.length - Math.max(0, plain - 1));
    for (const [i, id] of ids.entries()) {
      const row = result.rows.find(r => r.stockItemIds.includes(id));
      assert.equal(row.quantity, kinds[i] === "plain" ? plain : 1);
      if (kinds[i] === "video") assert.equal(row.feedingVideoAvailable, true);
      if (kinds[i] === "print") assert.equal(row.pickingNote, notes.get(id));
    }
    assert.equal(isPendingPickingPreview([result], order.id), true);
    assert.equal(isPendingPickingPreview([result, result], order.id), false);
    for (const patch of [{ status: "shipped" }, { status: "preparing" }, { shippedAt: now }, { deliveredAt: now }]) {
      assert.equal(isPendingPickingPreview([{ ...result, shipment: { ...result.shipment, ...patch } }], order.id), false);
    }
    const draft = new Map(ids.map(id => [pickingItemKey("previous", id), "旧批次备注"]));
    const request = pickingPrintRequest([result], draft);
    assert.deepEqual(request.batches[0].items, ids.map(stockItemId => ({ stockItemId })));
    assert.doesNotMatch(JSON.stringify(render(new Map())), /本次备注/);
    assert.deepEqual({ state, order, shipment }, snapshot);
  }, [["plain", "plain", "plain", "code", "video", "history", "memo", "print"]]);

property("S06", "缺款可赊销、待核验凭证不冒充到账，打包图片和自提视频分别检查", ({ int, bool }) => {
  const due = int(1, 900000), paid = int(0, due);
  return { due, paid, claim: int(0, due - paid), pictures: int(0, 4), videos: int(0, 2), pickup: bool() };
}, ({ due, paid, claim, pictures, videos, pickup }) => {
  const order = {
    payments: paid ? [{ type: "balance", amount: paid / 100, verificationStatus: "verified" }] : [],
    paymentClaims: claim ? [{ id: "claim", status: "pending", amount: claim / 100, evidenceAttachments: [{ id: "image" }] }] : [],
  };
  const gate = shipmentPaymentGate(order, due / 100);
  assert.equal(gate.canShip, true);
  assert.equal(gate.verifiedAmount, paid / 100);
  assert.equal(gate.pendingProofAmount, claim / 100);
  assert.equal(gate.creditAmount, (due - paid - claim) / 100);
  const check = () => assertPackingMediaCount({ shipMethod: pickup ? "pickup" : "express" }, Array(pictures), Array(videos));
  if (pickup ? videos > 0 : pictures >= 2) assert.doesNotThrow(check);
  else assert.throws(check, { code: pickup ? "PACKING_VIDEO_REQUIRED" : "PACKING_PHOTOS_REQUIRED" });
}, [{ due: 100, paid: 0, claim: 0, pictures: 2, videos: 0, pickup: false },
    { due: 100, paid: 0, claim: 100, pictures: 3, videos: 0, pickup: true }]);

property("S07", "取消出库按实物一对一合并，保留原单、最新鱼况和两套历史，漏选、复用或过期一律不生效",
  ({ int, array, bool }) => array(int(1, 9), () => [bool(), bool(), bool()]), flags => {
    const ids = flags.map((_, i) => "original-" + i);
    const fish = { siteId: "a", subTankId: "t", productId: "p", batchId: "b", status: "healthy" };
    const stock = ids.map(id => ({ ...fish, id, sold: true, photos: [id + ".png"] }));
    const hiddenStockIds = [];
    for (const [i, [merge, sick, feeding]] of flags.entries()) {
      if (!merge) continue;
      const id = "copy-" + i;
      hiddenStockIds.push(id);
      stock.push({ ...fish, id, notes: "盘点增加", sold: false, photos: [id + ".png"], entrySnapshot: { recordedAt: "2026-12-29" },
        status: sick ? "sick" : "healthy", diseaseNote: sick ? "观察" : "", feeding, feedingType: feeding ? "颗粒" : "" });
    }
    // Same product and batch alone never establish the identity of a second fish.
    stock.push({ ...fish, id: "unrelated", sold: false });
    const order = { id: "o", status: "shipped", items: ids.map(stockItemId => ({ stockItemId })) };
    const outbound = { id: "s", orderId: order.id, status: "outbound", itemStockIds: ids };
    const history = stock.map(({ id }) => ({ id: "bio-" + id, stockItemId: id }));
    const state = { sites, stock, orders: [order], shipments: [outbound], products: [{ id: "p", name: "鱼" }],
      batches: [{ id: "b" }], tankGroups: [{ siteId: "a", name: "组", subTanks: [{ id: "t", name: "缸" }] }],
      bioRecords: history, stockStatusHistory: [...history].reverse(), publicCatalogPolicy: { hiddenStockIds } };
    const snapshot = structuredClone(state);
    let event = 0;
    const opts = { visibleSiteIds: ["a"], reviewer: "owner", operator: "owner", date: now.slice(0, 10), now,
      createId: () => "log-" + (++event) };
    const { reviewToken } = shipmentCancellationReview(state, outbound, order, opts);
    const returnItems = ids.map((stockItemId, i) => ({ stockItemId, subTankId: "t",
      duplicateStockItemId: flags[i][0] ? "copy-" + i : "" }));
    const submit = (patch = {}, current = state) => applyShipmentCancellationReturns(current, outbound, order,
      { reviewToken, confirmedPhysicalReturn: true, returnItems: [...returnItems].reverse(), ...patch }, opts);
    assert.throws(() => submit({ confirmedPhysicalReturn: false }), /确认实物/);
    assert.throws(() => submit({ returnItems: returnItems.slice(1) }), /逐条/);
    assert.throws(() => submit({}, { ...state, stock: [{ ...stock[0], notes: "已更改" }, ...stock.slice(1)] }),
      { code: "SHIPMENT_CANCEL_REVIEW_STALE" });
    if (ids.length > 1) assert.throws(() => submit({ returnItems: returnItems.map(item =>
      ({ ...item, duplicateStockItemId: "unrelated" })) }), { code: "SHIPMENT_CANCEL_REVIEW_INVALID" });
    const result = submit();
    assert.equal(result.mergedCount, hiddenStockIds.length);
    assert.deepEqual(result.stock.map(f => f.id), [...ids, "unrelated"]);
    assert.deepEqual(new Set(result.publicCatalogPolicy.hiddenStockIds), new Set(hiddenStockIds.map(id => id.replace("copy", "original"))));
    assert.deepEqual(result.stock.at(-1), stock.at(-1));
    for (const [i, [merge, sick, feeding]] of flags.entries()) {
      const saved = result.stock[i];
      assert.equal(saved.sold, true);
      const expected = [ids[i], ...(merge ? ["copy-" + i] : [])];
      const recent = stock.find(f => f.id === expected.at(-1));
      assert.equal(saved.status, merge && sick ? "sick" : "healthy");
      assert.equal(saved.feeding, merge ? feeding : undefined);
      assert.equal(saved.diseaseNote, recent.diseaseNote);
      assert.equal(saved.feedingType, recent.feedingType);
      assert.deepEqual(saved.photos, expected.map(id => id + ".png"));
      const old = result.bioRecords.filter(r => r.stockItemId === saved.id && r.sourceType !== "shipmentCancellation");
      assert.deepEqual(old.map(row => row.id), expected.map(id => "bio-" + id));
      assert.equal(result.stockStatusHistory.filter(r => r.stockItemId === saved.id).length, expected.length);
      assert.equal(result.bioRecords.filter(r => r.stockItemId === saved.id && r.sourceType === "shipmentCancellation").length, 1);
      assert.equal(result.auditItems.find(row => row.stockItemId === saved.id).originalBefore.id, saved.id);
    }
    assert.deepEqual(state, snapshot);
  }, [seq(54, i => [i % 5 === 0, i % 3 === 0, Boolean(i % 2)]), [[true, false, false]]]);
