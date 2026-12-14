/** Shared date, numeric and series operations for dashboard statistics. */

export function latestOf(rows) {
  return rows?.length ? rows[rows.length - 1] : null;
}

export function firstOf(rows) {
  return rows?.length ? rows[0] : null;
}

// Only finite numbers take part: NaN / Infinity manufactured by
// upstream arithmetic, and non-numbers arriving in a deformed
// payload, are read as missing rather than leaking into an average
// or a total (a string would otherwise concatenate, not add).
const finiteNumbers = (values) => values.filter((v) => Number.isFinite(v));

export function average(values) {
  const nums = finiteNumbers(values);
  if (!nums.length) {
    return null;
  }
  return nums.reduce((sum, v) => sum + v, 0) / nums.length;
}

export function sum(values) {
  const nums = finiteNumbers(values);
  if (!nums.length) {
    return null;
  }
  return nums.reduce((total, v) => total + v, 0);
}

/** Trailing moving average: entry i averages values[max(0, i-windowSize+1)..i], ignoring nulls. */
export function movingAverage(values, windowSize) {
  return values.map((_, i) => average(values.slice(Math.max(0, i - windowSize + 1), i + 1)));
}

/** Rows whose date is within the last `days` days counting back from the latest row. */
export function recentRows(rows, days) {
  if (!rows?.length) {
    return [];
  }
  const latest = rows[rows.length - 1].date;
  const latestMs = Date.parse(latest);
  const threshold = latestMs - (days - 1) * 24 * 60 * 60 * 1000;
  return rows.filter((row) => Date.parse(row.date) >= threshold);
}

// First 10 chars of a date string; anything that is not a string
// (including an object whose toString is not a function, which
// String() would throw on) reads as "".
export const date10 = (value) => (typeof value === "string" ? value.slice(0, 10) : "");

// Date.parse without coercion surprises: non-strings are unparseable.
const parseDateMs = (value) => (typeof value === "string" ? Date.parse(value) : Number.NaN);

/** Adds days to a YYYY-MM-DD date; "" when the date cannot be parsed. */
export function addDays(dateStr, days) {
  const ms = parseDateMs(dateStr) + days * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(ms)) {
    return "";
  }
  return new Date(ms).toISOString().slice(0, 10);
}

// Least-squares trend line over dated points, returned as the two end
// points (first and last date) so a chart can draw it as a dashed line.
// X is days since the first point, so missing weeks do not distort the
// slope. Returns [] when there are fewer than 2 usable points.
export function trendLinePoints(points) {
  const valid = (points ?? []).filter(
    (p) => p && p.date && Number.isFinite(p.value) && Number.isFinite(parseDateMs(p.date)),
  );
  if (valid.length < 2) {
    return [];
  }
  const dayMs = 86400000;
  const t0 = Date.parse(valid[0].date);
  const xs = valid.map((p) => (Date.parse(p.date) - t0) / dayMs);
  const meanX = xs.reduce((a, b) => a + b, 0) / valid.length;
  const meanY = valid.reduce((sum, p) => sum + p.value, 0) / valid.length;
  let sxy = 0;
  let sxx = 0;
  valid.forEach((p, i) => {
    sxy += (xs[i] - meanX) * (p.value - meanY);
    sxx += (xs[i] - meanX) ** 2;
  });
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = meanY - slope * meanX;
  const last = valid.length - 1;
  return [
    { date: valid[0].date, value: Math.round(intercept) },
    { date: valid[last].date, value: Math.round(intercept + slope * xs[last]) },
  ];
}

// Keep only points from the year ending at the latest point, so a
// years-old measurement does not sit next to recent ones on the
// chart. Points carry a date (or timestamp) string; unparseable
// dates are dropped.
export function withinLastYear(points) {
  const dated = (points ?? [])
    .map((p) => ({ point: p, time: Date.parse(p?.date) }))
    .filter((e) => Number.isFinite(e.time));
  if (!dated.length) {
    return [];
  }
  const latest = Math.max(...dated.map((e) => e.time));
  const cutoff = new Date(latest);
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  return dated.filter((e) => e.time >= cutoff.getTime()).map((e) => e.point);
}
