import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareImageSources } from "../../deploy/prepare-image-sources.mjs";
import { property } from "./check.mjs";
import { verifyBuildReports } from "../../scripts/property-report.mjs";
import { orderMutationResponse } from "../../server/order-mutation-delta.mjs";
import { mergeOrderDelta, rememberOrderVersion, protectOrderReply } from "../../src/app/utils/orderMutationDelta.ts";
import { ShipmentResultUnknown, assertShipmentReceipt } from "../../src/app/utils/shipmentRequest.ts";
import { notificationRestoreTarget } from "../../src/app/utils/notificationReadingPosition.ts";
import { joinInFlight } from "../../server/public-catalog-read.mjs";
import { cosObjectDelivery, normalizeSingleByteRange } from "../../server/media-range.mjs";

property("U01", "读完站内信保留可见锚点，未读行消失找邻行，刷新不强制回顶",
  ({ int, array, bool }) => ({
    before: int(1, 8000), after: int(0, 8000), rows: array(int(1, 8), () => [int(-40, 850), int(-40, 850), bool()]),
  }), ({ before, after, rows }) => {
    const anchors = rows.map(([offset], i) => ({ id: "row" + i, offset }));
    const surviving = rows.flatMap(([, offset, keep], i) => keep ? [{ id: anchors[i].id, offset }] : []);
    const result = notificationRestoreTarget({ scrollTop: before, anchors }, [...surviving].reverse(), after);
    if (!surviving.length) {
      assert.equal(result.scrollTop, before);
      return;
    }
    assert.equal(result.anchorId, surviving[0].id);
    const priorOffset = anchors[rows.findIndex(row => row[2])].offset;
    const restoredOffset = surviving[0].offset + after - result.scrollTop;
    if (result.scrollTop > 0) assert.equal(restoredOffset, priorOffset);
    else assert(restoredOffset <= priorOffset && result.scrollTop === 0);
  }, [{ before: 500, after: 480, rows: [[0, 0, false], [60, 20, true]] }]);

const fields = ["orders", "stock", "shipments"];
property("U02", "订单保存增量与完整刷新等价，只传变化行，重复编号回退，旧版本不能覆盖新版本",
  ({ int, pick, array }) => ({
    edits: fields.map(() => array(int(1, 25), () => pick(["keep", "remove", "change", "add"]))),
    base: int(1, 50000),
  }), ({ edits, base }) => {
    const before = {}, after = {};
    for (const [i, field] of fields.entries()) {
      before[field] = [];
      after[field] = [];
      edits[i].forEach((edit, j) => {
        const row = { id: field + j, n: 0, state: { comment: edit === "keep" ? "UNTOUCHED" : "" } };
        if (edit !== "add") before[field].push(row);
        if (edit !== "remove") after[field].push({ ...row, n: edit === "change" ? 1 : 0 });
      });
    }
    const v = String(base);
    const snapshot = structuredClone(before);
    const reply = orderMutationResponse(v, v, String(base + 1), () => before, after, after, true);
    const delta = JSON.parse(JSON.stringify(reply)).orderDelta;
    assert(delta);
    assert(!JSON.stringify(reply).includes("UNTOUCHED"));
    for (const [i, field] of fields.entries()) {
      assert(!Object.hasOwn(reply, field));
      assert.equal(delta[field].updates.length, edits[i].filter(e => e === "change" || e === "add").length);
      assert.equal(delta[field].removed.length, edits[i].filter(e => e === "remove").length);
    }
    rememberOrderVersion(before, v);
    const patched = mergeOrderDelta(before, delta);
    assert.deepEqual(patched, after);
    assert.deepEqual(before, snapshot);
    rememberOrderVersion(patched, String(base + 1));
    assert.equal(mergeOrderDelta(patched, delta), null);
    const ambiguous = { ...before, stock: [{ id: "f" }, { id: "f" }] };
    assert.equal(orderMutationResponse(v, v, String(base + 1), () => ambiguous, after, after), after);
  });

