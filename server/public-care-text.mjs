// Public stock notes and care history can contain the same private information
// as the structured fields. In particular, old moves were stored as plain text.
const privateLabel = /(?:养护缸位|记录缸位|当前缸位|所在缸位|原缸位|目标缸位|缸位|缸组|子缸|缸号|桶号|操作人(?:员)?|操作员|记录人|维护人|养护人|录入人|经手人)\s*[:：=]\s*[^；;。\n|｜·，,]*/gu;
const locationEvent = /移缸|转缸|换缸|回缸|移入新缸|移出原缸|转移至/u;
const tankReference = /缸组|子缸|缸位|缸号|桶号|房间|隔离桶|治疗桶|(?<![a-z])[a-z]\s*-?\s*\d+(?:-\d+)*|\d+-[A-Za-z]-\d+|(?:^|[^\d.])\d+-\d+(?![\d.])(?!(?:\s*)(?:年|月|日|天|小时|分钟|秒|厘米|毫升|%|％|cm|mm|ml|ppm))|\d+号?[缸桶]/iu;

function includesPrivateName(text, names) {
  return names.some(value => {
    const name = String(value ?? "").trim();
    // Bare numbers also occur as measurements. Numbered tanks are checked above.
    return name && !/^\d+$/.test(name) && text.includes(name);
  });
}

function withoutLabels(value) {
  return value.replace(privateLabel, "").trim().replace(/^[；;。\s|｜·，,]+|[；;\s|｜·，,]+$/gu, "").trim();
}

export function publicStockNotes(item, tank) {
  if (typeof item?.notes !== "string") return "";
  const notes = withoutLabels(item.notes);
  return locationEvent.test(notes) || tankReference.test(notes) ||
    includesPrivateName(notes, [tank?.group?.name, tank?.group?.location, tank?.subTank?.name])
    ? "" : notes;
}

export function publicCareText(record) {
  const type = String(record.sourceType ?? "");
  const text = String(record.text ?? "").split(/[；。]?备注\s*[:：]/u, 1)[0].trim();
  if (type === "offTankTreatment" || /缸外治疗|治疗桶/.test(text)) return "治疗记录";
  if (type === "shipmentCancellation" || /^取消出库/.test(text)) return "已取消出库";
  if (type === "stockMove" || type.startsWith("stockTransfer") || locationEvent.test(text)) {
    return "养护环境调整";
  }
  const content = withoutLabels(text.replace(/^缸组养护\s*[:：]?\s*/u, ""));
  // Mixed instructions can contain exceptions for other tanks. Removing a
  // single name would change their meaning, so keep only a neutral description.
  if (tankReference.test(content) || includesPrivateName(content, [
    record.tankGroupName, record.subTankName, record.tankLocation,
    record.fromTankName, record.toTankName, record.operator, record.operatorName,
  ])) return "日常养护记录";
  return content;
}
