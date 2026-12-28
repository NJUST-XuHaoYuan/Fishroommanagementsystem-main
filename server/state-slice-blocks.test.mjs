import assert from "node:assert/strict";
import test from "node:test";
import { createSliceManifests } from "./state-slice-blocks.mjs";
import { restoreSliceBlocks, sliceBaselineForRequest } from "../src/app/utils/stateSliceBlocks.ts";
const query = ["orders", "stock", "shipments"];
const view = { shipments: [], orders: [{ id: "1" }], stock: Array.from({ length: 710 }, (_, i) => ({ id: String(i), sold: false })) };
const baseline = (reply, data = reply.data) => ({ token: reply.blocks.token, data, owner: "u1", query: "q1" });

test("wire JSON reuses only redacted blocks, keeps escaped text intact and supports a subsequent delta", () => {
  const make = createSliceManifests();
  const redact = (k, v) => k === "pickingSlip" ? { location: "hidden" } : v;
  const rows = n => Array.from({ length: n }, (_, id) => ({ id, text: '鱼🐠\n"}],{"', pickingSlip: { secret: id } }));
  const initial = { ...view, orders: rows(390), settings: { pickingSlip: { secret: 93 } }, missing: null, omitted: undefined };
  const first = make("blocks-v1", "a", query, "").serialize(initial, "1", redact);
  assert.equal(first.includes("secret"), false);
  const original = JSON.parse(first);
  assert.deepEqual(original.data, JSON.parse(JSON.stringify(initial, redact)));
  const changed = { ...initial, orders: rows(391), stock: rows(256) };
  const update = make("blocks-v1." + original.blocks.token, "a", query, "").serialize(changed, "2", redact);
  assert.equal(update.includes("secret"), false);
  assert.deepEqual(restoreSliceBlocks(JSON.parse(update), baseline(original)), JSON.parse(JSON.stringify(changed, redact)));
});

test("missing, malformed and overlapping blocks request an authorized full reload", () => {
  const first = createSliceManifests()("blocks-v1", "login", query, "").encode(view, "1");
  const previous = baseline(first);
  const valid = { ...first.blocks, base: previous.token };
  const decode = fields => restoreSliceBlocks({ blocks: { ...valid, ...fields }, data: {} }, previous);
  assert.equal(restoreSliceBlocks({}, previous), null);
  for (const broken of [{ same: 2 }, { token: null }, { arrays: null }, { arrays: { stock: null } },
    { arrays: { stock: { length: 2, parts: [1] } } },
    { arrays: { stock: { length: 3, parts: [[1, [1]], [1, [2]]] } } }]) {
    assert.equal(decode(broken), null);
  }
});

test("authorized slices retain exact order, append, replace, truncate, and never modify the baseline", () => {
  const make = createSliceManifests();
  const initial = make("blocks-v1", "login", query, "").encode(view, "1");
  const previous = baseline(initial);
  const next = make("blocks-v1." + previous.token, "login", query, "");
  assert.deepEqual(restoreSliceBlocks(next.unchanged("1"), previous), view);
  assert.equal(next.unchanged("2"), null);
  assert.equal(sliceBaselineForRequest(previous, "u1", "q2"), null);
  assert.equal(sliceBaselineForRequest(previous, "u2", "q1"), null);
  for (const n of [0, 1, 128, 129, 256, 355, 588, 710, 900]) {
    const edited = { ...view, orders: [...view.orders, { id: "2" }],
      stock: Array.from({ length: n }, (_, i) => i === 15 ? { id: "15", sold: true } : view.stock[i] || { id: String(i) }) };
    const reply = next.encode(edited, "2");
    assert.deepEqual(restoreSliceBlocks(JSON.parse(JSON.stringify(reply)), previous), edited);
    assert.equal(restoreSliceBlocks(reply, null), null);
    assert.equal(restoreSliceBlocks(reply, { ...previous, token: "other" }), null);
    if (n === 710) assert.deepEqual(reply.blocks.arrays.stock.parts.map(([i]) => i), [0]);
  }
  assert.equal(previous.data.stock[15].sold, false);
  assert.equal(previous.data.stock.length, 710);
  assert.deepEqual(restoreSliceBlocks({ data: view }, null), view);
});

test("login, field set, lite mode, expiration and eviction never borrow another manifest", () => {
  let time = 0;
  const make = createSliceManifests({ limit: 1, now: () => time, ttl: 10 });
  assert.equal(make(undefined, "a", query, ""), null);
  assert.equal(make("blocks-v1.bad", "a", query, ""), null);
  const header = () => "blocks-v1." + make("blocks-v1", "a", query, "").encode(view, "1").blocks.token;
  for (const [name, keys, mode] of [["b", query, ""], ["a", ["stock"], ""], ["a", query, "species"]]) {
    const miss = make(header(), name, keys, mode);
    assert.equal(miss.unchanged("1"), null);
    assert.deepEqual(miss.encode(view, "2").data, view);
  }
  const first = header();
  const second = header();
  assert.equal(make(first, "a", query, "").unchanged("1"), null);
  time = 11;
  assert.equal(make(second, "a", query, "").unchanged("1"), null);
});

test("hash only post-redaction values and do not revive fields that are no longer returned", () => {
  const make = createSliceManifests();
  const filter = (k, v) => k === "secret" ? undefined : v;
  const first = make("blocks-v1", "a", query, "").encode({ orders: [{ id: 1, secret: 1 }], logs: [1] }, "1", filter);
  const old = baseline(JSON.parse(JSON.stringify(first, filter)));
  const reply = make("blocks-v1." + old.token, "a", query, "").encode({ orders: [{ id: 1, secret: 2 }] }, "2", filter);
  assert.deepEqual(reply.blocks.same, ["orders"]);
  assert.deepEqual(restoreSliceBlocks(reply, old), { orders: [{ id: 1 }] });
  assert.equal(restoreSliceBlocks({ blocks: { base: old.token, same: [], arrays: { orders: { length: 7, parts: [] } } } }, old), null);
});
