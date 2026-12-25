-- WhatsApp AI sales & booking bot state, message deduplication, outbox mirroring booking_notices,
-- and configurable default studio schedule for autonomous availability.

CREATE TABLE IF NOT EXISTS wa_conversations (
  phone TEXT PRIMARY KEY,
  customer_name TEXT,
  customer_email TEXT,
  language TEXT NOT NULL DEFAULT 'es' CHECK(language IN ('es', 'en')),
  state TEXT NOT NULL DEFAULT 'browsing',
  discount_tier INTEGER NOT NULL DEFAULT 15 CHECK(discount_tier IN (15, 25, 30)),
  items_json TEXT,
  preferred_date TEXT,
  preferred_time TEXT,
  terms_accepted INTEGER NOT NULL DEFAULT 0,
  booking_id TEXT REFERENCES booking_requests(id),
  payment_url TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  last_inbound_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS wa_conversations_booking_idx
  ON wa_conversations(booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wa_messages (
  message_id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  received_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS wa_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  booking_id TEXT REFERENCES booking_requests(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'skipped_24h', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  accepted_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS wa_outbox_due
  ON wa_outbox(retry_at, id) WHERE status = 'pending';

CREATE TRIGGER IF NOT EXISTS booking_notice_whatsapp AFTER INSERT ON booking_notices
WHEN NEW.booking_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO wa_outbox(event_key, booking_id, phone, kind, amount_cents)
  SELECT 'wa/' || NEW.event_key, NEW.booking_id, b.customer_phone, NEW.kind, NEW.amount_cents
  FROM booking_requests b
  WHERE b.id = NEW.booking_id AND COALESCE(TRIM(b.customer_phone), '') <> '';
END;

INSERT OR IGNORE INTO studio_settings(name, value) VALUES (
  'booking_schedule',
  '{"timeZone":"America/New_York","days":{"1":{"open":"09:00","close":"19:00"},"2":{"open":"09:00","close":"19:00"},"3":{"open":"09:00","close":"19:00"},"4":{"open":"09:00","close":"19:00"},"5":{"open":"09:00","close":"19:00"},"6":{"open":"09:00","close":"19:00"}},"slotStepMinutes":60,"defaultDurationMinutes":60,"bufferMinutes":0,"closures":[]}'
);
