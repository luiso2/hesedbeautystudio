export const DEFAULT_SCHEDULE = {
  timeZone: "America/New_York",
  days: {
    1: { open: "09:00", close: "19:00" },
    2: { open: "09:00", close: "19:00" },
    3: { open: "09:00", close: "19:00" },
    4: { open: "09:00", close: "19:00" },
    5: { open: "09:00", close: "19:00" },
    6: { open: "09:00", close: "19:00" },
  },
  slotStepMinutes: 60,
  defaultDurationMinutes: 60,
  bufferMinutes: 0,
  closures: [],
};

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

const fromMinutes = (total) => {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};

export function miamiNowParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const pick = (type) => parts.find((p) => p.type === type)?.value || "00";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return {
    date: `${pick("year")}-${pick("month")}-${pick("day")}`,
    minutes: Number(hour) * 60 + Number(pick("minute")),
  };
}

export function dayOfWeekForDate(dateStr) {
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getUTCDay();
}

export async function loadSchedule(db) {
  if (!db) return DEFAULT_SCHEDULE;
  try {
    const row = await db.prepare("SELECT value FROM studio_settings WHERE name = 'booking_schedule'").first();
    if (!row?.value) return DEFAULT_SCHEDULE;
    const parsed = JSON.parse(row.value);
    if (!parsed || typeof parsed !== "object" || !parsed.days) return DEFAULT_SCHEDULE;
    return { ...DEFAULT_SCHEDULE, ...parsed };
  } catch {
    return DEFAULT_SCHEDULE;
  }
}

export function itemDurationMinutes(item, defaultMinutes = 60) {
  if (!item) return defaultMinutes;
  const opt = item.optionId || item.option_id || "";
  if (opt === "90-min") return 90;
  if (opt === "60-min") return 60;
  return defaultMinutes;
}

export function cartDurationMinutes(items, defaultMinutes = 60) {
  if (!Array.isArray(items) || !items.length) return defaultMinutes;
  const sum = items.reduce((acc, item) => acc + itemDurationMinutes(item, defaultMinutes), 0);
  return Math.max(defaultMinutes, Math.min(240, sum));
}

export function rowDurationMinutes(row, defaultMinutes = 60) {
  try {
    const items = JSON.parse(row.items_json || "[]");
    if (Array.isArray(items) && items.length) return cartDurationMinutes(items, defaultMinutes);
  } catch { /* legacy row */ }
  return row.option_id === "90-min" ? 90 : defaultMinutes;
}

export async function getAvailableSlots(db, dateStr, durationMinutes = 60, now = new Date()) {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { date: dateStr, open: false, reason: "invalid_date", slots: [] };
  }
  const schedule = await loadSchedule(db);
  const dow = dayOfWeekForDate(dateStr);
  if (dow === null) return { date: dateStr, open: false, reason: "invalid_date", slots: [] };
  if (Array.isArray(schedule.closures) && schedule.closures.includes(dateStr)) {
    return { date: dateStr, open: false, reason: "closed_holiday", slots: [] };
  }
  const hours = schedule.days?.[String(dow)] ?? schedule.days?.[dow];
  if (!hours?.open || !hours?.close) {
    return { date: dateStr, open: false, reason: "closed_day", slots: [] };
  }
  const openMin = toMinutes(hours.open);
  const closeMin = toMinutes(hours.close);
  if (openMin === null || closeMin === null || openMin >= closeMin) {
    return { date: dateStr, open: false, reason: "closed_day", slots: [] };
  }

  const step = Math.max(15, Number(schedule.slotStepMinutes) || 60);
  const buffer = Math.max(0, Number(schedule.bufferMinutes) || 0);
  const defaultDur = Math.max(30, Number(schedule.defaultDurationMinutes) || 60);
  const duration = Math.max(30, Number(durationMinutes) || defaultDur);

  const nowMiami = miamiNowParts(now);
  if (dateStr < nowMiami.date) {
    return { date: dateStr, open: false, reason: "past_date", slots: [] };
  }

  const { results } = await db.prepare(
    `SELECT requested_time, items_json, option_id, status, payment_status, created_at
     FROM booking_requests
     WHERE requested_date = ?
       AND status NOT IN ('cancelled', 'declined')
       AND payment_status NOT IN ('refunded', 'expired')`
  ).bind(dateStr).all();

  const thirtyMinAgoMs = now.getTime() - 30 * 60 * 1000;
  const occupied = [];
  for (const row of results || []) {
    const isFirm = row.status === "confirmed" || row.payment_status === "paid";
    let isActiveHold = false;
    if (!isFirm && row.payment_status === "awaiting_payment" && row.created_at) {
      const createdMs = Date.parse(String(row.created_at).replace(" ", "T") + "Z");
      if (!Number.isNaN(createdMs) && createdMs >= thirtyMinAgoMs) isActiveHold = true;
    }
    if (!isFirm && !isActiveHold) continue;
    const start = toMinutes(row.requested_time);
    if (start === null) continue;
    const dur = rowDurationMinutes(row, defaultDur);
    occupied.push([start - buffer, start + dur + buffer]);
  }

  const minStart = dateStr === nowMiami.date ? nowMiami.minutes + 60 : openMin;
  const slots = [];
  for (let start = openMin; start + duration <= closeMin; start += step) {
    if (start < minStart) continue;
    const end = start + duration;
    const overlaps = occupied.some(([oStart, oEnd]) => start < oEnd && end > oStart);
    if (!overlaps) slots.push(fromMinutes(start));
  }
  return { date: dateStr, open: true, slots };
}

export async function getNextOpenDays(db, fromDateStr, durationMinutes = 60, count = 4, now = new Date()) {
  const startStr = fromDateStr && /^\d{4}-\d{2}-\d{2}$/.test(fromDateStr) ? fromDateStr : miamiNowParts(now).date;
  const base = new Date(`${startStr}T12:00:00Z`);
  const days = [];
  for (let offset = 0; offset < 14 && days.length < count; offset++) {
    const d = new Date(base);
    d.setUTCDate(base.getUTCDate() + offset);
    const iso = d.toISOString().slice(0, 10);
    const res = await getAvailableSlots(db, iso, durationMinutes, now);
    if (res.open && res.slots.length > 0) days.push(res);
  }
  return days;
}
