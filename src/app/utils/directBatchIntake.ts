export type DirectIntakeDisposition = "live" | "arrival_dead";
export type DirectIntakeDraft = { key: string; productId: string; quantity: string; boxNo: string; groupId: string; subTankId: string };
export function directIntakeEntries(rows: DirectIntakeDraft[], disposition: DirectIntakeDisposition) {
  return rows.map(row => ({ productId: row.productId, quantity: Number(row.quantity), boxNo: row.boxNo.trim(), ...(disposition === "live" ? { subTankId: row.subTankId } : {}) }));
}
export function validateDirectIntake(rows: DirectIntakeDraft[], disposition: DirectIntakeDisposition, photos: string[], permissions: { canStock: boolean; canLoss: boolean }) {
  if (disposition === "live" ? !permissions.canStock : !permissions.canLoss) return "当前账号没有此操作权限。";
  if (!rows.length || rows.length > 100) return "请填写 1 至 100 行鱼只。";
  let total = 0;
  for (const [index, row] of rows.entries()) {
    if (!row.productId) return `第 ${index + 1} 行：请选择商品。`;
    if (!/^\d+$/.test(row.quantity.trim()) || !Number.isSafeInteger(Number(row.quantity)) || Number(row.quantity) <= 0) return `第 ${index + 1} 行：数量须为正整数。`;
    if (!row.boxNo.trim() || row.boxNo.trim().length > 120) return `第 ${index + 1} 行：请填写来源箱号（最多 120 字）。`;
    if (disposition === "live" && !row.subTankId) return `第 ${index + 1} 行：请选择入库缸位。`;
    total += Number(row.quantity);
  }
  if (total > 500) return "单次最多登记 500 条鱼，请分次提交。";
  if (disposition === "arrival_dead" && !photos.length) return "请先上传到货死亡照片，原因可之后补充。";
  return "";
}
