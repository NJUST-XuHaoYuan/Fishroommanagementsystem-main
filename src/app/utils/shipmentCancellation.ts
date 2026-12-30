export type ShipmentCancelCandidate = {
  stockItemId: string;
  fishCode: string;
  subTankId: string;
  tankName: string;
  notes?: string;
  status?: string;
};
export type ShipmentCancelItem = {
  stockItemId: string;
  fishCode: string;
  productName: string;
  batchNo: string;
  siteId: string;
  subTankId: string;
  tankName: string;
  restoreTransfer: boolean;
  candidates: ShipmentCancelCandidate[];
};
export type ShipmentCancelPreview = {
  shipmentId: string;
  orderNo: string;
  reviewToken: string;
  items: ShipmentCancelItem[];
  tanks: { id: string; siteId: string; name: string }[];
  hasStocktakeHints?: boolean;
  warnings?: string[];
};
export type ShipmentCancelChoice = { mode: "" | "restore" | "merge"; subTankId: string; duplicateStockItemId: string };

export type ShipmentCancelChoices = Partial<Record<string, ShipmentCancelChoice>>;
type ReturnItem = { stockItemId: string; subTankId: string; duplicateStockItemId?: string };
type ReturnIssue = { index: number; field: "mode" | "tank" | "duplicate"; message: string };

export function originalTankChoice(item: ShipmentCancelItem): ShipmentCancelChoice {
  return { mode: "restore", subTankId: item.subTankId, duplicateStockItemId: "" };
}

type Draft = {
  choices: ShipmentCancelChoices;
  filledIds: string[];
  confirmation: "unchecked" | "confirmed" | "changed";
};
type DraftAction =
  | { type: "choose"; stockItemId: string; choice: ShipmentCancelChoice }
  | { type: "fill"; preview: ShipmentCancelPreview }
  | { type: "undo" }
  | { type: "confirm"; checked: boolean }
  | { type: "reset" };

export const emptyReturnDraft: Draft = { choices: {}, filledIds: [], confirmation: "unchecked" };

export function updateReturnDraft(draft: Draft, action: DraftAction): Draft {
  if (action.type === "reset") return emptyReturnDraft;
  if (action.type === "confirm") return { ...draft, confirmation: action.checked ? "confirmed" : "unchecked" };
  const confirmation = draft.confirmation === "unchecked" ? "unchecked" : "changed";
  const choices = { ...draft.choices };
  if (action.type === "choose") {
    const previous = choices[action.stockItemId];
    const { mode, subTankId, duplicateStockItemId } = action.choice;
    if (previous?.mode === mode && previous.subTankId === subTankId && previous.duplicateStockItemId === duplicateStockItemId) return draft;
    choices[action.stockItemId] = action.choice;
    return { choices, confirmation, filledIds: draft.filledIds.filter(id => id !== action.stockItemId) };
  }
  if (action.type === "fill") {
    // Never overwrite a manual choice, even an unfinished merge or tank change.
    const { fillable } = reviewShipmentReturns(action.preview, choices);
    if (!fillable.length) return draft;
    for (const item of fillable) choices[item.stockItemId] = originalTankChoice(item);
    return { choices, confirmation, filledIds: fillable.map(item => item.stockItemId) };
  }
  for (const id of draft.filledIds) delete choices[id];
  return { choices, confirmation, filledIds: [] };
}

