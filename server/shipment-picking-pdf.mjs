import { PDFDocument } from "pdfkit";
import { fileURLToPath } from "node:url";

const FONT = fileURLToPath(new URL("./assets/fonts/NotoSansCJKsc-Regular.otf", import.meta.url));
const MARGIN = 36, PAGE_BOTTOM = 788, BODY_SIZE = 10, LINE_HEIGHT = 16;
const list = value => Array.isArray(value) ? value : [];
const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });

// The renderer is deliberately a second boundary: even an otherwise safe
// projection must not turn a note, contact field or filename into a URL on paper.
export function pickingPdfText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:|data:)[^\s<>\[\]（），。；！？]+/giu, "[链接已省略]")
    .replace(/(?:https?:)?\/\/(?:[^\s<>\[\]（），。；！？]+)/giu, "[链接已省略]")
    .replace(/(?<![\p{L}\p{N}@])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:com|cn|net|org|edu|gov|io|co|app|dev|info|biz|me|tv|top|xyz|中国|公司|网络)(?::\d+)?(?:\/[^\s<>\[\]（），。；！？]*)?(?![\p{L}\p{N}])/giu, "[链接已省略]")
    .replace(/[\t ]+/g, " ").trim();
}

export function pickingPdfDate(value) {
  const text = pickingPdfText(value);
  if (!text) return "";
  // Legacy timestamps without an offset already represent local business time.
  // Do not reinterpret them in the server's timezone (production runs in UTC).
  const local = text.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
  if (local) return [local[1], local[2]].filter(Boolean).join(" ");
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date);
}

/** Render the authorized buildPickingPdfEntry projection without network/file
 * reads from its fields. PDFKit embeds a subset of the bundled, licensed font. */
