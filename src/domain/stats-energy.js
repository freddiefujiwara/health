/** Energy balance, weight goals and forecasting. */
import { addDays, average, date10, sum } from "./stats-series.js";

/** Distance remaining from the latest weight to a goal weight (negative when passed). */
export function remainingToGoal(latestWeightKg, goalKg) {
  if (!Number.isFinite(latestWeightKg) || !Number.isFinite(goalKg)) {
    return null;
  }
  return latestWeightKg - goalKg;
}

/** Progress from start weight toward a goal weight, as a 0-100 percentage. */
export function goalProgressPercent(startKg, latestKg, goalKg) {
  if (
    !Number.isFinite(startKg)
    || !Number.isFinite(latestKg)
    || !Number.isFinite(goalKg)
    || startKg === goalKg
  ) {
    return null;
  }
  const pct = ((startKg - latestKg) / (startKg - goalKg)) * 100;
  return Math.min(100, Math.max(0, pct));
}

/** Energy equivalent used for weight prediction: 7,700 kcal ≈ 1 kg of body fat. */
export const KCAL_PER_KG = 7700;

// Only completed rows with a finite energy balance contribute to estimates.
const completedBalanceRows = (rows) =>
  (rows ?? []).filter(
    (row) => row && row.completeness === "完了" && Number.isFinite(row.balanceKcal),
  );

/**
 * Empirical energy equivalent derived from the recorded data: the total
 * calorie balance between the first and latest body-composition
 * measurements that fall inside the nutrition record, divided by the
 * weight lost over the same span. Returns null when the data cannot
 * support the estimate (too few measurements, no deficit, no loss).
 */
