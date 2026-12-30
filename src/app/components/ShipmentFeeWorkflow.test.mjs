import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, orders;
before(async () => {
  server = await createServer({
    configFile: false,
    resolve: { alias: { "./ui/dialog": fileURLToPath(new URL("./test-support/inline-dialog.mjs", import.meta.url)) } },
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
    esbuild: { jsx: "automatic" },
  });
  orders = await server.ssrLoadModule("/src/app/components/OrdersView.tsx");
});
after(async () => { await server?.close(); });

function renderFeeFields(overrides = {}) {
  return renderToStaticMarkup(createElement(orders.ShipmentActualShippingFeeFields, {
    mode: "free", pending: true, value: 0, error: "", saving: false, disabled: false, saved: false,
    onChange() {}, onSave() {}, ...overrides,
  }));
}

test("pending prepaid and free fees are labeled as unknown, independently saved and not required for delivery", () => {
  for (const mode of ["prepaid", "free"]) {
    const html = renderFeeFields({ mode });
    assert.match(html, new RegExp(`${mode === "free" ? "包邮" : "寄付"}实际运费`));
    assert.match(html, /待补运费/);
    assert.match(html, /保存实际运费/);
    assert.match(html, /完成订单前必须补齐/);
    assert.match(html, /与打包凭证、发货和签收互不影响/);
    assert.match(html, /value=""/);
    assert.doesNotMatch(html, /required=""/);
    assert.match(html, /for="shipment-actual-shipping-fee"/);
    assert.match(html, /id="shipment-actual-shipping-fee"/);
    assert.match(html, /aria-describedby="shipment-actual-shipping-fee-hint"/);
    assert.match(html, /min-h-11/);
    assert.match(html, /flex-col.*sm:flex-row/);
  }
});

test("fee fields announce inline failures, preserve values, and disable duplicate saves while pending", () => {
  const html = renderFeeFields({ value: 58.005, error: "金额最多保留两位小数" });
  assert.match(html, /value="58.005"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /aria-describedby="shipment-actual-shipping-fee-hint shipment-actual-shipping-fee-error"/);
  assert.match(html, /id="shipment-actual-shipping-fee-error" role="alert"/);
  assert.match(html, /金额最多保留两位小数/);
  const saving = renderFeeFields({ saving: true, disabled: true });
  assert.match(saving, /保存运费中…/);
  assert.equal((saving.match(/disabled=""/g) ?? []).length, 2);
  const saved = renderFeeFields({ value: 58.01, pending: false, saved: true });
  assert.match(saved, /role="status"/);
  assert.match(saved, /实际运费已保存/);
  assert.match(saved, /更新实际运费/);
  assert.doesNotMatch(saved, /待补运费/);
});

test("outbound never pre-fills an estimate or records it as an actual charge", async () => {
  const source = await readFile(new URL("./ShipDialog.tsx", import.meta.url), "utf8");
  assert.match(source, /actualShippingFee: 0/);
  assert.doesNotMatch(source, /setActualShippingFee|normalizedPositiveShippingFee|ship-actual-shipping-fee|order\.shippingFee/);
  assert.match(source, /出库无需填写实际运费/);
});

