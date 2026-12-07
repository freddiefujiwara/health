import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import Activity from "@/views/Activity.vue";
import Nutrition from "@/views/Nutrition.vue";
import Labs from "@/views/Labs.vue";
import { useHealthStore } from "@/stores/health";
import { normalizeHealth } from "@/domain/normalize";

async function mountAt(path, component, data) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  store.data = data;
  store.source = "live";
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/activity/:hourView?", component: Activity },
      { path: "/nutrition", component: Nutrition },
      { path: "/nutrition/weekly/:weeklyTab(balance|intake|expenditure)", component: Nutrition },
      { path: "/labs/:labSlug?", component: Labs },
    ],
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(component, { global: { plugins: [pinia, router] } });
  await wrapper.vm.$nextTick();
  return { wrapper, router };
}

describe("URL state", () => {
  it("opens the activity day named in the URL and pushes day changes", async () => {
    const data = normalizeHealth({
      chat_activity_hours: [{ hour: 5, user_message_count: 10, engaged_minutes_est: 60 }],
      chat_activity_daily_hours: [
        { date: "2026-11-27", hour: 5, user_message_count: 3, engaged_minutes_est: 30 },
        { date: "2026-11-26", hour: 5, user_message_count: 2, engaged_minutes_est: 20 },
      ],
    });
    const { wrapper, router } = await mountAt("/activity/2026-11-27#share=dummy", Activity, data);
    expect(wrapper.find(".hour-nav-label").text()).toContain("2026/11/27");
    await wrapper.find('button[aria-label="前の日"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/activity/2026-11-26#share=dummy");
    await wrapper.find(".hour-total-btn").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/activity/total#share=dummy");
  });

  it("defaults /nutrition to balance and pushes weekly tab changes", async () => {
    const data = normalizeHealth({});
    data.periodSummaries = [
      { startDate: "2026-08-24", endDate: "2026-08-30", days: 7, averageIntakeKcal: 2000, averageExpenditureKcal: 2800, totalBalanceKcal: -5600, averageBalanceKcal: -800 },
    ];
    const { wrapper, router } = await mountAt("/nutrition", Nutrition, data);
    const tabs = wrapper.findAll("button.lab-tab");
    expect(tabs[0].classes()).toContain("is-active");
    await tabs[1].trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/nutrition/weekly/intake");
    expect(wrapper.findAll("button.lab-tab")[1].classes()).toContain("is-active");
  });

  it("opens the lab tab named by its slug and pushes tab changes", async () => {
    const data = normalizeHealth({});
    data.labResults = [
      { date: "2026-01-01", panel: "dummy", category: "dummy", item: "γ-GTP", value: 10, valueNumber: 10, unit: "IU/L", reference: "", flag: "" },
      { date: "2026-02-01", panel: "dummy", category: "dummy", item: "γ-GTP", value: 12, valueNumber: 12, unit: "IU/L", reference: "", flag: "" },
      { date: "2026-01-01", panel: "dummy", category: "dummy", item: "クレアチニン", value: 1, valueNumber: 1, unit: "mg/dL", reference: "", flag: "" },
      { date: "2026-02-01", panel: "dummy", category: "dummy", item: "クレアチニン", value: 1.1, valueNumber: 1.1, unit: "mg/dL", reference: "", flag: "" },
    ];
    const { wrapper, router } = await mountAt("/labs/creatinine", Labs, data);
    let tabs = wrapper.findAll("button.lab-tab");
    expect(tabs.map((t) => t.text())).toEqual(["γ-GTP", "クレアチニン"]);
    expect(tabs[1].classes()).toContain("is-active");
    await tabs[0].trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/labs/gamma-gtp");
    tabs = wrapper.findAll("button.lab-tab");
    expect(tabs[0].classes()).toContain("is-active");
  });
});