// Keep the progress counter, first unfinished field and final request in sync.
// A transfer is restored by the server and must never be submitted as a tank return.
export function reviewShipmentReturns(preview: ShipmentCancelPreview, choices: ShipmentCancelChoices) {
  const tanks = new Set(preview.tanks.map(tank => tank.id));
  const usedDuplicates = new Set<string>();
  const issues: ReturnIssue[] = [];
  const fillable: ShipmentCancelItem[] = [];
  const returnItems: ReturnItem[] = [];
  let transfers = 0;
  let moved = 0;
  preview.items.forEach((item, index) => {
    if (item.restoreTransfer) { transfers++; return; }
    const { stockItemId } = item;
    const choice = choices[stockItemId];
    if (!choice?.mode) {
      if (tanks.has(item.subTankId)) fillable.push(item);
      issues.push({ index, field: "mode", message: "请选择这条鱼的去向" });
      return;
    }
    const { mode, subTankId, duplicateStockItemId } = choice;
    if (mode === "merge") {
      const duplicate = item.candidates.find(candidate => candidate.stockItemId === duplicateStockItemId);
      if (!duplicate || duplicate.subTankId !== subTankId || !tanks.has(subTankId)) {
        issues.push({ index, field: "duplicate", message: "请选择已核实为同一条鱼的补录记录" });
      } else if (usedDuplicates.has(duplicateStockItemId)) {
        issues.push({ index, field: "duplicate", message: "这条补录记录已被选用，请重新核对" });
      } else {
        usedDuplicates.add(duplicateStockItemId);
        returnItems.push({ stockItemId, subTankId, duplicateStockItemId });
      }
    } else if (mode !== "restore") {
      issues.push({ index, field: "mode", message: "请重新选择去向" });
    } else if (!tanks.has(subTankId)) {
      issues.push({ index, field: "tank", message: "请选择实际回缸位置" });
    } else {
      if (subTankId !== item.subTankId) moved++;
      returnItems.push({ stockItemId, subTankId });
    }
  });
  return { issues, fillable, returnItems, usedDuplicates, transfers, moved, tanks,
    original: returnItems.length - moved - usedDuplicates.size };
}

export function shipmentCancellationPayload(
  preview: ShipmentCancelPreview,
  choices: ShipmentCancelChoices,
  confirmed: boolean,
) {
  if (!preview.reviewToken || preview.items.length === 0) throw new Error("没有可处理的鱼只，请重新加载核对信息。");
  const { issues, returnItems } = reviewShipmentReturns(preview, choices);
  const first = issues[0];
  if (first) throw new Error(`第 ${first.index + 1} 条，${first.message}。`);
  if (!confirmed) throw new Error("请勾选确认已逐条核对实物和补录记录。");
  return { shipmentId: preview.shipmentId, reviewToken: preview.reviewToken, confirmedPhysicalReturn: true, returnItems };
}

export function shipmentCancelPreviewFromPayload(payload: unknown, shipmentId: string): ShipmentCancelPreview | null {
  if (!payload || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  if (data.ok !== true || data.shipmentId !== shipmentId || typeof data.reviewToken !== "string" || !data.reviewToken
    || typeof data.orderNo !== "string" || !Array.isArray(data.items) || data.items.length === 0 || !Array.isArray(data.tanks)) return null;
  const items = data.items as ShipmentCancelItem[];
  if (items.some(item => !item || typeof item.stockItemId !== "string" || !item.stockItemId
    || typeof item.productName !== "string" || typeof item.restoreTransfer !== "boolean"
    || !Array.isArray(item.candidates) || item.candidates.some(candidate => !candidate || typeof candidate.stockItemId !== "string"
      || !candidate.stockItemId || typeof candidate.subTankId !== "string" || !candidate.subTankId))
    || new Set(items.map(item => item.stockItemId)).size !== items.length) return null;
  const tanks = data.tanks as ShipmentCancelPreview["tanks"];
  if (tanks.some(tank => !tank || typeof tank.id !== "string" || !tank.id || typeof tank.siteId !== "string" || typeof tank.name !== "string")) return null;
  return { shipmentId, orderNo: data.orderNo, reviewToken: data.reviewToken, items, tanks,
    hasStocktakeHints: data.hasStocktakeHints === true,
    warnings: Array.isArray(data.warnings) ? data.warnings.filter((warning): warning is string => typeof warning === "string") : [] };
}
