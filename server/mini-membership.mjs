import { createHash, randomBytes } from "node:crypto";
import { createMembershipPointReader, MINI_GIFT_POINTS_SCHEMA } from "./mini-membership-points.mjs";
import { FISH_ANALYSIS_SCHEMA } from "./fish-analysis-schema.mjs";
import { DAILY_CHECKIN_SCHEMA, checkInView, pointBindingKey } from "./mini-points-activity.mjs";
import { availableVoucherSql } from "./customer-vouchers.mjs";
import { POINTS_SHOP_SCHEMA } from "./mini-points-shop.mjs";
import { createMiniPointRequests, MINI_POINT_REQUESTS_SCHEMA } from "./mini-point-requests.mjs";
import { createMiniMembershipRelinks, MINI_MEMBERSHIP_RELINKS_SCHEMA } from "./mini-membership-relinks.mjs";
import { createApplicationMatcher, mobileKey } from "./mini-application-matches.mjs";
import { STORED_VALUE_SCHEMA } from "./customer-stored-value.mjs";

export const MINI_MEMBERSHIP_PRIVACY_VERSION = "2026-12-22";
// Both versions collect the same four contact fields. Keep the released client
// working and require a fresh application reference for reviews of either one.
const CONTACT_VERSIONS = new Set(["2026-12-15", MINI_MEMBERSHIP_PRIVACY_VERSION]);
const NICKNAME_PRIVACY_VERSION = "2026-12-11";
const LEGACY_MEMBERSHIP_PRIVACY_VERSION = "2026-12-10";
export const MAX_ORDER_POINTS = 1_000_000;

export class MembershipError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

const schema = `
  CREATE TABLE IF NOT EXISTS mini_memberships (
    mini_customer_id UUID PRIMARY KEY REFERENCES mini_customers(id) ON DELETE CASCADE,
    state_id TEXT NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    existing_customer BOOLEAN,
    consent_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'rejected')),
    customer_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_at TIMESTAMPTZ,
    reviewed_by TEXT,
    CHECK ((status = 'active') = (customer_id IS NOT NULL))
  );
  ALTER TABLE mini_memberships
    ALTER COLUMN existing_customer DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS application_wechat TEXT,
    ADD COLUMN IF NOT EXISTS application_phone TEXT,
    ADD COLUMN IF NOT EXISTS application_address TEXT;
  -- Issue once per mini account, not per application reference or customer
  -- file. PostgreSQL allocates existing rows on migration and concurrent
  -- inserts atomically. Unapproved applications never expose this number.
  ALTER TABLE mini_memberships ADD COLUMN IF NOT EXISTS member_serial INTEGER
    GENERATED ALWAYS AS IDENTITY (MINVALUE 10000001 MAXVALUE 99999999 NO CYCLE);
  CREATE UNIQUE INDEX IF NOT EXISTS mini_memberships_serial_unique ON mini_memberships (member_serial);
  CREATE UNIQUE INDEX IF NOT EXISTS mini_memberships_customer_unique
    ON mini_memberships (state_id, customer_id) WHERE status = 'active';
  CREATE INDEX IF NOT EXISTS mini_memberships_pending_idx
    ON mini_memberships (state_id, created_at) WHERE status = 'pending';
  CREATE TABLE IF NOT EXISTS mini_order_point_awards (
    state_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    points INTEGER NOT NULL CHECK (points BETWEEN 1 AND ${MAX_ORDER_POINTS}),
    granted_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (state_id, order_id)
  );
  CREATE INDEX IF NOT EXISTS mini_order_point_awards_customer_idx
    ON mini_order_point_awards (state_id, customer_id, created_at DESC);
  ${MINI_GIFT_POINTS_SCHEMA}
  ${DAILY_CHECKIN_SCHEMA}
  ${FISH_ANALYSIS_SCHEMA}
  ${POINTS_SHOP_SCHEMA}
  ${MINI_POINT_REQUESTS_SCHEMA}
  ${MINI_MEMBERSHIP_RELINKS_SCHEMA}
  ${STORED_VALUE_SCHEMA}
`;

const reference = () => randomBytes(8).toString("hex").toUpperCase();

