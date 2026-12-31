// Only a completed case is a debit. No personal material is kept in app_state.
export const FISH_ANALYSIS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS fish_analysis_settings (
    state_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 100000),
    enabled BOOLEAN NOT NULL,
    credential TEXT,
    tested_at TIMESTAMPTZ,
    CHECK (NOT enabled OR (credential IS NOT NULL AND tested_at IS NOT NULL)),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_by TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS fish_analysis_events (
    state_id TEXT NOT NULL,
    target TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(state_id,target,revision)
  );
  -- An attempt is also the immutable debit receipt when finished. Only that
  -- transition affects points. Deleting personal results cannot mint points.
  CREATE TABLE IF NOT EXISTS mini_fish_cases (
    state_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    mini_id UUID NOT NULL,
    binding_revision TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 100000),
    setting_revision INTEGER NOT NULL,
    provider TEXT NOT NULL,
    consent_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','failed','insufficient','completed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    finished_at TIMESTAMPTZ,
    feedback TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (state_id,request_id),
    CHECK ((status = 'pending') = (finished_at IS NULL))
  );
  CREATE INDEX IF NOT EXISTS mini_fish_case_history ON mini_fish_cases(state_id,customer_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS mini_fish_case_account ON mini_fish_cases(state_id,mini_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS mini_fish_case_rate ON mini_fish_cases(state_id,created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS mini_fish_case_one_pending ON mini_fish_cases(state_id,customer_id)
    WHERE status='pending';
  CREATE TABLE IF NOT EXISTS mini_fish_reports (
    state_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    mini_id UUID NOT NULL REFERENCES mini_customers(id) ON DELETE CASCADE,
    species TEXT NOT NULL,
    result JSONB NOT NULL,
    PRIMARY KEY (state_id,request_id),
    FOREIGN KEY(state_id,request_id) REFERENCES mini_fish_cases(state_id,request_id)
  );
`;

export function analysisError(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode, analysisFailure: true });
}

export function onlyFields(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) analysisError(400, "提交内容格式不正确");
}

export function analysisText(value, length, label, required = true, multiline = false) {
  if (typeof value !== "string" || value.length > length || (required && !value.trim()) ||
      /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || (!multiline && /[\r\n]/.test(value))) {
    analysisError(400, `请检查${label}，最多 ${length} 字`);
  }
  return value.replace(/\r\n?/g, "\n").trim();
}
