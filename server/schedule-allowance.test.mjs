import test from "node:test";
import assert from "node:assert/strict";
import { statutoryDays } from "./schedule-holidays.mjs";
import { allowanceBook, issueGrants, weeksLeft } from "./schedule-allowance.mjs";
import { nextScheduleWake } from "./staff-schedule.mjs";

test("statutory entitlements use actual holiday months, including split Spring Festival, not extended vacations", () => {
  const year = y => Array.from({length:12},(_,i)=>statutoryDays(y+"-"+String(i+1).padStart(2,"0")));
  assert.deepEqual(year(2026),[1,4,0,1,2,1,0,0,1,3,0,0]);
  assert.deepEqual(year(2027),year(2026));
  assert.deepEqual(year(2028),[5,0,0,1,3,0,0,0,0,4,0,0]);
  assert.deepEqual(year(2033).slice(0,2),[3,2]);
  for (let y=2025;y<=2100;y++) assert.equal(year(y).reduce((a,b)=>a+b,0),13);
});

test("timer fires at the first of the month, Saturday noon and Monday midnight in China", () => {
  const wake = value => nextScheduleWake(Date.parse(value + "+08:00"));
  assert.equal(wake("2026-12-31T23:59"), Date.parse("2027-01-01T00:00+08:00"));
  assert.equal(wake("2027-01-01T00:00"), Date.parse("2027-01-02T12:00+08:00"));
  assert.equal(wake("2027-01-02T12:00"), Date.parse("2027-01-04T00:00+08:00"));
  assert.equal(weeksLeft("2027-01-25","2027-01"),1);
  assert.equal(weeksLeft("2026-12-28","2027-01"),5);
});

test("one grant per person and month, prebooking, downstream reservations, catch-up and no retroactive grants for new staff", async () => {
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
  assert.equal(jan.carry,3);
  assert.equal(jan.remaining,1);
  const version=december.balance("a","2026-12").version;
  assert.throws(()=>december.adjust({month:first.month,personId:"a",expected:version,delta:-2}),/不足/);
  assert.throws(()=>december.checkChange({id:"a"},{id:"a",restDates:["2026-12-20","2026-12-21"]}),/不足/);
  const january = await issue("2027-01-01");
  assert.equal(allowanceBook(data,january).balance("a","2027-01").remaining,1);
  assert.equal(data.size,4);
  profiles.push({id:"b"});
  const march = allowanceBook(data,await issue("2027-03-02"));
  assert.equal(march.balance("a","2027-03").remaining,13);
  assert.equal(march.balance("b","2027-03").remaining,4);
});
