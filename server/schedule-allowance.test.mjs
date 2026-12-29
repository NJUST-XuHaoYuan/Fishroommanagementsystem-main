import test from "node:test";
import assert from "node:assert/strict";
import { allowanceBook, issueGrants, weeksLeft } from "./schedule-allowance.mjs";
import { nextScheduleWake } from "./staff-schedule.mjs";

test("all twelve entitlements are six, no holiday supplement, signed balances roll over once", async () => {
  const data = new Map(), put=(key,item)=>data.set(key,item);
  const profiles=[{id:"a"},{id:"b"}];
  const issue = day=>issueGrants(profiles,data,day,put,"2027-01");
  data.set("rest-month:2026-12",{month:"2026-12",base:4,grants:[{personId:"a",carry:20,adjustment:2}]});
  assert.equal((await issue("2026-12-30")).preview,true);
  assert.equal(data.size,1);
  data.set("2027-01-04",{rows:profiles.map(({id})=>({id,restDates:Array.from({length:id==="a"?7:5},
    (_,i)=>"2027-01-"+String(i+4).padStart(2,"0"))}))});
  const jan = allowanceBook(data,await issue("2027-01-01"));
  assert.deepEqual(profiles.map(p=>jan.summary(p.id,"2027-01").remaining),[-1,1]);
  const feb = allowanceBook(data,await issue("2027-02-01"));
  assert.deepEqual(profiles.map(p=>feb.summary(p.id,"2027-02").unspent),[5,7]);
  await issue("2027-12-01");
  const ledgers=[...data.values()].filter(d=>d.month?.startsWith("2027"));
  assert.equal(ledgers.length,12);
  for (const {base,holidays} of ledgers) assert.deepEqual([base,holidays],[6,0]);
});

test("timer fires at the first of the month, Saturday noon and Monday midnight in China", () => {
  const wake = value => nextScheduleWake(Date.parse(value + "+08:00"));
  assert.equal(wake("2026-12-31T23:59"), Date.parse("2027-01-01T00:00+08:00"));
  assert.equal(wake("2027-01-01T00:00"), Date.parse("2027-01-02T12:00+08:00"));
  assert.equal(wake("2027-01-02T12:00"), Date.parse("2027-01-04T00:00+08:00"));
  assert.equal(weeksLeft("2027-01-25","2027-01"),1);
  assert.equal(weeksLeft("2026-12-28","2027-01"),5);
});

test("one grant per person and month, prebooking, signed adjustments, catch-up and no retroactive grants for new staff", async () => {
  const data = new Map(), put=(key,item)=>data.set(key,item);
  const profiles = [{id:"a"}];
  const issue = day => issueGrants(profiles,data,day,put);
  const first = await issue("2026-12-01");
  assert.deepEqual(await issue("2026-12-31"), first);
  data.set("2026-12-28", {rows:[{id:"a",restDates:["2026-12-31","2027-01-01","2027-01-02"]}]});
  data.set("2027-01-04", {rows:[{id:"a",restDates:["2027-01-04","2027-01-05","2027-01-06","2027-01-07","2027-01-08"]}]});
  const december = allowanceBook(data,first);
  const jan = december.balance("a","2027-01");
  assert.equal(jan.projected,true);
  assert.equal(jan.carry,5);
  assert.equal(jan.remaining,4);
  const version=december.balance("a","2026-12").version;
  const less=december.adjust({month:first.month,personId:"a",expected:version,delta:-6});
  assert.equal(allowanceBook(data,less).summary("a",first.month).available,-1);
  assert.throws(()=>december.adjust({month:first.month,personId:"a",expected:"old",delta:-2}),/已变更/);
  const january = await issue("2027-01-01");
  assert.equal(allowanceBook(data,january).balance("a","2027-01").remaining,4);
  assert.equal(data.size,4);
  profiles.push({id:"b"});
  const march = allowanceBook(data,await issue("2027-03-02"));
  assert.equal(march.balance("a","2027-03").remaining,16);
  assert.equal(march.balance("b","2027-03").remaining,6);
});
