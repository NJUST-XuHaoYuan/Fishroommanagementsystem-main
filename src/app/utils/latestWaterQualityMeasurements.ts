import type { WaterQualityMeasurement, WaterQualityRecord } from "../store";
import { maintenanceSummaryTimestamp } from "./maintenanceSummaryTime";

export type LatestWaterQualityMeasurement = {
  measurement: WaterQualityMeasurement;
  measuredAt: string;
  recordId: string;
};

/** The caller supplies only this tank group's records, including inherited history. */
export function latestWaterQualityMeasurements(
  records: WaterQualityRecord[],
  parameterOrder: string[] = [],
): LatestWaterQualityMeasurement[] {
  const latest = new Map<string, { result: LatestWaterQualityMeasurement; timestamp: number }>();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record.id !== "string" || !record.id.trim()) continue;
    const timestamp = maintenanceSummaryTimestamp(record.measuredAt);
    if (timestamp === null) continue;
    for (const measurement of Array.isArray(record.values) ? record.values : []) {
      const id = typeof measurement?.parameterId === "string" ? measurement.parameterId.trim() : "";
      if (!id || !Number.isFinite(measurement.value)) continue;
      const previous = latest.get(id);
      // Equal timestamps retain the first input, including duplicate values within one record.
      if (previous && previous.timestamp >= timestamp) continue;
      latest.set(id, { timestamp, result: { measurement, measuredAt: record.measuredAt, recordId: record.id } });
    }
  }
  const order = new Map<string, number>();
  for (const id of parameterOrder) {
    if (typeof id === "string" && id.trim() && !order.has(id.trim())) order.set(id.trim(), order.size);
  }
  return [...latest.entries()]
    .sort(([a], [b]) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size))
    .map(([, entry]) => entry.result);
}
