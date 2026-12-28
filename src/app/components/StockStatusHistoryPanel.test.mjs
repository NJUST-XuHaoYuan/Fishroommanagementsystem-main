import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, StockStatusHistoryList, statusHistoryTime;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ StockStatusHistoryList, statusHistoryTime } = await server.ssrLoadModule("/src/app/components/StockStatusHistoryPanel.tsx"));
});
after(async () => { await server?.close(); });

test("history shows both states, trusted actor and time without treating color as meaning", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [{ id: "h1", stockItemId: "s1", previousStatus: "healthy", status: "feeding", changedAt: "2026-10-29T01:02:03.000Z", operator: "staff-a", operatorName: "员工甲", source: "batch_status" }] }));
  for (const text of ["正常", "开口", "员工甲", "staff-a", "09:02:03", "批量修改"]) assert.ok(html.includes(text));
  assert.match(html, /<ol.*<li/);
});
test("empty historic audit is explained without inventing an actor", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [] }));
  assert.match(html, /之前的操作人和时间不作推测/);
  assert.doesNotMatch(html, /管理员/);
});
test("appetite changes while sick show both dimensions rather than an unchanged illness label", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [{ id: "appetite", stockItemId: "s1", previousStatus: "sick", status: "sick", previousFeeding: false, feeding: true, changedAt: "2026-12-06T01:02:03.000Z", operator: "staff-a" }] }));
  assert.match(html, /疾病 · 不开口/);
  assert.match(html, /疾病 · 开口/);
});
test("unknown legacy appetite stays unrecorded rather than being invented", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [{ id: "unknown-appetite", stockItemId: "s1", previousStatus: "sick", status: "healthy", previousFeeding: null, feeding: null, changedAt: "2026-12-06T01:02:03.000Z", operator: "staff-a" }] }));
  assert.match(html, /疾病 · 开口未记录/);
  assert.match(html, /健康 · 开口未记录/);
  assert.doesNotMatch(html, /不开口/);
});
test("type-only changes and clearing appetite retain their distinct before and after labels", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [
    { id: "type-edit", stockItemId: "s1", previousStatus: "sick", status: "sick", previousFeeding: true, feeding: true, previousFeedingType: "虾肉", feedingType: "颗粒", changedAt: "2026-12-07T01:02:03.000Z", operator: "staff-a" },
    { id: "type-clear", stockItemId: "s1", previousStatus: "sick", status: "sick", previousFeeding: true, feeding: false, previousFeedingType: "颗粒", feedingType: "", changedAt: "2026-12-07T01:03:03.000Z", operator: "staff-b" },
  ] }));
  for (const text of ["虾肉", "颗粒", "疾病 · 不开口", "staff-a", "staff-b"]) assert.ok(html.includes(text));
  assert.ok(html.indexOf("虾肉") < html.indexOf("颗粒"));
});
test("approval records distinguish the reviewer from the requester", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [{ id: "approval", stockItemId: "s1", previousStatus: "healthy", status: "sick", changedAt: "2026-10-29T01:02:03.000Z", operator: "admin", operatorName: "管理员甲", source: "stock_approval", requestedBy: "staff", requestedByName: "员工乙" }] }));
  for (const text of ["操作人：管理员甲", "申请人：员工乙", "审批生效"]) assert.ok(html.includes(text));
});
test("initial state and unknown values do not fabricate state changes", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [{ id: "h2", stockItemId: "s1", previousStatus: null, status: "sick", changedAt: "bad", operator: "" }] }));
  assert.match(html, /初始状态/); assert.match(html, /疾病/); assert.match(html, /时间未记录/); assert.match(html, /操作人：未记录/);
  assert.equal(statusHistoryTime(""), "时间未记录");
});

test("disease note edits and recovery keep both notes in the audit history", () => {
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records: [
    { id: "disease-edit", stockItemId: "s1", previousStatus: "sick", status: "sick", previousFeeding: true, feeding: true, previousDiseaseNote: "体表白点", diseaseNote: "鳍部破损", changedAt: "2026-12-07T01:02:03.000Z", operator: "staff-a" },
    { id: "recovered", stockItemId: "s1", previousStatus: "sick", status: "feeding", previousFeeding: true, feeding: true, previousDiseaseNote: "鳍部破损", diseaseNote: "", changedAt: "2026-12-07T01:03:03.000Z", operator: "staff-b" },
  ] }));
  for (const text of ["疾病（体表白点）", "疾病（鳍部破损）", "健康 · 开口", "staff-a", "staff-b"]) assert.ok(html.includes(text));
});

test("health changes show the recorded bucket and do not infer one when absent", () => {
  const records = ["B01", "C02", undefined].map((bucketNo, i) => ({ id: "record-" + i, stockItemId: "fish-1", bucketNo,
    previousStatus: "sick", status: "healthy", changedAt: "2026-12-06T02:00:00.000Z", operator: "staff" }));
  const html = renderToStaticMarkup(createElement(StockStatusHistoryList, { records }));
  assert.match(html, /治疗桶 B01/);
  assert.match(html, /治疗桶 C02/);
  assert.equal(html.match(/治疗桶/g)?.length, 2);
});
