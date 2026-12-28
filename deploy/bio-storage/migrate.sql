-- Apply with the previous backend stopped. No history leaves PostgreSQL.
BEGIN;
SET LOCAL lock_timeout='15s';
SET LOCAL statement_timeout='120s';
LOCK TABLE app_state IN ACCESS EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS app_bio_records (
  state_id text NOT NULL REFERENCES app_state(id) ON DELETE CASCADE,
  position bigint NOT NULL CHECK (position > 0),
  record jsonb NOT NULL,
  PRIMARY KEY(state_id, position)
);
DO $$
DECLARE src record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_state WHERE id='main') THEN RAISE EXCEPTION 'Missing main state'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app_state'::regclass AND conname='app_state_history_detached') THEN
    IF EXISTS (SELECT 1 FROM app_state WHERE data ? 'bioRecords') THEN RAISE EXCEPTION 'Mixed history schema'; END IF;
    RETURN;
  END IF;
  IF EXISTS(SELECT 1 FROM app_bio_records) THEN RAISE EXCEPTION 'Unexpected existing history'; END IF;
  FOR src IN SELECT id,data->'bioRecords' AS records FROM app_state LOOP
    IF jsonb_typeof(src.records) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Missing or malformed history'; END IF;
    INSERT INTO app_bio_records(state_id,position,record)
      SELECT src.id,i,item FROM jsonb_array_elements(src.records) WITH ORDINALITY AS r(item,i);
    IF src.records IS DISTINCT FROM COALESCE((SELECT jsonb_agg(record ORDER BY position)
        FROM app_bio_records WHERE state_id=src.id),'[]'::jsonb) THEN RAISE EXCEPTION 'History migration mismatch'; END IF;
    UPDATE app_state SET data=data-'bioRecords' WHERE id=src.id;
  END LOOP;
  ALTER TABLE app_state ADD CONSTRAINT app_state_history_detached CHECK (NOT (data ? 'bioRecords'));
END $$;
CREATE INDEX IF NOT EXISTS app_bio_stock_idx ON app_bio_records(state_id,(record->>'stockItemId'),position);
CREATE INDEX IF NOT EXISTS app_bio_id_idx ON app_bio_records(state_id,(btrim(COALESCE(record->>'id',''))));
CREATE INDEX IF NOT EXISTS app_bio_id_raw_idx ON app_bio_records(state_id,(record->>'id'));
CREATE INDEX IF NOT EXISTS app_bio_source_log_idx ON app_bio_records(state_id,(btrim(COALESCE(record->>'sourceLogId','')))) WHERE record->>'sourceType'='dailyLog';
CREATE OR REPLACE VIEW app_state_history AS
  SELECT s.id,s.data || jsonb_build_object('bioRecords',COALESCE(
    (SELECT jsonb_agg(record ORDER BY position) FROM app_bio_records WHERE state_id=s.id),'[]'::jsonb)) AS data,
    s.updated_at,s.revision FROM app_state s;
ANALYZE app_bio_records;
COMMIT;
