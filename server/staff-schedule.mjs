import { addDays, restLimit, scheduleCalendar, scheduleCalendars, scheduleError, scheduleRange, scheduleSites } from "./schedule-calendar.mjs";
import {
  allocateRest, changePlans, changeSchedule, checkRestCapacity, digest,
  rowVersion, scheduleProfiles, scheduleRows, updateProfiles,
} from "./schedule-rules.mjs";
import { readScheduleForecast } from "./schedule-forecast.mjs";

// Independent data: no public state key, app_state revision churn or salary / HR data.
export const STAFF_SCHEDULE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS app_schedule_data (
    state_id text NOT NULL, period text NOT NULL,
    data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id,period)
  );
  CREATE TABLE IF NOT EXISTS app_schedule_events (
    state_id text NOT NULL, request_id text NOT NULL,
    actor_id text NOT NULL, action text NOT NULL, week_start date NOT NULL,
    fingerprint text NOT NULL, change jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, request_id)
  );
`;

const emptyWeek = () => ({ rows: [], plans: [], settled: false });
const conflict = message => { throw scheduleError(409, message); };
async function savePeriod(client, stateId, period, data) {
  await client.query(`INSERT INTO app_schedule_data (state_id,period,data) VALUES ($1,$2,$3::jsonb)
    ON CONFLICT (state_id,period) DO UPDATE SET data=excluded.data, updated_at=clock_timestamp()
    WHERE app_schedule_data.data IS DISTINCT FROM excluded.data`, [stateId, period, JSON.stringify(data)]);
}

export function projectWeek(profiles, doc, calendar, previous) {
  const { week, currentWeek } = calendar;
  if (week < currentWeek && doc.settled) return doc.rows;
  const rows = scheduleRows(profiles, doc.rows, { applyDefaults: !doc.settled });
  if (week > currentWeek) return rows;
  return allocateRest(rows, week, previous, doc.settled && week === currentWeek ? calendar.today : week);
}

function rowsForClient(week, members) {
  return members.map(row => ({ ...row, version: rowVersion(week, row) }));
}

function capacity(rows) {
  return Object.fromEntries(scheduleSites.map(siteId => {
    const size = rows.filter(row => row.siteId === siteId).length;
    return [siteId, { limit: restLimit(size), joiningLimit: restLimit(size + 1), leavingLimit: restLimit(size - 1 > 0 ? size - 1 : 0) }];
  }));
}

// Only roster operations take this advisory lock. Always lock the main record
// first for authorization on writes, then re-read the roster and capacity.
// Opening a new week settles all sites together once, including missed rollovers.
export function scheduleTransaction(options) {
  return runTransaction(options, false);
}

// Internal timer has no actor, request body, selected date or view into the board.
// It shares the same lock and allocation as the fallback on the first read.
export function settleScheduleWeek({ pool, stateId, now }) {
  return runTransaction({ pool, stateId, now }, true);
}

async function runTransaction({ pool, stateId, refreshAuth, req, requestedWeek, range, body, now = Date.now }, rollover) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Lock in a separate statement. A lateral JSON expansion can otherwise
    // retain the pre-wait personnel snapshot after a concurrent role revocation.
    await client.query("SELECT 1 FROM app_state WHERE id=$1 FOR SHARE", [stateId]);
    const { rows: [state] } = await client.query("SELECT data->'personnel' AS personnel FROM app_state WHERE id=$1", [stateId]);
    if (rollover && !Array.isArray(state?.personnel)) {
      await client.query("COMMIT");
      return;
    }
    const actor = rollover ? null : refreshAuth(req, state || {});
    const admin = actor?.accessRole === "admin";
    const me = String(actor?.id ?? "");
    if (body && body.action !== "choose" && !admin) throw scheduleError(403, "只有管理员可以更改排班与计划");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('fishroom_staff_schedule'),hashtext($1))", [stateId]);
    const time = now();
    const calendars = scheduleCalendars(requestedWeek, range, time);
    const calendar = calendars[0];
    const { currentWeek, nextWeek, week } = calendar;
    if (body) {
      if (!["choose", "assign", "defaults", "savePlan", "removePlan"].includes(body.action) ||
          typeof body.requestId !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(body.requestId) || body.week !== week) {
        throw scheduleError(400, "排班操作或提交编号无效");
      }
      const seen = await client.query("SELECT actor_id, fingerprint FROM app_schedule_events WHERE state_id=$1 AND request_id=$2",
        [stateId, body.requestId]);
      if (seen.rowCount) {
        if (seen.rows[0].actor_id !== me || seen.rows[0].fingerprint !== digest(body)) conflict("提交编号已经使用，请重新操作");
        await client.query("COMMIT");
        return { replayed: true };
      }
    }
    const saved = await client.query(`SELECT period,data FROM app_schedule_data
      WHERE state_id=$1 AND (period = ANY($2::text[]) OR (
        period <> 'defaults' AND data->>'settled'='false' AND (period<$3 OR $4::boolean)
      )) ORDER BY period`, [stateId, ["defaults", ...calendars.map(day => day.week), currentWeek, nextWeek, addDays(currentWeek, -7)],
      currentWeek, body?.action === "defaults"]);
    const records = new Map(saved.rows.map(row => [row.period, row.data]));
    const prefs = records.get("defaults")?.profiles ?? [];
    const profiles = scheduleProfiles(state.personnel, prefs);
    if (!rollover && !profiles.some(profile => profile.id === me)) throw scheduleError(403, "账号未启用");
    const doc = key => records.get(key) ?? emptyWeek();
    const put = async (key, value) => {
      await savePeriod(client, stateId, key, value);
      records.set(key, value);
    };
    const projected = (key, people = profiles) => projectWeek(people, doc(key), scheduleCalendar(key, time), doc(addDays(key, -7)).rows);
    // Future weeks never contain automatically chosen rest days. A plan-only
    // past week with no schedule history must not invent attendance.
    for (const [key, value] of records) {
      if (key < currentWeek && !value.settled && value.rows?.length) {
        await put(key, { ...value, rows: allocateRest(value.rows, key, doc(addDays(key,-7)).rows), settled: true });
      }
    }
    const current = doc(currentWeek);
    const finalized = projected(currentWeek);
    if (!current.settled || digest(finalized) !== digest(current.rows)) {
      await put(currentWeek, { ...current, rows: finalized, settled: true });
    }
    if (rollover) {
      await client.query("COMMIT");
      return;
    }
    if (body) {
      let change;
      if (body.action === "defaults") {
        const updated = updateProfiles(profiles, prefs, body);
        const people = scheduleProfiles(state.personnel, updated);
        for (const [key, value] of records) {
          if (key === "defaults" || key < currentWeek || !value.rows.length) continue;
          const before = projected(key);
          let rows = scheduleRows(people, value.rows, { applyDefaults: true });
          if (key === currentWeek) rows = allocateRest(rows, key, doc(addDays(key, -7)).rows, calendar.today);
          checkRestCapacity(rows, before);
          await put(key, { ...value, rows });
        }
        await put("defaults", { profiles: updated });
        change = body.changes;
      } else if (body.action === "choose" || body.action === "assign") {
        const rows = changeSchedule(projected(week), calendar, actor, body);
        await put(week, { ...doc(week), rows });
        change = rows.find(row => row.id === (body.action === "choose" ? me : body.personId));
      } else {
        const plans = changePlans(doc(week).plans, calendar, body);
        await put(week, { ...doc(week), plans });
        change = { date: body.date, siteId: body.siteId, planId: body.planId || body.requestId };
      }
      await client.query(`INSERT INTO app_schedule_events
        (state_id,request_id,actor_id,action,week_start,fingerprint,change) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [stateId, body.requestId, me, body.action, week, digest(body), JSON.stringify(change)]);
      await client.query("COMMIT");
      return { replayed: false };
    }
    const weeks = calendars.map(({ week, dates }) => {
      // Past weeks without a snapshot intentionally have no staff. Never fill
      // them with the current roster just because the user scrolled back.
      const rows = week < currentWeek ? doc(week).rows : projected(week);
      const plans = doc(week).plans.map(plan => ({ ...plan, version: digest(plan) }));
      return { week, dates, rows: rowsForClient(week, rows), capacity: capacity(rows), plans };
    });
    const next = weeks.find(item => item.week === nextWeek);
    const nextPeople = next ? next.rows : rowsForClient(nextWeek, projected(nextWeek));
    const result = {
      ...calendar, me, admin, ...weeks[0], ...(range ? { weeks } : {}),
      nextRows: week === nextWeek ? undefined : nextPeople, nextCapacity: next?.capacity ?? capacity(nextPeople),
      ...(admin ? { profiles, defaultsVersion: digest(profiles) } : {}),
    };
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

