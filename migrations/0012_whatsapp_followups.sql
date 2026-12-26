-- Automated WhatsApp client follow-ups for María Hesed:
-- abandoned booking / lead, post-service review request, and 30-day re-booking reminder.
-- Expand-only: one new log table and one opt-out table. No existing table is modified.

CREATE TABLE IF NOT EXISTS wa_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('abandoned', 'post_service', 'rebook_30d')),
  subject_key TEXT NOT NULL,
  episode TEXT NOT NULL,
  phone TEXT NOT NULL,
  booking_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
  channel TEXT CHECK(channel IS NULL OR channel IN ('session', 'template')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  provider_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  sent_at INTEGER,
  UNIQUE(kind, subject_key, episode)
);

CREATE INDEX IF NOT EXISTS wa_followups_phone_idx ON wa_followups(phone, kind, sent_at);

-- Clients who asked not to receive follow-up messages (BAJA / STOP / "no más mensajes").
CREATE TABLE IF NOT EXISTS wa_opt_outs (
  phone TEXT PRIMARY KEY,
  opted_out_at INTEGER NOT NULL DEFAULT (unixepoch()),
  reason TEXT
);
