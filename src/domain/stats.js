/** Derived statistics for the dashboard views. Keep the public imports stable. */
export {
  addDays,
  average,
  firstOf,
  latestOf,
  movingAverage,
  recentRows,
  sum,
  trendLinePoints,
  withinLastYear,
} from "./stats-series.js";
export { bodyCompositionChanges, latestWithCarriedForward, weightComposition } from "./stats-body.js";
export {
  KCAL_PER_KG,
  daysToGoalWeight,
  empiricalKcalPerKg,
  goalProgressPercent,
  goalReachDate,
  predictWeightKg,
  projectionPoints,
  remainingToGoal,
  weekdayIntakeAverages,
  weeklyBalanceProjection,
} from "./stats-energy.js";