// The process may be down at midnight, so also settle on startup. Overlapping
// instances are safe. A failed run is retried without blocking server health.
export function startScheduleRollover({ pool, stateId, ensureSchema, report }) {
  async function run() {
    let delay;
    try {
      await ensureSchema();
      const monday = scheduleCalendar().nextWeek;
      await settleScheduleWeek({ pool, stateId });
      delay = Date.parse(monday + "T00:00:00+08:00") - Date.now();
    } catch (error) {
      report(error);
      delay = 5 * 60 * 1000;
    }
    setTimeout(run, Math.max(1000, delay)).unref?.();
  }
  void run();
}

export function createScheduleHandler({ pool, stateId, refreshAuth, readJson, sendJson }) {
  return async (req, res, url) => {
    if (url.pathname !== "/api/schedule") return false;
    try {
      if (!["GET", "POST"].includes(req.method)) throw scheduleError(405, "不支持的排班请求");
      const body = req.method === "POST" ? await readJson(req) : null;
      const result = await scheduleTransaction({ pool, stateId, refreshAuth, req, body,
        requestedWeek: body ? body.week : url.searchParams.get("week"),
        range: body ? undefined : scheduleRange(url.searchParams) });
      if (!body) {
        // Read the large order/stock projection once, outside the roster lock.
        const weeks = result.weeks ?? [result];
        const forecast = await readScheduleForecast(pool, stateId, result.week, weeks.at(-1).dates[6]);
        for (const entry of weeks) {
          entry.forecast = forecast.filter(row => row.date >= entry.week && row.date <= entry.dates[6]);
        }
        result.forecast = weeks[0].forecast;
      }
      sendJson(req, res, 200, { ok: true, ...result });
    } catch (error) {
      const status = req._bodyLimitExceeded ? 413 : [400,403,405,409,415].includes(error?.statusCode) ? error.statusCode : 500;
      const message = error?.schedule ? error.message : status === 403 ? "账号权限已变化，请重新登录"
        : status === 500 ? "排班服务暂时不可用，请稍后刷新" : "排班请求格式或大小有误";
      if (status === 500) console.warn("[schedule]", /^[A-Z0-9_]{2,32}$/.test(error?.code || "") ? error.code : "UNEXPECTED");
      sendJson(req, res, status, { ok: false, error: message });
    }
    return true;
  };
}
