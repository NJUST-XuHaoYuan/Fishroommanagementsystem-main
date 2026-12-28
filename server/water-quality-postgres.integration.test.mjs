import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { detachedHistory } from './bio-storage.mjs';

// Optional SQL integration against a caller-selected disposable Postgres container.
// Every write targets a transaction-local TEMP app_state shadow, never application data.
const source = readFileSync(new URL('./local-server.mjs', import.meta.url), 'utf8');
const start = source.indexOf('if (url.pathname === "/api/water-quality-records/save"');
const end = source.indexOf('if (url.pathname === "/api/products/delete"', start);
const route = source.slice(start, end);
const projection = route.match(/`(SELECT parts\.sites[\s\S]*?matching_water_records[\s\S]*?WHERE id = \$1)`/)[1];
const mutation = route.match(/`(UPDATE app_state SET data = data \|\|[\s\S]*?WHERE id = \$1)`/)[1];
const historySource = readFileSync(new URL('./mobile-maintenance-history.mjs', import.meta.url), 'utf8');
const history = runInNewContext(historySource.match(/`WITH source AS MATERIALIZED[\s\S]*?AS history_rows`/)[0], { detachedHistory });
const literal = value => `'${String(value).replaceAll("'", "''")}'`;

test('water save projects target, keeps unrelated large arrays and appends one bounded audit', () => {
  assert.doesNotMatch(route, /SELECT\s+data\s+FROM\s+app_state/i);
  assert.doesNotMatch(route, /JSON\.stringify\((?:state|nextState|nextRecords|operationLogs)\)/);
  const lock = route.indexOf('SELECT 1 FROM app_state WHERE id = $1 FOR UPDATE');
  assert(lock >= 0 && lock < route.indexOf('matching_water_records'));
  assert.equal((route.match(/UPDATE app_state SET data/g) || []).length, 1);
  assert.match(projection, /jsonb_to_record\(data\)/);
  assert.match(mutation, /'waterQualityRecords'[\s\S]*?'operationLogs'/);
  assert.match(mutation, /jsonb_set\(parts\."waterQualityRecords", ARRAY\[\$2::int::text\]/);
  assert.doesNotMatch(mutation, /jsonb_set\(data,|jsonb_array_elements\(.*"waterQualityRecords"/);
  assert.doesNotMatch(projection, /data\s*->\s*'(?:logs|bioRecords|waterQualityRecords|operationLogs)'\s+AS/);
  assert.match(history, /CASE WHEN raw_time ~/);
  assert.match(history, /history_time DESC NULLS LAST, kind, entry ->> 'id' DESC LIMIT \$5 OFFSET \$9/);
  assert.match(history, /count\(\*\)::int FROM normalized/);
});

test('real PostgreSQL executes locked target projection, create/update/delete and bounded three-kind history', {
  skip: !process.env.FISHROOM_TEST_POSTGRES_CONTAINER,
}, () => {
  const base = { sites: [{ id: 'nanjing' }], tankGroups: [{ id: 'g', siteId: 'nanjing', subTanks: [{ id: 's' }] }], personnel: [{ id: 'u' }],
    systemSettings: { untouched: true }, stock: [{ id: 'f', siteId: 'nanjing', subTankId: 's' }],
    waterQualityRecords: [{ id: 'foreign', siteId: 'jiangyin', tankGroupId: 'other', operator: 'other', measuredAt: '2026-11-27T01:00:00Z', values: [] }],
    logs: [{ id: 'old-text', siteId: 'nanjing', subTankId: 's', operator: 'u', date: '2026-11-27T08:00:00', notes: '旧水质纯文本，保留' }],
    bioRecords: [{ id: 'bio', stockItemId: 'f', operator: 'u', date: '2026-11-27T08:30:00', text: 'keep' }], operationLogs: [{ id: 'old-audit' }] };
  const record = { id: 'water', siteId: 'nanjing', tankGroupId: 'g', subTankId: 's', operator: 'u', createdBy: 'u', measuredAt: '2026-11-27T01:00:00Z',
    values: [{ parameterId: 'orp', parameterName: 'ORP', unit: 'mV', precision: 0, value: -10, testMethod: '仪器' },
      { parameterId: 'nitrate', parameterName: '硝酸盐', unit: 'mg/L', precision: 1, value: 0.01 }], photos: [], videos: [] };
  const changed = { ...record, notes: 'changed' };
  const detach = detachedHistory ? `
    CREATE TEMP TABLE app_bio_records (state_id text, position bigint, record jsonb, PRIMARY KEY(state_id,position)) ON COMMIT DROP;
    INSERT INTO app_bio_records SELECT id, ordinality, value FROM app_state,
      LATERAL jsonb_array_elements(data->'bioRecords') WITH ORDINALITY;
    UPDATE app_state SET data=data-'bioRecords';
    ALTER TABLE app_state ADD CHECK (NOT (data ? 'bioRecords'));` : '';
  const snapshot = detachedHistory
    ? "data || jsonb_build_object('bioRecords', (SELECT jsonb_agg(record ORDER BY position) FROM app_bio_records WHERE state_id='test'))"
    : 'data';
  const sql = `BEGIN;
    CREATE TEMP TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz DEFAULT now()) ON COMMIT DROP;
    INSERT INTO app_state (id,data) VALUES ('test', ${literal(JSON.stringify(base))}::jsonb);
    ${detach}
    SELECT 1 FROM app_state WHERE id='test' FOR UPDATE;
    PREPARE water_read(text,text) AS ${projection};
    PREPARE water_mutation(text,integer,jsonb,text,jsonb,integer) AS ${mutation};
    PREPARE own_history(text,text,text,text,integer,text,text,text,integer) AS ${history};
    EXECUTE water_mutation('test',null,${literal(JSON.stringify(record))}::jsonb,'create','{"id":"created"}',1);
    EXECUTE water_read('test','water');
    EXECUTE water_mutation('test',1,${literal(JSON.stringify(changed))}::jsonb,'update','{"id":"updated"}',1);
    EXECUTE own_history('test','','nanjing','s',10,'g','','',0);
    SELECT jsonb_build_object('marker','before_delete','data',${snapshot}) FROM app_state WHERE id='test';
    EXECUTE water_mutation('test',1,'null'::jsonb,'delete','{"id":"deleted"}',1);
    SELECT jsonb_build_object('marker','after_delete','data',${snapshot}) FROM app_state WHERE id='test';
    ROLLBACK;`;
  const output = String(execFileSync('docker', ['exec', '-i', process.env.FISHROOM_TEST_POSTGRES_CONTAINER, 'sh', '-c',
    'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'], { input: sql }));
  const parsed = output.split('\n').filter(line => line.startsWith('{') && line.includes('"marker"')).map(line => JSON.parse(line));
  const before = parsed.find(row => row.marker === 'before_delete').data;
  const after = parsed.find(row => row.marker === 'after_delete').data;
  assert.deepEqual(before.waterQualityRecords, [base.waterQualityRecords[0], changed]);
  assert.deepEqual(after.waterQualityRecords, base.waterQualityRecords);
  for (const key of ['logs', 'bioRecords', 'stock', 'systemSettings', 'personnel', 'tankGroups']) assert.deepEqual(after[key], base[key]);
  assert.deepEqual(before.operationLogs, [{ id: 'updated' }, { id: 'created' }]);
  assert.deepEqual(after.operationLogs, [{ id: 'deleted' }, { id: 'updated' }]);
  const historyLine = output.split('\n').find(line => /^\d+\|\[/.test(line));
  const historyRows = JSON.parse(historyLine.slice(historyLine.indexOf('|') + 1));
  for (const kind of ['water', 'tank', 'fish']) assert(historyRows.some(row => row.kind === kind), `${kind} returned by real history SQL`);
  assert.equal(historyRows.find(row => row.kind === 'water').entry.values[1].value, 0.01);
});
