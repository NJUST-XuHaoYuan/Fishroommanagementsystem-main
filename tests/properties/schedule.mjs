import assert from "node:assert/strict";
import { property } from "./check.mjs";
import { allowanceBook, issueGrants } from "../../server/schedule-allowance.mjs";
import { restLimit, isRestCutoff, scheduleCalendar } from "../../server/schedule-calendar.mjs";
import { planMonth } from "../../server/schedule-month.mjs";
import { changeSchedule, checkRestCapacity, rowVersion, scheduleRows } from "../../server/schedule-rules.mjs";
import { forecastBySite } from "../../server/schedule-forecast.mjs";
import { canChooseNext, firstVisibleDate, restSlots, shiftOn, toggleRest, visibleWeek } from "../../src/app/utils/staffSchedule.ts";

const iso = t => new Date(t).toISOString().slice(0, 10);
const day = 86400000;
const monday = Date.UTC(2027, 0, 4);
const site = "nanjing";
const other = "jiangyin";
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));

property("R01", "首月清试排，每月只发六天，漏月可补，正负结转与手动加减不重复，预排不影响今天余额",
  ({ int, array }) => ({ months: array(int(1, 14), () => [int(0, 12), int(-4, 4)]), today: int(1, 25) }),
  async ({ months, today }) => {
    const records = new Map([["rest-month:2026-12", { month: "2026-12", base: 4, grants: [{ personId: "p", carry: 23 }] }]]);
    const profiles = [{ id: "p" }];
    const issue = date => issueGrants(profiles, records, date, (key, data) => {
      assert(!records.has(key), "不重复发放");
      records.set(key, data);
    }, "2027-01");
    assert.equal((await issue("2026-12-31")).preview, true);
    assert.equal(records.size, 1);
    let net = 0;
    for (const [i, [used, delta]] of months.entries()) {
      const time = Date.UTC(2027, i, 1);
      const month = iso(time).slice(0, 7);
      const date = iso(time + (today - 1) * day);
      let entry = await issue(iso(time));
      assert.deepEqual(await issue(date), entry);
      assert.deepEqual([entry.month, entry.base, entry.holidays, entry.grants[0].carry], [month, 6, 0, net]);
      // A single ISO week can straddle two months.
      for (let j = 0; j < used; j++) {
        const t = time + j * day;
        const week = iso(t - (new Date(t).getUTCDay() + 6) % 7 * day);
        if (!records.has(week)) records.set(week, { rows: [{ id: "p", restDates: [] }] });
        records.get(week).rows[0].restDates.push(iso(t));
      }
      const book = allowanceBook(records, entry, date);
      if (delta) {
        const change = { personId: "p", month, delta, expected: book.balance("p", month).version };
        entry = book.adjust(change);
        records.set("rest-month:" + month, entry);
        assert.throws(() => allowanceBook(records, entry).adjust(change), /已变更/);
      }
      const adjusted = allowanceBook(records, entry, date);
      const summary = adjusted.summary("p", month);
      const taken = Math.min(used, today - 1);
      net += 6 + delta - used;
      assert.deepEqual([summary.taken, summary.booked, summary.available, summary.unspent],
        [taken, used - taken, net, net + used - taken]);
      const projected = adjusted.balance("p", iso(Date.UTC(2027, i + 1, 1)).slice(0, 7));
      assert.equal(projected.projected, true);
      assert.equal(projected.remaining, net + 6);
    }
    const later = await issue(iso(Date.UTC(2027, months.length + 2, 1)));
    assert.equal(later.grants[0].carry, net + 12);
  }, [5, 6, 7].map(used => ({ months: [[used, 0], [6, 0]], today: 3 })));

const roster = [1, 3, 2, 5, 4, 6, 1, 4, 2, 5, 7].map((restWeekday, i) => ({
  id: "p" + i, name: "成员" + i, siteId: i < 6 ? site : other,
  shift: [2, 3, 6, 7].includes(i) ? "early" : "late", restWeekday,
}));

property("R02", "两地十一人常规排班每月各休六天，优先默认星期，早晚班不断岗，人数均衡且不受结转干扰",
  ({ int }) => ({ month: int(0, 167), carry: int(-16, 16), offset: int(0, 10) }),
  ({ month, carry, offset }) => {
    const start = Date.UTC(2027, month, 1), end = Date.UTC(2027, month + 1, 1);
    const key = iso(start).slice(0, 7);
    const profiles = [...roster.slice(offset), ...roster.slice(0, offset)];
    const saved = new Map([["rest-month:" + key, { month: key, base: 6, grants: profiles.map(p => ({ personId: p.id, carry })) }]]);
    const planned = planMonth(profiles, saved, key);
    const total = Object.fromEntries(profiles.map(p => [p.id, 0]));
    const counts = [[], [], []];
    for (let t = start; t < end; t += day) {
      const weekday = new Date(t).getUTCDay() || 7;
      const { rows } = planned.get(iso(t - (weekday - 1) * day));
      assert.equal(rows.length, roster.length);
      const groups = [site, other].map(id => rows.filter(p => p.siteId === id));
      for (const [i, group] of groups.entries()) {
        const shifts = group.map(member => {
          const shift = shiftOn(member, iso(t));
          if (member.restWeekday === weekday) assert.equal(shift, "rest");
          if (shift === "rest") total[member.id]++;
          return shift;
        });
        assert(shifts.includes("early") && shifts.includes("late"), "每班至少一人");
        const off = shifts.filter(s => s === "rest").length;
        assert(off <= 2);
        counts[i].push(off);
      }
      counts[2].push(counts[0].at(-1) + counts[1].at(-1));
    }
    assert.deepEqual(Object.values(total), roster.map(() => 6));
    for (const days of counts) assert(Math.max(...days) - Math.min(...days) <= 1);
    assert.equal(saved.size, 1);
  }, [0, 1, 11, 13].map(month => ({ month, carry: -1, offset: 0 })));