export async function readMembershipBody(req, readBody, maxBytes = 2048) {
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
    throw new MembershipError(415, "请求格式不正确");
  }
  try {
    const body = JSON.parse(await readBody(req, maxBytes));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch (_) { /* Invalid JSON or request size. */ }
  throw new MembershipError(400, "请求格式不正确");
}

function applicationField(input, limit, label) {
  const value = typeof input === "string" ? input.trim() : "";
  if (!value || [...value].length > limit || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new MembershipError(400, "请填写 " + limit + " 字以内的" + label);
  }
  return value;
}

export function applicationInput(body) {
  const name = applicationField(body.name, 60, "昵称");
  // Older published clients obtained consent for a nickname only.
  const legacy = body.privacyVersion === LEGACY_MEMBERSHIP_PRIVACY_VERSION && typeof body.existingCustomer === "boolean";
  if (legacy || body.privacyVersion === NICKNAME_PRIVACY_VERSION) {
    if (Object.keys(body).some(key => !["name", "privacyVersion", "existingCustomer"].includes(key))) {
      throw new MembershipError(400, "请阅读并同意最新会员隐私说明");
    }
    return { name, existingCustomer: legacy ? body.existingCustomer : null };
  }
  if (!CONTACT_VERSIONS.has(body.privacyVersion)) {
    throw new MembershipError(400, "请阅读并同意最新会员隐私说明");
  }
  if (Object.keys(body).some(key => !["name", "wechat", "phone", "address", "privacyVersion"].includes(key))) {
    throw new MembershipError(400, "会员申请字段不正确");
  }
  const wechat = applicationField(body.wechat, 64, "微信号");
  if (!/^[A-Za-z0-9_-]+$/.test(wechat) || !/[A-Za-z0-9]/.test(wechat)) {
    throw new MembershipError(400, "请填写有效的微信号");
  }
  const phone = applicationField(body.phone, 32, "手机号");
  if (!/^\+?[0-9 ()-]+$/.test(phone) || !mobileKey(phone, false)) {
    throw new MembershipError(400, "请填写有效的手机号");
  }
  const address = applicationField(typeof body.address === "string" ? body.address.replace(/[\r\n]+/g, " ") : "", 300, "收货地址");
  return { name, wechat, phone, address, existingCustomer: null };
}

