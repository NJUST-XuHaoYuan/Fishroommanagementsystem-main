import test from "node:test";
import assert from "node:assert/strict";
import { renderPickingSlipPdf } from "./shipment-picking-pdf.mjs";
import { newTransferSlipNo, transferIssueScope, transferPdfEntry, photoIdValid } from "./stock-transfer-slips.mjs";

test("destination, source and photo rules are derived from actual site IDs", () => {
  const sites = [{id:"a",name:"甲"},{id:"b",name:"乙"},{id:"c",name:"丙"}];
  const photos = ["tphoto_" + "0".repeat(32),"tphoto_" + "1".repeat(32)];
  const issue = (from,plannedSiteId,transferPhotoIds=[]) => transferIssueScope(sites,{plannedSiteId,transferPhotoIds},from);
  assert.equal(issue(["a"],"a").crossSite,false);
  assert.deepEqual(issue(["a","b"],"b",photos),{crossSite:true,destination:{plannedSiteId:"b",plannedSiteName:"乙"}});
  assert.throws(() => issue(["a","b"],"c",photos),/分开签发/);
  assert.throws(() => issue(["a"],"c"),/至少上传/);
  assert.throws(() => issue(["a"],"a",photos),/同场地/);
  assert.throws(() => issue(["a"],""),/目的场地/);
  assert.throws(() => issue(["a"],"d",photos),/目的场地/);
  assert.equal(photoIdValid("../"+photos[0]),false);
  assert.equal(photoIdValid(photos[0]+".jpg"),false);
});

function handover(changes) {
  const items = changes.map((item,i) => ({
    stockItemId:"stock-private-"+i, transferId:"move-"+i, productId:"f", productName:"火焰仙",
    fromSiteId:"nanjing", fromSiteName:"南京", fromSubTankId:"1", fromTankName:"A / 主缸",
    size:"5–6 cm", origin:"印尼", code:"", status:"in_transit", ...item,
  }));
  return { slipNo:newTransferSlipNo("2026-12-31"), issuedBy:"示例员工", issuedAt:new Date("2026-12-31T02:00:00Z"),
    total:items.length, items, fromSiteNames:["南京"], plannedSiteName:"江阴", notes:"分箱交接",
    received:items.filter(i => i.status==="received" && !i.returned).length,
    returned:items.filter(i => i.returned).length, dispatched:items.filter(i => i.status==="dispatched").length,
    photoCount:3, photos:[{id:"private-file"}] };
}

test("PDF grouping keeps source tanks, codes and handover outcomes separate without customer or photo data", () => {
  const slip = handover([{}, {}, {code:"10"}, {code:"11"}, {fromSubTankId:"2",fromTankName:"B / 主缸"},
    {status:"received",siteName:"江阴",tankName:"C"}, {status:"received",returned:true,siteName:"南京",tankName:"A"},
    {status:"dispatched",siteName:"江阴"}]);
  const {rows,transferInfo} = transferPdfEntry(slip);
  assert.deepEqual(rows.map(row => row.quantity), [2,1,1,1,1,1,1]);
  assert.deepEqual(rows.filter(row => row.fishCode).map(r => r.fishCode),["10","11"]);
  assert.match(rows[4].location,/已签收/);
  assert.match(rows[5].location,/退回原缸/);
  assert.match(rows[6].location,/在途直发/);
  assert.deepEqual([transferInfo.total,transferInfo.received,transferInfo.returned,transferInfo.dispatched],[8,1,1,1]);
  assert.doesNotMatch(JSON.stringify({rows,transferInfo}),/stock-private-|private-file/);
});

test("large transfer renders paginated A4 text with a font, without images or web links",async () => {
  const slip = handover(Array.from({length:54},(_,i)=>({code:String(i+1)})));
  const bytes=await renderPickingSlipPdf(transferPdfEntry(slip));
  const pdf=bytes.toString("latin1");
  assert.match(pdf,/^%PDF-/);
  assert.ok([...pdf.matchAll(/\/Type\s*\/Page\b/g)].length > 1);
  assert.match(pdf,/\/FontFile3\b/);
  assert.doesNotMatch(pdf,/\/Subtype\s*\/Image\b|\/URI\b|\/Annots\b|private-file|stock-private-/);
});
