// WebMCP tools for the health dashboard: read-only views of the data the
// pages already show, built from the health store (same sign-in / share
// token and the same fetch as the screen). Nothing here writes data; the
// owner-only write tools come from webmcpWriteTools.js and are
// registered under the same guards.
import { average, latestWithCarriedForward, recentRows } from "@/domain/stats";
import { registerWebMcpTools, withPrivacyGuard, withSessionGuard } from "@/webmcp";
import { createHealthWebMcpWriteTools } from "@/webmcpWriteTools";

const READ_ONLY = { readOnlyHint: true };
const NOT_LOADED_ERROR = "No health data. Sign in (or open a valid share link) first.";
const LOADING_ERROR = "Health data is still loading. Try again in a moment.";

/** Integer in [min, max]; anything else falls back to the default. */
export function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isInteger(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

/** Round to `digits` decimals; non-finite values become null. */
function round(value, digits = 1) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Make sure the full live payload is in the store, reusing the store's
 * own fetch. Sample (mock) data is never returned as if it were real.
 */
async function loadData(store) {
  // Sign-in with no known expiry (a login saved before the expiry was
  // kept, or the API gave none): never answer from data already loaded
  // or cached. Make a fresh request, which the API validates, and answer
  // only with its result; a refusal ends the sign-in.
  if (!store.isAuthExpiryKnown()) {
    return store.fetchHealthFresh();
  }
  // Data loaded for another sign-in (e.g. switched in another tab) is
  // never reused: fetch for the current one instead.
  if (!store.loading && (!store.isDataCurrent() || store.dataScope === "activity")) {
    await store.fetchHealth();
  }
  if (store.loading) {
    return { error: LOADING_ERROR };
  }
  if (!store.isDataCurrent() || store.source !== "live") {
    return { error: NOT_LOADED_ERROR };
  }
  return { data: store.data };
}

function overview(store, data) {
  const body = data.bodyComposition;
  const latest = latestWithCarriedForward(body, ["bodyFatPercent", "muscleMassKg", "visceralFatLevel"]);
  const start = body.find((row) => row.measurementType === "TANITA") ?? null;
  const nutrition7 = recentRows(data.dailyNutrition, 7);
  const steps7 = recentRows(data.steps, 7);
  const cpap = data.cpapReports[data.cpapReports.length - 1] ?? null;
  const goals = data.goals;
  return {
    latest: latest
      ? {
          date: latest.date,
          weightKg: latest.weightKg,
          bodyFatPercent: latest.bodyFatPercent,
          muscleMassKg: latest.muscleMassKg,
          visceralFatLevel: latest.visceralFatLevel,
          carriedForward: latest.carriedKeys,
        }
      : null,
    start: start ? { date: start.date, weightKg: start.weightKg } : null,
    goals: {
      interimGoalKg: goals.interimGoalKg,
      finalGoalKg: goals.finalGoalKg,
      targetDate: goals.targetDate,
      intakeGuidelineKcal: goals.intakeGuidelineKcal,
    },
    last7Days: {
      avgIntakeKcal: round(average(nutrition7.map((row) => row.intakeKcal)), 0),
      avgBalanceKcal: round(average(nutrition7.map((row) => row.balanceKcal)), 0),
      avgSteps: round(average(steps7.map((row) => row.steps)), 0),
    },
    activeMedications: data.medications
      .filter((row) => row.status !== "終了")
      .map((row) => ({ name: row.name, dosage: row.dosage, frequency: row.frequency, status: row.status })),
    latestCpap: cpap
      ? {
          periodStart: cpap.periodStart,
          periodEnd: cpap.periodEnd,
          ahi: cpap.ahi,
          avgUsageMin: cpap.avgUsageMin,
          daysOver4h: cpap.daysOver4h,
          daysInPeriod: cpap.daysInPeriod,
        }
      : null,
    fetchedAt: store.lastFetchedAt ? new Date(store.lastFetchedAt).toISOString() : "",
  };
}

/** Build the WebMCP tool list for the health store. */
export function createHealthWebMcpTools(store) {
  return [
    {
      name: "get_health_overview",
      description:
        "Get the overview page: latest weight, body fat %, muscle mass and visceral fat level, the start weight, weight goals, 7-day averages for food intake (kcal), calorie balance (kcal, negative means losing) and steps, current medications and the latest CPAP report.",
      inputSchema: { type: "object", properties: {} },
      annotations: READ_ONLY,
      async execute() {
        const { data, error } = await loadData(store);
        if (error) return { error };
        return overview(store, data);
      },
    },
    {
      name: "list_body_composition",
      description:
        "List body composition measurements (weight, body fat, muscle mass, visceral fat, BMI), newest first.",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "How many measurements to return (default 20).", minimum: 1, maximum: 100, default: 20 },
          tanita_only: { type: "boolean", description: "Only full TANITA body-composition readings (skip weight-only entries).", default: false },
        },
      },
      annotations: READ_ONLY,
      async execute(input = {}) {
        const { data, error } = await loadData(store);
        if (error) return { error };
        const limit = clampInt(input.limit, 20, 1, 100);
        const rows = data.bodyComposition.filter((row) => !input.tanita_only || row.measurementType === "TANITA");
        return {
          total: rows.length,
          measurements: rows
            .slice(-limit)
            .reverse()
            .map((row) => ({
              date: row.measuredAt || row.date,
              type: row.measurementType,
              weightKg: row.weightKg,
              bodyFatPercent: row.bodyFatPercent,
              muscleMassKg: row.muscleMassKg,
              visceralFatLevel: row.visceralFatLevel,
              bmi: row.bmi,
            })),
        };
      },
    },
    {
      name: "list_daily_records",
      description:
        "List daily food intake, energy expenditure and calorie balance (kcal) together with step counts, newest day first.",
      inputSchema: {
        type: "object",
        properties: {
          days: { type: "integer", description: "How many most recent days to return (default 14).", minimum: 1, maximum: 100, default: 14 },
        },
      },
      annotations: READ_ONLY,
      async execute(input = {}) {
        const { data, error } = await loadData(store);
        if (error) return { error };
        const days = clampInt(input.days, 14, 1, 100);
        const byDate = new Map();
        const entry = (date) => {
          if (!byDate.has(date)) {
            byDate.set(date, { date, intakeKcal: null, expenditureKcal: null, balanceKcal: null, nutritionStatus: "", steps: null });
          }
          return byDate.get(date);
        };
        for (const row of data.dailyNutrition) {
          Object.assign(entry(row.date), {
            intakeKcal: row.intakeKcal,
            expenditureKcal: row.expenditureKcal,
            balanceKcal: row.balanceKcal,
            nutritionStatus: row.completeness,
          });
        }
        for (const row of data.steps) {
          entry(row.date).steps = row.steps;
        }
        const records = [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
        return { records: records.slice(0, days) };
      },
    },
    {
      name: "list_lab_results",
      description:
        "List blood test and other lab results (item, value, unit, H/L flag, reference range), newest first. Optionally filter by item name, e.g. \"γ-GTP\", \"ALT\" or \"血圧\".",
      inputSchema: {
        type: "object",
        properties: {
          item: { type: "string", description: "Only items whose name contains this text (case-insensitive).", maxLength: 50 },
          limit: { type: "integer", description: "How many results to return (default 20).", minimum: 1, maximum: 100, default: 20 },
        },
      },
      annotations: READ_ONLY,
      async execute(input = {}) {
        const { data, error } = await loadData(store);
        if (error) return { error };
        const limit = clampInt(input.limit, 20, 1, 100);
        const query = typeof input.item === "string" ? input.item.trim().toLowerCase() : "";
        const rows = data.labResults.filter((row) => !query || row.item.toLowerCase().includes(query));
        return {
          total: rows.length,
          results: rows
            .slice(-limit)
            .reverse()
            .map((row) => ({
              date: row.date,
              panel: row.panel,
              category: row.category,
              item: row.item,
              value: row.value,
              unit: row.unit,
              flag: row.flag,
              reference: row.reference,
            })),
        };
      },
    },
  ];
}

/**
 * The tools as the page registers them: silent in hide-numbers mode,
 * and refusing once the sign-in has ended, changed or expired (checked
 * before each call and again before answering).
 */
export function createGuardedHealthWebMcpTools(healthStore, uiStore) {
  return withSessionGuard(
    withPrivacyGuard(
      [...createHealthWebMcpTools(healthStore), ...createHealthWebMcpWriteTools(healthStore)],
      () => uiStore.privateMode && !uiStore.privacySuspended,
    ),
    () => healthStore.webMcpSessionKey(),
    { isExpired: () => healthStore.expireIfNeeded() },
  );
}

/** Register the guarded tools; returns the AbortController (or null). */
export function registerHealthWebMcpTools(healthStore, uiStore, options) {
  return registerWebMcpTools(createGuardedHealthWebMcpTools(healthStore, uiStore), options);
}
