import test from 'node:test';
import assert from 'node:assert/strict';
import { rankDashboardSalespeople, dashboardSalespersonSelection, dashboardSalespersonChart, singleDaySalespersonOffsets } from './dashboardSalespeople.ts';
import { buildDashboardSalespersonSeries } from '../../../server/dashboard-summary-aggregates.mjs';

const options = [10, 70, 30, 40, 60, 20, 50].map((amount, index) => ({ name: `人员${index + 1}`, amount, orderCount: 1 }));
test('defaults to the five highest amounts in the supplied range, without mutating options', () => {
  assert.deepEqual(dashboardSalespersonSelection(options, null), ['人员2', '人员5', '人员7', '人员4', '人员3']);
  assert.equal(options[0].name, '人员1');
});
test('a changed range recalculates top five; people without orders are not defaults', () => {
  const newRange = options.map((option) => ({ ...option, amount: option.name === '人员1' ? 500 : 0, orderCount: option.name === '人员1' ? 1 : 0 }));
  assert.deepEqual(dashboardSalespersonSelection(newRange, null), ['人员1']);
  assert.deepEqual(dashboardSalespersonSelection([], null), []);
});
test('manual selection adds people, drops removed names, and clearing does not select everyone', () => {
  const manual = new Set([...dashboardSalespersonSelection(options, null), '人员1', '已删除人员']);
  assert.equal(dashboardSalespersonSelection(options, manual).length, 6);
  assert.deepEqual(dashboardSalespersonSelection(options, new Set()), []);
});
test('equal totals have deterministic name ordering, regardless of input ordering', () => {
  const tied = options.map((option) => ({ ...option, amount: 100 }));
  assert.deepEqual(rankDashboardSalespeople(tied), rankDashboardSalespeople([...tied].reverse()));
});

const dates = ['2026-11-01', '2026-11-02'];
const personnel = Array.from({ length: 14 }, (_, index) => ({ name: `销售${index + 1}` }));
const orders = personnel.slice(0, 12).map(({ name }, index) => ({
  id: `order-${index}`, contactPerson: name, date: dates[index === 0 ? 1 : 0],
  items: [{ price: index < 10 ? index + 1 : 0 }],
}));
const report = buildDashboardSalespersonSeries({ dates, personnel, orders });

test('manual comparison preserves all 14 people in legend order on every day, including zero sales', () => {
  const selection = new Set(personnel.map(({ name }) => name));
  const { salespersonSeries, dailySalespersonData } = dashboardSalespersonChart(report.salespersonOptions, selection, report.dailySalespersonData);
  assert.equal(salespersonSeries.length, 14);
  assert.equal(new Set(salespersonSeries.map(({ color }) => color)).size, 14);
  for (const day of dailySalespersonData) {
    assert.deepEqual(day.breakdowns.map(row => row.salesperson), salespersonSeries.map(({ name }) => name));
    assert.equal(day.total, day.allTotal);
  }
  const [first, second] = dailySalespersonData;
  assert.deepEqual([first.total, first.orderCount, second.total, second.orderCount], [54, 11, 1, 1]);
  const zeroOrder = first.breakdowns.find(row => row.salesperson === '销售11');
  assert.deepEqual([zeroOrder.amount, zeroOrder.orderCount, zeroOrder.orders[0].orderId], [0, 1, 'order-10']);
  assert.deepEqual(first.breakdowns.find(row => row.salesperson === '销售14'),
    { salesperson: '销售14', amount: 0, itemCount: 0, orderCount: 0, orders: [] });
  assert.equal(first.breakdowns.find(row => row.salesperson === '销售1').orderCount, 0);
  assert.equal(second.breakdowns.find(row => row.salesperson === '销售1').orderCount, 1);
  assert.equal(report.dailySalespersonData[1].breakdowns.length, 1, 'the source report stays sparse');
});

test('manual subset uses only selected amounts for the axis, detail and totals, retaining site totals', () => {
  const { salespersonOptions, dailySalespersonData: days } = report;
  const filtered = dashboardSalespersonChart(salespersonOptions, new Set(['销售2', '销售14']), days);
  assert.deepEqual(filtered.dailySalespersonData.map(day => [day.total, day.allTotal, day.orderCount, day.itemCount]), [[2, 54, 1, 1], [0, 1, 0, 0]]);
  assert.equal(filtered.maxSalespersonValue, 2);
  const cleared = dashboardSalespersonChart(salespersonOptions, new Set(), days);
  assert.deepEqual(cleared.salespersonSeries, []);
  assert.deepEqual(cleared.dailySalespersonData.map(day => day.breakdowns), [[], []]);
  const restored = dashboardSalespersonChart(salespersonOptions, null, days);
  assert.equal(restored.salespersonSeries.length, 5);
  assert.equal(restored.maxSalespersonValue, 10);
});

test('a manual comparison can be reused for a new date while automatic ranking follows the period', () => {
  const manual = new Set(personnel.map(({ name }) => name));
  const { salespersonOptions, dailySalespersonData } = buildDashboardSalespersonSeries({ dates: [dates[1]], personnel, orders });
  const singleDay = dashboardSalespersonChart(salespersonOptions, manual, dailySalespersonData);
  assert.equal(singleDay.salespersonSeries.length, 14);
  assert.equal(singleDay.dailySalespersonData[0].breakdowns.length, 14);
  const automatic = dashboardSalespersonChart(salespersonOptions, null, dailySalespersonData);
  assert.deepEqual(automatic.salespersonSeries.map(row => row.name), ['销售1']);
});

test('single-day dots remain centered except where markers would overlap', () => {
  assert.deepEqual(singleDaySalespersonOffsets([]), []);
  assert.deepEqual(singleDaySalespersonOffsets([18]), [0]);
  assert.deepEqual(singleDaySalespersonOffsets([18, 36, 39, 80, 216, 216, 216]), [0, -7, 7, 0, -14, 0, 14]);
});
