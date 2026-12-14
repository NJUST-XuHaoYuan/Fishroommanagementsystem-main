import test from "node:test";
import assert from "node:assert/strict";
import { customerDraft, CustomerProfileConflict, mergeCustomerEdit } from "../src/app/utils/customerProfileEdit.ts";

const original = Object.freeze({
  id: "one", name: "小鱼", addedDate: "2026-01-01", phone: "13800000000",
  wechat: "old", douyin: "", source: "微信", address: "旧址", notes: "初始备注",
});

test("a notes-only edit retains the latest contact fields, unknown fields and customer type", () => {
  const latest = Object.freeze({
    ...original, name: "新称呼", wechat: "new", phone: "13800000001", address: "新址",
    source: "线下", customerType: "B", internal: "server",
  });
  const draft = { ...original, notes: " 新备注 ", customerType: "", internal: "stale", customerTypeText: "未设置" };
  const saved = mergeCustomerEdit([{ ...original, id: "same-name" }, latest], original, draft);
  assert.deepEqual(saved, { ...latest, notes: "新备注" });
  assert.equal(latest.notes, "初始备注");
  assert.ok(!Object.hasOwn(customerDraft(draft), "customerTypeText"));
});

test("conflicts stay blocked on repeated saves until the editor takes a fresh snapshot", () => {
  for (const field of ["name", "wechat", "phone", "address", "notes", "source"]) {
    const latest = { ...original, [field]: "小程序更新" };
    const draft = { ...original, [field]: "PC 更新" };
    for (let retry = 0; retry < 2; retry++) {
      assert.throws(() => mergeCustomerEdit([latest], original, draft), CustomerProfileConflict);
    }
    assert.deepEqual(mergeCustomerEdit([latest], latest, draft), draft);
    assert.deepEqual(mergeCustomerEdit([latest], original, latest), latest);
  }
});

test("stale edits cannot re-create missing records, target another ID or modify duplicate IDs", () => {
  const draft = { ...original, name: "修改后" };
  for (const rows of [[], [original, original], [{ ...original, id: "other" }]]) {
    assert.throws(() => mergeCustomerEdit(rows, original, draft), CustomerProfileConflict);
  }
  assert.throws(() => mergeCustomerEdit([original], null, draft), CustomerProfileConflict);
  assert.throws(() => mergeCustomerEdit([original], { ...original, id: "other" }, draft), CustomerProfileConflict);
});

test("explicit clear is retained without normalizing unrelated fields in an old archive", () => {
  const old = { ...original, address: "  旧址  ", wechat: undefined };
  assert.deepEqual(mergeCustomerEdit([old], old, { ...old, phone: " " }), { ...old, phone: "" });
  const partial = { id: "legacy", name: "旧客户", phone: 13800000000 };
  assert.deepEqual(mergeCustomerEdit([partial], partial, { ...customerDraft(partial), notes: "核对" }),
    { ...partial, notes: "核对" });
});
