-- Operational payment-link reconciliation, not a booking, payment ledger or notice.
-- No historical backfill, external identifiers only, no contact/amount/secret data.
CREATE TABLE booking_reconciliation_receipts (
  deposit_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('intentionally_unscheduled','needs_review','resolved')),
  reason TEXT NOT NULL,
  link_id TEXT NOT NULL,
  reference_id TEXT,
  booking_at_ms INTEGER,
  first_event_id TEXT NOT NULL,
  last_event_id TEXT NOT NULL,
  last_event_created INTEGER NOT NULL,
  booking_id TEXT REFERENCES booking_requests(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX booking_reconciliation_status ON booking_reconciliation_receipts(status,updated_at);
