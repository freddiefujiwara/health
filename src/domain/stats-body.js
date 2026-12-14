/** Body-composition statistics for measured rows. */

// Weight-only measurements count; missing or invalid weight does not.
const weightedMeasurements = (rows) =>
  (rows ?? []).filter((r) => r && Number.isFinite(r.weightKg));

// Latest measurement across every source (rows without a finite
// weight do not count), with the named metrics carried forward from
// the most recent earlier row that recorded them when the latest
// row did not (e.g. a weight-only home scale reading). Carried
// metric names are listed in `carriedKeys` so views can mark them.
// Returns null when no measurement exists.
export function latestWithCarriedForward(rows, keys) {
  const measured = weightedMeasurements(rows);
  if (!measured.length) {
    return null;
  }
  const latest = measured[measured.length - 1];
  const merged = { ...latest };
  const carriedKeys = [];
  for (const key of keys ?? []) {
    if (Number.isFinite(latest[key])) {
      continue;
    }
    const source = measured
      .slice(0, -1)
      .reverse()
      .find((r) => Number.isFinite(r[key]));
    if (source) {
      merged[key] = source[key];
      carriedKeys.push(key);
    }
  }
  return { ...merged, carriedKeys };
}

// Metrics compared between the two most recent measurements, in
// display order. downIsGood drives the tone: for fat-related metrics a
// decrease is progress, for muscle / water / SMI a decrease is a
// warning. masked metrics carry kg amounts, which privacy mode hides
// like the other amount values on the page.
const BODY_CHANGE_METRICS = [
  { key: "weightKg", label: "体重", unit: "kg", digits: 1, downIsGood: true, masked: true },
  { key: "fatMassKg", label: "脂肪量", unit: "kg", digits: 1, downIsGood: true, masked: true },
  { key: "muscleMassKg", label: "筋肉量", unit: "kg", digits: 1, downIsGood: false, masked: true },
  { key: "bodyWaterKg", label: "体水分量", unit: "kg", digits: 1, downIsGood: false, masked: true },
  { key: "leanMassKg", label: "除脂肪量", unit: "kg", digits: 1, downIsGood: false, masked: true },
  { key: "bodyFatPercent", label: "体脂肪率", unit: "%", digits: 1, downIsGood: true, masked: false },
  { key: "visceralFatLevel", label: "内臓脂肪レベル", unit: "", digits: 0, downIsGood: true, masked: false },
  { key: "smi", label: "SMI", unit: "", digits: 2, downIsGood: false, masked: false },
];

// Change from the previous measurement to the latest one, so the
// story of a single measurement ("fat flat, muscle and water down")
// is visible at a glance. Rows without a finite weight do not count
// as measurements. Returns null when fewer than two measurements
// exist. A metric the latest measurement did not record (e.g. a
// weight-only home scale reading) carries the previous value
// forward with delta 0 and carried: true, so the card stays on the
// latest measurement instead of falling back to an older full one.
// Metrics missing on the previous side are skipped.
export function bodyCompositionChanges(rows) {
  const measured = weightedMeasurements(rows);
  if (measured.length < 2) {
    return null;
  }
  const latest = measured[measured.length - 1];
  const previous = measured[measured.length - 2];
  const changes = [];
  for (const metric of BODY_CHANGE_METRICS) {
    const before = previous[metric.key];
    if (!Number.isFinite(before)) {
      continue;
    }
    const measuredValue = latest[metric.key];
    const carried = !Number.isFinite(measuredValue);
    const current = carried ? before : measuredValue;
    const factor = 10 ** metric.digits;
    const delta = Math.round((current - before) * factor) / factor;
    const tone = delta === 0 ? "flat" : (delta < 0) === metric.downIsGood ? "good" : "warn";
    changes.push({ ...metric, current, delta, tone, carried });
  }
  return { date: latest.date, previousDate: previous.date, changes };
}

// Weight split into its composition for one measurement: fat mass,
// muscle mass, and everything else in lean mass (water, protein,
// bone). The three parts add up to the measured weight, so a stacked
// bar per measurement shows whether a weight change came from fat or
// from muscle. Rows with only a weight (no composition breakdown,
// e.g. a home scale reading) are kept as a single unknownKg segment
// so the weight itself still shows. The point date is the measured-at
// timestamp when present, so same-day measurements stay separate bars.
export function weightComposition(rows) {
  return weightedMeasurements(rows)
    .map((r) => {
      const date = r.measuredAt || r.date;
      const hasComposition =
        Number.isFinite(r.fatMassKg) &&
        Number.isFinite(r.muscleMassKg) &&
        Number.isFinite(r.leanMassKg);
      if (!hasComposition) {
        return {
          date,
          totalKg: r.weightKg,
          fatKg: 0,
          muscleKg: 0,
          otherKg: 0,
          unknownKg: r.weightKg,
        };
      }
      return {
        date,
        totalKg: r.weightKg,
        fatKg: r.fatMassKg,
        muscleKg: r.muscleMassKg,
        otherKg: Math.round((r.leanMassKg - r.muscleMassKg) * 10) / 10,
        unknownKg: 0,
      };
    });
}
