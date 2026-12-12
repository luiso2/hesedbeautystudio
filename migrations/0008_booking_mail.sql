-- An event and BOTH destinations commit with the booking. No historical backfill.
CREATE TABLE booking_notices (
  event_key TEXT PRIMARY KEY,
  booking_id TEXT REFERENCES booking_requests(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  amount_cents INTEGER,
  checkout_email TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX booking_notices_by_booking ON booking_notices(booking_id, created_at);

CREATE TABLE booking_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL REFERENCES booking_notices(event_key) ON DELETE CASCADE,
  audience TEXT NOT NULL CHECK(audience IN ('studio','customer')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  accepted_at INTEGER,
  last_error TEXT,
  UNIQUE(event_key, audience)
);
CREATE INDEX booking_mail_due ON booking_mail(retry_at, id) WHERE accepted_at IS NULL;

CREATE TRIGGER booking_notice_mail AFTER INSERT ON booking_notices BEGIN
  INSERT INTO booking_mail(event_key, audience) VALUES(NEW.event_key, 'studio');
  INSERT INTO booking_mail(event_key, audience)
    SELECT NEW.event_key, 'customer'
    WHERE COALESCE(NEW.checkout_email, (SELECT customer_email FROM booking_requests WHERE id = NEW.booking_id), '') <> '';
END;

CREATE TRIGGER booking_received_notice AFTER INSERT ON booking_requests
WHEN NEW.customer_email IS NOT NULL AND NEW.merktop_link_id IS NOT NULL BEGIN
  INSERT INTO booking_notices(event_key, booking_id, kind, amount_cents)
    VALUES('request/' || NEW.id, NEW.id, 'request', NEW.deposit_cents);
END;

CREATE TRIGGER booking_status_notice AFTER UPDATE OF status ON booking_requests
WHEN OLD.status <> NEW.status BEGIN
  INSERT INTO booking_notices(event_key, booking_id, kind)
    VALUES('status/' || lower(hex(randomblob(16))), NEW.id, NEW.status);
END;

CREATE TRIGGER booking_payment_notice AFTER UPDATE OF payment_status ON booking_requests
WHEN NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid' BEGIN
  INSERT OR IGNORE INTO booking_notices(event_key, booking_id, kind, amount_cents)
    VALUES('paid/' || NEW.merktop_deposit_id, NEW.id, 'paid', NEW.deposit_cents);
END;
