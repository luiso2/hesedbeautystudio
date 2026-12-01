CREATE TABLE loyalty_program (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  goal INTEGER NOT NULL CHECK(goal BETWEEN 2 AND 50),
  reward TEXT NOT NULL,
  qualifying_visit TEXT NOT NULL
);
CREATE TABLE loyalty_members (
  code TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL UNIQUE,
  apple_token TEXT NOT NULL,
  stamps INTEGER NOT NULL DEFAULT 0 CHECK(stamps >= 0),
  version INTEGER NOT NULL DEFAULT 0,
  updated_tag INTEGER NOT NULL DEFAULT 0,
  google_issued INTEGER NOT NULL DEFAULT 0,
  retry_after INTEGER NOT NULL DEFAULT 0,
  sync_pending INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX loyalty_pending ON loyalty_members(sync_pending) WHERE sync_pending = 1;
CREATE TABLE loyalty_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  code TEXT REFERENCES loyalty_members(code),
  kind TEXT NOT NULL CHECK(kind IN ('visit','redeem','program')),
  delta INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER loyalty_apply_event AFTER INSERT ON loyalty_events WHEN NEW.code IS NOT NULL
BEGIN
  UPDATE loyalty_members SET stamps = stamps + NEW.delta, version = version + 1,
    updated_tag = NEW.id, sync_pending = 1, retry_after = 0 WHERE code = NEW.code;
END;
CREATE TRIGGER loyalty_configured AFTER INSERT ON loyalty_program
BEGIN
  INSERT INTO loyalty_events(request_id,kind,delta) VALUES ('initial-program','program',0);
  UPDATE loyalty_members SET updated_tag = (SELECT max(id) FROM loyalty_events), sync_pending = 1;
END;
CREATE TABLE loyalty_devices (
  device TEXT NOT NULL,
  code TEXT NOT NULL REFERENCES loyalty_members(code),
  push_token TEXT NOT NULL,
  PRIMARY KEY(device, code)
);
CREATE INDEX loyalty_push ON loyalty_devices(code);
