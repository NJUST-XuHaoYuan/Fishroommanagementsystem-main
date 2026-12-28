// Only use these projections to skip a completed backfill or to merge a small
// server-defined patch. A partial row is never a replacement for app_state.
const startupSections = new Map([
  ["catalog", ["products", "publicCatalogPolicy", "_publicCatalogPolicySchemaVersion"]],
  ["sites", ["sites", "_siteSchemaVersion"]],
  ["profiles", ["_personnelSchemaVersion"]],
  ["sensitive", ["personnel", "personnelProfileRequests", "_personnelSensitiveEncryptionKid"]],
  ["attachments", ["personnel", "personnelProfileRequests", "personnelPrivateAttachments", "_personnelPrivateAttachmentEncryptionKid"]],
  ["daily", ["logs", "tankGroups"]],
]);

// Caller owns a transaction. Take the row lock before projection so an
// instance waiting for a concurrently running migration sees its final data.
export async function readStartupSection(client, stateId, section) {
  const keys = startupSections.get(section);
  if (!keys) throw new TypeError("Unknown initialization step");
  const lock = await client.query("SELECT id FROM app_state WHERE id=$1 FOR UPDATE", [stateId]);
  if (!lock.rowCount) return null;
  const columns = keys.map(key => '"' + key + '" jsonb').join(", ");
  const { rows } = await client.query(
    "SELECT fields.* FROM app_state CROSS JOIN LATERAL jsonb_to_record(data) AS fields(" + columns + ") WHERE id=$1",
    [stateId]);
  return rows[0] ?? null;
}

export async function updateStartupSection(client, stateId, section, patch) {
  const permitted = section === "sensitive"
    ? ["personnel", "personnelProfileRequests", "_personnelSensitiveEncryptionKid"]
    : section === "attachments" ? ["personnelPrivateAttachments", "_personnelPrivateAttachmentEncryptionKid"] : [];
  if (!permitted.length || !Object.keys(patch).length ||
      Object.keys(patch).some(key => !permitted.includes(key) || patch[key] === undefined)) {
    throw new TypeError("Invalid initialization patch");
  }
  const result = await client.query(
    "UPDATE app_state SET data=data || $2::jsonb, updated_at=now() WHERE id=$1",
    [stateId, JSON.stringify(patch)]);
  if (result.rowCount !== 1) throw new Error("人员资料初始化时数据已变化");
}

// Only these prefixes can be converted by externalizeDataUrls. The SQL test
// is intentionally broad. A match is still checked by the actual converter.
// File and network I/O run outside the lock. Never write a pre-conversion
// snapshot over another process's newer sale, approval or maintenance edit.
export async function migrateCoreUploads(pool, stateId, useCos, convert) {
  const patterns = ['%"data:%;base64,%'];
  if (useCos) patterns.push('%"/uploads/%');
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows: [current] } = await pool.query(
      `SELECT data, revision::text AS version FROM app_state WHERE id = $1
       AND data::text COLLATE "C" LIKE ANY($2::text[])`, [stateId, patterns]);
    if (!current?.data) return false;
    const original = JSON.stringify(current.data);
    const next = JSON.stringify(await convert(current.data));
    if (next === original) return false;
    const result = await pool.query(
      "UPDATE app_state SET data=$2::jsonb, updated_at=now() WHERE id=$1 AND revision=$3::bigint",
      [stateId, next, current.version]);
    if (result.rowCount === 1) return true;
  }
  throw new Error("附件迁移期间数据已变化，稍后重试");
}

// A temporary database outage must not leave the entire process permanently
// attached to a rejected promise. Share the attempt, then rate-limit retries.
export function initializeOnce(initialize, { cooldown = 2000, now = Date.now } = {}) {
  let pending;
  let retryAt = Infinity;
  return () => {
    if (!pending || now() >= retryAt) {
      retryAt = Infinity;
      pending = Promise.resolve().then(initialize).catch(error => {
        retryAt = now() + cooldown;
        throw error;
      });
    }
    return pending;
  };
}