property("U03", "较迟收到的旧回执仅补齐缺失数据，不能把已退款订单改回旧状态", ({ int }) => ({
  version: int(1, 500000), amount: int(1, 250000),
}), ({ version, amount }) => {
  const start = { stock: [{ id: "fish" }], orders: [{ id: "o", price: amount / 100 }], shipments: [] };
  const sent = { stock: [], orders: [{ ...start.orders[0], sent: true }], shipments: [{ id: "s", orderId: "o" }] };
  const prior = orderMutationResponse(String(version), String(version), String(version + 1), () => start, sent, sent);
  const later = { orderReplyVersion: String(version + 2), orders: [{ ...sent.orders[0], refund: amount / 100 }] };
  const paid = protectOrderReply(start, { ...start, orders: later.orders }, later);
  const end = protectOrderReply(paid, mergeOrderDelta(paid, prior.orderDelta), prior);
  assert.deepEqual(end, { ...sent, orders: later.orders });
});

property("U04", "出库回执核对全部鱼，缺失、重复、错单、错金额都标记结果未知，提示核对后再操作",
  ({ int }) => ({ count: int(1, 95), cents: int(1, 100000) }), ({ count, cents }) => {
    const selectedItemIds = Array.from({ length: count }, (_, i) => "f" + i);
    const row = { id: "batch", orderId: "order", status: "outbound", itemStockIds: [...selectedItemIds].reverse() };
    const check = saved => assertShipmentReceipt("shipments/outbound", { selectedItemIds, orderId: row.orderId }, saved);
    check(row);
    for (const saved of [null, {}, { ...row, orderId: "other" }, { ...row, status: "cancelled" },
      { ...row, itemStockIds: selectedItemIds.slice(1) },
      { ...row, itemStockIds: [...selectedItemIds.slice(0, -1), count > 1 ? "f0" : "other"] }]) {
      assert.throws(() => check(saved), ShipmentResultUnknown);
    }
    const fee = cost => assertShipmentReceipt("shipments/actual-shipping-fee",
      { shipmentId: row.id, actualShippingFee: cents / 100 }, { ...row, actualShippingFee: cost / 100 });
    fee(cents);
    assert.throws(() => fee(cents + 1), /勿重复提交/);
  }, [{ count: 54, cents: 3 }, { count: 1, cents: 5800 }]);

property("U05", "小程序相同目录请求合并，不同版本互相隔离，成功和失败均可重新读取",
  ({ int, array, bool }) => ({ reads: array(int(2, 30), () => int(1, 4)), fail: bool() }), async ({ reads, fail }) => {
    const read = joinInFlight();
    const loads = [];
    const attempt = key => read(key, async () => {
      loads.push(key);
      if (fail && key % 2) throw new Error("catalog unavailable");
      return key;
    });
    const results = await Promise.allSettled(reads.map(attempt));
    const distinct = [...new Set(reads)];
    assert.deepEqual(loads, distinct);
    for (const [i, result] of results.entries()) {
      if (fail && reads[i] % 2) assert.equal(result.status, "rejected");
      else assert.deepEqual(result, { status: "fulfilled", value: reads[i] });
    }
    for (const k of distinct) assert.equal(await read(k, () => k + 10), k + 10);
  }, [{ reads: [1, 2, 1, 3, 2, 1], fail: true }]);

