import { describe, expect, it, vi } from "vitest";
import { clampInt, createHealthWebMcpTools } from "@/webmcpTools";
import { registerWebMcpTools } from "@/webmcp";
import { normalizeHealth } from "@/domain/normalize";

const payload = {
  body_composition: [
    { date: "2026-07-25", measurement_type: "TANITA", weight_kg: 99.7, body_fat_percent: 35, muscle_mass_kg: 60, visceral_fat_level: 15, bmi: 33 },
    { date: "2026-08-01", measurement_type: "TANITA", weight_kg: 97.1, body_fat_percent: 34, muscle_mass_kg: 59.5, visceral_fat_level: 14 },
    { date: "2026-08-05", measurement_type: "体重のみ", weight_kg: 96.4 },
  ],
  daily_nutrition: [
    { date: "2026-08-03", intake_kcal: 1800, expenditure_kcal: 2600, balance_kcal: -800, completeness: "完了" },
    { date: "2026-08-04", intake_kcal: 2000, expenditure_kcal: 2400, balance_kcal: -400, completeness: "完了" },
  ],
  steps: [
    { date: "2026-08-04", steps: 8000 },
    { date: "2026-08-05", steps: 6001 },
  ],
  lab_results: [
    { date: "2026-08-20", item: "γ-GTP", value: 178, unit: "IU/L", flag: "H", reference: "13-64", panel: "血液検査", category: "肝機能", notes: "x" },
    { date: "2026-08-20", item: "ALT", value: 40, unit: "IU/L", panel: "血液検査" },
    { date: "2026-10-01", item: "γ-GTP", value: 120, unit: "IU/L", flag: "H" },
  ],
  goals_settings: [
    { item: "中間目標", value: 90 },
    { item: "最終目標", value: 80 },
    { item: "摂取目安", value: 1900 },
  ],
  medications: [
    { name: "薬A", dosage: "1錠", frequency: "朝", status: "服用中", notes: "secret" },
    { name: "薬B", status: "終了" },
  ],
  cpap_reports: [{ period_start: "2026-10-28", period_end: "2026-11-26", ahi: 1.0, avg_usage_min: 325, days_over_4h: 24, days_in_period: 30 }],
};

function liveStore(overrides = {}) {
  const store = {
    data: normalizeHealth(payload),
    loading: false,
    source: "live",
    dataScope: "full",
    dataOwner: "owner-a",
    currentOwner: "owner-a",
    lastFetchedAt: Date.UTC(2026, 11, 19),
    fetchHealth: vi.fn(async () => {}),
    isAuthExpiryKnown: () => true,
    isDataCurrent() {
      return Boolean(store.data) && store.dataOwner === store.currentOwner;
    },
    ...overrides,
  };
  return store;
}

const toolByName = (store, name) => createHealthWebMcpTools(store).find((tool) => tool.name === name);

