import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import BodyComposition from "@/views/BodyComposition.vue";
import { useHealthStore } from "@/stores/health";

function row(overrides = {}) {
  return {
    date: "2026-01-01",
    measurementType: "TANITA",
    weightKg: 90,
    bmi: 30,
    bodyFatPercent: 30,
    fatMassKg: 27,
    muscleMassKg: 55,
    leanMassKg: 63,
    visceralFatLevel: 15,
    bmrKcal: 1800,
    smi: 7.5,
    measuredAt: "",
    ...overrides,
  };
}

function buildWrapper(data) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  store.data = data;
  store.source = "live";
  store.lastFetchedAt = Date.now();
  return mount(BodyComposition, { global: { plugins: [pinia] } });
}

describe("body composition view", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("renders nothing without data", () => {
    const wrapper = buildWrapper(null);
    expect(wrapper.text()).toBe("");
  });

  it("shows changes, history, and segments for TANITA rows", () => {
    const wrapper = buildWrapper({
      bodyComposition: [
        row({ date: "2026-01-01", weightKg: 90, bodyFatPercent: 30 }),
        row({
          date: "2026-01-08",
          weightKg: 89,
          bodyFatPercent: 29,
          fatMassKg: 25.8,
          muscleMassKg: 55,
          visceralFatLevel: 14,
          smi: 7.6,
          measuredAt: "2026-01-08T07:00:00",
        }),
      ],
      segments: [
        { date: "2026-01-08", segment: "trunk", muscleMassKg: 30, fatPercent: 35, fatMassKg: 20 },
        { date: "2026-01-08", segment: "unknown_part", muscleMassKg: 1, fatPercent: 10, fatMassKg: 0.5 },
        { date: "2026-01-01", segment: "left_arm", muscleMassKg: 3, fatPercent: 20, fatMassKg: 1 },
      ],
    });
    expect(wrapper.text()).toContain("前回からの変化（2026-01-01 → 2026-01-08）");
    expect(wrapper.text()).toContain("前回比 −1.0 kg");
    expect(wrapper.text()).toContain("前回と同じ");
    expect(wrapper.text()).toContain("測定履歴");
    expect(wrapper.text()).toContain("部位別（2026-01-08）");
    expect(wrapper.text()).toContain("体幹");
    expect(wrapper.text()).toContain("unknown_part");
    expect(wrapper.text()).not.toContain("左腕");
  });

  it("shows carried-forward and positive deltas", () => {
    const wrapper = buildWrapper({
      bodyComposition: [
        row({ date: "2026-01-01", weightKg: 90 }),
        row({ date: "2026-01-08", weightKg: 91, bodyFatPercent: null, fatMassKg: null }),
      ],
      segments: [],
    });
    expect(wrapper.text()).toContain("前回比 +1.0 kg");
    expect(wrapper.text()).toContain("前回と同じ（引き継ぎ）");
  });

  it("hides the changes card and segments without TANITA rows", () => {
    const wrapper = buildWrapper({
      bodyComposition: [row({ measurementType: "体重のみ", bodyFatPercent: null })],
      segments: [{ date: "2026-01-01", segment: "trunk", muscleMassKg: 30, fatPercent: 35, fatMassKg: 20 }],
    });
    expect(wrapper.text()).not.toContain("前回からの変化");
    expect(wrapper.text()).not.toContain("部位別");
    expect(wrapper.text()).toContain("測定履歴");
  });

  it("tolerates missing bodyComposition and segments fields", () => {
    const wrapper = buildWrapper({});
    expect(wrapper.text()).toContain("測定履歴");
    expect(wrapper.text()).not.toContain("部位別");
  });
});