export function createMiniMemberships({ pool, stateId, appId, calculateOrderPoints }) {
  const readPoints = createMembershipPointReader(stateId, calculateOrderPoints);
  const pointRequests = createMiniPointRequests({ stateId, activeMembers, findGift, grantGift });
  const relinks = createMiniMembershipRelinks({ stateId, appId });
  let schemaReady;
  async function ensureSchema(ensureMiniAuthSchema) {
    if (!schemaReady) schemaReady = (async () => {
      await ensureMiniAuthSchema();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(732684121)");
        await client.query(schema);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    })().catch((error) => { schemaReady = null; throw error; });
    return schemaReady;
  }

  async function customerMembership(miniCustomerId, tokenHash, summaryOnly = false) {
    const { rows: [row] } = await pool.query(`SELECT name, status, reference, customer_id,
        COALESCE(extract(epoch FROM reviewed_at)::text, '') AS binding_revision, 'MF' || member_serial::text AS "memberNo"
      FROM mini_memberships WHERE state_id = $1 AND mini_customer_id = $2`, [stateId, miniCustomerId]);
    if (!row) return null;
    const { name, reference, status, customer_id: customerId } = row;
    const { points, entries, checkIn } = status === "active"
      ? (await readPoints(pool, [customerId], summaryOnly ? { checkInFor: miniCustomerId } : { dailyEntries: true })).get(customerId)
      : { points: 0, entries: [] };
    const membership = { name, reference, status, ...(status === "active" ? { memberNo: row.memberNo } : {}),
      points, ...(summaryOnly ? {} : { entries }) };
    if (status === "active" && tokenHash) {
      // Recheck the session and current binding after reading order points. A
      // concurrent relink must not return the previous archive's money or points.
      const { rows: [linked] } = await pool.query(`
        SELECT m.customer_id, m.reference, COALESCE(extract(epoch FROM m.reviewed_at)::text, '') AS binding_revision,
          latest.enabled, latest.balance_fen,
          (SELECT count(*)::int FROM mini_points_redemptions r
            WHERE r.state_id=m.state_id AND r.customer_id=m.customer_id AND ${availableVoucherSql}) AS voucher_count,
          CASE WHEN latest.enabled THEN (
            SELECT count(*) = 1 AND bool_and(item->'id' = to_jsonb(m.customer_id))
            FROM app_state a CROSS JOIN LATERAL jsonb_array_elements(a.data->'customers') item
            WHERE a.id=m.state_id AND btrim(item->>'id', E' \\t\\r\\n\\f') = m.customer_id
          ) ELSE true END AS unique_archive
        FROM mini_customer_sessions s
        JOIN mini_customers c ON c.id=s.customer_id AND c.app_id=$1
        LEFT JOIN mini_memberships m ON m.mini_customer_id=c.id AND m.state_id=$2 AND m.status='active'
        LEFT JOIN LATERAL (
          SELECT enabled, balance_fen FROM customer_stored_value_entries
          WHERE state_id=m.state_id AND customer_id=m.customer_id ORDER BY version DESC LIMIT 1
        ) latest ON true
        WHERE c.id=$3 AND s.token_hash=$4 AND s.expires_at > clock_timestamp()`,
      [appId, stateId, miniCustomerId, tokenHash]);
      if (!linked) throw new MembershipError(401, "登录已过期，请重新登录");
      if (linked.customer_id !== customerId || linked.reference !== row.reference || linked.binding_revision !== row.binding_revision) {
        throw new MembershipError(409, "关联的客户档案已变化，请刷新重试");
      }
      if (summaryOnly) membership.checkIn = checkInView(checkIn, pointBindingKey(tokenHash, stateId, linked));
      if (!linked.unique_archive) throw new MembershipError(409, "客户档案异常，请联系客服核实");
      membership.voucherCount = linked.voucher_count;
      if (linked.enabled) membership.storedValue = { balanceFen: Number(linked.balance_fen) };
    }
    return membership;
  }

  async function apply(miniCustomerId, body) {
    const { name, wechat, phone, address, existingCustomer } = applicationInput(body);
    await pool.query(`
      INSERT INTO mini_memberships (mini_customer_id, state_id, reference, name, existing_customer, consent_version,
        status, application_wechat, application_phone, application_address)
      VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9)
      ON CONFLICT (mini_customer_id) DO UPDATE SET reference = EXCLUDED.reference, name = EXCLUDED.name,
        existing_customer = EXCLUDED.existing_customer, consent_version = EXCLUDED.consent_version,
        application_wechat = EXCLUDED.application_wechat, application_phone = EXCLUDED.application_phone,
        application_address = EXCLUDED.application_address,
        status = 'pending', created_at = now(), reviewed_at = NULL, reviewed_by = NULL
      WHERE mini_memberships.status = 'rejected' AND mini_memberships.state_id = EXCLUDED.state_id`,
    [miniCustomerId, stateId, reference(), name, existingCustomer, body.privacyVersion, wechat, phone, address]);
    return customerMembership(miniCustomerId);
  }

  async function listApplications(referenceQuery = null, client = pool, { customers = [], detail = false } = {}) {
    const reference = referenceQuery?.trim().toUpperCase() ?? null;
    if ((detail || reference !== null) && !/^[0-9A-F]{16}$/.test(reference ?? "")) {
      throw new MembershipError(400, "请输入完整的 16 位申请编号");
    }
    const { rows } = await client.query(`
      SELECT m.mini_customer_id AS id, m.reference, m.name,
             m.application_wechat AS wechat, m.application_phone AS phone, m.application_address AS address,
             m.existing_customer AS "existingCustomer", m.created_at AS "createdAt"
      FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND c.app_id = $2 AND m.status = 'pending'
        AND ($3::text IS NULL OR m.reference = $3)
      ORDER BY m.created_at, m.mini_customer_id LIMIT 200`, [stateId, appId, reference]);
    if (!rows.length) return [];
    const match = createApplicationMatcher(customers);
    const applications = rows.map(({ wechat, phone, address, ...summary }) => {
      const matches = match({ name: summary.name, phone, wechat, address });
      const item = { ...summary, matchCount: matches.length };
      // Never return contact details in the queue, even for a filtered search.
      return detail ? { ...item, wechat: wechat ?? "", phone: phone ?? "", address: address ?? "", matches } : item;
    });
    if (detail && applications[0].matches.length) {
      const matches = applications[0].matches;
      const { rows: linked } = await client.query(`
        SELECT customer_id FROM mini_memberships
        WHERE state_id = $1 AND status = 'active' AND customer_id = ANY($2::text[])`,
      [stateId, matches.map(item => item.customerId)]);
      const bound = new Set(linked.map(item => item.customer_id));
      for (const item of matches) item.bound = bound.has(item.customerId);
    }
    return applications;
  }

  async function review(client, { id, reference, action, customerId, customers, createCustomer, reviewer }) {
    const { rows: [application] } = await client.query(`
      SELECT m.status, m.name, m.existing_customer, m.reference, m.consent_version,
             m.application_wechat AS wechat, m.application_phone AS phone, m.application_address AS address
      FROM mini_memberships m
      JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND m.mini_customer_id = $2 AND c.app_id = $3 FOR UPDATE OF m`, [stateId, id, appId]);
    if (!application) throw new MembershipError(404, "找不到该会员申请");
    if (application.status !== "pending") throw new MembershipError(409, "该申请已处理，请刷新列表");
    // A rejected user can reapply using the same account ID but a new reference.
    if ((reference !== undefined || CONTACT_VERSIONS.has(application.consent_version))
        && reference !== application.reference) {
      throw new MembershipError(409, "申请编号已变化，请刷新后重新核实");
    }
    let customer;
    if (action === "link") {
      const matches = customers.filter((item) => item?.id === customerId);
      if (matches.length !== 1) throw new MembershipError(409, "客户档案不可用，请刷新后重试");
      customer = matches[0];
      if (await hasCustomerLink(client, [customer.id])) throw new MembershipError(409, "该客户已关联其他会员账号");
    } else if (action === "create") {
      if (application.existing_customer) throw new MembershipError(409, "已有客户请关联原客户档案");
      const { name, wechat, phone, address } = application;
      customer = createCustomer({ name, wechat, phone, address });
    }
    await client.query(`
      UPDATE mini_memberships SET status = $3, customer_id = $4, reviewed_at = now(), reviewed_by = $5,
          application_wechat = NULL, application_phone = NULL, application_address = NULL
      WHERE state_id = $1 AND mini_customer_id = $2`,
    [stateId, id, customer ? "active" : "rejected", customer?.id ?? null, reviewer]);
    return customer;
  }

  async function hasCustomerLink(client, customerIds, currentAppOnly = false) {
    if (!customerIds.length) return false;
    const { rowCount } = await client.query(`
      SELECT 1 FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND m.status = 'active' AND m.customer_id = ANY($2::text[])
        AND ($3::text IS NULL OR c.app_id = $3) LIMIT 1`, [stateId, customerIds, currentAppOnly ? appId : null]);
    return rowCount > 0;
  }

  // Only the current app's approved binding qualifies. A pending transfer
  // leaves the original link in effect until the administrator approves it.
  async function isBoundForOrder(client, customerId) {
    return Boolean(appId && customerId) && hasCustomerLink(client, [customerId], true);
  }

  // Internal identity for a takeover request. Rebinding the same member
  // away and back must also invalidate a previously submitted request.
  async function serviceLinkKey(client, customerId) {
    if (!appId || !customerId) return null;
    const { rows: [member] } = await client.query(`SELECT m.mini_customer_id, m.reference,
        COALESCE(extract(epoch FROM m.reviewed_at)::text, '') AS revision
      FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id=$1 AND m.customer_id=$2 AND c.app_id=$3 AND m.status='active'
      FOR SHARE OF m`, [stateId, customerId, appId]);
    return member && createHash("sha256").update(JSON.stringify([
      stateId, appId, customerId, member.mini_customer_id, member.reference, member.revision,
    ])).digest("hex");
  }

  async function newCustomerMembership(client, order) {
    const customerId = String(order?.customerId ?? "").trim();
    if (!appId || !customerId) return null;
    const { rows: [member] } = await client.query(`
      SELECT m.mini_customer_id, m.existing_customer,
        (SELECT jsonb_object_agg(h.from_customer_id, h.last_link)
         FROM (SELECT r.from_customer_id, max(r.reviewed_at) AS last_link
               FROM mini_membership_relink_requests r
               WHERE r.state_id = m.state_id AND r.app_id = c.app_id AND r.mini_customer_id = m.mini_customer_id
                 AND r.status = 'approved' AND r.from_customer_id <> m.customer_id
               GROUP BY r.from_customer_id) h) AS previous_profiles
      FROM mini_memberships m JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND m.customer_id = $2 AND c.app_id = $3 AND m.status = 'active'`,
    [stateId, customerId, appId]);
    if (!member) return null;
    // Scoped to one order. Neither a mini account ID nor the previous
    // customer profiles should be returned as part of approval history.
    return {
      key: createHash("sha256").update(JSON.stringify([stateId, appId, order.id, customerId, member.mini_customer_id])).digest("hex"),
      declaredExisting: member.existing_customer === true,
      previousProfiles: member.previous_profiles ?? {},
    };
  }

  async function findOrderAward(client, orderId) {
    const { rows } = await client.query(`
      SELECT customer_id, points, created_at FROM mini_order_point_awards
      WHERE state_id = $1 AND order_id = $2`, [stateId, orderId]);
    return rows[0];
  }

  async function activeMembers(client, customerId = null, lock = false) {
    const { rows } = await client.query(`SELECT m.customer_id AS id, m.name, m.reference,
        'MF' || m.member_serial::text AS "memberNo", m.mini_customer_id AS "miniCustomerId" FROM mini_memberships m
      JOIN mini_customers c ON c.id = m.mini_customer_id
      WHERE m.state_id = $1 AND c.app_id = $2 AND m.status = 'active' AND ($3::text IS NULL OR m.customer_id = $3)
      ORDER BY m.reviewed_at DESC, m.customer_id${lock ? " FOR KEY SHARE OF m" : ""}`, [stateId, appId, customerId]);
    return rows;
  }

  async function findGift(client, mutationId) {
    const { rows: [gift] } = await client.query(`SELECT customer_id, points, reason, granted_by_id
      FROM mini_customer_point_gifts WHERE state_id = $1 AND mutation_id = $2`, [stateId, mutationId]);
    return gift;
  }

  async function grantGift(client, { mutationId, customerId, points, reason, grantedBy, grantedById }) {
    await client.query(`INSERT INTO mini_customer_point_gifts
      (state_id, mutation_id, customer_id, points, reason, granted_by, granted_by_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [stateId, mutationId, customerId, points, reason, grantedBy, grantedById]);
  }

  async function hasGifts(client, customerIds) {
    if (!customerIds.length) return false;
    const { rowCount } = await client.query(`SELECT 1 FROM (
      SELECT customer_id FROM mini_customer_point_gifts WHERE state_id = $1 AND customer_id = ANY($2::text[])
      UNION ALL SELECT customer_id FROM mini_daily_checkins WHERE state_id = $1 AND customer_id = ANY($2::text[])
      UNION ALL SELECT customer_id FROM mini_customer_point_requests WHERE state_id = $1 AND customer_id = ANY($2::text[])
      UNION ALL SELECT customer_id FROM mini_points_redemptions WHERE state_id = $1 AND customer_id = ANY($2::text[])
      UNION ALL SELECT customer_id FROM mini_fish_cases WHERE state_id = $1 AND customer_id = ANY($2::text[])
        AND status IN ('pending','completed')
    ) AS point_history LIMIT 1`, [stateId, customerIds]);
    return rowCount > 0;
  }

  return { ensureSchema, customerMembership, apply, listApplications, review, hasCustomerLink,
    isBoundForOrder, serviceLinkKey, newCustomerMembership,
    findOrderAward, readPoints, activeMembers, findGift, grantGift, hasGifts, pointRequests, relinks };
}
