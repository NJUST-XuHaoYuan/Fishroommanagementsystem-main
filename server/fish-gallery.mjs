// No network loader, AI service, member tables or shop image writes on this path.
import { randomUUID } from "node:crypto";
import { stateProjection } from "./state-projection.mjs";
import { analysisError as fail } from "./fish-analysis-schema.mjs";
import { ANALYSIS_BODY_LIMIT, decodeMedia, extractFrames } from "./fish-analysis-media.mjs";
import { localVision } from "./fish-atlas-vision.mjs";
import { galleryMetric } from "./fish-gallery-metric.mjs";
import { mirrored } from "./fish-atlas.mjs";
import {
  activePhoto, digest, galleryCatalog, galleryRanking, matchesTags, parseGalleryRequest,
  publicSpecies, readEmbedding, tagsOf, unknownTags,
} from "./fish-gallery-core.mjs";

const pageSize = 8;
const fields = "photo_id,species_id,binding,revision,stage,sex,view_angle,lighting";
const projection = `SELECT fields.personnel,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id',s->>'id','name',s->>'name','aliases',s->'commonNames','latin',s->>'scientificName',
    'category',s->>'category','major',fields."speciesCategoryMajorMap"->>(s->>'category'),
    'pic',CASE WHEN length(s->>'imageUrl') BETWEEN 1 AND 384 THEN s->>'imageUrl' END
  )), '[]'::jsonb) FROM jsonb_array_elements(fields.species) AS s) AS gallery
  ${stateProjection(["personnel","species","speciesCategoryMajorMap"])}`;

export async function readGalleryCatalog(db, stateId, lock, authorize) {
  // Take the lock before evaluating the lateral JSON projection. If another
  // writer changed the role or taxon while we waited, READ COMMITTED gives
  // the next statement a fresh snapshot of the now-locked row.
  if (lock) await db.query("SELECT id FROM app_state WHERE id=$1 FOR UPDATE OF app_state",[stateId]);
  const { rows: [row] } = await db.query(projection, [stateId]);
  if (!row) fail(409, "品种库暂时不可用");
  authorize(row);
  return galleryCatalog(row.gallery);
}

async function picture(db, stateId, dir, photoId, item) {
  if (photoId.startsWith("cover:")) {
    if (item.cover !== photoId) return null;
    try { return await mirrored(dir,item.coverKey); }
    catch { return null; } // Never fetch a missing cover from its original URL.
  }
  const { rows } = await db.query(`SELECT thumbnail FROM fish_gallery_photos
    WHERE state_id=$1 AND photo_id=$2 AND species_id=$3 AND binding=$4`, [stateId,photoId,item.id,item.binding]);
  return rows[0]?.thumbnail?.toString("base64") || null;
}

function cut(items, page = 0) {
  return items.slice(page*pageSize, (page+1)*pageSize);
}

async function browse(db, stateId, dir, entries, data) {
  if (data.action === "find") {
    const q = data.query.trim().toLowerCase();
    const matched = [...entries.values()].filter(item =>
      [item.name,item.scientific,...item.aliases].some(s => s.toLowerCase().includes(q)));
    return { total:matched.length, pageSize, items:cut(matched,data.page).map(publicSpecies) };
  }
  const item = entries.get(data.speciesId);
  if (!item) fail(404, "未找到已保存的海水鱼品种，请刷新后重试");
  if (data.action === "preview") {
    const frame = await picture(db,stateId,dir,data.photoId,item);
    if (!frame) fail(404,"参考图已移除或暂不可用");
    return { frame,photoId:data.photoId,speciesId:item.id };
  }
  const { rows } = await db.query(`SELECT ${fields} FROM fish_gallery_photos
    WHERE state_id=$1 AND species_id=$2 AND binding=$3 ORDER BY updated_at DESC, photo_id`,
  [stateId,item.id,item.binding]);
  const photos = rows.filter(r => !r.photo_id.startsWith("cover:")).map(r => ({
    photoId:r.photo_id, revision:r.revision, tags:tagsOf(r), primary:false,
  }));
  const cover = item.cover && await picture(db,stateId,dir,item.cover,item);
  if (cover) {
    const row = rows.find(r => r.photo_id === item.cover);
    photos.unshift({ photoId:item.cover, revision:row?.revision || 0, tags:row ? tagsOf(row) : unknownTags,
      primary:true, traits:item.coverTraits });
  }
  const selected = photos.filter(p => matchesTags(p.tags,data.filter));
  const page = cut(selected,data.page);
  const items = !data.includeImages ? page : await Promise.all(page.map(async p => ({
    ...p, frame:p.primary ? cover : await picture(db,stateId,dir,p.photoId,item),
  })));
  const counts = {};
  for (const p of photos) for (const [key,value] of Object.entries(p.tags)) {
    const group = counts[key] ??= {};
    group[value] = (group[value] || 0)+1;
  }
  return { species:publicSpecies(item), pageSize, total:selected.length, unfiltered:photos.length, counts, items };
}

