-- Restore current, including post-migration changes. Never restore stale backups.
BEGIN;
SET LOCAL lock_timeout='15s';
SET LOCAL statement_timeout='120s';
LOCK TABLE app_state IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='app_state'::regclass AND conname='app_state_history_detached') THEN
    IF to_regclass('app_bio_records') IS NOT NULL OR EXISTS(SELECT 1 FROM app_state WHERE NOT (data ? 'bioRecords')) THEN
      RAISE EXCEPTION 'Cannot establish inline history';
    END IF;
    RETURN;
  END IF;
  LOCK TABLE app_bio_records IN ACCESS EXCLUSIVE MODE;
  ALTER TABLE app_state DROP CONSTRAINT app_state_history_detached;
  UPDATE app_state s SET data=h.data FROM app_state_history h WHERE s.id=h.id;
  IF EXISTS(SELECT 1 FROM app_state s WHERE s.data->'bioRecords' IS DISTINCT FROM COALESCE(
      (SELECT jsonb_agg(record ORDER BY position) FROM app_bio_records WHERE state_id=s.id),'[]'::jsonb))
    THEN RAISE EXCEPTION 'Rollback history mismatch'; END IF;
  DROP VIEW app_state_history;
  DROP TABLE app_bio_records;
END $$;
COMMIT;