test("order workflow independently saves during outbound and after receipt, only completion checks pending fees", async () => {
  const source = await readFile(new URL("./OrdersView.tsx", import.meta.url), "utf8");
  const dialog = source.slice(source.indexOf("function ShipmentActionDialog("), source.indexOf("function ReportDamageDialog("));
  const feeDialog = dialog.slice(dialog.indexOf('if (mode === "fee")'), dialog.indexOf('if (shipment.status === "outbound")'));
  assert.match(feeDialog, /actualShippingFeeFields/);
  assert.doesNotMatch(feeDialog, /onDelivered\(shipment\)|onCancelShipment\(shipment\)|onDamage\(shipment\)/);
  assert.match(dialog, /canEditShipmentActualShippingFee\(shipment, shippingFeeMode, order\?\.status\)/);
  assert.match(dialog, /shippingFeeSaveLock\.current/);
  assert.doesNotMatch(dialog, /disabled=\{actionLocked \|\| shippingFeePending\}/);
  assert.match(dialog, /shipment\.status === "shipped" && editableOrder/);
  const deliver = source.slice(source.indexOf("const markShipmentDelivered ="), source.indexOf("const saveShipmentActualShippingFee ="));
  assert.doesNotMatch(deliver, /shipmentHasPendingActualShippingFee/);
  assert.match(deliver, /permission\.requirePermission\("update"\)/);
  const complete = source.slice(source.indexOf("const completeOrder ="), source.indexOf("const markShipmentDelivered ="));
  assert.match(complete, /completionChecks\.find\(\(check\) => !check\.complete\)/);
  assert.match(complete, /if \(unmetCheck\).*return false/);
  assert.match(source, /id: "freight",[^{}]*complete: !pendingActualShippingFee,/);
  assert.match(source, /const completionFinancial = orderCompletionFinancialCheck\(order \?\? \{\}, amountDue\)/);
  const finance = source.match(/\{\s*id: "finance",[^{}]*\}/)?.[0];
  assert.ok(finance, "order completion must include the financial check");
  assert.match(finance, /complete: completionFinancial\.canComplete,/);
  assert.match(finance, /target: "cashier"/);
  assert.match(finance, /completionFinancial\.reasons\.map/);
  assert.match(source, /onShipmentAction=\{permission\.canUpdate && !\["completed", "cancelled"\]\.includes\(order\.status\)/);
  assert.match(source, /onEditShipmentFee && canEditShipmentActualShippingFee\(sh, orderShippingFeeMode\(order\), order\.status\)/);
  assert.match(source, /postOrderApi\("shipments\/actual-shipping-fee", payload\)/);
  assert.match(source, /请关闭窗口并刷新后核对再保存/);
  assert.doesNotMatch(source, /确认收货前必须先补录实际运费|笔寄付实际运费未补录/);
});

test("legacy shipment information and actual charges are independently saved, and zero fee no longer blocks receipt", async () => {
  const source = await readFile(new URL("./ShipmentsView.tsx", import.meta.url), "utf8");
  assert.match(source, /const updated: Partial<Shipment> = feeOnly \? \{ actualShippingFee: normalizedActualFee! \} :/);
  assert.match(source, /单独保存实际运费/);
  assert.match(source, /保存物流信息/);
  assert.match(source, /actualShippingFee: 0/);
  const deliver = source.slice(source.indexOf("const doMarkDelivered ="), source.indexOf("const doEditShipment ="));
  assert.doesNotMatch(deliver, /shipmentHasPendingActualShippingFee/);
  assert.match(source, /postShipmentApi\("shipments\/actual-shipping-fee", feePayload\)/);
  assert.match(source, /canEditShipmentActualShippingFee\(shipment, shippingFeeMode, order\?\.status\)/);
});

test("exported shipment actual-fee cells distinguish pending from recorded amounts for every active stage", async () => {
  const orderRows = [];
  const shipments = [];
  for (const mode of ["prepaid", "free", "collect"]) {
    for (const status of ["outbound", "shipped", "delivered", "damaged"]) {
      for (const actualShippingFee of [undefined, 0, 23.45]) {
        const id = `${mode}-${status}-${actualShippingFee}`;
        orderRows.push({ id, orderNo: id, source: "私域线上", date: "2026-10-23", status: "confirmed", customerId: "", items: [], payments: [], shippingFeeMode: mode, shippingFee: 50 });
        shipments.push({ id: `shipment-${id}`, orderId: id, shipMethod: "express", shipDate: "2026-10-23", status, actualShippingFee, itemStockIds: [] });
      }
    }
  }
  const pickup = { id: "pickup", orderNo: "pickup", source: "线下自提", date: "2026-10-23", status: "confirmed", customerId: "", items: [], payments: [], shippingFeeMode: "prepaid", shippingFee: 0 };
  orderRows.push(pickup);
  shipments.push({ id: "shipment-pickup", orderId: pickup.id, shipMethod: "pickup", shipDate: "2026-10-23", status: "delivered", actualShippingFee: 0, itemStockIds: [] });
  const savedDocument = globalThis.document;
  const savedCreateObjectURL = URL.createObjectURL;
  const savedRevokeObjectURL = URL.revokeObjectURL;
  let exportedBlob;
  try {
    globalThis.document = { body: { appendChild() {} }, createElement() { return { click() {}, remove() {} }; } };
    URL.createObjectURL = (blob) => { exportedBlob = blob; return "blob:test-export"; };
    URL.revokeObjectURL = () => {};
    orders.exportOrdersExcel(orderRows, { customers: [], products: [], stock: [], batches: [], tankGroups: [], shipments });
    assert.ok(exportedBlob instanceof Blob);
    const html = await exportedBlob.text();
    const shippingTableMatch = html.match(/<table>\s*<tr><td class="section" colspan="(\d+)">发货信息<\/td><\/tr>[\s\S]*?<\/table>/);
    const shippingTable = shippingTableMatch?.[0];
    assert.ok(shippingTable, "inspect the real 发货信息 table, not the order totals table");
    const headers = [...shippingTable.matchAll(/<th class="text">([\s\S]*?)<\/th>/g)].map(match => match[1]);
    assert.equal(headers.length, Number(shippingTableMatch[1]), "section span must match the exported header count");
    assert.equal(headers.filter(header => header === "实际运费").length, 1, "identify exactly one actual-fee column by its header");
    const actualFeeColumn = headers.indexOf("实际运费");
    for (const header of ["原登记发货日期", "原登记发货时间", "原登记签收时间", "履约核对状态", "实际发货时间", "实际收货情况", "实际签收时间"]) {
      assert.ok(headers.includes(header), `retain the separate fulfillment evidence column: ${header}`);
    }
    const cellsByOrder = new Map([...shippingTable.matchAll(/<tr>((?:<td class="text">[\s\S]*?<\/td>)+)<\/tr>/g)].map((match) => {
      const cells = [...match[1].matchAll(/<td class="text">([\s\S]*?)<\/td>/g)].map((cell) => cell[1]);
      assert.equal(cells.length, headers.length, `every shipment row must align with its headers: ${cells[0]}`);
      return [cells[0], cells];
    }));
    assert.equal(cellsByOrder.size, orderRows.length);
    for (const order of orderRows) {
      const shipment = shipments.find((item) => item.orderId === order.id);
      const expectedPending = order.shippingFeeMode !== "collect" && shipment.shipMethod !== "pickup" && !(shipment.actualShippingFee > 0);
      const actualFeeCell = cellsByOrder.get(order.orderNo)[actualFeeColumn];
      if (expectedPending) assert.equal(actualFeeCell, "待补运费", order.orderNo);
      else {
        assert.notEqual(actualFeeCell, "待补运费", order.orderNo);
        assert.equal(actualFeeCell, shipment.actualShippingFee > 0 ? "¥23.45" : "¥0.00", order.orderNo);
      }
    }
  } finally {
    if (savedDocument === undefined) delete globalThis.document;
    else globalThis.document = savedDocument;
    URL.createObjectURL = savedCreateObjectURL;
    URL.revokeObjectURL = savedRevokeObjectURL;
  }
});

const verified = {
  version: 1, shippingTimeStatus: "known", actualShippedAt: "2026-11-19T10:00:00",
  receiptStatus: "received", actualDeliveredAt: "2026-11-20T10:00:00",
  reason: "核对", updatedAt: "2026-11-20T11:00:00", operator: "admin",
};

test("corrected shipment status preserves the action entry while retaining pending evidence labels", () => {
  for (const correction of [verified, { ...verified, shippingTimeStatus: "unknown", actualShippedAt: undefined, receiptStatus: "unknown", actualDeliveredAt: undefined }]) {
    const shipment = { id: "sh1", status: "shipped", fulfillmentCorrection: correction };
    const interactive = renderToStaticMarkup(createElement(orders.ShipmentStatusBadge, { shipment, onClick() {} }));
    assert.match(interactive, /^<button type="button"/);
    assert.match(interactive, /查看履约记录和发货操作/);
    assert.match(interactive, correction === verified ? /履约已核实/ : /履约待核实/);
    const readOnly = renderToStaticMarkup(createElement(orders.ShipmentStatusBadge, { shipment }));
    assert.match(readOnly, /^<span/);
    assert.doesNotMatch(readOnly, /<button/);
  }
});

test("shipment and receipt actions consult their own evidence rather than blocking every corrected record", () => {
  function buttons(status, fulfillmentCorrection, saving = false) {
    const html = renderToStaticMarkup(createElement(orders.ShipmentActionDialog, {
      open: true, saving, order: { id: "o1", status: "confirmed", shippingFeeMode: "prepaid" },
      shipment: { id: "sh1", status, shipMethod: "express", packingProof: ["/uploads/one.jpg", "/uploads/two.jpg"], fulfillmentCorrection },
    }));
    return html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
  }
  function assertDisabled(controls, label, disabled) {
    const button = controls.find(button => button.includes(label));
    assert.ok(button, label);
    assert.equal(button.includes(' disabled=""'), disabled, label);
  }
  for (const [correction, blockShipping, blockReceipt] of [
    [undefined, false, false],
    [verified, false, false],
    [{ ...verified, receiptStatus: "unknown", actualDeliveredAt: undefined }, false, true],
    [{ ...verified, shippingTimeStatus: "unknown", actualShippedAt: undefined }, true, true],
  ]) {
    const outbound = buttons("outbound", correction);
    assertDisabled(outbound, "保存凭证", false);
    assertDisabled(outbound, "确认发货", blockShipping);
    assertDisabled(buttons("shipped", correction), "客户已正常收货", blockReceipt);
  }
  const busy = buttons("outbound", verified, true);
  assertDisabled(busy, "保存凭证", true);
  assertDisabled(busy, "保存中", true);
  assertDisabled(buttons("shipped", verified, true), "客户已正常收货", true);
});

test("phone dispatch permits saving progress but only enables confirmation with the right evidence", () => {
  for (const [shipMethod, photoCount, videoCount, allowed] of [
    ["express", 0, 0, false], ["express", 1, 1, false], ["express", 2, 0, true],
    ["pickup", 2, 0, false], ["pickup", 0, 1, true],
  ]) {
    const photos = Array.from({ length: photoCount }, (_, index) => "/uploads/photo-" + index + ".png");
    const html = renderToStaticMarkup(createElement(orders.ShipmentActionDialog, {
      open: true, order: { id: "o1", status: "confirmed" },
      shipment: { id: "s1", status: "outbound", shipMethod, packingProof: photos, packingVideos: videoCount ? ["/uploads/a.mp4"] : [] },
    }));
    const controls = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const confirm = controls.find(button => button.includes(shipMethod === "pickup" ? "确认自提" : "确认发货"));
    assert.ok(confirm);
    assert.equal(confirm.includes(' disabled=""'), !allowed);
    assert.equal(controls.find(button => button.includes("保存凭证"))?.includes(' disabled=""'), false);
    assert.match(html, shipMethod === "pickup" ? /accept="video\/\*" capture="environment"/ : /accept="image\/\*" capture="environment"/);
    assert.match(html, allowed ? /已上传/ : /还需/);
  }
});

test("confirming dispatch uses saved packing evidence and keeps dispatch and receipt checks independent", async () => {
  const source = await readFile(new URL("./OrdersView.tsx", import.meta.url), "utf8");
  const dialog = source.slice(source.indexOf("function ShipmentActionDialog("), source.indexOf("function ReportDamageDialog("));
  assert.match(dialog, /savePackingProof\(false\)/);
  assert.match(dialog, /savePackingProof\(true\)/);
  assert.match(dialog, /const updated = await onSavePackingProof\([\s\S]*?if \(confirmAfterSave\) await onConfirmShipment\(updated, nextSaved\.photos, nextSaved\.videos\)/);
  assert.match(dialog, /onDelivered\(shipment\)/);
  const deliver = source.slice(source.indexOf("const markShipmentDelivered ="), source.indexOf("const saveShipmentActualShippingFee ="));
  assert.match(deliver, /if \(shipmentFulfillmentState\(shipment\)\?\.pending\) return toast\.error/);
  assert.doesNotMatch(deliver, /if \(shipment\.fulfillmentCorrection\)/);
  const confirm = source.slice(source.indexOf("const confirmOutboundShipment ="), source.indexOf("const cancelShipment ="));
  assert.match(confirm, /if \(shipmentFulfillmentState\(shipment\)\?\.shippingTimePending\) return void toast\.error[\s\S]*?await postOrderApi\("shipments\/confirm"/);
  assert.doesNotMatch(confirm, /if \(shipmentFulfillmentState\(shipment\)\?\.pending\)/);
});


test("read-only status badges keep the real shipment status without exposing actions", () => {
  for (const [status, label] of [["outbound", "已出库/待发货"], ["shipped", "运输中"], ["delivered", "已签收"]]) {
    const html = renderToStaticMarkup(createElement(orders.ShipmentStatusBadge, { shipment: { id:"s", status } }));
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /<button/);
    if (status !== "outbound") assert.doesNotMatch(html, /待发货/);
  }
});

test("pickup shows the same handover status for operators and viewers", () => {
  for (const [status, label] of [["outbound", "已出库/待自提"], ["delivered", "已自提"]]) {
    for (const onClick of [undefined, () => {}]) {
      const html = renderToStaticMarkup(createElement(orders.ShipmentStatusBadge, { shipment: { id: "s", status, shipMethod: "pickup" }, onClick }));
      assert.ok(html.includes(label));
      assert.doesNotMatch(html, /待发货|已签收|确认发货/);
    }
  }
});