async function match(db,stateId,dir,entries,data,vectors,vision,signal) {
  let index;
  try { index = await vision.index(); }
  catch { fail(503, "本地主图索引不可用，未调用外部服务"); }
  const ranking = galleryRanking(vectors,galleryMetric(index));
  const annotated = new Map();
  const allowed = (item,tags) => (!data.family || item.family === data.family) && matchesTags(tags, data.filter);
  // Stream only descriptors, not thumbnails. Memory use is bounded by one page
  // of embeddings and one accumulator per species, independent of photo count.
  let after = "";
  for (;;) {
    signal.throwIfAborted();
    const { rows } = await db.query(`SELECT ${fields},embedding FROM fish_gallery_photos
      WHERE state_id=$1 AND photo_id > $2 ORDER BY photo_id LIMIT 256`, [stateId, after]);
    for (const r of rows) {
      const item = activePhoto(entries,r);
      if (!item) continue;
      const tags = tagsOf(r);
      if (r.photo_id.startsWith("cover:")) annotated.set(item.cover,tags);
      else if (allowed(item,tags)) ranking.add(item,r.photo_id,tags,readEmbedding(r.embedding));
    }
    if (rows.length < 256) break;
    after = rows.at(-1).photo_id;
  }
  for (const item of entries.values()) {
    if (!item.cover) continue;
    const vector = index.get(item.coverKey);
    const tags = annotated.get(item.cover) || unknownTags;
    if (vector && allowed(item,tags)) ranking.add(item,item.cover,tags,vector);
  }
  const { compared,speciesCount,frameCount,candidates,priority } = ranking.result(data.limit ?? 3);
  const items = [];
  for (const { item, photoId, tags, count, support, raw } of candidates) {
    if (data.includeImages) {
      const frame = await picture(db,stateId,dir,photoId,item);
      items.push({ species:publicSpecies(item), tags, count, support, frame, photoId, weak:raw < 0.45,
        traits:photoId === item.cover ? item.coverTraits : "" });
    } else {
      // Programmatic clients should not put image bytes into a text prompt.
      items.push({ speciesId:item.id,name:item.title,scientific:item.scientific,photoId,support,weak:raw<0.45 });
    }
  }
  return { compared, speciesCount, frameCount, items,
    reviewFirst: Boolean(priority && !data.family && !Object.keys(data.filter || {}).length && items[0]?.frame !== null),
    ...(data.includeImages ? { families:[...new Set([...entries.values()].map(i => i.family))].sort() } : {}) };
}

function values(tags) {
  return [tags.stage,tags.sex,tags.view,tags.lighting];
}

