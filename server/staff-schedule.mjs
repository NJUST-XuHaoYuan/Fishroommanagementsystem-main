import { addDays, isRestCutoff, restCutoffTime, restLimit, startOfWeek, scheduleCalendar, scheduleCalendars, scheduleError, scheduleRange, scheduleSites } from "./schedule-calendar.mjs";
import {
  allocateRest, changePlans, changeSchedule, checkRestCapacity, digest,
  restDatesOf, rowVersion, scheduleProfiles, scheduleRows, signalSchedule, updateProfiles, withRestDates,
} from "./schedule-rules.mjs";
import { readScheduleForecast } from "./schedule-forecast.mjs";

import { allowanceBook, grantKey, issueGrants, nextMonth } from "./schedule-allowance.mjs";
import { changeNeeds, changeStandards, checkCoverage, standardsFor, standardsKey, workForWeek } from "./schedule-staffing.mjs";
import { ensureRotaMonths } from "./schedule-month.mjs";
import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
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
export async function savePeriod(client, stateId, period, data) {
  await client.query(`INSERT INTO app_schedule_data (state_id,period,data) VALUES ($1,$2,$3::jsonb)
    ON CONFLICT (state_id,period) DO UPDATE SET data=excluded.data, updated_at=clock_timestamp()
    WHERE app_schedule_data.data IS DISTINCT FROM excluded.data`, [stateId, period, JSON.stringify(data)]);
}

