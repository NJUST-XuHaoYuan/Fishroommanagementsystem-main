// Private management references. Nothing from a recognition request is saved here.
import { createHash } from "node:crypto";
import { analysisError as fail, onlyFields } from "./fish-analysis-schema.mjs";
import { catalog, fishLabel } from "./fish-atlas.mjs";

export const GALLERY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS fish_gallery_photos (
    state_id TEXT NOT NULL,
    photo_id TEXT NOT NULL,
    species_id TEXT NOT NULL,
    binding TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    stage TEXT NOT NULL CHECK (stage IN ('unknown','juvenile','subadult','adult')),
    sex TEXT NOT NULL CHECK (sex IN ('unknown','female','male')),
    view_angle TEXT NOT NULL CHECK (view_angle IN ('unknown','side','front','oblique','detail')),
    lighting TEXT NOT NULL CHECK (lighting IN ('unknown','white','blue')),
    image_hash TEXT,
    thumbnail BYTEA,
    embedding BYTEA,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (state_id,photo_id),
    UNIQUE (state_id,image_hash),
    CHECK ((photo_id LIKE 'cover:%' AND image_hash IS NULL AND thumbnail IS NULL AND embedding IS NULL)
        OR (photo_id NOT LIKE 'cover:%' AND image_hash IS NOT NULL AND thumbnail IS NOT NULL
            AND embedding IS NOT NULL AND octet_length(thumbnail) BETWEEN 128 AND 131072
            AND octet_length(embedding) = 1536))
  );
  CREATE INDEX IF NOT EXISTS fish_gallery_by_species ON fish_gallery_photos (state_id,species_id,binding);
  CREATE TABLE IF NOT EXISTS fish_gallery_events (
    state_id TEXT NOT NULL,
    request_id UUID NOT NULL,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('add','edit','remove')),
    fingerprint TEXT NOT NULL,
    species_id TEXT NOT NULL,
    photo_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (state_id,request_id)
  );
