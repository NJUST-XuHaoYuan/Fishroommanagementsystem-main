import assert from "node:assert/strict";
import test from "node:test";
import { publicCareText, publicStockNotes } from "./public-care-text.mjs";

test("public text strips labeled details and multiline internal remarks while keeping care values", () => {
  assert.equal(publicCareText({ text: "缸组养护：测 pH8.2，换水30%；备注：内部\n记录人：员工" }), "测 pH8.2，换水30%");
  assert.equal(publicCareText({ text: "观察良好 · 养护缸位：一楼 / 甲 · 操作人：小张" }), "观察良好");
  assert.equal(publicCareText({ text: "入缸适应良好，开始摄食" }), "入缸适应良好，开始摄食");
  assert.equal(publicStockNotes({ notes: "12-14cm，已开口" }), "12-14cm，已开口");
  assert.equal(publicStockNotes({ notes: "限时特价，缸组：内部名称" }), "限时特价");
  assert.equal(publicStockNotes({ notes: "北侧主池" }, { group: { name: "北侧主池" } }), "");
});

test("public histories never show system-generated routes, treatment bucket numbers or mixed tank exceptions", () => {
  for (const sourceType of ["stockMove", "stockTransferIssued", "stockTransferReceived", "stockTransferDispatched", "stockTransferDispatchCancelled", "shipmentCancellation", "offTankTreatment"]) {
    assert.doesNotMatch(publicCareText({ sourceType, text: "PRIVATE_ROUTE" }), /PRIVATE/);
  }
  for (const text of ["移缸签收：原位置 → 新位置", "取消出库：单号；回缸：旧位置", "开始缸外治疗：治疗桶 233",
    "缸组养护：除A3外都换水25%", "缸组养护：1-B-2换水20%", "记录人：小李", "小李在北侧主池操作"]) {
    assert.doesNotMatch(publicCareText({ text, tankGroupName: "北侧主池", operator: "小李" }), /位置|移缸|缸组|治疗桶|233|A3|1-B-2|小李|北侧主池/);
  }
});