async function mutate(db,stateId,entries,data,actor,prepared) {
  const { action, requestId, speciesId, binding, tags } = data;
  const item = entries.get(speciesId);
  if (!item || item.binding !== binding) fail(409, "品种已变更，请刷新后核对");
  const fingerprint = digest(JSON.stringify([action,speciesId,binding,data.photoId,data.revision,
    tags && values(tags),prepared?.hash]));
  const { rows:[previous] } = await db.query(`SELECT actor_id,fingerprint,photo_id,revision FROM fish_gallery_events
    WHERE state_id=$1 AND request_id=$2`,[stateId,requestId]);
  if (previous) {
    if (previous.actor_id !== actor || previous.fingerprint !== fingerprint) fail(409, "提交编号已被使用，请重新操作");
    return { photoId:previous.photo_id, revision:previous.revision, replayed:true };
  }
  const photoId = action === "add" ? randomUUID() : data.photoId;
  const revision = (data.revision || 0) + 1;
  const ids = [stateId,photoId,speciesId,binding];
  const conflict = () => fail(409, "图片已被修改或移除，请刷新图库后重试");
  if (photoId.startsWith("cover:") && item.cover !== photoId) conflict();
  if (action === "add" || data.revision === 0) {
    const result = await db.query(`INSERT INTO fish_gallery_photos
        (state_id,photo_id,species_id,binding,revision,stage,sex,view_angle,lighting,image_hash,thumbnail,embedding)
        VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
    [...ids,...values(tags),prepared?.hash,prepared?.thumb,prepared?.vector]);
    if (!result.rowCount) {
      if (action === "add") fail(409, "这张照片已在图库中，请核对品种或修改原图标签");
      conflict();
    }
  } else {
    const selector = "WHERE state_id=$1 AND photo_id=$2 AND species_id=$3 AND binding=$4 AND revision=$5";
    const result = action === "remove"
      ? await db.query("DELETE FROM fish_gallery_photos " + selector,[...ids,data.revision])
      : await db.query(`UPDATE fish_gallery_photos SET stage=$6,sex=$7,view_angle=$8,lighting=$9,
          revision=revision+1,updated_at=clock_timestamp() ${selector}`,[...ids,data.revision,...values(tags)]);
    if (!result.rowCount) conflict();
  }
  await db.query(`INSERT INTO fish_gallery_events
    (state_id,request_id,actor_id,action,fingerprint,species_id,photo_id,revision)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[stateId,requestId,actor,action,fingerprint,speciesId,photoId,revision]);
  return { photoId, revision, replayed:false };
}

async function encodePhotos(data,media,vision,signal) {
  const add = data.action === "add";
  const files = decodeMedia("photo",add ? [data.file] : data.files);
  const frames = await extractFrames(files,{ ...media,atlasThumbnail:add,signal });
  const unique = [...new Set(frames)];
  if (add && unique[0].length > 4*Math.ceil(131072/3)) fail(413, "参考图细节过多，请裁小后重试");
  const vectors = [];
  try {
    for (const frame of unique) {
      signal.throwIfAborted();
      const embedding = await vision.encode(frame,signal);
      vectors.push(readEmbedding(Buffer.from(embedding.buffer,embedding.byteOffset,embedding.byteLength)));
    }
  } catch { fail(503, "本地图像检索暂不可用，未调用外部服务"); }
  if (!add) return { vectors };
  const thumb = Buffer.from(unique[0],"base64");
  if (thumb.length < 128 || thumb.length > 131072) fail(413, "请缩小参考图后重试");
  return { thumb, hash:digest(thumb), vector:Buffer.from(vectors[0].buffer) };
}

export function createFishGallery({ pool,stateId,readBody,sendJson,refreshAuth,hasPermission,media,origins,mirror,
  vision = localVision(media?.ffmpegPath) }) {
  let processing = false;
  const allowed = account => !!account?.id && !Object.hasOwn(account,"inventoryOnlySiteIds") &&
    hasPermission(account,"species","update");
  return async function handle(req,res,url) {
    const reply = (code,data) => {
      if (!res.destroyed && !res.writableEnded) sendJson(req,res,code,data,{ "Cache-Control":"private, no-store" });
    };
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal,AbortSignal.timeout(60000)]);
    let reserved = false;
    res.once("close", () => stop.abort());
    try {
      if (req.method !== "POST" || url.search) fail(404,"未开放此功能");
      if (!allowed(req.auth?.account)) fail(403,"需要品种编辑权限");
      const site = req.headers["sec-fetch-site"];
      if (!origins(req.headers.origin) || (site && site !== "same-origin")) fail(403,"请从管理系统访问图库");
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") fail(415,"请使用 JSON 提交");
      if (Number(req.headers["content-length"]) > ANALYSIS_BODY_LIMIT) fail(413,"照片合计不能超过 7 MB");
      const raw = await readBody(req,ANALYSIS_BODY_LIMIT);
      let body;
      try { body = JSON.parse(raw); } catch { fail(400,"提交格式不正确"); }
      const data = parseGalleryRequest(body);
      const write = ["add","edit","remove"].includes(data.action);
      const actor = String(req.auth.account.id);
      let prepared;
      if (data.action === "match" || data.action === "add") {
        if (processing) fail(429,"图库正在处理另一张图片，请稍后重试");
        processing = reserved = true;
        prepared = await encodePhotos(data,media,vision,signal);
      }
      signal.throwIfAborted();
      const db = await pool.connect();
      let result;
      try {
        await db.query(write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const entries = await readGalleryCatalog(db,stateId,write,state => {
          const account = refreshAuth(req,state);
          if (!allowed(account) || String(account.id) !== actor) fail(403,"账号权限已变化，请刷新后重试");
        });
        signal.throwIfAborted();
        if (write) result = await mutate(db,stateId,entries,data,actor,prepared);
        else if (data.action === "match") result = await match(db,stateId,mirror,entries,data,prepared.vectors,vision,signal);
        else result = await browse(db,stateId,mirror,entries,data);
        signal.throwIfAborted();
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { db.release(); }
      reply(200,{ ok:true,...result });
    } catch (error) {
      if (signal.aborted) return reply(504,{ok:false,error:"本地查图超时，请减少图片后重试"});
      const status = error.analysisFailure ? error.statusCode : [403,413].includes(error.statusCode) ? error.statusCode : 500;
      reply(status,{ ok:false, error:error.analysisFailure ? error.message :
        status === 403 ? "账号权限已变化，请重新登录" : status === 413 ? "照片合计不能超过 7 MB" : "图库暂不可用，请稍后重试" });
    } finally { if (reserved) processing = false; }
  };
}
