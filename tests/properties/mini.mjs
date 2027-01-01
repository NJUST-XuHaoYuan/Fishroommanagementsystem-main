import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { property } from "./check.mjs";
import { publicCatalogStockWithArrivalDates } from "../../server/public-catalog-arrivals.mjs";

// Load the checked-in mini program, stubbing only the WeChat host boundary.
// Do not substitute the browser app or require a real customer session.
const root = new URL("../../wechat-miniprogram/utils/", import.meta.url);
const origin = "https://example.test";
function load(name, imports) {
  const module = {};
  runInNewContext(readFileSync(new URL(name + ".js", root), "utf8"), {
    module, require(id) {
      assert(Object.hasOwn(imports, id), "未模拟的小程序依赖 " + id);
      return imports[id];
    },
  }, { filename: name + ".js" });
  return module.exports;
}

const { buildViewModel, groupSpecimens } = load("catalog", { "./api": { getApiBaseUrl: () => origin } });
const species = [{ id: "sp", name: "鱼", category: "刺尾鱼科", imageUrl: "/species.jpg" }];
const products = [{ id: "p", name: "鱼", speciesId: "sp", imageUrl: "/product.jpg", defaultPrice: 100 }];
const fish = { id: "one", productId: "p", batchId: "b", siteId: "nanjing", notes: "" };

property("W01", "小程序实拍图、视频封面和默认图按个体回退，旧缓存私密内容不透出，切场地不丢展示日期",
  ({ int, pick, bool }) => ({
    photo: bool(), preview: bool(), poster: bool(), index: int(1, 27), filter: pick(["all", "nanjing", "jiangyin"]),
  }), ({ photo, preview, poster, index, filter }) => {
    const publicArrivalDate = "2026-11-" + String(index).padStart(2, "0");
    const secret = "内部编号" + index;
    const batch = { id: "b", arrivalDate: "2026-07-01", publicArrivalDate };
    const stock = publicCatalogStockWithArrivalDates([
      { ...fish, notes: "养护缸位：" + secret, tankGroupName: secret, operator: secret, basePrice: 99.97 },
      { ...fish, id: "two", siteId: "jiangyin" },
    ], [batch], products);
    const bioRecords = [
      { id: "new", stockItemId: fish.id, date: "2026-12-02", operator: secret, text: secret + "操作",
        videoPreviews: poster ? ["", "/preview.mp4"] : [], videoPosters: poster ? ["/wrong.jpg", "/poster.jpg"] : [] },
      { id: "old", stockItemId: fish.id, date: "2026-12-01", photos: photo ? ["", "/raw.jpg"] : [],
        photoPreviews: preview ? ["/wrong.jpg", "/small.jpg"] : [] },
    ];
    const source = { stock, species, products, bioRecords };
    const view = buildViewModel(source);
    assert(!JSON.stringify(view).includes(secret));
    assert.equal(view.totalSpecimens, 2);
    const target = view.specimens.find(row => row.id === fish.id);
    const card = photo ? (preview ? "/small.jpg" : "/raw.jpg") : poster ? "/poster.jpg" : "/product.jpg";
    assert.equal(target.image, origin + card);
    assert.equal(target.originalImage, origin + (photo ? "/raw.jpg" : card));
    assert.equal(target.price, 99.97);
    assert.equal(target.hasMaintenanceMedia, photo || poster);
    assert.equal(view.specimens.find(row => row.id === "two").image, origin + "/product.jpg");
    const scoped = buildViewModel(view.catalog, filter);
    assert.equal(scoped.totalSpecimens, filter === "all" ? 2 : 1);
    for (const row of scoped.specimens) {
      if (filter !== "all") assert.equal(row.siteId, filter);
      assert.equal(row.inDate, publicArrivalDate);
    }
  }, Array.from({ length: 8 }, (_, mask) => ({ photo: Boolean(mask & 1), preview: Boolean(mask & 2),
    poster: Boolean(mask & 4), index: 1, filter: "all" })));

property("W02", "小程序同图不等于同鱼，缺完整历史标识、备注未确认、不同价格或单独编号须分列",
  ({ int, pick, array }) => array(int(1, 20), () => pick(["regular", "regular", "code", "notes", "legacy", "missing", "price"])),
  kinds => {
    const stock = kinds.map((key, i) => ({
      ...fish, id: "fish-" + i, specimenGroupKey: key === "legacy" ? "" : "history",
      code: key === "code" ? "unique" + i : "", notes: key === "notes" ? "个体信息" : key === "missing" ? undefined : "",
      basePrice: key === "price" ? 99 : 100,
    }));
    const { specimens } = buildViewModel({ stock, species, products });
    const groups = groupSpecimens(specimens);
    const expected = kinds.filter(k => !["regular", "price"].includes(k)).length +
      Number(kinds.includes("regular")) + Number(kinds.includes("price"));
    assert.equal(groups.length, expected);
    const ids = new Set();
    for (const group of groups) {
      assert.equal(group.quantity, group.members.length);
      for (const member of group.members) {
        const kind = kinds[stock.findIndex(s => s.id === member.id)];
        if (!["regular", "price"].includes(kind)) assert.equal(group.quantity, 1);
        assert.equal(group.price, kind === "price" ? 99 : 100);
        assert(!ids.has(member.id));
        ids.add(member.id);
      }
    }
    assert.deepEqual(ids, new Set(stock.map(f => f.id)));
  }, [["regular", "regular", "price", "missing", "legacy", "code", "notes"]]);

let activeRequest;
const { refreshServiceContact, clearServiceContact } = load("service-contact", {
  "./customer-auth": { currentServiceWechat: () => activeRequest },
  "./config": { serviceWechatId: "public-contact" },
});

property("W03", "切换会员、退出和慢响应不串专属客服，当前账号无可用微信号才显示公共号",
  ({ int, array, pick, bool }) => ({
    order: array(int(2, 12), () => int(0, 10000)), last: pick(["active", "empty", "failed", "guest"]), leave: bool(),
  }), async ({ order, last, leave }) => {
    const page = { data: {}, setData(patch) { Object.assign(this.data, patch); } };
    const requests = [];
    for (const [i, rank] of order.entries()) {
      const pending = Promise.withResolvers();
      activeRequest = pending.promise;
      const task = refreshServiceContact(page);
      assert.equal(page.data.serviceWechatId, "");
      requests.push({ ...pending, i, rank, task });
    }
    if (last === "guest") { activeRequest = null; await refreshServiceContact(page); }
    if (leave) clearServiceContact(page);
    const finalIndex = order.length - 1;
    for (const { resolve, reject, i, task } of requests.sort((a, b) => a.rank - b.rank)) {
      if (i === finalIndex && last === "failed") reject(new Error("unavailable"));
      else resolve({ serviceWechatId: i === finalIndex && last === "empty" ? "" : "contact-" + i, serviceName: "员工" + i });
      await task;
      if (i !== finalIndex) assert.notEqual(page.data.serviceWechatId, "contact-" + i);
    }
    const personal = !leave && last === "active";
    assert.equal(page.data.personalService, personal);
    assert.equal(page.data.serviceWechatId, leave ? "" : personal ? "contact-" + finalIndex : "public-contact");
    if (leave || ["guest", "failed"].includes(last)) assert.equal(page.data.serviceName, "");
    else assert.equal(page.data.serviceName, "员工" + finalIndex);
    activeRequest = null;
  }, [{ order: [2, 1, 0], last: "active", leave: false }, { order: [1, 2], last: "guest", leave: true }]);
