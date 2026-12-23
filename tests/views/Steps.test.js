import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import Steps from "@/views/Steps.vue";
import { useHealthStore } from "@/stores/health";

function buildWrapper(data) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  store.data = data;
  store.source = "live";
  store.lastFetchedAt = Date.now();
  return mount(Steps, { global: { plugins: [pinia] } });
}

describe("steps view", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders nothing without data", () => {
    expect(buildWrapper(null).text()).toBe("");
  });

  it("shows summary cards and the daily table newest first", () => {
    const wrapper = buildWrapper({
      steps: [
        { date: "2026-01-01", steps: 8000, distanceM: 5000, flightsClimbed: 3, completeness: "完了" },
        { date: "2026-01-02", steps: 10000, distanceM: 0, flightsClimbed: 0, completeness: "途中" },
      ],
    });
    expect(wrapper.text()).toContain("直近7日 平均");
    expect(wrapper.text()).toContain("9,000 歩");
    expect(wrapper.text()).toContain("18,000 歩");
    expect(wrapper.text()).toContain("2 日");
    expect(wrapper.text()).toContain("歩数（直近30日）");
    const rows = wrapper.findAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("2026-01-02");
    expect(rows[0].text()).toContain("- km");
    expect(rows[1].text()).toContain("5.00 km");
  });

  it("tolerates a missing steps field", () => {
    const wrapper = buildWrapper({});
    expect(wrapper.text()).toContain("0 日");
    expect(wrapper.findAll("tbody tr")).toHaveLength(0);
  });
});
