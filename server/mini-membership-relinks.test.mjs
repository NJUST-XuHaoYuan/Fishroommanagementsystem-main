import assert from "node:assert/strict";
import test from "node:test";
import { limitMemberMatches, normalizeMembershipRelinkRequest, normalizeMembershipRelinkReview, membershipRelinkRequestView, createMiniMembershipRelinks } from "./mini-membership-relinks.mjs";
import { readMembershipBody } from "./mini-membership.mjs";

const input = { mutationId: "ABCDEF00-1234-1234-1234-123456789ABC", miniCustomerId: "12345678-1234-1234-1234-ABCDEF012345",
  expectedCustomerId: "customer-a", targetCustomerId: "customer-b", reason: "核对发现原绑定错误" };
const badRequest = error => error?.statusCode === 400;

test("relink request IDs are exact, UUIDs normalize and a reason is mandatory", () => {
  assert.deepEqual(normalizeMembershipRelinkRequest(input), { ...input, mutationId: input.mutationId.toLowerCase(), miniCustomerId: input.miniCustomerId.toLowerCase() });
  for (const change of [{ mutationId: "invalid" }, { miniCustomerId: "invalid" }, { expectedCustomerId: " customer-a" },
    { targetCustomerId: "customer-b " }, { targetCustomerId: "customer-a" }, { targetCustomerId: "x".repeat(161) },
    { reason: "" }, { reason: " " }, { reason: "鱼".repeat(501) }, { reason: "隐藏\u200b字符" }]) {
    assert.throws(() => normalizeMembershipRelinkRequest({ ...input, ...change }), badRequest);
  }
});

test("multiline explanations use one normalized representation for idempotent retries", () => {
  assert.equal(normalizeMembershipRelinkRequest({ ...input, reason: " 第一行\r\n第二行\r第三行 " }).reason, "第一行\n第二行\n第三行");
  assert.equal(normalizeMembershipRelinkRequest({ ...input, reason: "🐟".repeat(500) }).reason.length, 1000);
  assert.deepEqual(normalizeMembershipRelinkReview({ action: "approve" }), { action: "approve", note: "" });
  assert.deepEqual(normalizeMembershipRelinkReview({ action: "reject", note: " 第一行\r\n第二行 " }), { action: "reject", note: "第一行\n第二行" });
  for (const body of [{ action: "reject" }, { action: "reject", note: " " }, { action: "unknown" },
    { action: "approve", note: 0 }, { action: "approve", note: "带\t制表符" }, { action: "reject", note: "鱼".repeat(501) }]) {
    assert.throws(() => normalizeMembershipRelinkReview(body), badRequest);
  }
});

test("relink audit responses preserve identifying snapshots without private actor IDs or binding tokens", () => {
  const request = membershipRelinkRequestView({ mutation_id: "request", app_id: "private-app", mini_customer_id: "member", member_name: "会员",
    reference: "REFERENCE", from_customer_id: "customer-a", from_customer_name: "原客户", to_customer_id: "customer-b", to_customer_name: "目标客户",
    from_binding_revision: "PRIVATE_REVISION", reason: "关联修正", status: "pending", requested_by: "申请员", requested_by_id: "PRIVATE_ACTOR", requested_at: "2026-12-12T01:00:00Z" });
  assert.equal(request.id, "request"); assert.equal(request.fromCustomerName, "原客户"); assert.equal(request.toCustomerName, "目标客户");
  assert.equal(request.reviewedBy, null); assert.equal(request.reviewedAt, null); assert.equal(request.reviewNote, "");
  assert.doesNotMatch(JSON.stringify(request), /PRIVATE_|private-app|binding_revision|requested_by_id/);
});

test("active member search uses customer identifiers and limits after filtering", async () => {
  const rows = Array.from({ length: 60 }, (_, index) => ({ id: `member-${index}`, name: `会员${index}`, reference: `REF${index}`,
    customerId: `customer-${index}`, linkedAt: "2026-12-12T00:00:00Z", pendingRequestId: index === 59 ? "pending-request" : null }));
  const customers = rows.map((row, index) => ({ id: row.customerId, name: `客户${index}`, phone: index === 59 ? "13000000059" : "" }));
  const service = createMiniMembershipRelinks({ stateId: "main", appId: "app" }), client = { query: async () => ({ rows }) };
  assert.equal((await service.listActive(client, { customers })).length, 50);
  const found = await service.listActive(client, { customers, query: " 13000000059 " });
  assert.equal(found.length, 1); assert.equal(found[0].customerName, "客户59"); assert.equal(found[0].pendingRequestId, "pending-request");
  assert.equal((await service.listActive(client, { customers, query: "rEf59" }))[0].id, "member-59");
  await assert.rejects(() => service.listActive(client, { customers, query: "x".repeat(101) }), badRequest);
});

test("membership JSON reader preserves the old body limit while supporting explicit relink limit", async () => {
  const req = { headers: { "content-type": "application/json" } }, seen = [];
  const read = async (_req, maxBytes) => { seen.push(maxBytes); return JSON.stringify({ reason: "🐟".repeat(500) }); };
  await readMembershipBody(req, read);
  const value = await readMembershipBody(req, read, 4096);
  assert.deepEqual(seen, [2048, 4096]); assert.equal([...value.reason].length, 500);
});

test("stored customer IDs also require exact matching without whitespace repair", async () => {
  const service = createMiniMembershipRelinks({ stateId: "main", appId: "app" });
  const customers = [{ id: " customer-a ", name: "不应匹配的客户", phone: "13000000000" }, { id: "customer-b", name: "目标客户" }];
  const listClient = { query: async () => ({ rows: [{ id: "member", customerId: "customer-a", name: "会员" }] }) };
  assert.equal((await service.listActive(listClient, { customers }))[0].customerName, "客户档案已不可用");
  assert.deepEqual(await service.listActive(listClient, { customers, query: "13000000000" }), []);
  let queries = 0;
  const submitClient = { query: async () => {
    queries++;
    if (queries === 1) return { rows: [] };
    if (queries === 2) return { rows: [{ customer_id: "customer-a" }] };
    assert.fail("invalid customer identity must not reach mutation queries");
  } };
  await assert.rejects(() => service.submit(submitClient, { ...input, customers, requestedBy: "销售", requestedById: "sales" }),
    error => error?.code === "MEMBERSHIP_RELINK_CUSTOMER_UNAVAILABLE");
  assert.equal(queries, 2);
});

test("member number exact searches take precedence before the result limit", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ memberNo: "MF" + (10000001 + i) }));
  for (const key of ["MF10000060", "mf10000060", "10000060"]) {
    assert.deepEqual(limitMemberMatches(rows, key, 30), [rows[59], ...rows.slice(0, 29)]);
  }
  assert.deepEqual(limitMemberMatches(rows, "10000002", 3), [rows[1], rows[0], rows[2]]);
  assert.deepEqual(limitMemberMatches(rows, "1000", 50), rows.slice(0, 50));
});