property("U06", "视频分段预览保留实际字节范围，拒绝逆序和多段，完整文件不伪报分段",
  ({ int }) => ({ start: int(0, 75000000), size: int(1, 1000000), tail: int(0, 4000000) }),
  ({ start, size, tail }) => {
    const end = start + size - 1;
    const range = "bytes=" + start + "-" + end;
    const content = "bytes " + start + "-" + end + "/" + (end + tail + 1);
    assert.equal(normalizeSingleByteRange(" BYTES=" + start + "-" + end).value, range);
    for (const invalid of ["bytes=" + (end + 1) + "-" + start, range + ",0-1"])
      assert.equal(normalizeSingleByteRange(invalid).valid, false);
    const response = cosObjectDelivery({ range, bodyLength: size, upstreamStatusCode: 206,
      upstreamHeaders: { "CONTENT-range": content } });
    assert.equal(response.statusCode, 206);
    assert.equal(response.headers["Content-Range"], content);
    assert.equal(response.headers["Content-Length"], String(size));
    assert.equal(cosObjectDelivery({ bodyLength: end + tail + 1, range, upstreamStatusCode: 200 }).statusCode, 200);
  });

property("U07", "打包和目标环境必须分别通过同版本的完整属性测试，部分执行、换包或错用环境均阻断",
  ({ int, pick }) => [int(72, 500), int(199, 2000), pick(["cloud-test", "production"])],
  ([properties, fixed, target]) => {
    const revision = "a".repeat(40);
    const tests = properties + 5;
    const source = {
      revision, target: "source", checkedAt: "2027-01-01T00:00:00.000Z", status: "passed", seed: 20270101,
      properties, fixed, generated: properties * 100, tests, pass: tests, fail: 0, skipped: 0, cancelled: 0, todo: 0,
    };
    const manifest = { releaseRevision: revision, propertyTests: source };
    const check = { ...source, target, checkedAt: "2027-01-01T00:01:00.000Z" };
    verifyBuildReports(manifest, check, revision, target);
    assert.throws(() => verifyBuildReports(manifest, check, "b".repeat(40), target));
    assert.throws(() => verifyBuildReports(manifest, check, revision, target === "production" ? "cloud-test" : "production"));
    assert.throws(() => verifyBuildReports(manifest, source, revision, target));
    assert.throws(() => verifyBuildReports(manifest, { ...check, checkedAt: "2026-12-31T23:59:00Z" }, revision, target));
    for (const patch of [
      { status: "failed" }, { revision: "b".repeat(40) }, { generated: properties * 100 - 1 },
      { fixed: fixed + 1 }, { tests: tests - 1, pass: tests - 1 }, { seed: 0 },
      { pass: tests - 1 }, { fail: 1 }, { skipped: 1 }, { cancelled: 1 }, { todo: 1 },
    ]) {
      assert.throws(() => verifyBuildReports(manifest, { ...check, ...patch }, revision, target));
      assert.throws(() => verifyBuildReports({ ...manifest, propertyTests: { ...source, ...patch } }, check, revision, target));
    }
  }, [[72, 199, "cloud-test"], [73, 200, "production"]]);

property("U08", "严格解包权限下普通用户可读取镜像内源码与初始化文件，不能写入或越过链接改动外部文件",
  ({ int }) => int(0, 0o077), mask => {
    const root = mkdtempSync(join(tmpdir(), "fishroom-image-mode-"));
    try {
      const service = join(root, "service");
      const nested = join(service, "skills");
      const source = join(nested, "sample.mjs");
      const sql = join(root, "init.sql");
      const other = join(root, "outside");
      mkdirSync(nested, { recursive: true });
      for (const path of [service, nested]) chmodSync(path, 0o777 & ~mask);
      for (const path of [source, sql, other]) {
        writeFileSync(path, "fixture");
        chmodSync(path, 0o666 & ~mask);
      }
      prepareImageSources(service);
      prepareImageSources(sql);
      const mode = path => statSync(path).mode & 0o777;
      for (const path of [service, nested]) assert.equal(mode(path), 0o755);
      for (const path of [source, sql]) {
        assert.equal(mode(path), 0o644);
        assert.equal(readFileSync(path, "utf8"), "fixture");
      }
      symlinkSync(other, join(service, "link"));
      assert.throws(() => prepareImageSources(service), /普通文件/);
      assert.equal(mode(other), 0o666 & ~mask);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, [0o077, 0o022, 0]);
