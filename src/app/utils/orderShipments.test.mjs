import assert from "node:assert/strict";
import test from "node:test";
import { groupOrderShipments } from "./orderShipments.ts";
import { salesPendingShipment } from "./salesWorkbench.ts";
import { shippingSettlementFilterStatus } from "./shippingSettlement.ts";
import { getOrderReceivable } from "./orderFees.ts";

test("order shipment index preserves split batches and identical balances, status and sales tasks", () => {
  const rows = [
    { id:"s1",orderId:"a",status:"delivered",itemStockIds:["f1"],shipMethod:"express",actualShippingFee:41 },
    { id:"s2",orderId:"b",status:"shipped",itemStockIds:["f3"],shipMethod:"pickup" },
    { id:"s3",orderId:"a",status:"outbound",itemStockIds:["f2"],shipMethod:"express" },
    { id:"s4",orderId:"c",status:"preparing",itemStockIds:["f4"],shipMethod:"express" },
    { id:"s5",orderId:"d",status:"damaged",itemStockIds:["f5"],damageResolution:"refund",shipMethod:"express" },
  ];
  const groups = groupOrderShipments(rows);
  const before = structuredClone(rows);
  for (const [id,fish,status] of [["a",["f1","f2"],"confirmed"],["b",["f3"],"completed"],["c",["f4"],"confirmed"],
    ["d",["f5"],"shipped"],["no-shipment",["f6"],"pending"]]) {
    const order = { id,status,items:fish.map(stockItemId=>({stockItemId,price:275})),payments:[],
      shippingFeeMode:"unified",shippingFee:30,packagingFee:15,source:id==="b"?"线下自提":"私域线上" };
    const group = groups.get(id) ?? [];
    assert.deepEqual(group,rows.filter(row=>row.orderId===id));
    for (const check of [getOrderReceivable, salesPendingShipment, shippingSettlementFilterStatus]) {
      assert.deepEqual(check(order,group),check(order,rows),id+" "+check.name);
    }
  }
  assert.deepEqual(rows,before);
});
