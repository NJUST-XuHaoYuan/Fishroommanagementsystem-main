import test from "node:test";
import assert from "node:assert/strict";
import { buildPickingSlip, sanitizePickingSlipForVisibleSites, shippingWorkbenchEntry } from "./shipment-picking.mjs";

function fixture() {
  const state = {
    sites: [{ id: "nanjing", name: "南京" }],
    personnel: [{ id: "owner", name: "当前负责人", username: "owner-login" }, { id: "recipient", name: "待接手人" }],
    customers: [{ id: "customer", name: "关联客户", phone: "13000000000", address: "客户默认地址", notes: "客户私密备注", wechat: "private-wechat" }],
    stock: [{ id: "fish", productId: "product", subTankId: "tank", siteId: "nanjing" }],
    products: [{ id: "product", name: "粉蓝" }],
    tankGroups: [{ id: "group", siteId: "nanjing", name: "鱼A", subTanks: [{ id: "tank", name: "A1" }] }],
  };
  const order = { id: "order", orderNo: "SO-TEST", siteId: "nanjing", source: "私域线上", customerId: "customer", contactPersonnelId: "owner", contactPerson: "旧称呼", shippingAddress: "本单收货人 电话 订单地址", items: [{ stockItemId: "fish", productId: "product" }], ownerAssignment: { status: "pending", toPersonnelId: "recipient", toName: "待接手人" } };
  const shipment = { id: "shipment", orderId: "order", siteId: "nanjing", status: "outbound", shipMethod: "express", carrier: "顺丰", itemStockIds: ["fish"], createdAt: "2026-12-06T08:00:00+08:00" };
  return { state, order, shipment };
}

test("current authorized contacts supplement immutable picking facts without unrelated private data", () => {
  const { state, order, shipment } = fixture();
  shipment.pickingSlip = buildPickingSlip(state, order, shipment);
  shipment.pickingSlip.orderInfo = { customerName: "伪造客户", customerPhone: "不应出现" };
  state.tankGroups[0].name = "鱼已移往其他缸";
  const before = structuredClone({ state, order, shipment });
  const { pickingSlip } = shippingWorkbenchEntry(state, order, shipment, ["nanjing"]);
  assert.deepEqual(pickingSlip.orderInfo, { ownerName: "当前负责人", customerName: "关联客户", customerPhone: "13000000000", shippingAddress: "本单收货人 电话 订单地址", source: "线上私域", platformOrderNo: "" });
  assert.equal(pickingSlip.items[0].location, "南京 / 鱼A / A1");
  assert.doesNotMatch(JSON.stringify(pickingSlip), /伪造客户|不应出现|待接手人|客户私密备注|private-wechat/);
  assert.deepEqual({ state, order, shipment }, before);
  assert.equal(sanitizePickingSlipForVisibleSites(shipment.pickingSlip, ["jiangyin"]).orderInfo, undefined);
  assert.deepEqual(sanitizePickingSlipForVisibleSites(pickingSlip, ["nanjing"]).orderInfo, pickingSlip.orderInfo);
});

test("legacy slips get current contacts without invented historical location or address parsing", () => {
  const { state, order, shipment } = fixture();
  delete order.shippingAddress;
  delete order.contactPersonnelId;
  order.contactPerson = "离职负责人历史姓名";
  const slip = shippingWorkbenchEntry(state, order, shipment, ["nanjing"]).pickingSlip;
  assert.equal(slip.historicalFallback, true);
  assert.equal(slip.orderInfo.ownerName, "离职负责人历史姓名");
  assert.equal(slip.orderInfo.shippingAddress, "客户默认地址");
  assert.equal(shipment.pickingSlip, undefined);
  assert.equal(slip.createdAt, "");
});

test("platform slips use platform identifiers and never inherit a linked default shipping address", () => {
  const { state, order, shipment } = fixture();
  order.source = "平台下单"; order.platformOrderNo = "DY-2026";
  let info = shippingWorkbenchEntry(state, order, shipment, ["nanjing"]).pickingSlip.orderInfo;
  assert.equal(info.shippingAddress, ""); assert.equal(info.platformOrderNo, "DY-2026");
  order.customerId = "";
  info = shippingWorkbenchEntry(state, order, shipment, ["nanjing"]).pickingSlip.orderInfo;
  assert.equal(info.customerName, "抖音订单 DY-2026"); assert.equal(info.customerPhone, "");
  delete order.platformOrderNo; order.douyinOrderNo = "OLD-DY";
  assert.equal(shippingWorkbenchEntry(state, order, shipment, ["nanjing"]).pickingSlip.orderInfo.customerName, "抖音订单 OLD-DY");
});

test("hidden order sites and ambiguous customer identities cannot expose contact details", () => {
  const { state, order, shipment } = fixture();
  shipment.pickingSlip = { ...buildPickingSlip(state, order, shipment), orderInfo: { customerPhone: "poison" } };
  const hidden = shippingWorkbenchEntry(state, order, shipment, ["jiangyin"]).pickingSlip;
  assert.equal(hidden.orderInfo, undefined); assert.doesNotMatch(JSON.stringify(hidden), /poison|13000000000|关联客户|本单收货人/);
  state.customers = [...state.customers, { ...state.customers[0], name: "同ID另一人" }];
  delete order.shippingAddress;
  const ambiguous = shippingWorkbenchEntry(state, order, shipment, ["nanjing"]).pickingSlip.orderInfo;
  assert.equal(ambiguous.customerName, ""); assert.equal(ambiguous.customerPhone, ""); assert.equal(ambiguous.shippingAddress, "");
});