export async function renderPickingSlipPdf(entry) {
  const slip = entry?.pickingSlip || {}, shipment = entry?.shipment || {}, info = slip.orderInfo || {};
  const rows = list(entry?.rows), orderNo = pickingPdfText(slip.orderNo || shipment.orderNo) || "订单号未记录";
  const doc = new PDFDocument({
    // Layout owns pagination, including the footer below the content boundary.
    // A zero PDFKit bottom margin avoids a footer creating an extra blank page.
    autoFirstPage: false, bufferPages: true, size: "A4", margins: { top: MARGIN, right: MARGIN, bottom: 0, left: MARGIN },
    info: { Title: `出库单 ${orderNo}`, Author: "", Subject: "出库找鱼与打包核对", Creator: "Fishroom", Producer: "Fishroom" },
  });
  const chunks = [];
  const completion = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  // A font failure should reject the request rather than silently emit boxes.
  try {
    doc.registerFont("Chinese", FONT).font("Chinese").fontSize(BODY_SIZE);
    let y = MARGIN, width = 523.28, inTable = false;
    const cols = [32, 214, 44, width - 290];
    const xs = [MARGIN, MARGIN + cols[0], MARGIN + cols[0] + cols[1], MARGIN + cols[0] + cols[1] + cols[2]];

    const wrap = (value, availableWidth, size = BODY_SIZE) => {
      const text = pickingPdfText(value); if (!text) return [];
      doc.fontSize(size);
      const lines = [];
      for (const paragraph of text.split("\n")) {
        let line = "";
        for (const { segment } of graphemes.segment(paragraph)) {
          if (line && doc.widthOfString(line + segment) > availableWidth) { lines.push(line.trimEnd()); line = segment.trimStart(); }
          else line += segment;
        }
        lines.push(line.trimEnd());
      }
      return lines;
    };
    const drawText = (text, x, top, { size = BODY_SIZE, width: textWidth = width, align = "left" } = {}) => {
      doc.fontSize(size).fillColor("black").text(text, x, top, { width: textWidth, align, lineBreak: false, link: null });
    };
    const ellipsisLine = (value, availableWidth, size) => {
      doc.fontSize(size);
      const parts = [...graphemes.segment(pickingPdfText(value))].map(item => item.segment);
      while (parts.length && doc.widthOfString(parts.join("") + "…") > availableWidth) parts.pop();
      return `${parts.join("")}…`;
    };
    const allTitleLines = wrap(orderNo, width - 95, 12);
    const titleLines = allTitleLines.length > 2
      ? [allTitleLines[0], ellipsisLine(allTitleLines[1], width - 95, 12)] : allTitleLines;
    const rule = (top, thickness = 0.5) => doc.lineWidth(thickness).strokeColor("black").moveTo(MARGIN, top).lineTo(MARGIN + width, top).stroke();
    const tableHeader = () => {
      rule(y, 0.8);
      ["核对", "鱼只 / 规格 / 产地", "数量", "所在位置"].forEach((label, index) => drawText(label, xs[index] + 6, y + 7, { size: 9, width: cols[index] - 12, align: index === 2 ? "center" : "left" }));
      y += 28; rule(y, 0.6);
    };
    const addPage = () => {
      doc.addPage(); width = doc.page.width - MARGIN * 2;
      drawText("出库单", MARGIN, MARGIN - 2, { size: 19, width: 82 });
      titleLines.forEach((line, index) => drawText(line, MARGIN + 95, MARGIN + index * 18, { size: 12, width: width - 95 }));
      y = MARGIN + Math.max(28, titleLines.length * 18 + 8);
      if (shipment.status === "preparing") {
        drawText(`${slip.historicalFallback ? "未出库 / 已取消出库，请先核对" : "已取消出库"} · 请勿据此捞鱼`, MARGIN, y, { size: 11 });
        y += 23;
      }
      if (inTable) tableHeader();
    };
    const ensure = height => { if (y + height > PAGE_BOTTOM) addPage(); };
    const paragraph = (value, { size = BODY_SIZE, indent = 0, gap = 4 } = {}) => {
      for (const line of wrap(value, width - indent, size)) {
        ensure(LINE_HEIGHT); drawText(line, MARGIN + indent, y, { size, width: width - indent }); y += LINE_HEIGHT;
      }
      y += gap;
    };

    addPage();
    // A malformed, very long identifier may not consume the entire repeated
    // header and stall row pagination. Preserve its full value in body flow.
    if (allTitleLines.length > 2) paragraph(`完整订单号：${orderNo}`);
    paragraph(`订单负责人：${pickingPdfText(info.ownerName) || "未记录"} · 客户：${pickingPdfText(info.customerName) || "未记录"}${info.customerPhone ? ` · 电话：${pickingPdfText(info.customerPhone)}` : ""}`);
    const pickup = (slip.shipMethod || shipment.shipMethod) === "pickup";
    const carrier = pickingPdfText(shipment.carrier || slip.carrier);
    const created = pickingPdfDate(slip.createdAt || shipment.createdAt);
    paragraph(`运输：${pickup ? "上门自提" : carrier || "快递 / 物流待确认"}${created ? ` · 出库时间：${created}` : ""}`);
    if (!pickup && slip.carrier && shipment.carrier && pickingPdfText(slip.carrier) !== pickingPdfText(shipment.carrier)) {
      paragraph(`出库时承运方：${pickingPdfText(slip.carrier)}`, { size: 8 });
    }
    if (info.shippingAddress) paragraph(`收货地址：${pickingPdfText(info.shippingAddress)}`);
    if (info.platformOrderNo) paragraph(`${pickingPdfText(info.source) || "平台"}订单号：${pickingPdfText(info.platformOrderNo)}`);
    if (slip.notes || shipment.notes) paragraph(`发货备注：${pickingPdfText(slip.notes || shipment.notes)}`);
    y += 5; ensure(58); inTable = true; tableHeader();

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex] || {}, quantity = Number.isFinite(Number(row.quantity)) ? Number(row.quantity) : 0;
      const productName = pickingPdfText(row.productName) || "未命名鱼只";
      const productLines = wrap(productName, cols[1] - 14, 11).map(text => ({ text, size: 11 }));
      const specification = [row.size, row.origin].map(pickingPdfText).filter(Boolean).join(" · ");
      productLines.push(...wrap(specification, cols[1] - 14, 9).map(text => ({ text, size: 9 })));
      const locationLines = wrap(row.location || "缸位待核对", cols[3] - 14);
      const details = [];
      if (row.fishCode) details.push(`鱼只编号：${pickingPdfText(row.fishCode)}`);
      details.push(...list(row.notes).map(pickingPdfText).filter(Boolean));
      if (row.feedingVideoAvailable && !details.some(value => value.includes("开口视频"))) details.push("有开口视频（在系统查看）");
      details.push(...list(row.maintenanceSummary).map(value => `维护：${pickingPdfText(value)}`));
      const detailLines = [...new Set(details)].flatMap(value => wrap(value, width - cols[0] - 14, 9));
      const mainCount = Math.max(productLines.length, locationLines.length, 1);
      let mainIndex = 0, detailIndex = 0, continuation = false;
      const fullHeight = 18 + mainCount * LINE_HEIGHT + (detailLines.length ? 5 + detailLines.length * 14 : 0);
      // Keep ordinary rows intact when possible. An oversize row is segmented
      // into continuation rows; the final detail is never clipped or omitted.
      if (fullHeight <= PAGE_BOTTOM - 105) ensure(fullHeight);
      do {
        ensure(60);
        const startY = y; y += 8;
        if (continuation) {
          drawText(`第 ${rowIndex + 1} 项（续）`, xs[1] + 7, y, { size: 9 }); y += 16;
        } else {
          doc.lineWidth(0.65).rect(MARGIN + 9, y + 3, 10, 10).stroke();
          drawText(String(quantity), xs[2] + 4, y, { size: 11, width: cols[2] - 8, align: "center" });
        }
        while (mainIndex < mainCount && y + LINE_HEIGHT + 8 <= PAGE_BOTTOM) {
          const fishLine = productLines[mainIndex];
          if (fishLine) drawText(fishLine.text, xs[1] + 7, y, { size: fishLine.size, width: cols[1] - 14 });
          if (locationLines[mainIndex]) drawText(locationLines[mainIndex], xs[3] + 7, y, { width: cols[3] - 14 });
          mainIndex++; y += LINE_HEIGHT;
        }
        if (mainIndex === mainCount && detailIndex < detailLines.length) {
          y += 5;
          while (detailIndex < detailLines.length && y + 14 + 8 <= PAGE_BOTTOM) {
            drawText(detailLines[detailIndex++], xs[1] + 7, y, { size: 9, width: width - cols[0] - 14 }); y += 14;
          }
        }
        y = Math.max(y + 8, startY + 36); rule(y, 0.4);
        if (mainIndex < mainCount || detailIndex < detailLines.length) { continuation = true; addPage(); }
      } while (mainIndex < mainCount || detailIndex < detailLines.length);
    }

    if (!rows.length) { ensure(35); paragraph("本次出库暂无鱼只明细。"); }
    inTable = false; ensure(44); y += 10;
    const total = rows.reduce((sum, row) => sum + (Number.isFinite(Number(row?.quantity)) ? Number(row.quantity) : 0), 0);
    paragraph(`合计 ${total} 条 · ${rows.length} 项`, { size: 11, gap: 10 });
    if (entry?.supplementNote) paragraph(entry.supplementNote, { size: 8, gap: 0 });

    const range = doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index++) {
      doc.switchToPage(index);
      rule(805, 0.4);
      const id = pickingPdfText(slip.id);
      // The immutable reference is secondary and does not crowd the page head.
      const idLines = wrap(id, width - 105, 7);
      drawText(idLines.length > 1 ? ellipsisLine(idLines[0], width - 105, 7) : id, MARGIN, 813, { size: 7, width: width - 105 });
      drawText(`第 ${index + 1} / ${range.count} 页`, MARGIN + width - 100, 812, { size: 8, width: 100, align: "right" });
    }
    doc.end();
  } catch (error) { doc.destroy(error); }
  return completion;
}