export function projectWeek(profiles, doc, calendar, previous, quotaFor, closeNext = false, work = undefined) {
  const { week, currentWeek } = calendar;
  if (week < currentWeek && doc.settled) return doc.rows;
  const saved = doc.retiredRows ? [...doc.rows,...doc.retiredRows] : doc.rows;
  const rows = scheduleRows(profiles, saved, { applyDefaults: !doc.settled });
  if (week > currentWeek && !closeNext) return rows;
  // A settled, assigned employee who could not be placed at the cutoff stays
  // available for coordination. A read or withdrawal of a wish is never a shift edit.
  return allocateRest(rows, week, previous, week === currentWeek ? calendar.today : week, quotaFor, work,
    doc.settled ? saved : []);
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
    if (body && !["choose", "signal", "requestRest"].includes(body.action) && !admin) throw scheduleError(403, "只有管理员可以更改排班与计划");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('fishroom_staff_schedule'),hashtext($1))", [stateId]);
    const time = now();
    const calendars = scheduleCalendars(requestedWeek, range, time);
    const calendar = calendars[0];
    const { currentWeek, nextWeek, week } = calendar;
    if (body) {
      if (!["choose", "assign", "signal", "standards", "needs", "defaults", "savePlan", "removePlan", "adjustRest", "requestRest", "reviewRest"].includes(body.action) ||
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
      period = ANY($2::text[]) OR (period >= $3 AND period < '3' AND (period < $5 OR jsonb_array_length(data->'rows') > 0 OR data ? 'retiredRows'))
      OR (period < $4 AND data->>'settled'='false')) ORDER BY period`,
      [stateId, ["defaults", standardsKey, ...calendars.map(day => day.week), currentWeek, nextWeek, addDays(currentWeek,-7),
        last?.period ?? grantKey(month)], from, currentWeek, nextMonth(nextMonth(month))+"-01"]);
    const records = new Map(saved.rows.map(row => [row.period, row.data]));
    const prefs = records.get("defaults")?.profiles ?? [];
    const cycle = records.get("defaults")?.cycle;
    const profiles = scheduleProfiles(state.personnel, prefs, cycle);
    // Non-participants still see the shared board. Admin privileges and
    // membership are independent, but self-service is only for roster members.
    if (!rollover && !state.personnel.some(p=>String(p.id)===me && me && isPersonnelAccountEnabled(p))) {
      throw scheduleError(403, "账号未启用");
    }
    if (body && ["choose","signal","requestRest"].includes(body.action) && !profiles.some(p=>p.id===me)) {
      throw scheduleError(403,"你不在排班名单内");
    }
    const effective = cycle?.start > calendar.today ? cycle.start : calendar.today;
    const editable = {...calendar,today:effective};
    const doc = key => records.get(key) ?? emptyWeek();
    const history = records.get(standardsKey) ?? {};
    const work = key => workForWeek(history,doc(key),key);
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
    await ensureRotaMonths(profiles,records,calendar.today,put);
    const ledger = await issueGrants(profiles,records,calendar.today,put,cycle?.start.slice(0,7));
    const book = () => allowanceBook(records,ledger,calendar.today);
    const projected = key => {
      const value = doc(key);
      const members = value.retiredRows ? [...value.retiredRows,...value.rows] : value.rows;
      return scheduleRows(profiles,members,{applyDefaults:!value.settled});
    };
    for (const key of nextClosed ? [currentWeek,nextWeek] : [currentWeek]) {
      const value = doc(key);
      const rows = cycle ? projected(key) : projectWeek(profiles,value,scheduleCalendar(key,time),doc(addDays(key,-7)).rows,
        book().quotaFor(key),key===nextWeek,work(key));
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
        const people = scheduleProfiles(state.personnel, updated, cycle);
        for (const [key, value] of records) {
          if (key < currentWeek || !value.rows?.length) continue;
          const before = projected(key);
          let rows = scheduleRows(people, value.rows, { applyDefaults: true });
          if (!cycle && (key === currentWeek || (key === nextWeek && nextClosed))) {
            rows = allocateRest(rows,key,doc(addDays(key,-7)).rows,calendar.today,book().quotaFor(key),work(key),before);
          }
          checkRestCapacity(rows, before);
          if (cycle) checkCoverage(before,rows,work(key),{...scheduleCalendar(key,time),today:effective});
          await put(key, { ...value, rows });
        }
        await put("defaults", { ...records.get("defaults"), profiles: updated });
        change = body.changes;
      } else if (body.action === "standards") {
        const updated=changeStandards(history,editable,body);
        await put(standardsKey,updated);
        change={siteId:body.siteId,early:body.early,late:body.late,date:effective};
      } else if (body.action === "needs") {
        const needs=changeNeeds(history,doc(week),editable,body);
        await put(week,{...doc(week),needs});
        change={siteId:body.siteId,date:body.date,custom:body.custom,early:body.early,late:body.late};
      } else if (["choose","signal","assign"].includes(body.action)) {
        const before = projected(week);
        if (body.action !== "assign") {
          const pending = await client.query(`SELECT 1 FROM app_schedule_data WHERE state_id=$1
            AND period LIKE 'rest-request:%' AND data->>'personId'=$2 AND data->>'week'=$3
            AND data->>'status'='pending' LIMIT 1`, [stateId,me,week]);
          if (pending.rowCount) conflict("本周已有调休待审批，请先处理申请");
        }
        const rows = body.action === "signal" ? signalSchedule(before,editable,me,body) :
          changeSchedule(before, editable, actor, body, time);
        if (body.action === "choose" || (cycle && body.action === "assign")) checkCoverage(before,rows,work(week),editable);
        change = rows.find(row => row.id === (body.action === "assign" ? body.personId : me));
        await put(week, { ...doc(week), rows });
      } else if (inboxWrite || body.action === "adjustRest") {
        change = await changeRest({client,stateId,personnel:state.personnel,calendar:editable,body,time,me,
          rows:projected(week),doc,put,book:book(),work:work(week)});
      } else {
        const { demand,...plan }=body;
        const plans = changePlans(doc(week).plans, editable, plan, projected(week));
        const updated={...doc(week),plans};
        if (demand!==undefined) {
          if (body.action!=="savePlan" || !demand || typeof demand!=="object" || Array.isArray(demand) ||
              Object.keys(demand).some(k=>!["early","late","expected"].includes(k))) {
            throw scheduleError(400,"请核对同时设置的当天人手");
          }
          updated.needs=changeNeeds(history,doc(week),editable,{...demand,siteId:body.siteId,date:body.date,custom:true});
        }
        await put(week,updated);
        change = { date: body.date, siteId: body.siteId, planId: body.planId || body.requestId, demand };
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
      const earlier = doc(week).earlier;
      return { week, dates, rows: rowsForClient(week, rows), capacity: capacity(rows), plans,
        ...(earlier && {earlier:{until:earlier.until,rows:rowsForClient(week,earlier.rows),capacity:capacity(earlier.rows)}}) };
    });
    const next = weeks.find(item => item.week === nextWeek);
    const nextPeople = next ? next.rows : rowsForClient(nextWeek, projected(nextWeek));
    const currentPeople = weeks.find(item=>item.week===currentWeek)?.rows ?? rowsForClient(currentWeek,projected(currentWeek));
    const months = new Set([ledger.month, nextWeek.slice(0,7), addDays(nextWeek,6).slice(0,7)]
      .filter(m=>m>=ledger.month));
    if (cycle) months.add(records.get("defaults").cycle.through);
    for (const {dates} of weeks) for (const date of dates) if (date.slice(0,7)>=ledger.month) months.add(date.slice(0,7));
    const accounts = book();
    const balances = profiles.filter(p=>admin || p.id===me).flatMap(p=>[...months].sort().map(m=>accounts.summary(p.id,m)));
    const applications = await readApplications(client,stateId,me,admin);
    const coverage = {};
    for (const key of new Set([...weeks.map(w=>w.week),currentWeek,nextWeek])) {
      const {needs,plans} = work(key);
      // Loaded weeks already contain the plans. Keep current and next week
      // available for a request even while browsing a distant month.
      coverage[key] = weeks.some(w=>w.week===key) ? {needs} : {needs,plans};
    }
    const result = {
      coverage, standards:standardsFor(history,effective),
      ...(cycle && {rotaStart:cycle.start, plannedThrough:records.get("defaults").cycle.through}),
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
