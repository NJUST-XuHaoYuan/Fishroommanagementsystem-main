// Long clips are split into at most three windows. The first pass only sees
// the anchors. Pick additional neighbours of its findings before a second,
// independent pass; never feed the first assessment or user's text to it.
function expandWindow(raw, points, nearby) {
  const row = raw?.observations?.[0] ?? raw;
  const ranks = new Map();
  const add = (number, weight) => {
    const i = number - 1;
    if (Number.isInteger(number) && nearby[i]) ranks.set(i, Math.max(ranks.get(i) ?? 0, weight));
  };
  for (const [key, items] of Object.entries(row?.areas || {})) {
    for (const item of [items].flat()) {
      if (!["possible", "seen"].includes(item?.level) || !Array.isArray(item.frames)) continue;
      // Give each affected area a representative time before taking repeats.
      item.frames.forEach((frame, i) => add(frame, (key === "motion" ? 6 : 5) - (i ? 3 : 0)));
    }
  }
  if (["rim", "asymmetric", "possible"].includes(row?.profile) ||
      ["bubble", "cloudy", "blood"].includes(row?.surface)) add(row.eyeFrame, 5);
  // Even when no sign was flagged, inspect the neighbouring moments in two
  // separated parts of this window rather than relying on isolated poses.
  if (ranks.size < 2) {
    for (const i of [2, 6, 4, 1, 3, 5, 7, 8]) {
      if (ranks.size >= 2) break;
      add(i, 1);
    }
  }
  const extra = [...ranks].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([i]) => nearby[i]);
  if (!extra.length) return { raw, points };
  const expanded = [...points, ...extra].sort((a, b) => a.at - b.at);
  // The original indices refer only to the first pass. Reject an invalid
  // index even if the expanded list happens to have an entry there.
  const index = n => Number.isInteger(n) && n > 0 && n <= points.length ?
    expanded.indexOf(points[n - 1]) + 1 : 0;
  const shift = item => Array.isArray(item) ? item.map(shift) :
    Array.isArray(item?.frames) ? { ...item, frames: item.frames.map(index) } : item;
  const remap = item => ({ ...item, eyeFrame: index(item?.eyeFrame),
    areas: Object.fromEntries(Object.entries(item?.areas || {}).map(([key, value]) => [key, shift(value)])) });
  return { raw: Array.isArray(raw?.observations) ? { ...raw, observations: raw.observations.map(remap) } : remap(raw),
    points: expanded };
}

export async function inspectMedia({ frames, dialogue, read, signal, wholePrompt, detailPrompt, parse }) {
  const { timeline, nearby = [] } = dialogue;
  const count = Math.ceil(frames.length / 8);
  const images = list => list.map(({ frame }) => ({
    type: "image_url", image_url: { url: "data:image/jpeg;base64," + frame },
  }));
  const inspect = async window => {
    const start = window * 8;
    const points = frames.slice(start, start + 8).map((frame, i) => ({ frame, at: timeline[start + i] }));
    const at = timeline.slice(start, start + 8);
    const whole = () => read(wholePrompt(points.length, at), images(points), signal, 4500);
    const detail = selected => read(detailPrompt(selected.length), images(selected), signal, 4200)
      .catch(() => null);
    let raw, second, chosen = points;
    if (nearby.length) {
      raw = await whole();
      const review = expandWindow(raw, points, nearby.slice(start, start + 8));
      raw = review.raw;
      chosen = review.points;
      second = await detail(chosen);
    } else {
      [raw, second] = await Promise.all([whole(), detail(points)]);
    }
    const times = at.length ? chosen.map(p => p.at) : [];
    const result = parse(raw, chosen.length, times, second);
    if (count > 1) {
      const label = "视频第 " + (window + 1) + " 段";
      for (const item of result.scans) item.source = label;
      for (const record of result.records) record.ref = record.ref.replace(/^视频/, label);
    }
    return { ...result, times };
  };
  // Two concurrent vision calls at most, even on a three minute clip.
  const parts = [];
  for (let i = 0; i < count; i += 2) {
    signal.throwIfAborted();
    if (i + 1 < count && nearby.length) parts.push(...await Promise.all([inspect(i), inspect(i + 1)]));
    else {
      parts.push(await inspect(i));
      if (i + 1 < count) parts.push(await inspect(i + 1));
    }
  }
  const records = parts.flatMap(p => p.records);
  const scans = parts.flatMap(p => p.scans);
  const times = parts.flatMap(p => p.times).sort((a, b) => a - b);
  const missed = parts.flatMap((p, i) => p.quality === "unrelated" ? [i + 1] : []);
  const quality = !records.length ? "unrelated" : parts.every(p => p.quality === "clear") ? "clear" : "limited";
  return { quality, records, scans, times, missed: count > 1 ? missed : [] };
}
