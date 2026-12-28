import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, store, OffTankTreatmentControl;
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] }, esbuild: { jsx: "automatic" } });
  ({ OffTankTreatmentControl } = await server.ssrLoadModule("/src/app/components/OffTankTreatmentControl.tsx"));
  store = await server.ssrLoadModule("/src/app/store.ts");
});
after(async () => { await server?.close(); });

function render(fish, canUpdate = true) {
  const permissions = store.emptyPermissions();
  permissions.daily.update = canUpdate;
  const user = { username: "staff", role: "staff", account: { username: "staff", accessRole: "staff", accountEnabled: true, permissions } };
  const item = { id: "fish", subTankId: "t1", productId: "p1", status: "healthy", ...fish };
  const state = { ...store.initialState, user, stock: [item], tankGroups: [{ name: "缸组A", subTanks: [{ id: "t1", name: "1" }] }] };
  return renderToStaticMarkup(createElement(store.StoreContext.Provider, { value: { state } }, createElement(OffTankTreatmentControl, { item })));
}

test("available fish can enter a treatment bucket independently of health, feeding, or sale", () => {
  for (const status of ["healthy", "feeding", "sick"]) {
    assert.match(render({ status, sold: true }), />缸外治疗<\/button>/);
  }
  assert.equal(render({}, false), "");
  for (const fish of [{ lost: true }, { neverEnteredTank: true }, { tankTransfer: { status: "in_transit" } }]) assert.equal(render(fish), "");
});

test("a healthy fish stays in the bucket with the original tank and explicit return action visible", () => {
  const fish = { offTankTreatment: { id: "p", bucketNo: "A22", originSubTankId: "t1" } };
  const html = render(fish);
  for (const label of ["治疗桶 A22", "缸组A / 1", "回到缸内", "更换桶号"]) assert.ok(html.includes(label));
  const readOnly = render(fish, false);
  assert.match(readOnly, /治疗桶 A22/);
  assert.doesNotMatch(readOnly, /回到缸内|更换桶号/);
});
