import assert from "node:assert/strict";
import test from "node:test";
import { assertShipmentReceipt, shipmentJson, ShipmentResultUnknown } from "./shipmentRequest.ts";

test("a successful write must identify the requested shipment, action and selected fish", () => {
  const outbound = { id:"batch", orderId:"order", status:"outbound", itemStockIds:["b","a"] };
  const request = { orderId:"order", selectedItemIds:["a","b"] };
  assertShipmentReceipt("shipments/outbound",request,outbound);
  for (const invalid of [undefined, {}, {...outbound,orderId:"other"}, {...outbound,itemStockIds:["a","a"]},
    {...outbound,itemStockIds:["b"]}, {...outbound,itemStockIds:["a","c"]}]) {
    assert.throws(() => assertShipmentReceipt("shipments/outbound",request,invalid), ShipmentResultUnknown);
  }
  const body = {shipmentId:"batch",resolution:"refund",actualShippingFee:0.03};
  for (const [route, status] of [["deliver","delivered"],["confirm","shipped"],["confirm","delivered"],
    ["damage","damaged"],["packing-proof","outbound"],["actual-shipping-fee","shipped"]]) {
    const receipt = {...outbound,status,damageResolution:"refund",actualShippingFee:0.03};
    assertShipmentReceipt("shipments/"+route,body,receipt);
    for (const invalid of [{...receipt,id:"other"}, {...receipt,status:"cancelled",actualShippingFee:3}]) {
      assert.throws(() => assertShipmentReceipt("shipments/"+route,body,invalid), ShipmentResultUnknown);
    }
  }
  assert.throws(() => assertShipmentReceipt("shipments/damage",body,
    {...outbound,status:"damaged",damageResolution:"reship"}), ShipmentResultUnknown);
});

const endpoint = "/api/shipments/cancel";
const waitForAbort = signal => new Promise((_,reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once:true });
});

for (const method of ["GET","POST"]) {
  for (const stage of ["headers","body"]) {
    test(method+" shipment timeout during "+stage+" never triggers a second request", async t => {
      t.mock.timers.enable({apis:["setTimeout"]});
      let active;
      const request = t.mock.method(globalThis,"fetch",async (_, {signal}) => {
        active = signal;
        if (stage === "headers") return waitForAbort(signal);
        return { ok:true, status:200, json:() => waitForAbort(signal) };
      });
      const promise = shipmentJson(endpoint,{method});
      await Promise.resolve();
      t.mock.timers.tick((method === "POST" ? 60_000 : 15_000)-1);
      assert.equal(active.aborted,false);
      t.mock.timers.tick(1);
      await assert.rejects(promise,method === "POST" ? ShipmentResultUnknown : /加载超时/);
      assert.equal(active.aborted,true);
      t.mock.timers.tick(120_000);
      assert.equal(request.mock.callCount(),1);
    });
  }
}

test("server conflicts stay actionable, dropped or truncated receipts never become retryable failures", async t => {
  const request = t.mock.method(globalThis,"fetch",async () => Response.json({ok:false,error:"已登记报损"},{status:409}));
  const conflict = await shipmentJson(endpoint,{method:"POST"});
  assert.equal(conflict.response.status,409);
  assert.equal(conflict.result.error,"已登记报损");
  for (const response of [null, new Response('{"ok":tr'), Response.json({}), Response.json({ok:false},{status:503})]) {
    request.mock.mockImplementationOnce(async () => {
      if (!response) throw new TypeError("Network error");
      return response;
    });
    await assert.rejects(shipmentJson(endpoint,{method:"POST"}),/勿重复提交/);
  }
  assert.equal(request.mock.callCount(),5);
});

test("navigating away cancels the preview without showing a timeout or write error",async t => {
  t.mock.method(globalThis,"fetch",async (_, {signal}) => waitForAbort(signal));
  const controller = new AbortController();
  const pending = shipmentJson(endpoint+"-preview",{ signal:controller.signal });
  controller.abort();
  await assert.rejects(pending,{name:"AbortError"});
});
