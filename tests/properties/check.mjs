// Seeded, replayable properties of the real domain functions. No DB or application config.
import assert from "node:assert/strict";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

function setting(name, fallback, min, max) {
  const value = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new RangeError(name + " must be an integer in [" + min + ", " + max + "]");
  }
  return Number(value);
}

export const seed = setting("FISHROOM_PROPERTY_SEED", 20270101, 0, 0xffffffff);
export const runs = setting("FISHROOM_PROPERTY_RUNS", 100, 1, 10000);
export const properties = new Map();

// A stream per (property, index) makes a case independent of test order and sample count.
function randomFor(id, index) {
  let x = seed ^ Math.imul(index + 1, 0x9e3779b1);
  for (const c of id) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
  return () => {
    x = (x + 0x6D2B79F5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Shrink the generator's decisions rather than editing business objects, preserving links,
// sums and valid preconditions even when a sequence becomes shorter.
function sample(generate, next, tape = []) {
  const draws = [];
  function int(lo, hi) {
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo > hi) throw new RangeError("bad bounds");
    const size = hi - lo + 1;
    const k = Math.min(tape[draws.length] ?? Math.floor(next() * size), size - 1);
    draws.push(k);
    return lo + k;
  }
  const pick = values => values[int(0, values.length - 1)];
  const bool = () => int(0, 1) === 1;
  const array = (n, draw) => Array.from({ length: n }, (_, i) => draw(i));
  return { input: generate({ int, bool, pick, array }), draws };
}

async function failure(check, input) {
  try {
    const result = await check(structuredClone(input));
    assert.equal(result, undefined, "properties must use assertions and not return a value");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error), { cause: error });
  }
}

function signature(error) {
  const stack = error.stack?.replaceAll("\\", "/").split("\n");
  const location = stack?.find(line => line.includes("tests/properties/") || line.includes("tests/history.properties.test.mjs"));
  return [error.name, error.code, error.operator, location].join("/");
}

async function shrink(id, index, generate, check, initial, initialError) {
  let best = initial, error = initialError, remaining = 100;
  for (let i = 0; i < best.draws.length && remaining > 0; i++) {
    // Try the smallest choice first. If it passes, bisect the distance to
    // the last known failure. Only keep candidates that fail at the same check.
    let lo = 0, hi = best.draws[i];
    while (lo < hi && remaining-- > 0) {
      const k = lo === 0 ? 0 : Math.floor((lo + hi) / 2);
      const tape = best.draws.slice();
      tape[i] = k;
      const smaller = sample(generate, () => 0, tape);
      const candidate = await failure(check, smaller.input);
      if (candidate && signature(candidate) === signature(initialError)) {
        best = smaller;
        error = candidate;
        hi = k;
      } else {
        lo = k + 1;
      }
    }
  }
  return { id, index, input: best.input, error };
}

export async function checkCase(id, index, generate, check) {
  const item = sample(generate, randomFor(id, index));
  const error = await failure(check, item.input);
  if (error) return shrink(id, index, generate, check, item, error);
}

export function property(id, title, generate, check, examples = []) {
  assert.match(id, /^[A-Z]+\d+$/);
  assert(title.trim() && typeof generate === "function" && typeof check === "function");
  assert(Array.isArray(examples));
  assert(!properties.has(id), "duplicate property " + id);
  properties.set(id, { title, generate, check, examples });
}

function replayCommand(id, count) {
  const entry = fileURLToPath(new URL("../history.properties.test.mjs", import.meta.url));
  const path = relative(process.cwd(), entry);
  const arg = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
  return "FISHROOM_PROPERTY_SEED=" + seed + " FISHROOM_PROPERTY_RUNS=" + count +
    " node --test --test-name-pattern='^" + id + " ' -- " + arg;
}

// Register only after all UI modules have finished loading. A filtered rerun
// must see the same inputs as a complete run, including async properties.
export function registerProperties() {
  const completed = { properties: 0, fixed: 0, generated: 0 };
  for (const [id, { title, generate, check, examples }] of properties) test(id + " " + title, async () => {
    for (const [index, input] of examples.entries()) {
      const error = await failure(check, input);
      if (error) throw new Error(id + " 固定样例 " + (index + 1) + " " + JSON.stringify(input) +
        "\n" + replayCommand(id, 1), { cause: error });
      completed.fixed++;
    }
    for (let i = 0; i < runs; i++) {
      const result = await checkCase(id, i, generate, check);
      if (!result) {
        completed.generated++;
        continue;
      }
      throw new Error([
        id + " 第 " + (i + 1) + " 轮，缩减后的反例 " + JSON.stringify(result.input),
        replayCommand(id, i + 1),
      ].join("\n"), { cause: result.error });
    }
    completed.properties++;
  });
  return completed;
}
