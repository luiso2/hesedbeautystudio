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
  // Recovery version: preserve the stored Google link, but suspend invitation
  // reads, setting writes and attendance mutations. Public general reviews stay intact.
  if (path === "/api/admin/reviews" && request.method === "GET")
    return json({ review_url: null, reviews: [], review_attendance_protocol: null });
  if (complete || path === "/api/admin/reviews")
    return json({ error: "review_attendance_unavailable" }, 503);
  return json({ error: "not_found" }, 404);
}
