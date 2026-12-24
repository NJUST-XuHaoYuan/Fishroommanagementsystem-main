import test from "node:test";
import assert from "node:assert/strict";
import { formFromCare, parseCareDraft } from "./orderCareDraft.ts";

test("a marker alone and a note alone are both sufficient for a Care memo", () => {
  assert.deepEqual(parseCareDraft(formFromCare()), {});
  assert.deepEqual(parseCareDraft({ ...formFromCare(), note: "  仅做记录  " }), { note: "仅做记录" });
});

test("Care memos keep historical dates, custom fees, zero and arbitrary usage counts", () => {
  const memo = { expiresOn: "2024-02-29", fee: 0, replacementFees: [null, 1.23, 0], used: 7, note: "备注" };
  assert.deepEqual(parseCareDraft(formFromCare(memo)), memo);
  assert.deepEqual(parseCareDraft(formFromCare({ used: 0 })), { used: 0 });
  assert.deepEqual(parseCareDraft(formFromCare({ fee: null, replacementFees: [null, null, null] })), {});
});

test("a malformed optional amount or count is caught inside the memo editor", () => {
  for (const invalid of ["-1", "0.001", "1e4", "1.", "+1", "Infinity", "9999999999999999999"]) {
    assert.equal(parseCareDraft({ ...formFromCare(), fee: invalid }), null);
    assert.equal(parseCareDraft({ ...formFromCare(), used: invalid }), null);
  }
  assert.equal(parseCareDraft({ ...formFromCare(), expiresOn: "2027-02-29" }), null);
});
