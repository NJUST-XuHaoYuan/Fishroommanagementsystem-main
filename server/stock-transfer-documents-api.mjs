import { createHash } from "node:crypto";
import { mkdir, open, readFile, rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { normalizeNewCustomerEvidenceImage, NEW_CUSTOMER_EVIDENCE_MAX_BYTES } from "./new-customer-evidence.mjs";
import { stateProjection } from "./state-projection.mjs";
import { renderPickingSlipPdf } from "./shipment-picking-pdf.mjs";
import {
  assertSlipNo, assertTransferPhotoAccess, bindTransferPhotos, listTransferSlips, lockSlipForAppend, newPhotoId, photoIdValid,
  readTransferSlip, transferPdfEntry, transferPhotoIds,
} from "./stock-transfer-slips.mjs";

export const TRANSFER_PHOTO_DIRECTORY = ".stock-transfer-photos";
export function isTransferPhotoPath(uploadDir, candidate) {
  const root = resolve(uploadDir, TRANSFER_PHOTO_DIRECTORY);
  return resolve(candidate) === root || resolve(candidate).startsWith(root + sep);
}
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const authSql = `SELECT fields.* ${stateProjection(["sites", "personnel"])}`;
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };

function binary(res, type, data, filename = "") {
  res.writeHead(200, { ...headers, "Content-Type": type, "Content-Length": data.length,
    ...(filename ? { "Content-Disposition": `attachment; filename="${filename}"` } : {}) });
  res.end(data);
}

