import { addDays, isRestCutoff, restCutoffTime, restLimit, startOfWeek, scheduleCalendar, scheduleCalendars, scheduleError, scheduleRange, scheduleSites } from "./schedule-calendar.mjs";
import {
  allocateRest, changePlans, changeSchedule, checkRestCapacity, digest,
  restDatesOf, rowVersion, scheduleProfiles, scheduleRows, updateProfiles, withRestDates,
} from "./schedule-rules.mjs";
import { readScheduleForecast } from "./schedule-forecast.mjs";

import { allowanceBook, grantKey, issueGrants, nextMonth } from "./schedule-allowance.mjs";
import { changeRest, readApplications } from "./schedule-requests.mjs";

// Weeks, monthly grants and requests stay out of public state. Only inbox
// creation and review update the existing private notification collection.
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

export function projectWeek(profiles, doc, calendar, previous, quotaFor, closeNext = false) {
  const { week, currentWeek } = calendar;
  if (week < currentWeek && doc.settled) return doc.rows;
  const saved = doc.retiredRows ? [...doc.rows,...doc.retiredRows] : doc.rows;
  const rows = scheduleRows(profiles, saved, { applyDefaults: !doc.settled });
  if (week > currentWeek && !closeNext) return rows;
  return allocateRest(rows, week, previous, week === currentWeek ? calendar.today : week, quotaFor);
}

