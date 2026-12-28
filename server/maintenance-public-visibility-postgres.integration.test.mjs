import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { detachedHistory } from "./bio-storage.mjs";
import { PUBLIC_BATCH_ARRIVALS_SQL } from "./public-catalog-arrivals.mjs";
import { PUBLIC_SPECIMEN_HISTORY_SQL } from "./public-specimen-groups.mjs";

const source = readFileSync(new URL("./local-server.mjs", import.meta.url), "utf8");
// Evaluate the route's actual template, including the history storage branch.
const renderSql = template => vm.runInNewContext(template, {
  detachedHistory, PUBLIC_BATCH_ARRIVALS_SQL, PUBLIC_SPECIMEN_HISTORY_SQL,
});
const route = path => {
  const start = source.indexOf(`if (url.pathname === "${path}" && req.method === "GET") {`);
  assert(start >= 0, `${path} route found`);
  const body = source.slice(start);
  const match = body.match(/`(WITH source AS (?:NOT )?MATERIALIZED[\s\S]*?FROM source)`/);
  assert(match, `${path} projection found`);
  return renderSql(match[0]);
};
const catalogSql = route("/api/public/catalog");
const detailSql = route("/api/public/bio-records");
const timelineSql = renderSql(source.match(/`(SELECT revision::text AS version, COALESCE\(\([\s\S]*?AS visible_timeline\s+FROM app_state WHERE id = \$1 AND revision::text = \$3)`/)[0]);
const literal = value => `'${String(value).replaceAll("'", "''")}'`;
const bio = (id, extra = {}) => ({ id, stockItemId: "fish-a", date: "2026-12-01T09:00:00", text: id, photos: [], videos: [], ...extra });
const records = [
  bio("old-photo", { photos: ["/uploads/old.jpg"] }),
  bio("visible-video", { date: "2026-12-02T09:00:00", videos: ["/uploads/visible.mp4"] }),
  bio("hidden-new-photo", { date: "2026-12-03T09:00:00", photos: ["/uploads/hidden.jpg"], publicHidden: true }),
  bio("hidden-new-video", { date: "2026-12-04T09:00:00", videos: ["/uploads/hidden.mp4"], publicHidden: true }),
  bio("visible-text", { date: "2026-12-05T09:00:00", publicHidden: false }),
  bio("hidden-text", { date: "2026-12-06T09:00:00", publicHidden: true }),
  bio("only-hidden", { stockItemId: "fish-b", photos: ["/uploads/only-hidden.jpg"], publicHidden: true }),
  bio("other-visible", { stockItemId: "fish-c", photos: ["/uploads/other.jpg"] }),
];

// Exercise the actual production selector, including its photo fallback logic.
const mediaHelpers = source.slice(source.indexOf("function isPublicMediaUrl("), source.indexOf("function publicCatalogMediaUrl("));
const selectionHelpers = source.slice(source.indexOf("function publicRecordDateSortValue("), source.indexOf("function buildGlobalPublicCatalogSelection("));
const context = vm.createContext({ URL });
vm.runInContext(`${mediaHelpers}\n${selectionHelpers}\nglobalThis.selectLatest = latestPublicMediaByStockId;`, context);
const selectLatest = context.selectLatest;

test("hidden latest media cannot replace a visible thumbnail or video", () => {
  const selected = selectLatest(records, new Set(["fish-a", "fish-b", "fish-c"]));
  assert.equal(selected.get("fish-a").record.id, "visible-video");
  assert.deepEqual(Array.from(selected.get("fish-a").photos), ["/uploads/old.jpg"]);
  assert.deepEqual(Array.from(selected.get("fish-a").videos), ["/uploads/visible.mp4"]);
  assert.equal(selected.has("fish-b"), false);
  assert.equal(selected.get("fish-c").record.id, "other-visible");
});

test("real PostgreSQL public projections omit hidden records before media selection and keep internal history", {
  skip: !process.env.FISHROOM_TEST_POSTGRES_CONTAINER,
}, () => {
  const data = { bioRecords: records, batches: [], sites: [{ id: "nanjing" }],
    stock: ["fish-a", "fish-b", "fish-c"].map(id => ({ id, productId: "p", siteId: "nanjing", subTankId: "s" })),
    tankGroups: [{ id: "g", subTanks: [{ id: "s" }] }],
    products: [{ id: "p", speciesId: "species" }], species: [{ id: "species" }], orders: [], shipments: [],
  };
  const sql = `BEGIN;
    CREATE TEMP TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint DEFAULT 1) ON COMMIT DROP;
    INSERT INTO app_state (id,data) VALUES ('visibility-test',${literal(JSON.stringify(data))}::jsonb);
    ${detachedHistory ? `
      CREATE TEMP TABLE app_bio_records (state_id text, position bigint, record jsonb) ON COMMIT DROP;
      INSERT INTO app_bio_records
        SELECT id, i, value FROM app_state, jsonb_array_elements(data->'bioRecords') WITH ORDINALITY AS rows(value, i);
      UPDATE app_state SET data=data-'bioRecords';` : ""}
    PREPARE visibility_catalog(text) AS SELECT jsonb_build_object('kind','catalog','projection',to_jsonb(p)) FROM (${catalogSql}) p;
    PREPARE visibility_detail(text,text) AS SELECT jsonb_build_object('kind','detail','projection',to_jsonb(p)) FROM (${detailSql}) p;
    PREPARE visibility_timeline(text,text,text) AS SELECT jsonb_build_object('kind','timeline','records',visible_timeline) FROM (${timelineSql}) p;
    EXECUTE visibility_catalog('visibility-test');
    EXECUTE visibility_detail('visibility-test','fish-a');
    EXECUTE visibility_timeline('visibility-test','fish-a','1');
    UPDATE app_state SET revision=2 WHERE id='visibility-test';
    EXECUTE visibility_timeline('visibility-test','fish-a','1');
    SELECT jsonb_build_object('kind','internal','records',${detachedHistory
      ? "(SELECT jsonb_agg(record ORDER BY position) FROM app_bio_records WHERE state_id=app_state.id)"
      : "data->'bioRecords'"}) FROM app_state WHERE id='visibility-test';
    ROLLBACK;`;
  const output = String(execFileSync("docker", ["exec", "-i", process.env.FISHROOM_TEST_POSTGRES_CONTAINER, "sh", "-c",
    'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'], { input: sql }));
  const results = output.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  const catalog = results.find(item => item.kind === "catalog").projection;
  const detail = results.find(item => item.kind === "detail").projection;
  const timelines = results.filter(item => item.kind === "timeline");
  assert.equal(timelines.length, 1, "a stale catalog revision cannot authorize a timeline");
  assert.deepEqual(timelines[0].records.map(row => row.id).sort(), ["old-photo", "visible-text", "visible-video"]);
  assert.deepEqual(catalog.bio_records.map(record => record.id).sort(), ["old-photo", "other-visible", "visible-video"]);
  assert.deepEqual(detail.bio_records.map(record => record.id).sort(), ["old-photo", "other-visible", "visible-text", "visible-video"]);
  for (const projection of [catalog, detail]) {
    const selected = selectLatest(projection.bio_records, new Set(["fish-a", "fish-b", "fish-c"]));
    assert.equal(selected.get("fish-a").record.id, "visible-video");
    assert.deepEqual(Array.from(selected.get("fish-a").photos), ["/uploads/old.jpg"]);
    assert.equal(selected.has("fish-b"), false);
  }
  assert.deepEqual(results.find(item => item.kind === "internal").records, records);
});
