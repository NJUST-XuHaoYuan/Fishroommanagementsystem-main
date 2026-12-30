import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, transfer, store;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  transfer = await server.ssrLoadModule("/src/app/components/StockTransferDialog.tsx");
  store = await server.ssrLoadModule("/src/app/store.ts");
});
after(async () => { await server?.close(); });

const fish = (overrides = {}) => ({ stockItemId: "fish-1", transferId: "transfer-1", productId: "product-1", productName: "黄金吊", size: "3-4", origin: "美国", imageUrl: "", code: "189", status: "sick", sold: true,
  fromSiteId: "nanjing", fromSiteName: "南京", fromSubTankId: "tank-1", fromTankName: "鱼 D / D2-2", issuedAt: "2026-10-18T01:02:03Z", issuedBy: "签发人", notes: "调整密度", ...overrides });

test("global transfer search combines source-site filtering with fish and source metadata", () => {
  const nj = fish(), jy = fish({ stockItemId: "fish-2", transferId: "transfer-2", fromSiteId: "jiangyin", fromSiteName: "江阴", code: "200" });
  const rows = [nj, jy];
  assert.deepEqual(transfer.filterStockTransfers(rows, "", ""), rows);
  assert.deepEqual(transfer.filterStockTransfers(rows, " 黄金吊 ", "jiangyin"), [jy]);
  assert.deepEqual(transfer.filterStockTransfers(rows, "189", ""), [nj]);
  assert.deepEqual(transfer.filterStockTransfers(rows, "江阴", "nanjing"), []);
  assert.deepEqual(transfer.filterStockTransfers(rows, "D2-2", ""), rows);
  assert.equal(rows.length, 2);
});

test("receipt targets exclude other sites and accidental returns, while legacy transfers remain available", () => {
  const cross = fish({ plannedSiteId:"jiangyin", plannedSiteName:"江阴", slipNo:"YC-20261231-0000000001" });
  const local = fish({ stockItemId:"fish-2", plannedSiteId:"nanjing", plannedSiteName:"南京" });
  const legacy = fish({ stockItemId:"fish-3" });
  const all = [cross,local,legacy];
  assert.deepEqual(transfer.filterStockTransferTarget(all,"nanjing","tank-1"),[local,legacy]);
  assert.deepEqual(transfer.filterStockTransferTarget(all,"nanjing","tank-1",true),[cross]);
  assert.deepEqual(transfer.filterStockTransferTarget(all,"nanjing","tank-2",true),[]);
  assert.deepEqual(transfer.filterStockTransferTarget(all,"jiangyin","tank-3"),[cross,legacy]);
  assert.deepEqual(transfer.filterStockTransferTarget(all,"beijing","tank-4"),[legacy]);
  assert.deepEqual(transfer.filterStockTransfers(all,cross.slipNo.toLowerCase(),""),[cross]);
  assert.deepEqual(transfer.filterStockTransferHistory(all,cross.slipNo,"nanjing"),[cross]);
});

test("completed history search includes destination, operator and completion status without changing source filters", () => {
  const received = fish({ transferStatus: "received", completedAt: "2026-10-24T03:00:00Z", completedBy: "接收员工", toSiteName: "江阴", toTankName: "B / B1" });
  const dispatched = fish({ transferId: "transfer-2", transferStatus: "dispatched", completedAt: "2026-10-24T04:00:00Z", completedBy: "出库员工", dispatchSiteName: "南京" });
  const rows = [received, dispatched];
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "江阴", "nanjing"), [received]);
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "B1", ""), [received]);
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "出库员工", ""), [dispatched]);
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "已出库", ""), [dispatched]);
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "已签收", ""), [received]);
  assert.deepEqual(transfer.filterStockTransferHistory(rows, "江阴", "jiangyin"), []);
  assert.equal(rows.length, 2);
});

test("history keys distinguish a fish's repeated transfers and separate completions", () => {
  const original = fish({ transferStatus: "dispatched", completedAt: "2026-10-24T03:00:00Z" });
  const variations = [original, { ...original, transferId: "transfer-2" }, { ...original, completedAt: "2026-10-24T04:00:00Z" }, { ...original, transferStatus: "received" }];
  assert.equal(new Set(variations.map(transfer.transferHistoryKey)).size, 4);
});

