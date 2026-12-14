import { createHmac } from "node:crypto";
import { MembershipError } from "./mini-membership.mjs";

const limits = { name: 60, wechat: 64, phone: 32, address: 300 };
export const PROFILE_FIELDS = Object.freeze(Object.keys(limits));

function validateRequest(body) {
  if (Object.keys(body).some(key => key !== "revision" && key !== "changes") ||
      typeof body.revision !== "string" || !body.revision || body.revision.length > 128 ||
      !body.changes || typeof body.changes !== "object" || Array.isArray(body.changes) ||
      !Object.keys(body.changes).length || Object.entries(body.changes).some(([key, value]) =>
        !PROFILE_FIELDS.includes(key) || typeof value !== "string")) {
    throw new MembershipError(400, "请只提交要修改的个人资料");
  }
}

function changedFields(current, changes) {
  const result = {};
  for (const [key, input] of Object.entries(changes)) {
    // An old contact format must not prevent editing an unrelated field.
    if (input === current[key]) continue;
    const value = input.trim();
    if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(input) || [...value].length > limits[key]) {
      throw new MembershipError(400, "资料内容过长或含有不支持的字符");
    }
    if (key === "name" && !value) throw new MembershipError(400, "请填写用户名");
    if (key === "wechat" && value && !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new MembershipError(400, "微信号只能包含字母、数字、下划线和短横线");
    }
    if (key === "phone" && value && (!/^\+?[0-9 ()-]+$/.test(value) || value.replace(/\D/g, "").length < 6)) {
      throw new MembershipError(400, "请填写有效的联系电话");
    }
    if (value !== current[key]) result[key] = value;
  }
  return result;
}

// Keep profiles separate from membership applications. The authenticated
// account and the approved binding are the only sources of customer identity.
export function createMiniProfile({ pool, stateId, appId, identitySecret, persist }) {
  return async function profile({ id, tokenHash }, body) {
    if (body) validateRequest(body);
    if (!appId || identitySecret.length < 32) throw new Error("Profile service is not configured");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Management reviews, transfers and customer edits all lock app_state
      // first. Recheck the session after waiting, including logout and delete.
      await client.query(`SELECT id FROM app_state WHERE id = $1 ${body ? "FOR UPDATE" : "FOR SHARE"}`, [stateId]);
      const session = await client.query(`SELECT 1 FROM mini_customers c
        JOIN mini_customer_sessions s ON s.customer_id = c.id
        WHERE c.id = $1 AND c.app_id = $2 AND s.token_hash = $3 AND s.expires_at > clock_timestamp()
        FOR SHARE OF c, s`, [id, appId, tokenHash]);
      if (!session.rowCount) throw new MembershipError(401, "登录已过期，请重新登录");
      const { rows: [binding] } = await client.query(`SELECT customer_id, reference,
        extract(epoch FROM reviewed_at)::text AS reviewed FROM mini_memberships
        WHERE mini_customer_id = $1 AND state_id = $2 AND status = 'active' FOR SHARE`, [id, stateId]);
      if (!binding?.customer_id?.trim()) throw new MembershipError(403, "会员审核通过并关联客户档案后可查看个人资料");

      // Fetch at most two matches to detect ambiguous legacy IDs without
      // loading the entire customer directory or its private notes into Node.
      const { rows: matches } = await client.query(`
        SELECT (ordinality - 1)::int AS position, item->'id' AS id,
               item->'name' AS name, item->'phone' AS phone, item->'wechat' AS wechat, item->'address' AS address
        FROM app_state CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(data->'customers') = 'array' THEN data->'customers' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS entries(item, ordinality)
        WHERE id = $1 AND btrim(item->>'id', E' \\t\\r\\n\\f') = $2 LIMIT 2`, [stateId, binding.customer_id]);
      if (matches.length !== 1 || matches[0].id !== binding.customer_id) {
        throw new MembershipError(409, "客户档案异常，请联系客服核实");
      }
      const customer = matches[0];
      const fields = Object.fromEntries(PROFILE_FIELDS.map(key => {
        const value = customer[key];
        return [key, typeof value === "string" || typeof value === "number" ? String(value) : ""];
      }));
      // Including the review instant also invalidates drafts after a transfer
      // away and back. Unrelated state updates need not invalidate a draft.
      const revision = () => createHmac("sha256", identitySecret).update(JSON.stringify([
        "mini-profile-v1", appId, stateId, id, binding.reference, binding.reviewed, customer.id, fields,
      ])).digest("hex");
      if (body) {
        if (body.revision !== revision()) throw new MembershipError(409, "客户资料已变化，请刷新后重新编辑");
        const changes = changedFields(fields, body.changes);
        if (Object.keys(changes).length) {
          await persist(client, customer.id, customer.position, changes);
          Object.assign(fields, changes);
        }
      }
      await client.query("COMMIT");
      return { ...fields, revision: revision() };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  };
}
