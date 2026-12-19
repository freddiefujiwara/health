import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import Overview from "@/views/Overview.vue";
import { useHealthStore } from "@/stores/health";
import sampleApi from "@/mocks/sampleApi.json";
import { normalizeHealth } from "@/domain/normalize";

function buildWrapper(mutate) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  store.data = normalizeHealth(sampleApi);
  if (mutate) {
    mutate(store.data);
  }
  store.source = "live";
  return mount(Overview, { global: { plugins: [pinia] } });
}

function cardByLabel(wrapper, labelPart) {
  return wrapper.findAll("section.card").find((c) => c.find("h2").text().includes(labelPart));
}

describe("overview CPAP section", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("shows the latest CPAP report summary", () => {
    const wrapper = buildWrapper();
    expect(wrapper.text()).toContain("CPAP（睡眠時無呼吸）");
    const ahi = cardByLabel(wrapper, "AHI");
    expect(ahi.find("p.amount-value").text()).toBe("1.0 回/時間");
    const usage = cardByLabel(wrapper, "平均使用時間");
    expect(usage.find("p.amount-value").text()).toBe("5時間25分");
    const days = cardByLabel(wrapper, "4時間以上使った日");
    expect(days.find("p.amount-value").text()).toBe("24 / 30 日");
    expect(wrapper.text()).toContain("2026-10-28 〜 2026-11-26");
  });
});

describe("overview privacy masking rules", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("keeps weight and muscle values masked", () => {
    const wrapper = buildWrapper();
    for (const label of ["最新体重", "筋肉量"]) {
      const card = cardByLabel(wrapper, label);
      expect(card, label).toBeTruthy();
      expect(card.find("p.amount-value").classes()).not.toContain("is-public");
    }
  });

  it("does not mask body fat percent, visceral fat level, or remaining kg to the interim goal", () => {
    const wrapper = buildWrapper();
    for (const label of ["体脂肪率", "内臓脂肪レベル", "中間目標"]) {
      const card = cardByLabel(wrapper, label);
      expect(card, label).toBeTruthy();
      expect(card.find("p.amount-value").classes()).toContain("is-public");
    }
  });

  it("keeps the remaining kg to the final goal masked", () => {
    const wrapper = buildWrapper();
    const card = cardByLabel(wrapper, "最終目標");
    expect(card).toBeTruthy();
    expect(card.find("p.amount-value").classes()).not.toContain("is-public");
  });

  it("keeps goal numbers in card labels masked", () => {
    const wrapper = buildWrapper();
    const interim = cardByLabel(wrapper, "中間目標");
    expect(interim.find("h2 .privacy-mask").exists()).toBe(true);
    const final = cardByLabel(wrapper, "最終目標");
    expect(final.find("h2 .privacy-mask").exists()).toBe(true);
  });
});

describe("overview latest measurement", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("follows a weight-only latest measurement and carries the rest", () => {
    const wrapper = buildWrapper((data) => {
      data.bodyComposition.push({
        date: "2026-11-01",
        measurementType: "HOME",
        weightKg: 85,
        bodyFatPercent: null,
        muscleMassKg: null,
        visceralFatLevel: null,
      });
    });
    const latestCard = cardByLabel(wrapper, "最新体重");
    expect(latestCard.find("h2").text()).toContain("2026-11-01");
    expect(latestCard.find("p.amount-value").text()).toBe("85.0 kg");
    // Goal cards follow the same latest weight (goals 90 / 80 in the fixture).
    expect(cardByLabel(wrapper, "中間目標").find("p.amount-value").text()).toBe("-5.0 kg");
    expect(cardByLabel(wrapper, "最終目標").find("p.amount-value").text()).toBe("5.0 kg");
    // Metrics the latest row lacks carry the previous values, marked as carried.
    for (const label of ["体脂肪率", "筋肉量", "内臓脂肪レベル"]) {
      const card = cardByLabel(wrapper, label);
      expect(card.find("p.amount-value").classes(), label).toContain("is-carried");
      expect(card.text(), label).toContain("引き継ぎ");
    }
  });
});

describe("overview medications section", () => {
  it("shows active medications and folds ended ones", () => {
    const wrapper = buildWrapper((data) => {
      data.medications = [
        { name: "ダミー薬A", dosage: "10mg", frequency: "1日1回朝", status: "服薬中", startDate: "2026-01-01", endDate: "2026-03-31", nextDoseAt: "2026-01-02T08:00:00+09:00", prescriber: "ダミー医院", notes: "食後", efficacy: "ダミー効能", sideEffects: "ダミー副作用", appearance: "白い錠剤", referenceUrl: "https://example.com/dummy" },
        { name: "ダミー薬B", dosage: "", frequency: "", status: "休薬中", startDate: "", endDate: "", nextDoseAt: "", prescriber: "", notes: "" },
        { name: "ダミー薬C", dosage: "5mg", frequency: "週1回", status: "終了", startDate: "2025-01-01", endDate: "2025-06-30", nextDoseAt: "", prescriber: "", notes: "", efficacy: "終了薬の効能", sideEffects: "", appearance: "", referenceUrl: "" },
      ];
    });
    expect(wrapper.text()).toContain("服薬中");
    expect(wrapper.text()).toContain("ダミー薬A");
    expect(wrapper.text()).toContain("10mg / 1日1回朝");
    expect(wrapper.text()).toContain("2026-01-02 08:00");
    expect(wrapper.text()).toContain("（休薬中）");
    expect(wrapper.text()).toContain("期間：2026-01-01 〜 2026-03-31");
    expect(wrapper.text()).toContain("効能：ダミー効能");
    expect(wrapper.text()).toContain("副作用：ダミー副作用");
    expect(wrapper.text()).toContain("形状：白い錠剤");
    expect(wrapper.find('a[href="https://example.com/dummy"]').exists()).toBe(true);
    expect(wrapper.find("details summary").text()).toContain("終了した薬（1件）");
    expect(wrapper.text()).toContain("ダミー薬C");
    expect(wrapper.text()).toContain("効能：終了薬の効能");
  });

  it("shows no active message when all medications ended", () => {
    const wrapper = buildWrapper((data) => {
      data.medications = [
        { name: "ダミー薬C", dosage: "5mg", frequency: "週1回", status: "終了", startDate: "", endDate: "", nextDoseAt: "", prescriber: "", notes: "" },
      ];
    });
    expect(wrapper.text()).toContain("服薬中の薬はありません。");
  });
});
