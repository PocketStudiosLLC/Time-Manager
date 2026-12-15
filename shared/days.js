// Day, week and year bucketing with a configurable reset hour (spec §5.3–5.4).

const HOUR = 3600 * 1000;

function pad(n) { return String(n).padStart(2, "0"); }

/** Local "YYYY-MM-DD" of the reset-adjusted day containing `ts`. */
export function dayKey(ts, resetHour = 0) {
  const d = new Date(ts - resetHour * HOUR);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Timestamp of the next reset strictly after `ts`. */
export function nextReset(ts, resetHour = 0) {
  const d = new Date(ts);
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate(), resetHour, 0, 0, 0);
  if (r.getTime() <= ts) r.setDate(r.getDate() + 1);
  return r.getTime();
}

/** Split [start, end) at reset boundaries: [{day, sec}]. */
export function splitByDay(start, end, resetHour = 0) {
  const out = [];
  let s = start;
  while (s < end) {
    const boundary = nextReset(s, resetHour);
    const e = Math.min(end, boundary);
    out.push({ day: dayKey(s, resetHour), sec: (e - s) / 1000 });
    s = e;
  }
  return out;
}

/** Parse "YYYY-MM-DD" into a local Date at midnight. */
export function parseDay(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Day keys from the start of the current week through `today` (inclusive). */
export function weekDays(today, weekStart = 1) {
  const d = parseDay(today);
  const back = (d.getDay() - weekStart + 7) % 7;
  const out = [];
  for (let i = back; i >= 0; i--) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i);
    out.push(`${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`);
  }
  return out;
}

/**
 * Totals per platform for today / this week / this year.
 * `days` = { "YYYY-MM-DD": { key: sec } }, `months` = { "YYYY-MM": { key: sec } }.
 */
export function totals(days, months, today, weekStart = 1) {
  const res = {};
  const add = (key, field, sec) => {
    res[key] ??= { today: 0, week: 0, month: 0, year: 0 };
    res[key][field] += sec;
  };
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);
  const week = new Set(weekDays(today, weekStart));
  for (const [day, bucket] of Object.entries(days || {})) {
    for (const [key, sec] of Object.entries(bucket)) {
      if (day === today) add(key, "today", sec);
      if (week.has(day)) add(key, "week", sec);
      if (day.startsWith(month)) add(key, "month", sec);
      if (day.startsWith(year)) add(key, "year", sec);
    }
  }
  for (const [m, bucket] of Object.entries(months || {})) {
    if (!m.startsWith(year)) continue;
    for (const [key, sec] of Object.entries(bucket)) add(key, "year", sec);
  }
  return res;
}

/** Move day buckets older than `keepDays` into month buckets. Mutates and returns data. */
export function rollup(data, today, keepDays = 400) {
  const cutoff = parseDay(today);
  cutoff.setDate(cutoff.getDate() - keepDays);
  for (const day of Object.keys(data.days)) {
    if (parseDay(day) >= cutoff) continue;
    const month = day.slice(0, 7);
    data.months[month] ??= {};
    for (const [key, sec] of Object.entries(data.days[day])) {
      data.months[month][key] = (data.months[month][key] || 0) + sec;
    }
    delete data.days[day];
  }
  return data;
}
