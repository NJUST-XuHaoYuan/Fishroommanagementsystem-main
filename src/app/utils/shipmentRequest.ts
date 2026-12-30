// Cancelling a fetch does not roll back a write that has reached the server.
// Only re-read the order after the editing surface closes. Never replay a POST.
export class ShipmentResultUnknown extends Error {
  constructor() {
    super("未收到完整的提交结果，操作可能已保存。请关闭订单详情并刷新核对，勿重复提交。");
    if (typeof window !== "undefined") window.dispatchEvent(new Event("fishroom:orders-reconcile"));
  }
}

/** An HTTP success alone does not identify which outbound batch was saved. */
export function assertShipmentReceipt(path: string, request: Record<string, unknown>, shipment: unknown) {
  if (!shipment || typeof shipment !== "object") throw new ShipmentResultUnknown();
  const row = shipment as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id.trim() || (request.shipmentId && row.id !== request.shipmentId)) {
    throw new ShipmentResultUnknown();
  }
  if (path === "shipments/outbound") {
    const items = row.itemStockIds;
    const requested = request.selectedItemIds;
    if (row.status !== "outbound" || row.orderId !== request.orderId ||
        !Array.isArray(items) || !Array.isArray(requested) || !requested.length || items.length !== requested.length) {
      throw new ShipmentResultUnknown();
    }
    const expected = new Set(requested);
    if (!items.every(id => expected.delete(id)) || expected.size) throw new ShipmentResultUnknown();
  }
  if ((path === "shipments/confirm" && row.status !== "shipped" && row.status !== "delivered") ||
      (path === "shipments/deliver" && row.status !== "delivered") ||
      (path === "shipments/damage" && (row.status !== "damaged" || row.damageResolution !== request.resolution)) ||
      (path === "shipments/packing-proof" && row.status !== "outbound") ||
      (path === "shipments/actual-shipping-fee" && row.actualShippingFee !== request.actualShippingFee)) {
    throw new ShipmentResultUnknown();
  }
}

/** Bound both header and body reads. A caller abort (navigation) stays silent. */
export async function shipmentJson(url: string, init: RequestInit) {
  const write = init.method === "POST";
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, write ? 60_000 : 15_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const result = await response.json();
    if (controller.signal.aborted || !result || typeof result.ok !== "boolean" ||
        (write && (response.status >= 500 || result.ok !== response.ok))) {
      throw new Error("服务器返回的数据不完整，请重新加载。");
    }
    return { response, result };
  } catch (error) {
    if (init.signal?.aborted) throw error;
    if (write) throw new ShipmentResultUnknown();
    if (controller.signal.aborted) throw new Error("加载超时，请检查网络后重新加载。");
    if (error instanceof TypeError) throw new Error("网络连接失败，请检查网络后重新加载。");
    if (error instanceof SyntaxError) throw new Error("服务器返回的数据不完整，请重新加载。");
    throw error;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", abort);
  }
}