`;

export const digest = value => createHash("sha256").update(value).digest("hex");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const keys = {
  stage: ["unknown", "juvenile", "subadult", "adult"],
  sex: ["unknown", "female", "male"],
  view: ["unknown", "side", "front", "oblique", "detail"],
  lighting: ["unknown", "white", "blue"],
};
export const unknownTags = Object.fromEntries(Object.keys(keys).map(k => [k,"unknown"]));
export const tagsOf = r => ({ stage: r.stage, sex: r.sex, view: r.view_angle, lighting: r.lighting });
export const matchesTags = (tags, filter = {}) => Object.entries(filter).every(([k,v]) => tags[k] === v);

function validateTags(tags, partial) {
  onlyFields(tags, Object.keys(keys));
  for (const [name, values] of Object.entries(keys)) {
    if (partial && !Object.hasOwn(tags, name)) continue;
    if (!values.includes(tags[name])) fail(400, "请检查阶段、性别、角度和灯光标签");
  }
}

export function parseGalleryRequest(data) {
  const write = ["speciesId","binding","requestId"];
  const actions = {
    find: ["query","page"],
    list: ["speciesId","filter","page","includeImages"],
    match: ["files","filter","family","limit","includeImages"],
    preview: ["speciesId","photoId"],
    add: [...write,"tags","file"],
    edit: [...write,"tags","photoId","revision"],
    remove: [...write,"photoId","revision"],
  };
  if (typeof data?.action !== "string" || !Object.hasOwn(actions, data.action)) fail(400, "请选择图库操作");
  const fields = actions[data.action];
  onlyFields(data, ["action",...fields]);
  if (fields.includes("speciesId") && !(typeof data.speciesId === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(data.speciesId))) {
    fail(400, "请选择已保存的海水鱼品种");
  }
  if (fields.includes("page") && data.page !== undefined &&
      !(Number.isSafeInteger(data.page) && data.page >= 0 && data.page <= 10000)) fail(400, "页码有误");
  if (data.filter !== undefined) validateTags(data.filter, true);
  if (data.includeImages !== undefined && typeof data.includeImages !== "boolean") fail(400,"请指定是否带图");
  if (data.limit !== undefined && (!Number.isSafeInteger(data.limit) || data.limit<1 || data.limit>12)) {
    fail(400,"候选数量应在 1 到 12 之间");
  }
  if (data.family !== undefined && !(typeof data.family === "string" && data.family.trim() && data.family.length <= 40)) {
    fail(400, "请选择品种库小类");
  }
  if (data.action === "find" && !(typeof data.query === "string" && data.query.trim() && data.query.length <= 60)) {
    fail(400, "请填写中文名、俗名或学名");
  }
  if (fields.includes("requestId") && !(typeof data.requestId === "string" && uuid.test(data.requestId) &&
      typeof data.binding === "string" && /^[0-9a-f]{64}$/.test(data.binding))) fail(400, "请重新打开品种图库");
  if (fields.includes("photoId")) {
    const cover = typeof data.photoId === "string" && data.action !== "remove" && /^cover:[0-9a-f]{64}$/.test(data.photoId);
    if (typeof data.photoId !== "string" || !(cover || uuid.test(data.photoId)) ||
        (fields.includes("revision") && !(Number.isSafeInteger(data.revision) && data.revision >= (cover ? 0 : 1) && data.revision < 2147483647))) {
      fail(400, "图片或版本不正确");
    }
  }
  if (fields.includes("tags")) validateTags(data.tags, false);
  return data;
}

// Ignore ambiguous IDs. If a row is re-assigned to another taxon, old media
// stays out of both the candidate index and the gallery until reconciled.
export function galleryCatalog(rows) {
  const entries = new Map();
  for (const row of rows) {
    if (entries.has(row.id)) {
      entries.set(row.id, null);
      continue;
    }
    const { valid, name, aliases, scientific, family, identity, raw } = fishLabel(row);
    const binding = digest(JSON.stringify([row.id,scientific || [raw,name]]));
    entries.set(row.id, valid ? {
      id: row.id, name, aliases, scientific, family, identity, binding,
      title: aliases[0] || name,
    } : null);
  }
  for (const [id,item] of entries) if (!item) entries.delete(id);
  for (const cover of catalog(rows)) {
    const item = entries.get(cover.id);
    if (item) {
      item.cover = "cover:" + digest(cover.key + item.binding);
      item.coverKey = cover.key;
      item.coverTraits = cover.traits;
    }
  }
  return entries;
}

export const publicSpecies = ({id,name,scientific,family,aliases,binding}) => ({
  id, name, scientific, family, aliases, binding,
});

export function activePhoto(entries, row) {
  const item = entries.get(row.species_id);
  return item?.binding === row.binding && (!row.photo_id.startsWith("cover:") || item.cover === row.photo_id)
    ? item : undefined;
}

export function readEmbedding(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== 1536) throw Error("GALLERY_VECTOR");
  const vector = new Float32Array(384);
  for (let i=0; i<vector.length; i++) vector[i] = bytes.readFloatLE(i*4);
  if (!(Math.abs(Math.hypot(...vector) - 1) < 0.002)) throw Error("GALLERY_VECTOR");
  return vector;
}

// Max over references of the same species, then average over distinct query
// frames. A dozen pictures of one fish can never occupy a dozen result slots.
export function galleryRanking(frames, transform = null) {
  const calibrated = transform && frames.map(transform);
  const groups = new Map();
  let compared = 0;
  function add(item, photoId, tags, embedding) {
    const key = item.identity;
    if (!groups.has(key)) groups.set(key, {
      best: frames.map(() => -Infinity), rawBest: frames.map(() => -Infinity), count: 0, score: -Infinity,
    });
    const group = groups.get(key);
    let sum = 0, raw = 0;
    const projected = transform && transform(embedding);
    for (let i = 0; i < frames.length; i++) {
      const query = frames[i];
      let dot = 0;
      for (let j=0; j<384; j++) dot += query[j]*embedding[j];
      raw += dot;
      group.rawBest[i] = Math.max(group.rawBest[i],dot);
      if (calibrated) {
        let adjusted = 0;
        const frame = calibrated[i];
        for (let j=0; j<384; j++) adjusted += frame[j]*projected[j];
        dot = 0.35*dot + 0.65*adjusted;
      }
      if (!Number.isFinite(dot)) throw Error("GALLERY_VECTOR");
      group.best[i] = Math.max(group.best[i],dot);
      sum += dot;
    }
    if (sum > group.score || (sum === group.score && photoId < group.photoId)) {
      Object.assign(group,{ item, photoId, tags, score:sum, raw:raw/frames.length });
    }
    group.count++;
    compared++;
  }
  function result(limit = 12) {
    const ordered = [...groups.values()].map(g => ({
      ...g, score:g.best.reduce((a,b) => a+b,0)/frames.length, support:0,
    }));
    const tie = (a,b) => a.item.identity.localeCompare(b.item.identity);
    for (let i=0; i<frames.length; i++) {
      ordered.sort((a,b) => b.best[i]-a.best[i] || tie(a,b));
      for (const g of ordered.slice(0,6)) g.support++;
    }
    ordered.sort((a,b) => b.score-a.score || tie(a,b));
    // A review hint, never a prediction probability. Require a clear gap,
    // independent agreement of raw and adjusted rankings on every view and a
    // substantial comparison set. Filtered queries are excluded by the caller.
    const first = ordered[0];
    const priority = Boolean(calibrated && ordered.length>=50 && first.score>=0.45 &&
      first.score-ordered[1].score>=0.15 && first.raw>=0.64 &&
      frames.every((_,i)=>ordered.every(g=>g===first ||
        (first.rawBest[i]>g.rawBest[i] && first.best[i]>g.best[i]))));
    return { compared, speciesCount:groups.size, frameCount:frames.length, priority, candidates:ordered.slice(0,limit) };
  }
  return { add, result };
}