describe("health WebMCP tools", () => {
  it("defines 4 read-only tools with schemas", () => {
    const tools = createHealthWebMcpTools(liveStore());
    expect(tools.map((tool) => tool.name)).toEqual([
      "get_health_overview",
      "list_body_composition",
      "list_daily_records",
      "list_lab_results",
    ]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.description.length).toBeGreaterThan(20);
    }
  });

  it("registers all tools with a fake modelContext", () => {
    const registerTool = vi.fn();
    const controller = registerWebMcpTools(createHealthWebMcpTools(liveStore()), {
      scope: { document: { modelContext: { registerTool } } },
    });
    expect(registerTool).toHaveBeenCalledTimes(4);
    controller.abort();
    expect(registerTool.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("clamps integer inputs", () => {
    expect(clampInt(undefined, 20, 1, 100)).toBe(20);
    expect(clampInt("x", 20, 1, 100)).toBe(20);
    expect(clampInt(1.5, 20, 1, 100)).toBe(20);
    expect(clampInt(0, 20, 1, 100)).toBe(1);
    expect(clampInt(500, 20, 1, 100)).toBe(100);
    expect(clampInt(7, 20, 1, 100)).toBe(7);
  });

  it("get_health_overview summarizes the latest state", async () => {
    const result = await toolByName(liveStore(), "get_health_overview").execute({});
    expect(result.latest).toEqual({
      date: "2026-08-05",
      weightKg: 96.4,
      bodyFatPercent: 34,
      muscleMassKg: 59.5,
      visceralFatLevel: 14,
      carriedForward: ["bodyFatPercent", "muscleMassKg", "visceralFatLevel"],
    });
    expect(result.start).toEqual({ date: "2026-07-25", weightKg: 99.7 });
    expect(result.goals).toEqual({ interimGoalKg: 90, finalGoalKg: 80, targetDate: "", intakeGuidelineKcal: 1900 });
    expect(result.last7Days).toEqual({ avgIntakeKcal: 1900, avgBalanceKcal: -600, avgSteps: 7001 });
    expect(result.activeMedications).toEqual([{ name: "薬A", dosage: "1錠", frequency: "朝", status: "服用中" }]);
    expect(result.latestCpap).toMatchObject({ ahi: 1, avgUsageMin: 325, daysOver4h: 24, daysInPeriod: 30 });
    expect(result.fetchedAt).toBe("2026-12-19T00:00:00.000Z");
  });

  it("get_health_overview copes with empty data", async () => {
    const store = liveStore({ data: normalizeHealth({}), lastFetchedAt: 0 });
    const result = await toolByName(store, "get_health_overview").execute();
    expect(result.latest).toBeNull();
    expect(result.start).toBeNull();
    expect(result.latestCpap).toBeNull();
    expect(result.last7Days).toEqual({ avgIntakeKcal: null, avgBalanceKcal: null, avgSteps: null });
    expect(result.fetchedAt).toBe("");
  });

  it("list_body_composition returns newest first with a limit and TANITA filter", async () => {
    const tool = toolByName(liveStore(), "list_body_composition");
    const all = await tool.execute({ limit: 2 });
    expect(all.total).toBe(3);
    expect(all.measurements.map((row) => row.date)).toEqual(["2026-08-05", "2026-08-01"]);
    const tanita = await tool.execute({ tanita_only: true });
    expect(tanita.total).toBe(2);
    expect(tanita.measurements[1]).toMatchObject({ date: "2026-07-25", type: "TANITA", weightKg: 99.7, bmi: 33 });
    expect((await tool.execute()).measurements).toHaveLength(3);
  });

  it("list_daily_records merges nutrition and steps by date", async () => {
    const tool = toolByName(liveStore(), "list_daily_records");
    const result = await tool.execute({ days: 2 });
    expect(result.records).toEqual([
      { date: "2026-08-05", intakeKcal: null, expenditureKcal: null, balanceKcal: null, nutritionStatus: "", steps: 6001 },
      { date: "2026-08-04", intakeKcal: 2000, expenditureKcal: 2400, balanceKcal: -400, nutritionStatus: "完了", steps: 8000 },
    ]);
    expect((await tool.execute()).records).toHaveLength(3);
  });

  it("list_lab_results filters by item and leaves notes out", async () => {
    const tool = toolByName(liveStore(), "list_lab_results");
    const gtp = await tool.execute({ item: " γ-gtp " });
    expect(gtp.total).toBe(2);
    expect(gtp.results[0]).toEqual({
      date: "2026-10-01", panel: "", category: "", item: "γ-GTP", value: "120", unit: "IU/L", flag: "H", reference: "",
    });
    expect(gtp.results[1].reference).toBe("13-64");
    const all = await tool.execute({ limit: 1 });
    expect(all.total).toBe(3);
    expect(all.results).toHaveLength(1);
    expect((await tool.execute({ item: 5 })).total).toBe(3);
  });

  it("fetches the full payload when nothing (or only activity data) is loaded", async () => {
    const store = liveStore({ data: null, source: "" });
    store.fetchHealth.mockImplementation(async () => {
      store.data = normalizeHealth(payload);
      store.source = "live";
    });
    const result = await toolByName(store, "list_lab_results").execute({});
    expect(store.fetchHealth).toHaveBeenCalledTimes(1);
    expect(result.total).toBe(3);

    const activityStore = liveStore({ dataScope: "activity" });
    await toolByName(activityStore, "get_health_overview").execute({});
    expect(activityStore.fetchHealth).toHaveBeenCalledTimes(1);
  });

  it("refetches instead of answering with data loaded for another sign-in", async () => {
    const store = liveStore({ currentOwner: "owner-b" });
    const result = await toolByName(store, "list_lab_results").execute({});
    expect(store.fetchHealth).toHaveBeenCalledTimes(1);
    // The refetch did not produce data for the current sign-in.
    expect(result).toEqual({ error: "No health data. Sign in (or open a valid share link) first." });
  });

  it("answers only from a fresh request when the sign-in's expiry is unknown", async () => {
    const fresh = normalizeHealth({ body_composition: [{ date: "2026-12-01", measurement_type: "TANITA", weight_kg: 50 }] });
    const store = liveStore({ isAuthExpiryKnown: () => false, fetchHealthFresh: vi.fn(async () => ({ data: fresh })) });
    const result = await toolByName(store, "list_body_composition").execute({});
    expect(store.fetchHealthFresh).toHaveBeenCalledTimes(1);
    expect(store.fetchHealth).not.toHaveBeenCalled();
    expect(result.measurements.map((row) => row.weightKg)).toEqual([50]);
    // Even while the screen is loading, the fresh request is made.
    const busy = liveStore({ loading: true, isAuthExpiryKnown: () => false, fetchHealthFresh: vi.fn(async () => ({ error: "AUTH 401: session expired or invalid" })) });
    expect(await toolByName(busy, "get_health_overview").execute({})).toEqual({ error: "AUTH 401: session expired or invalid" });
  });

  it("returns an error instead of sample data or while loading", async () => {
    const mock = liveStore({ source: "mock" });
    expect(await toolByName(mock, "get_health_overview").execute({})).toEqual({
      error: "No health data. Sign in (or open a valid share link) first.",
    });
    const signedOut = liveStore({ data: null, source: "" });
    for (const tool of createHealthWebMcpTools(signedOut)) {
      expect((await tool.execute({})).error).toMatch(/Sign in/);
    }
    const loading = liveStore({ data: null, loading: true });
    expect(await toolByName(loading, "list_daily_records").execute({})).toEqual({
      error: "Health data is still loading. Try again in a moment.",
    });
    expect(loading.fetchHealth).not.toHaveBeenCalled();
  });
});
