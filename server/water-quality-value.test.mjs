import test from "node:test";
import assert from "node:assert/strict";
import { formatWaterQualityValue } from "./water-quality-value.mjs";
import { DEFAULT_WATER_QUALITY_PARAMETERS, formatWaterQualityMeasurements, normalizeWaterQualityRecord } from "./water-quality-rules.mjs";

test("nitrate storage and summaries retain readings below the configured display precision", () => {
  const context = { parameters: DEFAULT_WATER_QUALITY_PARAMETERS, group: { id: "g" }, operator: "u", now: Date.parse("2026-12-01T11:00:00Z") };
  for (const value of [0, 0.01, 0.04, 0.06, 0.001, 0.00001, 0.1234567]) {
    const record = normalizeWaterQualityRecord({ measuredAt: "2026-12-01T10:00:00Z", values: [{ parameterId: "nitrate", value }] }, context);
    assert.equal(record.values[0].value, value);
    assert.equal(record.values[0].precision, 1);
    assert.equal(formatWaterQualityMeasurements(record.values), `硝酸盐 ${value === 0 ? "0.0" : String(value)} mg/L`);
  }
});

test("formatting uses configured minimum digits without changing recorded values", () => {
  for (const [value, precision, expected] of [
    [0.01, 1, "0.01"], [0.04, 1, "0.04"], [0.06, 1, "0.06"], [0.001, 1, "0.001"],
    [0.00001, 4, "0.00001"], [1.23456, 1, "1.23456"], [8.1, 2, "8.10"],
    [0, 3, "0.000"], [-0, 1, "0.0"], [-120.25, 0, "-120.25"], [420, 0, "420"],
    [1.2, 4, "1.2000"], [1.2, 99, "1.2000"], [1.2, -1, "1.2"], [1.2, NaN, "1.2"],
    [1e-7, 1, "0.0000001"], [-1e-7, 0, "-0.0000001"], [1.23e21, 1, "1230000000000000000000.0"],
  ]) assert.equal(formatWaterQualityValue(value, precision), expected);
});

test("finite extreme values round-trip without scaling overflow or underflow", () => {
  for (const value of [Number.MIN_VALUE, -Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, 1e-100, 1e100]) {
    const display = formatWaterQualityValue(value, 4);
    assert.equal(Number(display), value);
    assert(!/[eE]/.test(display));
    assert(display.length <= 330);
  }
  for (const value of [NaN, Infinity, -Infinity, null, undefined, "", "0.01"])
    assert.equal(formatWaterQualityValue(value, 1), "—");
});

test("historical zero readings remain zero and no value is guessed from precision", () => {
  assert.equal(formatWaterQualityMeasurements([{ parameterId: "nitrate", parameterName: "硝酸盐", value: 0, precision: 1, unit: "mg/L" }]), "硝酸盐 0.0 mg/L");
});
