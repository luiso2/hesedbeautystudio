-- WhatsApp appointment reminders, in-chat reschedule/cancel tracking.
ALTER TABLE booking_requests ADD COLUMN reminder_90m_sent_at INTEGER;
ALTER TABLE booking_requests ADD COLUMN reminder_30m_sent_at INTEGER;
ALTER TABLE booking_requests ADD COLUMN rescheduled_at INTEGER;
ALTER TABLE booking_requests ADD COLUMN cancelled_at INTEGER;
ALTER TABLE booking_requests ADD COLUMN reminder_confirmed_at INTEGER;

CREATE INDEX IF NOT EXISTS booking_requests_reminder_idx
  ON booking_requests(requested_date, requested_time)
  WHERE payment_status = 'paid';