export function empiricalKcalPerKg(bodyRows, nutritionRows) {
  const completed = completedBalanceRows(nutritionRows);
  if (!completed.length) {
    return null;
  }
  const firstNutritionDate = completed.map((row) => date10(row.date)).sort()[0];
  const anchors = (bodyRows ?? [])
    .filter((row) => row && date10(row.date) >= firstNutritionDate && Number.isFinite(row.weightKg))
    .map((row) => ({ date: date10(row.date), weightKg: row.weightKg }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (anchors.length < 2) {
    return null;
  }
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (first.date === last.date) {
    return null;
  }
  const totalBalanceKcal = sum(
    completed
      .filter((row) => date10(row.date) > first.date && date10(row.date) <= last.date)
      .map((row) => row.balanceKcal),
  );
  const weightLossKg = first.weightKg - last.weightKg;
  if (totalBalanceKcal === null || totalBalanceKcal >= 0 || weightLossKg <= 0) {
    return null;
  }
  return {
    kcalPerKg: Math.round(-totalBalanceKcal / weightLossKg),
    fromDate: first.date,
    toDate: last.date,
    totalBalanceKcal,
    weightLossKg,
  };
}

/**
 * Weekly predicted-weight points from the latest measurement.
 * `dataPoints` pile up the recorded daily balances week by week, so the
 * line follows the actual intake/expenditure rhythm. Once the recorded
 * (completed) days run out, `forecastPoints` continue from the last data
 * point at a constant average daily balance — the stretch with no data.
 */
export function weeklyBalanceProjection(
  latest,
  nutritionRows,
  avgDailyBalanceKcal,
  kcalPerKg = KCAL_PER_KG,
  horizonDays = 91,
  stepDays = 7,
) {
  if (!latest) {
    return { dataPoints: [], forecastPoints: [] };
  }
  const anchor = { date: date10(latest.date), value: latest.weightKg };
  if (!Number.isFinite(kcalPerKg) || kcalPerKg <= 0) {
    // Without a usable energy equivalent the projection would divide
    // by it and leak Infinity / NaN into the chart; the measured
    // anchor point is all that can honestly be shown.
    return { dataPoints: [anchor], forecastPoints: [] };
  }
  const completed = completedBalanceRows(nutritionRows)
    .map((row) => ({ date: date10(row.date), balanceKcal: row.balanceKcal }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const lastCompletedDate = completed.length
    ? completed[completed.length - 1].date
    : null;

  const dataPoints = [anchor];
  let cumulative = 0;
  let cursor = 0;
  let lastStep = 0;
  for (let d = stepDays; d <= horizonDays; d += stepDays) {
    const stepDate = addDays(anchor.date, d);
    if (lastCompletedDate === null || stepDate > lastCompletedDate) {
      break;
    }
    while (cursor < completed.length && completed[cursor].date <= stepDate) {
      if (completed[cursor].date > anchor.date) {
        cumulative += completed[cursor].balanceKcal;
      }
      cursor += 1;
    }
    dataPoints.push({
      date: stepDate,
      value: anchor.value + cumulative / kcalPerKg,
    });
    lastStep = d;
  }

  const forecastPoints = [];
  if (Number.isFinite(avgDailyBalanceKcal)) {
    const lastData = dataPoints[dataPoints.length - 1];
    forecastPoints.push(lastData);
    for (let d = lastStep + stepDays; d <= horizonDays; d += stepDays) {
      forecastPoints.push({
        date: addDays(anchor.date, d),
        value: lastData.value + (avgDailyBalanceKcal * (d - lastStep)) / kcalPerKg,
      });
    }
  }
  return { dataPoints, forecastPoints };
}

/** Predicted weight after `days` days at a constant daily calorie balance. */
export function predictWeightKg(latestWeightKg, avgDailyBalanceKcal, days, kcalPerKg = KCAL_PER_KG) {
  if (
    !Number.isFinite(latestWeightKg)
    || !Number.isFinite(avgDailyBalanceKcal)
    || !Number.isFinite(days)
    || !Number.isFinite(kcalPerKg)
    || kcalPerKg <= 0
  ) {
    return null;
  }
  return latestWeightKg + (avgDailyBalanceKcal * days) / kcalPerKg;
}

/** Days needed to reach a goal weight at a constant daily balance (null when not reachable). */
export function daysToGoalWeight(latestWeightKg, goalKg, avgDailyBalanceKcal, kcalPerKg = KCAL_PER_KG) {
  if (
    !Number.isFinite(latestWeightKg)
    || !Number.isFinite(goalKg)
    || !Number.isFinite(avgDailyBalanceKcal)
    || !Number.isFinite(kcalPerKg)
    || kcalPerKg <= 0
  ) {
    return null;
  }
  if (latestWeightKg <= goalKg) {
    return 0;
  }
  if (avgDailyBalanceKcal >= 0) {
    return null;
  }
  return Math.ceil(((latestWeightKg - goalKg) * kcalPerKg) / -avgDailyBalanceKcal);
}

/** Estimated date on which a goal weight is reached (null when not reachable). */
export function goalReachDate(fromDate, latestWeightKg, goalKg, avgDailyBalanceKcal, kcalPerKg = KCAL_PER_KG) {
  const days = daysToGoalWeight(latestWeightKg, goalKg, avgDailyBalanceKcal, kcalPerKg);
  if (days === null) {
    return null;
  }
  return addDays(fromDate, days);
}

const WEEKDAY_LABELS_JA = ["日", "月", "火", "水", "木", "金", "土"];

// Average intake grouped by weekday, ordered from Saturday — the
// weekly injection day — so the appetite cycle across the week reads
// left to right. Only completed days count.
export function weekdayIntakeAverages(nutritionRows) {
  const byDay = new Map();
  (nutritionRows ?? []).forEach((row) => {
    if (!row || !row.date || row.completeness !== "完了" || !Number.isFinite(row.intakeKcal)) {
      return;
    }
    const day = new Date(`${date10(row.date)}T00:00:00`).getDay();
    if (!byDay.has(day)) {
      byDay.set(day, []);
    }
    byDay.get(day).push(row.intakeKcal);
  });
  return [6, 0, 1, 2, 3, 4, 5].map((day) => {
    const values = byDay.get(day) ?? [];
    return {
      day,
      label: day === 6 ? "土（注射日）" : WEEKDAY_LABELS_JA[day],
      count: values.length,
      averageIntakeKcal: values.length ? Math.round(average(values)) : null,
      values,
    };
  });
}

/** Projection points from the latest measurement into the future. */
export function projectionPoints(latest, avgDailyBalanceKcal, horizonDays = 90, stepDays = 15, kcalPerKg = KCAL_PER_KG) {
  if (!latest || avgDailyBalanceKcal === null || avgDailyBalanceKcal === undefined) {
    return [];
  }
  const points = [{ date: latest.date, value: latest.weightKg }];
  for (let d = stepDays; d <= horizonDays; d += stepDays) {
    points.push({
      date: addDays(latest.date, d),
      value: predictWeightKg(latest.weightKg, avgDailyBalanceKcal, d, kcalPerKg),
    });
  }
  return points;
}
