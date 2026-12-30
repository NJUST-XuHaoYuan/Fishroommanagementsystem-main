import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const customerId = "customer";
const account = { customerId, memberNo: "MF00001234", points: 0, storedValue: { enabled: true, balanceFen: 0 } };
const binding = { customerId, ownerId: "current", ownerName: "现任客服", isMine: false };
const response = { ok: true, bindings: [binding], miniProgramBound: true, accountSummary: account };
let server, ui, service;
before(async () => {
  server = await createServer({
    configFile: false,
    resolve: { alias: { "./ui/dialog": fileURLToPath(new URL("./test-support/inline-dialog.mjs", import.meta.url)) } },
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
    esbuild: { jsx: "automatic" },
    // SSR never runs effects. Supply a completed lookup for the dialog only.
    plugins: [{
      name: "customer-detail-lookup", enforce: "pre",
      resolveId(id) { if (id === "./OrderCustomerService") return "\0lookup"; },
      load(id) {
        if (id === "\0lookup") return `
          import { readOrderCustomerLookup } from "/src/app/components/OrderCustomerService.tsx";
          export const useOrderCustomerService = (id, scope, options) =>
            readOrderCustomerLookup(${JSON.stringify(response)}, id, options.include === "account");`;
      },
    }],
  });
  service = await server.ssrLoadModule("/src/app/components/OrderCustomerService.tsx");
  ui = await server.ssrLoadModule("/src/app/components/OrderCustomerDetail.tsx");
});
after(async () => server?.close());

const render = (component, props) => renderToStaticMarkup(createElement(component, props)).replace(/<[^>]+>/g, "");
const lookup = overrides => service.readOrderCustomerLookup({ ...response, ...overrides }, customerId, true);
const strip = overrides => render(ui.CustomerAccountStrip, { service: lookup(overrides) });

test("a linked member can have zero points and an enabled stored-value account at zero", () => {
  const text = strip({ bindings: [] });
  assert.match(text, /已绑定.*MF00001234.*0 分/);
  assert.match(text, /已开通.*¥0\.00/);
  assert.doesNotMatch(text, /未开通|无查看权限/);
});

test("customer wallet total and count are independent of stored funds and absent data cannot masquerade as zero", () => {
  const view = vouchers => strip({ accountSummary: { ...account, vouchers } });
  assert.match(view({ count: 3, total: 1138 }), /可用抵扣券3 张 · ¥1,138/);
  assert.match(view({ count: 0, total: 0 }), /可用抵扣券0 张/);
  assert.doesNotMatch(view(undefined), /可用抵扣券/);
  for (const value of [null, { count: 3 }, { count: 1.5, total: 50 }, { count: -1, total: 0 }]) assert.throws(() => view(value));
});

test("unlinked and unopened differ from fields withheld by permissions", () => {
  const unlinked = strip({ miniProgramBound: false, accountSummary: {
    customerId, memberNo: null, points: null, storedValue: { enabled: false, balanceFen: null },
  } });
  assert.match(unlinked, /未绑定.*未开通/);
  assert.doesNotMatch(unlinked, /无查看权限|0 分|¥/);
  const limited = strip({ accountSummary: { customerId, memberNo: account.memberNo } });
  assert.match(limited, /已绑定.*MF00001234/);
  assert.equal(limited.match(/无查看权限/g)?.length, 2);
  assert.doesNotMatch(limited, /未开通|0 分|¥/);
});

test("account lookup fails closed for a mismatched customer or inconsistent values, without changing order creation", () => {
  for (const accountSummary of [undefined, { ...account, customerId: "other" }, { ...account, points: "0" },
    { ...account, memberNo: "bad" }, { ...account, storedValue: { enabled: true, balanceFen: null } }]) {
    assert.throws(() => lookup({ accountSummary }));
  }
  assert.throws(() => lookup({ miniProgramBound: false }));
  assert.equal(service.readOrderCustomerLookup(response, customerId).accountSummary, undefined);
});

test("order owner uses the recorded name or personnel ID, never the current service assignment", () => {
  const people = [{ id: "former", name: "历史负责人" }];
  assert.equal(ui.orderOwnerName({ contactPerson: " 原记录 ", contactPersonnelId: "former" }, people), "原记录");
  assert.equal(ui.orderOwnerName({ contactPerson: " ", contactPersonnelId: "former" }, people), "历史负责人");
  assert.equal(ui.orderOwnerName({}, people), "未登记");
});

test("customer header shows current service while history lists original owners, with totals across pages for this customer only", () => {
  const orders = Array.from({ length: 6 }, (_, i) => ({
    id: String(i), orderNo: "SO-" + i, customerId, date: "2026-12-0" + (i + 1),
    contactPerson: "原负责人", status: i ? "completed" : "pending", amount: 200,
  }));
  orders.push({ ...orders[0], customerId: "other", orderNo: "SO-other", date: "2026-12-31", amount: 900 });
  const text = render(ui.OrderCustomerDetail, {
    customer: { id: customerId, name: "顾客" }, orders,
    amountDue: order => order.amount, renderStatus: order => order.status,
  });
  assert.match(text, /当前专属客服现任客服.*MF00001234/);
  assert.match(text, /历史订单 6 单.*未完成 1.*已完成 5.*¥1,200\.00/);
  assert.match(text, /SO-5.*原负责人.*SO-4.*SO-3.*SO-2.*SO-1.*1 \/ 2.*下一页/);
  assert.doesNotMatch(text, /SO-other|SO-0|SO-5.*现任客服/);
});
