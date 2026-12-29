// All-citizen statutory days under State Council Order 795 (effective 2025).
// https://www.gov.cn/zhengce/zhengceku/202411/content_6986381.htm
// Month boundaries computed from the Hong Kong Observatory's 2025–2100
// Gregorian/lunar tables: https://www.hko.gov.hk/sc/gts/time/conversion.htm
// Use regular lunar months 1, 5, 8 (not leap months). Count New Year's Eve
// to day 3, month 5 day 5 and month 8 day 15. Qingming is always in April.
// Count each statutory entitlement, not weekends or adjusted days off.
const januarySpringDays = new Map([
  ...[2025, 2028, 2031, 2036, 2039, 2042, 2047, 2050, 2055, 2058, 2061, 2063,
    2066, 2069, 2074, 2077, 2080, 2082, 2085, 2088, 2093, 2096, 2099].map(year => [year,4]),
  [2044,3], [2090,3], [2033,2], [2071,2], [2041,1], [2052,1], [2098,1],
]);
const dragonBoatInMay = new Set([2025, 2028, 2036, 2039, 2044, 2047, 2055, 2066, 2074, 2085, 2093]);
const midAutumnInOctober = new Set([2025, 2028, 2031, 2036, 2039, 2044, 2047, 2055,
  2058, 2063, 2066, 2074, 2077, 2082, 2085, 2093]);

export function statutoryDays(month) {
  const [year, index] = month.split("-").map(Number);
  if (year < 2025 || year > 2100 || !Number.isInteger(index) || index < 1 || index > 12) {
    throw new RangeError("Unsupported holiday month");
  }
  const spring = januarySpringDays.get(year) ?? 0;
  const may = Number(dragonBoatInMay.has(year));
  const october = Number(midAutumnInOctober.has(year));
  return [1 + spring, 4 - spring, 0, 1, 2 + may, 1 - may, 0, 0, 1 - october, 3 + october, 0, 0][index - 1];
}
