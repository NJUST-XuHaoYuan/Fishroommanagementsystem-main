import { createHmac } from "node:crypto";

// Business history stays with the customer archive even after logout, relink
// or Mini Program account deletion. A relink cannot mint a second reward.
export const DAILY_CHECKIN_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mini_daily_checkins (
    state_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    mini_customer_id UUID NOT NULL,
    business_day DATE NOT NULL,
    streak INTEGER NOT NULL CHECK (streak >= 1),
    points SMALLINT GENERATED ALWAYS AS (1 << LEAST(streak - 1, 5)) STORED,
    created_at TIMESTAMPTZ NOT NULL,
    CHECK (business_day = (created_at AT TIME ZONE 'Asia/Shanghai')::date),
    PRIMARY KEY (state_id, customer_id, business_day),
    UNIQUE (state_id, mini_customer_id, business_day)
  );
`;

// Same session and binding version guard for the shop, wallet and daily claim.
export function pointBindingKey(tokenHash, stateId, record) {
  return createHmac("sha256", tokenHash)
    .update(JSON.stringify([stateId, record.customer_id, record.reference, record.binding_revision])).digest("hex");
}

const reward = days => 2 ** Math.min(5, days - 1);
export function checkInView(status, bindingKey) {
  const claimed = status.today_streak != null;
  const limited = !claimed && status.already_signed;
  const days = status.today_streak ?? status.yesterday_streak ?? 0;
  return {
    day: status.day, bindingKey, claimed, limited, days, resetAfterMs: status.reset_after_ms,
    reward: limited ? 0 : reward(claimed ? days : days + 1),
    tomorrow: limited ? 1 : reward(claimed ? days + 1 : days + 2),
  };
}

export const HISTORY_SIZE = 24;
function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

// The cursor contains no customer data. An inclusive timestamp plus the count
// already read at that timestamp avoids dropping simultaneous transactions.
function historyCursor(current, bindingKey, direction, before, skip) {
  const position = before + "_" + skip;
  const tag = createHmac("sha256", current.tokenHash)
    .update(JSON.stringify(["history", bindingKey, direction, position])).digest("hex");
  return position + "_" + tag;
}

export function createPointActivity({ stateId, transaction, member, readPoints }) {
  async function checkIn(current, body) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 2 ||
        !Object.hasOwn(body, "day") || !Object.hasOwn(body, "bindingKey") ||
        typeof body.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.day) ||
        typeof body.bindingKey !== "string" || !/^[a-f0-9]{64}$/.test(body.bindingKey)) {
      fail(400, "签到信息不完整，请刷新后重试");
    }
    return transaction({ write: true }, async (client, state) => {
      const { customerId, bindingKey } = await member(client, state, current);
      if (bindingKey !== body.bindingKey) fail(409, "会员绑定已变化，请刷新后重试");
      // Sample the database clock once, *after* waiting for the account lock.
      // The echoed day can only veto stale submissions, never choose a day.
      const { rows: [row] } = await client.query(`
        WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS ts),
        instant AS (SELECT ts, (ts AT TIME ZONE 'Asia/Shanghai')::date AS day FROM stamp)
        INSERT INTO mini_daily_checkins(state_id, customer_id, mini_customer_id, business_day, streak, created_at)
        SELECT $1, $2, $3, i.day, COALESCE(y.streak, 0) + 1, i.ts
        FROM instant i LEFT JOIN mini_daily_checkins y
          ON y.state_id=$1 AND y.customer_id=$2 AND y.business_day=i.day-1
        WHERE to_char(i.day, 'YYYY-MM-DD')=$4
        ON CONFLICT DO NOTHING RETURNING points`, [stateId, customerId, current.id, body.day]);
      const summary = (await readPoints(client, [customerId], { checkInFor: current.id })).get(customerId);
      const checkIn = checkInView(summary.checkIn, bindingKey);
      if (!row && checkIn.day !== body.day) fail(409, "已过零点，请刷新后重新签到");
      if (!row && !checkIn.claimed && !checkIn.limited) fail(409, "签到状态已变化，请刷新后重试");
      return { checkIn, credited: row?.points ?? 0, points: summary.points };
    });
  }

  async function history(current, params) {
    const direction = params.get("direction") ?? "all";
    const cursor = params.get("cursor");
    if (!["all", "in", "out"].includes(direction) ||
        params.size > 2 || [...params.keys()].some(k => !["direction", "cursor"].includes(k) || params.getAll(k).length !== 1) ||
        (cursor !== null && !/^-?\d{1,16}_\d{1,9}_[a-f0-9]{64}$/.test(cursor))) {
      fail(400, "积分记录查询格式不正确");
    }
    return transaction({ write: false }, async (client, state) => {
      const { customerId, bindingKey } = await member(client, state, current);
      const [before, skip] = cursor ? cursor.split("_", 2).map(Number) : [null, 0];
      if (cursor && cursor !== historyCursor(current, bindingKey, direction, before, skip)) {
        fail(409, "会员信息或筛选条件已变化，请刷新后查看");
      }
      const { points, entries } = (await readPoints(client, [customerId], {
        history: { before, skip, direction },
      })).get(customerId);
      let nextCursor = "";
      if (entries.length > HISTORY_SIZE) {
        entries.length = HISTORY_SIZE;
        const last = entryTime(entries.at(-1));
        const used = entries.filter(row => entryTime(row) === last).length + (last === before ? skip : 0);
        nextCursor = historyCursor(current, bindingKey, direction, last, used);
      }
      return { points, entries, nextCursor };
    });
  }

  return { checkIn, history };
}

export const entryTime = entry => Date.parse(entry.createdAt) || 0;
