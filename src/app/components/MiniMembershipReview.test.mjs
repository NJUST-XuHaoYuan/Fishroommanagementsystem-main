import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, detail, picker, review, store;
before(async () => {
  server = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" },
  });
  detail = await server.ssrLoadModule("/src/app/components/MembershipApplicationDetail.tsx");
  picker = await server.ssrLoadModule("/src/app/components/MembershipCustomerPicker.tsx");
  review = await server.ssrLoadModule("/src/app/components/MiniMembershipReview.tsx");
  store = await server.ssrLoadModule("/src/app/store.ts");
});
after(async () => server?.close());

const customers = [
  { id: "same", name: "小鱼", phone: "13900000000", wechat: "other" },
  { id: "a", name: "老客户甲", phone: "13800000000", wechat: "a_other" },
  { id: "b", name: "老客户乙", phone: "13800000000", wechat: "xiaoyu_demo" },
];
const matches = [
  { customerId: "b", fields: ["phone", "wechat", "address"], bound: false },
  { customerId: "a", fields: ["phone"], bound: true },
];
const item = {
  id: "applicant", reference: "1234567890ABCDEF", name: "小鱼",
  phone: "13800000000", wechat: "xiaoyu_demo", address: "南京市示例路 18 号", matches,
};
const renderDetail = (overrides) => renderToStaticMarkup(createElement(detail.MembershipApplicationDetail, {
  application: detail.readApplicationDetail([{ ...item, ...overrides }], item),
}));
const renderPicker = (options) => renderToStaticMarkup(createElement(picker.MembershipCustomerPicker, {
  customers, nickname: item.name, recommendations: matches, selectedId: "", query: "", ...options,
}));

test("staff and finance accounts both need order creation permission for membership links, administrators retain access", () => {
  function render(role, create) {
    const user = { username: "demo", role, account: {
      username: "demo", accessRole: role, accountEnabled: true, permissions: { orders: { create } },
    } };
    return renderToStaticMarkup(createElement(store.StoreContext.Provider, { value: { state: { user } } },
      createElement(review.MiniMembershipReview, { customers })));
  }
  assert.equal(render("staff", false), "");
  assert.equal(render("finance", false), "");
  for (const markup of [render("admin", false), render("staff", true), render("finance", true)]) {
    assert.match(markup, /小程序会员关联/);
    assert.doesNotMatch(markup, /小鱼|13800000000|xiaoyu_demo/);
  }
});

test("review requires exactly one detail for the selected applicant and current reference", () => {
  assert.equal(detail.readApplicationDetail([item], item), item);
  for (const rows of [null, [], [item, item], [{ ...item, reference: "FEDCBA0987654321" }], [{ ...item, id: "other" }]]) {
    assert.throws(() => detail.readApplicationDetail(rows, item), /已处理或有变化/);
  }
  for (const bad of [
    { matches: null }, { phone: 13800000000 }, { wechat: undefined }, { address: {} },
    { matches: [null] }, { matches: [matches[0], matches[0]] },
    { matches: [{ ...matches[0], bound: "false" }] }, { matches: [{ ...matches[0], fields: ["name", "address"] }] },
    { matches: [{ ...matches[0], fields: ["wechat", "notes"] }] },
  ]) assert.throws(() => detail.readApplicationDetail([{ ...item, ...bad }], item), /不完整/);
});

test("detail distinguishes conflicting contacts, multiple matches, no match and older applications", () => {
  const markup = renderDetail();
  for (const value of [item.name, item.reference, item.phone, item.wechat, item.address]) assert.ok(markup.includes(value));
  assert.match(markup, /多份档案匹配/);
  assert.doesNotMatch(markup, /分别匹配/);
  assert.match(renderDetail({ matches: [{ ...matches[0], fields: ["wechat"] }, matches[1]] }), /分别匹配不同档案/);
  assert.match(renderDetail({ matches: [] }), /均未匹配/);
  const legacy = renderDetail({ matches: [], wechat: "", address: "", phone: "" });
  assert.match(legacy, /旧版申请/);
  assert.doesNotMatch(legacy, /均未匹配|xiaoyu_demo|13800000000/);
});

