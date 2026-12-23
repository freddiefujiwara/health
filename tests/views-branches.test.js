import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import Overview from "@/views/Overview.vue";
import Activity from "@/views/Activity.vue";
import Labs from "@/views/Labs.vue";
import Nutrition from "@/views/Nutrition.vue";
import { useHealthStore } from "@/stores/health";
import { normalizeHealth } from "@/domain/normalize";

function buildView(component, data, { route = null, setupStore = null } = {}) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  store.data = data;
  store.source = "live";
  store.lastFetchedAt = Date.now();
  if (setupStore) setupStore(store);
  const plugins = [pinia];
  let router = null;
  if (route) {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: route.pattern, component: { template: "<div />" } }],
    });
    plugins.push(router);
  }
  const wrapper = mount(component, { global: { plugins } });
  return { wrapper, store, router };
}

const bodyRow = (overrides = {}) => ({
  date: "2026-01-01",
  measurement_type: "TANITA",
  weight_kg: 90,
  body_fat_percent: 30,
  muscle_mass_kg: 55,
  visceral_fat_level: 15,
  ...overrides,
});

describe("overview branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders with every field missing", () => {
    const { wrapper } = buildView(Overview, {});
    expect(wrapper.text()).toContain("体重予測（収支ベース）");
    expect(wrapper.text()).toContain("7,700 kcal ≒ 1 kg");
  });

  it("empty body and CPAP data hide their cards", () => {
    const { wrapper } = buildView(Overview, normalizeHealth({}));
    expect(wrapper.text()).not.toContain("最新体重");
    expect(wrapper.text()).not.toContain("CPAP（睡眠時無呼吸）");
    expect(wrapper.text()).toContain("7,700 kcal ≒ 1 kg");
  });

  it("unreachable goals and missing nutrition show the fallback labels", () => {
    const data = normalizeHealth({
      body_composition: [bodyRow(), bodyRow({ date: "2026-01-08", weight_kg: 91 })],
      goals_settings: [
        { item: "中間目標", value: 85 },
        { item: "最終目標", value: 80 },
      ],
      daily_nutrition: [
        { date: "2026-01-07", intake_kcal: 3000, balance_kcal: 500, completeness: "完了" },
      ],
    });
    delete data.dailyNutrition;
    const { wrapper } = buildView(Overview, data);
    expect(wrapper.text()).toContain("現在の収支では未達");
    expect(wrapper.text()).toContain("算出に必要なデータ不足");
  });

  it("medication details, CPAP history, and share card visibility", async () => {
    const data = normalizeHealth({
      body_composition: [bodyRow()],
      medications: [
        {
          name: "薬A",
          status: "服薬中",
          end_date: "2026-12-31",
          efficacy: "効能A",
        },
        {
          name: "薬B",
          status: "終了",
          dosage: "1錠",
          prescriber: "医院B",
          side_effects: "副作用B",
          appearance: "白い錠剤",
          reference_url: "https://example.com/b",
        },
      ],
      cpap_reports: [
        { period_start: "2026-01-01", period_end: "2026-01-31", ahi: 2 },
        { period_start: "2026-02-01", period_end: "2026-02-28", ahi: 1 },
      ],
    });
    const { wrapper } = buildView(Overview, data, {
      setupStore: (store) => {
        store.hasSession = true;
        store.shareMode = true;
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("期間：— 〜 2026-12-31");
    expect(wrapper.text()).toContain("効能：効能A");
    expect(wrapper.text()).toContain("副作用：副作用B");
    expect(wrapper.text()).toContain("形状：白い錠剤");
    expect(wrapper.find('a[href="https://example.com/b"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("2026-01-01");
    // Share viewers never see the share-issuing card.
    expect(wrapper.text()).not.toContain("医師向け一時閲覧リンク");
  });

  it("owner session shows the share card; open-ended meds and missing steps", async () => {
    const data = normalizeHealth({
      body_composition: [bodyRow()],
      medications: [
        { name: "薬C", status: "服薬中", start_date: "2026-01-01" },
        { name: "薬D", status: "終了" },
      ],
    });
    delete data.steps;
    const { wrapper } = buildView(Overview, data, {
      setupStore: (store) => {
        store.hasSession = true;
        store.shareMode = false;
      },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("医師向け一時閲覧リンク");
    expect(wrapper.text()).toContain("期間：2026-01-01 〜 —");
    expect(wrapper.text()).toContain("直近7日 平均歩数");
  });
});

describe("activity branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders with every field missing", () => {
    const { wrapper } = buildView(Activity, {});
    expect(wrapper.text()).toContain("直近7日 平均活動時間");
  });

  it("null sleep, unconfirmed hours, and outing counts render as dashes", () => {
    const data = normalizeHealth({
      chat_activity: [
        { date: "2026-01-01", user_message_count: 10, engaged_minutes_est: 600 },
      ],
      sleep_estimates: [{ date: "2026-01-01", duration_minutes_est: null }],
      work_hours: [
        { date: "2026-01-01", net_work_minutes: null, status: "未確定", first_arrive: "", last_leave: "" },
      ],
      home_hours: [
        { date: "2026-01-01", home_minutes: null, status: "未確定", outing_count: null },
      ],
    });
    const { wrapper } = buildView(Activity, data);
    expect(wrapper.text()).toContain("確定した日の平均：直近7日 -／直近30日 -");
    const cells = wrapper.findAll("td").map((td) => td.text());
    expect(cells).toContain("-");
  });

  it("hour navigation guards and invalid hour view fall back to total", async () => {
    const data = normalizeHealth({
      chat_activity_hours: [{ hour: 9, user_message_count: 5 }],
      chat_activity_daily_hours: [
        { date: "2026-01-02", hour: 9, user_message_count: null },
        { date: "2026-01-02", hour: 10, user_message_count: 3 },
      ],
    });
    const { wrapper, router } = buildView(Activity, data, {
      route: { pattern: "/activity/:hourView?" },
    });
    await router.push("/activity/bogus");
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).toBe("合計");

    // Disabled at the newest end: clicking must not move.
    await wrapper.find('button[aria-label="次の日"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).toBe("合計");

    await wrapper.find('button[aria-label="前の日"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).not.toBe("合計");
    expect(wrapper.text()).toContain("合計は 3 回です");

    // Disabled at the oldest end.
    const label = wrapper.find(".hour-nav-label").text();
    await wrapper.find('button[aria-label="前の日"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).toBe(label);
  });

  it("hour nav guards hold even if a disabled button is activated", async () => {
    const data = normalizeHealth({
      chat_activity_hours: [{ hour: 9, user_message_count: 5 }],
    });
    const { wrapper } = buildView(Activity, data);
    for (const label of ["前の日", "次の日"]) {
      const button = wrapper.find(`button[aria-label="${label}"]`);
      expect(button.attributes("disabled")).toBeDefined();
      button.element.removeAttribute("disabled");
      await button.trigger("click");
    }
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).toBe("合計");
  });

  it("missing segment and late-night fields on a dated hour view", async () => {
    const data = normalizeHealth({
      chat_activity: [
        { date: "2026-01-02", user_message_count: 10, engaged_minutes_est: 600 },
      ],
      chat_activity_hours: [{ hour: 9, user_message_count: 5 }],
      chat_activity_daily_hours: [
        { date: "2026-01-02", hour: 9, user_message_count: 3 },
      ],
      home_hours: [
        { date: "2026-01-02", home_minutes: 600, status: "確定", outing_count: 1 },
      ],
    });
    delete data.homeSegments;
    delete data.workSegments;
    delete data.lateNightByDate;
    const { wrapper, router } = buildView(Activity, data, {
      route: { pattern: "/activity/:hourView?" },
    });
    await router.push("/activity/2026-01-02");
    await flushPromises();
    expect(wrapper.text()).toContain("合計は 3 回です");
  });

  it("missing daily-hours field falls back to the total hour view", async () => {
    const data = normalizeHealth({
      chat_activity_hours: [{ hour: 9, user_message_count: 5 }],
    });
    delete data.chatActivityDailyHours;
    const { wrapper } = buildView(Activity, data);
    await flushPromises();
    expect(wrapper.find(".hour-nav-label").text()).toBe("合計");
  });
});

describe("labs branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shows the loading label without data", () => {
    const { wrapper } = buildView(Labs, null);
    expect(wrapper.text()).toContain("読み込み中…");
  });

  it("renders with a missing labResults field", () => {
    const { wrapper } = buildView(Labs, {});
    expect(wrapper.text()).toContain("注目項目の推移");
  });

  it("blood pressure sub-series, flags, empty values, and local tab selection", async () => {
    const data = normalizeHealth({
      lab_results: [
        { date: "2026-01-01", item: "最高血圧", value: 130, unit: "mmHg" },
        { date: "2026-02-01", item: "最高血圧", value: 125, unit: "mmHg" },
        { date: "2026-01-01", item: "最低血圧", value: 85, unit: "mmHg" },
        { date: "2026-02-01", item: "最低血圧", value: 80, unit: "mmHg" },
        { date: "2026-01-01", item: "ALT", value: 20, unit: "IU/L" },
        { date: "2026-02-01", item: "ALT", value: 22, unit: "IU/L" },
        { date: "2026-02-01", item: "項目H", value: 10, flag: "H" },
        { date: "2026-02-01", item: "項目L", value: 1, flag: "L" },
        { date: "2026-02-01", item: "項目空", value: "" },
      ],
    });
    const { wrapper } = buildView(Labs, data);
    expect(wrapper.text()).toContain("実線が最高血圧、破線が最低血圧です。");
    expect(wrapper.text()).toContain("H");
    expect(wrapper.text()).toContain("L");
    const cells = wrapper.findAll("td").map((td) => td.text().trim());
    expect(cells).toContain("-");

    const altTab = wrapper.findAll("button.lab-tab").find((b) => b.text() === "ALT");
    await altTab.trigger("click");
    expect(altTab.attributes("aria-selected")).toBe("true");
    expect(wrapper.text()).not.toContain("実線が最高血圧");
  });

  it("route without a slug falls back to the first featured entry", async () => {
    const data = normalizeHealth({
      lab_results: [
        { date: "2026-01-01", item: "ALT", value: 20, unit: "IU/L" },
        { date: "2026-02-01", item: "ALT", value: 22, unit: "IU/L" },
      ],
    });
    const { wrapper, router } = buildView(Labs, data, {
      route: { pattern: "/labs/:labSlug?" },
    });
    await router.push("/labs");
    await flushPromises();
    expect(wrapper.find("button.lab-tab").attributes("aria-selected")).toBe("true");
  });
});

describe("nutrition branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders with every field missing", () => {
    const { wrapper } = buildView(Nutrition, {});
    expect(wrapper.text()).toContain("週ごとの平均");
  });

  it("invalid weekly tab falls back to balance", async () => {
    const data = normalizeHealth({
      daily_nutrition: [
        { date: "2026-01-01", intake_kcal: 2000, balance_kcal: -500, completeness: "完了" },
      ],
    });
    const { wrapper, router } = buildView(Nutrition, data, {
      route: { pattern: "/nutrition/weekly/:weeklyTab" },
    });
    await router.push("/nutrition/weekly/bogus");
    await flushPromises();
    const active = wrapper.findAll("button.lab-tab").find((b) => b.classes().includes("is-active"));
    expect(active.text()).toBe("平均収支");
  });
});
