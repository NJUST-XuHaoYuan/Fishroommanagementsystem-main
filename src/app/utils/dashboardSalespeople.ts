export type DashboardSalespersonOption = { name: string; amount: number; orderCount: number };
export type DashboardSalespersonSeries = DashboardSalespersonOption & { color: string };

export type DailySalespersonPoint = {
  date: string;
  label: string;
  total: number;
  orderCount: number;
  itemCount: number;
  breakdowns: Array<{
    salesperson: string;
    amount: number;
    orderCount: number;
    itemCount: number;
    orders: Array<{
      orderId: string;
      orderNo: string;
      customerName: string;
      contactPerson: string;
      amount: number;
      amountIsReference?: boolean;
      itemCount: number;
      status: string;
      notes: string;
    }>;
  }>;
};

export type SelectedDailySalespersonPoint = DailySalespersonPoint & { allTotal: number };

const SALESPERSON_COLORS = [
  "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6",
  "#14b8a6", "#f97316", "#64748b", "#ec4899", "#22c55e",
];

export function rankDashboardSalespeople(options: DashboardSalespersonOption[]): DashboardSalespersonOption[] {
  return [...options].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "zh-CN"));
}

// null means automatic top five; an empty Set is an intentional empty selection.
function selectRanked<T extends DashboardSalespersonOption>(ranked: T[], selection: Set<string> | null): T[] {
  return selection === null
    ? ranked.filter((option) => option.orderCount > 0).slice(0, 5)
    : ranked.filter((option) => selection.has(option.name));
}

export function dashboardSalespersonSelection(options: DashboardSalespersonOption[], selection: Set<string> | null): string[] {
  return selectRanked(rankDashboardSalespeople(options), selection).map((option) => option.name);
}

export function dashboardSalespersonChart(
  options: DashboardSalespersonOption[],
  selection: Set<string> | null,
  days: DailySalespersonPoint[],
) {
  // Keep each person's color stable as others are toggled. Extend the palette without cycling it.
  const salespersonOptions = rankDashboardSalespeople(options).map((option, index) => ({
    ...option,
    color: SALESPERSON_COLORS[index] ?? `hsl(${Math.round(index * 137.508) % 360} 72% 40%)`,
  }));
  const salespersonSeries = selectRanked(salespersonOptions, selection);
  let maxSalespersonValue = 1;
  const dailySalespersonData: SelectedDailySalespersonPoint[] = days.map((point) => {
    const rows = new Map((Array.isArray(point.breakdowns) ? point.breakdowns : []).map((row) => [row.salesperson, row]));
    // The API omits people without orders. Align every day to the legend, including zero days.
    const breakdowns = salespersonSeries.map(({ name }) => {
      const row = rows.get(name);
      if (!row) return { salesperson: name, amount: 0, orderCount: 0, itemCount: 0, orders: [] };
      maxSalespersonValue = Math.max(maxSalespersonValue, row.amount);
      return row;
    });
    return {
      ...point,
      allTotal: point.total,
      total: Number(breakdowns.reduce((sum, row) => sum + row.amount, 0).toFixed(2)),
      orderCount: breakdowns.reduce((sum, row) => sum + row.orderCount, 0),
      itemCount: breakdowns.reduce((sum, row) => sum + row.itemCount, 0),
      breakdowns,
    };
  });
  return { salespersonOptions, salespersonSeries, dailySalespersonData, maxSalespersonValue };
}

// A single date has one x-axis tick. Only spread adjacent, overlapping dots in amount order.
export function singleDaySalespersonOffsets(ys: number[]): number[] {
  const offsets: number[] = [];
  for (let first = 0; first < ys.length;) {
    let end = first + 1;
    while (end < ys.length && Math.abs(ys[end] - ys[end - 1]) < 12) end++;
    const spacing = Math.min(14, 840 / (end - first));
    for (let index = first; index < end; index++) {
      offsets.push((index - (first + end - 1) / 2) * spacing);
    }
    first = end;
  }
  return offsets;
}
