import assert from "node:assert/strict";
import test from "node:test";

import { appendBioRecordsMutationSql } from "./bio-record-save-sql.mjs";

function buildUpdate(action) {
  const values = ["main", JSON.stringify({ id: "log-1" }), 9_999];
  const bindValue = (value) => {
    values.push(value);
    return `$${values.length}`;
  };
  const record = { id: "bio-1", stockItemId: "stock-1", date: "2026-08-28T10:00:00" };
  const records = appendBioRecordsMutationSql({
    action,
    recordIndex: 42,
    record,
    bindValue,
  });
  const sql = `SELECT $1, $2, $3, ${records}`;
  return { sql, values };
}

function assertEveryBindingIsUsed({ sql, values }) {
  const referenced = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  const unique = [...new Set(referenced)].sort((left, right) => left - right);
  assert.deepEqual(unique, Array.from({ length: values.length }, (_, index) => index + 1));
}

for (const action of ["create", "saveDetails", "updateTime", "delete"]) {
  test(`${action} bio-record SQL uses every contiguous placeholder`, () => {
    const update = buildUpdate(action);
    assertEveryBindingIsUsed(update);
    if (action === "create" || action === "saveDetails") {
      assert.equal(update.values.includes(42), false);
      assert.match(update.sql, /jsonb_build_array\(\$4::jsonb\)/);
    } else {
      assert.equal(update.values[3], 42);
      assert.match(update.sql, action === "delete" ? /"bioRecords" - \$4::int/ : /ARRAY\[\$4::int::text\], \$5::jsonb/);
      assert.doesNotMatch(update.sql, /jsonb_agg|jsonb_array_elements/);
    }
  });
}

test("an absent index cannot corrupt an unrelated history entry", () => {
  for (const recordIndex of [null, undefined, -1, "1", 1.5]) {
    assert.throws(() => appendBioRecordsMutationSql({ action: "delete", recordIndex, bindValue: () => assert.fail() }), /locked bio-record position/);
  }
});

test("bio-record SQL builder rejects unknown actions before binding values", () => {
  const values = [];
  assert.throws(() => appendBioRecordsMutationSql({
    action: "replace",
    bindValue: (value) => {
      values.push(value);
      return `$${values.length}`;
    },
  }), /Unsupported bio-record SQL action/);
  assert.deepEqual(values, []);
});
