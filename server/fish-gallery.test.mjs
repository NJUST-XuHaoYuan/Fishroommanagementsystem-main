import test from "node:test";
import assert from "node:assert/strict";
import { galleryMetric } from "./fish-gallery-metric.mjs";
import { galleryRanking, readEmbedding, unknownTags, galleryCatalog } from "./fish-gallery-core.mjs";

const vector = n => Float32Array.from({length:384},(_,i)=>i===n ? 1:0);

test("reference calibration is frozen per cover index, finite and independent of supplemental photo count",()=>{
  const index=new Map(Array.from({length:384},(_,i)=>["k"+i,vector(i)]));
  const calibrate=galleryMetric(index);
  assert.equal(galleryMetric(index),calibrate);
  const query=vector(7);
  const projection=calibrate(query);
  assert.ok(Math.abs(Math.hypot(...projection)-1)<1e-6);
  const ranking=galleryRanking([query],calibrate);
  for (const [key,v] of index) ranking.add({identity:key},key,unknownTags,v);
  const before=ranking.result(3);
  assert.equal(before.candidates[0].item.identity,"k7");
  assert.equal(before.priority,true);
  for(let i=0;i<17;i++) ranking.add({identity:"k10"},"another-"+i,unknownTags,vector(10));
  const after=ranking.result(3);
  assert.equal(after.candidates[0].item.identity,"k7");
  assert.equal(after.priority,true);
  assert.deepEqual(projection,calibrate(query));
  assert.deepEqual(query,vector(7));
  assert.equal(galleryMetric(new Map()),null);
  assert.equal(galleryMetric(new Map(Array.from(index.keys(),k=>[k,query]))),null);
});

test("gallery rejects malformed vectors and masks unsafe source fields even for a species without a cover",()=>{
  assert.throws(()=>readEmbedding(Buffer.alloc(1536)));
  assert.throws(()=>readEmbedding(Buffer.alloc(120)));
  const bytes=Buffer.from(vector(0).buffer);
  assert.deepEqual(readEmbedding(bytes),vector(0));
  bytes.writeFloatLE(NaN,64);
  assert.throws(()=>readEmbedding(bytes));
  const species=galleryCatalog([{id:"local-1",name:"吊鱼",major:"marineFish",category:"刺尾鱼科",
    latin:"Example test",pic:"https://private.invalid/secret",description:"不公开",aliases:["提示词","别名"]}]).get("local-1");
  assert.equal(species.cover,undefined);
  assert.equal(species.title,"别名");
  assert.doesNotMatch(JSON.stringify(species),/private|secret|不公开|提示词/);
});
