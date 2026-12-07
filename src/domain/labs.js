/** Helpers for the lab_results sheet (long-format lab data). */

const asRows = (rows) => (Array.isArray(rows) ? rows : []);
const isRow = (row) => row !== null && typeof row === "object";

/** Group rows by date (newest first), keeping the row order within a date. */
export function groupLabResults(rows) {
  const groups = new Map();
  for (const row of asRows(rows)) {
    if (!isRow(row)) {
      continue;
    }
    if (!groups.has(row.date)) {
      groups.set(row.date, { date: row.date, panel: row.panel, rows: [] });
    }
    groups.get(row.date).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Time series points for one item (finite numeric values only, date ascending). */
export function labItemSeries(rows, item) {
  return asRows(rows)
    .filter((row) => isRow(row) && row.item === item && Number.isFinite(row.valueNumber))
    .map((row) => ({ date: row.date, value: row.valueNumber }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Unit of the most recent row for an item ("" when unknown). */
export function labItemUnit(rows, item) {
  const series = asRows(rows).filter((row) => isRow(row) && row.item === item);
  return series.length ? (series[series.length - 1].unit ?? "") : "";
}

/** Stable URL slugs for the featured lab tabs (path segment under /labs). */
export const FEATURED_LAB_SLUGS = {
  "血圧": "blood-pressure",
  "γ-GTP": "gamma-gtp",
  ALT: "alt",
  AST: "ast",
  "クレアチニン": "creatinine",
  eGFR: "egfr",
  "尿酸": "uric-acid",
  "C反応性蛋白": "crp",
  "中性脂肪": "triglycerides",
  "グルコース": "glucose",
};

/** URL slug for a featured item ("" when the item has no slug). */
export function featuredLabSlug(item) {
  return FEATURED_LAB_SLUGS[item] ?? "";
}

/** Items worth watching (frequently flagged or clinically relevant for this user). */
export const FEATURED_LAB_ITEMS = [
  "γ-GTP",
  "ALT",
  "AST",
  "クレアチニン",
  "eGFR",
  "尿酸",
  "C反応性蛋白",
  "中性脂肪",
  "グルコース",
];

/**
 * Blood pressure is charted as a pair: systolic as the main series and
 * diastolic as the sub series. Needs at least two systolic points.
 */
export function bloodPressureEntry(rows) {
  const points = labItemSeries(rows, "最高血圧");
  if (points.length < 2) {
    return null;
  }
  return {
    item: "血圧",
    slug: featuredLabSlug("血圧"),
    unit: "mmHg",
    points,
    subPoints: labItemSeries(rows, "最低血圧"),
  };
}

/** Chart-ready series for the featured items that have at least two numeric points. */
export function featuredLabSeries(rows) {
  const entries = FEATURED_LAB_ITEMS.map((item) => ({
    item,
    slug: featuredLabSlug(item),
    unit: labItemUnit(rows, item),
    points: labItemSeries(rows, item),
  })).filter((entry) => entry.points.length >= 2);
  const bloodPressure = bloodPressureEntry(rows);
  return bloodPressure ? [bloodPressure, ...entries] : entries;
}
