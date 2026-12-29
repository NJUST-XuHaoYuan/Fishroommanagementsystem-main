import test from "node:test";
import assert from "node:assert/strict";
import { pickingPdfDate, pickingPdfText, renderPickingSlipPdf } from "./shipment-picking-pdf.mjs";

const row = (index = 0) => ({ productName: `测试鱼${index}`, size: "5–6cm", origin: "印度洋", quantity: 1,
  location: "南京 / 鱼A 1800 / A1-1", fishCode: "", stockItemIds: [`internal-id-${index}`], notes: [], maintenanceSummary: [] });
const entry = (rows = [row()]) => ({ shipment: { status: "outbound", carrier: "顺丰" },
  pickingSlip: { id: "CK-11111111-2222-3333-4444-555555555555", orderNo: "SO-2026-3506", shipMethod: "express", createdAt: "2026-12-12T03:20:00Z",
    orderInfo: { ownerName: "关辰杰", customerName: "张先生", customerPhone: "13800000000", shippingAddress: "南京市测试街道 1 号" } },
  rows, supplementNote: "缸位按出库时记录；备注和维护信息来自当前档案。" });
const pageCount = buffer => [...buffer.toString("latin1").matchAll(/\/Type\s*\/Page\b/g)].length;

test("legacy local times remain local and only offset times convert to Shanghai", () => {
  assert.equal(pickingPdfDate("2026-12-12T10:00:59"), "2026-12-12 10:00");
  assert.equal(pickingPdfDate("2026-12-12 10:00:59.000"), "2026-12-12 10:00");
  assert.equal(pickingPdfDate("2026-12-12T03:20:00Z"), "2026-12-12 11:20");
  assert.equal(pickingPdfDate("2026-12-12T11:20:00+08:00"), "2026-12-12 11:20");
  assert.equal(pickingPdfDate("2026-12-12"), "2026-12-12");
});

test("all printed text removes URLs, preserves small decimal and Chinese operational notes", () => {
  assert.equal(pickingPdfText("开口 0.03 mg/L https://marineforest.com.cn/fish?id=1；勿混捞。"), "开口 0.03 mg/L [链接已省略]；勿混捞。");
  assert.equal(pickingPdfText("www.marineforest.com.cn；marineforest.com.cn/fish；ftp://host/a；//host/a"), "[链接已省略]；[链接已省略]；[链接已省略]；[链接已省略]");
  assert.equal(pickingPdfText("//marineforest.com.cn/fish；P.aureus；ABC.DEF"), "[链接已省略]；P.aureus；ABC.DEF");
  assert.equal(pickingPdfText("\u0000甲\r\n乙\t丙"), "甲\n乙 丙");
});

test("single-page Chinese PDF embeds a font, has no photos, URL annotations or financial fields", async () => {
  const data = entry(); data.pickingSlip.orderInfo.secretFinance = "NEVER_PRINT_1700";
  data.rows[0].imageUrl = "https://example.com/photo.jpg";
  const bytes = await renderPickingSlipPdf(data), raw = bytes.toString("latin1");
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal(pageCount(bytes), 1);
  assert.match(raw, /\/FontFile3\b/);
  assert.match(raw, /\/ToUnicode\b/);
  assert.doesNotMatch(raw, /\/Subtype\s*\/Image\b|\/URI\b|\/Annots\b|NEVER_PRINT_1700|internal-id-0/);
  assert.ok(bytes.length < 200_000, `font should be subset; got ${bytes.length} bytes`);
});

test("long row and many rows paginate without rasterizing", async () => {
  const rows = Array.from({ length: 35 }, (_, index) => row(index));
  rows[0].notes = ["治疗记录，状态已稳定，请单独打包。".repeat(180) + "末尾核对标记"];
  const bytes = await renderPickingSlipPdf(entry(rows));
  assert.ok(pageCount(bytes) >= 4);
  assert.ok(pageCount(bytes) < 12, "no blank-page pagination loop");
  assert.doesNotMatch(bytes.toString("latin1"), /\/Subtype\s*\/Image\b|\/URI\b/);
});

test("two pending batches share one A4 document and repeat table headers when long notes wrap", async () => {
  const group = (carrier, start, length) => {
    const data = entry(Array.from({ length }, (_, i) => ({ ...row(start + i), pickingNote: "分袋核对".repeat(50) })));
    data.shipment.carrier = carrier;
    data.totalQuantity = length;
    return data;
  };
  const short = await renderPickingSlipPdf([group("顺丰", 1, 1), group("京东", 2, 1)]);
  assert.equal(pageCount(short), 1);
  const long = await renderPickingSlipPdf([group("顺丰", 1, 4), group("高铁", 5, 3)]);
  assert.equal(pageCount(long), 2);
  assert.doesNotMatch(long.toString("latin1"), /\/Subtype\s*\/Image\b|\/URI\b|\/Annots\b/);
});

test("empty historical picking slip still produces one usable page", async () => {
  const data = entry([]); data.shipment.status = "preparing"; data.pickingSlip.historicalFallback = true;
  assert.equal(pageCount(await renderPickingSlipPdf(data)), 1);
});

test("oversized header and reference do not stall pagination or create footer pages", async () => {
  const data = entry(); data.pickingSlip.orderNo = "Q".repeat(5000); data.pickingSlip.id = "CK-" + "W".repeat(5000);
  const bytes = await renderPickingSlipPdf(data);
  assert.ok(pageCount(bytes) >= 2);
  assert.ok(pageCount(bytes) < 8);
});
