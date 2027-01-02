// A reconciliation receipt is not a confirmed appointment. Preserve only bounded
// signed identifiers and an explicitly supplied, valid appointment timestamp.
export const isBookingRef = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const validAppointment = v => Number.isSafeInteger(v) && v >= 1e12 && v < 4102444800000;
export function directReceiptDisposition(data) {
  const explicitGeneric = data.reservation_mode === false || data.reservation_mode === 0 || data.reservation_mode === '0';
  const suppliedDate = data.booking_at !== undefined && data.booking_at !== null && data.booking_at !== '';
  return explicitGeneric && !suppliedDate
    ? ['intentionally_unscheduled','non_appointment_link']
    : ['needs_review',suppliedDate ? 'missing_booking_reference' : 'unknown_booking_intent'];
}

export function receiptStatement(db, event, status, reason) {
  const data = event.data;
  return db.prepare(`INSERT INTO booking_reconciliation_receipts
    (deposit_id,status,reason,link_id,reference_id,booking_at_ms,first_event_id,last_event_id,last_event_created)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(deposit_id) DO UPDATE SET
      status=excluded.status,reason=excluded.reason,link_id=excluded.link_id,
      reference_id=COALESCE(excluded.reference_id,booking_reconciliation_receipts.reference_id),
      booking_at_ms=COALESCE(excluded.booking_at_ms,booking_reconciliation_receipts.booking_at_ms),
      last_event_id=excluded.last_event_id,last_event_created=excluded.last_event_created,updated_at=unixepoch()
    WHERE booking_reconciliation_receipts.last_event_id<>excluded.last_event_id
      AND ((booking_reconciliation_receipts.status='intentionally_unscheduled' AND excluded.status='needs_review')
        OR (booking_reconciliation_receipts.status=excluded.status
          AND (excluded.last_event_created>booking_reconciliation_receipts.last_event_created
            OR (excluded.last_event_created=booking_reconciliation_receipts.last_event_created
              AND excluded.last_event_id>booking_reconciliation_receipts.last_event_id))))`)
    .bind(data.deposit_id,status,reason,data.link_id,isBookingRef(data.ref)?data.ref:null,
      validAppointment(data.booking_at)?data.booking_at:null,event.id,event.id,event.created);
}

export function receiptForDeposit(db, depositId) {
  return db.prepare('SELECT deposit_id,status,reason,booking_id FROM booking_reconciliation_receipts WHERE deposit_id=?')
    .bind(depositId).first();
}

// Only an actual existing request with the same paid deposit can resolve a
// receipt. Never create a request, slot, payment, notice, or change its status.
export function resolveReceipt(db, event) {
  const { data } = event;
  return db.prepare(`UPDATE booking_reconciliation_receipts SET
    status='resolved',reason='payment_linked_to_request',booking_id=?,last_event_id=?,last_event_created=?,updated_at=unixepoch()
    WHERE deposit_id=? AND status<>'resolved' AND EXISTS(
      SELECT 1 FROM booking_requests WHERE id=? AND merktop_deposit_id=? AND payment_status='paid')`)
    .bind(data.ref,event.id,event.created,data.deposit_id,data.ref,data.deposit_id).run();
}

export async function receiptResponse(db, depositId) {
  const receipt = await receiptForDeposit(db,depositId);
  // Do not acknowledge persistence if no durable row was written.
  if (!receipt) throw new Error('reconciliation_receipt_missing');
  return {ok:true,type:'deposit.paid',ref:receipt.booking_id??null,
    booking_receipt:{deposit_id:receipt.deposit_id,status:receipt.status,reason:receipt.reason,booking_id:receipt.booking_id??null},
    needs_review:receipt.status==='needs_review'};
}
