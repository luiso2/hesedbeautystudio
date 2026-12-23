-- Keep historical completion, but require a fresh attestation of this occurrence.
ALTER TABLE booking_requests ADD COLUMN attendance_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE booking_requests ADD COLUMN review_attended_at TEXT;
CREATE TRIGGER booking_review_attendance_changed
AFTER UPDATE OF status, requested_date, requested_time ON booking_requests
WHEN OLD.status <> NEW.status OR OLD.requested_date <> NEW.requested_date
  OR OLD.requested_time <> NEW.requested_time
BEGIN
  UPDATE booking_requests SET attendance_revision = OLD.attendance_revision + 1,
      review_attended_at = NULL WHERE id = NEW.id;
END;
