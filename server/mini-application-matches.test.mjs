import test from "node:test";
import assert from "node:assert/strict";
import { createApplicationMatcher } from "./mini-application-matches.mjs";
import { applicationInput, MINI_MEMBERSHIP_PRIVACY_VERSION as privacyVersion } from "./mini-membership.mjs";

const application = { name: "小鱼", phone: "13800000000", wechat: "fish_A-1", address: "测试路 18 号" };

test("both contacts outrank a single contact even when other fields agree", () => {
  const match = createApplicationMatcher([
    { ...application, id: "shared", wechat: "other" },
    { id: "both", phone: "+86 (138) 0000-0000", wechat: " FISH_a-1 " },
    { id: "wechat", wechat: "ＦＩＳＨ_a-1" },
    { id: "phone", phone: 13800000000 },
  ]);
  assert.deepEqual(match(application), [
    { customerId: "both", fields: ["phone", "wechat"] },
    { customerId: "shared", fields: ["phone", "name", "address"] },
    { customerId: "phone", fields: ["phone"] },
    { customerId: "wechat", fields: ["wechat"] },
  ]);
});

test("no suggestions from missing contacts, name and address alone, substrings, invalid or ambiguous records", () => {
  const match = createApplicationMatcher([
    null, {}, { ...application, id: "" }, { id: "suffix", phone: "0000" },
    { id: "same", name: application.name, address: application.address },
    { id: "partial", wechat: "fish_A", phone: "13800000000转1" },
    { id: "lookalike", wechat: "fish-A_1" },
    { ...application, id: "repeat" }, { id: "repeat " },
  ]);
  assert.deepEqual(match(application), []);
  assert.deepEqual(match({ name: application.name }), []);
});

test("phone formatting never strips an unrelated international prefix or combines separate numbers", () => {
  const match = createApplicationMatcher([
    { id: "local", phone: "0086 138-0000-0000" },
    { id: "legacy", phone: "8613800000000" },
    { id: "international", phone: "+65 8123 4567" },
    { id: "other", phone: "+1 13800000000" },
    { id: "several", phone: "13800000000/13900000000" },
  ]);
  assert.deepEqual(match(application).map(row => row.customerId), ["local", "legacy"]);
  assert.deepEqual(match({ phone: "+65-8123-4567" }), [{ customerId: "international", fields: ["phone"] }]);
});

test("new application fields are trimmed and bounded, and older consent never accepts contact details", () => {
  const fields = { ...application, privacyVersion };
  assert.deepEqual(applicationInput({ ...fields, name: " 小鱼 ", address: "测试路\r\n18 号" }),
    { ...application, existingCustomer: null });
  for (const invalid of [
    { wechat: "___" }, { wechat: "a\u200bb" }, { address: " " }, { name: "\ud800" }, { phone: "+86-123" },
    { customerId: "not-a-choice" }, { privacyVersion: "2026-12-11" },
    { privacyVersion: "2026-12-10", existingCustomer: true },
  ]) assert.throws(() => applicationInput({ ...fields, ...invalid }), { statusCode: 400 });
});
