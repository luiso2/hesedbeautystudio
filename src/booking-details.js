// Called only after verifying the timestamped Merktop signature. Never
// return a request on the strength of the public ref alone.
export async function bookingDetails(db, data) {
  const ids = data?.bookings;
  if (!Array.isArray(ids) || !ids.length || ids.length > 30) return null;
  const valid = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
  if (!ids.every(row => valid(row?.ref) && valid(row.link_id) && valid(row.deposit_id))) return null;
  const results = await db.batch(ids.map(row => db.prepare(
    `SELECT id AS ref, merktop_link_id AS link_id, merktop_deposit_id AS deposit_id,
            requested_date, requested_time, status, created_at, service_name, option_name, items_json
       FROM booking_requests WHERE id=? AND merktop_link_id=? AND merktop_deposit_id=?`
  ).bind(row.ref, row.link_id, row.deposit_id)));
  return results.flatMap(({ results }) => results.map(row => {
    let items = [];
    try { items = JSON.parse(row.items_json || "[]"); } catch { /* legacy row */ }
    const names = Array.isArray(items) ? items.map(item =>
      [item?.name?.es, item?.optionName?.es].filter(Boolean).join(" · ")).filter(Boolean) : [];
    return {
      ref: row.ref, link_id: row.link_id, deposit_id: row.deposit_id,
      requested_date: row.requested_date, requested_time: row.requested_time,
      time_zone: "America/New_York", status: row.status,
      created_at: Date.parse(row.created_at.replace(" ", "T") + "Z"),
      service: (names.join(" + ") || [row.service_name, row.option_name].filter(Boolean).join(" · ")).slice(0, 1000),
    };
  }));
}