test("ranked visible recommendations explain matches without preselection or duplicate nickname hints", () => {
  const markup = renderPicker({ recommendations: [...matches, { ...matches[0], customerId: "not-visible" }] });
  assert.match(markup, /推荐匹配 · 2 份档案/);
  assert.match(markup, /老客户乙.*手机号、微信号、收货地址一致.*老客户甲.*手机号一致/s);
  assert.match(markup, /部分匹配档案不在当前客户列表/);
  assert.doesNotMatch(markup, /not-visible|小鱼|已选客户|关联并开通/);
  const bound = markup.split("<li ").at(-1);
  assert.match(bound, /<button[^>]*disabled="".*老客户甲.*已关联/s);
  assert.match(bound, /档案 a 详情/);
  const selected = renderPicker({ selectedId: "b" });
  assert.match(selected, /已选客户档案.*老客户乙.*手机号、微信号、收货地址一致.*更换客户/s);
  assert.doesNotMatch(selected, /老客户甲/);
});

test("manual searches keep bound matches disabled and distinguish nickname-only results", () => {
  const manual = renderPicker({ query: "a_other" });
  assert.match(manual, /找到 1 个档案/);
  assert.match(manual, /<button[^>]*disabled="".*老客户甲.*已关联/s);
  assert.doesNotMatch(manual, /老客户乙|推荐匹配/);
  const sameName = renderPicker({ recommendations: [] });
  assert.match(sameName, /仅昵称相同/);
  assert.doesNotMatch(sameName, /推荐匹配/);
  const relink = renderPicker({ recommendations: undefined, nickname: "", query: "138", excludedId: "a" });
  assert.match(relink, /老客户乙/);
  assert.doesNotMatch(relink, /老客户甲|推荐匹配|已关联/);
});

test("customer list finds an exact member number before matching a phone, retaining existing searches", async () => {
  const { customerSearchRank } = await server.ssrLoadModule("/src/app/components/CustomersView.tsx");
  const row = { id: "archive", name: "客户甲", wechat: "Demo" };
  const no = "MF10002345";
  for (const query of [no, "mf10002345", " 10002345 "]) {
    assert.equal(customerSearchRank(row, query, "", no), 0);
  }
  assert.ok(customerSearchRank({ ...row, phone: "13810002345" }, "10002345", "") > 0);
  assert.equal(customerSearchRank(row, "2345", "", no), 1);
  assert.equal(customerSearchRank(row, no, ""), Infinity);
  assert.equal(customerSearchRank(row, no, "", "MF10002346"), Infinity);
  assert.equal(customerSearchRank(row, "客服乙", "客服乙"), 1);
  assert.equal(customerSearchRank(row, "demo", ""), 1);
  assert.equal(customerSearchRank(row, "客户甲", ""), 1);
  assert.equal("memberNo" in row, false);
});

test("assigned numbers appear in linked member details independently of the archive ID", async () => {
  const { MemberNumber } = await server.ssrLoadModule("/src/app/components/MemberNumber.tsx");
  const { ApprovalCustomerContent } = await server.ssrLoadModule("/src/app/components/NewCustomerLinkedDetailDialog.tsx");
  const render = (memberNo, membershipReview) => renderToStaticMarkup(createElement(ApprovalCustomerContent, {
    customer: { id: "archive-1", name: "甲", memberNo }, membershipReview, orders: [],
  }));
  const linked = render("MF10002345", true);
  assert.match(linked, /会员编号.*MF10002345/);
  assert.match(linked, /档案编号.*archive-1/);
  assert.doesNotMatch(render("MF10002345", false), /会员编号|MF10002345/);
  assert.match(renderToStaticMarkup(createElement(MemberNumber, { value: "MF10002345" })), /会员编号.*MF10002345/);
  for (const value of [undefined, null, "", "archive-1", "MF1234", "A4DF42E5283743FD"]) {
    assert.doesNotMatch(render(value, true), /会员编号/);
    assert.equal(renderToStaticMarkup(createElement(MemberNumber, { value })), "");
  }
});
