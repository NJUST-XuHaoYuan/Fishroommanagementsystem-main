/**
 * The configured precision is a display minimum, never a rounding rule.
 * Expand the number's shortest round-trip representation before padding it so
 * a small, non-zero reading can never be displayed as zero.
 * This module is shared by the server and browser and has no runtime imports.
 */
export function formatWaterQualityValue(value, precision = 0) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const configuredDigits = Number(precision);
  const minimumDigits = Number.isFinite(configuredDigits)
    ? Math.max(0, Math.min(4, Math.trunc(configuredDigits))) : 0;
  const negative = value < 0;
  const [coefficient, exponentText] = Math.abs(value).toString().split("e");
  let decimal = coefficient;
  if (exponentText !== undefined) {
    const [integer, fraction = ""] = coefficient.split(".");
    const digits = integer + fraction;
    const point = integer.length + Number(exponentText);
    decimal = point <= 0 ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length ? `${digits}${"0".repeat(point - digits.length)}`
      : `${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  const [integer, fraction = ""] = decimal.split(".");
  const padded = fraction.padEnd(minimumDigits, "0");
  return `${negative ? "-" : ""}${integer}${padded ? `.${padded}` : ""}`;
}