property("R03", "周六中午按上海时间截单，多选保留其余日期，过期、冒名和旧版本不能直接改，今天居第二行",
  ({ int, array, bool }) => ({ weekNo: int(0, 700), selected: array(7, bool), weekday: int(0, 6) }),
  ({ weekNo, selected, weekday }) => {
    const start = monday + weekNo * 7 * day, week = iso(start);
    const noon = start - 2 * day + 4 * 3600000;
    const board = scheduleCalendar(week, noon);
    const [me] = scheduleRows(roster);
    const expected = rowVersion(week, me);
    const restDates = board.dates.filter((_, i) => selected[i]);
    const body = { action: "choose", week, siteId: site, shift: me.shift, expected, restDates };
    const choose = (time, changes = {}) => changeSchedule([me], board, me, { ...body, ...changes }, time);
    const [chosen] = choose(noon - 1);
    assert.deepEqual(chosen.restDates, restDates);
    assert.deepEqual(toggleRest(toggleRest(restDates, board.dates[weekday]), board.dates[weekday]), restDates);
    for (const diff of [-1, 0, 1]) {
      const nextClosed = isRestCutoff(week, noon + diff);
      assert.equal(nextClosed, diff >= 0);
      assert.equal(canChooseNext({ nextClosed }, me), diff < 0);
      assert.equal(canChooseNext({ nextClosed }, { ...me, source: "admin" }), false);
      if (diff >= 0) assert.throws(() => choose(noon + diff), /截止/);
    }
    assert.throws(() => choose(noon - 1, { personId: "other" }));
    assert.throws(() => choose(noon - 1, { expected: "stale" }), /更新/);
    const today = iso(start + weekday * day);
    assert.equal(firstVisibleDate(today), iso(start + (weekday - 1) * day));
    assert.equal(visibleWeek(firstVisibleDate(today)), week);
  }, [{ weekNo: 0, selected: [true, true, false, false, true, false, false], weekday: 0 }]);

property("R04", "休息名额按场地人数单独计算，第二个休息日也占名额，界面和提交结果一致",
  ({ int }) => int(1, 70), n => {
    const firstDate = "2027-01-04", secondDate = "2027-01-05";
    const limit = 2 + Math.floor((n - 1) / 7);
    assert.equal(restLimit(n), limit);
    const people = range(n, i => ({ id: "p" + i, siteId: site, restDates: i > 0 && i <= limit ? [secondDate] : [] }));
    const rows = [...people, { id: "q", siteId: other, restDates: [firstDate, secondDate] }];
    const capacity = { [site]: { limit } };
    const preview = restSlots(rows, people[0], site, capacity, firstDate);
    assert.equal(preview[0].full, false);
    assert.equal(preview[1].full, n > limit);
    const apply = requested => checkRestCapacity([{ ...people[0], restDates: requested }, ...rows.slice(1)], rows);
    apply([firstDate]);
    if (n > limit) assert.throws(() => apply([firstDate, secondDate]), /名额已满/);
    else apply([firstDate, secondDate]);
  }, [1, 2, 3, 7, 8, 14, 15, 21, 22]);

property("R05", "发货计划按实际打包场地分日去重，已出库仍计，已发、自提、取消和移除不计",
  ({ int, pick, array }) => array(int(1, 9), () => ({
    dayNo: int(-1, 7), mode: pick(["pending", "pending", "shipped", "pickup", "cancelled", "completed"]),
    items: array(int(1, 8), () => [pick([site, other]), pick(["pending", "outbound", "shipped", "removed", "cancelled"])]),
  })), input => {
    const orders = [], stock = [], shipments = [], expected = new Map();
    for (const [i, { dayNo, mode, items }] of input.entries()) {
      const date = iso(monday + dayNo * day);
      const id = "o" + i;
      const order = { id, siteId: site, status: mode === "pickup" ? "pending" : mode,
        source: mode === "pickup" ? "线下自提" : "线上私域", plannedShipDate: date, items: [] };
      orders.push(order);
      const counted = new Set();
      for (const [j, [siteId, state]] of items.entries()) {
        const fish = id + "-" + j;
        const opposite = siteId === site ? other : site;
        const line = { stockItemId: fish, saleSiteId: opposite, inventoryRemovedAt: state === "removed" ? date : "" };
        order.items.push(line, { ...line });
        stock.push({ id: fish, siteId: state === "outbound" ? opposite : siteId });
        if (["outbound", "shipped", "cancelled"].includes(state)) shipments.push({
          orderId: id, itemStockIds: [fish], status: state, pickingSlip: { items: [{ stockItemId: fish, siteId }] },
        });
        if (dayNo < 0 || dayNo > 6 || !["pending", "shipped"].includes(mode) || ["removed", "shipped"].includes(state)) continue;
        const key = date + siteId;
        const entry = expected.get(key) ?? { siteId, date, orders: 0, fish: 0 };
        if (!counted.has(siteId)) entry.orders++;
        counted.add(siteId);
        entry.fish++;
        expected.set(key, entry);
      }
    }
    const actual = forecastBySite({ orders, stock, shipments }, iso(monday), iso(monday + 6 * day));
    assert.equal(actual.length, expected.size);
    assert.deepEqual(new Map(actual.map(row => [row.date + row.siteId, row])), expected);
  }, [[{ dayNo: 6, mode: "pending", items: [[site, "outbound"], [other, "pending"], [other, "shipped"]] }]]);
