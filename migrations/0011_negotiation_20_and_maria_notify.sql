-- Allow the 20% negotiation step and track one-time new-lead notification to María.
-- SQLite cannot alter a CHECK constraint, so rebuild wa_conversations preserving all rows.
PRAGMA foreign_keys = OFF;

CREATE TABLE wa_conversations_new (
  phone TEXT PRIMARY KEY,
  customer_name TEXT,
  customer_email TEXT,
  language TEXT NOT NULL DEFAULT 'es' CHECK(language IN ('es', 'en')),
  state TEXT NOT NULL DEFAULT 'browsing',
  discount_tier INTEGER NOT NULL DEFAULT 15 CHECK(discount_tier IN (15, 20, 25, 30)),
  items_json TEXT,
  preferred_date TEXT,
  preferred_time TEXT,
  terms_accepted INTEGER NOT NULL DEFAULT 0,
  booking_id TEXT REFERENCES booking_requests(id),
  payment_url TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  last_inbound_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  maria_lead_notified_at INTEGER
);

INSERT INTO wa_conversations_new
  (phone, customer_name, customer_email, language, state, discount_tier, items_json,
   preferred_date, preferred_time, terms_accepted, booking_id, payment_url, history_json,
   last_inbound_at, created_at, updated_at)
SELECT phone, customer_name, customer_email, language, state, discount_tier, items_json,
   preferred_date, preferred_time, terms_accepted, booking_id, payment_url, history_json,
   last_inbound_at, created_at, updated_at
FROM wa_conversations;

DROP TABLE wa_conversations;
ALTER TABLE wa_conversations_new RENAME TO wa_conversations;

CREATE INDEX IF NOT EXISTS wa_conversations_booking_idx
  ON wa_conversations(booking_id) WHERE booking_id IS NOT NULL;

PRAGMA foreign_keys = ON;

-- Lead details for María's email when a new WhatsApp client starts chatting (no booking yet).
CREATE TABLE IF NOT EXISTS maria_lead_notes (
  event_key TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  name TEXT,
  service TEXT,
  message TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