function rowsForClient(week, members) {
  return members.map(member => {
    const row = withRestDates(member, restDatesOf(member));
    return { ...row, version: rowVersion(week, row) };
  });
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
    const inboxWrite = body?.action === "requestRest" || body?.action === "reviewRest";
    await client.query(inboxWrite ? "SELECT 1 FROM app_state WHERE id=$1 FOR UPDATE"
      : "SELECT 1 FROM app_state WHERE id=$1 FOR SHARE", [stateId]);
    const { rows: [state] } = await client.query("SELECT data->'personnel' AS personnel FROM app_state WHERE id=$1", [stateId]);
    if (rollover && !Array.isArray(state?.personnel)) {
      await client.query("COMMIT");
      return;
    }
    const actor = rollover ? null : refreshAuth(req, state || {});
    const admin = actor?.accessRole === "admin";
    const me = String(actor?.id ?? "");
    if (body && !["choose", "requestRest"].includes(body.action) && !admin) throw scheduleError(403, "只有管理员可以更改排班与计划");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('fishroom_staff_schedule'),hashtext($1))", [stateId]);
    const time = now();
    const calendars = scheduleCalendars(requestedWeek, range, time);
    const calendar = calendars[0];
    const { currentWeek, nextWeek, week } = calendar;
    if (body) {
      if (!["choose", "assign", "defaults", "savePlan", "removePlan", "adjustRest", "requestRest", "reviewRest"].includes(body.action) ||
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
    const month = calendar.today.slice(0, 7);
    const nextClosed = isRestCutoff(nextWeek,time);
    const {rows:[last]} = await client.query(`SELECT period FROM app_schedule_data
      WHERE state_id=$1 AND period BETWEEN 'rest-month:' AND $2 ORDER BY period DESC LIMIT 1`, [stateId,grantKey(month)]);
    const from = startOfWeek((last?.period.slice(-7) ?? month) + "-01");
    // Include split weeks, outstanding bookings and the latest grant. Do not
    // load private applications or all past months when browsing the roster.
    const saved = await client.query(`SELECT period,data FROM app_schedule_data WHERE state_id=$1 AND (
      period = ANY($2::text[]) OR (period >= $3 AND period < '3' AND (jsonb_array_length(data->'rows') > 0 OR data ? 'retiredRows'))
      OR (period < $4 AND data->>'settled'='false')) ORDER BY period`,
      [stateId, ["defaults", ...calendars.map(day => day.week), currentWeek, nextWeek, addDays(currentWeek,-7),
        last?.period ?? grantKey(month)], from, currentWeek]);
    const records = new Map(saved.rows.map(row => [row.period, row.data]));
    const prefs = records.get("defaults")?.profiles ?? [];
    const profiles = scheduleProfiles(state.personnel, prefs);
    if (!rollover && !profiles.some(profile => profile.id === me)) throw scheduleError(403, "账号未启用");
    const doc = key => records.get(key) ?? emptyWeek();
    const put = async (key, value) => {
      await savePeriod(client, stateId, key, value);
      records.set(key, value);
    };
    // Preserve old records without inventing attendance in an unsaved past
    // week. New automatic allocations run at Saturday noon or on recovery.
    for (const [key, value] of records) {
      if (key < currentWeek && !value.settled && value.rows?.length) {
        await put(key, { ...value, settled: true });
      }
    }
    const ledger = await issueGrants(profiles,records,calendar.today,put);
    const book = () => allowanceBook(records,ledger);
    const projected = key => scheduleRows(profiles,doc(key).rows,{applyDefaults:!doc(key).settled});
    for (const key of nextClosed ? [currentWeek,nextWeek] : [currentWeek]) {
      const value = doc(key);
      const rows = projectWeek(profiles,value,scheduleCalendar(key,time),doc(addDays(key,-7)).rows,
        book().quotaFor(key),key===nextWeek);
      if (!value.settled || digest(rows) !== digest(value.rows)) {
        // Keep past debits even if a login is disabled midweek. Future
        // reservations are released, and the person's column stays hidden.
        const active = new Set(rows.map(row=>row.id));
        const updated = { ...value, rows, settled:true };
        delete updated.retiredRows;
        if (key === currentWeek) {
          const retired = [...value.rows,...(value.retiredRows ?? [])]
            .filter(row=>!active.has(row.id))
            .map(row=>withRestDates(row,restDatesOf(row).filter(date=>date<calendar.today)))
            .filter(row=>row.restDates.length);
          if (retired.length) updated.retiredRows = retired;
        }
        await put(key, updated);
      }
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
          if (key < currentWeek || !value.rows?.length) continue;
          const before = projected(key);
          let rows = scheduleRows(people, value.rows, { applyDefaults: true });
          if (key === currentWeek || (key === nextWeek && nextClosed)) {
            rows = allocateRest(rows,key,doc(addDays(key,-7)).rows,calendar.today,book().quotaFor(key));
          }
          checkRestCapacity(rows, before);
          await put(key, { ...value, rows });
        }
        await put("defaults", { profiles: updated });
        change = body.changes;
      } else if (body.action === "choose" || body.action === "assign") {
        const before = projected(week);
        const rows = changeSchedule(before, calendar, actor, body, time);
        change = rows.find(row => row.id === (body.action === "choose" ? me : body.personId));
        book().checkChange(before.find(row=>row.id===change.id),change);
        await put(week, { ...doc(week), rows });
      } else if (inboxWrite || body.action === "adjustRest") {
        change = await changeRest({client,stateId,personnel:state.personnel,calendar,body,time,me,
          rows:projected(week),doc,put,book:book()});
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
    const currentPeople = weeks.find(item=>item.week===currentWeek)?.rows ?? rowsForClient(currentWeek,projected(currentWeek));
    const months = new Set([month, nextWeek.slice(0,7), addDays(nextWeek,6).slice(0,7)]);
    for (const {dates} of weeks) for (const date of dates) if (date.slice(0,7)>=month) months.add(date.slice(0,7));
    const accounts = book();
    const balances = profiles.filter(p=>admin || p.id===me).flatMap(p=>[...months].sort().map(m=>accounts.balance(p.id,m)));
    const applications = await readApplications(client,stateId,me,admin);
    const result = {
      currentRows:currentPeople, currentCapacity:capacity(currentPeople), balances, applications, nextClosed,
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
export function nextScheduleWake(time) {
  const { today, nextWeek } = scheduleCalendar(null,time);
  const saturday = restCutoffTime(nextWeek);
  return Math.min(saturday > time ? saturday : Infinity, Date.parse(nextWeek + "T00:00:00+08:00"),
    Date.parse(nextMonth(today.slice(0,7)) + "-01T00:00:00+08:00"));
}

export function startScheduleRollover({ pool, stateId, ensureSchema, report }) {
  async function run() {
    let delay;
    try {
      await ensureSchema();
      const wake = nextScheduleWake(Date.now());
      await settleScheduleWeek({ pool, stateId });
      delay = wake - Date.now();
    } catch (error) {
      report(error);
      delay = 5 * 60 * 1000;
    }
    setTimeout(run, Math.max(1000, delay)).unref?.();
  }
  void run();
}

export function createScheduleHandler({ pool, stateId, refreshAuth, readJson, sendJson, now }) {
  return async (req, res, url) => {
    if (url.pathname !== "/api/schedule") return false;
    try {
      if (!["GET", "POST"].includes(req.method)) throw scheduleError(405, "不支持的排班请求");
      const body = req.method === "POST" ? await readJson(req) : null;
      const result = await scheduleTransaction({ pool, stateId, refreshAuth, req, body, now,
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