test("completed rows show receipt destination or actual dispatch site and remain read-only", () => {
  const received = fish({ transferStatus: "received", completedAt: "2026-10-24T03:00:00Z", completedBy: "接收员工", toSiteName: "江阴", toTankName: "B / B1" });
  const dispatched = fish({ transferId: "transfer-2", transferStatus: "dispatched", completedAt: "2026-10-24T04:00:00Z", completedBy: "出库员工", dispatchSiteName: "南京", customerName: "保密客户", orderNo: "保密订单", basePrice: 987654, batchId: "保密批次" });
  const html = renderToStaticMarkup(createElement(transfer.StockTransferHistoryRows, { items: [received, dispatched] }));
  for (const value of ["来源：", "签发：", "签发人", "已签收", "接收员工", "江阴 / B / B1", "已出库", "出库员工", "实际发货场地：南京", "在途直接出库"]) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /保密客户|保密订单|987654|保密批次|href=|type="checkbox"|<button/);
  assert.match(html, /min-w-0/);
  assert.match(html, /break-words/);
});

test("recent history is lazy, isolated from the active counter and request results are aborted on view changes", async () => {
  assert.equal(transfer.stockTransferListPath(), "/api/stock/transfers");
  assert.equal(transfer.stockTransferListPath("active"), "/api/stock/transfers");
  assert.equal(transfer.stockTransferListPath("recent"), "/api/stock/transfers?view=recent");
  const source = await readFile(new URL("./StockTransferDialog.tsx", import.meta.url), "utf8");
  assert.match(source, /open && permission\.canUpdate && isRecent, undefined, "recent"/);
  assert.match(source, /if \(!active\) return/);
  assert.match(source, /if \(!controller\.signal\.aborted\) setItems\(data\.items\)/);
  assert.match(source, /return \(\) => controller\.abort\(\)/);
  const counter = source.slice(source.indexOf("export function StockTransferPoolButton"));
  assert.match(counter, /useStockTransferPool\(permission\.canUpdate, refreshKey\)/);
  assert.doesNotMatch(counter, /view=recent|useStockTransferList/);
  assert.match(source, /<TabsTrigger value="active"[^>]+>待签收<\/TabsTrigger>/);
  assert.match(source, /<TabsTrigger value="recent"[^>]+>最近完成<\/TabsTrigger>/);
  assert.match(source, /data-\[state=active\]:bg-primary/);
  assert.match(source, /查看最近完成/);
  assert.match(source, /最近 30 天/);
  assert.match(source, /最多 200 条/);
});

test("partial receipt is versioned by transfer id and cannot silently receive a re-issued fish", () => {
  const oldFish = fish(), nextFish = fish({ transferId: "transfer-new" }), other = fish({ stockItemId: "fish-2", transferId: "transfer-2" });
  const selected = new Set([transfer.transferSelectionKey(oldFish), transfer.transferSelectionKey(other)]);
  const retained = transfer.retainTransferSelection(selected, [nextFish, other]);
  assert.deepEqual([...retained], [transfer.transferSelectionKey(other)]);
  assert.equal(selected.size, 2, "selection inputs are not mutated on refresh");
  const receipt = transfer.stockTransferReceipt("original-tank-is-allowed", selected, [nextFish, other]);
  assert.deepEqual(receipt, { mode: "transferReceive", targetSubTankId: "original-tank-is-allowed", items: [{ stockItemId: "fish-2", transferId: "transfer-2" }] });
});

test("select all is scoped to the current page and preserves other pages without mutating the input", () => {
  const page = [fish(), fish({ stockItemId: "fish-2", transferId: "transfer-2" })];
  const hiddenKey = transfer.transferSelectionKey(fish({ stockItemId: "other-page", transferId: "transfer-3" }));
  const before = new Set([hiddenKey]);
  const selected = transfer.toggleTransferPageSelection(before, page);
  assert.equal(selected.size, 3);
  assert.deepEqual([...before], [hiddenKey]);
  assert.deepEqual([...transfer.toggleTransferPageSelection(selected, page)], [hiddenKey]);
  assert.deepEqual([...transfer.toggleTransferPageSelection(before, [])], [hiddenKey]);
});

test("read-only pool rows expose only minimal fish/source data, never cross-site order or detail links", () => {
  const row = fish({ customerName: "保密客户", orderNo: "保密订单", basePrice: 987654, batchId: "保密批次", notes: "非常长的备注".repeat(100) });
  const html = renderToStaticMarkup(createElement(transfer.StockTransferRows, { items: [row] }));
  for (const value of ["黄金吊", "南京", "D2-2", "签发人", "疾病", "已售", "编号 189"]) assert.ok(html.includes(value));
  assert.doesNotMatch(html, /保密客户|保密订单|987654|保密批次|href=|type="checkbox"/);
  assert.match(html, /min-w-0/);
  assert.match(html, /break-words/);
});

