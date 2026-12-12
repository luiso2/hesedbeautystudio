import test from "node:test";
import assert from "node:assert/strict";
import { bookingDetails } from "../src/booking-details.js";
import { DatabaseSync } from "node:sqlite";

test("only the exact website, link and deposit match reveals a preferred time, never contact details", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE booking_requests (id,merktop_link_id,merktop_deposit_id,requested_date,requested_time,status,created_at,service_name,option_name,items_json,customer_phone);
    INSERT INTO booking_requests VALUES ('r','l','d','2027-01-01','13:30','pending','2026-12-11 14:00:00','Massage',null,'[]','private');`);
  const db = {
    prepare: query => ({bind: (...params) => () => ({results: sql.prepare(query).all(...params)})}),
    batch: queries => queries.map(q => q()),
  };
  const item = { ref: "r", link_id: "l", deposit_id: "d" };
  assert.deepEqual(await bookingDetails(db, {bookings: [item]}), [{ ...item,
    requested_date: "2027-01-01", requested_time: "13:30", status: "pending",
    created_at: Date.parse("2026-12-11T14:00:00Z"), time_zone: "America/New_York", service: "Massage",
  }]);
  for (const key of Object.keys(item))
    assert.deepEqual(await bookingDetails(db, {bookings: [{...item, [key]: "other"}]}), []);
  assert.equal(await bookingDetails(db, {bookings: Array(31).fill(item)}), null);
  sql.close();
});
