import catalog from "./booking-catalog.json" with { type: "json" };
import { googleFollowup, walletOptions } from "./loyalty-wallet.js";
import { sendWebReminder } from "./loyalty-webpush.js";

const monthlyChoice = new Set([
  "facial-deep-clean",
  "facial-detox",
  "yoga-facial",
  "masaje-relajante-sueco",
  "masaje-piedras-calientes",
  "masaje-aromaterapia",
]);
export const serviceMenu = catalog.map(({ id, name, category, options }) => ({
  id,
  name: name.es,
  category,
  suggested: monthlyChoice.has(id) ? "month" : "date",
  options: options?.map((o) => ({ id: o.id, name: o.name.es })) || [],
}));
const services = new Map(serviceMenu.map((s) => [s.id, s]));
export const miamiDay = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

function afterMonths(today, months) {
  const [year, month, day] = today.split("-").map(Number);
  const end = new Date(Date.UTC(year, month + months, 0));
  end.setUTCDate(Math.min(day, end.getUTCDate()));
  return end.toISOString().slice(0, 10);
}

export function visitPlan(body, today = miamiDay()) {
  // Legacy clients can still record a plain stamp.
  if (
    body.serviceId === undefined &&
    body.followup === undefined &&
    body.optionId === undefined
  )
    return { service: null, option: null, due: null };
  const service = services.get(body.serviceId);
  if (
    !service ||
    (service.options.length
      ? !service.options.some((o) => o.id === body.optionId)
      : body.optionId != null)
  )
    throw Error("invalid_service");
  let due = null;
  if (body.followup != null) {
    const { consent, interval, date } = body.followup;
    if (consent !== true) throw Error("consent_required");
    if (interval === "month" || interval === "quarter")
      due = afterMonths(today, interval === "month" ? 1 : 3);
    else if (
      interval === "date" &&
      typeof date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
      const parsed = Date.parse(date + "T12:00:00Z");
      if (
        Number.isFinite(parsed) &&
        new Date(parsed).toISOString().slice(0, 10) === date
      )
        due = date;
    }
    if (!due || due <= today || due > afterMonths(today, 12))
      throw Error("invalid_date");
  }
  return { service: service.id, option: body.optionId || null, due };
}

export async function visitDetails(db, code) {
  const rows = await db
    .prepare(
      `SELECT id,service_id,option_id,created_at,followup_on,followup_active
    FROM loyalty_events WHERE code=? AND service_id IS NOT NULL AND
    (id=(SELECT max(id) FROM loyalty_events WHERE code=? AND service_id IS NOT NULL)
      OR (followup_active=1 AND followup_on>=?)) ORDER BY id DESC`,
    )
    .bind(code, code, miamiDay())
    .all();
  return rows.results.map((row) => {
    const s = services.get(row.service_id);
    const option = s?.options.find((o) => o.id === row.option_id);
    return {
      id: row.id,
      service: [s?.name || row.service_id, option?.name]
        .filter(Boolean)
        .join(" · "),
      visited: row.created_at,
      followup: row.followup_active ? row.followup_on : null,
    };
  });
}

export async function nextFollowup(db, code) {
  return (
    (
      await db
        .prepare(
          "SELECT min(followup_on) AS due FROM loyalty_events WHERE code=? AND followup_active=1 AND followup_on>=?",
        )
        .bind(code, miamiDay())
        .first()
    )?.due || null
  );
}

// Recheck eligibility after taking the lease so a cancelled or superseded visit is skipped.
const destinations = `WITH due AS (SELECT DISTINCT code, followup_on AS due FROM loyalty_events WHERE followup_active=1 AND followup_on=?),
  targets AS (SELECT due.*, 'web-' || d.id AS target, d.endpoint FROM due JOIN loyalty_web_devices d USING(code) WHERE ?=1
    UNION ALL SELECT due.*, 'google' AS target, NULL AS endpoint FROM due JOIN loyalty_members m USING(code) WHERE ?=1 AND m.google_issued=1)`;

export async function dispatchFollowups(env, now = new Date()) {
  const localHour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/New_York",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );
  if (localHour < 10 || localHour >= 20) return;
  const today = miamiDay(now),
    db = env.BOOKINGS_DB;
  const args = [
    today,
    Number(!!env.LOYALTY_WEB_PUSH),
    Number(walletOptions(env).google),
  ];
  const { results } = await db
    .prepare(
      destinations +
        ` SELECT t.* FROM targets t LEFT JOIN loyalty_followup_delivery d USING(code,due,target)
    WHERE d.target IS NULL OR (d.finished=0 AND d.retry_at<=unixepoch()) ORDER BY t.code,t.target LIMIT 8`,
    )
    .bind(...args)
    .all();
  for (const row of results) {
    const key = [row.code, today, row.target];
    const lease = await db
      .prepare(
        `INSERT INTO loyalty_followup_delivery(code,due,target,retry_at) VALUES(?,?,?,unixepoch()+600)
      ON CONFLICT(code,due,target) DO UPDATE SET retry_at=excluded.retry_at WHERE finished=0 AND retry_at<=unixepoch()
      RETURNING retry_at`,
      )
      .bind(...key)
      .first();
    if (!lease) continue;
    try {
      const eligible = await db
        .prepare(
          destinations + " SELECT 1 FROM targets WHERE code=? AND target=?",
        )
        .bind(...args, row.code, row.target)
        .first();
      if (eligible) {
        if (row.target === "google") await googleFollowup(env, row.code, today);
        else if (!(await sendWebReminder(env, row.endpoint, today)))
          await db
            .prepare(
              "DELETE FROM loyalty_web_devices WHERE code=? AND endpoint=?",
            )
            .bind(row.code, row.endpoint)
            .run();
      }
      await db
        .prepare(
          "UPDATE loyalty_followup_delivery SET finished=1 WHERE code=? AND due=? AND target=? AND retry_at=?",
        )
        .bind(...key, lease.retry_at)
        .run();
    } catch {
      console.error(
        "loyalty_followup_retry",
        row.target === "google" ? "google" : "web",
      );
    }
  }
}
