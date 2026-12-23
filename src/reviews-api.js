// Accept only Google URLs that open a review composer for a specific business.
export function normalizeReviewUrl(value) {
  if (typeof value !== "string" || value.length > 1500) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    return null;
  if (
    url.hostname === "g.page" &&
    /^\/(?:r\/)?[\w.-]+\/review\/?$/.test(url.pathname)
  ) {
    return url.origin + url.pathname;
  }
  const place = url.searchParams.get("placeid");
  if (
    ["search.google.com", "www.google.com"].includes(url.hostname) &&
    url.pathname === "/local/writereview" &&
    /^[A-Za-z0-9_-]{10,256}$/.test(place || "")
  ) {
    return `https://search.google.com/local/writereview?placeid=${place}`;
  }
  return null;
}

export async function googleReviewUrl(env) {
  const row = await env.BOOKINGS_DB.prepare(
    "SELECT value FROM studio_settings WHERE name = 'google_review_url'",
  ).first();
  return normalizeReviewUrl(row?.value);
}

// Require the new dashboard and the invalidation trigger before exposing invitations.
export const REVIEW_ATTENDANCE_PROTOCOL = "attendance-v1";
export async function reviewAttendanceReady(request, env) {
  if (request.headers.get("X-Hesed-Review-Protocol") !== REVIEW_ATTENDANCE_PROTOCOL) return false;
  try {
    await env.BOOKINGS_DB.prepare("SELECT attendance_revision, review_attended_at FROM booking_requests LIMIT 0").all();
    const trigger = await env.BOOKINGS_DB.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='booking_requests' AND name='booking_review_attendance_changed'").first();
    return trigger?.name === "booking_review_attendance_changed";
  } catch { return false; }
}
function miamiClock(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const value = type => parts.find(p => p.type === type).value;
  return { today: `${value("year")}-${value("month")}-${value("day")}`, time: `${value("hour")}:${value("minute")}` };
}
export function reviewEligible(row, now = new Date()) {
  const { today, time } = miamiClock(now);
  return Boolean(row.review_attended_at && row.status === "confirmed" &&
    (row.requested_date < today || (row.requested_date === today && row.requested_time <= time)));
}

export async function reviewRoutes(
  request,
  env,
  url,
  { json, readBody, authorized, miamiToday },
) {
  const path = url.pathname;
  if (path === "/api/reviews") {
    if (request.method === "GET")
      return json({ review_url: await googleReviewUrl(env), reviews: [] });
    return json({ error: "local_reviews_retired" }, 410);
  }
  const complete = path.match(
    /^\/api\/admin\/bookings\/([0-9a-f-]{36})\/complete$/,
  );
  if (!complete && path !== "/api/admin/reviews") return null;
  if (!authorized(request, env.BOOKING_ADMIN_TOKEN))
    return json({ error: "unauthorized" }, 401);
  if (path === "/api/admin/reviews" && request.method === "GET") {
    return json({ review_url: await googleReviewUrl(env), reviews: [] });
  }
  if (path === "/api/admin/reviews" && request.method === "PUT") {
    const body = await readBody(request);
    const value = normalizeReviewUrl(body?.review_url);
    if (!value && body?.review_url !== "")
      return json({ error: "invalid_google_review_url" }, 400);
    await env.BOOKINGS_DB.prepare(
      "INSERT INTO studio_settings (name, value) VALUES ('google_review_url', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    )
      .bind(value || "")
      .run();
    return json({ review_url: value });
  }
  if (complete && ["POST", "GET"].includes(request.method)) {
    if (request.headers.get("X-Hesed-Review-Protocol") !== REVIEW_ATTENDANCE_PROTOCOL)
      return json({ error: "review_client_reload_required" }, 409);
    if (!await reviewAttendanceReady(request, env))
      return json({ error: "review_attendance_unavailable" }, 503);
    const write = request.method === "POST";
    const body = write ? await readBody(request) : null;
    const raw = url.searchParams.get("attendance_revision");
    const revision = write ? body?.attendance_revision : raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
    if (!Number.isSafeInteger(revision) || revision < 0)
      return json({ error: "review_client_reload_required" }, 409);
    // Fetch the setting before the final eligibility statement. Accessing or
    // copying a stale card is read-only and must validate the same occurrence.
    const reviewUrl = await googleReviewUrl(env);
    const now = new Date();
    const { today, time } = miamiClock(now);
    const row = write
      ? await env.BOOKINGS_DB.prepare(`
          UPDATE booking_requests
          SET completed_at = COALESCE(completed_at, ?),
              review_attended_at = COALESCE(review_attended_at, ?),
              updated_at = CASE WHEN review_attended_at IS NULL THEN CURRENT_TIMESTAMP ELSE updated_at END
          WHERE id=? AND attendance_revision=? AND status='confirmed'
            AND (requested_date < ? OR (requested_date = ? AND requested_time <= ?))
          RETURNING review_attended_at`)
          .bind(now.toISOString(), now.toISOString(), complete[1], revision, today, today, time).first()
      : await env.BOOKINGS_DB.prepare(`
          SELECT review_attended_at FROM booking_requests
          WHERE id=? AND attendance_revision=? AND status='confirmed'
            AND review_attended_at IS NOT NULL
            AND (requested_date < ? OR (requested_date = ? AND requested_time <= ?))`)
          .bind(complete[1], revision, today, today, time).first();
    if (!row?.review_attended_at)
      return json({ error: "appointment_not_completed" }, 409);
    return json({ review_attendance_protocol: REVIEW_ATTENDANCE_PROTOCOL, review_url: reviewUrl });
  }
  return json({ error: "not_found" }, 404);
}