export function createTransferDocumentHandler({
  pool, stateId, uploadDir, readBody, readRawBody, sendJson, clientErrorText, authorize, limiter, ffmpegPath, ffprobePath,
}) {
  const directory = resolve(uploadDir, TRANSFER_PHOTO_DIRECTORY);
  const photoPath = id => {
    if (!photoIdValid(id)) fail(404,"出库照片不存在");
    return resolve(directory, id + ".bin");
  };

  async function transaction(req, write, action) {
    const db = await pool.connect();
    try {
      await db.query(write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      if (write) await db.query("SELECT id FROM app_state WHERE id=$1 FOR SHARE", [stateId]);
      const { rows } = await db.query(authSql, [stateId]);
      const auth = authorize(req, rows[0] ?? {});
      if (!auth.uploaderId || !auth.siteIds.length) fail(403, "无场地访问权限");
      const result = await action(db, auth);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { db.release(); }
  }

  // Draft removal may race with a successful issue whose response was lost.
  // Never remove a bound file, and only unlink after the deletion commits.
  const unlinkPhotos = rows => Promise.all(rows.filter(row => photoIdValid(row.id))
    .map(row => rm(photoPath(row.id), { force: true }).catch(() => {})));

  async function upload(req) {
    const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg","image/png","image/webp"].includes(mime)) fail(415, "请上传 JPG、PNG 或 WebP 图片");
    if (Number(req.headers["content-length"]) > NEW_CUSTOMER_EVIDENCE_MAX_BYTES) fail(413,"每张出库照片限 10 MB");
    // Network transfer and image processing never hold a database lock.
    const auth = await transaction(req, false, (_, identity) => identity);
    const bytes = await readRawBody(req, NEW_CUSTOMER_EVIDENCE_MAX_BYTES);
    const release = await limiter.acquire();
    let image;
    try {
      image = await normalizeNewCustomerEvidenceImage(bytes, mime, { ffmpegPath, ffprobePath });
    } finally { release(); }

    const fingerprint = createHash("sha256").update(image).digest("hex");
    const id = newPhotoId();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const handle = await open(photoPath(id), "wx", 0o600);
    let inserted = false;
    try {
      try { await handle.writeFile(image); await handle.sync(); } finally { await handle.close(); }
      const expired = await transaction(req, true, async (db, { uploaderId, name }) => {
        if (uploaderId !== auth.uploaderId) fail(409,"账号已变化，请重新上传");
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", ["transfer-photo-" + stateId, uploaderId]);
        const old = await db.query(`DELETE FROM app_stock_transfer_photos WHERE state_id=$1 AND slip_no IS NULL
          AND uploaded_at <= now() - interval '24 hours' RETURNING id`, [stateId]);
        const { rows: [quota] } = await db.query(`SELECT count(*) AS count, COALESCE(sum(bytes),0) AS bytes
          FROM app_stock_transfer_photos WHERE state_id=$1 AND uploader_id=$2 AND slip_no IS NULL`, [stateId,uploaderId]);
        if (Number(quota.count) >= 48 || Number(quota.bytes) + image.length > 96 * 1024 * 1024) {
          fail(409, "未提交的出库照片过多，请先移除不用的照片。未提交的照片将在 24 小时后过期。");
        }
        await db.query(`INSERT INTO app_stock_transfer_photos (state_id,id,uploader_id,uploaded_by,bytes,fingerprint)
          VALUES ($1,$2,$3,$4,$5,$6)`, [stateId,id,uploaderId,name,image.length,fingerprint]);
        inserted = true;
        return old.rows;
      });
      await unlinkPhotos(expired);
      return { id, fingerprint };
    } catch (error) {
      // An uncertain COMMIT must not delete a potentially valid photo.
      if (!inserted) await unlinkPhotos([{ id }]);
      throw error;
    }
  }

  return async function handle(req, res, url) {
    const endpoint = url.pathname.slice("/api/stock/transfer-slips".length);
    const params = url.searchParams;
    const ok = result => sendJson(req, res, 200, { ok: true, ...result }, headers);
    try {
      if (req.method === "POST" && endpoint === "/photos") return ok(await upload(req));
      if (req.method === "POST" && endpoint === "/discard") {
        const ids = transferPhotoIds(JSON.parse(await readBody(req, 4096))?.photoIds);
        const rows = await transaction(req, true, async (db, { uploaderId }) => (await db.query(
          "DELETE FROM app_stock_transfer_photos WHERE state_id=$1 AND uploader_id=$2 AND slip_no IS NULL AND id=ANY($3::text[]) RETURNING id",
          [stateId,uploaderId,ids])).rows);
        await unlinkPhotos(rows);
        return ok({});
      }
      if (req.method === "POST" && endpoint === "/append") {
        const body = JSON.parse(await readBody(req, 4096));
        const no = assertSlipNo(body?.slipNo), ids = transferPhotoIds(body?.photoIds);
        const slip = await transaction(req, true, async (db, { siteIds, uploaderId }) => {
          // Obtain the lock before counting photos so a concurrent append is
          // visible even when its commit happened while this request waited.
          const existing = await lockSlipForAppend(db, stateId, siteIds, no);
          await bindTransferPhotos(db, stateId, no, ids, uploaderId, existing);
          return readTransferSlip(db, stateId, siteIds, no);
        });
        return ok({ slip });
      }
      if (req.method === "GET" && !endpoint && !params.has("no")) {
        return ok(await transaction(req, false, (db, { siteIds }) =>
          listTransferSlips(db, stateId, siteIds, params.get("search"), Number(params.get("offset") || 0))));
      }
      if (req.method === "GET" && ["","/photo","/pdf"].includes(endpoint)) {
        const no = assertSlipNo(params.get("no"));
        if (endpoint === "/photo") {
          const id = params.get("id");
          await transaction(req, false, (db, { siteIds }) => assertTransferPhotoAccess(db, stateId, siteIds, no, id));
          const bytes = await readFile(photoPath(id));
          return binary(res, "image/jpeg", bytes);
        }
        const slip = await transaction(req, false, (db, { siteIds }) => readTransferSlip(db, stateId, siteIds, no));
        if (endpoint === "/pdf") {
          const pdf = await renderPickingSlipPdf(transferPdfEntry(slip));
          return binary(res, "application/pdf", pdf, no + ".pdf");
        }
        return ok({ slip });
      }
      fail(404, "移缸出库单接口不存在");
    } catch (error) {
      const status = error.statusCode || (error instanceof SyntaxError ? 400 : 500);
      sendJson(req, res, status, { ok:false, error: clientErrorText(error) || "移缸出库单操作失败" }, headers);
    }
  };
}
