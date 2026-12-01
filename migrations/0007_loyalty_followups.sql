ALTER TABLE loyalty_events ADD COLUMN service_id TEXT;
ALTER TABLE loyalty_events ADD COLUMN option_id TEXT;
ALTER TABLE loyalty_events ADD COLUMN followup_on TEXT;
ALTER TABLE loyalty_events ADD COLUMN followup_active INTEGER NOT NULL DEFAULT 0;
CREATE INDEX loyalty_followup_due ON loyalty_events(followup_on,code) WHERE followup_active=1;
CREATE INDEX loyalty_member_visits ON loyalty_events(code,id DESC);
CREATE INDEX loyalty_updates ON loyalty_members(updated_tag);

-- All pass revisions share one increasing sequence, including cancellations without a stamp.
DROP TRIGGER loyalty_apply_event;
CREATE TRIGGER loyalty_apply_event AFTER INSERT ON loyalty_events WHEN NEW.code IS NOT NULL
BEGIN
  UPDATE loyalty_events SET followup_active=0 WHERE code=NEW.code AND service_id=NEW.service_id
    AND followup_active=1 AND id<NEW.id;
  UPDATE loyalty_members SET stamps=stamps+NEW.delta, version=version+1,
    updated_tag=(SELECT max(updated_tag)+1 FROM loyalty_members), sync_pending=1, retry_after=0
    WHERE code=NEW.code;
END;
DROP TRIGGER loyalty_configured;
CREATE TRIGGER loyalty_configured AFTER INSERT ON loyalty_program
BEGIN
  INSERT INTO loyalty_events(request_id,kind,delta) VALUES ('initial-program','program',0);
  UPDATE loyalty_members SET updated_tag=(SELECT max(updated_tag)+1 FROM loyalty_members), sync_pending=1;
END;
CREATE TRIGGER loyalty_cancel_followup AFTER UPDATE OF followup_active ON loyalty_events
WHEN OLD.followup_active=1 AND NEW.followup_active=0
BEGIN
  UPDATE loyalty_members SET updated_tag=(SELECT max(updated_tag)+1 FROM loyalty_members),
    sync_pending=1, retry_after=0 WHERE code=NEW.code;
END;
CREATE TABLE loyalty_web_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL REFERENCES loyalty_members(code),
  endpoint TEXT NOT NULL UNIQUE
);
CREATE INDEX loyalty_web_member ON loyalty_web_devices(code);
-- One delivery per card, destination and local date even if several services are due.
CREATE TABLE loyalty_followup_delivery (
  code TEXT NOT NULL REFERENCES loyalty_members(code),
  due TEXT NOT NULL,
  target TEXT NOT NULL,
  retry_at INTEGER NOT NULL,
  finished INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(code,due,target)
);
