import assert from "node:assert/strict";
import test from "node:test";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { transferRoster, transferTestImage } from "./test-support/transfer-photo-fixture.mjs";

const root = "/api/stock/transfer-slips", save = "/api/maintenance/save";
function expect(r, status = 200) { assert.equal(r.status,status,JSON.stringify(r.body)?.slice(0,380)); return r.body; }

for (const records of [true,false]) test(`real PostgreSQL (${records ? "detached" : "inline"}): cross-site handover, private photos, receipt, direct dispatch and rollback`, {
  skip: !process.env.FISHROOM_TEST_REAL_POSTGRES, timeout: 120_000,
}, async t => {
  const app = await startRosterFixture(t, transferRoster, undefined, { records });
  const { pool, request, base } = app;
  const [admin,sender,viewer,,receiver,third] = await Promise.all([0,1,2,3,4,5].map(i => app.login(i)));
  const call = (path, token, data) => fetch(base + path, { method:data ? "POST" : "GET",
    headers:{ ...(token && { Authorization:"Bearer " + token }), ...(data && { "Content-Type":"image/png" }) }, body:data });
  const upload = async (n,token = sender) => {
    const result = await call(root + "/photos",token,transferTestImage(n));
    const body = await result.json();
    assert.equal(result.status,200,JSON.stringify(body));
    assert.match(body.id,/^tphoto_[0-9a-f]{32}$/);
    return body.id;
  };
  let seq = 0;
  const stock = async () => (await pool.query("SELECT data->'stock' AS items FROM app_state WHERE id='main'")).rows[0].items;
  const fish = async id => (await stock()).find(f => f.id === id);
  const issue = async (ids, plannedSiteId, transferPhotoIds) => ({
    mode:"transferIssue", clientMutationId:"issue-" + ++seq, plannedSiteId, transferPhotoIds, itemIds:ids, moveNotes:"分两箱交接",
    expectedItems:await Promise.all(ids.map(async id => {
      const item = await fish(id);
      return { id, subTankId:item.subTankId,status:item.status,lost:!!item.lost,tankTransferId:item.tankTransfer?.id ?? "" };
    })),
  });
  const receive = async (id,tank,token) => request(save,token,{mode:"transferReceive",clientMutationId:"receive-" + ++seq,
    targetSubTankId:tank,items:[{stockItemId:id,transferId:(await fish(id)).tankTransfer.id}]});
  const summary = async () => expect(await request(root,admin)).items;
  const ids = ["moved-fish","unrelated-fish"];
  await t.test("legacy receipts work, local moves cannot jump sites or create slips",async () => {
    expect(await receive("old","tank-j",receiver));
    expect(await request(save,sender,await issue(ids,undefined)),400);
    expect(await request(save,sender,await issue(ids,"unknown")),409);
    expect(await request(save,sender,await issue(["unrelated-fish"],"nanjing")));
    expect(await receive("unrelated-fish","tank-j",receiver),409);
    expect(await receive("unrelated-fish","tank-n2",sender));
    assert.deepEqual(await summary(),[]);
  });
  const a = await upload(1), b = await upload(2), c = await upload(3), other = await upload(4,receiver), same = await upload(1);
  await t.test("minimum, expiry, wrong account, duplicate bytes, malformed uploads and atomic rollback",async () => {
    assert.equal((await call(root + "/photos",sender,Buffer.from("bad"))).status,415);
    assert.equal((await call(root + "/photos",viewer,transferTestImage(10))).status,403);
    const stale = await upload(11);
    await pool.query("UPDATE app_stock_transfer_photos SET uploaded_at=now()-interval '25 hours' WHERE id=$1",[stale]);
    for (const [photos, status] of [[[],400],[[a],400],[[a,a],400],[[a,same],400],[[a,other],409],[[a,stale],409],
      [["/uploads/x.jpg","wrong"],400],[Array.from({length:13},(_,i) => "tphoto_" + String(i).padStart(32,"0")),400]]) {
      expect(await request(save,sender,await issue(ids,"jiangyin",photos)),status);
      assert.equal((await fish(ids[0])).tankTransfer,undefined);
      assert.equal((await summary()).length,0);
    }
  });
  const input = await issue(ids,"jiangyin",[a,b,c]);
  const pair = await Promise.all([request(save,sender,input),request(save,sender,input)]);
  const no = expect(pair[0]).operationLog.transferSlipNo;
  assert.match(no,/^YC-\d{8}-[0-9A-F]{10}$/);
  assert.equal(expect(pair[1]).operationLog.transferSlipNo,no);
  assert.equal(pair.filter(r => r.body.idempotent).length,1);
  const detail = async (who = sender) => expect(await request(root+"?no="+no,who)).slip;
  const append = (photoIds,who = sender) => request(root + "/append",who,{slipNo:no,photoIds});
  await t.test("one slip per issue, scoped files, authorized PDF and no public path",async () => {
    assert.equal((await summary()).length,1);
    const slip = await detail(receiver);
    assert.deepEqual(slip.photos.map(p => p.id),[a,b,c]);
    assert.equal(slip.canAppend,false);
    assert.equal(slip.total,2); assert.equal(slip.plannedSiteName,"江阴");
    assert.equal(slip.items[0].fromSiteName,"南京");
    assert.doesNotMatch(JSON.stringify(slip),/PRIVATE_|basePrice|customerId|uploader_id/);
    assert.ok(!JSON.stringify(await stock()).includes("tphoto_"));
    assert.equal(expect(await request(root+"?search=OTHER-001",receiver)).items.length,1);
    assert.equal(expect(await request(root+"?search=missing",sender)).items.length,0);
    assert.deepEqual(expect(await request(root,third)).items,[]);
    for (const who of [sender,receiver,third]) {
      const pool = expect(await request("/api/stock/transfers",who)).items;
      assert.equal(pool.find(item => item.stockItemId === ids[0])?.slipNo,who === third ? undefined : no);
    }
    expect(await request(root,viewer),403);
    expect(await request(root+"?no="+no,third),404);
    expect(await append([other],receiver),403);
    const path = root+"/photo?no="+no+"&id="+a;
    assert.equal((await call(path)).status,401);
    assert.equal((await call(path,third)).status,404);
    assert.equal((await call(path.replace(a,other),receiver)).status,404);
    assert.equal((await call("/uploads/.stock-transfer-photos/"+a+".bin",admin)).status,404);
    expect(await request(root+"/discard",sender,{photoIds:[a]}));
    const image = await call(path,receiver);
    assert.equal(image.status,200); assert.match(image.headers.get("cache-control"),/no-store/);
    assert.equal(image.headers.get("content-type"),"image/jpeg");
    assert.equal(Buffer.from(await image.arrayBuffer()).readUInt16BE(),0xffd8);
    const pdf = await call(root+"/pdf?no="+no,receiver);
    assert.equal(pdf.status,200); assert.equal(pdf.headers.get("content-type"),"application/pdf");
    assert.match(Buffer.from(await pdf.arrayBuffer()).toString("latin1"),/^%PDF/);
    assert.equal((await call(root+"/pdf?no="+no,third)).status,404);
  });
  await t.test("locked append respects the 12-photo cap even with concurrent requests",async () => {
    expect(await append([same]),400);
    const extra = [];
    for (let n=15;n<25;n++) extra.push(await upload(n));
    expect(await append(extra.slice(0,8)));
    expect(await append(extra.slice(0,8)));
    const racers = await Promise.all([append([extra[8]]),append([extra[9]])]);
    assert.deepEqual(racers.map(r => r.status).sort(),[200,409]);
    assert.equal((await detail()).photoCount,12);
  });
  await t.test("partial receipt, direct outbound, its cancellation and subsequent receipt",async () => {
    expect(await receive(ids[1],"tank-j",receiver));
    assert.equal((await detail()).received,1);
    const transferId = (await fish(ids[0])).tankTransfer.id;
    const outbound = siteId => request("/api/shipments/outbound",admin,{
      orderId:"moved-order",selectedItemIds:[ids[0]],shipMethod:"express",carrier:"顺丰",shipDate:"2026-10-24",
      expectedStockLocations:{}, transferDispatch:{siteId,items:[{stockItemId:ids[0],transferId}]} });
    expect(await outbound("nanjing"),409);
    const shipmentId = expect(await outbound("jiangyin")).shipment.id;
    assert.equal((await detail()).dispatched,1);
    const preview = expect(await request("/api/shipments/cancel-preview?shipmentId="+shipmentId,admin));
    expect(await request("/api/shipments/cancel",admin,{ shipmentId, reviewToken:preview.reviewToken,
      confirmedPhysicalReturn:true,returnItems:[] }));
    assert.equal((await detail()).dispatched,0);
    assert.equal((await detail()).items[0].status,"in_transit");
    expect(await receive(ids[0],"tank-j",receiver));
    assert.equal((await detail()).received,2);
  });
  await t.test("reverse transfer and return to origin preserve both cycles independently",async () => {
    const reverse = await issue([ids[0]],"nanjing",[other,await upload(28,receiver)]);
    const second = expect(await request(save,receiver,reverse)).operationLog.transferSlipNo;
    assert.notEqual(no,second);
    expect(await receive(ids[0],"tank-j",receiver));
    const returned = expect(await request(root+"?no="+second,sender)).slip;
    assert.equal(returned.items[0].returned,true);
    assert.deepEqual([returned.received,returned.returned,returned.dispatched],[0,1,0]);
    assert.equal((await detail()).received,2);
    assert.equal((await detail()).items[0].returned,false);
    assert.equal((await detail()).photoCount,12);
  });
  await t.test("full 12-photo issue only documents the fish crossing sites in a mixed selection", async () => {
    const photos = [];
    for (let n=31;n<=42;n++) photos.push(await upload(n,admin));
    expect(await request(save,admin,await issue(["foreign-fish"],"jiangyin",photos)),400);
    const one = expect(await request(save,admin,await issue(["foreign-fish"],"nanjing",photos)));
    const thirdNo = one.operationLog.transferSlipNo;
    const wrong = await issue(ids,"nanjing",photos);
    expect(await request(save,admin,wrong),409);
    assert.equal((await summary()).length,3);
    const fresh = [await upload(48,admin),await upload(49,admin)];
    const current = expect(await request(save,admin,await issue([ids[1]],"nanjing",fresh)));
    const crossNo = current.operationLog.transferSlipNo;
    expect(await receive("foreign-fish","tank-n",sender));
    expect(await receive(ids[1],"tank-n",sender));
    const mixed = expect(await request(save,admin,await issue(ids,"nanjing",[await upload(60,admin),await upload(61,admin)])));
    const mixedSlip = expect(await request(root+"?no="+mixed.operationLog.transferSlipNo,sender)).slip;
    assert.equal(mixedSlip.total,1);
    assert.equal(mixedSlip.items[0].stockItemId,ids[0]);
    assert.equal((await fish(ids[1])).tankTransfer.slipNo,undefined);
    assert.equal(expect(await request(root+"?no="+thirdNo,sender)).slip.photoCount,12);
    assert.equal(expect(await request(root+"?no="+crossNo,receiver)).slip.received,1);
    expect(await receive(ids[0],"tank-n",sender));
    expect(await receive(ids[1],"tank-n2",sender));
  });
});