test("receipt rows have accessible labels and pending submission disables selection", () => {
  const row = fish();
  const html = renderToStaticMarkup(createElement(transfer.StockTransferRows, { items: [row], selectable: true, selected: new Set([transfer.transferSelectionKey(row)]), disabled: true }));
  assert.match(html, /type="checkbox"/);
  assert.match(html, /checked=""/);
  assert.match(html, /disabled=""/);
  assert.match(html, /aria-label="选择 黄金吊，编号 189，南京 鱼 D \/ D2-2"/);
});

test("transfer audit records are distinctly labeled and are read-only in both bio timelines", async () => {
  assert.equal(transfer.stockTransferRecordLabel("stockMove"), "移缸记录");
  assert.equal(transfer.stockTransferRecordLabel("stockTransferIssued"), "移缸签发");
  assert.equal(transfer.stockTransferRecordLabel("stockTransferReceived"), "移缸签收");
  assert.equal(transfer.stockTransferRecordLabel("stockTransferDispatched"), "在途直接出库");
  assert.equal(transfer.stockTransferRecordLabel("stockTransferDispatchCancelled"), "撤销在途出库（恢复在途）");
  assert.equal(transfer.stockTransferRecordLabel("manual"), "");
  assert.equal(transfer.stockTransferRecordLabel(undefined), "");
  const daily = await readFile(new URL("./DailyView.tsx", import.meta.url), "utf8");
  const orders = await readFile(new URL("./OrdersView.tsx", import.meta.url), "utf8");
  assert.match(daily, /!stockTransferRecordLabel\(ev\.sourceType\) && \(permission\.canUpdate \|\| permission\.canDelete\)/);
  assert.match(orders, /!stockTransferRecordLabel\(event\.sourceType\) && permission\.canUpdate/);
  assert.match(orders, /!stockTransferRecordLabel\(event\.sourceType\) && permission\.canDelete/);
});

function renderPool(user) {
  return renderToStaticMarkup(createElement(store.StoreContext.Provider, { value: { state: { ...store.initialState, user } } }, createElement(transfer.StockTransferPoolButton)));
}
test("pool entry fails closed for stock-in-only staff and appears for authorized daily operators", () => {
  const permissions = store.emptyPermissions(); permissions.stockIn.update = true;
  const user = { username: "staff", role: "staff", account: { username: "staff", accessRole: "staff", accountEnabled: true, permissions } };
  assert.equal(renderPool(null), "");
  assert.equal(renderPool(user), "");
  permissions.daily.update = true;
  assert.match(renderPool(user), /移缸在途/);
  assert.match(renderPool({ username: "admin", role: "admin" }), /移缸在途/);
});

test("both old move forms issue without target tank and stale order picks are revalidated", async () => {
  const daily = await readFile(new URL("./DailyView.tsx", import.meta.url), "utf8");
  const orders = await readFile(new URL("./OrdersView.tsx", import.meta.url), "utf8");
  for (const source of [daily, orders]) {
    assert.match(source, /mode: "transferIssue"/);
    assert.doesNotMatch(source, /mode: "move"/);
    assert.doesNotMatch(source, /confirmWrite\("签发移缸"/);
    assert.match(source, /<DialogTitle>签发移缸<\/DialogTitle>/);
    assert.match(source, /确认签发/);
    assert.doesNotMatch(source, /<Label>目标(?:子缸|缸组)/);
    assert.match(source, /notifyStockTransfersChanged\(\)/);
  }
  assert.match(daily, /setReceiveTarget\(\{ subTankId: t\.id/);
  assert.match(orders, /stock\.id === stockItemId && isAvail\(stock\)/);
  assert.match(orders, /return !stock \|\| stock\.sold \|\| !isPhysicallyInTank\(stock, shippedOutStockIds\)/);
  assert.match(orders, /transferUnshippedItems\.length/);
  assert.doesNotMatch(daily, /暂停鱼单展示、新订单选鱼及实际出库/);
  assert.match(daily, /已关联订单的鱼也可在订单中直接出库/);
});

test("receipt failures retain selection, conflict requires refresh, and requests carry idempotency keys", async () => {
  const source = await readFile(new URL("./StockTransferDialog.tsx", import.meta.url), "utf8");
  const failureBranch = source.slice(source.indexOf("if (!result.ok)"), source.indexOf("setSelected(new Set()); ticketRef.current"));
  assert.doesNotMatch(failureBranch, /setSelected/);
  assert.match(failureBranch, /result\.conflict === true/);
  assert.match(source, /requestLock\.current \|\| !target/);
  assert.match(source, /clientMutationId: ticket\.clientMutationId/);
  assert.match(source, /pool\.error \|\| conflict/);
  assert.match(source, /controller\.abort\(\)/);
  assert.match(source, /pageItems = filtered\.slice/);
  assert.match(source, /role="status"/);
  assert.match(source, /role="alert"/);
  assert.match(source, /暂无移缸在途的鱼/);
});
